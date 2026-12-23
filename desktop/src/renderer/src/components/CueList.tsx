import { useState } from 'react'
import { fmtTime, parseTime } from '../cues'
import type { Cue } from '../types'

/** Named cue points on a track (drop, vocal in…). They follow the track into mashups as flags on its timeline lane. */
export function CueList({ cues, duration, onChange }: { cues: Cue[]; duration: number; onChange(c: Cue[]): void }): JSX.Element | null {
  const [draft, setDraft] = useState<Record<number, string>>({})
  if (!cues.length) return null
  const edit = (i: number, patch: Partial<Cue>): void => onChange(cues.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  return (
    <div className="card space-y-2">
      <div className="label">Cue points · shown on the mashup timeline</div>
      <ul className="space-y-1">
        {cues.map((c, i) => (
          <li key={i} className="flex items-center gap-2">
            <input className="w-20 font-mono" aria-label={`Cue ${i + 1} time`} value={draft[i] ?? fmtTime(c.sec)}
              onChange={(e) => setDraft((d) => ({ ...d, [i]: e.target.value }))}
              onBlur={() => {
                const t = parseTime(draft[i] ?? '')
                setDraft((d) => { const { [i]: _drop, ...rest } = d; return rest })
                if (t !== null && t !== c.sec) edit(i, { sec: Math.min(duration, t) })
              }} />
            <input className="flex-1 min-w-0" aria-label={`Cue ${i + 1} label`} maxLength={40} defaultValue={c.label}
              onBlur={(e) => { const label = e.target.value.trim(); if (label && label !== c.label) edit(i, { label }) }} />
            <button className="danger !py-0 !px-1.5" aria-label={`Remove cue ${i + 1}`} onClick={() => onChange(cues.filter((_, j) => j !== i))}>✕</button>
          </li>
        ))}
      </ul>
    </div>
  )
}
