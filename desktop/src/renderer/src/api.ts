import type { Analysis, AppSettings, Arrangement, ArrangementVersion, AudioFormat, BassPreset, BenchmarkResult, ChordImport, MidiStyle, ChordSuggestions, HealthReport, MashupShift, MidiWriteNote, Progression, CleanupKind, CleanupResult, Compat, Job, StorageUsage, Timeline, Track, UpdateInfo } from './types'

let base = ''
let token = ''

export async function initApi(): Promise<void> {
  const r = await window.tvr.sidecarInfo()
  if (!r.ok) throw new Error(r.error)
  base = r.baseUrl
  token = r.token
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { 'X-TVR-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  })
  if (!res.ok) {
    const text = await res.text()
    let detail = text
    try {
      const j = JSON.parse(text).detail
      detail = typeof j === 'string' ? j : JSON.stringify(j)
    } catch { /* keep raw */ }
    throw new Error(`${res.status}: ${detail}`)
  }
  return res.json() as Promise<T>
}

export const fileUrl = (p: string): string =>
  `${base}/api/v1/files?path=${encodeURIComponent(p)}&token=${encodeURIComponent(token)}`

export const api = {
  tracks: () => req<Track[]>('GET', '/tracks'),
  track: (id: string) => req<Track>('GET', `/tracks/${id}`),
  jobs: () => req<Job[]>('GET', '/jobs'),
  ingest: (path: string, project_id = 'default') =>
    req<{ track_id: string; job: Job }>('POST', '/tracks/ingest', { path, project_id }),
  analyze: (track_id: string, force = false) => req<Job>('POST', '/jobs/analyze', { track_id, force }),
  separate: (track_id: string, force = false) => req<Job>('POST', '/jobs/separate', { track_id, force }),
  scan: (path: string, project_id = 'default') =>
    req<Job>('POST', '/library/scan', { path, project_id }),
  compatibleWith: (id: string) => req<Track[]>('GET', `/library?compatible_with=${id}`),
  snapDownbeat: (id: string, time_sec: number) =>
    req<{ snapped: boolean; downbeat_sec: number; analysis: Analysis }>('POST', `/tracks/${id}/snap-downbeat`, { time_sec }),
  cleanupPreview: (track_id: string, preset: 'light' | 'heavy' | 'spectral' | 'denoise' | 'dereverb') =>
    req<Job>('POST', '/jobs/cleanup-preview', { track_id, preset }),
  arrangement: (a: string, b: string) => req<Arrangement | null>('GET', `/arrangements/${a}/${b}`),
  saveArrangement: (a: string, b: string, doc: Arrangement) => req<{ ok: true }>('PUT', `/arrangements/${a}/${b}`, doc),
  settings: () => req<AppSettings>('GET', '/settings'),
  saveSettings: (body: Partial<Pick<AppSettings, 'read_roots' | 'stem_model' | 'device' | 'update_feed_url' | 'export_name_template'>>) =>
    req<AppSettings>('PUT', '/settings', body),
  cancel: (job_id: string) => req<Job>('POST', `/jobs/${job_id}/cancel`),
  patchAnalysis: (id: string, body: Record<string, unknown>) =>
    req<Analysis>('PATCH', `/tracks/${id}/analysis`, body),
  waveform: (id: string, bins: number) =>
    req<{ duration: number; peaks: [number, number][] }>('GET', `/tracks/${id}/waveform?bins=${bins}`),
  midi: (body: unknown) => req<Job>('POST', '/midi/generate', body),
  compat: (track_a: string, track_b: string, tol = 6) =>
    req<Compat>('POST', '/compat', { track_a, track_b, tempo_tolerance_pct: tol }),
  render: (timeline: Timeline, mode: 'preview' | 'bundle' | 'quick', format: AudioFormat = 'wav24',
    opts: { from_bar?: number; bars?: number; name_template?: string | null } = {}) =>
    req<Job>('POST', '/jobs/render', { timeline, mode, format, ...opts }),
  midiStyles: () => req<MidiStyle[]>('GET', '/midi/styles'),
  importChords: (path: string, data_b64?: string) => req<ChordImport>('POST', '/midi/import-chords', { path, data_b64 }),
  bassPresets: () => req<BassPreset[]>('GET', '/midi/presets'),
  progressions: (key: string | null, everything = false) =>
    req<Progression[]>('GET', `/progressions?${new URLSearchParams({ ...(key ? { key } : {}), everything: String(everything) })}`),
  substitutions: (chords: string[], key: string | null) =>
    req<ChordSuggestions[]>('POST', '/theory/substitutions', { chords, key }),
  writeMidi: (body: { project_id: string; name: string; bpm: number; notes: MidiWriteNote[] }) =>
    req<{ path: string; notes: number }>('POST', '/midi/write', body),
  mashupShift: (id: string) => req<MashupShift[]>('GET', `/tracks/${id}/mashup-shift`),
  versions: (a: string, b: string) => req<ArrangementVersion[]>('GET', `/arrangements/${a}/${b}/versions`),
  saveVersion: (a: string, b: string, name: string, doc: Arrangement) =>
    req<{ slug: string; name: string }>('PUT', `/arrangements/${a}/${b}/versions`, { name, doc }),
  loadVersion: (a: string, b: string, slug: string) => req<Arrangement>('GET', `/arrangements/${a}/${b}/versions/${slug}`),
  deleteVersion: (a: string, b: string, slug: string) => req<{ ok: true }>('DELETE', `/arrangements/${a}/${b}/versions/${slug}`),
  namingPreview: (template: string) => req<{ name: string; placeholders: string[] }>('GET', `/naming/preview?template=${encodeURIComponent(template)}`),
  interrupted: () => req<Job[]>('GET', '/interrupted-jobs'),
  resumeInterrupted: () => req<Job[]>('POST', '/interrupted-jobs/resume'),
  dismissInterrupted: () => req<{ dismissed: number }>('POST', '/interrupted-jobs/dismiss'),
  health: (deep = false) => req<Job>('POST', '/jobs/health', { deep }),
  lastHealth: () => req<HealthReport | null>('GET', '/health'),
  melody: (track_id: string, quantize: '1/16' | '1/8' | 'none' = '1/16', name?: string) =>
    req<Job>('POST', '/jobs/melody', { track_id, quantize, name }),
  storage: () => req<StorageUsage>('GET', '/storage'),
  cleanup: (kinds: CleanupKind[], older_than_days: number, dry_run: boolean) =>
    req<CleanupResult>('POST', '/storage/cleanup', { kinds, older_than_days, dry_run }),
  backup: (path: string, include_audio: boolean) => req<Job>('POST', '/backup', { path, include_audio }),
  restore: (path: string) => req<Job>('POST', '/restore', { path }),
  benchmark: () => req<Job>('POST', '/jobs/benchmark'),
  lastBenchmark: () => req<BenchmarkResult | null>('GET', '/benchmark'),
  checkUpdates: (current: string) => req<UpdateInfo>('GET', `/updates/check?current=${encodeURIComponent(current)}`)
}

/** Live job events (FR-16). Reconnects automatically; returns an unsubscribe fn. */
export function connectJobs(onEvent: (j: Job) => void, onState: (open: boolean) => void): () => void {
  let ws: WebSocket | null = null
  let stopped = false
  const open = (): void => {
    ws = new WebSocket(`${base.replace('http', 'ws')}/api/v1/ws/jobs?token=${encodeURIComponent(token)}`)
    ws.onopen = () => onState(true)
    ws.onmessage = (m) => onEvent(JSON.parse(m.data) as Job)
    ws.onclose = () => {
      onState(false)
      if (!stopped) setTimeout(open, 1000)
    }
  }
  open()
  return () => {
    stopped = true
    ws?.close()
  }
}
