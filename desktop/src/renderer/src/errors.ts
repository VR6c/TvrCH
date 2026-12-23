import type { Job } from './types'

/** Plain-language explanation + next step for backend error codes. */
const HINTS: Record<string, string> = {
  PATH_NOT_ALLOWED: 'That location is outside the folders the studio may read. Move the file under your home folder, or set TVR_READ_ROOTS.',
  UNSUPPORTED_FORMAT: 'Only WAV, MP3, FLAC and M4A files can be imported.',
  PROBE_FAILED: 'The file could not be read as audio. It may be corrupt or incomplete.',
  NO_AUDIO_STREAM: 'The file contains no audio stream.',
  NORMALIZE_FAILED: 'FFmpeg could not decode the file. Check that ffmpeg is installed (brew install ffmpeg) and the file plays elsewhere.',
  SEPARATION_FAILED: 'Stem separation failed. Check that demucs is installed (pip install -e ".[stems]") and there is enough free memory, then retry.',
  ANALYSIS_DEPS_MISSING: 'Analysis libraries are missing (pip install -e ".[analysis]").',
  AUDIO_TOO_SHORT: 'The track needs at least 3 seconds of audio to analyze.',
  BEAT_TRACKING_FAILED: 'No stable beat was found. Set the BPM manually in the Track view.',
  STEMS_MISSING: 'Separate the stems for every track in the mashup first.',
  TRACK_NOT_FOUND: 'The track no longer exists in the library.',
  NOT_A_FOLDER: 'Pick a folder, not a file.',
  SIDECAR_RESTART: 'The backend restarted while this job was running. Retry it.',
  RUBBERBAND_MISSING: 'Time-stretching needs Rubber Band (brew install rubberband).',
  BPM_MISSING: 'Analyze the track or set its BPM before rendering.',
  EMPTY_TIMELINE: 'Add at least one region to the timeline.',
  DSP_FAILED: 'An audio processing step failed. Check that ffmpeg and rubberband are installed.',
  INTERNAL_ERROR: 'Unexpected backend error. Details are in data/logs/tvr.log.'
}

export const hintFor = (code: string | null): string | null => (code && HINTS[code]) || null

const RETRYABLE: Job['type'][] = ['analyze', 'separate']
export const canRetry = (j: Job): boolean => j.status === 'failed' && RETRYABLE.includes(j.type) && !!j.track_id

/** One-line banner text for a failed job: what failed, why, and what to do. */
export function describeFailure(j: Pick<Job, 'type' | 'error_code' | 'message'>): string {
  const hint = hintFor(j.error_code)
  const detail = j.message && j.message !== 'failed' ? j.message : ''
  return [`${j.type} failed`, hint ?? detail, hint && detail ? `(${detail})` : ''].filter(Boolean).join(': ').replace(': (', ' (')
}
