import type { Job } from './types'

const LONG: Job['type'][] = ['separate', 'render', 'scan', 'cleanup_preview', 'melody', 'backup', 'restore', 'benchmark']
const TITLE: Record<string, string> = {
  separate: 'Stems ready', render: 'Render finished', scan: 'Folder scan finished', cleanup_preview: 'Vocal preview ready',
  melody: 'Melody extracted', backup: 'Backup finished', restore: 'Restore finished', benchmark: 'Benchmark finished'
}
const active = (j: Job): boolean => j.status === 'queued' || j.status === 'running'

/** Overall progress of running work (0..1), or null when idle. Queued jobs count as 0 so the bar never jumps backwards. */
export function activeProgress(jobs: Job[]): { fraction: number | null; count: number } {
  const a = jobs.filter(active)
  if (!a.length) return { fraction: null, count: 0 }
  return { fraction: a.reduce((s, j) => s + (j.status === 'running' ? j.progress : 0), 0) / a.length, count: a.length }
}

/** What to tell the user when `next` just changed state. Null for quick jobs and for cancellations. */
export function notificationFor(prev: Job['status'] | undefined, next: Job, trackName?: string): { title: string; body: string } | null {
  if (!prev || !['queued', 'running'].includes(prev)) return null
  const who = trackName ? `${trackName}: ` : ''
  if (next.status === 'failed') return { title: `${next.type} failed`, body: `${who}${next.error_code ?? ''} ${next.message}`.trim() }
  if (next.status === 'completed' && LONG.includes(next.type)) {
    return { title: TITLE[next.type] ?? 'Job finished', body: `${who}${next.message && next.message !== 'done' ? next.message : 'Done'}` }
  }
  return null
}
