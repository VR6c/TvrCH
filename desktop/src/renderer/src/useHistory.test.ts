// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useHistory } from './useHistory'

function setup(initial = 0) {
  let t = 0
  const hook = renderHook(() => useHistory(initial, () => t))
  return { hook, advance: (ms: number) => { t += ms } }
}

describe('useHistory', () => {
  it('undoes and redoes discrete edits', () => {
    const { hook } = setup(1)
    act(() => hook.result.current.set(2))
    act(() => hook.result.current.set(3))
    expect(hook.result.current.state).toBe(3)
    act(() => hook.result.current.undo())
    expect(hook.result.current.state).toBe(2)
    act(() => hook.result.current.undo())
    act(() => hook.result.current.undo()) // nothing left: no-op
    expect(hook.result.current.state).toBe(1)
    expect(hook.result.current.canUndo).toBe(false)
    act(() => hook.result.current.redo())
    expect(hook.result.current.state).toBe(2)
    expect(hook.result.current.canRedo).toBe(true)
  })

  it('a new edit clears the redo stack', () => {
    const { hook } = setup(1)
    act(() => hook.result.current.set(2))
    act(() => hook.result.current.undo())
    act(() => hook.result.current.set(9))
    expect(hook.result.current.canRedo).toBe(false)
  })

  it('coalesces rapid edits with the same key into one step', () => {
    const { hook, advance } = setup(0)
    for (const v of [1, 2, 3, 4]) { act(() => hook.result.current.set(v, 'drag')); advance(100) }
    act(() => hook.result.current.undo())
    expect(hook.result.current.state).toBe(0) // the whole drag undone at once
    act(() => hook.result.current.redo())
    expect(hook.result.current.state).toBe(4)
  })

  it('does not coalesce after a pause or across different keys', () => {
    const { hook, advance } = setup(0)
    act(() => hook.result.current.set(1, 'a'))
    advance(2000)
    act(() => hook.result.current.set(2, 'a'))
    act(() => hook.result.current.set(3, 'b'))
    act(() => hook.result.current.undo())
    expect(hook.result.current.state).toBe(2)
    act(() => hook.result.current.undo())
    expect(hook.result.current.state).toBe(1)
  })

  it('replace and reset do not create undo steps', () => {
    const { hook } = setup(0)
    act(() => hook.result.current.set(1))
    act(() => hook.result.current.replace(5))
    act(() => hook.result.current.undo())
    expect(hook.result.current.state).toBe(0)
    act(() => hook.result.current.reset(7))
    expect(hook.result.current.state).toBe(7)
    expect(hook.result.current.canUndo).toBe(false)
  })

  it('accepts updater functions and ignores no-op sets', () => {
    const { hook } = setup(1)
    act(() => hook.result.current.set((n) => n + 1))
    act(() => hook.result.current.set(2))
    act(() => hook.result.current.undo())
    expect(hook.result.current.state).toBe(1)
  })
})
