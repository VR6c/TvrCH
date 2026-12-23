import { useEffect, useMemo, useRef, useState } from 'react'
import { api, fileUrl } from '../api'
import { level, summarize } from '../confidence'
import { useTheme } from '../theme'
import type { Analysis, Cue, Track } from '../types'

interface Props {
  track: Track
  analysis: Analysis | null
  onNudge(deltaSec: number): void
  onSetDownbeat(sec: number): void
  cues?: Cue[]
  onAddCue?(sec: number): void
}

const HEIGHT = 150
const MAX_CANVAS = 30000

export function Waveform({ track, analysis, onNudge, onSetDownbeat, cues = [], onAddCue }: Props): JSX.Element {
  const { resolved } = useTheme()
  const duration = track.metadata.duration_sec
  const [peaks, setPeaks] = useState<[number, number][]>([])
  const [pps, setPps] = useState(40) // pixels per second
  const [cursor, setCursor] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [showConf, setShowConf] = useState(true)
  const [head, setHead] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const maxPps = Math.max(20, Math.floor(MAX_CANVAS / Math.max(duration, 1)))
  const pxPerSec = Math.min(pps, maxPps)
  const width = Math.max(300, Math.floor(duration * pxPerSec))

  useEffect(() => {
    setPeaks([])
    const bins = Math.min(20000, Math.max(2000, Math.round(duration * 60)))
    api.waveform(track.track_id, bins).then((w) => setPeaks(w.peaks)).catch(() => undefined)
  }, [track.track_id, duration])

  const bpm = analysis?.bpm ?? null
  // Confidence is measured against the grid the beats were detected with (an override, else the detected tempo);
  // the half/double-time toggle only changes how bars are read, not where the beats are.
  const baseBpm = analysis?.bpm_override ?? analysis?.bpm_detected ?? null
  const conf = analysis?.bar_confidence ?? []
  const confSummary = summarize(conf)
  const downbeat = analysis?.downbeat_sec ?? 0
  const grid = useMemo(() => {
    if (!bpm) return []
    const beat = 60 / bpm
    const first = downbeat - Math.floor(downbeat / beat) * beat // earliest beat >= 0 sharing phase
    const out: { t: number; bar: boolean; one: boolean }[] = []
    for (let t = first; t < duration; t += beat) {
      const idx = Math.round((t - downbeat) / beat)
      out.push({ t, bar: ((idx % 4) + 4) % 4 === 0, one: idx === 0 })
    }
    return out
  }, [bpm, downbeat, duration])

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    c.width = width * dpr
    c.height = HEIGHT * dpr
    const g = c.getContext('2d')!
    g.scale(dpr, dpr)
    g.clearRect(0, 0, width, HEIGHT)
    const mid = HEIGHT / 2
    const css = getComputedStyle(document.documentElement)
    const rgb = (v: string, a = 1): string => `rgb(${css.getPropertyValue(v).trim() || '0 0 0'} / ${a})`
    g.fillStyle = rgb('--accent')
    if (peaks.length) {
      const per = peaks.length / width
      for (let x = 0; x < width; x++) {
        let lo = 0, hi = 0
        const s = Math.floor(x * per), e = Math.max(s + 1, Math.floor((x + 1) * per))
        for (let i = s; i < e && i < peaks.length; i++) {
          lo = Math.min(lo, peaks[i][0])
          hi = Math.max(hi, peaks[i][1])
        }
        g.fillRect(x, mid - hi * mid * 0.95, 1, Math.max(1, (hi - lo) * mid * 0.95))
      }
    }
    for (const b of grid) {
      const x = Math.round(b.t * pxPerSec) + 0.5
      if (!b.bar && pxPerSec < 25) continue // keep the view readable when zoomed out
      g.strokeStyle = b.one ? rgb('--hot') : b.bar ? rgb('--ink', 0.35) : rgb('--ink', 0.1)
      g.lineWidth = b.one ? 2 : 1
      g.beginPath()
      g.moveTo(x, 0)
      g.lineTo(x, HEIGHT)
      g.stroke()
    }
  }, [peaks, grid, width, pxPerSec, resolved])

  useEffect(() => {
    const a = audio.current
    if (!a) return
    let raf = 0
    const tick = (): void => {
      setHead(a.currentTime)
      raf = requestAnimationFrame(tick)
    }
    const onPlay = (): void => { setPlaying(true); raf = requestAnimationFrame(tick) }
    const onPause = (): void => { setPlaying(false); cancelAnimationFrame(raf) }
    a.addEventListener('play', onPlay)
    a.addEventListener('pause', onPause)
    a.addEventListener('ended', onPause)
    return () => {
      cancelAnimationFrame(raf)
      a.removeEventListener('play', onPlay)
      a.removeEventListener('pause', onPause)
      a.removeEventListener('ended', onPause)
    }
  }, [track.track_id])

  const onClick = (e: React.MouseEvent): void => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const t = Math.max(0, Math.min(duration, (e.clientX - r.left) / pxPerSec))
    setCursor(t)
    if (audio.current) audio.current.currentTime = t
    setHead(t)
  }

  const toggle = (): void => {
    const a = audio.current
    if (!a) return
    if (a.paused) void a.play()
    else a.pause()
  }

  return (
    <div className="card space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={toggle}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
        <span className="font-mono text-sub w-24">{head.toFixed(2)}s</span>
        <span className="label ml-2">Zoom</span>
        <input type="range" min={10} max={maxPps} value={pxPerSec} onChange={(e) => setPps(+e.target.value)} className="w-32" />
        <div className="flex-1" />
        <span className="label">Downbeat</span>
        <span className="font-mono w-20 text-right text-hot">{downbeat.toFixed(3)}s</span>
        {[-0.01, -0.001, 0.001, 0.01].map((d) => (
          <button key={d} onClick={() => onNudge(d)} className="font-mono px-2">
            {d > 0 ? '+' : ''}{d * 1000}ms
          </button>
        ))}
        <button onClick={() => onSetDownbeat(cursor)} title="Click the waveform to place the cursor first">
          Set at cursor ({cursor.toFixed(2)}s)
        </button>
        {conf.length > 0 && (
          <label className="flex items-center gap-1 text-[12px] text-mute" title="Colours each bar by how well the grid matches the detected beats">
            <input type="checkbox" checked={showConf} onChange={(e) => setShowConf(e.target.checked)} />Grid confidence
          </label>
        )}
        {onAddCue && <button onClick={() => onAddCue(cursor)} title="Add a named cue point (drop, vocal in…) at the cursor">+ Cue</button>}
      </div>
      {conf.length > 0 && showConf && (
        <div role="status" className={`text-[12px] ${confSummary.uncertain ? 'text-hot' : 'text-ok'}`}>
          {confSummary.uncertain === 0
            ? `Grid matches the beats on all ${confSummary.total} bars.`
            : `${confSummary.uncertain} of ${confSummary.total} bars may be off the grid${confSummary.weakest !== null ? `, weakest at bar ${confSummary.weakest + 1}` : ''}. Nudge the downbeat or set the BPM and watch the strip turn green.`}
        </div>
      )}
      <div ref={scroller} className="overflow-x-auto rounded border border-edge bg-bg">
        <div className="relative cursor-crosshair" style={{ width, height: HEIGHT }} onClick={onClick}>
          <canvas ref={canvas} style={{ width, height: HEIGHT }} />
          <div className="absolute top-0 bottom-0 w-px bg-ink/70 pointer-events-none" style={{ left: head * pxPerSec }} />
          <div className="absolute top-0 bottom-0 w-px bg-ok/80 pointer-events-none" style={{ left: cursor * pxPerSec }} />
          {showConf && baseBpm && conf.map((c, i) => {
            const barSec = 240 / baseBpm
            const lv = level(c)
            return (
              <div key={i} data-testid="conf-bar" data-level={lv} title={`Bar ${i + 1}: grid confidence ${Math.round(c * 100)}%`}
                className={`absolute top-0 h-1.5 ${lv === 'ok' ? 'bg-ok/60' : lv === 'warn' ? 'bg-hot/40' : 'bg-hot'}`}
                style={{ left: (downbeat + i * barSec) * pxPerSec, width: Math.max(1, barSec * pxPerSec - 1) }} />
            )
          })}
          {cues.map((c, i) => (
            <div key={`${c.sec}-${i}`} className="absolute top-0 bottom-0 w-px bg-hot/70 pointer-events-none" style={{ left: c.sec * pxPerSec }}>
              <span className="absolute top-0 left-0.5 text-[10px] leading-none px-1 py-0.5 rounded-sm bg-hot text-white whitespace-nowrap">{c.label}</span>
            </div>
          ))}
        </div>
      </div>
      <audio ref={audio} src={fileUrl(track.wav_path)} preload="auto" />
    </div>
  )
}
