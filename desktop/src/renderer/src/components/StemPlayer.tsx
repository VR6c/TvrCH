import { useEffect, useRef, useState } from 'react'
import { fileUrl } from '../api'
import { useSyncPort } from '../useSyncStatus'

interface Props {
  paths: string[]
  duration: number
  bpm?: number | null
  downbeatSec?: number
}

interface Mix { gain: number; mute: boolean; solo: boolean }

const DRIFT_SEC = 0.06
const fmt = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const nameOf = (p: string): string => p.split('/').pop()?.replace(/\.wav$/i, '') ?? p

export function StemPlayer({ paths, duration, bpm, downbeatSec = 0 }: Props): JSX.Element {
  const els = useRef<(HTMLAudioElement | null)[]>([])
  const [playing, setPlaying] = useState(false)
  const [head, setHead] = useState(0)
  const [mix, setMix] = useState<Mix[]>(() => paths.map(() => ({ gain: 1, mute: false, solo: false })))
  const anySolo = mix.some((m) => m.solo)
  const syncPort = useSyncPort()
  const seekTimer = useRef<ReturnType<typeof setTimeout>>()

  // Mirror transport to the MIDI sync port (a no-op in main when no port is open).
  const sync = (action: 'play' | 'stop' | 'seek', posSec: number): void => {
    if (bpm) window.tvr.sync.transport({ action, posSec, bpm, downbeatSec })
  }
  useEffect(() => { if (bpm) window.tvr.sync.setBpm(bpm) }, [bpm])

  // Apply the mix: solo wins over mute; gain is linear 0..1.
  useEffect(() => {
    paths.forEach((_, i) => {
      const a = els.current[i]
      const m = mix[i]
      if (!a || !m) return
      a.muted = anySolo ? !m.solo : m.mute
      a.volume = m.gain
    })
  }, [mix, anySolo, paths])

  // The first stem is the clock; nudge the others back if they drift.
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = (): void => {
      const [master, ...rest] = els.current
      if (master) {
        setHead(master.currentTime)
        for (const a of rest) if (a && Math.abs(a.currentTime - master.currentTime) > DRIFT_SEC) a.currentTime = master.currentTime
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  useEffect(() => () => { els.current.forEach((a) => a?.pause()); clearTimeout(seekTimer.current); sync('stop', 0) }, [])

  const seek = (t: number): void => {
    els.current.forEach((a) => { if (a) a.currentTime = t })
    setHead(t)
    clearTimeout(seekTimer.current)
    seekTimer.current = setTimeout(() => sync(playing ? 'play' : 'seek', t), 80)
  }
  const toggle = async (): Promise<void> => {
    const all = els.current.filter((a): a is HTMLAudioElement => !!a)
    if (playing) { all.forEach((a) => a.pause()); setPlaying(false); sync('stop', head); return }
    all.forEach((a) => { a.currentTime = head })
    try { await Promise.all(all.map((a) => a.play())); setPlaying(true); sync('play', head) } catch { all.forEach((a) => a.pause()) }
  }
  const stop = (): void => {
    els.current.forEach((a) => a?.pause())
    setPlaying(false)
    sync('stop', 0)
    seek(0)
  }
  const patch = (i: number, p: Partial<Mix>): void => setMix((ms) => ms.map((m, j) => (j === i ? { ...m, ...p } : m)))
  const total = Math.max(duration, 1)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="primary" onClick={toggle} aria-label={playing ? 'Pause stems' : 'Play stems'}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
        <button onClick={stop} aria-label="Stop and rewind">■ Stop</button>
        <span className="font-mono text-sub tabular-nums">{fmt(head)} / {fmt(duration)}</span>
        <span className={`text-[11px] ${syncPort && bpm ? 'text-ok' : 'text-mute'}`}
          title={syncPort ? `Sending MIDI clock on “${syncPort}”` : 'Connect a MIDI port in the FL Studio sync card to drive FL'}>
          {syncPort && bpm ? `● FL sync ${Math.round(bpm)} bpm` : '○ FL sync off'}
        </span>
        <input type="range" aria-label="Seek" min={0} max={total} step={0.05} value={Math.min(head, total)}
          onChange={(e) => seek(+e.target.value)} className="flex-1 min-w-[8rem]" />
      </div>

      <ul className="divide-y divide-edge rounded-lg border border-edge bg-panel">
        {paths.map((p, i) => {
          const n = nameOf(p)
          const m = mix[i]
          const silent = anySolo ? !m.solo : m.mute
          return (
            <li key={p} className={`flex flex-wrap items-center gap-2 px-3 py-2 ${silent ? 'opacity-60' : ''}`}>
              <span className="w-16 capitalize font-medium cursor-grab" draggable title="Drag into FL Studio"
                onDragStart={(e) => { e.preventDefault(); window.tvr.startDrag(p) }}>⠿ {n}</span>
              <button className={`!px-2 !py-0 ${m.mute ? '!bg-hot/15 !border-hot text-hot' : ''}`} aria-pressed={m.mute} aria-label={`Mute ${n}`} onClick={() => patch(i, { mute: !m.mute })}>M</button>
              <button className={`!px-2 !py-0 ${m.solo ? '!bg-ok/15 !border-ok text-ok' : ''}`} aria-pressed={m.solo} aria-label={`Solo ${n}`} onClick={() => patch(i, { solo: !m.solo })}>S</button>
              <input type="range" aria-label={`${n} volume`} min={0} max={1} step={0.01} value={m.gain}
                onChange={(e) => patch(i, { gain: +e.target.value })} className="flex-1 min-w-[6rem]" />
              <span className="w-10 text-right font-mono text-sub tabular-nums">{Math.round(m.gain * 100)}%</span>
              <button className="!py-0" onClick={() => window.tvr.reveal(p)}>Reveal</button>
              <audio ref={(el) => { els.current[i] = el }} src={fileUrl(p)} preload="auto"
                onEnded={i === 0 ? () => { setPlaying(false); els.current.forEach((a) => a?.pause()); sync('stop', 0) } : undefined} />
            </li>
          )
        })}
      </ul>
    </div>
  )
}
