"""Standard MIDI File writer + chord / Vinahouse bassline generators. Deterministic (NFR-03)."""
from __future__ import annotations

from pathlib import Path

from app.core.fsutil import atomic_write_bytes
from app.schemas.models import ChordEvent, MidiSpec
import random

from app.services.theory import PITCHES, chord_notes, chord_root, estimate_key, parse_chord, parse_key

BEATS_PER_BAR = 4
KICK_NOTE = 36
DRUM_CHANNEL = 9
LEAD_CHANNEL = 2
MELODY_CHANNEL = 3


# ---------------------------------------------------------------- SMF encoding
def vlq(value: int) -> bytes:
    if value < 0:
        raise ValueError("VLQ must be non-negative")
    out = [value & 0x7F]
    value >>= 7
    while value:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    return bytes(reversed(out))


def _chunk(tag: bytes, body: bytes) -> bytes:
    return tag + len(body).to_bytes(4, "big") + body


class Note:
    __slots__ = ("tick", "dur", "pitch", "vel", "channel")

    def __init__(self, tick: int, dur: int, pitch: int, vel: int = 100, channel: int = 0):
        self.tick, self.dur, self.pitch, self.vel, self.channel = tick, dur, pitch, vel, channel


def _track(name: str, notes: list[Note], extra_meta: list[tuple[int, bytes]] | None = None) -> bytes:
    events: list[tuple[int, int, bytes]] = []  # (tick, order, bytes); note-off (0) sorts before note-on (1)
    nm = name.encode()
    events.append((0, -2, b"\xff\x03" + vlq(len(nm)) + nm))
    for tick, data in extra_meta or []:
        events.append((tick, -1, data))
    for n in notes:
        events.append((n.tick, 1, bytes([0x90 | n.channel, n.pitch, n.vel])))
        events.append((n.tick + n.dur, 0, bytes([0x80 | n.channel, n.pitch, 0])))
    events.sort(key=lambda e: (e[0], e[1], e[2]))
    body, last = bytearray(), 0
    for tick, _, data in events:
        body += vlq(tick - last) + data
        last = tick
    body += vlq(0) + b"\xff\x2f\x00"
    return _chunk(b"MTrk", bytes(body))


def _conductor(bpm: float, ppqn: int, tempo_map: list[tuple[float, float]] | None) -> bytes:
    """Conductor track: 4/4 and the tempo, or a whole tempo map of (beat, bpm) changes."""
    points = sorted(tempo_map or []) or [(0.0, bpm)]
    if points[0][0] > 0:
        points.insert(0, (0.0, bpm))
    meta = [(0, b"\xff\x58\x04" + bytes([4, 2, 24, 8]))]
    for beat, b in points:
        meta.append((round(beat * ppqn), b"\xff\x51\x03" + round(60_000_000 / b).to_bytes(3, "big")))
    return _track("Conductor", [], meta)


def build_smf_channels(bpm: float, ppqn: int, by_channel: dict[int, list[Note]],
                       tempo_map: list[tuple[float, float]] | None = None) -> bytes:
    """Format 1 with one track per MIDI channel, for writing an edited file back out."""
    parts = [(("Drums" if ch == 9 else f"Channel {ch + 1}"), notes) for ch, notes in sorted(by_channel.items())]
    return build_smf_multi(bpm, ppqn, parts, tempo_map)


def build_smf(bpm: float, ppqn: int, track_name: str, notes: list[Note],
              tempo_map: list[tuple[float, float]] | None = None) -> bytes:
    """Format 1: conductor track (tempo, 4/4) + one note track."""
    conductor = _conductor(bpm, ppqn, tempo_map)
    header = _chunk(b"MThd", (1).to_bytes(2, "big") + (2).to_bytes(2, "big") + ppqn.to_bytes(2, "big"))
    return header + conductor + _track(track_name, notes)


