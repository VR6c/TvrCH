import type { ParsedMidi } from './midi'
import type { MidiWriteNote } from './types'

export interface RollNote { id: number; start: number; dur: number; pitch: number; vel: number; channel: number } // beats

export const GRIDS: Record<string, number> = { '1/4': 1, '1/8': 0.5, '1/16': 0.25, '1/32': 0.125 }

export const snap = (v: number, grid: number): number => Math.round(v / grid) * grid
const clampPitch = (p: number): number => Math.min(127, Math.max(0, Math.round(p)))
const round3 = (n: number): number => Math.round(n * 1000) / 1000

export function fromParsed(m: ParsedMidi): RollNote[] {
  return m.notes.map((n, id) => ({ id, start: round3(n.start), dur: round3(n.dur), pitch: n.pitch, vel: n.vel, channel: n.channel }))
}

/** What the player expects: ticks are gone, so beats are kept as-is with a fixed 480 PPQN. */
export function toParsed(notes: RollNote[], bpm: number): ParsedMidi {
  const beats = notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0)
  return { ppqn: 480, bpm, beats, notes: notes.map(({ start, dur, pitch, vel, channel }) => ({ start, dur, pitch, vel, channel })).sort((a, b) => a.start - b.start) }
}

const nextId = (notes: RollNote[]): number => notes.reduce((m, n) => Math.max(m, n.id), -1) + 1

/** Add a note at a grid position. If one already starts there on that pitch, nothing is added (and its id is returned). */
export function addNote(notes: RollNote[], beat: number, pitch: number, grid: number, channel = 0): { notes: RollNote[]; id: number } {
  const start = Math.max(0, snap(beat, grid))
  const p = clampPitch(pitch)
  const hit = notes.find((n) => n.pitch === p && n.channel === channel && Math.abs(n.start - start) < 1e-6)
  if (hit) return { notes, id: hit.id }
  const id = nextId(notes)
  return { notes: [...notes, { id, start, dur: grid, pitch: p, vel: 100, channel }], id }
}

export function moveNotes(notes: RollNote[], ids: Set<number>, dBeats: number, dPitch: number, grid: number): RollNote[] {
  const sel = notes.filter((n) => ids.has(n.id))
  if (!sel.length) return notes
  // clamp the whole group so it keeps its shape against the edges
  const minStart = Math.min(...sel.map((n) => n.start))
  const lo = Math.min(...sel.map((n) => n.pitch)), hi = Math.max(...sel.map((n) => n.pitch))
  const db = Math.max(-minStart, snap(dBeats, grid))
  const dp = Math.min(127 - hi, Math.max(-lo, Math.round(dPitch)))
  return notes.map((n) => (ids.has(n.id) ? { ...n, start: round3(n.start + db), pitch: n.pitch + dp } : n))
}

export function resizeNote(notes: RollNote[], id: number, dur: number, grid: number): RollNote[] {
  return notes.map((n) => (n.id === id ? { ...n, dur: round3(Math.max(grid, snap(dur, grid))) } : n))
}

export const deleteNotes = (notes: RollNote[], ids: Set<number>): RollNote[] => notes.filter((n) => !ids.has(n.id))

export function transposeNotes(notes: RollNote[], ids: Set<number>, semitones: number): RollNote[] {
  return moveNotes(notes, ids, 0, semitones, 0.001)
}

/** Rows to show: the notes' range with a little room, never fewer than two octaves. */
export function pitchRange(notes: RollNote[]): { lo: number; hi: number } {
  if (!notes.length) return { lo: 48, hi: 72 }
  let lo = Math.min(...notes.map((n) => n.pitch)) - 3, hi = Math.max(...notes.map((n) => n.pitch)) + 3
  if (hi - lo < 24) { const pad = Math.ceil((24 - (hi - lo)) / 2); lo -= pad; hi += pad }
  return { lo: Math.max(0, lo), hi: Math.min(127, hi) }
}

export function noteAt(notes: RollNote[], beat: number, pitch: number): RollNote | undefined {
  return [...notes].reverse().find((n) => n.pitch === pitch && beat >= n.start && beat < n.start + n.dur)
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export const pitchName = (p: number): string => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`
export const isBlackKey = (p: number): boolean => [1, 3, 6, 8, 10].includes(p % 12)

export const toWriteNotes = (notes: RollNote[]): MidiWriteNote[] =>
  [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch).map(({ start, dur, pitch, vel, channel }) => ({ start, dur, pitch, vel, channel }))

/** "song_chords.mid" -> "song_chords_edited" */
export const editedName = (path: string): string => `${(path.split('/').pop() ?? 'midi').replace(/\.mid$/i, '').replace(/_edited(_\d+)?$/, '')}_edited`
