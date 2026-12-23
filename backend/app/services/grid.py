"""Beat-grid health: how well the drawn grid matches the detected beats, and a tempo map for drifting tracks."""
from __future__ import annotations

import numpy as np

BAR_BEATS = 4
TOLERANCE = 0.03  # beat-tracker frame quantisation alone puts a steady track at ~3% of a beat
SPAN = 0.12       # confidence falls from 1 to 0 over this much extra deviation


def bar_confidence(beats: list[float], bpm: float | None, downbeat_sec: float) -> list[float]:
    """Confidence 0..1 for each bar after the downbeat: do the detected beats sit on the grid we draw?

    The grid is downbeat + k * 60/bpm. A bar's score drops as its beats sit further from their grid line and when
    beats are missing. Manual BPM / downbeat overrides change the grid, so fixing the downbeat raises the score.
    """
    if not bpm or len(beats) < 4:
        return []
    period = 60.0 / bpm
    b = np.asarray(beats, dtype=float)
    k = np.round((b - downbeat_sec) / period)
    dev = np.abs(b - (downbeat_sec + k * period)) / period
    bar = np.floor(k / BAR_BEATS).astype(int)
    last = int(bar.max())
    out: list[float] = []
    for n in range(0, last + 1):
        sel = (bar == n)
        if not sel.any():
            out.append(0.0)
            continue
        d = float(dev[sel].mean())
        score = 1.0 - min(1.0, max(0.0, (d - TOLERANCE) / SPAN))
        score *= min(1.0, len(set(k[sel])) / BAR_BEATS)  # a bar with a missing beat is suspect
        out.append(round(score, 2))
    return out


def tempo_map_from_beats(beats: list[float], downbeat_sec: float, fallback_bpm: float | None,
                         window: int = 8, min_change_bpm: float = 1.0, max_points: int = 200) -> list[dict[str, float]]:
    """Tempo changes as [{beat, bpm}] in musical beats from the downbeat, placed on bar lines.

    Local tempo is the average beat interval over `window` beats (which cancels the tracker's frame jitter); a new
    point is emitted only when it moves at least `min_change_bpm` from the last one, so steady tracks give one point.
    """
    if not beats or len(beats) < window + 4:
        return [{"beat": 0.0, "bpm": round(fallback_bpm, 3)}] if fallback_bpm else []
    b = np.asarray(beats, dtype=float)[:-2]  # the tracker's last beats are unreliable
    b = b[b >= downbeat_sec - 0.1]
    if len(b) < window + 2:
        return [{"beat": 0.0, "bpm": round(fallback_bpm, 3)}] if fallback_bpm else []
    iv = np.diff(b)
    med = float(np.median(iv))
    steps = np.round(iv / med)
    keep = steps >= 1
    beat_no = np.concatenate([[0.0], np.cumsum(steps[keep])])
    t = np.concatenate([[b[0]], b[1:][keep]])
    # tempo around each beat from a sliding fit over `window` beats
    bpms = []
    for i in range(len(t) - window):
        slope = np.polyfit(beat_no[i:i + window + 1], t[i:i + window + 1], 1)[0]
        bpms.append(60.0 / slope)
    points = [{"beat": 0.0, "bpm": round(float(bpms[0]), 3)}]
    for i, v in enumerate(bpms):
        bar_beat = float(round((beat_no[i] + window / 2) / BAR_BEATS) * BAR_BEATS)
        if bar_beat > points[-1]["beat"] and abs(v - points[-1]["bpm"]) >= min_change_bpm and len(points) < max_points:
            points.append({"beat": bar_beat, "bpm": round(float(v), 3)})
    return points
