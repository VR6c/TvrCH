import struct
from pathlib import Path

import numpy as np
import pytest

from app.core.fsutil import PathError, atomic_write_bytes, atomic_write_json, cache_key, ensure_within, safe_join, validate_id
from app.schemas.models import ChordEvent, MidiSpec, TrackAnalysis
from app.services import midi_gen, theory


# ---------------- theory
def test_camelot_pairs():
    assert theory.camelot("Em") == "9A"
    assert theory.camelot("G") == "9B"
    assert theory.camelot("C") == "8B"
    assert theory.camelot("Am") == "8A"
    assert theory.camelot("F#m") == "11A"
    assert theory.camelot("F") == "7B"


def test_parse_key_variants():
    assert theory.parse_key("E minor") == (4, "minor")
    assert theory.parse_key("Bb") == (10, "major")
    assert theory.parse_key("e") == (4, "minor")


def test_estimate_key():
    chroma = np.zeros(12)
    chroma[[4, 7, 11]] = 1.0  # Em triad
    chroma[[9, 2]] += 0.2
    assert theory.estimate_key(chroma)[0] in ("Em", "G")


def test_fold_bpm():
    assert theory.fold_bpm(68) == 136
    assert theory.fold_bpm(280) == 140
    assert theory.fold_bpm(140) == 140


def test_compat_relative_and_halftime():
    r = theory.compatibility("G", 140, "Em", 70)
    assert r["harmonic_score"] == 0.95 and r["tempo_ratio_b"] == 2.0 and r["compatible"]
    far = theory.compatibility("C", 140, "F#", 140)
    assert not far["compatible"] and far["score"] < r["score"]


def test_chord_notes():
    assert theory.chord_notes("Em", 4) == [64, 67, 71]
    assert theory.chord_notes("G", 4, inversion=1) == [71, 74, 79]
    assert theory.chord_notes("C/E", 4)[0] == 12 * 4 + 4


def test_detect_chords():
    c = np.zeros((2, 12)); c[0, [4, 7, 11]] = 1; c[1, [0, 4, 7]] = 1
    assert theory.detect_chords_from_chroma(c) == ["Em", "C"]


# ---------------- midi
def parse_smf(data: bytes):
    assert data[:4] == b"MThd"
    fmt, ntrk, div = struct.unpack(">HHH", data[8:14])
    pos, tracks = 14, []
    for _ in range(ntrk):
        assert data[pos:pos + 4] == b"MTrk"
        ln = struct.unpack(">I", data[pos + 4:pos + 8])[0]
        body, pos = data[pos + 8:pos + 8 + ln], pos + 8 + ln
        i, tick, notes = 0, 0, []
        status = 0
        while i < len(body):
            dt = 0
            while True:
                b = body[i]; i += 1
                dt = (dt << 7) | (b & 0x7F)
                if not b & 0x80:
                    break
            tick += dt
            if body[i] == 0xFF:
                typ, ln2 = body[i + 1], body[i + 2]
                i += 3 + ln2
                continue
            status = body[i]
            if status & 0xF0 == 0x90:
                notes.append((tick, body[i + 1], body[i + 2], status & 0xF)); i += 3
            else:
                i += 3
        tracks.append(notes)
    assert pos == len(data)
    return fmt, div, tracks


def test_vlq():
    assert midi_gen.vlq(0) == b"\x00"
    assert midi_gen.vlq(0x80) == b"\x81\x00"
    assert midi_gen.vlq(0x0FFFFFFF) == b"\xff\xff\xff\x7f"


def spec(**kw):
    base = dict(bpm=140, bars=8, chords=[ChordEvent(bar=i + 1, symbol=s) for i, s in enumerate(["Em", "C", "G", "D"])])
    base.update(kw)
    return MidiSpec(**base)


def test_offbeat_donk_between_kicks():
    notes = midi_gen.bass_notes_for(spec(bass_mode="offbeat_donk"))
    assert len(notes) == 32
    assert all(n.tick % 480 == 240 for n in notes)  # always on the "and"
    assert notes[0].pitch == 40  # E2 for Em bar 1


def test_drop_anchor_em_and_g():
    em = midi_gen.bass_notes_for(spec(bass_mode="drop_anchor_em", chords=[ChordEvent(bar=1, symbol="C")]))
    assert (em[0].tick, em[0].pitch, em[0].dur) == (0, 40, 4 * 480)  # E2 anchor even over a C chord
    g = midi_gen.bass_notes_for(spec(bass_mode="drop_anchor_g"))
    assert g[0].pitch == 43  # G2
    last_bar = [n for n in g if n.tick >= 7 * 4 * 480]
    assert [n.pitch for n in last_bar][-2:] != [last_bar[0].pitch] * 2  # turnaround moves to the fifth


