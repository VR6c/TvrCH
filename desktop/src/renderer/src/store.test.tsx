// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { makeJob } from './testUtils'

const h = vi.hoisted(() => ({ emit: (() => undefined) as (j: unknown) => void }))
vi.mock('./api', () => ({
  api: { tracks: () => Promise.resolve([]), jobs: () => Promise.resolve([]) },
  connectJobs: (cb: (j: unknown) => void) => { h.emit = cb; return () => undefined }
}))

import { StoreProvider, useStore } from './store'

describe('addJob', () => {
  it('does not let a late POST response undo a job that already finished', async () => {
    const wrapper = ({ children }: { children: ReactNode }) => <StoreProvider>{children}</StoreProvider>
    const { result } = renderHook(() => useStore(), { wrapper })
    await act(async () => {})
    act(() => h.emit({ ...makeJob({ type: 'midi', job_id: 'j1' }), status: 'completed', artifacts: ['/a.mid'] }))
    act(() => result.current.addJob({ ...makeJob({ type: 'midi', job_id: 'j1' }), status: 'running' }))
    expect(result.current.jobs.find((j) => j.job_id === 'j1')?.status).toBe('completed')
  })
})
