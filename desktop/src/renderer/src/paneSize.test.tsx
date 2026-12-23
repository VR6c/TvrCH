// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clampPane, usePaneSize } from './paneSize'

beforeEach(() => localStorage.clear())

describe('usePaneSize', () => {
  it('starts at the default, clamps, and remembers', () => {
    const h = renderHook(() => usePaneSize('k', 240, 200, 480))
    expect(h.result.current.size).toBe(240)
    act(() => h.result.current.setSize(999))
    expect(h.result.current.size).toBe(480)
    act(() => h.result.current.setSize(100))
    expect(h.result.current.size).toBe(200)
    act(() => h.result.current.setSize(301.4))
    expect(localStorage.getItem('k')).toBe('301')
    const again = renderHook(() => usePaneSize('k', 240, 200, 480))
    expect(again.result.current.size).toBe(301)
  })
  it('resets to the default', () => {
    const h = renderHook(() => usePaneSize('k', 240, 200, 480))
    act(() => h.result.current.setSize(400))
    act(() => h.result.current.reset())
    expect(h.result.current.size).toBe(240)
  })
  it('ignores junk or out-of-range stored values and survives blocked storage', () => {
    localStorage.setItem('k', 'wide')
    expect(renderHook(() => usePaneSize('k', 240, 200, 480)).result.current.size).toBe(240)
    localStorage.setItem('k', '9000')
    expect(renderHook(() => usePaneSize('k', 240, 200, 480)).result.current.size).toBe(480)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const h = renderHook(() => usePaneSize('z', 240, 200, 480))
    expect(() => act(() => h.result.current.setSize(300))).not.toThrow()
    expect(h.result.current.size).toBe(300)
    vi.restoreAllMocks()
  })
  it('clampPane rounds', () => expect(clampPane(250.6, 200, 480)).toBe(251))
})
