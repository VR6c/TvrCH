import { useEffect, useMemo, useRef, useState } from 'react'
import { fileUrl } from '../api'
import type { ChordEvent, Track } from '../types'

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const BLACK = new Set([1, 3, 6, 8, 10])
const ROW = 18
const BAR_W = 96
const KEY_W = 64
const RULER_H = 22

const noteName = (m: number): string => `${NAMES[m % 12]}${Math.floor(m / 12) - 1}`

const QUALITIES: [string, number[]][] = [
  ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]], ['min7', [0, 3, 7, 10]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]],
  ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]], ['min', [0, 3, 7]], ['m', [0, 3, 7]], ['7', [0, 4, 7, 10]], ['', [0, 4, 7]]
]
const FLATS: Record<string, number> = { Db: 1, Eb: 3, Gb: 6, Ab: 8, Bb: 10 }

/** Fallback voicing (root near C4) for hand-edited chords that have no midi_notes yet. */
function notesFor(c: ChordEvent): number[] {
  if (c.midi_notes?.length) return c.midi_notes
  const m = /^([A-G][#b]?)(.*?)(?:\/[A-G][#b]?)?$/.exec(c.symbol.trim())
  if (!m) return []
  const root = FLATS[m[1]] ?? NAMES.indexOf(m[1])
  const q = QUALITIES.find(([n]) => m[2] === n)
  if (root < 0 || !q) return []
  return q[1].map((i) => 60 + root + i)
}

export function ChordRoll({ track }: { track: Track }): JSX.Element {
  const a = track.analysis
  const chords = a?.chords ?? []
  const bpm = a?.bpm ?? null
  const downbeat = a?.downbeat_sec ?? 0
  const beatSec = bpm ? 60 / bpm : 0
  const barSec = beatSec * 4

  const beats = a?.beats ?? []
  const syncKey = `chordSync:${track.track_id}`
  const [offsetMs, setOffsetMs] = useState<number>(() => {
    try { return Number(localStorage.getItem(syncKey)) || 0 } catch { return 0 }
  })
  const offset = offsetMs / 1000
  const changeOffset = (ms: number): void => {
    setOffsetMs(ms)
    try { localStorage.setItem(syncKey, String(ms)) } catch { /* ignore */ }
  }

  // Musical time (beats from the downbeat) <-> song seconds, following the detected beats
  // so chords stay locked even when the tempo wobbles; falls back to a fixed-BPM grid.
  const grid = useMemo(() => {
    const n = beats.length
    let db = -1
    if (n > 1 && beatSec) {
      let best = 0
      for (let i = 1; i < n; i++) if (Math.abs(beats[i] - downbeat) < Math.abs(beats[best] - downbeat)) best = i
      if (Math.abs(beats[best] - downbeat) < beatSec / 2) db = best
    }
    const toTime = (x: number): number => {
      if (db < 0) return downbeat + x * beatSec
      const i = db + x
      if (i <= 0) return beats[0] + i * beatSec
      if (i >= n - 1) return beats[n - 1] + (i - (n - 1)) * beatSec
      const lo = Math.floor(i)
      return beats[lo] + (i - lo) * (beats[lo + 1] - beats[lo])
    }
    const toBeat = (t: number): number => {
      if (db < 0) return (t - downbeat) / beatSec
      if (t <= beats[0]) return (t - beats[0]) / beatSec - db
      if (t >= beats[n - 1]) return n - 1 - db + (t - beats[n - 1]) / beatSec
      let lo = 0, hi = n - 1
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (beats[mid] <= t) lo = mid
        else hi = mid
      }
      return lo - db + (t - beats[lo]) / (beats[lo + 1] - beats[lo])
    }
    return { toTime, toBeat }
  }, [beats, downbeat, beatSec])

  const events = useMemo(() => chords.map((c) => ({ c, notes: notesFor(c) })), [chords])
  const all = events.flatMap((e) => e.notes)

  const [playing, setPlaying] = useState(false)
  const [head, setHead] = useState(0)
  const [songOn, setSongOn] = useState(true)
  const [chordOn, setChordOn] = useState(true)
  const audio = useRef<HTMLAudioElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const ctx = useRef<AudioContext | null>(null)
  const voice = useRef<GainNode | null>(null)
  const lastIdx = useRef(-2)
  const chordOnRef = useRef(chordOn)
  chordOnRef.current = chordOn

  // chord start/end in song seconds
  const spans = useMemo(
    () => events.map(({ c }) => {
      const b0 = (c.bar - 1) * 4 + (c.beat_offset ?? 0)
      return { start: grid.toTime(b0) + offset, end: grid.toTime(b0 + c.beats) + offset }
    }),
    [events, grid, offset]
  )

  const stopVoice = (): void => {
    const g = voice.current
    const c = ctx.current
    if (g && c) {
      g.gain.cancelScheduledValues(c.currentTime)
      g.gain.setTargetAtTime(0, c.currentTime, 0.03)
      setTimeout(() => g.disconnect(), 300)
    }
    voice.current = null
  }

  const playChord = (notes: number[], dur: number): void => {
    const c = ctx.current
    if (!c) return
    stopVoice()
    const g = c.createGain()
    const lp = c.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 2200
    g.connect(c.destination)
    lp.connect(g)
    const t0 = c.currentTime
    const peak = 0.35 / Math.max(notes.length, 1)
    g.gain.setValueAtTime(0, t0)
    g.gain.linearRampToValueAtTime(peak * 2, t0 + 0.02)
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.25)
    g.gain.setTargetAtTime(0, t0 + Math.max(dur - 0.08, 0.1), 0.04)
    for (const m of notes) {
      const o = c.createOscillator()
      o.type = 'triangle'
      o.frequency.value = 440 * 2 ** ((m - 69) / 12)
      o.connect(lp)
      o.start(t0)
      o.stop(t0 + dur + 0.4)
    }
    voice.current = g
  }

  useEffect(() => {
    const el = audio.current
    if (!el) return
    let raf = 0
    const tick = (): void => {
      const t = el.currentTime
      setHead(t)
      const idx = spans.findIndex((s) => t >= s.start && t < s.end)
      if (idx !== lastIdx.current) {
        lastIdx.current = idx
        if (idx >= 0 && chordOnRef.current && !el.paused) playChord(events[idx].notes, spans[idx].end - t)
        else stopVoice()
      }
      const sc = scroller.current
      if (sc && barSec) {
        const x = KEY_W + (grid.toBeat(t - offset) / 4) * BAR_W
        if (x < sc.scrollLeft + KEY_W || x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = Math.max(0, x - KEY_W - 40)
      }
      raf = requestAnimationFrame(tick)
    }
    const onPlay = (): void => { setPlaying(true); lastIdx.current = -2; raf = requestAnimationFrame(tick) }
    const onPause = (): void => { setPlaying(false); cancelAnimationFrame(raf); stopVoice() }
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onPause)
    el.addEventListener('ended', onPause)
    return () => {
      cancelAnimationFrame(raf)
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onPause)
      el.removeEventListener('ended', onPause)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spans, events, grid, offset, barSec])

  useEffect(() => () => {
    audio.current?.pause()
    stopVoice()
    void ctx.current?.close()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => { if (audio.current) audio.current.muted = !songOn }, [songOn])
  useEffect(() => { if (!chordOn) stopVoice(); else lastIdx.current = -2 }, [chordOn])

  const toggle = (): void => {
    const el = audio.current
    if (!el) return
    if (!ctx.current) ctx.current = new AudioContext()
    void ctx.current.resume()
    if (el.paused) void el.play()
    else el.pause()
  }
  const stop = (): void => {
    const el = audio.current
    if (!el) return
    el.pause()
    el.currentTime = Math.max(0, grid.toTime(0) + offset)
    setHead(el.currentTime)
  }
  const seek = (e: React.MouseEvent<HTMLDivElement>): void => {
    const el = audio.current
    if (!el || !barSec) return
    const r = e.currentTarget.getBoundingClientRect()
    const t = grid.toTime(((e.clientX - r.left) / BAR_W) * 4) + offset
    el.currentTime = Math.max(0, Math.min(track.metadata.duration_sec, t))
    setHead(el.currentTime)
    lastIdx.current = -2
  }

  if (!all.length) return <div className="text-mute text-[12px]">No chords to show — analyze the track or type a chord draft.</div>

  const hi = Math.max(...all) + 2
  const lo = Math.min(...all) - 2
  const bars = Math.max(...events.map(({ c }) => c.bar + Math.ceil((c.beat_offset ?? 0) / 4 + c.beats / 4) - 1), 1) + 1
  const pitches = Array.from({ length: hi - lo + 1 }, (_, i) => hi - i)
  const gridW = bars * BAR_W
  const gridH = pitches.length * ROW

  const headBar = barSec ? grid.toBeat(head - offset) / 4 : 0
  const nowIdx = spans.findIndex((sp) => head >= sp.start && head < sp.end)

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button className="primary" disabled={!barSec} onClick={toggle}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
        <button disabled={!barSec} onClick={stop}>■ Stop</button>
        <span className="font-mono text-sub w-16">{head.toFixed(2)}s</span>
        <span className="text-lg font-semibold text-accent w-24">{nowIdx >= 0 ? events[nowIdx].c.symbol : '—'}</span>
        <div className="flex-1" />
        <span className="label" title="Positive = chords later. Use if chords sound early.">Sync</span>
        {[-100, -10].map((d) => (
          <button key={d} className="!px-1.5 font-mono" onClick={() => changeOffset(Math.max(-1000, offsetMs + d))}>{d}</button>
        ))}
        <input type="range" min={-1000} max={1000} step={5} value={offsetMs} className="w-40" onChange={(e) => changeOffset(+e.target.value)} />
        {[10, 100].map((d) => (
          <button key={d} className="!px-1.5 font-mono" onClick={() => changeOffset(Math.min(1000, offsetMs + d))}>+{d}</button>
        ))}
        <span className="font-mono w-20 text-center text-accent">{offsetMs > 0 ? '+' : ''}{offsetMs}ms</span>
        <button className="!px-1.5" disabled={!offsetMs} onClick={() => changeOffset(0)}>Reset</button>
        <label className="flex items-center gap-1.5 ml-2"><input type="checkbox" checked={songOn} onChange={(e) => setSongOn(e.target.checked)} />Song</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={chordOn} onChange={(e) => setChordOn(e.target.checked)} />Chord sound</label>
      </div>
      {!barSec && <div className="text-[11px] text-hot">Playback needs a BPM — run Analyze or set an override.</div>}
      <audio ref={audio} src={fileUrl(track.wav_path)} preload="auto" />
    <div ref={scroller} className="overflow-auto border border-edge rounded-lg" style={{ maxHeight: 360, background: '#f8f7f3' }}>
      <div className="relative" style={{ width: KEY_W + gridW, height: RULER_H + gridH }}>
        {/* bar ruler */}
        <div className="sticky top-0 z-20 flex" style={{ height: RULER_H, background: '#ecebe4' }}>
          <div className="sticky left-0 z-30" style={{ width: KEY_W, background: '#ecebe4' }} />
          {Array.from({ length: bars }, (_, i) => (
            <div key={i} className="text-[10px] text-sub font-mono pl-1 pt-1 border-l border-edge" style={{ width: BAR_W }}>{i + 1}</div>
          ))}
        </div>

        {/* piano keys */}
        <div className="sticky left-0 z-10" style={{ width: KEY_W, height: gridH }}>
          {pitches.map((p, i) => {
            const black = BLACK.has(p % 12)
            return (
              <div key={p} className="absolute flex items-center justify-end pr-1 text-[10px] font-mono"
                style={{
                  top: i * ROW, height: ROW, width: KEY_W,
                  background: black ? '#34343f' : p % 12 === 0 ? '#e6e3da' : '#ffffff',
                  color: black ? '#a3a3b0' : '#68687a',
                  borderBottom: '1px solid #e2dfd7'
                }}>
                {!black && noteName(p)}
              </div>
            )
          })}
        </div>

        {/* grid + notes */}
        <div className="absolute cursor-crosshair" style={{ left: KEY_W, top: RULER_H, width: gridW, height: gridH }} onClick={seek}>
          {pitches.map((p, i) => (
            <div key={p} className="absolute w-full" style={{
              top: i * ROW, height: ROW,
              background: BLACK.has(p % 12) ? 'rgba(24,24,32,.045)' : 'transparent',
              borderBottom: `1px solid ${p % 12 === 0 ? '#cbc8bd' : '#e8e6df'}`
            }} />
          ))}
          <div className="absolute inset-0" style={{
            backgroundImage:
              `repeating-linear-gradient(to right, #cbc8bd 0 1px, transparent 1px ${BAR_W}px),` +
              `repeating-linear-gradient(to right, #e8e6df 0 1px, transparent 1px ${BAR_W / 4}px)`
          }} />
          {events.flatMap(({ c, notes }, ci) =>
            notes.map((n) => (
              <div key={`${ci}-${n}`} title={`${c.symbol} · bar ${c.bar}`}
                className="absolute rounded-sm text-[10px] leading-none font-mono overflow-hidden whitespace-nowrap px-1 flex items-center"
                style={{
                  left: ((c.bar - 1) + (c.beat_offset ?? 0) / 4) * BAR_W + 1,
                  width: (c.beats / 4) * BAR_W - 2,
                  top: (hi - n) * ROW + 1, height: ROW - 2,
                  background: '#6a58e8', border: '1px solid #5240d1', color: '#ffffff'
                }}>
                {noteName(n)}
              </div>
            ))
          )}
          {barSec > 0 && headBar >= 0 && (
            <div className="absolute top-0 bottom-0 w-px bg-ink/70 pointer-events-none z-10" style={{ left: headBar * BAR_W }} />
          )}
          {/* chord symbol labels along the top of each chord */}
          {events.map(({ c }, ci) => (
            <div key={`s${ci}`} className="absolute text-[11px] font-semibold text-accent"
              style={{ left: ((c.bar - 1) + (c.beat_offset ?? 0) / 4) * BAR_W + 4, top: 1, textShadow: '0 0 3px #fff' }}>
              {c.symbol}
            </div>
          ))}
        </div>
      </div>
    </div>
    </div>
  )
}
