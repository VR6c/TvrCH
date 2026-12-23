"""BPM / beatgrid / key / chord draft detection (FR-06). Results are advisory (spec 2.4)."""
from __future__ import annotations

from pathlib import Path
from typing import Any, Callable

import numpy as np

from app.services.theory import detect_chords_from_chroma, estimate_key


class AnalysisError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def refine_bpm(beat_times: np.ndarray, coarse_bpm: float) -> float:
    """librosa's tempo is quantised to onset-envelope frames; the slope of beat time vs beat index is not.

    Beats the tracker skipped or doubled are discarded by rounding each interval to a whole number of beats.
    """
    period = 60.0 / coarse_bpm
    steps = np.round(np.diff(beat_times) / period)  # per-interval, so coarse-tempo error can't accumulate
    keep = steps >= 1
    idx = np.concatenate([[0.0], np.cumsum(steps)])
    if keep.sum() < 8:
        return coarse_bpm
    if not keep.all():  # drop beats that follow a zero-length step
        idx, beat_times = idx[np.concatenate([[True], keep])], beat_times[np.concatenate([[True], keep])]
    if len(np.unique(idx)) < 8:
        return coarse_bpm
    slope, _ = np.polyfit(idx, beat_times, 1)
    refined = 60.0 / slope
    return float(refined) if abs(refined - coarse_bpm) / coarse_bpm < 0.05 else coarse_bpm


def pick_downbeat_phase(onset_at_beats: np.ndarray, low_energy_at_beats: np.ndarray | None = None) -> int:
    """Choose which of 4 beat phases is beat 1: strongest summed onset (+ low-end) wins."""
    score = np.zeros(4)
    for phase in range(4):
        score[phase] = onset_at_beats[phase::4].sum()
        if low_energy_at_beats is not None:
            score[phase] += low_energy_at_beats[phase::4].sum()
    return int(np.argmax(score))


def analyze_audio(path: Path, progress: Callable[[float, str], None]) -> dict[str, Any]:
    try:
        import librosa  # type: ignore
    except ImportError as e:
        raise AnalysisError("ANALYSIS_DEPS_MISSING", "librosa not installed: pip install -e '.[analysis]'") from e

    progress(0.05, "loading audio")
    y, sr = librosa.load(str(path), sr=22050, mono=True)
    if y.size < sr * 3:
        raise AnalysisError("AUDIO_TOO_SHORT", "need at least 3 seconds of audio")

    progress(0.2, "tracking beats")
    hop = 512
    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, hop_length=hop)
    bpm = float(np.atleast_1d(tempo)[0])
    beat_times = librosa.frames_to_time(beat_frames, sr=sr, hop_length=hop)
    if len(beat_times) < 8:
        raise AnalysisError("BEAT_TRACKING_FAILED", "could not find a stable beat")
    bpm = refine_bpm(beat_times, bpm)

    progress(0.45, "estimating downbeat")
    # low-passed energy at each beat helps pick the kick-heavy "1"
    S = np.abs(librosa.stft(y, hop_length=hop)) ** 2
    low = S[: S.shape[0] // 16].sum(axis=0)
    low = low / (low.max() or 1.0)
    idx = np.clip(beat_frames, 0, len(low) - 1)
    phase = pick_downbeat_phase(onset_env[np.clip(beat_frames, 0, len(onset_env) - 1)] / (onset_env.max() or 1.0), low[idx])
    downbeat = float(beat_times[phase])

    progress(0.6, "estimating key")
    y_h = librosa.effects.harmonic(y)
    chroma = librosa.feature.chroma_cqt(y=y_h, sr=sr, hop_length=hop)
    key, conf = estimate_key(chroma.mean(axis=1))

    progress(0.8, "drafting chords")
    bar_sec = 4 * 60.0 / bpm
    n_bars = int((len(y) / sr - downbeat) // bar_sec)
    bar_chroma = []
    for b in range(n_bars):
        t0, t1 = downbeat + b * bar_sec, downbeat + (b + 1) * bar_sec
        f0, f1 = librosa.time_to_frames([t0, t1], sr=sr, hop_length=hop)
        bar_chroma.append(chroma[:, f0:f1].mean(axis=1) if f1 > f0 else np.zeros(12))
    symbols = detect_chords_from_chroma(np.array(bar_chroma)) if bar_chroma else []
    chords = _merge_bars(symbols)

    progress(1.0, "done")
    return {
        "bpm_detected": round(bpm, 3),
        "key_detected": key,
        "key_confidence": round(conf, 3),
        "downbeat_detected": round(downbeat, 4),
        "beats": [round(float(t), 4) for t in beat_times],
        "chords": chords,
    }


def _merge_bars(symbols: list[str]) -> list[dict[str, Any]]:
    """Collapse runs of identical per-bar chords into (bar, beats, symbol) events."""
    out: list[dict[str, Any]] = []
    for i, sym in enumerate(symbols):
        if sym == "N":
            continue
        if out and out[-1]["symbol"] == sym and out[-1]["bar"] + out[-1]["beats"] / 4 == i + 1:
            out[-1]["beats"] += 4.0
        else:
            out.append({"bar": i + 1, "beats": 4.0, "symbol": sym})
    return out


def snap_to_onset(y: np.ndarray, sr: int, t: float, window_ms: float = 60.0) -> tuple[float, bool]:
    """Move t to the sharpest energy rise (kick / transient) within +-window_ms. -> (time, moved)."""
    w = int(sr * window_ms / 1000)
    c = int(t * sr)
    lo, hi = max(1, c - w), min(len(y) - 1, c + w)
    if hi - lo < 8:
        return t, False
    k = max(1, int(sr * 0.001))  # 1 ms smoothing so single-sample spikes do not win
    env = np.convolve(np.abs(y[lo - 1:hi]), np.ones(k) / k, mode="same")
    rise = np.diff(env)
    if rise.max() <= 1e-6:
        return t, False
    return round((lo + int(np.argmax(rise))) / sr, 4), True
