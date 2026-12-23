"""Standard MIDI File -> chord analysis (key, tempo, one chord per half bar, Roman numerals)."""
from __future__ import annotations

import re
from dataclasses import dataclass

import numpy as np

from app.schemas.models import ChordEvent
from app.services.midi_gen import DRUM_CHANNEL
from app.services.theory import PITCHES, estimate_key, parse_key

MAX_BYTES = 8 * 1024 * 1024
WINDOW_BEATS = 2.0  # one chord decision per half bar


class MidiImportError(ValueError):
    pass


@dataclass
class ParsedNote:
    start: float  # beats (quarter notes)
    dur: float
    pitch: int
    vel: int
    channel: int


@dataclass
class ParsedMidi:
    notes: list[ParsedNote]
    bpm: float
    numerator: int
    denominator: int


def _vlq(d: bytes, i: int) -> tuple[int, int]:
    v = 0
    for _ in range(4):
        if i >= len(d):
            raise MidiImportError("truncated MIDI file")
        b = d[i]; i += 1
        v = (v << 7) | (b & 0x7F)
        if not b & 0x80:
            return v, i
    raise MidiImportError("bad variable-length quantity")


def _parse_track(d: bytes, notes: list[tuple[int, int, int, int, int]], tempos: list[tuple[int, int]],
                 sigs: list[tuple[int, int, int]]) -> None:
    """Appends (start_tick, end_tick, pitch, vel, channel) notes plus tempo / time-signature changes."""
    i, tick, status = 0, 0, 0
    open_: dict[tuple[int, int], list[tuple[int, int]]] = {}
    while i < len(d):
        delta, i = _vlq(d, i)
        tick += delta
        if i >= len(d):
            break
        b = d[i]
        if b == 0xFF:
            if i + 1 >= len(d):
                break
            kind = d[i + 1]
            n, j = _vlq(d, i + 2)
            body = d[j:j + n]
            i = j + n
            if kind == 0x51 and n == 3:
                tempos.append((tick, int.from_bytes(body, "big")))
            elif kind == 0x58 and n >= 2:
                sigs.append((tick, body[0], 2 ** body[1]))
            elif kind == 0x2F:
                break
            continue
        if b in (0xF0, 0xF7):
            n, j = _vlq(d, i + 1)
            i = j + n
            continue
        if b & 0x80:
            status = b
            i += 1
        elif not status:
            raise MidiImportError("MIDI data starts without a status byte")
        kind, ch = status & 0xF0, status & 0x0F
        size = 1 if kind in (0xC0, 0xD0) else 2
        if i + size > len(d):
            break
        p1 = d[i]; p2 = d[i + 1] if size == 2 else 0
        i += size
        if kind == 0x90 and p2 > 0:
            open_.setdefault((ch, p1), []).append((tick, p2))
        elif kind == 0x80 or (kind == 0x90 and p2 == 0):
            stack = open_.get((ch, p1))
            if stack:
                st, vel = stack.pop(0)
                notes.append((st, max(tick, st + 1), p1, vel, ch))
    for (ch, p), stack in open_.items():  # notes never released: give them a beat
        for st, vel in stack:
            notes.append((st, st + 1, p, vel, ch))


def parse_smf(data: bytes) -> ParsedMidi:
    if len(data) > MAX_BYTES:
        raise MidiImportError("MIDI file is too large (limit 8 MB)")
    if data[:4] != b"MThd" or len(data) < 14:
        raise MidiImportError("not a Standard MIDI File")
    hlen = int.from_bytes(data[4:8], "big")
    ntracks = int.from_bytes(data[10:12], "big")
    division = int.from_bytes(data[12:14], "big")
    if division & 0x8000:
        raise MidiImportError("SMPTE-timed MIDI files are not supported")
    ppqn = division or 480
    pos = 8 + hlen
    raw: list[tuple[int, int, int, int, int]] = []
    tempos: list[tuple[int, int]] = []
    sigs: list[tuple[int, int, int]] = []
    for _ in range(ntracks):
        if pos + 8 > len(data):
            break
        if data[pos:pos + 4] != b"MTrk":
            raise MidiImportError("corrupt MIDI track header")
        n = int.from_bytes(data[pos + 4:pos + 8], "big")
        _parse_track(data[pos + 8:pos + 8 + n], raw, tempos, sigs)
        pos += 8 + n
    tempos.sort()
    sigs.sort()
    bpm = 60_000_000 / tempos[0][1] if tempos and tempos[0][1] > 0 else 120.0
    num, den = (sigs[0][1], sigs[0][2]) if sigs else (4, 4)
    notes = [ParsedNote(s / ppqn, (e - s) / ppqn, p, v, ch) for s, e, p, v, ch in raw]
    notes.sort(key=lambda n: (n.start, n.pitch))
    return ParsedMidi(notes, round(bpm, 2), num, den)


# ---------------------------------------------------------------- chord detection
# (suffix, intervals, weights, complexity penalty); a 7th chord is only chosen when the 7th is really played
_TEMPLATES: list[tuple[str, tuple[int, ...], float]] = [
    ("", (0, 4, 7), 0.0), ("m", (0, 3, 7), 0.0), ("dim", (0, 3, 6), 0.06), ("sus4", (0, 5, 7), 0.08),
    ("sus2", (0, 2, 7), 0.08), ("7", (0, 4, 7, 10), 0.10), ("maj7", (0, 4, 7, 11), 0.10),
    ("m7", (0, 3, 7, 10), 0.10),
]


