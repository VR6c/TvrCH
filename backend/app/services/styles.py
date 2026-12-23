"""One-click MIDI style presets: each is a set of MidiSpec fields that gives a genre's sound."""
from __future__ import annotations

from typing import Any

STYLES: dict[str, dict[str, Any]] = {
    "vinahouse_drop": {
        "label": "Vinahouse drop", "desc": "Power chords, classic off-beat donk, plucky lead, sidechain kick",
        "fields": {"bpm": 140.0, "voicing": "power", "chord_style": "block", "bass_preset": "classic_donk", "bass_octave": 2,
                   "lead_style": "pluck", "include_sidechain_trigger": True,
                   "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "vinahouse_rolling": {
        "label": "Vinahouse rolling", "desc": "Drop-2 stabs over rolling 16th bass with an octave counter-line",
        "fields": {"bpm": 142.0, "voicing": "drop2", "chord_style": "block", "bass_preset": "rolling", "bass_octave": 2,
                   "lead_style": "stab", "include_sidechain_trigger": True,
                   "outputs": ["chords", "bass", "lead", "counter", "combined"]},
    },
    "melodic_house": {
        "label": "Melodic house", "desc": "Open voicings arpeggiated in 8ths over a held sub bass",
        "fields": {"bpm": 124.0, "voicing": "spread", "chord_style": "arp_up", "arp_rate": 0.5, "bass_preset": "sub_pulse",
                   "bass_octave": 2, "lead_style": "sustained", "include_sidechain_trigger": True,
                   "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "trance": {
        "label": "Trance", "desc": "Fast up-down 16th arpeggios, rolling bass and a pluck lead",
        "fields": {"bpm": 138.0, "voicing": "close", "chord_style": "arp_updown", "arp_rate": 0.25, "bass_preset": "rolling",
                   "bass_octave": 2, "lead_style": "pluck", "include_sidechain_trigger": True,
                   "outputs": ["chords", "bass", "lead", "counter", "combined"]},
    },
    "afro_house": {
        "label": "Afro house", "desc": "Open voicings plucked in 8ths over a tresillo bass, no sidechain pump",
        "fields": {"bpm": 122.0, "voicing": "spread", "chord_style": "arp_updown", "arp_rate": 0.5, "bass_preset": "tresillo",
                   "bass_octave": 2, "lead_style": "pluck", "include_sidechain_trigger": False,
                   "outputs": ["chords", "bass", "lead", "counter", "combined"]},
    },
    "afrobeats": {
        "label": "Afrobeats", "desc": "Laid-back 100 BPM, Alberti chord figures and a syncopated bass",
        "fields": {"bpm": 100.0, "voicing": "drop2", "chord_style": "alberti", "arp_rate": 0.5, "bass_preset": "afro_groove",
                   "bass_octave": 2, "lead_style": "pluck", "include_sidechain_trigger": False,
                   "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "electro_house": {
        "label": "Electro house", "desc": "Hard power-chord stabs, pumping off-beat bass, sidechain kick",
        "fields": {"bpm": 128.0, "voicing": "power", "chord_style": "block", "bass_preset": "electro_pump", "bass_octave": 2,
                   "lead_style": "stab", "include_sidechain_trigger": True,
                   "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "melbourne_bounce": {
        "label": "Bounce (Melbourne)", "desc": "Fast octave-bounce bass under stabby chords and a pluck lead",
        "fields": {"bpm": 128.0, "voicing": "drop2", "chord_style": "block", "bass_preset": "bounce", "bass_octave": 2,
                   "lead_style": "pluck", "include_sidechain_trigger": True,
                   "outputs": ["chords", "bass", "lead", "counter", "combined"]},
    },
    "big_room": {
        "label": "Big room", "desc": "Wide sustained chords, four-on-the-floor bass and a sustained lead",
        "fields": {"bpm": 128.0, "voicing": "spread", "chord_style": "block", "bass_preset": "four_floor", "bass_octave": 2,
                   "lead_style": "sustained", "include_sidechain_trigger": True,
                   "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "future_bass": {
        "label": "Future bass", "desc": "Fast block chords with a sustained sub and a pluck lead",
        "fields": {"bpm": 150.0, "voicing": "close", "chord_style": "block", "bass_mode": "root_sustained", "bass_octave": 1,
                   "lead_style": "pluck", "include_sidechain_trigger": True,
                   "outputs": ["chords", "bass", "lead", "counter", "combined"]},
    },
    "reggaeton": {
        "label": "Reggaeton", "desc": "Dembow bass under bright block chords and a pluck lead",
        "fields": {"bpm": 96.0, "voicing": "close", "chord_style": "block", "bass_preset": "dembow", "bass_octave": 2, "lead_style": "pluck", "include_sidechain_trigger": False, "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "uk_garage": {
        "label": "UK garage", "desc": "Shuffled 2-step bass with skippy Alberti chords",
        "fields": {"bpm": 132.0, "voicing": "drop2", "chord_style": "alberti", "arp_rate": 0.5, "bass_preset": "two_step", "bass_octave": 2, "lead_style": "pluck", "include_sidechain_trigger": False, "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "trap": {
        "label": "Trap", "desc": "Slow 808 slides, wide pads and a sparse stab lead",
        "fields": {"bpm": 140.0, "voicing": "spread", "chord_style": "block", "bass_preset": "trap_808", "bass_octave": 1, "lead_style": "stab", "include_sidechain_trigger": False, "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "drum_and_bass": {
        "label": "Drum & bass", "desc": "Fast breakbeat bass with sustained pads and a stab lead",
        "fields": {"bpm": 174.0, "voicing": "spread", "chord_style": "block", "bass_preset": "dnb", "bass_octave": 2, "lead_style": "stab", "include_sidechain_trigger": False, "outputs": ["chords", "bass", "lead", "counter", "combined"]},
    },
    "deep_house": {
        "label": "Deep house", "desc": "Seventh-friendly drop-2 chords stabbed over a double-donk bass",
        "fields": {"bpm": 122.0, "voicing": "drop2", "chord_style": "block", "bass_preset": "double_donk", "bass_octave": 2, "lead_style": "sustained", "include_sidechain_trigger": True, "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "techno": {
        "label": "Techno", "desc": "Driving 8th-note bass under short power-chord stabs",
        "fields": {"bpm": 130.0, "voicing": "power", "chord_style": "block", "bass_preset": "driving_8ths", "bass_octave": 2, "lead_style": "stab", "include_sidechain_trigger": True, "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "psytrance": {
        "label": "Psytrance", "desc": "Rolling 16th bass with fast up-down arpeggios",
        "fields": {"bpm": 142.0, "voicing": "close", "chord_style": "arp_updown", "arp_rate": 0.25, "bass_preset": "psy_roll", "bass_octave": 2, "lead_style": "pluck", "include_sidechain_trigger": True, "outputs": ["chords", "bass", "lead", "counter", "combined"]},
    },
    "synthwave": {
        "label": "Synthwave", "desc": "Driving 8th bass, up-arpeggios and a sustained lead",
        "fields": {"bpm": 110.0, "voicing": "spread", "chord_style": "arp_up", "arp_rate": 0.5, "bass_preset": "driving_8ths", "bass_octave": 2, "lead_style": "sustained", "include_sidechain_trigger": False, "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "lofi": {
        "label": "Lo-fi", "desc": "Slow Alberti figures with a sustained root bass and a soft lead",
        "fields": {"bpm": 80.0, "voicing": "drop2", "chord_style": "alberti", "arp_rate": 0.5, "bass_mode": "root_sustained",
                   "bass_octave": 2, "lead_style": "sustained", "include_sidechain_trigger": False,
                   "outputs": ["chords", "bass", "lead", "combined"]},
    },
    "pop_ballad": {
        "label": "Pop ballad", "desc": "Wide block chords, sustained roots and a sustained lead",
        "fields": {"bpm": 72.0, "voicing": "spread", "chord_style": "block", "bass_mode": "root_sustained", "bass_octave": 2,
                   "lead_style": "sustained", "include_sidechain_trigger": False,
                   "outputs": ["chords", "bass", "lead", "combined"]},
    },
}


_OUTPUTS = {"A": ["chords", "bass", "lead", "combined"], "C": ["chords", "bass", "lead", "counter", "combined"],
            "B": ["chords", "bass", "combined"]}
_CATEGORY = {
    "Club & Electronic": ["vinahouse_drop", "vinahouse_rolling", "melodic_house", "trance", "afro_house", "afrobeats", "electro_house",
                          "melbourne_bounce", "big_room", "future_bass", "uk_garage", "drum_and_bass", "deep_house", "techno", "psytrance"],
    "Hip-Hop, R&B & Urban": ["trap", "reggaeton", "lofi"],
    "Pop, Rock & Indie": ["pop_ballad"],
    "Aesthetic & Micro-cores": ["synthwave"],
}


def _load_more() -> None:
    from app.services.styles_more import ROWS

    for cat, keys in _CATEGORY.items():
        for k in keys:
            STYLES[k]["category"] = cat
    for key, label, cat, bpm, voicing, cs, arp, bass, lead, side, outs, desc in ROWS:
        fields: dict[str, Any] = {"bpm": float(bpm), "voicing": voicing, "chord_style": cs, "bass_octave": 2, "lead_style": lead,
                                  "include_sidechain_trigger": side, "outputs": list(_OUTPUTS[outs])}
        if arp:
            fields["arp_rate"] = arp
        fields["bass_mode" if bass == "root_sustained" else "bass_preset"] = bass
        STYLES[key] = {"label": label, "desc": desc, "category": cat, "fields": fields}


_load_more()


def list_styles() -> list[dict[str, Any]]:
    return [{"name": k, "label": v["label"], "desc": v["desc"], "category": v.get("category", "Other"), "fields": v["fields"]}
            for k, v in STYLES.items()]


def style_fields(name: str) -> dict[str, Any]:
    if name not in STYLES:
        raise ValueError(f"unknown style: {name!r}")
    return dict(STYLES[name]["fields"])
