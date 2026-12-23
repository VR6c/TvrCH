import { useCallback, useRef, useState } from 'react'

const COALESCE_MS = 700
const LIMIT = 100

export interface History<T> {
  state: T
  /** Apply a change. Edits sharing a `key` within COALESCE_MS (a drag, a typed number) become one undo step. */
  set(next: T | ((prev: T) => T), key?: string): void
  /** Replace the current state without recording an undo step (e.g. loading, or an automatic suggestion). */
  replace(next: T | ((prev: T) => T)): void
  /** Start over from a new baseline and forget all history. */
  reset(next: T): void
  undo(): void
  redo(): void
  canUndo: boolean
  canRedo: boolean
}

export function useHistory<T>(initial: T, now: () => number = Date.now): History<T> {
  const [, bump] = useState(0)
  const cur = useRef(initial)
  const past = useRef<T[]>([])
  const future = useRef<T[]>([])
  const last = useRef<{ key: string; at: number } | null>(null)
  const render = (): void => bump((n) => n + 1)
  const resolve = (next: T | ((p: T) => T)): T => (typeof next === 'function' ? (next as (p: T) => T)(cur.current) : next)

  const set = useCallback((next: T | ((p: T) => T), key?: string) => {
    const value = resolve(next)
    if (Object.is(value, cur.current)) return
    const t = now()
    const merge = key !== undefined && last.current?.key === key && t - last.current.at < COALESCE_MS
    if (!merge) {
      past.current.push(cur.current)
      if (past.current.length > LIMIT) past.current.shift()
    }
    last.current = key !== undefined ? { key, at: t } : null
    future.current = []
    cur.current = value
    render()
  }, [now])

  const replace = useCallback((next: T | ((p: T) => T)) => { cur.current = resolve(next); render() }, [])
  const reset = useCallback((next: T) => {
    cur.current = next; past.current = []; future.current = []; last.current = null; render()
  }, [])
  const undo = useCallback(() => {
    const prev = past.current.pop()
    if (prev === undefined) return
    future.current.push(cur.current)
    cur.current = prev
    last.current = null
    render()
  }, [])
  const redo = useCallback(() => {
    const next = future.current.pop()
    if (next === undefined) return
    past.current.push(cur.current)
    cur.current = next
    last.current = null
    render()
  }, [])

  return { state: cur.current, set, replace, reset, undo, redo, canUndo: past.current.length > 0, canRedo: future.current.length > 0 }
}
