import { screen } from '@testing-library/react'
import type { userEvent } from '@testing-library/user-event'
import type { Analysis, Compat, Job, Track } from './types'

export function makeAnalysis(over: Partial<Analysis> = {}): Analysis {
  const base: Analysis = {
    track_id: 't', sha256: 'x', bpm_detected: 140, bpm_override: null, bpm_scale: 1, key_detected: 'Em', key_override: null,
    downbeat_detected: 0, downbeat_override: null, beats: [], chords: [], chords_edited: false,
    bpm: 140, key: 'Em', downbeat_sec: 0, camelot: '9A', tempo_drift_pct: 0.4, cues: [], bar_confidence: []
  }
  return { ...base, ...over }
}

export function makeTrack(id: string, title: string, a: Partial<Analysis> | null = {}): Track {
  return {
    track_id: id, project_id: 'default', sha256: id, title, wav_path: `/p/${id}.wav`,
    metadata: { duration_sec: 180, tags: {} },
    loudness: { peak_dbfs: -1, rms_dbfs: -14, lufs: -9, clipped_samples: 0, clipping: false },
    analysis: a === null ? null : makeAnalysis({ track_id: id, ...a })
  }
}

export const makeJob = (over: Partial<Job> = {}): Job => ({
  job_id: 'j1', type: 'analyze', status: 'running', progress: 0, message: '', error_code: null,
  artifacts: [], track_id: null, project_id: null, ...over
})

export const makeCompat = (over: Partial<Compat> = {}): Compat => ({
  score: 0.9, harmonic_score: 1, tempo_score: 0.8, camelot_a: '9A', camelot_b: '9A', tempo_diff_pct: 0,
  tempo_ratio_b: 1, suggested_shift_b_semitones: 0, shifted_harmonic_score: 1, compatible: true, ...over
})

/** Open the custom Select with this aria-label and click the option with this value. */
export async function chooseOption(user: ReturnType<typeof userEvent.setup>, label: string, value: string): Promise<void> {
  await user.click(screen.getByLabelText(label))
  await user.click(screen.getByRole('listbox').querySelector(`[data-value="${value}"]`) as HTMLElement)
}
