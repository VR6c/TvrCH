// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeJob, makeTrack } from '../testUtils'

const h = vi.hoisted(() => ({ store: {} as Record<string, unknown>, api: { interrupted: vi.fn(), resumeInterrupted: vi.fn(), dismissInterrupted: vi.fn() } }))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api }))

import { InterruptedBanner } from './InterruptedBanner'

const spies = { addJob: vi.fn(), setError: vi.fn() }
const stale = (over = {}) => makeJob({ status: 'failed', error_code: 'SIDECAR_RESTART', ...over })
beforeEach(() => {
  Object.values(spies).forEach((s) => s.mockReset())
  h.store = { tracks: [makeTrack('t1', 'Alpha')], ...spies }
  h.api.interrupted.mockReset().mockResolvedValue([])
  h.api.resumeInterrupted.mockReset().mockResolvedValue([])
  h.api.dismissInterrupted.mockReset().mockResolvedValue({ dismissed: 1 })
})
afterEach(cleanup)

describe('InterruptedBanner', () => {
  it('shows nothing when no job was interrupted, or when the backend is unreachable', async () => {
    const { container } = render(<InterruptedBanner />)
    await waitFor(() => expect(h.api.interrupted).toHaveBeenCalled())
    expect(container.firstChild).toBeNull()
    cleanup()
    h.api.interrupted.mockRejectedValue(new Error('down'))
    const again = render(<InterruptedBanner />)
    await waitFor(() => expect(h.api.interrupted).toHaveBeenCalledTimes(2))
    expect(again.container.firstChild).toBeNull()
  })

  it('names what was interrupted, in plain words, with the track', async () => {
    h.api.interrupted.mockResolvedValue([stale({ type: 'separate', track_id: 't1' })])
    render(<InterruptedBanner />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('1 job was interrupted')
    expect(alert.textContent).toContain('stem separation of Alpha')
    expect(screen.getByText('Run it again')).toBeTruthy()
  })

  it('summarises several jobs and counts the rest', async () => {
    h.api.interrupted.mockResolvedValue([
      stale({ job_id: 'a', type: 'separate', track_id: 't1' }), stale({ job_id: 'b', type: 'analyze', track_id: 't1' }),
      stale({ job_id: 'c', type: 'scan' }), stale({ job_id: 'd', type: 'render' }), stale({ job_id: 'e', type: 'backup' })
    ])
    render(<InterruptedBanner />)
    const t = (await screen.findByRole('alert')).textContent!
    expect(t).toContain('5 jobs were interrupted')
    expect(t).toContain('stem separation of Alpha, analysis of Alpha, folder scan and 2 more')
    expect(screen.getByText('Run them again')).toBeTruthy()
  })

  it('runs the jobs again, adds the new ones to the job list and hides the banner', async () => {
    const user = userEvent.setup()
    h.api.interrupted.mockResolvedValue([stale({ track_id: 't1' })])
    const fresh = [makeJob({ job_id: 'n1', status: 'queued' }), makeJob({ job_id: 'n2', status: 'queued' })]
    h.api.resumeInterrupted.mockResolvedValue(fresh)
    render(<InterruptedBanner />)
    await user.click(await screen.findByText('Run it again'))
    await waitFor(() => expect(spies.addJob).toHaveBeenCalledTimes(2))
    expect(spies.addJob.mock.calls.map((c) => c[0].job_id)).toEqual(['n1', 'n2'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('dismisses without running anything', async () => {
    const user = userEvent.setup()
    h.api.interrupted.mockResolvedValue([stale()])
    render(<InterruptedBanner />)
    await user.click(await screen.findByText('Dismiss'))
    expect(h.api.dismissInterrupted).toHaveBeenCalled()
    expect(h.api.resumeInterrupted).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('keeps the banner and reports the error when resuming or dismissing fails', async () => {
    const user = userEvent.setup()
    h.api.interrupted.mockResolvedValue([stale()])
    h.api.resumeInterrupted.mockRejectedValue(new Error('409: busy'))
    h.api.dismissInterrupted.mockRejectedValue(new Error('500: boom'))
    render(<InterruptedBanner />)
    await user.click(await screen.findByText('Run it again'))
    await waitFor(() => expect(spies.setError).toHaveBeenCalledWith('409: busy'))
    expect(screen.getByRole('alert')).toBeTruthy()
    expect((screen.getByText('Run it again') as HTMLButtonElement).disabled).toBe(false)   // can try again
    await user.click(screen.getByText('Dismiss'))
    await waitFor(() => expect(spies.setError).toHaveBeenCalledWith('500: boom'))
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})
