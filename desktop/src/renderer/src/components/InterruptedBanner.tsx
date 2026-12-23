import { useEffect, useState } from 'react'
import { api } from '../api'
import { useStore } from '../store'
import type { Job } from '../types'

const LABEL: Record<string, string> = {
  separate: 'stem separation', analyze: 'analysis', ingest: 'import', scan: 'folder scan', render: 'render', midi: 'MIDI generation',
  melody: 'melody extraction', cleanup_preview: 'vocal preview', backup: 'backup', restore: 'restore', benchmark: 'benchmark', health: 'health check'
}

/** Jobs that were running when the app stopped (crash, force-quit, update). Offers to run them again. */
export function InterruptedBanner(): JSX.Element | null {
  const { addJob, setError, tracks } = useStore()
  const [list, setList] = useState<Job[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    try { api.interrupted().then((l) => { if (alive) setList(l) }).catch(() => undefined) } catch { /* backend unavailable */ }
    return () => { alive = false }
  }, [])
  if (!list.length) return null

  const name = (j: Job): string => {
    const t = tracks.find((x) => x.track_id === j.track_id)?.title
    return `${LABEL[j.type] ?? j.type}${t ? ` of ${t}` : ''}`
  }
  const resume = async (): Promise<void> => {
    setBusy(true)
    try { (await api.resumeInterrupted()).forEach(addJob); setList([]) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const dismiss = async (): Promise<void> => {
    try { await api.dismissInterrupted(); setList([]) } catch (e) { setError((e as Error).message) }
  }
  const shown = list.slice(0, 3).map(name).join(', ')
  return (
    <div role="alert" className="anim-drop mb-3 card !border-accent/40 !bg-accent/5 flex items-center gap-3">
      <span className="flex-1 break-words">
        <b>{list.length === 1 ? '1 job was' : `${list.length} jobs were`} interrupted</b> when the app last closed: {shown}{list.length > 3 ? ` and ${list.length - 3} more` : ''}.
      </span>
      <button className="primary !py-0.5" disabled={busy} onClick={resume}>{list.length === 1 ? 'Run it again' : 'Run them again'}</button>
      <button className="!py-0.5" disabled={busy} onClick={dismiss}>Dismiss</button>
    </div>
  )
}
