// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TimelineMinimap } from './TimelineMinimap'

afterEach(cleanup)
const lanes = [[{ start: 1, len: 8 }], [{ start: 9, len: 8 }]]
const props = { lanes, colors: ['#111', '#222'], markers: [9], totalBars: 16 }

function mount(view: { start: number; size: number }, onSeek = vi.fn()) {
  render(<TimelineMinimap {...props} view={view} onSeek={onSeek} />)
  const el = screen.getByRole('group', { name: 'Timeline overview' })
  el.getBoundingClientRect = () => ({ left: 100, width: 400, top: 0, right: 500, bottom: 32, height: 32, x: 100, y: 0, toJSON: () => ({}) })
  return { el, onSeek }
}

describe('TimelineMinimap', () => {
  it('draws the visible window only when zoomed in', () => {
    mount({ start: 0.25, size: 0.5 })
    const win = screen.getByLabelText('Visible area')
    expect(win.style.left).toBe('25%')
    expect(win.style.width).toBe('50%')
    cleanup()
    mount({ start: 0, size: 1 })
    expect(screen.queryByLabelText('Visible area')).toBeNull()
  })

  it('places regions and markers in proportion to the arrangement', () => {
    const { el } = mount({ start: 0, size: 0.5 })
    const rects = Array.from(el.querySelectorAll<HTMLElement>('.top-\\[2px\\]'))
    expect(rects.map((r) => [r.style.left, r.style.width])).toEqual([['0%', '50%'], ['50%', '50%']])
    expect(el.querySelector<HTMLElement>('.bg-hot\\/70')!.style.left).toBe('50%') // marker at bar 9 of 16
  })

  it('seeks on click and while dragging, clamped to the strip', () => {
    const { el, onSeek } = mount({ start: 0, size: 0.5 })
    fireEvent.pointerDown(el, { clientX: 300, pointerId: 1 })
    expect(onSeek).toHaveBeenLastCalledWith(0.5)
    fireEvent.pointerMove(el, { clientX: 400, buttons: 1 })
    expect(onSeek).toHaveBeenLastCalledWith(0.75)
    fireEvent.pointerMove(el, { clientX: 900, buttons: 1 })
    expect(onSeek).toHaveBeenLastCalledWith(1)
    fireEvent.pointerMove(el, { clientX: 10, buttons: 1 })
    expect(onSeek).toHaveBeenLastCalledWith(0)
    onSeek.mockClear()
    fireEvent.pointerMove(el, { clientX: 300, buttons: 0 }) // hovering does nothing
    expect(onSeek).not.toHaveBeenCalled()
  })
})