def _best_chord(hist: np.ndarray, bass_pc: int | None) -> str | None:
    total = float(hist.sum())
    if total <= 1e-9:
        return None
    h = hist / total
    best, best_score = None, -9.0
    for root in range(12):
        for suffix, ivs, penalty in _TEMPLATES:
            tones = {(root + i) % 12 for i in ivs}
            inside = sum(h[p] for p in tones)
            outside = 1.0 - inside
            missing = sum(1 for p in tones if h[p] < 0.04)  # a chord tone nobody plays
            score = inside - 1.2 * outside - penalty - 0.15 * missing
            if bass_pc is not None and bass_pc == root:
                score += 0.12
            if score > best_score:
                best, best_score = PITCHES[root] + suffix, score
    return best if best_score > 0.25 else None


def _window_hist(notes: list[ParsedNote], a: float, b: float) -> tuple[np.ndarray, int | None]:
    hist = np.zeros(12)
    low: tuple[int, float] | None = None
    for n in notes:
        ov = min(b, n.start + n.dur) - max(a, n.start)
        if ov <= 1e-6:
            continue
        w = ov * (0.5 + n.vel / 127)
        hist[n.pitch % 12] += w
        if low is None or n.pitch < low[0]:
            low = (n.pitch, w)
    return hist, (low[0] % 12 if low else None)


_MAJOR_NUMERALS = {0: "I", 1: "bII", 2: "II", 3: "bIII", 4: "III", 5: "IV", 6: "#IV", 7: "V", 8: "bVI", 9: "VI", 10: "bVII", 11: "VII"}
_MINOR_NUMERALS = {0: "I", 1: "bII", 2: "II", 3: "III", 4: "#III", 5: "IV", 6: "#IV", 7: "V", 8: "VI", 9: "#VI", 10: "VII", 11: "#VII"}


_ROOT_RE = re.compile(r"^[A-G][#b]?")


def roman(symbol: str, key: str) -> str:
    """'C' in Em -> 'bVI'. Lower case for minor chords, suffixes (7, maj7, dim...) kept."""
    from app.services.theory import parse_chord

    root, ivs, _ = parse_chord(symbol)
    k_root, mode = parse_key(key)
    table = _MAJOR_NUMERALS if mode == "major" else _MINOR_NUMERALS
    base = table[(root - k_root) % 12]
    minor = ivs[:2] == [0, 3]
    acc = base[0] if base[0] in "b#" else ""
    num = base[len(acc):]
    out = acc + (num.lower() if minor else num)
    rest = symbol[_ROOT_RE.match(symbol).end():].split("/")[0]
    if minor:
        for pre in ("min", "m"):
            if rest.startswith(pre) and not rest.startswith("maj"):
                rest = rest[len(pre):]
                break
    return out + rest


def analyze(data: bytes, max_bars: int = 256) -> dict:
    """-> {bpm, key, key_confidence, time_signature, bars, chords: [ChordEvent], numerals, warnings}."""
    pm = parse_smf(data)
    warnings: list[str] = []
    pitched = [n for n in pm.notes if n.channel != DRUM_CHANNEL]
    if not pitched:
        raise MidiImportError("the MIDI file has no pitched notes to analyze")
    bar_beats = pm.numerator * 4.0 / pm.denominator
    if abs(bar_beats - 4.0) > 1e-9:
        warnings.append(f"time signature is {pm.numerator}/{pm.denominator}; the generator writes 4/4 bars")
    end = max(n.start + n.dur for n in pitched)
    bars = max(1, int(np.ceil(end / bar_beats - 1e-9)))
    if bars > max_bars:
        warnings.append(f"only the first {max_bars} bars were analyzed")
        bars = max_bars
    step = min(WINDOW_BEATS, bar_beats)
    per_bar = max(1, int(round(bar_beats / step)))

    labels: list[str | None] = []
    for w in range(bars * per_bar):
        a = w * step
        hist, bass = _window_hist(pitched, a, a + step)
        labels.append(_best_chord(hist, bass))
    last = None  # fill silent / unclear windows with the chord before them (or the next one at the start)
    for i, c in enumerate(labels):
        if c is None:
            labels[i] = last
        last = labels[i]
    nxt = next((c for c in labels if c), None)
    labels = [c or nxt for c in labels]
    if nxt is None:
        raise MidiImportError("could not find chords in this MIDI file")

    chords: list[ChordEvent] = []
    run_start = 0
    for w in range(1, len(labels) + 1):
        if w < len(labels) and labels[w] == labels[run_start]:
            continue
        bar, off = divmod(run_start * step, bar_beats)
        chords.append(ChordEvent(bar=int(bar) + 1, beat_offset=off, beats=(w - run_start) * step, symbol=str(labels[run_start])))
        run_start = w

    hist = np.zeros(12)
    for n in pitched:
        hist[n.pitch % 12] += n.dur * (0.5 + n.vel / 127)
    key, conf = estimate_key(hist)
    from app.services.theory import chord_notes

    for c in chords:
        c.midi_notes = chord_notes(c.symbol)
    return {
        "bpm": pm.bpm, "key": key, "key_confidence": round(float(conf), 3),
        "time_signature": [pm.numerator, pm.denominator], "bars": bars,
        "chords": [c.model_dump() for c in chords],
        "numerals": [roman(c.symbol, key) for c in chords],
        "warnings": warnings,
    }
