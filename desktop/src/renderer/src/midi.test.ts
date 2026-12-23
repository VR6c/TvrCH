import { describe, expect, it } from 'vitest'
import { parseMidi } from './midi'
import { hexToBuffer, MIDI_FIXTURES } from './midiFixtures'
import { schedule, voiceFor } from './midiSynth'

const parse = (name: string) => parseMidi(hexToBuffer(MIDI_FIXTURES[name]))

describe('parseMidi on files from the backend generator', () => {
  it('reads tempo, resolution and the chord notes', () => {
    const m = parse('x_chords.mid')
    expect(m.ppqn).toBe(480)
    expect(m.bpm).toBe(140)
    expect(m.beats).toBe(8) // two 4/4 bars
    const bar1 = m.notes.filter((n) => n.start === 0).map((n) => n.pitch % 12).sort((a, b) => a - b)
    expect(bar1).toEqual([4, 7, 11]) // E minor triad: E G B
    const bar2 = m.notes.filter((n) => n.start === 4).map((n) => n.pitch % 12).sort((a, b) => a - b)
    expect(bar2).toEqual([2, 7, 11]) // G major triad: D G B
    expect(m.notes.every((n) => n.dur === 4 && n.channel === 0)).toBe(true)
  })

  it('reads the bass line anchored on E2', () => {
    const m = parse('x_bass_drop_anchor_em.mid')
    expect(m.notes.length).toBeGreaterThan(2)
    expect(m.notes[0]).toMatchObject({ start: 0, pitch: 40 }) // E2
    expect(m.notes.every((n) => n.start >= 0 && n.dur > 0 && n.vel > 0)).toBe(true)
  })

  it('reads the sidechain kick on the drum channel, four to the bar', () => {
    const m = parse('x_sidechain.mid')
    expect(m.notes).toHaveLength(8)
    expect(m.notes.every((n) => n.channel === 9 && n.pitch === 36)).toBe(true)
    expect(m.notes.map((n) => n.start)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })

  it('rejects things that are not MIDI', () => {
    expect(() => parseMidi(new TextEncoder().encode('RIFF....WAVEfmt ......').buffer as ArrayBuffer)).toThrow('not a MIDI file')
  })
})

describe('synth helpers', () => {
  it('chooses a voice from content and file name', () => {
    expect(voiceFor('/p/x_sidechain.mid', parse('x_sidechain.mid').notes)).toBe('kick')
    expect(voiceFor('/p/x_bass_drop_anchor_em.mid', parse('x_bass_drop_anchor_em.mid').notes)).toBe('bass')
    expect(voiceFor('/p/x_chords.mid', parse('x_chords.mid').notes)).toBe('chords')
  })

  it('schedules in seconds at the requested tempo, in whole bars', () => {
    const m = parse('x_chords.mid')
    const fast = schedule(m, 140)
    const slow = schedule(m, 70)
    expect(fast.length).toBeCloseTo((8 * 60) / 140, 5)
    expect(slow.length).toBeCloseTo(fast.length * 2, 5)
    const e = fast.notes.find((n) => n.at === 0 && Math.abs(n.freq - 329.63) < 1)
    expect(e).toBeTruthy() // E4 sounds at 329.6 Hz
    expect(fast.notes.find((n) => n.at > 0)!.at).toBeCloseTo((4 * 60) / 140, 5)
  })
})
