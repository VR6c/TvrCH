import type { Analysis, Cue, Region } from './types'

export interface PlacedCue { bar: number; label: string }

/** Where a track's cue points land on the mashup timeline (1-based bars), for each region that covers them. */
export function placeCues(a: Analysis | null | undefined, cues: Cue[], regions: Region[]): PlacedCue[] {
  if (!a?.bpm || !cues.length) return []
  const barSec = 240 / a.bpm
  const out: PlacedCue[] = []
  for (const c of cues) {
    const src = (c.sec - a.downbeat_sec) / barSec // bars after the downbeat, in the source's own tempo
    for (const r of regions) {
      if (src >= r.source_offset_bars - 1e-9 && src < r.source_offset_bars + r.length_bars) {
        out.push({ bar: Math.round((r.start_bar + src - r.source_offset_bars) * 1000) / 1000, label: c.label })
      }
    }
  }
  return out.sort((x, y) => x.bar - y.bar)
}

/** mm:ss.s for the cue list. */
export const fmtTime = (s: number): string => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`

export function parseTime(text: string): number | null {
  const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(text)
  return m ? (m[1] ? +m[1] * 60 : 0) + +m[2] : null
}
