"""Pure music-theory helpers: keys, Camelot, chords, tempo folding, 2-in-1 compatibility."""
from __future__ import annotations

import re

import numpy as np

PITCHES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
_FLATS = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#", "Cb": "B", "Fb": "E", "E#": "F", "B#": "C"}

VINAHOUSE_RANGE = (136.0, 145.0)


def pitch_class(name: str) -> int:
    name = name[0].upper() + name[1:]
    name = _FLATS.get(name, name)
    return PITCHES.index(name)


def parse_key(key: str) -> tuple[int, str]:
    """'Em', 'E minor', 'e', 'G', 'G major', 'F#m' -> (pitch_class, 'major'|'minor')."""
    m = re.match(r"^\s*([A-Ga-g][#b]?)\s*(.*)$", key)
    if not m:
        raise ValueError(f"unparseable key: {key!r}")
    root, rest = m.group(1), m.group(2).strip().lower()
    minor = rest in {"m", "min", "minor", "-"} or (rest == "" and root[0].islower() and len(key.strip()) == len(root))
    return pitch_class(root), "minor" if minor else "major"


def key_name(pc: int, mode: str) -> str:
    return PITCHES[pc % 12] + ("m" if mode == "minor" else "")


def camelot(key: str) -> str:
    pc, mode = parse_key(key)
    rel_major = pc if mode == "major" else (pc + 3) % 12
    num = ((7 + (rel_major * 7) % 12) % 12) + 1
    return f"{num}{'B' if mode == 'major' else 'A'}"


def transpose_key(key: str, semitones: int) -> str:
    pc, mode = parse_key(key)
    return key_name(pc + semitones, mode)


# Krumhansl-Schmuckler profiles
_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


def estimate_key(chroma_mean: np.ndarray) -> tuple[str, float]:
    chroma = np.asarray(chroma_mean, dtype=float)
    best: tuple[float, int, str] = (-2.0, 0, "major")
    for mode, prof in (("major", _MAJOR), ("minor", _MINOR)):
        for pc in range(12):
            r = float(np.corrcoef(chroma, np.roll(prof, pc))[0, 1])
            if r > best[0]:
                best = (r, pc, mode)
    return key_name(best[1], best[2]), best[0]


# ---- chords
_QUALITIES: dict[str, list[int]] = {
    "": [0, 4, 7], "maj": [0, 4, 7], "m": [0, 3, 7], "min": [0, 3, 7], "-": [0, 3, 7],
    "dim": [0, 3, 6], "aug": [0, 4, 8], "sus2": [0, 2, 7], "sus4": [0, 5, 7], "sus": [0, 5, 7],
    "7": [0, 4, 7, 10], "maj7": [0, 4, 7, 11], "M7": [0, 4, 7, 11], "m7": [0, 3, 7, 10],
    "min7": [0, 3, 7, 10], "dim7": [0, 3, 6, 9], "m7b5": [0, 3, 6, 10], "6": [0, 4, 7, 9],
    "m6": [0, 3, 7, 9], "add9": [0, 4, 7, 14], "madd9": [0, 3, 7, 14], "9": [0, 4, 7, 10, 14],
    "m9": [0, 3, 7, 10, 14],
}
_CHORD_RE = re.compile(r"^([A-G][#b]?)([^/]*)(?:/([A-G][#b]?))?$")


def parse_chord(symbol: str) -> tuple[int, list[int], int | None]:
    """-> (root_pc, intervals, slash_bass_pc|None)"""
    m = _CHORD_RE.match(symbol.strip())
    if not m or m.group(2) not in _QUALITIES:
        raise ValueError(f"unsupported chord symbol: {symbol!r}")
    root = pitch_class(m.group(1))
    bass = pitch_class(m.group(3)) if m.group(3) else None
    return root, _QUALITIES[m.group(2)], bass


def chord_root(symbol: str) -> int:
    root, _, bass = parse_chord(symbol)
    return root if bass is None else bass


