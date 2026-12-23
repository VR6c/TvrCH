import { describe, expect, it } from 'vitest'
import { clampZoom, MAX_ZOOM, rulerStep, scrollAfterZoom, scrollForClick, viewport } from './timelineView'

describe('zoom', () => {
  it('clamps to the supported range', () => {
    expect(clampZoom(0.2)).toBe(1)
    expect(clampZoom(99)).toBe(MAX_ZOOM)
    expect(clampZoom(2.345)).toBe(2.35)
  })
  it('spaces ruler labels more tightly as you zoom in', () => {
    expect([1, 2.9, 3, 5.9, 6, 16].map(rulerStep)).toEqual([4, 4, 2, 2, 1, 1])
  })
  it('keeps the point under the pointer fixed', () => {
    // pointer 100 px into the view, scrolled 300 px at 2x: content x = 400 -> at 4x it is 800, so scroll to 700
    expect(scrollAfterZoom(300, 100, 2, 4)).toBe(700)
    expect(scrollAfterZoom(0, 0, 4, 1)).toBe(0)
    expect(scrollAfterZoom(10, 500, 4, 1)).toBe(0) // never negative
  })
})

describe('viewport', () => {
  it('reports the visible window as fractions of the whole timeline', () => {
    expect(viewport(0, 500, 2000)).toEqual({ start: 0, size: 0.25 })
    expect(viewport(1000, 500, 2000)).toEqual({ start: 0.5, size: 0.25 })
    expect(viewport(5000, 500, 2000)).toEqual({ start: 0.75, size: 0.25 }) // clamped to the end
  })
  it('is the whole timeline when nothing is zoomed or the size is unknown', () => {
    expect(viewport(0, 800, 800)).toEqual({ start: 0, size: 1 })
    expect(viewport(0, 0, 0)).toEqual({ start: 0, size: 1 })
  })
  it('centres the viewport on a minimap click without leaving the ends', () => {
    expect(scrollForClick(0.5, 500, 2000)).toBe(750)
    expect(scrollForClick(0, 500, 2000)).toBe(0)
    expect(scrollForClick(1, 500, 2000)).toBe(1500)
  })
})
