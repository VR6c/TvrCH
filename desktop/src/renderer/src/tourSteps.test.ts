import { beforeEach, describe, expect, it } from 'vitest'
import { placePopover, TOUR } from './tourSteps'

const view = { width: 1200, height: 800 }
const pop = { width: 320, height: 160 }

describe('tour data', () => {
  it('has unique ids, a title and text for every step, starting with a welcome that has no anchor', () => {
    expect(new Set(TOUR.map((s) => s.id)).size).toBe(TOUR.length)
    expect(TOUR[0].anchor).toBeNull()
    expect(TOUR.every((s) => s.title && s.body.length > 20)).toBe(true)
  })
})

describe('placePopover', () => {
  it('centres when there is no anchor or the anchor has no size', () => {
    expect(placePopover(null, pop, view)).toMatchObject({ placement: 'center', left: 440 })
    expect(placePopover({ left: 0, top: 0, width: 0, height: 0 }, pop, view).placement).toBe('center')
  })
  it('prefers the right of the anchor, then below, left, above', () => {
    expect(placePopover({ left: 10, top: 100, width: 200, height: 300 }, pop, view)).toEqual({ left: 222, top: 100, placement: 'right' })
    const below = placePopover({ left: 900, top: 20, width: 280, height: 30 }, pop, view)
    expect(below.placement).toBe('below')
    expect(below.top).toBe(62)
    const left = placePopover({ left: 900, top: 100, width: 280, height: 690 }, pop, view)
    expect(left.placement).toBe('left')
    expect(left.left).toBe(900 - 12 - 320)
    expect(placePopover({ left: 300, top: 700, width: 900, height: 90 }, pop, { width: 1200, height: 800 }).placement).toBe('above')
  })
  it('always stays inside the viewport', () => {
    for (const a of [{ left: 1190, top: 5, width: 5, height: 5 }, { left: 0, top: 790, width: 5, height: 5 }, { left: 600, top: 400, width: 10, height: 10 }]) {
      const p = placePopover(a, pop, view)
      expect(p.left).toBeGreaterThanOrEqual(0)
      expect(p.left + pop.width).toBeLessThanOrEqual(view.width)
      expect(p.top).toBeGreaterThanOrEqual(0)
      expect(p.top + pop.height).toBeLessThanOrEqual(view.height)
    }
  })
})