def build_smf_multi(bpm: float, ppqn: int, parts: list[tuple[str, list[Note]]],
                    tempo_map: list[tuple[float, float]] | None = None) -> bytes:
    """Format 1: conductor + one named track per part, for dragging a whole arrangement into a DAW at once."""
    conductor = _conductor(bpm, ppqn, tempo_map)
    header = _chunk(b"MThd", (1).to_bytes(2, "big") + (len(parts) + 1).to_bytes(2, "big") + ppqn.to_bytes(2, "big"))
    return header + conductor + b"".join(_track(n, notes) for n, notes in parts)


def build_marker_smf(bpm: float, ppqn: int, markers: list[tuple[float, str]]) -> bytes:
    """Format 0 conductor-only file: tempo, 4/4 and one marker meta event per (bar, label). FL Studio can
    import its tempo and markers into the project (File > Import > MIDI file)."""
    mpqn = round(60_000_000 / bpm)
    meta: list[tuple[int, bytes]] = [
        (0, b"\xff\x51\x03" + mpqn.to_bytes(3, "big")),
        (0, b"\xff\x58\x04" + bytes([4, 2, 24, 8])),
    ]
    for bar, label in markers:
        text = label.encode()
        meta.append((round((bar - 1) * BEATS_PER_BAR * ppqn), b"\xff\x06" + vlq(len(text)) + text))
    header = _chunk(b"MThd", (0).to_bytes(2, "big") + (1).to_bytes(2, "big") + ppqn.to_bytes(2, "big"))
    return header + _track("Markers", [], meta)


# ---------------------------------------------------------------- note generation
def _chord_timeline(spec: MidiSpec) -> list[tuple[float, float, str]]:
    """(start_beat, dur_beats, symbol) covering spec.bars; progression loops if shorter."""
    if not spec.chords:
        return []
    evs = sorted(spec.chords, key=lambda c: (c.bar, c.beat_offset))
    base = [((c.bar - 1) * BEATS_PER_BAR + c.beat_offset, c.beats, c.symbol) for c in evs]
    cycle = max(s + d for s, d, _ in base)
    total = spec.bars * BEATS_PER_BAR
    out: list[tuple[float, float, str]] = []
    rep = 0
    while rep * cycle < total:
        for s, d, sym in base:
            start = s + rep * cycle
            if start >= total:
                break
            out.append((start, min(d, total - start), sym))
        rep += 1
    return out


