import { useCallback, useState } from 'react'

export const clampPane = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.round(v)))

function read(key: string, fallback: number, min: number, max: number): number {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isFinite(n) && n > 0 ? clampPane(n, min, max) : fallback
  } catch { return fallback }
}

/** A pane width that remembers itself between launches. */
export function usePaneSize(key: string, fallback: number, min: number, max: number) {
  const [size, setSizeState] = useState(() => read(key, fallback, min, max))
  const setSize = useCallback((v: number) => {
    const next = clampPane(v, min, max)
    setSizeState(next)
    try { localStorage.setItem(key, String(next)) } catch { /* storage blocked */ }
  }, [key, min, max])
  const reset = useCallback(() => setSize(fallback), [setSize, fallback])
  return { size, setSize, reset }
}
