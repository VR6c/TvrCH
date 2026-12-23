export const PPQN = 24

/** MIDI Song Position Pointer counts 16th notes from the start; the track's downbeat is bar 1. */
export function songPosition(posSec: number, downbeatSec: number, bpm: number): number {
  const p = Math.round(((posSec - downbeatSec) * bpm * 4) / 60)
  return Math.min(0x3fff, Math.max(0, p)) // SPP is a 14-bit value
}

export const sppBytes = (pos: number): [number, number, number] => [0xf2, pos & 0x7f, (pos >> 7) & 0x7f]

export const clampBpm = (b: number, fallback: number): number =>
  Number.isFinite(b) ? Math.min(300, Math.max(20, b)) : fallback

export const tickIntervalMs = (bpm: number): number => 60000 / (bpm * PPQN)
