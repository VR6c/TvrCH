import type { Track } from './types'

const safe = (s: string): string => s.replace(/[^A-Za-z0-9#_-]+/g, '_').replace(/^_+|_+$/g, '')

/** `vocals_128bpm_Am.wav` style names so FL Studio's browser shows tempo and key at a glance. */
export function flName(path: string, track: Track, prefix?: string): string {
  const file = path.split('/').pop() ?? path
  const dot = file.lastIndexOf('.')
  const stem = dot > 0 ? file.slice(0, dot) : file
  const ext = dot > 0 ? file.slice(dot) : ''
  const a = track.analysis
  const bpm = a?.bpm ? `${Math.round(a.bpm)}bpm` : null
  const key = a?.key ? safe(a.key) : null
  return [prefix ? safe(prefix) : null, safe(stem), bpm, key].filter(Boolean).join('_') + ext
}
