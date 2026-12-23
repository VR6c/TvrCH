// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResizeHandle } from './ResizeHandle'

afterEach(cleanup)
const setup = (edge: 'right' | 'left', value = 300) => {
  const onChange = vi.fn(), onReset = vi.fn()
  render(<ResizeHandle edge={edge} label="Resize pane" value={value} min={200} max={500} onChange={onChange} onReset={onReset} />)
  return { sep: screen.getByRole('separator', { name: 'Resize pane' }), onChange, onReset }
}

describe('ResizeHandle', () => {
  it('is an accessible vertical separator with its current, minimum and maximum size', () => {
    const { sep } = setup('right')
    expect(sep.getAttribute('aria-orientation')).toBe('vertical')
    expect([sep.getAttribute('aria-valuenow'), sep.getAttribute('aria-valuemin'), sep.getAttribute('aria-valuemax')]).toEqual(['300', '200', '500'])
    expect(sep.tabIndex).toBe(0)
  })
  it('a right-edge handle grows when dragged right', () => {
    const { sep, onChange } = setup('right')
    fireEvent.pointerDown(sep, { clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 150 })
    expect(onChange).toHaveBeenLastCalledWith(350)
    fireEvent.pointerMove(window, { clientX: 60 })
    expect(onChange).toHaveBeenLastCalledWith(260)
    fireEvent.pointerUp(window)
    onChange.mockClear()
    fireEvent.pointerMove(window, { clientX: 500 })                      // listeners are gone after release
    expect(onChange).not.toHaveBeenCalled()
  })
  it('a left-edge handle grows when dragged left', () => {
    const { sep, onChange } = setup('left')
    fireEvent.pointerDown(sep, { clientX: 400 })
    fireEvent.pointerMove(window, { clientX: 350 })
    expect(onChange).toHaveBeenLastCalledWith(350)
    fireEvent.pointerUp(window)
  })
  it('uses the arrow keys in the direction the edge implies, and a bigger step with shift', () => {
    const r = setup('right')
    fireEvent.keyDown(r.sep, { key: 'ArrowRight' })
    expect(r.onChange).toHaveBeenLastCalledWith(316)
    fireEvent.keyDown(r.sep, { key: 'ArrowLeft', shiftKey: true })
    expect(r.onChange).toHaveBeenLastCalledWith(252)
    cleanup()
    const l = setup('left')
    fireEvent.keyDown(l.sep, { key: 'ArrowLeft' })
    expect(l.onChange).toHaveBeenLastCalledWith(316)                      // pulling the left edge left widens the pane
    fireEvent.keyDown(l.sep, { key: 'ArrowRight' })
    expect(l.onChange).toHaveBeenLastCalledWith(284)
  })
  it('resets with Home or a double-click, and ignores other keys', () => {
    const { sep, onChange, onReset } = setup('right')
    fireEvent.keyDown(sep, { key: 'Home' })
    fireEvent.doubleClick(sep)
    expect(onReset).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(sep, { key: 'a' })
    fireEvent.keyDown(sep, { key: 'ArrowUp' })
    expect(onChange).not.toHaveBeenCalled()
  })
  it('restores the cursor after a drag', () => {
    const { sep } = setup('right')
    fireEvent.pointerDown(sep, { clientX: 0 })
    expect(document.body.style.cursor).toBe('col-resize')
    fireEvent.pointerUp(window)
    expect(document.body.style.cursor).toBe('')
  })
})