def chord_notes(symbol: str, octave: int = 4, inversion: int = 0) -> list[int]:
    root, intervals, bass = parse_chord(symbol)
    base = 12 * (octave + 1) + root
    notes = sorted(base + i for i in intervals)
    for _ in range(min(inversion, len(notes) - 1)):
        notes.append(notes.pop(0) + 12)
    if bass is not None:
        notes = [n for n in notes if n % 12 != bass]
        notes.insert(0, 12 * octave + bass)  # slash bass one octave below the voicing
    return notes


_TRIADS = {
    "": [0, 4, 7],
    "m": [0, 3, 7],
}


def detect_chords_from_chroma(bar_chroma: np.ndarray) -> list[str]:
    """Template-match one major/minor triad per bar. bar_chroma: (bars, 12)."""
    templates, names = [], []
    for pc in range(12):
        for q, ivs in _TRIADS.items():
            t = np.zeros(12)
            t[[(pc + i) % 12 for i in ivs]] = 1.0
            templates.append(t / np.linalg.norm(t))
            names.append(PITCHES[pc] + q)
    T = np.stack(templates)
    out = []
    for row in np.asarray(bar_chroma, dtype=float):
        n = np.linalg.norm(row)
        out.append(names[int(np.argmax(T @ (row / n)))] if n > 1e-9 else "N")
    return out


# ---- tempo
def fold_bpm(bpm: float, lo: float = VINAHOUSE_RANGE[0], hi: float = VINAHOUSE_RANGE[1]) -> float:
    """Pick bpm * {0.5, 1, 2} closest to the Vinahouse window (68 -> 136)."""
    mid = (lo + hi) / 2
    return min((bpm * s for s in (0.5, 1.0, 2.0)), key=lambda c: abs(c - mid))


def bpm_candidates(bpm: float) -> list[float]:
    return [round(bpm * s, 3) for s in (0.5, 1.0, 2.0)]


# ---- compatibility
def _camelot_parts(code: str) -> tuple[int, str]:
    return int(code[:-1]), code[-1]


def harmonic_score(key_a: str, key_b: str) -> float:
    na, la = _camelot_parts(camelot(key_a))
    nb, lb = _camelot_parts(camelot(key_b))
    d = min((na - nb) % 12, (nb - na) % 12)
    same = la == lb
    if d == 0:
        return 1.0 if same else 0.95  # same key / relative major-minor (G <-> Em)
    if d == 1:
        return 0.85 if same else 0.6  # fifth up/down
    if d == 2 and same:
        return 0.5
    return 0.2


def tempo_diff_pct(bpm_a: float, bpm_b: float) -> tuple[float, float]:
    """Smallest % mismatch allowing half/double-time on b. -> (pct, ratio_used)"""
    best = min(((abs(bpm_b * r - bpm_a) / bpm_a * 100, r) for r in (0.5, 1.0, 2.0)), key=lambda x: x[0])
    return best


def compatibility(
    key_a: str, bpm_a: float, key_b: str, bpm_b: float, tolerance_pct: float = 6.0
) -> dict:
    h = harmonic_score(key_a, key_b)
    # Also see whether a small pitch shift of B makes it work (FR-08 is advisory).
    best_shift, best_h = 0, h
    for s in (-3, -2, -1, 1, 2, 3):
        hs = harmonic_score(key_a, transpose_key(key_b, s)) - 0.03 * abs(s)
        if hs > best_h:
            best_shift, best_h = s, hs
    diff, ratio = tempo_diff_pct(bpm_a, bpm_b)
    t = max(0.0, 1.0 - diff / (tolerance_pct * 2))
    score = round(0.6 * h + 0.4 * t, 3)
    return {
        "score": score,
        "harmonic_score": h,
        "tempo_score": round(t, 3),
        "camelot_a": camelot(key_a),
        "camelot_b": camelot(key_b),
        "tempo_diff_pct": round(diff, 2),
        "tempo_ratio_b": ratio,
        "suggested_shift_b_semitones": best_shift,
        "shifted_harmonic_score": round(best_h, 3),
        "compatible": h >= 0.8 and diff <= tolerance_pct,
    }
