import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { Arrangement, ArrangementVersion, Timeline } from '../types'

const slug = (n: string): string => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'version'

export function ago(epochSec: number, now = Date.now() / 1000): string {
  const s = Math.max(0, now - epochSec)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

interface Props { a: string; b: string; getDoc(): Arrangement; onLoad(tl: Timeline): void; onError(msg: string): void }

/** Named snapshots of the arrangement for this pair, next to the automatic save: try a variation, come back to this one. */
export function VersionsMenu({ a, b, getDoc, onLoad, onError }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<ArrangementVersion[]>([])
  const [name, setName] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const refresh = useCallback(() => { api.versions(a, b).then(setList).catch((e) => onError((e as Error).message)) }, [a, b, onError])
  useEffect(() => { if (open) refresh() }, [open, refresh])
  useEffect(() => { setOpen(false); setNote(null) }, [a, b])

  const replacing = !!name.trim() && list.some((v) => v.slug === slug(name))
  const save = async (): Promise<void> => {
    try {
      const r = await api.saveVersion(a, b, name.trim(), getDoc())
      setNote(`Saved “${r.name}”`)
      setName('')
      refresh()
    } catch (e) { onError((e as Error).message) }
  }
  const load = async (v: ArrangementVersion): Promise<void> => {
    try {
      const doc = await api.loadVersion(a, b, v.slug)
      onLoad(doc.timeline)
      setOpen(false)
    } catch (e) { onError((e as Error).message) }
  }
  const remove = async (v: ArrangementVersion): Promise<void> => {
    try { await api.deleteVersion(a, b, v.slug); setConfirmDelete(null); refresh() } catch (e) { onError((e as Error).message) }
  }

  return (
    <div className="relative">
      <button className="!py-0.5" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Versions ▾</button>
      {open && (
        <div role="region" aria-label="Arrangement versions" className="absolute left-0 top-full mt-1 z-30 w-80 card !p-3 shadow-pop space-y-2 text-ink">
          <div className="flex gap-1.5">
            <input className="flex-1 min-w-0" aria-label="Version name" placeholder="Name this version…" maxLength={40} value={name}
              onChange={(e) => { setName(e.target.value); setNote(null) }} onKeyDown={(e) => e.key === 'Enter' && name.trim() && void save()} />
            <button className="primary !py-0.5" disabled={!name.trim()} onClick={save}>Save</button>
          </div>
          {replacing && <div className="text-[11px] text-hot">A version with this name exists and will be replaced.</div>}
          {note && <div role="status" className="text-[11px] text-ok">{note}</div>}
          <ul className="space-y-1 max-h-56 overflow-y-auto">
            {list.map((v) => (
              <li key={v.slug} className="flex items-center gap-2">
                <button className="flex-1 min-w-0 text-left !py-0.5 truncate" title="Load this version (you can undo)" onClick={() => load(v)}>
                  <span className="font-medium">{v.name}</span> <span className="text-[10px] text-mute">{ago(v.saved_at)}</span>
                </button>
                {confirmDelete === v.slug ? (
                  <>
                    <button className="danger !py-0 !px-1.5" aria-label={`Confirm delete ${v.name}`} onClick={() => remove(v)}>Delete</button>
                    <button className="!py-0 !px-1.5" onClick={() => setConfirmDelete(null)}>Keep</button>
                  </>
                ) : (
                  <button className="danger !py-0 !px-1.5" aria-label={`Delete ${v.name}`} onClick={() => setConfirmDelete(v.slug)}>✕</button>
                )}
              </li>
            ))}
            {list.length === 0 && <li className="text-[12px] text-mute">No saved versions yet. Your edits are still saved automatically.</li>}
          </ul>
        </div>
      )}
    </div>
  )
}
