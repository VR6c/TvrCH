import { describe, expect, it } from 'vitest'
import { canRetry, describeFailure, hintFor } from './errors'
import type { Job } from './types'

const job = (over: Partial<Job>): Job => ({
  job_id: 'j', type: 'separate', status: 'failed', progress: 0, message: '', error_code: null,
  artifacts: [], track_id: 't1', project_id: 'p', ...over
})

describe('describeFailure', () => {
  it('explains known codes and keeps the raw detail', () => {
    const s = describeFailure({ type: 'ingest', error_code: 'PATH_NOT_ALLOWED', message: 'path outside allowed roots: /x' })
    expect(s).toContain('ingest failed')
    expect(s).toContain('outside the folders')
    expect(s).toContain('(path outside allowed roots: /x)')
  })
  it('falls back to the raw message for unknown codes', () => {
    expect(describeFailure({ type: 'render', error_code: 'WEIRD', message: 'boom' })).toBe('render failed: boom')
  })
  it('has a hint for every code the backend can raise', () => {
    for (const c of ['SEPARATION_FAILED', 'NORMALIZE_FAILED', 'STEMS_MISSING', 'SIDECAR_RESTART']) expect(hintFor(c)).toBeTruthy()
    expect(hintFor(null)).toBeNull()
  })
})

describe('canRetry', () => {
  it('only offers retry for failed analyze/separate with a track', () => {
    expect(canRetry(job({}))).toBe(true)
    expect(canRetry(job({ type: 'analyze' }))).toBe(true)
    expect(canRetry(job({ type: 'ingest' }))).toBe(false)
    expect(canRetry(job({ status: 'canceled' }))).toBe(false)
    expect(canRetry(job({ track_id: null }))).toBe(false)
  })
})
