import { describe, expect, it } from 'vitest'
import { fmtTime, parseTime, placeCues } from './cues'
import { makeAnalysis } from './testUtils'

const a = makeAnalysis({ bpm: 120, downbeat_sec: 1 }) // a bar is 2 s; bar 1 starts at t=1 s
const region = (start_bar: number, length_bars: number, source_offset_bars = 0) => ({ start_bar, length_bars, source_offset_bars })

describe('placeCues', () => {
  it('maps source time to the timeline through the region', () => {
    // cue at 5 s = 2 bars after the downbeat; region plays source bar 0.. from timeline bar 9
    expect(placeCues(a, [{ sec: 5, label: 'drop' }], [region(9, 8)])).toEqual([{ bar: 11, label: 'drop' }])
  })
  it('honours the region source offset and hides cues outside what plays', () => {
    const cues = [{ sec: 5, label: 'in' }, { sec: 1, label: 'before' }, { sec: 40, label: 'after' }]
    // region shows source bars 2..6 starting at timeline bar 1
    expect(placeCues(a, cues, [region(1, 4, 2)])).toEqual([{ bar: 1, label: 'in' }])
  })
  it('shows a cue once per region that covers it, in timeline order', () => {
    const out = placeCues(a, [{ sec: 5, label: 'hook' }], [region(17, 4), region(1, 4)])
    expect(out.map((c) => c.bar)).toEqual([3, 19])
  })
  it('uses the effective tempo and downbeat, so a half-time override moves cues', () => {
    const half = makeAnalysis({ bpm: 60, downbeat_sec: 0 }) // bar = 4 s
    expect(placeCues(half, [{ sec: 8, label: 'x' }], [region(1, 8)])[0].bar).toBe(3)
  })
  it('returns nothing without a tempo or cues', () => {
    expect(placeCues(null, [{ sec: 1, label: 'x' }], [region(1, 4)])).toEqual([])
    expect(placeCues(makeAnalysis({ bpm: null }), [{ sec: 1, label: 'x' }], [region(1, 4)])).toEqual([])
    expect(placeCues(a, [], [region(1, 4)])).toEqual([])
  })
})

describe('time text', () => {
  it('formats and parses minutes and seconds', () => {
    expect(fmtTime(75.34)).toBe('1:15.3')
    expect(fmtTime(5)).toBe('0:05.0')
    expect(parseTime('1:15.3')).toBeCloseTo(75.3)
    expect(parseTime('42')).toBe(42)
    expect(parseTime(' 0:05.5 ')).toBe(5.5)
  })
  it('rejects nonsense', () => {
    for (const t of ['', 'abc', '1:', '-3', '1:2:3']) expect(parseTime(t), t).toBeNull()
  })
})
