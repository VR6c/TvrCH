import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { api, connectJobs } from './api'
import { describeFailure } from './errors'
import type { Job, Track } from './types'

interface Store {
  tracks: Track[]
  jobs: Job[]
  live: boolean
  selectedId: string | null
  selected: Track | null
  select(id: string | null): void
  refresh(): Promise<void>
  addJob(j: Job): void
  clearFinished(): void
  stemsFor(trackId: string): string[] | null
  error: string | null
  setError(e: string | null): void
  ingestPaths(paths: string[]): Promise<void>
}

const Ctx = createContext<Store>(null as unknown as Store)
export const useStore = (): Store => useContext(Ctx)

const TERMINAL: Job['status'][] = ['completed', 'failed', 'canceled']

export function StoreProvider({ children }: { children: ReactNode }): JSX.Element {
  const [tracks, setTracks] = useState<Track[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [live, setLive] = useState(false)
  const [selectedId, select] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const refreshing = useRef(false)

  const refresh = useCallback(async () => {
    if (refreshing.current) return
    refreshing.current = true
    try {
      const list = await api.tracks()
      // list endpoint returns raw rows; fetch effective analysis per track
      const full = await Promise.all(list.map((t) => api.track(t.track_id)))
      setTracks(full)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      refreshing.current = false
    }
  }, [])

  const addJob = useCallback((j: Job) => {
    setJobs((prev) => {
      const old = prev.find((p) => p.job_id === j.job_id)
      // Fast jobs finish before the POST response arrives: never let that stale snapshot undo a finished state.
      const keep = old && TERMINAL.includes(old.status) && !TERMINAL.includes(j.status) ? old : j
      return [keep, ...prev.filter((p) => p.job_id !== j.job_id)].slice(0, 100)
    })
  }, [])

  const clearFinished = useCallback(() => {
    setJobs((prev) => prev.filter((j) => j.status === 'queued' || j.status === 'running'))
  }, [])

  useEffect(() => {
    void refresh()
    api.jobs().then((js) => setJobs(js)).catch(() => undefined)
    return connectJobs(
      (j) => {
        setJobs((prev) => {
          const i = prev.findIndex((p) => p.job_id === j.job_id)
          if (i < 0) return [j, ...prev].slice(0, 100)
          const next = [...prev]
          next[i] = { ...next[i], ...j }
          return next
        })
        if (j.status === 'completed' && ['ingest', 'analyze', 'scan', 'restore'].includes(j.type)) void refresh()
        if (j.status === 'failed') setError(describeFailure(j))
      },
      setLive
    )
  }, [refresh])

  const stemsFor = useCallback(
    (trackId: string) => jobs.find((j) => j.type === 'separate' && j.track_id === trackId && j.status === 'completed')?.artifacts ?? null,
    [jobs]
  )

  const ingestPaths = useCallback(
    async (paths: string[]) => {
      for (const p of paths) {
        try {
          const r = await api.ingest(p)
          addJob(r.job)
        } catch (e) {
          setError((e as Error).message)
        }
      }
    },
    [addJob]
  )

  const value = useMemo<Store>(
    () => ({
      tracks, jobs, live, selectedId, select, refresh, addJob, clearFinished, stemsFor, error, setError, ingestPaths,
      selected: tracks.find((t) => t.track_id === selectedId) ?? null
    }),
    [tracks, jobs, live, selectedId, refresh, addJob, clearFinished, stemsFor, error, ingestPaths]
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
