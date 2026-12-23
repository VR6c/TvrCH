// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeJob, makeTrack } from '../testUtils'
import type { Job } from '../types'

const h = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  api: { cancel: vi.fn(), analyze: vi.fn(), separate: vi.fn() }
}))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api }))

import { Jobs } from './Jobs'

function setup(jobs: Job[]) {
  const spies = { addJob: vi.fn(), clearFinished: vi.fn(), setError: vi.fn() }
  h.store = { jobs, tracks: [makeTrack('t1', 'Alpha')], ...spies }
  render(<Jobs />)
  return { user: userEvent.setup(), ...spies }
}
afterEach(cleanup)

describe('Jobs panel', () => {
  it('shows the empty state', () => {
    setup([])
    expect(screen.getByText('No jobs yet.')).toBeTruthy()
  })

  it('explains a failed job in full and offers retry', async () => {
    const retried = makeJob({ job_id: 'j2' })
    h.api.separate.mockResolvedValue(retried)
    const longMsg = 'demucs exited with code 1: ' + 'x'.repeat(200)
    const { user, addJob } = setup([
      makeJob({ type: 'separate', status: 'failed', track_id: 't1', error_code: 'SEPARATION_FAILED', message: longMsg })
    ])
    expect(screen.getByText('SEPARATION_FAILED')).toBeTruthy()
    expect(screen.getByText(/Stem separation failed/)).toBeTruthy()
    expect(screen.getByText(new RegExp(longMsg.slice(0, 30)))).toBeTruthy()
    await user.click(screen.getByText('Retry'))
    await waitFor(() => expect(addJob).toHaveBeenCalledWith(retried))
    expect(h.api.separate).toHaveBeenCalledWith('t1', true)
    expect(h.api.analyze).not.toHaveBeenCalled()
  })

  it('retries analysis jobs with analyze', async () => {
    h.api.analyze.mockResolvedValue(makeJob())
    const { user } = setup([makeJob({ type: 'analyze', status: 'failed', track_id: 't1', error_code: 'BEAT_TRACKING_FAILED' })])
    await user.click(screen.getByText('Retry'))
    expect(h.api.analyze).toHaveBeenCalledWith('t1', true)
  })

  it('reports a failed retry through the error banner', async () => {
    h.api.analyze.mockRejectedValue(new Error('502: gone'))
    const { user, setError } = setup([makeJob({ type: 'analyze', status: 'failed', track_id: 't1' })])
    await user.click(screen.getByText('Retry'))
    await waitFor(() => expect(setError).toHaveBeenCalledWith('502: gone'))
  })

  it('does not offer retry for ingest, scan or canceled jobs', () => {
    setup([
      makeJob({ job_id: 'a', type: 'ingest', status: 'failed', track_id: 't1', error_code: 'UNSUPPORTED_FORMAT' }),
      makeJob({ job_id: 'b', type: 'scan', status: 'failed', error_code: 'NOT_A_FOLDER' }),
      makeJob({ job_id: 'c', type: 'separate', status: 'canceled', track_id: 't1' })
    ])
    expect(screen.queryByText('Retry')).toBeNull()
  })

  it('cancels a running job', async () => {
    const canceled = makeJob({ status: 'canceled' })
    h.api.cancel.mockResolvedValue(canceled)
    const { user, addJob } = setup([makeJob({ job_id: 'r1', status: 'running', progress: 0.3, message: 'separating on cpu' })])
    expect(screen.getByText(/30% · separating on cpu/)).toBeTruthy()
    await user.click(screen.getByText('Cancel'))
    await waitFor(() => expect(addJob).toHaveBeenCalledWith(canceled))
    expect(h.api.cancel).toHaveBeenCalledWith('r1')
  })

  it('clears finished jobs but only offers it when there are some', async () => {
    const { user, clearFinished } = setup([makeJob({ status: 'completed' }), makeJob({ job_id: 'k', status: 'running' })])
    await user.click(screen.getByText('Clear 1 finished'))
    expect(clearFinished).toHaveBeenCalled()
    cleanup()
    setup([makeJob({ status: 'running' })])
    expect(screen.queryByText(/Clear/)).toBeNull()
  })
})