def voice_chord(symbol: str, octave: int, inversion: int, voicing: str) -> list[int]:
    """Chord tones (low -> high) in the requested voicing. A slash bass note always stays lowest."""
    notes = chord_notes(symbol, octave, inversion)
    if voicing == "close":
        return notes
    root, _, slash = parse_chord(symbol)
    bass = [notes[0]] if slash is not None else []
    body = notes[1:] if slash is not None else notes
    if voicing == "power":
        r = 12 * (octave + 1) + root
        body = [r, r + 7, r + 12]
    elif voicing == "spread":
        if len(body) >= 3:  # open voicing: root low, fifth next, third an octave up (E3 B4 G5 for Em)
            body = sorted([body[0] - 12, body[2], body[1] + 12, *body[3:]])
    elif voicing == "drop2" and len(body) >= 3:
        if len(body) == 3:
            body = [*body, body[0] + 12]  # a triad needs a fourth voice to have a "second from top"
        body = sorted([body[-2] - 12, *body[:-2], body[-1]])
    if bass:  # a voicing must never put a note under the slash bass
        body = sorted(n + 12 * (-(-(bass[0] + 1 - n) // 12)) if n <= bass[0] else n for n in body)
    return [*bass, *body]


_ARP = {
    "arp_up": lambda n: list(range(n)),
    "arp_down": lambda n: list(range(n - 1, -1, -1)),
    "arp_updown": lambda n: list(range(n)) + list(range(n - 2, 0, -1)),
    "alberti": lambda n: [0, n - 1, min(1, n - 1), n - 1] if n >= 3 else list(range(n)),
}


def chord_notes_for(spec: MidiSpec) -> list[Note]:
    ppq = spec.ppqn
    notes = []
    for start, dur, sym in _chord_timeline(spec):
        tones = voice_chord(sym, spec.chord_octave, spec.inversion, spec.voicing)
        if spec.chord_style == "block" or len(tones) < 2:
            for p in tones:
                notes.append(Note(round(start * ppq), round(dur * ppq), p, 90, 0))
            continue
        order = _ARP[spec.chord_style](len(tones))
        step, k, t = spec.arp_rate, 0, 0.0
        while t < dur - 1e-9:
            length = min(step, dur - t)
            accent = 100 if (t % 1.0) == 0 else 80  # downbeats of each beat are louder
            notes.append(Note(round((start + t) * ppq), round(length * ppq * 0.95), tones[order[k % len(order)]], accent, 0))
            k += 1
            t += step
    return notes


def infer_key(spec: MidiSpec) -> str:
    """Key for the lead: the explicit setting, else the best Krumhansl match to the chord tones (weighted by length)."""
    if spec.key:
        return spec.key
    hist = [0.0] * 12
    for _, dur, sym in _chord_timeline(spec):
        for p in chord_notes(sym, 4):
            hist[p % 12] += dur
    return estimate_key(__import__("numpy").array(hist))[0]


_LEAD_RHYTHMS = {  # 16th-note slots that sound in one bar; alternatives are picked with the seed
    "pluck": [[0, 3, 6, 8, 11, 14], [0, 2, 4, 6, 8, 10, 12, 14], [0, 3, 6, 10, 12, 15], [0, 4, 6, 8, 12, 14]],
    "stab": [[0, 6, 10], [0, 4, 8, 12], [0, 3, 8, 11], [2, 6, 10, 14]],
    "sustained": [[0, 8], [0, 6, 10], [0, 4, 8, 12], [0, 8, 12]],
}


def lead_notes_for(spec: MidiSpec) -> list[Note]:
    """Scale-aware hook: chord tones on strong slots, stepwise motion elsewhere, resolving on the root every 4 bars."""
    if not spec.chords:
        raise ValueError("lead output requested but no chords supplied")
    ppq = spec.ppqn
    rng = random.Random(spec.seed)
    root_pc, mode = parse_key(infer_key(spec))
    steps = [0, 2, 4, 5, 7, 9, 11] if mode == "major" else [0, 2, 3, 5, 7, 8, 10]
    scale = sorted({(root_pc + s) % 12 for s in steps})
    lo, hi = 12 * (spec.lead_octave + 1), 12 * (spec.lead_octave + 1) + 17
    pool = [p for p in range(lo, hi + 1) if p % 12 in scale]
    timeline = _chord_timeline(spec)

    def chord_pcs(beat: float) -> set[int]:
        cur = next((sym for s, d, sym in timeline if s <= beat < s + d), timeline[-1][2])
        return {p % 12 for p in chord_notes(cur, 4)}

    def nearby(cands: list[int], prev: int) -> int:
        """One of the two closest candidates to prev (never prev itself when there is a choice): stepwise motion."""
        pool_ = [p for p in cands if p != prev] or cands
        ranked = sorted(pool_, key=lambda p: (abs(p - prev), rng.random()))
        return ranked[rng.randrange(min(2, len(ranked)))]

    prev = pool[len(pool) // 3]
    notes: list[Note] = []
    templates = _LEAD_RHYTHMS[spec.lead_style]
    slots = templates[0]
    for bar in range(spec.bars):
        if bar % 2 == 0:  # new rhythm every two bars; the second bar answers with the same one
            slots = templates[rng.randrange(len(templates))]
        for k, slot in enumerate(slots):
            beat = bar * BEATS_PER_BAR + slot / 4
            last_of_phrase = bar % 4 == 3 and k == len(slots) - 1
            tones = chord_pcs(beat)
            if last_of_phrase:
                cands = [p for p in pool if p % 12 == root_pc]
            elif slot % 4 == 0:
                cands = [p for p in pool if p % 12 in tones]
            else:
                cands = [p for p in pool if abs(p - prev) <= 4] or pool
            cands = cands or pool
            pitch = nearby(cands, prev)
            prev = pitch
            nxt = slots[k + 1] if k + 1 < len(slots) else 16
            if spec.lead_style == "sustained":
                dur = (nxt - slot) / 4
            elif spec.lead_style == "stab":
                dur = 0.5
            else:
                dur = 0.22
            vel = 105 if slot % 4 == 0 else 88
            notes.append(Note(round(beat * ppq), max(1, round(dur * ppq)), pitch, vel, LEAD_CHANNEL))
    return notes


def _root_pitch(root_pc: int, octave: int) -> int:
    return 12 * (octave + 1) + root_pc


# 16-step bar patterns: (step, length in steps, semitone offset from the chord root, velocity). Step 0 is beat 1,
# step 4 beat 2, ... so the kicks fall on 0, 4, 8, 12 and the off-beat "and" is step 2, 6, 10, 14.
BASS_PRESETS: dict[str, dict] = {
    "classic_donk": {"label": "Classic donk", "desc": "One short note on every off-beat, between the kicks",
                     "steps": [(2, 1, 0, 110), (6, 1, 0, 110), (10, 1, 0, 110), (14, 1, 0, 110)]},
    "rolling": {"label": "Rolling 16ths", "desc": "Pairs of notes around each off-beat for a rolling groove",
                "steps": [(s, 1, 0, 100 if s % 4 == 3 else 110) for s in (2, 3, 6, 7, 10, 11, 14, 15)]},
    "gallop": {"label": "Gallop", "desc": "Long-short-short push, the way a horse runs",
               "steps": [(0, 2, 0, 110), (3, 1, 0, 95), (4, 2, 0, 110), (7, 1, 0, 95), (8, 2, 0, 110), (11, 1, 0, 95), (12, 2, 0, 110), (15, 1, 0, 95)]},
    "octave_jump": {"label": "Octave jump", "desc": "Off-beat donk that leaps an octave every other hit",
                    "steps": [(2, 1, 0, 110), (6, 1, 12, 105), (10, 1, 0, 110), (14, 1, 12, 105)]},
    "double_donk": {"label": "Double donk", "desc": "Sparse: a pair of hits on beat 1 and beat 3's off-beats",
                    "steps": [(2, 1, 0, 110), (3, 1, 0, 95), (10, 1, 0, 110), (11, 1, 0, 95)]},
    "sub_pulse": {"label": "Sub pulse", "desc": "A held root with a fifth at the end of each bar",
                  "steps": [(0, 12, 0, 115), (12, 4, 7, 100)]},
    "tresillo": {"label": "Tresillo", "desc": "Afro 3-3-2 pattern: long, long, short with a fifth on the last hit",
                 "steps": [(0, 4, 0, 112), (6, 4, 0, 105), (12, 3, 7, 100)]},
    "afro_groove": {"label": "Afro groove", "desc": "Syncopated bass that skips beat 1 and answers the percussion",
                    "steps": [(0, 2, 0, 110), (3, 2, 0, 95), (6, 2, 7, 100), (10, 2, 0, 105), (13, 2, 12, 95)]},
    "bounce": {"label": "Bounce", "desc": "Melbourne-style off-beat pairs, the second hit an octave up",
               "steps": [(2, 1, 0, 112), (3, 1, 12, 96), (6, 1, 0, 112), (7, 1, 12, 96), (10, 1, 0, 112), (11, 1, 12, 96), (14, 1, 0, 112), (15, 1, 12, 96)]},
    "electro_pump": {"label": "Electro pump", "desc": "Short off-beat stabs with a fifth on the third one",
                     "steps": [(2, 2, 0, 112), (6, 2, 0, 105), (10, 2, 7, 112), (14, 2, 0, 105)]},
    "four_floor": {"label": "Four on the floor", "desc": "A root pulse on every beat for big-room and techno drops",
                   "steps": [(0, 3, 0, 112), (4, 3, 0, 108), (8, 3, 0, 112), (12, 3, 0, 108)]},
    "dembow": {"label": "Dembow", "desc": "Reggaeton 3-3-2 push: root on the kick, answers on the snare hits",
               "steps": [(0, 4, 0, 112), (6, 2, 0, 100), (8, 3, 0, 108), (12, 2, 7, 100)]},
    "two_step": {"label": "2-step", "desc": "UK garage shuffle: kicks on 1 and 3, skipping ghost notes between",
                 "steps": [(0, 3, 0, 112), (7, 2, 0, 98), (10, 3, 7, 105), (14, 2, 0, 95)]},
    "trap_808": {"label": "808 slide", "desc": "Long 808 root with short repeats and a fifth to end the bar",
                 "steps": [(0, 6, 0, 118), (6, 2, 0, 100), (10, 2, 0, 108), (13, 3, 7, 100)]},
    "dnb": {"label": "Drum & bass", "desc": "Breakbeat-style bass: hits on 1, the 'and' of 2, 3, and a fifth before the loop",
            "steps": [(0, 3, 0, 115), (6, 2, 0, 100), (10, 3, 0, 112), (14, 2, 7, 95)]},
    "psy_roll": {"label": "Psy roll", "desc": "Three 16ths between every kick for the rolling psytrance bass",
                 "steps": [(s, 1, 0, 100 if s % 4 == 1 else 108) for s in (1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15)]},
    "driving_8ths": {"label": "Driving 8ths", "desc": "Steady eighth-note root pulse with the off-beats a touch quieter",
                     "steps": [(s, 2, 0, 108 if s % 4 == 0 else 96) for s in range(0, 16, 2)]},
    "amapiano_log": {"label": "Log drum", "desc": "Amapiano log-drum bass: deep hits that dodge the kick and slide up an octave",
                     "steps": [(0, 2, 0, 112), (3, 1, 0, 100), (6, 2, 7, 105), (10, 1, 0, 100), (12, 2, 0, 108), (14, 1, 12, 95)]},
    "boom_bap": {"label": "Boom bap", "desc": "Hip-hop bass that lands with the kick and the late snare",
                 "steps": [(0, 3, 0, 112), (6, 2, 0, 98), (10, 4, 7, 105)]},
    "walking": {"label": "Walking", "desc": "One note per beat: root, fifth, octave, fifth",
                "steps": [(0, 4, 0, 105), (4, 4, 7, 95), (8, 4, 12, 100), (12, 4, 7, 95)]},
    "disco_octave": {"label": "Disco octaves", "desc": "Eighth notes jumping between the root and its octave",
                     "steps": [(s, 2, 12 if (s // 2) % 2 else 0, 108 if s % 4 == 0 else 96) for s in range(0, 16, 2)]},
    "funk_16": {"label": "Funk 16ths", "desc": "Syncopated sixteenths with a ghosted fifth and a pickup",
                "steps": [(0, 2, 0, 115), (3, 1, 0, 90), (5, 1, 7, 95), (6, 2, 0, 105), (10, 1, 0, 100), (12, 2, 0, 110), (15, 1, 7, 90)]},
    "one_drop": {"label": "One drop", "desc": "Reggae: silence on beat 1, a long root on beat 3, a pickup",
                 "steps": [(8, 6, 0, 110), (14, 2, 7, 95)]},
    "bossa": {"label": "Bossa", "desc": "Root on the downbeat, fifth on the 'and' of two, repeated",
              "steps": [(0, 6, 0, 100), (6, 2, 7, 92), (8, 6, 0, 100), (14, 2, 7, 92)]},
    "country_boom": {"label": "Boom-chick", "desc": "Root then fifth, alternating on every beat",
                     "steps": [(0, 4, 0, 105), (4, 2, 7, 95), (8, 4, 0, 105), (12, 2, 7, 95)]},
    "anchor_em": {"label": "Em anchor + donk", "desc": "Bar 1 holds E, then classic donk (drop on Em)",
                  "legacy": "drop_anchor_em"},
    "anchor_g": {"label": "G anchor + turnaround", "desc": "Bar 1 holds G, donk with an 8-bar turnaround to the fifth",
                 "legacy": "drop_anchor_g"},
}


def bass_presets() -> list[dict]:
    """The preset library for the UI: name, label, description and the 16-step grid to draw."""
    return [{"name": k, "label": v["label"], "desc": v["desc"], "steps": [list(s) for s in v.get("steps", [])],
             "legacy": v.get("legacy")} for k, v in BASS_PRESETS.items()]


def bass_notes_for(spec: MidiSpec) -> list[Note]:
    ppq, oct_ = spec.ppqn, spec.bass_octave
    timeline = _chord_timeline(spec)
    mode = spec.bass_mode
    pattern = None
    if spec.bass_preset:
        preset = BASS_PRESETS.get(spec.bass_preset)
        if preset is None:
            raise ValueError(f"unknown bass preset {spec.bass_preset!r}")
        if preset.get("legacy"):
            mode = preset["legacy"]
        else:
            pattern = preset["steps"]

    def root_at(beat: float) -> int:
        cur = None
        for s, d, sym in timeline:
            if s <= beat < s + d:
                cur = sym
        if cur is None:
            cur = timeline[-1][2] if timeline else None
        return chord_root(cur) if cur else (anchor_pc if anchor_pc is not None else 0)

    anchor_pc = {"drop_anchor_em": parse_key("Em")[0], "drop_anchor_g": parse_key("G")[0]}.get(mode)
    notes: list[Note] = []
    for bar in range(spec.bars):
        b0 = bar * BEATS_PER_BAR
        if pattern is not None:
            for step, length, offset, vel in pattern:
                beat = b0 + step / 4
                notes.append(Note(round(beat * ppq), max(1, round(length / 4 * ppq)),
                                  _root_pitch(root_at(beat), oct_) + offset, vel, 1))
            continue
        if mode == "root_sustained":
            notes.append(Note(round(b0 * ppq), BEATS_PER_BAR * ppq, _root_pitch(root_at(b0), oct_), 100, 1))
            continue
        if mode in ("drop_anchor_em", "drop_anchor_g") and bar == 0:
            # Drop bar 1: held anchor note, no donk, so the drop lands clean.
            notes.append(Note(0, BEATS_PER_BAR * ppq, _root_pitch(anchor_pc, oct_), 120, 1))
            continue
        turnaround = mode == "drop_anchor_g" and bar % 8 == 7
        for beat in range(BEATS_PER_BAR):
            pos = b0 + beat + 0.5  # off-beat: the "and" between the 4/4 kicks
            pc = root_at(pos)
            if turnaround and beat >= 2:
                pc = (pc + 7) % 12  # 8-bar turnaround: last half bar leans to the fifth (G -> D)
            notes.append(Note(round(pos * ppq), ppq // 4, _root_pitch(pc, oct_), 110, 1))
    return notes


COUNTER_CHANNEL = 4


def counter_notes_for(spec: MidiSpec) -> list[Note]:
    """A slower line under the lead that moves the opposite way, on chord tones, never doubling the lead in
    perfect fifths or octaves. Deterministic for a given seed."""
    lead = lead_notes_for(spec)
    ppq = spec.ppqn
    rng = random.Random(spec.seed + 1000)
    root_pc, mode = parse_key(infer_key(spec))
    steps = [0, 2, 4, 5, 7, 9, 11] if mode == "major" else [0, 2, 3, 5, 7, 8, 10]
    scale = {(root_pc + s) % 12 for s in steps}
    timeline = _chord_timeline(spec)
    lead_lo = 12 * (spec.lead_octave + 1)
    lo, hi = lead_lo - 14, lead_lo + 2  # sits an octave or so under the lead

    def chord_pcs(beat: float) -> set[int]:
        cur = next((sym for s, d, sym in timeline if s <= beat < s + d), timeline[-1][2])
        return {p % 12 for p in chord_notes(cur, 4)}

    def lead_at(tick: int) -> int:
        cur = lead[0].pitch
        for n in lead:
            if n.tick <= tick:
                cur = n.pitch
            else:
                break
        return cur

    out: list[Note] = []
    prev_c: int | None = None
    prev_l: int | None = None
    prev_interval: int | None = None
    for bar in range(spec.bars):
        for slot, length_beats in ((0, 2.0), (8, 1.5 if rng.random() < 0.5 else 2.0)):
            beat = bar * BEATS_PER_BAR + slot / 4
            tick = round(beat * ppq)
            l_now = lead_at(tick)
            tones = [p for p in range(lo, hi + 1) if p % 12 in chord_pcs(beat) and p < l_now - 2]
            tones = tones or [p for p in range(lo, hi + 1) if p % 12 in scale and p < l_now - 2] or [lo]
            want = 0 if prev_c is None or prev_l is None else -(1 if l_now > prev_l else -1 if l_now < prev_l else 0)

            def score(p: int) -> tuple[float, float]:
                move = 0 if prev_c is None else (p > prev_c) - (p < prev_c)
                contrary = 0.0 if want == 0 or move == 0 else (0.0 if move == want else 3.0)
                interval = (l_now - p) % 12
                parallel = 4.0 if interval in (0, 7) and prev_interval == interval else 0.0
                perfect = 1.0 if interval in (0, 7) else 0.0
                leap = 0.0 if prev_c is None else abs(p - prev_c) / 6
                return (contrary + parallel + perfect + leap, rng.random())

            pitch = min(tones, key=score)
            out.append(Note(tick, max(1, round(length_beats * ppq * 0.95)), pitch, 80, COUNTER_CHANNEL))
            prev_c, prev_l, prev_interval = pitch, l_now, (l_now - pitch) % 12
    return out


def sidechain_notes_for(spec: MidiSpec) -> list[Note]:
    ppq = spec.ppqn
    return [
        Note(i * ppq, ppq // 4, KICK_NOTE, 110, DRUM_CHANNEL) for i in range(spec.bars * BEATS_PER_BAR)
    ]


# ---------------------------------------------------------------- file output
def _transposed(notes: list[Note], semitones: int) -> list[Note]:
    """Shift pitched notes; the kick (drum channel) is never transposed."""
    if not semitones:
        return notes
    out = []
    for n in notes:
        if n.channel == DRUM_CHANNEL:
            out.append(n)
            continue
        p = n.pitch + semitones
        if not 0 <= p <= 127:
            raise ValueError(f"transposing by {semitones:+d} pushes a note outside the MIDI range")
        out.append(Note(n.tick, n.dur, p, n.vel, n.channel))
    return out


def generate_midi_files(spec: MidiSpec, out_dir: Path, name: str = "mashup") -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    tmap = [(p.beat, p.bpm) for p in spec.tempo_map] or None
    shift = lambda notes: _transposed(notes, spec.transpose)  # noqa: E731

    def emit(fname: str, track: str, notes: list[Note]) -> None:
        p = out_dir / fname
        atomic_write_bytes(p, build_smf(spec.bpm, spec.ppqn, track, notes, tmap))
        written.append(p)

    parts: list[tuple[str, list[Note]]] = []
    if "chords" in spec.outputs:
        if not spec.chords:
            raise ValueError("chord output requested but no chords supplied")
        parts.append(("Chords", shift(chord_notes_for(spec))))
        emit(f"{name}_chords.mid", "Chords", parts[-1][1])
    if "bass" in spec.outputs:
        parts.append(("Vinahouse Bass", shift(bass_notes_for(spec))))
        emit(f"{name}_bass_{spec.bass_preset or spec.bass_mode}.mid", "Vinahouse Bass", parts[-1][1])
    if "lead" in spec.outputs:
        parts.append(("Lead", shift(lead_notes_for(spec))))
        emit(f"{name}_lead_{spec.lead_style}.mid", "Lead", parts[-1][1])
    if "counter" in spec.outputs:
        parts.append(("Counter Melody", shift(counter_notes_for(spec))))
        emit(f"{name}_counter.mid", "Counter Melody", parts[-1][1])
    if spec.include_sidechain_trigger:
        parts.append(("Sidechain Kick", sidechain_notes_for(spec)))
        emit(f"{name}_sidechain.mid", "Sidechain Kick", parts[-1][1])
    if "combined" in spec.outputs:
        combo = list(parts)
        if not any(n == "Vinahouse Bass" for n, _ in combo):
            combo.append(("Vinahouse Bass", shift(bass_notes_for(spec))))
        p = out_dir / f"{name}_combined.mid"
        atomic_write_bytes(p, build_smf_multi(spec.bpm, spec.ppqn, combo, tmap))
        written.append(p)
    return written


def fill_chord_midi_notes(chords: list[ChordEvent], octave: int = 4) -> list[ChordEvent]:
    return [c.model_copy(update={"midi_notes": chord_notes(c.symbol, octave)}) for c in chords]
