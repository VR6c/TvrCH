import { describe, expect, it } from 'vitest'
import { flName } from './flExport'
import type { Track } from './types'

const track = (bpm: number | null, key: string | null): Track =>
  ({ analysis: { bpm, key } }) as unknown as Track

describe('flName', () => {
  it('appends bpm and key before the extension', () => {
    expect(flName('/x/stems/vocals.wav', track(127.6, 'Am'))).toBe('vocals_128bpm_Am.wav')
  })
  it('prefixes the track title, sanitised', () => {
    expect(flName('/x/drums.wav', track(140, 'F#m'), 'My Song (v2)')).toBe('My_Song_v2_drums_140bpm_F#m.wav')
  })
  it('omits missing analysis', () => {
    expect(flName('/x/bass.wav', track(null, null))).toBe('bass.wav')
  })
})
