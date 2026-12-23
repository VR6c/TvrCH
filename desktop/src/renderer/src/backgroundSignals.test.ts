import { describe, expect, it } from 'vitest'
import { activeProgress, notificationFor } from './backgroundSignals'
import { makeJob } from './testUtils'

describe('activeProgress', () => {
  it('is idle when nothing runs', () => {
    expect(activeProgress([])).toEqual({ fraction: null, count: 0 })
    expect(activeProgress([makeJob({ status: 'completed' }), makeJob({ status: 'failed' })])).toEqual({ fraction: null, count: 0 })
  })
  it('averages running jobs and counts queued ones as zero', () => {
    const r = activeProgress([makeJob({ status: 'running', progress: 0.8 }), makeJob({ job_id: 'b', status: 'queued', progress: 0 }), makeJob({ job_id: 'c', status: 'completed' })])
    expect(r.count).toBe(2)
    expect(r.fraction).toBeCloseTo(0.4)
  })
})

describe('notificationFor', () => {
  const done = (type: Parameters<typeof makeJob>[0] extends infer T ? T extends { type?: infer U } ? U : never : never, over = {}) => makeJob({ type, status: 'completed', ...over })
  it('announces long jobs that finish', () => {
    expect(notificationFor('running', done('separate'), 'Alpha')).toEqual({ title: 'Stems ready', body: 'Alpha: Done' })
    expect(notificationFor('queued', done('scan', { message: 'indexed 3, already known 1' }))?.body).toBe('indexed 3, already known 1')
    expect(notificationFor('running', done('render'))?.title).toBe('Render finished')
  })
  it('stays quiet for quick jobs, cancellations and jobs that were already finished', () => {
    expect(notificationFor('running', done('analyze'))).toBeNull()
    expect(notificationFor('running', done('ingest'))).toBeNull()
    expect(notificationFor('running', makeJob({ type: 'separate', status: 'canceled' }))).toBeNull()
    expect(notificationFor('completed', done('separate'))).toBeNull()
    expect(notificationFor(undefined, done('separate'))).toBeNull()
  })
  it('always reports failures, whatever the job type', () => {
    const n = notificationFor('running', makeJob({ type: 'analyze', status: 'failed', error_code: 'BPM_MISSING', message: 'no bpm' }), 'Alpha')
    expect(n).toEqual({ title: 'analyze failed', body: 'Alpha: BPM_MISSING no bpm' })
  })
})
