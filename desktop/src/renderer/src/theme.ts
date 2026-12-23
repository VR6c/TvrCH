import { useSyncExternalStore } from 'react'

export type ThemePref = 'system' | 'light' | 'dark'
const KEY = 'tvr.theme'

export const resolveTheme = (pref: ThemePref, systemDark: boolean): 'light' | 'dark' =>
  pref === 'system' ? (systemDark ? 'dark' : 'light') : pref

const isPref = (v: unknown): v is ThemePref => v === 'system' || v === 'light' || v === 'dark'
const systemDark = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches

let pref: ThemePref = 'system'
try { const v = localStorage.getItem(KEY); if (isPref(v)) pref = v } catch { /* storage blocked */ }
const listeners = new Set<() => void>()

function apply(): void {
  const r = resolveTheme(pref, systemDark())
  document.documentElement.dataset.theme = r
  document.documentElement.style.colorScheme = r
  listeners.forEach((l) => l())
}

export function setThemePref(p: ThemePref): void {
  pref = p
  try { localStorage.setItem(KEY, p) } catch { /* storage blocked */ }
  apply()
}

/** Call once before rendering so the first paint already has the right colours. Follows the OS while pref is "system". */
export function initTheme(): void {
  apply()
  if (typeof matchMedia === 'function') matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (pref === 'system') apply() })
}

const snapshot = (): string => `${pref}|${resolveTheme(pref, systemDark())}`
export function useTheme(): { pref: ThemePref; resolved: 'light' | 'dark'; setPref: (p: ThemePref) => void } {
  const s = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, snapshot)
  const [p, r] = s.split('|') as [ThemePref, 'light' | 'dark']
  return { pref: p, resolved: r, setPref: setThemePref }
}
