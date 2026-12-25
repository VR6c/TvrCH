import { useEffect, useRef, useState } from 'react'
import { useHistory } from '../useHistory'
import { placeCues } from '../cues'
import { clampZoom, MAX_ZOOM, rulerStep, scrollAfterZoom, scrollForClick, viewport } from '../timelineView'
import { TimelineMinimap } from './TimelineMinimap'
import { VersionsMenu } from './VersionsMenu'
import { auditionWindow, fadeFromDrag, snapBar, splitAt, splittable } from '../timelineEdit'
import { typingTarget } from '../shortcuts'
import { FlButton } from './FlButton'
import { PluginButton } from './PluginButton'
import { api, fileUrl } from '../api'
import { ProgressBar, Spinner } from './Progress'
import { Select } from './Select'
import { useStore } from '../store'
import { STEMS, type AudioFormat, type Compat, type TransitionPreset, type Marker, type Region, type Stem, type StemState, type Timeline, type TimelineTrack } from '../types'

const toDoc = (tl: Timeline): Doc => ({ lanes: tl.tracks, target: tl.target_bpm, cleanup: tl.vocal_cleanup, markers: tl.markers, match: tl.match_loudness ?? false })
const defStem = (): StemState => ({ gain_db: 0, mute: false, solo: false, envelope: [], eq_low_db: 0, eq_mid_db: 0, eq_high_db: 0 })
const COLORS = ['#5844e0', '#d6336c', '#0e8258']
const FORMATS: [AudioFormat, string][] = [['wav24', 'WAV 24-bit'], ['wav16', 'WAV 16-bit'], ['flac', 'FLAC'], ['mp3', 'MP3 320'], ['aac', 'AAC 256 (.m4a)']]
const PREVIEW_FILE = /(^|\/)(.+_)?preview\.(wav|flac|mp3|m4a)$/

interface Doc { lanes: TimelineTrack[]; target: number; cleanup: Timeline['vocal_cleanup']; markers: Marker[]; match: boolean }
const EMPTY: Doc = { lanes: [], target: 140, cleanup: 'none', markers: [], match: false }
const newMarker = (bar: number, label: string, type: Marker['type'] = 'cue'): Marker => ({ bar, label, type, preset: 'none', length_bars: 2 })
const PRESETS: [TransitionPreset, string][] = [
  ['none', 'No effect'], ['cut', 'Cut A → B'], ['crossfade', 'Crossfade A → B'],
  ['filter_sweep', 'Filter sweep riser'], ['drum_roll', 'Drum roll riser']
]
const LAST_PAIR = 'tvr.lastPair'
const readLastPair = (): [string, string] | null => {
  try { const v = JSON.parse(localStorage.getItem(LAST_PAIR) ?? 'null'); return Array.isArray(v) && v.length === 2 ? [String(v[0]), String(v[1])] : null } catch { return null }
}

function foldBpm(b: number): number {
  const mid = 140.5
  return [b / 2, b, b * 2].reduce((best, c) => (Math.abs(c - mid) < Math.abs(best - mid) ? c : best))
}

