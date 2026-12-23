import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { useStore } from '../store'
import type { Track } from '../types'
import { ProgressBar, Spinner } from './Progress'
import { Select } from './Select'

type Sort = 'added' | 'name' | 'bpm' | 'key'

/** Camelot wheel order (1A, 1B, 2A…) so neighbouring keys sit together; unknown keys sort last. */
const camelotRank = (t: Track): number => {
  const m = /^(\d+)([AB])$/.exec(t.analysis?.camelot ?? '')
  return m ? +m[1] * 2 + (m[2] === 'B' ? 1 : 0) : Infinity
}

export function Library({ onPick }: { onPick?: () => void }): JSX.Element {
  const { tracks, selectedId, select, ingestPaths, jobs, stemsFor, addJob, setError } = useStore()
  const [over, setOver] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>('added')
  const [bpmMin, setBpmMin] = useState('')
  const [bpmMax, setBpmMax] = useState('')
  const [fitsSelected, setFitsSelected] = useState(false)
  const [fits, setFits] = useState<Track[] | null>(null)
  const selectedTrack = tracks.find((t) => t.track_id === selectedId)
  const canFit = !!(selectedTrack?.analysis?.bpm && selectedTrack.analysis.key)

  // Server-scored matches for the selected track (harmonic + tempo, half/double-time aware).
  useEffect(() => {
    if (!fitsSelected || !selectedId || !canFit) { setFits(null); return }
    let stale = false
    api.compatibleWith(selectedId).then((r) => { if (!stale) setFits(r) }).catch((e) => setError((e as Error).message))
    return () => { stale = true }
  }, [fitsSelected, selectedId, canFit, tracks, setError])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const lo = bpmMin ? +bpmMin : -Infinity
    const hi = bpmMax ? +bpmMax : Infinity
    const fitIds = fitsSelected && fits ? new Map(fits.map((f) => [f.track_id, f.compat])) : null
    const list = tracks.filter((t) => {
      const a = t.analysis
      if (fitIds && !fitIds.has(t.track_id)) return false
      if ((bpmMin || bpmMax) && !(a?.bpm && a.bpm >= lo && a.bpm <= hi)) return false
      return !q || [t.title, a?.key, a?.camelot, a?.bpm ? String(a.bpm) : ''].some((f) => f?.toLowerCase().includes(q))
    })
    const by: Record<Sort, (a: Track, b: Track) => number> = {
      added: () => 0,
      name: (a, b) => (a.title ?? '').localeCompare(b.title ?? ''),
      bpm: (a, b) => (a.analysis?.bpm ?? Infinity) - (b.analysis?.bpm ?? Infinity),
      key: (a, b) => camelotRank(a) - camelotRank(b)
    }
    if (fitIds) return [...list].sort((a, b) => (fitIds.get(b.track_id)?.score ?? 0) - (fitIds.get(a.track_id)?.score ?? 0))
    return [...list].sort(by[sort])
  }, [tracks, query, sort, bpmMin, bpmMax, fitsSelected, fits])
  const scoreOf = (id: string): number | undefined => (fitsSelected ? fits?.find((f) => f.track_id === id)?.compat?.score : undefined)

  // Queue analysis / stem separation for everything that still lacks it, skipping work already in flight.
  const busy = (type: string, id: string): boolean =>
    jobs.some((j) => j.type === type && j.track_id === id && (j.status === 'queued' || j.status === 'running'))
  const todo = tracks.flatMap((t) => [
    ...(!t.analysis?.bpm && !busy('analyze', t.track_id) ? [{ t, kind: 'analyze' as const }] : []),
    ...(!stemsFor(t.track_id) && !busy('separate', t.track_id) ? [{ t, kind: 'separate' as const }] : [])
  ])
  const processAll = async (): Promise<void> => {
    for (const { t, kind } of todo) {
      try { addJob(await (kind === 'analyze' ? api.analyze(t.track_id) : api.separate(t.track_id))) }
      catch (e) { setError((e as Error).message); return }
    }
  }

  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    setOver(false)
    const paths = Array.from(e.dataTransfer.files).map((f) => window.tvr.pathForFile(f)).filter(Boolean)
    void ingestPaths(paths)
  }
  const scanFolder = async (): Promise<void> => {
    const dir = await window.tvr.openFolder()
    if (!dir) return
    try { addJob(await api.scan(dir)) } catch (e) { setError((e as Error).message) }
  }
  const lastScan = jobs.find((j) => j.type === 'scan' && j.status === 'completed')
  const scanning = jobs.find((j) => j.type === 'scan' && (j.status === 'queued' || j.status === 'running'))
  const ingesting = jobs.filter((j) => j.type === 'ingest' && ['queued', 'running'].includes(j.status)).length

  return (
    <div className="h-full flex flex-col" onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
      <div className="p-3 sm:p-4">
        <button className="primary w-full" onClick={async () => void ingestPaths(await window.tvr.openAudio())}>
          + Add audio
        </button>
        <button className="w-full mt-1.5" onClick={scanFolder} disabled={!!scanning}
          title="Index every audio file in a folder (and subfolders), detecting BPM and key">
          {scanning ? `Scanning… ${Math.round(scanning.progress * 100)}%` : 'Scan folder'}
        </button>
        {scanning && <div className="mt-1.5"><ProgressBar value={scanning.progress} /><div className="text-[11px] text-mute mt-1 truncate">{scanning.message}</div></div>}
        {!scanning && lastScan && <div className="mt-1.5 text-[11px] text-mute break-words" title="Result of the last folder scan">Last scan: {lastScan.message}</div>}
        <div className={`mt-2 border border-dashed rounded-lg p-3 text-center text-mute transition-colors ${over ? 'border-accent bg-accent/5 text-accent' : 'border-edge'}`}>
          {ingesting
            ? <div className="space-y-2"><div className="flex items-center justify-center gap-2 text-accent"><Spinner />Importing {ingesting}…</div><ProgressBar value={0} indeterminate /></div>
            : 'Drop WAV / MP3 / FLAC / M4A here'}
        </div>
      </div>
      {tracks.length > 1 && (
        <div className="px-3 pb-2 space-y-1.5">
          <div className="flex gap-1.5">
            <input type="search" className="flex-1 min-w-0" placeholder="Search title, key, bpm…" aria-label="Search library"
              value={query} onChange={(e) => setQuery(e.target.value)} />
            <Select value={sort} onChange={setSort} aria-label="Sort library" className="w-24"
              options={[{ value: 'added', label: 'Added' }, { value: 'name', label: 'Name' }, { value: 'bpm', label: 'BPM' }, { value: 'key', label: 'Key' }]} />
          </div>
          <div className="flex flex-wrap gap-1.5 items-center text-[12px] text-mute">
            <input type="number" className="w-16" placeholder="BPM ≥" aria-label="Minimum BPM" value={bpmMin} onChange={(e) => setBpmMin(e.target.value)} />
            <input type="number" className="w-16" placeholder="BPM ≤" aria-label="Maximum BPM" value={bpmMax} onChange={(e) => setBpmMax(e.target.value)} />
            <label className={`flex items-center gap-1 ml-auto whitespace-nowrap ${canFit ? '' : 'opacity-50'}`}
              title={canFit ? 'Show only tracks that mix well with the selected one, best first' : 'Select an analyzed track first'}>
              <input type="checkbox" disabled={!canFit} checked={fitsSelected && canFit} onChange={(e) => setFitsSelected(e.target.checked)} />
              Fits selected
            </label>
          </div>
          {todo.length > 0 && (
            <button className="w-full !py-0.5 text-[12px]" onClick={processAll}
              title="Runs analysis and stem separation for every track that still needs them">
              Process all ({todo.length} job{todo.length === 1 ? '' : 's'})
            </button>
          )}
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-1.5">
        {shown.map((t, i) => {
          const a = t.analysis
          return (
            <button key={t.track_id} style={{ '--d': `${Math.min(i, 10) * 30}ms` } as React.CSSProperties} onClick={() => { select(t.track_id); onPick?.() }}
              className={`anim-rise w-full text-left !px-3 !py-2 !shadow-none ${selectedId === t.track_id ? '!border-accent/60 !bg-accent/10 ring-1 ring-accent/20' : '!bg-transparent !border-transparent hover:!bg-panel hover:!border-edge'}`}>
              <div className="truncate font-medium">{t.title}</div>
              <div className="flex flex-wrap gap-x-2 mt-0.5 text-[11px] text-mute font-mono">
                <span>{a?.bpm ? `${a.bpm} bpm` : 'no bpm'}</span>
                <span>{a?.key ? `${a.key} ${a.camelot}` : 'no key'}</span>
                {scoreOf(t.track_id) !== undefined && <span className="text-accent">{Math.round(scoreOf(t.track_id)! * 100)}% fit</span>}
                <span className={stemsFor(t.track_id) ? 'text-ok' : ''}>{stemsFor(t.track_id) ? '4 stems' : 'no stems'}</span>
              </div>
            </button>
          )
        })}
        {tracks.length === 0 && <div className="text-mute text-center mt-6">Library is empty</div>}
        {tracks.length > 0 && shown.length === 0 && <div className="text-mute text-center mt-6">{fitsSelected ? 'Nothing fits the selected track' : 'No tracks match the filters'}</div>}
      </div>
    </div>
  )
}
