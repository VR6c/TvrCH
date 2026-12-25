import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Progression } from '../types'

/** Common chord loops, realised in the track's key. Picking one fills the chord draft (it is not saved until you save). */
export function ProgressionPicker({ keyName, onPick }: { keyName: string | null; onPick(chords: string[]): void }): JSX.Element {
  const [items, setItems] = useState<Progression[]>([])
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!open || !keyName) return
    let alive = true
    setFailed(false)
    api.progressions(keyName, all).then((l) => { if (alive) setItems(l) }).catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [open, keyName, all])

  return (
    <div className="space-y-1.5">
      <button className="!py-0.5" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide progressions' : 'Browse progressions'}</button>
      {open && !keyName && <div className="text-[12px] text-mute">Analyze the track or set its key to see progressions in that key.</div>}
      {open && keyName && (
        <div className="space-y-1.5">
          <label className="flex items-center gap-1.5 text-[12px] text-mute">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Also show the other mode, transposed to {keyName}
          </label>
          {failed && <div role="alert" className="text-[12px] text-hot">Could not load the progression library.</div>}
          <ul className="grid grid-cols-1 min-[900px]:grid-cols-2 gap-1.5 max-h-56 overflow-y-auto" aria-label={`Progressions in ${keyName}`}>
            {items.map((p) => (
              <li key={p.id}>
                <button className="w-full text-left !py-1" title={p.desc} onClick={() => { onPick(p.chords); setOpen(false) }}>
                  <span className="font-medium">{p.name}</span> <span className="text-[10px] text-mute">{p.numerals}</span>
                  <span className="block font-mono text-[12px] text-accent">{p.chords.join('  ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
