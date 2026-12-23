import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, fileUrl } from '../api'
import { parseMidi } from '../midi'
import { playMidi, voiceFor, type Playback } from '../midiSynth'
import {
  addNote, deleteNotes, editedName, fromParsed, GRIDS, isBlackKey, moveNotes, pitchName, pitchRange, resizeNote, toParsed,
  toWriteNotes, transposeNotes, type RollNote
} from '../pianoRoll'
import { useHistory } from '../useHistory'
import { Select } from './Select'

export const BEAT_PX = 56
export const ROW_PX = 14
const GUTTER = 44

interface Props { path: string; projectId: string; onClose(): void; onSaved(path: string): void; onError(msg: string): void }

/** Edit a generated .mid: add, move, resize, delete and transpose notes, preview it, and save a new file. */
export function PianoRoll({ path, projectId, onClose, onSaved, onError }: Props): JSX.Element {
  const hist = useHistory<RollNote[]>([])
  const notes = hist.state
  const [loaded, setLoaded] = useState(false)
  const [bpm, setBpm] = useState(140)
  const [range, setRange] = useState({ lo: 48, hi: 72 })
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [gridKey, setGridKey] = useState('1/16')
  const [name, setName] = useState(editedName(path))
  const [playing, setPlaying] = useState(false)
  const [savedAs, setSavedAs] = useState<string | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const [velDraft, setVelDraft] = useState<string | null>(null) // lets the box be cleared while typing a new number
  const gridRef = useRef<HTMLDivElement>(null)
  const pb = useRef<Playback | null>(null)
  const grid = GRIDS[gridKey]

  useEffect(() => {
    let alive = true
    fetch(fileUrl(path)).then(async (r) => {
      if (!r.ok) throw new Error(`${r.status}: could not load ${path.split('/').pop()}`)
      const m = parseMidi(await r.arrayBuffer())
      const roll = fromParsed(m)
      if (!alive) return
      hist.reset(roll)
      setBpm(m.bpm)
      setRange(pitchRange(roll))
      setLoaded(true)
    }).catch((e) => { if (alive) { onError((e as Error).message); onClose() } })
    return () => { alive = false; pb.current?.stop() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  // Rows never shrink and only grow when a note actually leaves the view, so nothing jumps under the pointer.
  useEffect(() => {
    if (!notes.length) return
    const lo = Math.min(...notes.map((n) => n.pitch)), hi = Math.max(...notes.map((n) => n.pitch))
    setRange((cur) => (lo >= cur.lo && hi <= cur.hi ? cur : { lo: Math.min(cur.lo, Math.max(0, lo - 3)), hi: Math.max(cur.hi, Math.min(127, hi + 3)) }))
  }, [notes])

  const totalBeats = useMemo(() => Math.max(16, Math.ceil(Math.max(0, ...notes.map((n) => n.start + n.dur)) / 4) * 4 + 4), [notes])
  const used = useMemo(() => new Set(notes.map((n) => n.pitch)), [notes])
  const rows = useMemo(() => Array.from({ length: range.hi - range.lo + 1 }, (_, i) => range.hi - i), [range])

  const toBeatPitch = (e: { clientX: number; clientY: number }): { beat: number; pitch: number } => {
    const r = gridRef.current!.getBoundingClientRect()
    return { beat: (e.clientX - r.left) / BEAT_PX, pitch: range.hi - Math.floor((e.clientY - r.top) / ROW_PX) }
  }

  const stop = (): void => { pb.current?.stop(); pb.current = null; setPlaying(false) }
  const play = async (): Promise<void> => {
    if (playing) return stop()
    if (!notes.length) return
    try {
      pb.current = await playMidi(toParsed(notes, bpm), voiceFor(path, notes), bpm, false, () => { pb.current = null; setPlaying(false) })
      setPlaying(true)
    } catch (e) { onError((e as Error).message) }
  }

  // ---- pointer editing
  const background = (e: React.PointerEvent): void => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.row) return
    const { beat, pitch } = toBeatPitch(e)
    if (pitch < range.lo || pitch > range.hi || beat < 0) return
    const r = addNote(notes, beat, pitch, grid)
    if (r.notes !== notes) hist.set(r.notes)
    setSel(new Set([r.id]))
    setSavedAs(null)
  }
  const drag = (e: React.PointerEvent, id: number, mode: 'move' | 'resize'): void => {
    e.stopPropagation()
    e.preventDefault()
    const ids = mode === 'move' ? (sel.has(id) ? sel : new Set([id])) : new Set([id])
    if (mode === 'move') setSel(e.shiftKey && sel.has(id) ? new Set([...sel].filter((x) => x !== id)) : e.shiftKey ? new Set([...sel, id]) : ids)
    const base = notes
    const x0 = e.clientX, y0 = e.clientY
    const dur0 = notes.find((n) => n.id === id)?.dur ?? grid
    const move = (ev: PointerEvent): void => {
      const dx = (ev.clientX - x0) / BEAT_PX
      hist.set(mode === 'move' ? moveNotes(base, ids, dx, -(ev.clientY - y0) / ROW_PX, grid) : resizeNote(base, id, dur0 + dx, grid), `drag-${id}`)
    }
    const up = (): void => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    setSavedAs(null)
  }

  // ---- keyboard
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return
    const mod = e.metaKey || e.ctrlKey
    const k = e.key.toLowerCase()
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? hist.redo() : hist.undo(); return }
    if (mod && k === 'y') { e.preventDefault(); hist.redo(); return }
    if (mod && k === 'a') { e.preventDefault(); setSel(new Set(notes.map((n) => n.id))); return }
    if (e.key === 'Escape') { e.preventDefault(); requestClose(); return }
    if (!sel.size) return
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); hist.set(deleteNotes(notes, sel)); setSel(new Set()) }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); hist.set(transposeNotes(notes, sel, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1)), 'transpose') }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); hist.set(moveNotes(notes, sel, (e.key === 'ArrowRight' ? 1 : -1) * grid, 0, grid), 'nudge') }
  }

  const dirty = hist.canUndo
  const requestClose = useCallback((): void => { if (dirty && !savedAs) setConfirmClose(true); else onClose() }, [dirty, savedAs, onClose])

  const save = async (): Promise<void> => {
    try {
      const r = await api.writeMidi({ project_id: projectId, name, bpm, notes: toWriteNotes(notes) })
      setSavedAs(r.path)
      onSaved(r.path)
    } catch (e) { onError((e as Error).message) }
  }
  const setVelocity = (v: number): void => hist.set(notes.map((n) => (sel.has(n.id) ? { ...n, vel: Math.min(127, Math.max(1, v)) } : n)), 'velocity')
  const velocity = sel.size ? notes.find((n) => sel.has(n.id))?.vel ?? 100 : null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={requestClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label="Piano roll" tabIndex={-1} onKeyDown={onKeyDown}
        className="relative card !p-0 w-full max-w-5xl max-h-full flex flex-col shadow-pop outline-none">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-edge">
          <div className="label">Piano roll · {path.split('/').pop()}</div>
          <div className="flex-1" />
          <label className="flex items-center gap-1 text-mute">Snap
            <Select aria-label="Snap" className="min-w-[4.5rem]" value={gridKey} onChange={setGridKey} options={Object.keys(GRIDS).map((g) => ({ value: g, label: g }))} />
          </label>
          <button className="!py-0.5" disabled={!hist.canUndo} onClick={hist.undo} aria-label="Undo edit">↶</button>
          <button className="!py-0.5" disabled={!hist.canRedo} onClick={hist.redo} aria-label="Redo edit">↷</button>
          <button className="!py-0.5" disabled={!notes.length} onClick={play} aria-pressed={playing}>{playing ? '■ Stop' : '▶ Play'}</button>
          <button className="!py-0.5" onClick={requestClose} aria-label="Close piano roll">Close</button>
        </div>

        {confirmClose && (
          <div role="alert" className="flex items-center gap-2 px-3 py-2 bg-hot/5 text-hot text-[12px]">
            <span className="flex-1">You have unsaved edits.</span>
            <button className="!py-0 danger" onClick={onClose}>Discard</button>
            <button className="!py-0" onClick={() => setConfirmClose(false)}>Keep editing</button>
          </div>
        )}

        <div className="overflow-auto flex-1 min-h-0" style={{ maxHeight: '60vh' }}>
          {!loaded ? <div className="p-6 text-mute">Loading…</div> : (
            <div className="relative flex" style={{ width: GUTTER + totalBeats * BEAT_PX }}>
              <div className="sticky left-0 z-10 bg-panel border-r border-edge" style={{ width: GUTTER }}>
                {rows.map((p) => (
                  <div key={p} className={`text-[9px] text-right pr-1 text-mute ${isBlackKey(p) ? 'bg-sunken' : ''}`} style={{ height: ROW_PX, lineHeight: `${ROW_PX}px` }}>{p % 12 === 0 || used.has(p) ? pitchName(p) : ''}</div>
                ))}
              </div>
              <div ref={gridRef} data-testid="roll-grid" className="relative cursor-crosshair" style={{
                width: totalBeats * BEAT_PX, height: rows.length * ROW_PX,
                backgroundImage: `repeating-linear-gradient(to right, rgb(var(--ink) / 0.22) 0 1px, transparent 1px ${BEAT_PX * 4}px), repeating-linear-gradient(to right, rgb(var(--ink) / 0.08) 0 1px, transparent 1px ${BEAT_PX}px)`
              }} onPointerDown={background}>
                {rows.map((p, i) => <div key={p} data-row={p} className={`absolute left-0 right-0 border-b border-edge/40 ${isBlackKey(p) ? 'bg-sunken/50' : ''}`} style={{ top: i * ROW_PX, height: ROW_PX }} />)}
                {notes.map((n) => (
                  <div key={n.id} data-testid="roll-note" data-id={n.id} aria-selected={sel.has(n.id)} title={`${pitchName(n.pitch)} · beat ${n.start + 1}`}
                    className={`absolute rounded-sm cursor-grab ${sel.has(n.id) ? 'ring-2 ring-ink bg-accent' : 'bg-accent/80'}`}
                    style={{ left: n.start * BEAT_PX, width: Math.max(4, n.dur * BEAT_PX - 1), top: (range.hi - n.pitch) * ROW_PX + 1, height: ROW_PX - 2, opacity: 0.45 + (n.vel / 127) * 0.55 }}
                    onPointerDown={(e) => drag(e, n.id, 'move')}>
                    <span data-testid="roll-resize" className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-white/40 rounded-r-sm" onPointerDown={(e) => drag(e, n.id, 'resize')} aria-hidden="true" />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-t border-edge text-[12px]">
          <span className="text-mute">{notes.length} notes · {sel.size} selected · click empty space to add, drag to move, right edge to resize, Delete to remove, ↑↓ to transpose</span>
          {velocity !== null && (
            <label className="flex items-center gap-1">Velocity
              <input type="number" aria-label="Velocity" className="w-16" min={1} max={127} value={velDraft ?? velocity}
                onChange={(e) => { setVelDraft(e.target.value); const v = parseInt(e.target.value, 10); if (v >= 1 && v <= 127) setVelocity(v) }}
                onBlur={() => setVelDraft(null)} />
            </label>
          )}
          <div className="flex-1" />
          <input aria-label="New file name" className="w-48" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="primary !py-0.5" disabled={!notes.length || !name.trim()} onClick={save}>Save as new file</button>
          {savedAs && <span role="status" className="text-ok">Saved {savedAs.split('/').pop()}</span>}
        </div>
      </div>
    </div>
  )
}
