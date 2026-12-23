export type Stem = 'drums' | 'bass' | 'vocals' | 'other'
export const STEMS: Stem[] = ['drums', 'bass', 'vocals', 'other']

export interface Cue { sec: number; label: string }
export interface ChordEvent { bar: number; beats: number; symbol: string; beat_offset?: number; midi_notes?: number[] }

export interface Analysis {
  track_id: string
  sha256: string
  bpm_detected: number | null
  bpm_override: number | null
  bpm_scale: 0.5 | 1 | 2
  key_detected: string | null
  key_override: string | null
  downbeat_detected: number | null
  downbeat_override: number | null
  beats: number[]
  chords: ChordEvent[]
  chords_edited: boolean
  bpm: number | null
  key: string | null
  downbeat_sec: number
  camelot: string | null
  tempo_drift_pct: number | null
  cues: Cue[]
  /** Confidence 0..1 per bar after the downbeat that the drawn grid matches the detected beats. */
  bar_confidence: number[]
}

export interface Track {
  track_id: string
  project_id: string
  sha256: string
  title: string | null
  wav_path: string
  metadata: { duration_sec: number; tags: Record<string, string> }
  loudness: { peak_dbfs: number; rms_dbfs: number; lufs: number | null; clipped_samples: number; clipping: boolean }
  analysis: Analysis | null
  /** Present only on /library?compatible_with=… rows. */
  compat?: Compat
}

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'canceled'
export interface Job {
  job_id: string
  type: 'ingest' | 'separate' | 'analyze' | 'midi' | 'render' | 'scan' | 'cleanup_preview' | 'melody' | 'backup' | 'restore' | 'benchmark' | 'health'
  status: JobStatus
  progress: number
  message: string
  error_code: string | null
  artifacts: string[]
  track_id: string | null
  project_id: string | null
}

export interface Compat {
  score: number
  harmonic_score: number
  tempo_score: number
  camelot_a: string
  camelot_b: string
  tempo_diff_pct: number
  tempo_ratio_b: number
  suggested_shift_b_semitones: number
  shifted_harmonic_score: number
  compatible: boolean
}

export interface StemState { gain_db: number; mute: boolean; solo: boolean; envelope: [number, number][]; eq_low_db?: number; eq_mid_db?: number; eq_high_db?: number }
export interface Region { start_bar: number; length_bars: number; source_offset_bars: number; fade_in_bars?: number; fade_out_bars?: number }
export interface TimelineTrack {
  track_id: string
  /** A layer: only this stem of the track is used. */
  only_stem?: Stem | null
  key_shift_semitones: number
  stems: Partial<Record<Stem, StemState>>
  regions: Region[]
}
export type TransitionPreset = 'none' | 'cut' | 'crossfade' | 'filter_sweep' | 'drum_roll'
export interface Marker { bar: number; label: string; type: 'cue' | 'transition' | 'swap'; preset: TransitionPreset; length_bars: number }
export interface Timeline {
  project_id: string
  target_bpm: number
  tracks: TimelineTrack[]
  markers: Marker[]
  vocal_cleanup: 'none' | 'light' | 'heavy' | 'spectral' | 'denoise' | 'dereverb'
  match_loudness: boolean
}

export interface Arrangement { ids: [string, string]; timeline: Timeline }

export interface AppSettings {
  read_roots: string[]
  read_roots_locked: boolean
  stem_model: string
  device: string
  stem_models: string[]
  devices: string[]
  projects_root: string
  data_dir: string
  tools: { ffmpeg: boolean; rubberband: boolean; demucs: boolean }
  update_feed_url: string
  export_name_template: string
}

export type AudioFormat = 'wav24' | 'wav16' | 'flac' | 'mp3' | 'aac'

export interface StorageUsage {
  projects: { project_id: string; total: number; raw: number; stems: number; midi: number; renders: number; stretch_cache: number; other: number }[]
  projects_total: number; database: number; logs: number; total: number
}
export type CleanupKind = 'stretch_cache' | 'old_previews' | 'orphan_stems' | 'old_bundles'
export interface CleanupResult { dry_run: boolean; freed_bytes: number; count: number; items: { kind: CleanupKind; path: string; bytes: number }[] }
export interface UpdateInfo { available: boolean; current: string; latest: string; url: string | null; notes: string; checked_at: number }
export interface BenchmarkResult { model: string; device: string; device_setting: string; audio_sec: number; wall_sec: number; speed: number; minutes_per_4min_track: number; at: number }

declare global {
  interface Window {
    tvr: {
      sidecarInfo(): Promise<{ ok: true; baseUrl: string; token: string } | { ok: false; error: string }>
      openAudio(): Promise<string[]>
      openMidi(): Promise<string | null>
      readPickedMidi(path: string): Promise<string>
      openFolder(): Promise<string | null>
      saveBackupPath(): Promise<string | null>
      openBackupPath(): Promise<string | null>
      openExternal(url: string): Promise<void>
      appVersion(): Promise<string>
      isPackaged(): Promise<boolean>
      setupStatus(): Promise<{ phase: 'idle' | 'running' | 'done' | 'error'; lines: string[] }>
      installStems(): Promise<{ ok: true } | { ok: false; error: string }>
      setProgress(fraction: number | null, active: number): void
      notify(title: string, body: string): void
      pathForFile(f: File): string
      reveal(p: string): Promise<void>
      startDrag(p: string): void
      exportFiles(files: { src: string; name: string }[], chooseFolder?: boolean):
        Promise<{ ok: true; dir: string; written: string[]; skipped: number } | { ok: false; canceled: true }>
      sendToPlugin(projectJson: string): Promise<{ ok: true; dir: string } | { ok: false; error: string }>
      sync: {
        ports(): Promise<string[]>
        open(name: string | null): Promise<{ ok: true; name: string } | { ok: false; error: string }>
        close(): Promise<void>
        status(): Promise<{ open: boolean; name: string | null; running: boolean }>
        transport(t: { action: 'play' | 'stop' | 'seek'; posSec: number; bpm: number; downbeatSec: number }): void
        setBpm(b: number): void
      }
    }
  }
}

export interface BassPreset { name: string; label: string; desc: string; steps: [number, number, number, number][]; legacy: string | null }
export interface MidiStyle { name: string; label: string; desc: string; category?: string; fields: Record<string, unknown> }
export interface ChordImport {
  bpm: number; key: string; key_confidence: number; time_signature: [number, number]; bars: number
  chords: { bar: number; beats: number; beat_offset: number; symbol: string }[]
  numerals: string[]; warnings: string[]
}
export interface Progression { id: string; name: string; mode: 'major' | 'minor'; numerals: string; desc: string; chords: string[] }
export interface Substitution { symbol: string; reason: string }
export interface ChordSuggestions { chord: string; suggestions: Substitution[] }
export interface MashupShift { with_track: string | null; with_title: string | null; shift_semitones: number; saved_at: number }
export interface ArrangementVersion { slug: string; name: string; saved_at: number }
export interface HealthResult { id: string; label: string; status: 'ok' | 'warn' | 'fail'; detail: string; fix: string; ms: number }
export interface HealthReport { at: number; deep: boolean; results: HealthResult[] }
export interface MidiWriteNote { start: number; dur: number; pitch: number; vel: number; channel: number }
