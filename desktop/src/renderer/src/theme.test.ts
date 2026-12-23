// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

function mockMedia(dark: boolean) {
  const listeners: (() => void)[] = []
  const state = { dark }
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return state.dark },
    addEventListener: (_: string, cb: () => void) => listeners.push(cb)
  }))
  return { flip: (d: boolean) => { state.dark = d; listeners.forEach((l) => l()) } }
}

beforeEach(() => { localStorage.clear(); vi.resetModules(); document.documentElement.removeAttribute('data-theme') })

describe('resolveTheme', () => {
  it('follows the system only when asked to', async () => {
    const { resolveTheme } = await import('./theme')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
  })
})

describe('theme store', () => {
  it('applies the system theme on init and tracks OS changes', async () => {
    const media = mockMedia(true)
    const { initTheme } = await import('./theme')
    initTheme()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    media.flip(false)
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('an explicit choice wins over the system and is remembered', async () => {
    const media = mockMedia(true)
    const t = await import('./theme')
    t.initTheme()
    t.setThemePref('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    media.flip(false); media.flip(true) // OS changes are ignored now
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem('tvr.theme')).toBe('light')
    vi.resetModules()
    const again = await import('./theme')
    again.initTheme()
    expect(document.documentElement.dataset.theme).toBe('light') // restored on the next launch
  })

  it('ignores junk in storage and survives blocked storage', async () => {
    mockMedia(false)
    localStorage.setItem('tvr.theme', 'neon')
    const t = await import('./theme')
    t.initTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    expect(() => t.setThemePref('dark')).not.toThrow()
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})
