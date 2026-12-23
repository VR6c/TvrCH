// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeJob, makeTrack } from './testUtils'
import type { Job } from './types'
import { setNotificationsEnabled, useBackgroundSignals } from './useBackgroundSignals'

const tvr = { setProgress: vi.fn(), notify: vi.fn() }
const tracks = [makeTrack('t1', 'Alpha')]
let focused = false

beforeEach(() => {
  tvr.setProgress.mockReset(); tvr.notify.mockReset()
  ;(window as unknown as { tvr: unknown }).tvr = tvr
  localStorage.clear()
  focused = false
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
})
afterEach(() => vi.restoreAllMocks())

function run(initial: Job[]) {
  return renderHook(({ jobs }) => useBackgroundSignals(jobs, tracks), { initialProps: { jobs: initial } })
}

describe('dock progress', () => {
  it('reports the average of running jobs and clears when idle', () => {
    const h = run([makeJob({ status: 'running', progress: 0.5 })])
    expect(tvr.setProgress).toHaveBeenLastCalledWith(0.5, 1)
    h.rerender({ jobs: [makeJob({ status: 'completed' })] })
    expect(tvr.setProgress).toHaveBeenLastCalledWith(null, 0)
  })
})

describe('notifications', () => {
  const running = (): Job => makeJob({ type: 'separate', status: 'running', track_id: 't1' })

  it('notifies when a long job finishes while the window is not focused', () => {
    const h = run([running()])
    h.rerender({ jobs: [{ ...running(), status: 'completed' }] })
    expect(tvr.notify).toHaveBeenCalledWith('Stems ready', 'Alpha: Done')
  })
  it('does not notify while the user is looking at the app', () => {
    focused = true
    const h = run([running()])
    h.rerender({ jobs: [{ ...running(), status: 'completed' }] })
    expect(tvr.notify).not.toHaveBeenCalled()
  })
  it('does not notify for jobs that were already finished when the app opened', () => {
    const h = run([{ ...running(), status: 'completed' }])
    h.rerender({ jobs: [{ ...running(), status: 'completed' }, makeJob({ job_id: 'x', type: 'analyze', status: 'completed' })] })
    expect(tvr.notify).not.toHaveBeenCalled()
  })
  it('notifies only once per job', () => {
    const h = run([running()])
    const finished = { ...running(), status: 'completed' as const }
    h.rerender({ jobs: [finished] })
    h.rerender({ jobs: [{ ...finished, message: 'again' }] })
    expect(tvr.notify).toHaveBeenCalledTimes(1)
  })
  it('respects the setting', () => {
    setNotificationsEnabled(false)
    const h = run([running()])
    h.rerender({ jobs: [{ ...running(), status: 'completed' }] })
    expect(tvr.notify).not.toHaveBeenCalled()
  })
  it('reports failures', () => {
    const h = run([makeJob({ type: 'analyze', status: 'running', track_id: 't1' })])
    h.rerender({ jobs: [makeJob({ type: 'analyze', status: 'failed', track_id: 't1', error_code: 'BEAT_TRACKING_FAILED', message: 'no beat' })] })
    expect(tvr.notify).toHaveBeenCalledWith('analyze failed', 'Alpha: BEAT_TRACKING_FAILED no beat')
  })
})
