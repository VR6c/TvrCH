"""Vocal melody -> MIDI notes (monophonic pitch tracking with pYIN)."""
from __future__ import annotations

from typing import Callable

import numpy as np

from app.services.analysis import AnalysisError
from app.services.midi_gen import MELODY_CHANNEL, Note

MIN_NOTE_SEC = 0.08
MAX_GAP_SEC = 0.06
CHUNK_SEC = 20.0
SR = 22050
HOP = 512


def track_pitch(y: np.ndarray, sr: int, progress: Callable[[float, str], None],
                check_cancel: Callable[[], None]) -> tuple[np.ndarray, np.ndarray]:
    """-> (times, midi) per frame, NaN where unvoiced. Processed in chunks so the job can report and cancel."""
    try:
        import librosa  # type: ignore
    except ImportError as e:
        raise AnalysisError("ANALYSIS_DEPS_MISSING", "librosa not installed: pip install -e '.[analysis]'") from e
    chunk = int(CHUNK_SEC * sr) // HOP * HOP
    f0s = []
    for s in range(0, len(y), chunk):
        check_cancel()
        progress(0.1 + 0.8 * s / max(len(y), 1), "tracking pitch")
        seg = y[s:s + chunk + 2048]  # a little overlap so the last frame of a chunk is complete
        f0, _, _ = librosa.pyin(seg, fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C6"),
                                sr=sr, frame_length=2048, hop_length=HOP)
        f0s.append(f0[: chunk // HOP])
    f0 = np.concatenate(f0s) if f0s else np.array([])
    f0 = f0[: int(np.ceil(len(y) / HOP))]
    times = np.arange(len(f0)) * HOP / sr
    midi = np.where(np.isnan(f0), np.nan, 69 + 12 * np.log2(np.where(np.isnan(f0), 440.0, f0) / 440.0))
    return times, midi


def segment_notes(times: np.ndarray, midi: np.ndarray) -> list[tuple[float, float, int]]:
    """Group frames into (start_sec, end_sec, pitch): a note ends on a pitch change of 1+ semitone or a real gap."""
    frame = (times[1] - times[0]) if len(times) > 1 else HOP / SR
    notes: list[tuple[float, float, int]] = []
    cur: list[float] = []
    start = last = 0.0
    for t, m in zip(times, midi):
        if np.isnan(m):
            continue
        if cur and (t - last > MAX_GAP_SEC + frame or abs(m - np.median(cur)) >= 0.9):
            notes.append((start, last + frame, int(round(float(np.median(cur))))))
            cur = []
        if not cur:
            start = t
        cur.append(m)
        last = t
    if cur:
        notes.append((start, last + frame, int(round(float(np.median(cur))))))
    merged: list[tuple[float, float, int]] = []
    for s, e, p in notes:
        if merged and merged[-1][2] == p and s - merged[-1][1] <= MAX_GAP_SEC:
            merged[-1] = (merged[-1][0], e, p)
        else:
            merged.append((s, e, p))
    return [n for n in merged if n[1] - n[0] >= MIN_NOTE_SEC]


def to_midi_notes(notes: list[tuple[float, float, int]], bpm: float, downbeat_sec: float, ppqn: int,
                  quantize: str = "1/16") -> list[Note]:
    """Seconds -> ticks on the track's own grid (bar 1 = downbeat). Notes before the downbeat are dropped."""
    grid = {"none": 0.0, "1/8": 0.5, "1/16": 0.25}[quantize]
    out: list[Note] = []
    for s, e, p in notes:
        b0, b1 = (s - downbeat_sec) * bpm / 60, (e - downbeat_sec) * bpm / 60
        if b0 < -0.01:
            continue
        b0 = max(b0, 0.0)
        if grid:
            b0, b1 = round(b0 / grid) * grid, max(round(b1 / grid) * grid, round(b0 / grid) * grid + grid)
        out.append(Note(round(b0 * ppqn), max(1, round((b1 - b0) * ppqn)), min(127, max(0, p)), 100, MELODY_CHANNEL))
    return out


def extract_melody(wav_path, bpm: float, downbeat_sec: float, ppqn: int, quantize: str,
                   progress: Callable[[float, str], None], check_cancel: Callable[[], None]) -> list[Note]:
    import librosa  # type: ignore

    progress(0.02, "loading vocal stem")
    y, sr = librosa.load(str(wav_path), sr=SR, mono=True)
    if y.size < sr:
        raise AnalysisError("AUDIO_TOO_SHORT", "the vocal stem is shorter than one second")
    times, midi = track_pitch(y, sr, progress, check_cancel)
    progress(0.92, "building notes")
    notes = to_midi_notes(segment_notes(times, midi), bpm, downbeat_sec, ppqn, quantize)
    if not notes:
        raise AnalysisError("NO_MELODY_FOUND", "no sung melody was detected in the vocal stem")
    return notes