def test_midi_file_valid_and_deterministic(tmp_path):
    s = spec(include_sidechain_trigger=True)
    files = midi_gen.generate_midi_files(s, tmp_path / "a", "x")
    again = midi_gen.generate_midi_files(s, tmp_path / "b", "x")
    assert [p.name for p in files] == ["x_chords.mid", "x_bass_offbeat_donk.mid", "x_sidechain.mid"]
    for f, g in zip(files, again):
        assert f.read_bytes() == g.read_bytes()
        fmt, div, tracks = parse_smf(f.read_bytes())
        assert (fmt, div) == (1, 480) and len(tracks) == 2
    _, _, tr = parse_smf(files[2].read_bytes())
    assert len(tr[1]) == 32 and all(n[1] == 36 and n[3] == 9 for n in tr[1])


def test_progression_loops():
    notes = midi_gen.chord_notes_for(spec(bars=8))
    assert max(n.tick for n in notes) == 7 * 4 * 480


# ---------------- fsutil / schemas
def test_path_guards(tmp_path):
    with pytest.raises(PathError):
        safe_join(tmp_path, "..", "etc")
    with pytest.raises(PathError):
        ensure_within("/etc/passwd", [tmp_path])
    with pytest.raises(PathError):
        validate_id("../x")
    assert validate_id("ok_1-2") == "ok_1-2"


def test_cache_key_deterministic():
    assert cache_key("a", "stems", {"x": 1, "y": 2}) == cache_key("a", "stems", {"y": 2, "x": 1})
    assert cache_key("a", "stems", {"x": 1}) != cache_key("a", "stems", {"x": 2})


def test_atomic_write(tmp_path):
    p = tmp_path / "d" / "f.bin"
    atomic_write_bytes(p, b"hi")
    assert p.read_bytes() == b"hi" and not list(p.parent.glob(".*tmp"))


def test_overrides_win():
    a = TrackAnalysis(track_id="t", sha256="s", bpm_detected=68, key_detected="Em", downbeat_detected=0.2)
    assert a.bpm == 68
    a = a.model_copy(update={"bpm_scale": 2.0, "key_override": "G", "downbeat_override": 0.5})
    assert (a.bpm, a.key, a.downbeat_sec, a.camelot) == (136, "G", 0.5, "9B")


def test_refine_bpm_recovers_true_tempo():
    from app.services.analysis import refine_bpm
    rng = np.random.default_rng(0)
    beats = np.arange(64) * (60 / 140) + rng.normal(0, 0.008, 64)  # frame-quantised tracker jitter
    assert abs(refine_bpm(beats, 143.55) - 140) < 0.3
    assert refine_bpm(beats[:5], 143.55) == 143.55  # too little evidence -> keep coarse value


def test_stale_jobs_respect_live_owner(tmp_path):
    import os, subprocess, sys
    from app.core.db import Database
    db = Database(tmp_path / "x.sqlite3")
    live = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    dead = subprocess.Popen([sys.executable, "-c", "pass"]); dead.wait()
    for jid, pid in (("live", live.pid), ("dead", dead.pid)):
        db.insert_job({"job_id": jid, "type": "separate"})
        db.execute("UPDATE jobs SET status='running', owner_pid=? WHERE job_id=?", (pid, jid))
    try:
        db.fail_stale_jobs()
        assert db.get_job("live")["status"] == "running"  # another live process owns it
        assert db.get_job("dead")["status"] == "failed"
    finally:
        live.kill()


def test_concurrent_atomic_writes_to_one_file_never_fail_or_corrupt(tmp_path):
    """Regression: two jobs finishing together both wrote project.json through the same temp file name."""
    import json
    import threading
    p = tmp_path / "project.json"
    errors = []

    def writer(i):
        for _ in range(150):
            try:
                atomic_write_json(p, {"writer": i, "pad": "x" * 4000})
            except Exception as e:  # noqa: BLE001
                errors.append(repr(e))

    threads = [threading.Thread(target=writer, args=(i,)) for i in range(4)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert errors == []
    assert json.loads(p.read_text())["pad"] == "x" * 4000                 # always a complete document
    assert not [f for f in tmp_path.iterdir() if f.name.endswith(".tmp")]  # no temp files left behind
