import { describe, expect, it } from 'vitest'
import { replaceChord, splitChords } from './chordText'

describe('chord text', () => {
  it('splits on spaces, commas and bars', () => {
    expect(splitChords('Em C,G | D\n')).toEqual(['Em', 'C', 'G', 'D'])
    expect(splitChords('')).toEqual([])
  })
  it('replaces one chord and leaves the rest exactly as typed', () => {
    expect(replaceChord('Em  C, G | D', 1, 'Am')).toBe('Em  Am, G | D')
    expect(replaceChord('Em C G D', 3, 'D7')).toBe('Em C G D7')
    expect(replaceChord('Em C', 5, 'X')).toBe('Em C')
    expect(replaceChord('Em/B C', 0, 'Em')).toBe('Em C')
  })
})
