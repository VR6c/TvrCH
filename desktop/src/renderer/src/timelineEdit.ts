import type { Region, TimelineTrack } from './types'

const EPS = 0.01

/** Regions of every lane that the playhead (1-based bar) cuts through, not touching their edges. */
export const splittable = (lanes: TimelineTrack[], bar: number): { lane: number; region: number }[] =>
  lanes.flatMap((l, lane) => l.regions.flatMap((r, region) => (bar > r.start_bar + EPS && bar < r.start_bar + r.length_bars - EPS ? [{ lane, region }] : [])))

/** Cut every region under the playhead in two. The right half keeps the source in step (offset advances) and the
 * fade-out; the left half keeps the fade-in, so the audio is identical to before and the join is seamless. */
export function splitAt(lanes: TimelineTrack[], bar: number): TimelineTrack[] {
  return lanes.map((l) => ({
    ...l,
    regions: l.regions.flatMap((r): Region[] => {
      if (!(bar > r.start_bar + EPS && bar < r.start_bar + r.length_bars - EPS)) return [r]
      const left = Math.round((bar - r.start_bar) * 1000) / 1000
      return [
        { ...r, length_bars: left, fade_out_bars: 0 },
        { ...r, start_bar: bar, length_bars: Math.round((r.length_bars - left) * 1000) / 1000, source_offset_bars: Math.round((r.source_offset_bars + left) * 1000) / 1000, fade_in_bars: 0 }
      ]
    })
  }))
}

export const snapBar = (bar: number, step: number): number => Math.max(1, Math.round((bar - 1) / step) * step + 1)

/** Fade length (bars) from a drag of a fade handle: `dx` pixels at `barPx` pixels per bar, clamped to the region. */
export function fadeFromDrag(startFade: number, dx: number, barPx: number, regionBars: number, step = 0.25): number {
  const raw = startFade + dx / barPx
  return Math.min(regionBars, Math.max(0, Math.round(raw / step) * step))
}

/** The window an audition renders: `span` bars starting at the click, kept inside the arrangement. */
export function auditionWindow(bar: number, totalBars: number, span = 16): { from_bar: number; bars: number } {
  const from = Math.max(1, Math.min(bar, Math.max(1, totalBars - 1)))
  return { from_bar: Math.round(from * 100) / 100, bars: Math.max(1, Math.min(span, totalBars - from + 1)) }
}
