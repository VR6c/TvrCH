import { useEffect, useState } from 'react'
import { api } from '../api'
import { replaceChord, splitChords } from '../chordText'
import type { ChordSuggestions } from '../types'

/** Pick a chord in the draft and swap it for a suggested alternative, with the musical reason shown. */
export function ChordSuggest({ text, keyName, onChange }: { text: string; keyName: string | null; onChange(text: string): void }): JSX.Element | null {
  const chords = splitChords(text)
  const signature = `${keyName ?? ''}|${chords.join(' ')}`
  const [index, setIndex] = useState<number | null>(null)
  const [data, setData] = useState<{ sig: string; list: ChordSuggestions[] } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (index === null || data?.sig === signature || !chords.length) return
    let alive = true
    setProblem(null)
    api.substitutions(chords, keyName).then((list) => { if (alive) setData({ sig: signature, list }) })
      .catch((e) => { if (alive) setProblem((e as Error).message.replace(/^\d+:\s*/, '')) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, signature])

  if (!chords.length) return null
  const shown = index !== null && data?.sig === signature ? data.list[index] : null
  return (
    <div className="space-y-1.5">
      <div className="label">Suggest alternatives · pick a chord</div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Chords in the draft">
        {chords.map((c, i) => (
          <button key={`${i}-${c}`} className={`!py-0 !px-2 font-mono ${index === i ? 'primary' : ''}`} aria-pressed={index === i}
            onClick={() => setIndex(index === i ? null : i)}>{c}</button>
        ))}
      </div>
      {problem && <div role="alert" className="text-[12px] text-hot">{problem}</div>}
      {index !== null && !shown && !problem && <div className="text-[12px] text-mute">Looking for alternatives…</div>}
      {shown && (
        <ul className="flex flex-wrap gap-1.5" aria-label={`Alternatives for ${shown.chord}`}>
          {shown.suggestions.map((s) => (
            <li key={s.symbol}>
              <button className="!py-0.5 !px-2 text-left" title={s.reason} onClick={() => { onChange(replaceChord(text, index!, s.symbol)); setIndex(null) }}>
                <span className="font-mono font-medium">{s.symbol}</span><span className="block text-[10px] text-mute max-w-[11rem] truncate">{s.reason}</span>
              </button>
            </li>
          ))}
          {shown.suggestions.length === 0 && <li className="text-[12px] text-mute">No alternatives for this chord.</li>}
        </ul>
      )}
    </div>
  )
}
