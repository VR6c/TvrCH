"""Chord substitutions and a library of common progressions."""
from __future__ import annotations

import re
from typing import Any

from app.services.theory import PITCHES, parse_chord, parse_key


def _name(pc: int, quality: str = "") -> str:
    return PITCHES[pc % 12] + quality


def _quality_family(symbol: str) -> str:
    """-> 'major' | 'minor' | 'dom7' | 'other' from a parseable symbol."""
    root, ivs, _ = parse_chord(symbol)
    s = set(ivs)
    if 3 in s and 6 not in s:
        return "minor"
    if 4 in s and 10 in s and 11 not in s:
        return "dom7"
    if 4 in s and 8 not in s:
        return "major"
    return "other"


def substitutions(symbol: str, key: str | None = None, nxt: str | None = None) -> list[dict[str, str]]:
    """Alternatives for one chord, each with a short musical reason. Every suggestion parses as a chord."""
    root, _, _ = parse_chord(symbol)
    fam = _quality_family(symbol)
    out: list[dict[str, str]] = []

    def add(sym: str, why: str) -> None:
        if sym != symbol and all(o["symbol"] != sym for o in out):
            parse_chord(sym)  # never suggest something the app cannot play
            out.append({"symbol": sym, "reason": why})

    if fam == "major":
        add(_name(root + 9, "m"), "relative minor: same notes, darker")
        add(_name(root + 4, "m"), "shares two notes (mediant)")
        add(_name(root, "maj7"), "adds a smooth major 7th")
        add(_name(root, "6"), "adds a warm 6th")
        add(_name(root, "sus2"), "suspended: no third, more open")
        add(_name(root, "sus4"), "suspended: tension that wants to resolve")
    elif fam == "minor":
        add(_name(root + 3), "relative major: same notes, brighter")
        add(_name(root + 8), "shares two notes (submediant)")
        add(_name(root, "m7"), "adds a smooth minor 7th")
        add(_name(root, "m6"), "adds a dark 6th")
        add(_name(root, "sus2"), "suspended: no third, more open")
        add(_name(root, "sus4"), "suspended: tension that wants to resolve")
    elif fam == "dom7":
        add(_name(root + 6, "7"), "tritone substitution: same tension, chromatic bass")
        add(_name(root), "plain major triad: less tension")
        add(_name(root, "sus4"), "suspended: delays the resolution")
    else:
        add(_name(root), "plain major triad")
        add(_name(root, "m"), "plain minor triad")
    if nxt:
        n_root, _, _ = parse_chord(nxt)
        add(_name(n_root + 7, "7"), "secondary dominant: leads strongly into the next chord")
    if key:
        k_root, mode = parse_key(key)
        degree = (root - k_root) % 12
        if mode == "major" and fam == "major" and degree == 5:
            add(_name(root, "m"), "borrowed minor iv: a bittersweet turn")
        if mode == "major" and fam == "major" and degree == 7:
            add(_name(k_root + 10), "borrowed bVII: a rock / anthem lift")
        if mode == "minor" and fam == "minor" and degree == 5:
            add(_name(root), "major IV (Dorian): brightens the loop")
        if mode == "minor" and fam == "minor" and degree == 7:
            add(_name(root), "major V: a stronger pull back to the tonic")
    return out[:8]


# ---------------------------------------------------------------- progressions
PROGRESSIONS: list[dict[str, Any]] = [
    {"id": "vina_anthem", "name": "Vinahouse anthem", "mode": "minor", "numerals": "i VI III VII", "desc": "The classic Em C G D drop loop"},
    {"id": "epic_minor", "name": "Epic minor", "mode": "minor", "numerals": "i VII VI VII", "desc": "Big, driving, festival-style"},
    {"id": "andalusian", "name": "Andalusian descent", "mode": "minor", "numerals": "i VII VI V", "desc": "Falling line with a dominant at the end"},
    {"id": "dark_loop", "name": "Dark loop", "mode": "minor", "numerals": "i iv VII III", "desc": "Moody and cinematic"},
    {"id": "drive", "name": "Night drive", "mode": "minor", "numerals": "i III VII VI", "desc": "Uplifting minor, good for build-ups"},
    {"id": "sad_pop", "name": "Sad pop", "mode": "minor", "numerals": "VI VII i i", "desc": "Starts on the 6th, resolves home"},
    {"id": "two_chord", "name": "Two-chord pulse", "mode": "minor", "numerals": "i VII", "desc": "Minimal, hypnotic, easy to mash"},
    {"id": "pop_axis", "name": "Pop axis", "mode": "major", "numerals": "I V vi IV", "desc": "The four chords behind most pop"},
    {"id": "sensitive", "name": "Sensitive", "mode": "major", "numerals": "vi IV I V", "desc": "The same axis, starting on the minor"},
    {"id": "fifties", "name": "Fifties", "mode": "major", "numerals": "I vi IV V", "desc": "Doo-wop turnaround"},
    {"id": "canon", "name": "Canon", "mode": "major", "numerals": "I V vi iii IV I IV V", "desc": "Pachelbel's falling bass, eight bars"},
    {"id": "lofi", "name": "Lo-fi jazz", "mode": "major", "numerals": "ii7 V7 Imaj7 vi7", "desc": "Seventh chords, smooth and mellow"},
    {"id": "uplift", "name": "Uplift", "mode": "major", "numerals": "I IV vi V", "desc": "Bright build with a pre-drop dominant"},
    {"id": "borrowed", "name": "Borrowed lift", "mode": "major", "numerals": "I bVII IV I", "desc": "Mixolydian anthem sound"},
]

_SCALE = {"major": [0, 2, 4, 5, 7, 9, 11], "minor": [0, 2, 3, 5, 7, 8, 10]}
_DEGREES = {"i": 1, "ii": 2, "iii": 3, "iv": 4, "v": 5, "vi": 6, "vii": 7}
_NUMERAL = re.compile(r"^([b#]?)([ivIV]+)(maj7|7)?$")


def realize(numerals: str, key: str) -> list[str]:
    """'i VI III VII' in Em -> ['Em', 'C', 'G', 'D']. Degrees come from the key's own scale."""
    root, mode = parse_key(key)
    out = []
    for token in numerals.split():
        m = _NUMERAL.match(token)
        if not m or m.group(2).lower() not in _DEGREES:
            raise ValueError(f"unsupported numeral {token!r}")
        acc, roman, ext = m.groups()
        pc = root + _SCALE[mode][_DEGREES[roman.lower()] - 1] + {"b": -1, "#": 1, "": 0}[acc]
        minor = roman.islower()
        quality = {(True, None): "m", (False, None): "", (True, "7"): "m7", (False, "7"): "7",
                   (True, "maj7"): "m7", (False, "maj7"): "maj7"}[(minor, ext)]
        out.append(_name(pc, quality))
    return out


def library(key: str | None = None, everything: bool = False) -> list[dict[str, Any]]:
    """Progressions realised in `key` (or as numerals only). Those matching the key's mode come first; with
    everything=False the other mode is left out."""
    k_mode = parse_key(key)[1] if key else None
    items = []
    for p in PROGRESSIONS:
        if key and not everything and p["mode"] != k_mode:
            continue
        items.append({**p, "chords": realize(p["numerals"], key) if key else []})
    items.sort(key=lambda p: (p["mode"] != k_mode, p["name"]))
    return items
