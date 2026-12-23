import { describe, expect, it } from 'vitest'
import { level, summarize } from './confidence'

describe('confidence', () => {
  it('maps scores to three levels at the documented thresholds', () => {
    expect([1, 0.8, 0.79, 0.5, 0.49, 0].map(level)).toEqual(['ok', 'ok', 'warn', 'warn', 'bad', 'bad'])
  })
  it('counts uncertain bars and finds the weakest', () => {
    expect(summarize([1, 0.9, 0.4, 0.7, 1])).toEqual({ total: 5, uncertain: 2, weakest: 2 })
    expect(summarize([1, 1])).toEqual({ total: 2, uncertain: 0, weakest: null })
    expect(summarize([])).toEqual({ total: 0, uncertain: 0, weakest: null })
  })
})