export function Mashup(): JSX.Element {
  const { tracks, jobs, addJob, setError, stemsFor } = useStore()
  const [ids, setIds] = useState<[string, string]>(['', ''])
  const hist = useHistory<Doc>(EMPTY)
  const { lanes, target, cleanup, markers, match } = hist.state
  const edited = useRef(false) // set once the user changes something: only then is the arrangement worth saving
  const loaded = useRef(false)
  const [restored, setRestored] = useState(false)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const change = (f: (d: Doc) => Doc, key?: string): void => { edited.current = true; hist.set(f, key) }
  const setLanes = (f: (l: TimelineTrack[]) => TimelineTrack[], key?: string): void => change((d) => ({ ...d, lanes: f(d.lanes) }), key)
  const setTarget = (n: number): void => change((d) => ({ ...d, target: n }), 'target')
  const setCleanup = (c: Doc['cleanup']): void => change((d) => ({ ...d, cleanup: c }))
  const setMarkers = (f: (m: Marker[]) => Marker[], key?: string): void => change((d) => ({ ...d, markers: f(d.markers) }), key)
  const [compat, setCompat] = useState<Compat | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [renderId, setRenderId] = useState<string | null>(null)
  const [frozenBars, setFrozenBars] = useState<number | null>(null) // keeps the scale steady while dragging
  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const [view, setView] = useState({ start: 0, size: 1 })
  const [fmt, setFmt] = useState<AudioFormat>('wav24')
  const [layerPick, setLayerPick] = useState('')
  const [layerStem, setLayerStem] = useState<Stem>('vocals')
  const [playhead, setPlayhead] = useState<number | null>(null)
  const [quickId, setQuickId] = useState<string | null>(null)
  const [eqOpen, setEqOpen] = useState<Set<string>>(new Set())
  const [nameTemplate, setNameTemplate] = useState<string | null>(null)
  const auditionEl = useRef<HTMLAudioElement>(null)

  // Leaving the view mid-preview must not leave FL Studio running.
  useEffect(() => () => window.tvr.sync.transport({ action: 'stop', posSec: 0, bpm: 120, downbeatSec: 0 }), [])

  const trk = (id: string) => tracks.find((t) => t.track_id === id)
  const ready = ids[0] && ids[1] && ids[0] !== ids[1]

  // Restore the saved arrangement for this pair, or build fresh lanes; keep nothing stale.
  useEffect(() => {
    setCompat(null)
    setConfirmed(false)
    setRestored(false)
    setSavedAt(null)
    setZoom(1)
    setPlayhead(null)
    setQuickId(null)
    loaded.current = false
    edited.current = false
    if (!ready) { hist.reset(EMPTY); return }
    try { localStorage.setItem(LAST_PAIR, JSON.stringify(ids)) } catch { /* private mode */ }
    let stale = false
    const [a, b] = ids.map(trk)
    const fresh = (): Doc => ({
      ...EMPTY, target: a?.analysis?.bpm ? Math.round(foldBpm(a.analysis.bpm) * 10) / 10 : 140,
      lanes: ids.map((id) => ({ track_id: id, key_shift_semitones: 0, stems: {}, regions: [{ start_bar: 1, length_bars: 16, source_offset_bars: 0 }] }))
    })
    const score = (applyShift: boolean): void => {
      if (!(a?.analysis?.key && a.analysis.bpm && b?.analysis?.key && b.analysis.bpm)) return
      api.compat(ids[0], ids[1]).then((c) => {
        if (stale) return
        setCompat(c)
        if (applyShift) hist.replace((d) => ({ ...d, lanes: d.lanes.map((l, i) => (i === 1 ? { ...l, key_shift_semitones: c.suggested_shift_b_semitones } : l)) }))
      }).catch((e) => setError((e as Error).message))
    }
    api.arrangement(ids[0], ids[1]).then((saved) => {
      if (stale) return
      const ok = !!saved && saved.timeline.tracks.length >= 2 && saved.timeline.tracks.length <= 3 && saved.timeline.tracks.slice(0, 2).every((t, i) => t.track_id === ids[i])
      const tl = saved?.timeline
      hist.reset(ok && tl ? toDoc(tl) : fresh())
      loaded.current = true
      setRestored(ok)
      score(!ok)
    }).catch((e) => {
      if (stale) return
      hist.reset(fresh())
      loaded.current = true
      setError((e as Error).message)
      score(true)
    })
    return () => { stale = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids[0], ids[1]])

  // Reopen the last pair once the library has loaded.
  const triedRestore = useRef(false)
  useEffect(() => {
    if (triedRestore.current || ids[0] || tracks.length === 0) return
    triedRestore.current = true
    const p = readLastPair()
    if (p && p[0] !== p[1] && p.every((id) => tracks.some((t) => t.track_id === id))) setIds([p[0], p[1]])
  }, [tracks, ids])

  // Autosave (debounced), flushed if the view closes first.
  const pendingSave = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!ready || !loaded.current || !edited.current || lanes.length < 2) return
    const save = (): void => {
      pendingSave.current = null
      api.saveArrangement(ids[0], ids[1], { ids, timeline: timeline() }).then(() => setSavedAt(Date.now())).catch((e) => setError((e as Error).message))
    }
    pendingSave.current = save
    const h = setTimeout(save, 600)
    return () => clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hist.state])
  useEffect(() => () => pendingSave.current?.(), [])

  // Cmd/Ctrl+Z undo, Shift+Cmd+Z / Ctrl+Y redo (text fields keep their own undo).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const el = e.target as HTMLElement
      if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ['text', 'search'].includes(el.type))) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); hist.undo() }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); hist.redo() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [hist.undo, hist.redo])

  const patchLane = (i: number, f: (l: TimelineTrack) => TimelineTrack, key?: string): void => setLanes((ls) => ls.map((l, j) => (j === i ? f(l) : l)), key)
  const patchStem = (i: number, s: Stem, p: Partial<StemState>): void => {
    const field = Object.keys(p)[0]
    // sliders (gain, EQ) coalesce into one undo step per drag; mute and solo are separate steps
    patchLane(i, (l) => ({ ...l, stems: { ...l.stems, [s]: { ...defStem(), ...l.stems[s], ...p } } }), field.endsWith('_db') ? `stem-${i}-${s}-${field}` : undefined)
  }
  const patchRegion = (i: number, r: number, p: Partial<Region>, key = `region-${i}-${r}`): void =>
    patchLane(i, (l) => ({ ...l, regions: l.regions.map((x, k) => (k === r ? { ...x, ...p } : x)) }), key)

  const naturalBars = Math.max(16, ...lanes.flatMap((l) => l.regions.map((r) => r.start_bar - 1 + r.length_bars)), ...markers.map((m) => m.bar))
  const totalBars = frozenBars ?? naturalBars
  const laneIds = lanes.length >= 2 ? lanes.map((l) => l.track_id) : ids
  const missingStems = laneIds.filter((id) => id && !stemsFor(id))
  const unconfirmed = laneIds.some((id) => { const a = trk(id)?.analysis; return a && !(a.bpm_override || a.key_override) })
  const layer = lanes[2]
  const addLayer = (): void => {
    if (!layerPick) return
    setLanes((ls) => [...ls.slice(0, 2), { track_id: layerPick, only_stem: layerStem, key_shift_semitones: 0, stems: {}, regions: [{ start_bar: 1, length_bars: 16, source_offset_bars: 0 }] }])
  }

  const syncView = (): void => {
    const el = scrollRef.current
    if (el) setView(viewport(el.scrollLeft, el.clientWidth, el.scrollWidth))
  }
  const changeZoom = (next: number, pointerX?: number): void => {
    const el = scrollRef.current
    const z = clampZoom(next)
    if (z === zoom) return
    const left = el ? scrollAfterZoom(el.scrollLeft, pointerX ?? el.clientWidth / 2, zoom, z) : 0
    setZoom(z)
    requestAnimationFrame(() => { if (scrollRef.current) { scrollRef.current.scrollLeft = left; syncView() } })
  }
  useEffect(() => { syncView() }, [zoom, lanes, markers])
  useEffect(() => { try { api.settings().then((s) => setNameTemplate(s.export_name_template || null)).catch(() => undefined) } catch { /* settings unavailable */ } }, [])
  // Ctrl/Cmd + wheel (and trackpad pinch) zooms around the pointer. Needs a non-passive listener to stop page zoom.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      changeZoom(zoom * Math.exp(-e.deltaY * 0.01), e.clientX - el.getBoundingClientRect().left)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const timeline = (): Timeline => ({
    project_id: trk(ids[0])?.project_id ?? 'default', target_bpm: target, tracks: lanes, markers: markers.map((m) => ({ ...m, length_bars: Math.max(0.25, m.length_bars) })), vocal_cleanup: cleanup, match_loudness: match
  })
  const render = async (mode: 'preview' | 'bundle'): Promise<void> => {
    try {
      const j = await api.render(timeline(), mode, fmt, nameTemplate ? { name_template: nameTemplate } : undefined)
      addJob(j)
      setRenderId(j.job_id)
    } catch (e) { setError((e as Error).message) }
  }

  // ---- playhead, split and quick audition
  const canAudition = missingStems.length === 0
  const audition = async (bar: number): Promise<void> => {
    if (!canAudition) return
    if (quickId) void api.cancel(quickId).catch(() => undefined) // a newer click supersedes the one still rendering
    try {
      const j = await api.render(timeline(), 'quick', 'wav16', auditionWindow(bar, totalBars))
      addJob(j)
      setQuickId(j.job_id)
    } catch (e) { setError((e as Error).message) }
  }
  const splitHere = (): void => {
    if (playhead === null || !splittable(lanes, playhead).length) return
    change((d) => ({ ...d, lanes: splitAt(d.lanes, playhead) }))
  }
  const quickJob = jobs.find((j) => j.job_id === quickId)
  const quickFile = quickJob?.status === 'completed' ? quickJob.artifacts.find((p) => /_quick\.wav$/.test(p)) : undefined
  useEffect(() => { if (quickFile) void Promise.resolve(auditionEl.current?.play()).catch(() => undefined) }, [quickFile])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== 's' || e.metaKey || e.ctrlKey || e.altKey || typingTarget(e.target) || playhead === null) return
      e.preventDefault()
      splitHere()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const job = jobs.find((j) => j.job_id === renderId)
  const rendering = !!job && ['queued', 'running'].includes(job.status)
  const preview = job?.status === 'completed' ? job.artifacts.find((p) => PREVIEW_FILE.test(p)) : undefined
  const pct = 100 / totalBars

  // Drag a region (move) or its right edge (resize), snapping to whole bars.
  const dragRegion = (e: React.PointerEvent, i: number, k: number, mode: 'move' | 'resize'): void => {
    e.preventDefault()
    e.stopPropagation()
    const w = gridRef.current?.getBoundingClientRect().width
    if (!w) return
    const barPx = w / totalBars
    const r0 = lanes[i].regions[k]
    const x0 = e.clientX
    setFrozenBars(totalBars)
    const move = (ev: PointerEvent): void => {
      const d = Math.round((ev.clientX - x0) / barPx)
      patchRegion(i, k, mode === 'move' ? { start_bar: Math.max(1, r0.start_bar + d) } : { length_bars: Math.max(1, r0.length_bars + d) })
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setFrozenBars(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const dragFade = (e: React.PointerEvent, i: number, k: number, which: 'fade_in_bars' | 'fade_out_bars'): void => {
    e.preventDefault()
    e.stopPropagation()
    const w = gridRef.current?.getBoundingClientRect().width
    if (!w) return
    const barPx = w / totalBars
    const r0 = lanes[i].regions[k]
    const start = r0[which] ?? 0
    const x0 = e.clientX
    const sign = which === 'fade_in_bars' ? 1 : -1
    const move = (ev: PointerEvent): void => patchRegion(i, k, { [which]: fadeFromDrag(start, sign * (ev.clientX - x0), barPx, r0.length_bars) }, `fade-${i}-${k}-${which}`)
    const up = (): void => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const regionKey = (e: React.KeyboardEvent, i: number, k: number): void => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const r = lanes[i].regions[k]
    patchRegion(i, k, e.shiftKey ? { length_bars: Math.max(1, r.length_bars + d) } : { start_bar: Math.max(1, r.start_bar + d) })
  }
  const addMarkerAt = (e: React.MouseEvent): void => {
    const rect = e.currentTarget.getBoundingClientRect()
    const bar = Math.min(totalBars, Math.floor(((e.clientX - rect.left) / rect.width) * totalBars) + 1)
    setMarkers((ms) => (ms.some((m) => m.bar === bar) ? ms : [...ms, newMarker(bar, `Cue ${ms.length + 1}`)]))
  }

  // Mirror the rendered preview's transport to FL Studio (bar 1 of the render is t=0).
  const syncPreview = (action: 'play' | 'stop' | 'seek', el: HTMLAudioElement): void =>
    window.tvr.sync.transport({ action, posSec: el.currentTime, bpm: target, downbeatSec: 0 })

  return (
    <div className="space-y-3">
      <div className="card space-y-3">
      <div className="grid grid-cols-1 min-[900px]:grid-cols-2 gap-3">
        {[0, 1].map((i) => (
          <label key={i} className="space-y-1 min-w-0 block"><div className="label">Track {i === 0 ? 'A (base)' : 'B'}</div>
            <Select className="w-full" aria-label={i === 0 ? 'Track A' : 'Track B'} value={ids[i]}
              onChange={(v) => setIds((p) => (i === 0 ? [v, p[1]] : [p[0], v]))}
              options={[{ value: '', label: '— choose —' },
                ...tracks.map((t) => ({ value: t.track_id, label: `${t.title} ${t.analysis?.bpm ? `· ${t.analysis.bpm}` : ''} ${t.analysis?.key ?? ''}`.trim() }))]} /></label>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <label className="space-y-1 block"><div className="label">Target BPM</div>
          <input type="number" className="w-24" value={target} onChange={(e) => setTarget(+e.target.value)} /></label>
        <label className="space-y-1 block"><div className="label">Vocal cleanup</div>
          <Select aria-label="Vocal cleanup" value={cleanup} onChange={setCleanup} className="min-w-[8rem]"
            options={[{ value: 'none', label: 'Off' }, { value: 'light', label: 'Light' }, { value: 'heavy', label: 'Heavy' },
              { value: 'spectral', label: 'Spectral de-bleed' }, { value: 'denoise', label: 'Noise reduction' }, { value: 'dereverb', label: 'De-reverb' }]} /></label>
        <button disabled={!ids[0] && !ids[1]} onClick={() => setIds((p) => [p[1], p[0]])} title="Swap A and B">⇄ Swap</button>
        <label className="flex items-center gap-1.5 self-center" title="Bring both tracks to the same integrated loudness before mixing (±12 dB max)">
          <input type="checkbox" checked={match} onChange={(e) => change((d) => ({ ...d, match: e.target.checked }))} />Match loudness
        </label>
        {compat && (
          <div className="text-center px-3 ml-auto">
            <div className={`text-3xl font-semibold ${compat.compatible ? 'text-ok' : 'text-hot'}`}>{Math.round(compat.score * 100)}</div>
            <div className="label">compat</div>
          </div>
        )}
      </div>
      </div>

      {compat && (
        <div className="card text-[12px] flex gap-6 flex-wrap text-sub">
          <span>Camelot <b className="text-ink">{compat.camelot_a}</b> ↔ <b className="text-ink">{compat.camelot_b}</b> (harmonic {Math.round(compat.harmonic_score * 100)}%)</span>
          <span>Tempo gap <b className="text-ink">{compat.tempo_diff_pct}%</b>{compat.tempo_ratio_b !== 1 ? ` using B at ${compat.tempo_ratio_b}×` : ''}</span>
          {compat.suggested_shift_b_semitones !== 0 && <span>Suggested shift for B: <b className="text-accent">{compat.suggested_shift_b_semitones > 0 ? '+' : ''}{compat.suggested_shift_b_semitones} st</b> (applied below)</span>}
        </div>
      )}

      {ready && lanes.length >= 2 && (
        <>
          <div className="flex items-center gap-2 text-[12px] text-mute">
            <button className="!py-0.5" disabled={!hist.canUndo} onClick={hist.undo} title="Undo (⌘Z)" aria-label="Undo">↶ Undo</button>
            <button className="!py-0.5" disabled={!hist.canRedo} onClick={hist.redo} title="Redo (⇧⌘Z)" aria-label="Redo">↷ Redo</button>
            <span role="status">{savedAt ? 'Saved' : restored ? 'Restored your saved arrangement' : 'Edits are saved automatically'}</span>
            <VersionsMenu a={ids[0]} b={ids[1]} onError={setError} onLoad={(tl) => {
              if (tl.tracks.length < 2 || tl.tracks[0].track_id !== ids[0] || tl.tracks[1].track_id !== ids[1]) { setError('That version belongs to a different pair of tracks.'); return }
              change(() => toDoc(tl))
            }} getDoc={() => ({ ids, timeline: timeline() })} />
            <span className="flex-1" />
            <span aria-live="polite">{playhead === null ? 'Click a lane to set the playhead and hear from there' : `Playhead: bar ${playhead}`}</span>
            <button className="!py-0.5" disabled={playhead === null || !splittable(lanes, playhead ?? 0).length} onClick={splitHere} title="Cut every region under the playhead in two (S)">✂ Split at playhead</button>
            <button className="!py-0.5" disabled={playhead === null || !canAudition} onClick={() => playhead !== null && void audition(playhead)}
              title={canAudition ? 'Render about 16 bars from the playhead and play them' : 'Separate the stems first'}>▶ Audition</button>
          </div>
          {quickJob && (quickJob.status === 'queued' || quickJob.status === 'running') && <div role="status" className="text-[12px] text-mute">Rendering audition… {Math.round(quickJob.progress * 100)}%</div>}
          {quickJob?.status === 'failed' && <div role="alert" className="text-[12px] text-hot">Audition failed: {quickJob.message}</div>}
          {quickFile && <audio ref={auditionEl} aria-label="Audition player" controls autoPlay src={fileUrl(quickFile)} className="w-full h-8" />}
          <div className="card">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <div className="label flex-1 min-w-[12rem]">Timeline · {totalBars} bars @ {target} BPM <span className="normal-case text-mute">· drag regions, drag right edge to resize, click ruler to add a marker</span></div>
              <div className="flex items-center gap-1" role="group" aria-label="Timeline zoom">
                <button className="!py-0 !px-2" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => changeZoom(zoom / 1.5)}>−</button>
                <span className="font-mono text-[12px] text-sub w-9 text-center" aria-live="polite">×{zoom % 1 ? zoom.toFixed(1) : zoom}</span>
                <button className="!py-0 !px-2" aria-label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => changeZoom(zoom * 1.5)}>+</button>
                <button className="!py-0 !px-2" aria-label="Fit whole arrangement" disabled={zoom === 1} onClick={() => changeZoom(1)}>Fit</button>
              </div>
            </div>
            {zoom > 1 && (
              <div className="mb-2">
                <TimelineMinimap lanes={lanes.map((l) => l.regions.map((r) => ({ start: r.start_bar, len: r.length_bars })))} colors={COLORS}
                  markers={markers.map((m) => m.bar)} totalBars={totalBars} view={view}
                  onSeek={(f) => { const el = scrollRef.current; if (el) { el.scrollLeft = scrollForClick(f, el.clientWidth, el.scrollWidth); syncView() } }} />
              </div>
            )}
            <div ref={scrollRef} className="overflow-x-auto" onScroll={syncView}>
            <div className="relative" ref={gridRef} style={{ width: `${zoom * 100}%` }}>
              <div className="relative h-5 border-b border-edge text-[10px] text-mute cursor-copy" onClick={addMarkerAt} title="Click to add a marker at this bar">
                {Array.from({ length: Math.ceil(totalBars / rulerStep(zoom)) }, (_, k) => (
                  <span key={k} className="absolute" style={{ left: `${k * rulerStep(zoom) * pct}%` }}>{k * rulerStep(zoom) + 1}</span>
                ))}
                {markers.map((m, i) => (
                  <span key={i} className="absolute -top-0.5 text-hot whitespace-nowrap" style={{ left: `${(m.bar - 1) * pct}%` }}>⚑ {m.label}</span>
                ))}
              </div>
              {lanes.map((l, i) => (
                <div key={l.track_id} className="relative h-9 mt-1 bg-bg rounded cursor-pointer" data-testid="lane"
                  onPointerDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    const r = e.currentTarget.getBoundingClientRect()
                    if (!r.width) return
                    const bar = snapBar(1 + ((e.clientX - r.left) / r.width) * totalBars, 0.25)
                    setPlayhead(bar)
                    void audition(bar)
                  }}>
                  {placeCues(trk(l.track_id)?.analysis, trk(l.track_id)?.analysis?.cues ?? [], l.regions).map((c, n) => (
                    <button key={n} className="absolute -top-0.5 z-10 !min-h-0 !py-0 !px-1 !text-[9px] leading-none !rounded-sm !border-hot/60 !bg-hot/10 text-hot whitespace-nowrap"
                      style={{ left: `${(c.bar - 1) * pct}%` }} aria-label={`Cue ${c.label} at bar ${c.bar}: add marker`} title={`${c.label} (bar ${c.bar}) · click to add a marker here`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => setMarkers((ms) => (ms.some((m) => Math.abs(m.bar - c.bar) < 0.01) ? ms : [...ms, newMarker(Math.max(1, c.bar), c.label)]))}>⚑ {c.label}</button>
                  ))}
                  {l.regions.map((r, k) => (
                    <div key={k} tabIndex={0} role="group" aria-label={`${trk(l.track_id)?.title} region, bar ${r.start_bar}, ${r.length_bars} bars. Arrow keys move, shift+arrows resize.`}
                      className="absolute top-1 bottom-1 rounded text-[10px] pl-1 pr-2 truncate text-white cursor-grab active:cursor-grabbing select-none touch-none focus-visible:ring-2 focus-visible:ring-accent"
                      style={{ left: `${(r.start_bar - 1) * pct}%`, width: `${r.length_bars * pct}%`, background: COLORS[i] + 'cc' }}
                      onPointerDown={(e) => dragRegion(e, i, k, 'move')} onKeyDown={(e) => regionKey(e, i, k)}>
                      {(r.fade_in_bars ?? 0) > 0 && <span data-testid="fade-in-ramp" className="absolute top-0 bottom-0 left-0 bg-black/35 pointer-events-none" style={{ width: `${((r.fade_in_bars ?? 0) / r.length_bars) * 100}%`, clipPath: 'polygon(0 0, 100% 0, 0 100%)' }} />}
                      {(r.fade_out_bars ?? 0) > 0 && <span data-testid="fade-out-ramp" className="absolute top-0 bottom-0 right-0 bg-black/35 pointer-events-none" style={{ width: `${((r.fade_out_bars ?? 0) / r.length_bars) * 100}%`, clipPath: 'polygon(0 0, 100% 0, 100% 100%)' }} />}
                      {trk(l.track_id)?.title}
                      <span data-testid="fade-in-handle" title="Drag to fade in" className="absolute top-0 w-2 h-2 -translate-x-1/2 rounded-full bg-white/90 cursor-ew-resize"
                        style={{ left: `${((r.fade_in_bars ?? 0) / r.length_bars) * 100}%` }} onPointerDown={(e) => dragFade(e, i, k, 'fade_in_bars')} />
                      <span data-testid="fade-out-handle" title="Drag to fade out" className="absolute top-0 w-2 h-2 translate-x-1/2 rounded-full bg-white/90 cursor-ew-resize"
                        style={{ right: `${((r.fade_out_bars ?? 0) / r.length_bars) * 100}%` }} onPointerDown={(e) => dragFade(e, i, k, 'fade_out_bars')} />
                      <span className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-white/30 rounded-r"
                        onPointerDown={(e) => dragRegion(e, i, k, 'resize')} aria-hidden="true" />
                    </div>
                  ))}
                </div>
              ))}
              {markers.map((m, i) => <div key={i} className="absolute top-0 bottom-0 w-px bg-hot/60" style={{ left: `${(m.bar - 1) * pct}%` }} />)}
              {playhead !== null && <div data-testid="playhead" className="absolute top-0 bottom-0 w-0.5 bg-ink/80 pointer-events-none z-20" style={{ left: `${(playhead - 1) * pct}%` }} />}
            </div>
            </div>
          </div>

          <div className="card flex flex-wrap items-center gap-2">
            <div className="label">Layer</div>
            {layer ? (
              <>
                <span className="flex-1 min-w-0 truncate"><b>{trk(layer.track_id)?.title}</b> · {layer.only_stem} only</span>
                <button className="danger !py-0.5" onClick={() => setLanes((ls) => ls.slice(0, 2))}>Remove layer</button>
              </>
            ) : (
              <>
                <span className="text-mute text-[12px] flex-1 min-w-[10rem]">Add one stem of a third track (a lead, a drum loop…) on top of the mashup.</span>
                <Select aria-label="Layer track" value={layerPick} onChange={setLayerPick} className="min-w-[8rem]"
                  options={[{ value: '', label: '— third track —' }, ...tracks.filter((t) => !ids.includes(t.track_id)).map((t) => ({ value: t.track_id, label: t.title ?? t.track_id }))]} />
                <Select aria-label="Layer stem" value={layerStem} onChange={setLayerStem} className="min-w-[6rem]"
                  options={STEMS.map((s) => ({ value: s, label: s }))} />
                <button className="!py-0.5" disabled={!layerPick} onClick={addLayer}>Add layer</button>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
            {lanes.map((l, i) => (
              <div key={l.track_id} className="card space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: COLORS[i] }} />
                  <b className="truncate flex-1">{trk(l.track_id)?.title}{l.only_stem ? ` · ${l.only_stem} layer` : ''}</b>
                  <span className="label">Pitch</span>
                  <input type="number" step={1} min={-12} max={12} className="w-16" value={l.key_shift_semitones}
                    onChange={(e) => patchLane(i, (x) => ({ ...x, key_shift_semitones: +e.target.value }))} />
                  <span className="text-mute">st</span>
                </div>
                <div className="space-y-1">
                  {(l.only_stem ? [l.only_stem] : STEMS).map((s) => {
                    const st = { ...defStem(), ...l.stems[s] }
                    const eqKey = `${i}-${s}`
                    const eqOn = !!(st.eq_low_db || st.eq_mid_db || st.eq_high_db)
                    return (
                      <div key={s} className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="w-14 capitalize">{s}</span>
                        <button className={`!px-2 !py-0 ${st.mute ? '!bg-hot/15 !border-hot text-hot' : ''}`} onClick={() => patchStem(i, s, { mute: !st.mute })}>M</button>
                        <button className={`!px-2 !py-0 ${st.solo ? '!bg-ok/15 !border-ok text-ok' : ''}`} onClick={() => patchStem(i, s, { solo: !st.solo })}>S</button>
                        <input type="range" min={-24} max={6} step={0.5} className="flex-1" value={st.gain_db} onChange={(e) => patchStem(i, s, { gain_db: +e.target.value })} />
                        <span className="w-14 text-right font-mono text-sub">{st.gain_db} dB</span>
                        <button className={`!px-2 !py-0 ${eqOn ? '!border-accent text-accent' : ''}`} aria-expanded={eqOpen.has(eqKey)} aria-label={`EQ ${s}`}
                          onClick={() => setEqOpen((o) => { const n = new Set(o); n.has(eqKey) ? n.delete(eqKey) : n.add(eqKey); return n })}>EQ{eqOn ? '•' : ''}</button>
                      </div>
                      {eqOpen.has(eqKey) && (
                        <div className="flex items-center gap-3 pl-16 text-[11px] text-mute" role="group" aria-label={`${s} EQ`}>
                          {([['eq_low_db', 'Low 120 Hz'], ['eq_mid_db', 'Mid 1 kHz'], ['eq_high_db', 'High 6 kHz']] as const).map(([f, label]) => (
                            <label key={f} className="flex items-center gap-1">{label}
                              <input type="range" aria-label={`${s} ${label}`} min={-12} max={12} step={0.5} className="w-20" value={st[f] ?? 0} onChange={(e) => patchStem(i, s, { [f]: +e.target.value })} />
                              <span className="w-10 font-mono text-sub text-right">{(st[f] ?? 0) > 0 ? '+' : ''}{st[f] ?? 0}</span>
                            </label>
                          ))}
                          <button className="!py-0 !px-1.5" disabled={!eqOn} onClick={() => patchLane(i, (x) => ({ ...x, stems: { ...x.stems, [s]: { ...defStem(), ...x.stems[s], eq_low_db: 0, eq_mid_db: 0, eq_high_db: 0 } } }))}>Flat</button>
                        </div>
                      )}
                      </div>
                    )
                  })}
                </div>
                <div className="space-y-1">
                  <div className="label">Regions (bars, 1-based)</div>
                  {l.regions.map((r, k) => (
                    <div key={k} className="flex items-center gap-1.5">
                      {([['start_bar', 'start'], ['length_bars', 'length'], ['source_offset_bars', 'src off'], ['fade_in_bars', 'fade in'], ['fade_out_bars', 'fade out']] as const).map(([f, name]) => (
                        <label key={f} className="flex items-center gap-1 text-mute">{name}
                          <input type="number" aria-label={`${name} (bars)`} step={f.startsWith('fade') ? 0.25 : 1} className="w-14" value={r[f] ?? 0}
                            onChange={(e) => patchRegion(i, k, { [f]: f.startsWith('fade') ? Math.min(16, Math.max(0, +e.target.value || 0)) : Math.max(f === 'length_bars' ? 1 : f === 'start_bar' ? 1 : 0, +e.target.value) })} />
                        </label>
                      ))}
                      <button className="!py-0 !px-1.5" title="Duplicate after this region" aria-label="Duplicate region"
                        onClick={() => patchLane(i, (x) => ({ ...x, regions: [...x.regions, { ...r, start_bar: r.start_bar + r.length_bars }] }))}>⧉</button>
                      <button className="danger !py-0 !px-1.5" aria-label="Remove region" onClick={() => patchLane(i, (x) => ({ ...x, regions: x.regions.filter((_, j) => j !== k) }))}>✕</button>
                    </div>
                  ))}
                  <button className="!py-0.5" onClick={() => patchLane(i, (x) => ({ ...x, regions: [...x.regions, { start_bar: totalBars + 1, length_bars: 8, source_offset_bars: 0 }] }))}>+ Region</button>
                </div>
              </div>
            ))}
          </div>

          <div className="card space-y-2">
            <div className="flex items-center gap-2">
              <div className="label flex-1">Markers</div>
              <button className="!py-0.5" onClick={() => setMarkers((m) => [...m, newMarker(9, 'Em swap', 'swap')])}>+ Marker</button>
            </div>
            <div className="text-[11px] text-mute">Cut and crossfade hand the mix from A to B and are baked into the stems; risers (filter sweep, drum roll) build into the marker and are added to the stereo preview only.</div>
            {markers.map((m, i) => (
              <div key={i} className="flex items-center gap-2">
                <input type="number" aria-label="Marker bar" className="w-16" min={1} value={m.bar} onChange={(e) => setMarkers((ms) => ms.map((x, j) => (j === i ? { ...x, bar: Math.max(1, +e.target.value) } : x)), `marker-bar-${i}`)} />
                <input className="flex-1 min-w-[6rem]" aria-label="Marker label" value={m.label} onChange={(e) => setMarkers((ms) => ms.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)), `marker-label-${i}`)} />
                <Select aria-label="Marker type" value={m.type} className="min-w-[6.5rem]"
                  onChange={(v) => setMarkers((ms) => ms.map((x, j) => (j === i ? { ...x, type: v } : x)))}
                  options={(['cue', 'transition', 'swap'] as const).map((v) => ({ value: v, label: v }))} />
                <span title="Audible transition that ends at this marker's bar">
                  <Select aria-label="Transition effect" value={m.preset} className="min-w-[9rem]"
                    onChange={(v) => setMarkers((ms) => ms.map((x, j) => (j === i ? { ...x, preset: v } : x)))}
                    options={PRESETS.map(([v, label]) => ({ value: v, label }))} />
                </span>
                {m.preset !== 'none' && m.preset !== 'cut' && (
                  <label className="flex items-center gap-1 text-mute">over
                    <input type="number" aria-label="Transition length in bars" className="w-14" min={0.25} max={16} step={0.25} value={m.length_bars}
                      onChange={(e) => setMarkers((ms) => ms.map((x, j) => (j === i ? { ...x, length_bars: Math.min(16, Math.max(0, +e.target.value)) } : x)), `marker-len-${i}`)} />bars
                  </label>
                )}
                <button className="danger !py-0 !px-1.5" aria-label="Remove marker" onClick={() => setMarkers((ms) => ms.filter((_, j) => j !== i))}>✕</button>
              </div>
            ))}
          </div>

          <div className="card space-y-2">
            {missingStems.length > 0 && <div className="text-hot">Separate stems first for: {missingStems.map((id) => trk(id)?.title).join(', ')}</div>}
            {unconfirmed && (
              <label className="flex items-center gap-2 text-ink">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                I've checked the auto-detected BPM/key of both tracks (or set overrides) — locks in tempo stretch &amp; pitch shift
              </label>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button className="primary" disabled={missingStems.length > 0 || (unconfirmed && !confirmed)} onClick={() => render('preview')}>Render preview</button>
              <button disabled={missingStems.length > 0 || (unconfirmed && !confirmed)} onClick={() => render('bundle')}>Export DAW bundle</button>
              <label className="flex items-center gap-1.5 text-mute">Format
                <Select aria-label="Export format" value={fmt} onChange={setFmt} className="min-w-[9rem]"
                  options={FORMATS.map(([v, l]) => ({ value: v, label: l }))} />
              </label>
              {job && <span className="text-sub flex items-center gap-1.5">{rendering && <Spinner />}{job.status} · {Math.round(job.progress * 100)}% · {job.message}</span>}
              {job?.status === 'completed' && job.artifacts[0] && <button onClick={() => window.tvr.reveal(job.artifacts[0])}>Reveal</button>}
              {job?.status === 'completed' && <PluginButton artifacts={job.artifacts} />}
              {job?.status === 'completed' && job.artifacts.length > 0 && (
                <FlButton files={job.artifacts.map((p) => ({ src: p, name: p.split('/').pop() ?? p }))} />
              )}
            </div>
            {fmt !== 'wav24' && fmt !== 'wav16' && <div className="text-[11px] text-mute">Compressed and FLAC exports suit sharing and DAW import; the Mashup Player plugin loads WAV bundles only.</div>}
            {rendering && job && <ProgressBar className="anim-drop" value={job.progress} indeterminate={job.status === 'queued'} />}
            {preview && (
              <audio controls src={fileUrl(preview)} className="w-full"
                onPlay={(e) => syncPreview('play', e.currentTarget)} onPause={(e) => syncPreview('stop', e.currentTarget)}
                onSeeked={(e) => syncPreview(e.currentTarget.paused ? 'seek' : 'play', e.currentTarget)}
                onEnded={(e) => syncPreview('stop', e.currentTarget)} />
            )}
            {job?.status === 'completed' && job.artifacts.length > 0 && (
              <div className="text-[12px] space-y-0.5">
                {job.artifacts.map((p) => (
                  <div key={p} className="flex gap-2 items-center">
                    <span className="truncate flex-1 font-mono text-sub cursor-grab" draggable title="Drag into FL Studio"
                      onDragStart={(e) => { e.preventDefault(); window.tvr.startDrag(p) }}>⠿ {p.split('/').pop()}</span>
                    <button className="!py-0" onClick={() => window.tvr.reveal(p)}>Reveal</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      {!ready && <div className="text-mute p-10 text-center">Pick two different tracks to build a 2-in-1 mashup.</div>}
    </div>
  )
}
