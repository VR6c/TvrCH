import { useEffect, useRef } from 'react'
import { activeProgress, notificationFor } from './backgroundSignals'
import type { Job, Track } from './types'

const KEY = 'tvr.notify'
export const notificationsEnabled = (): boolean => {
  try { return localStorage.getItem(KEY) !== 'off' } catch { return true }
}
export const setNotificationsEnabled = (on: boolean): void => {
  try { localStorage.setItem(KEY, on ? 'on' : 'off') } catch { /* storage blocked */ }
}

/** Mirrors running jobs to the dock / taskbar and notifies when long jobs finish while the window is in the background. */
export function useBackgroundSignals(jobs: Job[], tracks: Track[]): void {
  const seen = useRef<Map<string, Job['status']> | null>(null)

  useEffect(() => {
    const { fraction, count } = activeProgress(jobs)
    window.tvr.setProgress(fraction, count)
  }, [jobs])

  useEffect(() => {
    const prev = seen.current
    seen.current = new Map(jobs.map((j) => [j.job_id, j.status]))
    if (!prev) return // first load: jobs that finished before we started are not news
    if (!notificationsEnabled() || (!document.hidden && document.hasFocus())) return
    for (const j of jobs) {
      const n = notificationFor(prev.get(j.job_id), j, tracks.find((t) => t.track_id === j.track_id)?.title ?? undefined)
      if (n) window.tvr.notify(n.title, n.body)
    }
  }, [jobs, tracks])
}
