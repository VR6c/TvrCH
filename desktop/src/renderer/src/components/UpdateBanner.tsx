import { useEffect, useState } from 'react'
import { api } from '../api'
import type { UpdateInfo } from '../types'

const DISMISSED = 'tvr.updateDismissed'
const dismissedVersion = (): string | null => { try { return localStorage.getItem(DISMISSED) } catch { return null } }

/** Checks the configured update feed once at launch and offers a download link. Silent when there is no feed or no news. */
export function UpdateBanner(): JSX.Element | null {
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const s = await api.settings()
        if (!s.update_feed_url) return
        const u = await api.checkUpdates(await window.tvr.appVersion())
        if (alive && u.available && u.latest !== dismissedVersion()) setInfo(u)
      } catch { /* an unreachable feed must never nag at startup */ }
    })()
    return () => { alive = false }
  }, [])
  if (!info) return null
  const dismiss = (): void => {
    try { localStorage.setItem(DISMISSED, info.latest) } catch { /* storage blocked */ }
    setInfo(null)
  }
  return (
    <div role="status" className="anim-drop mb-3 card !border-accent/40 !bg-accent/5 flex items-center gap-3">
      <span className="flex-1 break-words"><b>Version {info.latest}</b> is available (you have {info.current}).{info.notes ? ` ${info.notes}` : ''}</span>
      {info.url && <button className="primary !py-0.5" onClick={() => void window.tvr.openExternal(info.url!)}>Download</button>}
      <button className="!py-0.5" onClick={dismiss}>Later</button>
    </div>
  )
}
