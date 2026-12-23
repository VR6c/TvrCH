import { describe, expect, it } from 'vitest'
import { auditionWindow, fadeFromDrag, snapBar, splitAt, splittable } from './timelineEdit'
import type { TimelineTrack } from './types'

const lane = (regions: [number, number, number?, number?, number?][]): TimelineTrack => ({
  track_id: 't', key_shift_semitones: 0, stems: {},
  regions: regions.map(([start_bar, length_bars, source_offset_bars = 0, fade_in_bars = 0, fade_out_bars = 0]) => ({ start_bar, length_bars, source_offset_bars, fade_in_bars, fade_out_bars }))
})

describe('splitAt', () => {
  it('cuts a region in two without changing what plays', () => {
    const [l] = splitAt([lane([[1, 8, 2]])], 4)
    expect(l.regions).toEqual([
      { start_bar: 1, length_bars: 3, source_offset_bars: 2, fade_in_bars: 0, fade_out_bars: 0 },
      { start_bar: 4, length_bars: 5, source_offset_bars: 5, fade_in_bars: 0, fade_out_bars: 0 }
    ])
  })
  it('gives each half the right fade: fade-in stays left, fade-out moves right', () => {
    const [l] = splitAt([lane([[1, 8, 0, 2, 3]])], 5)
    expect(l.regions[0]).toMatchObject({ fade_in_bars: 2, fade_out_bars: 0 })
    expect(l.regions[1]).toMatchObject({ fade_in_bars: 0, fade_out_bars: 3 })
  })
  it('splits every lane under the playhead and ignores the rest', () => {
    const lanes = [lane([[1, 8]]), lane([[5, 2], [9, 4]])]
    const out = splitAt(lanes, 6)
    expect(out[0].regions.map((r) => r.start_bar)).toEqual([1, 6])
    expect(out[1].regions.map((r) => r.start_bar)).toEqual([5, 6, 9])
    expect(out[1].regions[0].length_bars + out[1].regions[1].length_bars).toBe(2)
  })
  it('leaves regions alone when the playhead is on or outside an edge', () => {
    const lanes = [lane([[1, 4]])]
    for (const bar of [1, 5, 0.5, 9, 1.005, 4.995]) expect(splitAt(lanes, bar)[0].regions).toHaveLength(1)
    expect(splittable(lanes, 1)).toEqual([])
    expect(splittable(lanes, 3)).toEqual([{ lane: 0, region: 0 }])
  })
  it('handles fractional positions without float drift', () => {
    const [l] = splitAt([lane([[1, 4, 0.1]])], 2.3)
    expect(l.regions[0].length_bars).toBe(1.3)
    expect(l.regions[1].length_bars).toBe(2.7)
    expect(l.regions[1].source_offset_bars).toBe(1.4)
  })
})

describe('helpers', () => {
  it('snaps bars to a step, never below bar 1', () => {
    expect([snapBar(3.1, 1), snapBar(3.4, 0.5), snapBar(0.2, 1), snapBar(2.6, 0.25)]).toEqual([3, 3.5, 1, 2.5])
  })
  it('turns a handle drag into a fade length, clamped to the region', () => {
    expect(fadeFromDrag(0, 50, 100, 4)).toBe(0.5)
    expect(fadeFromDrag(1, -500, 100, 4)).toBe(0)
    expect(fadeFromDrag(1, 9999, 100, 4)).toBe(4)
    expect(fadeFromDrag(0, 13, 100, 4)).toBe(0.25) // 0.13 bars rounds to the nearest quarter
  })
  it('chooses an audition window that stays inside the arrangement', () => {
    expect(auditionWindow(5, 32)).toEqual({ from_bar: 5, bars: 16 })
    expect(auditionWindow(30, 32)).toEqual({ from_bar: 30, bars: 3 })
    expect(auditionWindow(0, 32)).toEqual({ from_bar: 1, bars: 16 })
    expect(auditionWindow(99, 16)).toEqual({ from_bar: 15, bars: 2 })
    expect(auditionWindow(2.456, 32).from_bar).toBe(2.46)
  })
})
