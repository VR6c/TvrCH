import { describe, expect, it } from 'vitest'
import { TapTempo } from './tapTempo'

describe('TapTempo', () => {
  it('needs three taps before it reports a tempo', () => {
    const t = new TapTempo()
    expect(t.tap(0)).toBeNull()
    expect(t.tap(429)).toBeNull()
    expect(t.tap(857)).toBeCloseTo(140, 0)
  })
  it('uses the median so one late tap does not skew the result', () => {
    const t = new TapTempo()
    let bpm: number | null = null
    for (const ms of [0, 500, 1000, 1500, 2100, 2600, 3100]) bpm = t.tap(ms)
    expect(bpm).toBe(120)
  })
  it('restarts after a pause', () => {
    const t = new TapTempo()
    ;[0, 500, 1000].forEach((ms) => t.tap(ms))
    expect(t.tap(10000)).toBeNull()
    expect(t.count).toBe(1)
  })
})
