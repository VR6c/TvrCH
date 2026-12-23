// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chooseOption, makeJob, makeTrack } from '../testUtils'
import type { Job } from '../types'

const h = vi.hoisted(() => ({ store: {} as Record<string, unknown>, api: { cleanupPreview: vi.fn() } }))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api, fileUrl: (p: string) => `http://x?path=${p}` }))

import { CleanupAB } from './CleanupAB'

const track = makeTrack('t1', 'Alpha')
function setup(jobs: Job[] = []) {
  const spies = { addJob: vi.fn(), setError: vi.fn() }
  h.store = { jobs, ...spies }
  const view = render(<CleanupAB track={track} />)
  return { user: userEvent.setup(), view, ...spies }
}
const audios = (): HTMLAudioElement[] => Array.from(document.querySelectorAll('audio'))

beforeEach(() => {
  // jsdom has no media playback
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
})
afterEach(cleanup)

describe('CleanupAB', () => {
  it('requests a preview with the chosen preset and tracks the job', async () => {
    const job = makeJob({ job_id: 'c1', type: 'cleanup_preview', status: 'queued', track_id: 't1' })
    h.api.cleanupPreview.mockResolvedValue(job)
    const { user, addJob } = setup()
    expect(document.querySelector('audio')).toBeNull()
    await chooseOption(user, 'Cleanup preset', 'heavy')
    await user.click(screen.getByText('Prepare preview'))
    expect(h.api.cleanupPreview).toHaveBeenCalledWith('t1', 'heavy')
    await waitFor(() => expect(addJob).toHaveBeenCalledWith(job))
  })

  it('offers every cleanup preset, including noise reduction and de-reverb', async () => {
    const user = userEvent.setup()
    h.api.cleanupPreview.mockResolvedValue(makeJob({ job_id: 'c9', type: 'cleanup_preview', status: 'queued' }))
    setup()
    await user.click(screen.getByLabelText('Cleanup preset'))
    const options = screen.getAllByRole('option').map((o) => o.getAttribute('data-value'))
    await user.keyboard('{Escape}')
    expect(options).toEqual(['light', 'heavy', 'spectral', 'denoise', 'dereverb'])
    await chooseOption(user, 'Cleanup preset', 'dereverb')
    await user.click(screen.getByText('Prepare preview'))
    expect(h.api.cleanupPreview).toHaveBeenCalledWith('t1', 'dereverb')
  })

  it('shows the A/B player once the job completes, cleaned side audible first', async () => {
    h.api.cleanupPreview.mockResolvedValue(makeJob({ job_id: 'c1', type: 'cleanup_preview', status: 'queued' }))
    const { user, view } = setup()
    await user.click(screen.getByText('Prepare preview'))
    h.store = { ...h.store, jobs: [makeJob({ job_id: 'c1', type: 'cleanup_preview', status: 'completed', artifacts: ['/p/vocals.wav', '/p/clean.wav'] })] }
    view.rerender(<CleanupAB track={track} />)
    await waitFor(() => expect(audios()).toHaveLength(2))
    const [orig, cleaned] = audios()
    expect(orig.src).toContain('/p/vocals.wav')
    expect(cleaned.src).toContain('/p/clean.wav')
    expect([orig.muted, cleaned.muted]).toEqual([true, false])
    await user.click(screen.getByRole('button', { name: 'original' }))
    expect([orig.muted, cleaned.muted]).toEqual([false, true])
  })

  it('plays both files together and keeps them aligned when switching sides', async () => {
    h.api.cleanupPreview.mockResolvedValue(makeJob({ job_id: 'c1', type: 'cleanup_preview', status: 'queued' }))
    const { user, view } = setup()
    await user.click(screen.getByText('Prepare preview'))
    h.store = { ...h.store, jobs: [makeJob({ job_id: 'c1', type: 'cleanup_preview', status: 'completed', artifacts: ['/a.wav', '/b.wav'] })] }
    view.rerender(<CleanupAB track={track} />)
    await waitFor(() => expect(audios()).toHaveLength(2))
    const [orig, cleaned] = audios()
    orig.currentTime = 12.5
    await user.click(screen.getByText('▶ Play'))
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2)
    expect(cleaned.currentTime).toBe(12.5)
    orig.currentTime = 20
    fireEvent.timeUpdate(orig)
    expect(cleaned.currentTime).toBe(20)
    expect(await screen.findByText('❚❚ Pause')).toBeTruthy()
  })

  it('shows a failed preview and a busy state', async () => {
    h.api.cleanupPreview.mockResolvedValue(makeJob({ job_id: 'c1', type: 'cleanup_preview', status: 'queued' }))
    const { user, view } = setup()
    await user.click(screen.getByText('Prepare preview'))
    h.store = { ...h.store, jobs: [makeJob({ job_id: 'c1', type: 'cleanup_preview', status: 'running' })] }
    view.rerender(<CleanupAB track={track} />)
    expect((screen.getByText('Prepare preview') as HTMLButtonElement).disabled).toBe(true)
    h.store = { ...h.store, jobs: [makeJob({ job_id: 'c1', type: 'cleanup_preview', status: 'failed', message: 'separate the stems first' })] }
    view.rerender(<CleanupAB track={track} />)
    expect(screen.getByText('separate the stems first')).toBeTruthy()
  })

  it('reports a failed request', async () => {
    h.api.cleanupPreview.mockRejectedValue(new Error('404: track not found'))
    const { user, setError } = setup()
    await user.click(screen.getByText('Prepare preview'))
    await waitFor(() => expect(setError).toHaveBeenCalledWith('404: track not found'))
  })
})
