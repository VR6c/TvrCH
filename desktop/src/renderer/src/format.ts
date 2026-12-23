export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const u = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024, i = 0
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++ }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`
}

/** A file-name stem from a title; non-Latin titles (Khmer, Thai, ...) would otherwise collapse to "_". */
export const fileSafe = (title: string | null | undefined, fallback = 'track', max = 40): string =>
  (title ?? '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max) || fallback
