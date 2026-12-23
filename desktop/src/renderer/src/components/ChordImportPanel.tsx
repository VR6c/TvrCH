import { useEffect, useState } from 'react'
import { api } from '../api'
import { fileSafe } from '../format'
import { useStore } from '../store'
import type { ChordImport, MidiStyle } from '../types'
import { FlButton } from './FlButton'
import { MidiPreview } from './MidiPreview'
import { PianoRoll } from './PianoRoll'
import { Select } from './Select'

export function ChordImportPanel({ projectId, name }: { projectId: string; name: string }): JSX.Element {
  const { addJob, setError, jobs } = useStore()
  const [found, setFound] = useState<ChordImport | null>(null)
  const [file, setFile] = useState('')
  const [styles, setStyles] = useState<MidiStyle[]>([])
  const [style, setStyle] = useState('')
  const [jobId, setJobId] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [saved, setSaved] = useState<string[]>([])

  useEffect(() => { api.midiStyles().then((s) => { setStyles(s); setStyle(s[0]?.name ?? '') }).catch(() => undefined) }, [])
  const chosen = styles.find((s) => s.name === style)
  const job = jobs.find((j) => j.job_id === jobId)
  const out = [...(job?.status === 'completed' ? job.artifacts : []), ...saved]

  const pick = async (): Promise<void> => {
    try {
      const path = await window.tvr.openMidi()
      if (!path) return
      setFound(await api.importChords(path, await window.tvr.readPickedMidi(path)))
      setFile(path.split('/').pop() ?? path)
      setJobId(null)
      setSaved([])
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const go = async (): Promise<void> => {
    if (!found || !chosen) return
    try {
      const j = await api.midi({
        project_id: projectId,
        draft: true,
        name: `${fileSafe(name, 'chords', 30)}_${chosen.name}`,
        spec: { ...chosen.fields, bpm: found.bpm, bars: found.bars, key: found.key, chords: found.chords }
      })
      setJobId(j.job_id)
      addJob(j)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <div className="label flex-1">Import chords from a MIDI file → generate in a style</div>
        <button onClick={pick}>Import .mid…</button>
      </div>
      {found && (
        <>
          <div className="text-[12px] text-sub">
            {file} · {found.bpm} BPM · {found.key} · {found.time_signature.join('/')} · {found.bars} bars
          </div>
          {found.warnings.map((w) => <div key={w} className="text-[12px] text-hot">{w}</div>)}
          <div className="flex flex-wrap gap-1.5" aria-label="Detected chords">
            {found.chords.map((c, i) => (
              <span key={i} className="px-2 py-0.5 rounded bg-sunken text-[12px] font-mono" title={`bar ${c.bar}, beat ${c.beat_offset + 1}`}>
                {c.symbol}<span className="text-mute"> {found.numerals[i]}</span>
              </span>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2"><span className="label">Style</span>
              <Select aria-label="Style" className="w-48" value={style} onChange={setStyle}
                options={[...new Set(styles.map((s) => s.category ?? 'Other'))].flatMap((cat) =>
                  styles.filter((s) => (s.category ?? 'Other') === cat).map((s) => ({ value: s.name, label: s.label, group: cat })))} /></label>
            <span className="text-[12px] text-mute flex-1 min-w-[10rem]">{chosen?.desc}</span>
            <button className="primary" disabled={!chosen} onClick={go}>Generate in style</button>
          </div>
        </>
      )}
      {out.length > 0 && (
        <div className="text-[12px] space-y-0.5">
          {out.map((p) => (
            <div key={p} className="flex gap-2 items-center">
              <span className="truncate flex-1 font-mono text-sub cursor-grab" draggable title="Drag into your DAW"
                onDragStart={(e) => { e.preventDefault(); window.tvr.startDrag(p) }}>⠿ {p.split('/').pop()}</span>
              <MidiPreview path={p} onError={setError} />
              <button className="!py-0" aria-label={`Edit ${p.split('/').pop()}`} onClick={() => setEditing(p)}>Edit</button>
              <button className="!py-0" onClick={() => window.tvr.reveal(p)}>Reveal</button>
            </div>
          ))}
          <FlButton files={out.map((p) => ({ src: p, name: p.split('/').pop() ?? p }))} label="Export .mid…" alwaysAsk />
        </div>
      )}
      {editing && (
        <PianoRoll path={editing} projectId={projectId} onError={setError} onClose={() => setEditing(null)}
          onSaved={(f) => setSaved((l) => (l.includes(f) ? l : [...l, f]))} />
      )}
    </div>
  )
}
