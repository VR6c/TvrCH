import { describe, expect, it } from 'vitest'
import { addNote, deleteNotes, editedName, fromParsed, GRIDS, isBlackKey, moveNotes, noteAt, pitchName, pitchRange, resizeNote, RollNote, snap, toParsed, toWriteNotes, transposeNotes } from './pianoRoll'
import { parseMidi } from './midi'
import { hexToBuffer, MIDI_FIXTURES } from './midiFixtures'

const n = (id: number, start: number, pitch: number, dur = 1): RollNote => ({ id, start, dur, pitch, vel: 100, channel: 0 })
const ids = (...v: number[]): Set<number> => new Set(v)

describe('snap and add', () => {
  it('snaps to the grid', () => {
    expect([snap(0.3, 0.25), snap(0.38, 0.25), snap(1.9, 1), snap(0.06, 0.125)]).toEqual([0.25, 0.5, 2, 0])
  })
  it('adds a grid-length note at the snapped beat, clamped to the MIDI range', () => {
    const r = addNote([], 1.37, 64.4, GRIDS['1/8'])
    expect(r.notes).toEqual([{ id: 0, start: 1.5, dur: 0.5, pitch: 64, vel: 100, channel: 0 }])
    expect(addNote([], -3, 200, 0.25).notes[0]).toMatchObject({ start: 0, pitch: 127 })
    expect(addNote([], 0, -9, 0.25).notes[0].pitch).toBe(0)
  })
  it('does not stack a second note on the same start and pitch, and gives fresh ids', () => {
    const first = addNote([], 1, 60, 0.25)
    const again = addNote(first.notes, 1.05, 60, 0.25)
    expect(again.notes).toHaveLength(1)
    expect(again.id).toBe(first.id)
    const other = addNote(first.notes, 1, 62, 0.25)
    expect(other.notes.map((x) => x.id)).toEqual([0, 1])
    expect(addNote(deleteNotes(other.notes, ids(0)), 5, 60, 0.25).id).toBe(2)
  })
})

describe('move, resize, delete, transpose', () => {
  const notes = [n(0, 0, 60), n(1, 2, 64), n(2, 4, 67)]
  it('moves a selection together, snapped', () => {
    const r = moveNotes(notes, ids(0, 1), 0.6, 2, 0.25)
    expect(r.map((x) => [x.start, x.pitch])).toEqual([[0.5, 62], [2.5, 66], [4, 67]])
  })
  it('keeps the group shape against the edges instead of squashing it', () => {
    const left = moveNotes(notes, ids(0, 1), -5, 0, 0.25)
    expect(left.map((x) => x.start)).toEqual([0, 2, 4])        // the earliest note is already at 0
    const edge = moveNotes([n(0, 1, 125), n(1, 2, 120)], ids(0, 1), 0, 9, 0.25)
    expect(edge.map((x) => x.pitch)).toEqual([127, 122])        // capped by the highest note, spacing kept
    expect(moveNotes(notes, ids(), 1, 1, 0.25)).toBe(notes)
  })
  it('resizes to a grid multiple, never below one grid step', () => {
    expect(resizeNote(notes, 1, 1.37, 0.25)[1].dur).toBe(1.25)
    expect(resizeNote(notes, 1, 0, 0.25)[1].dur).toBe(0.25)
    expect(resizeNote(notes, 9, 3, 0.25)).toEqual(notes)
  })
  it('deletes and transposes selections', () => {
    expect(deleteNotes(notes, ids(1)).map((x) => x.id)).toEqual([0, 2])
    expect(transposeNotes(notes, ids(0, 2), 12).map((x) => x.pitch)).toEqual([72, 64, 79])
    expect(transposeNotes(notes, ids(0), -100)[0].pitch).toBe(0)
  })
})

describe('view helpers', () => {
  it('shows the notes with room to spare, at least two octaves, inside the MIDI range', () => {
    expect(pitchRange([])).toEqual({ lo: 48, hi: 72 })
    const r = pitchRange([n(0, 0, 60), n(1, 1, 64)])
    expect(r.hi - r.lo).toBeGreaterThanOrEqual(24)
    expect(r.lo <= 57 && r.hi >= 67).toBe(true)
    expect(pitchRange([n(0, 0, 2)]).lo).toBe(0)
    expect(pitchRange([n(0, 0, 126)]).hi).toBe(127)
  })
  it('finds the note under a point, preferring the one drawn last', () => {
    const stack = [n(0, 0, 60, 4), n(1, 1, 60, 1)]
    expect(noteAt(stack, 1.5, 60)?.id).toBe(1)
    expect(noteAt(stack, 3, 60)?.id).toBe(0)
    expect(noteAt(stack, 4, 60)).toBeUndefined()
    expect(noteAt(stack, 1, 61)).toBeUndefined()
  })
  it('names pitches and black keys', () => {
    expect([pitchName(60), pitchName(61), pitchName(21), pitchName(127)]).toEqual(['C4', 'C#4', 'A0', 'G9'])
    expect([60, 61, 62, 63, 64, 66].map(isBlackKey)).toEqual([false, true, false, true, false, true])
  })
  it('suggests a non-clobbering name for an edited file', () => {
    expect(editedName('/p/midi/song_chords.mid')).toBe('song_chords_edited')
    expect(editedName('/p/midi/song_chords_edited.mid')).toBe('song_chords_edited')
    expect(editedName('/p/midi/song_chords_edited_3.mid')).toBe('song_chords_edited')
  })
})

describe('round trip with the parser', () => {
  it('reads a real generated file and writes the same notes back', () => {
    const roll = fromParsed(parseMidi(hexToBuffer(MIDI_FIXTURES['x_chords.mid'])))
    expect(roll).toHaveLength(6)
    expect(roll.map((x) => x.id)).toEqual([0, 1, 2, 3, 4, 5])
    const out = toWriteNotes(roll)
    expect(out[0]).toEqual({ start: 0, dur: 4, pitch: 64, vel: 90, channel: 0 })
    expect(out).toHaveLength(6)
    const parsed = toParsed(roll, 140)
    expect(parsed.bpm).toBe(140)
    expect(parsed.beats).toBe(8)
    expect(parsed.notes.every((x, i, a) => i === 0 || a[i - 1].start <= x.start)).toBe(true)
  })
  it('sorts written notes by time then pitch', () => {
    const out = toWriteNotes([n(0, 2, 60), n(1, 0, 67), n(2, 0, 60)])
    expect(out.map((x) => [x.start, x.pitch])).toEqual([[0, 60], [0, 67], [2, 60]])
  })
})
