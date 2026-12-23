import { describe, expect, it } from 'vitest'
import { clampBpm, songPosition, sppBytes, tickIntervalMs } from './clock'

describe('songPosition', () => {
  it('is 0 at or before the downbeat', () => {
    expect(songPosition(0, 0.5, 128)).toBe(0)
    expect(songPosition(0.5, 0.5, 128)).toBe(0)
  })
  it('counts 16ths: one bar of 4/4 at 120 BPM is 16', () => {
    expect(songPosition(2, 0, 120)).toBe(16)
    expect(songPosition(2.5, 0.5, 120)).toBe(16)
  })
  it('caps at the 14-bit SPP maximum', () => {
    expect(songPosition(1e6, 0, 200)).toBe(0x3fff)
  })
})

describe('sppBytes', () => {
  it('splits into 7-bit LSB then MSB', () => {
    expect(sppBytes(0)).toEqual([0xf2, 0, 0])
    expect(sppBytes(130)).toEqual([0xf2, 2, 1])
    expect(sppBytes(0x3fff)).toEqual([0xf2, 0x7f, 0x7f])
  })
})

describe('clampBpm / tickIntervalMs', () => {
  it('clamps to a sane range and ignores NaN', () => {
    expect(clampBpm(5, 120)).toBe(20)
    expect(clampBpm(999, 120)).toBe(300)
    expect(clampBpm(NaN, 120)).toBe(120)
  })
  it('24 ticks per beat', () => {
    expect(tickIntervalMs(120) * 24).toBeCloseTo(500)
  })
})
