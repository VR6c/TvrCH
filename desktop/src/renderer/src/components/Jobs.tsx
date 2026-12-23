import { api } from '../api'
import { useStore } from '../store'
import { ProgressBar, Spinner } from './Progress'
import { canRetry, hintFor } from '../errors'
import type { Job } from '../types'

const color: Record<Job['status'], string> = {
  queued: 'text-sub', running: 'text-accent', completed: 'text-ok', failed: 'text-hot', canceled: 'text-mute'
}

export function Jobs(): JSX.Element {
  const { jobs, tracks, addJob, clearFinished, setError } = useStore()
  const retry = (j: Job): void => {
    const run = j.type === 'analyze' ? api.analyze : api.separate
    run(j.track_id!, true).then(addJob).catch((e) => setError((e as Error).message))
  }
  const finished = jobs.filter((j) => j.status !== 'queued' && j.status !== 'running').length
  const name = (id: string | null): string => tracks.find((t) => t.track_id === id)?.title ?? id ?? ''
  return (
    <div className="h-full overflow-y-auto p-3 space-y-2">
      {jobs.length === 0 && <div className="text-mute text-center mt-10">No jobs yet.</div>}
      {finished > 0 && <button className="!py-0.5 w-full" onClick={clearFinished}>Clear {finished} finished</button>}
      {jobs.map((j, i) => {
        const active = j.status === 'queued' || j.status === 'running'
        return (
          <div key={j.job_id} style={{ '--d': `${Math.min(i, 8) * 40}ms` } as React.CSSProperties} className="anim-rise card !p-3">
            <div className="flex items-center gap-2">
              <span className="font-medium w-16">{j.type}</span>
              <span className="truncate flex-1 text-sub">{name(j.track_id)}</span>
              <span className={`${color[j.status]} flex items-center gap-1`}>{active && <Spinner size={12} />}{j.status}</span>
              {active && (
                <button className="danger !py-0" onClick={() => api.cancel(j.job_id).then(addJob)}>
                  Cancel
                </button>
              )}
            </div>
            {active && (
              <ProgressBar className="mt-1.5" value={j.progress} running={j.status === 'running'} indeterminate={j.status === 'queued'} />
            )}
            {j.status === 'failed' ? (
              <div className="mt-1 text-[12px] select-text">
                <div className="text-hot break-words">{j.error_code && <span className="font-mono mr-1">{j.error_code}</span>}{j.message}</div>
                {hintFor(j.error_code) && <div className="text-sub mt-0.5">{hintFor(j.error_code)}</div>}
                {canRetry(j) && <button className="!py-0 mt-1.5" onClick={() => retry(j)}>Retry</button>}
              </div>
            ) : (
              <div className="text-[11px] text-mute mt-1 break-words">
                {active ? `${Math.round(j.progress * 100)}% · ` : ''}{j.message}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
