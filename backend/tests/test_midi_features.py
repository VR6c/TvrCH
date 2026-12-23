"""Voicings, arpeggios, lead generator, combined file, melody extraction."""
import numpy as np
import pytest
import soundfile as sf

from app.schemas.models import ChordEvent, MidiSpec
from app.services import melody, midi_gen as g
from tests.conftest import wait_job

API = "/api/v1"
PROG = ["Em", "C", "G", "D"]


def spec(**kw):
    base = dict(bars=8, chords=[ChordEvent(bar=i + 1, symbol=c) for i, c in enumerate(PROG)], outputs=["chords"])
    return MidiSpec(**{**base, **kw})


def notes_by_tick(notes):
    out = {}
    for n in notes:
        out.setdefault(n.tick, []).append(n.pitch)
    return {k: sorted(v) for k, v in out.items()}


# ---------------------------------------------------------------- voicings
def test_voicings():
    assert g.voice_chord("Em", 4, 0, "close") == [64, 67, 71]
    assert g.voice_chord("Em", 4, 0, "power") == [64, 71, 76]  # root, fifth, octave
    assert g.voice_chord("Em", 4, 0, "spread") == [52, 71, 79]  # E3 B4 G5
    assert g.voice_chord("Em", 4, 0, "drop2") == [59, 64, 67, 76]  # triad gets a 4th voice, then drop-2
    assert g.voice_chord("Cmaj7", 4, 0, "drop2") == [55, 60, 64, 71]
    for v in ("close", "spread", "drop2", "power"):
        notes = g.voice_chord("G", 4, 0, v)
        assert notes == sorted(notes) and {n % 12 for n in notes} <= {7, 11, 2}


def test_slash_bass_stays_lowest_in_every_voicing():
    for v in ("close", "spread", "drop2", "power"):
        notes = g.voice_chord("Em/B", 4, 0, v)
        assert notes[0] % 12 == 11 and notes[0] == min(notes), v


def test_voicing_reaches_the_file_notes():
    close = notes_by_tick(g.chord_notes_for(spec()))
    power = notes_by_tick(g.chord_notes_for(spec(voicing="power")))
    assert close[0] == [64, 67, 71] and power[0] == [64, 71, 76]


# ---------------------------------------------------------------- arpeggios
def test_arpeggio_up_walks_the_chord_on_the_grid():
    ns = g.chord_notes_for(spec(chord_style="arp_up", arp_rate=0.5, bars=1))
    first_bar = ns[:8]
    assert [n.pitch for n in first_bar] == [64, 67, 71, 64, 67, 71, 64, 67]
    assert [n.tick for n in first_bar] == [i * 240 for i in range(8)]  # 8ths at 480 PPQN
    assert all(n.dur < 240 for n in first_bar)  # slightly detached
    assert first_bar[0].vel > first_bar[1].vel  # beat accent


def test_arpeggio_patterns():
    pitches = lambda style: [n.pitch for n in g.chord_notes_for(spec(chord_style=style, arp_rate=0.5, bars=1))[:6]]
    assert pitches("arp_down") == [71, 67, 64, 71, 67, 64]
    assert pitches("arp_updown") == [64, 67, 71, 67, 64, 67]
    assert pitches("alberti") == [64, 71, 67, 71, 64, 71]


def test_arpeggio_stays_inside_each_chord_and_the_bar_count():
    ns = g.chord_notes_for(spec(chord_style="arp_up", arp_rate=0.25))
    assert max(n.tick + n.dur for n in ns) <= 8 * 4 * 480
    # bar 2 is C major: only C E G pitch classes
    bar2 = [n for n in ns if 4 * 480 <= n.tick < 8 * 480]
    assert {n.pitch % 12 for n in bar2} == {0, 4, 7}


# ---------------------------------------------------------------- lead
def test_lead_is_deterministic_and_seed_dependent():
    a = [(n.tick, n.pitch) for n in g.lead_notes_for(spec(seed=5))]
    assert a == [(n.tick, n.pitch) for n in g.lead_notes_for(spec(seed=5))]
    assert a != [(n.tick, n.pitch) for n in g.lead_notes_for(spec(seed=6))]


def test_lead_stays_in_key_and_range_and_resolves_phrases():
    s = spec(bars=8, key="Em", lead_octave=5)
    ns = g.lead_notes_for(s)
    scale = {4, 6, 7, 9, 11, 0, 2}  # E natural minor
    assert all(n.pitch % 12 in scale for n in ns)
    assert all(72 <= n.pitch <= 89 for n in ns)
    assert len({n.pitch for n in ns}) > 3  # actually moves
    for bar_end in (4 * 4 * 480, 8 * 4 * 480):  # last note of each 4-bar phrase is the root
        last = [n for n in ns if n.tick < bar_end][-1]
        assert last.pitch % 12 == 4
    assert all(n.channel == 2 for n in ns)


def test_lead_styles_differ_in_note_length():
    dur = lambda style: np.mean([n.dur for n in g.lead_notes_for(spec(lead_style=style, key="Em"))])
    assert dur("pluck") < dur("stab") < dur("sustained")


def test_lead_key_is_inferred_from_chords():
    assert g.infer_key(spec()) in ("G", "Em")
    assert g.infer_key(spec(key="Am")) == "Am"
    with pytest.raises(ValueError):
        g.lead_notes_for(MidiSpec(bars=4, outputs=["lead"]))


# ---------------------------------------------------------------- combined file
def test_combined_file_has_a_named_track_per_part(tmp_path):
    s = spec(outputs=["chords", "bass", "lead", "combined"], include_sidechain_trigger=True)
    files = g.generate_midi_files(s, tmp_path, "t")
    names = {f.name for f in files}
    assert {"t_chords.mid", "t_lead_pluck.mid", "t_combined.mid", "t_sidechain.mid"} <= names
    data = (tmp_path / "t_combined.mid").read_bytes()
    assert data[:4] == b"MThd" and int.from_bytes(data[10:12], "big") == 5  # conductor + 4 parts
    assert data.count(b"MTrk") == 5
    for part in (b"Chords", b"Vinahouse Bass", b"Lead", b"Sidechain Kick"):
        assert part in data


def test_combined_without_chords_still_has_bass(tmp_path):
    s = MidiSpec(bars=2, outputs=["combined"])
    (f,) = g.generate_midi_files(s, tmp_path, "t")
    assert f.read_bytes().count(b"MTrk") == 2


def test_midi_endpoint_accepts_new_options(client, ingested):
    body = {"project_id": "p1", "name": "demo", "spec": {
        "bpm": 140, "bars": 4, "chords": [{"bar": 1, "symbol": "Em"}, {"bar": 2, "symbol": "C"}],
        "outputs": ["chords", "lead", "combined"], "voicing": "spread", "chord_style": "arp_up", "arp_rate": 0.5,
        "lead_style": "stab", "seed": 3}}
    job = wait_job(client, client.post(f"{API}/midi/generate", json=body).json()["job_id"])
    assert job["status"] == "completed", job
    assert any(a.endswith("demo_lead_stab.mid") for a in job["artifacts"]) and any(a.endswith("demo_combined.mid") for a in job["artifacts"])
    bad = {**body, "spec": {**body["spec"], "voicing": "wide"}}
    assert client.post(f"{API}/midi/generate", json=bad).status_code == 422


# ---------------------------------------------------------------- melody extraction
SR = 22050


def sung(freqs, note_sec=0.5, sr=SR, gap=0.0):
    parts = []
    for f in freqs:
        t = np.arange(int(note_sec * sr)) / sr
        parts.append(0.5 * np.sin(2 * np.pi * f * t) * np.minimum(1, np.minimum(t, note_sec - t) * 40))
        if gap:
            parts.append(np.zeros(int(gap * sr)))
    return np.concatenate(parts).astype("float32")


def test_pitch_tracking_recovers_a_sung_line():
    y = sung([440.0, 523.25, 659.25, 523.25])  # A4 C5 E5 C5, 0.5 s each
    times, midi = melody.track_pitch(y, SR, lambda *a: None, lambda: None)
    notes = melody.segment_notes(times, midi)
    assert [p for _, _, p in notes] == [69, 72, 76, 72]
    assert all(abs((e - s) - 0.5) < 0.1 for s, e, _ in notes)


def test_notes_land_on_the_tracks_own_grid():
    notes = [(0.0, 0.5, 69), (0.5, 1.0, 72), (1.0, 1.5, 76)]
    out = melody.to_midi_notes(notes, bpm=120, downbeat_sec=0.0, ppqn=480, quantize="1/16")
    assert [(n.tick, n.dur, n.pitch) for n in out] == [(0, 480, 69), (480, 480, 72), (960, 480, 76)]
    shifted = melody.to_midi_notes(notes, bpm=120, downbeat_sec=0.5, ppqn=480, quantize="none")
    assert [n.pitch for n in shifted] == [72, 76]  # the first note is before the downbeat
    assert shifted[0].tick == 0
    loose = melody.to_midi_notes([(0.02, 0.49, 69)], bpm=120, downbeat_sec=0, ppqn=480, quantize="none")
    assert loose[0].tick == round(0.02 * 2 * 480)
    snapped = melody.to_midi_notes([(0.07, 0.49, 69)], bpm=120, downbeat_sec=0, ppqn=480, quantize="1/16")
    assert snapped[0].tick % 120 == 0  # 16th = 120 ticks


def test_short_blips_and_close_repeats_are_cleaned_up():
    times = np.arange(0, 2, 0.023)
    midi = np.full_like(times, np.nan)
    midi[(times > 0.1) & (times < 0.15)] = 60      # 50 ms blip: dropped
    midi[(times > 0.5) & (times < 0.9)] = 64
    midi[(times > 0.93) & (times < 1.3)] = 64      # same pitch after a tiny gap: merged
    midi[(times > 1.5) & (times < 1.9)] = 67
    assert [p for _, _, p in melody.segment_notes(times, midi)] == [64, 67]


def _vocals_track(client, tmp_path, freqs):
    from tests.conftest import make_track
    t = client.post(f"{API}/tracks/ingest", json={"path": str(make_track(tmp_path / "m.wav")), "project_id": "pm"}).json()
    wait_job(client, t["job"]["job_id"])
    tid = t["track_id"]
    wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": tid}).json()["job_id"])
    client.patch(f"{API}/tracks/{tid}/analysis", json={"bpm_override": 120, "downbeat_override": 0.0})
    stem = next((client.settings.projects_root / "pm" / "stems").iterdir()) / "vocals.wav"
    sf.write(str(stem), np.stack([sung(freqs, sr=44100)] * 2, axis=1), 44100)
    return tid


def test_melody_job_writes_a_midi_file(client, tmp_path):
    tid = _vocals_track(client, tmp_path, [440.0, 523.25, 659.25, 523.25])
    job = wait_job(client, client.post(f"{API}/jobs/melody", json={"track_id": tid, "name": "hook"}).json()["job_id"])
    assert job["status"] == "completed", job
    (path,) = job["artifacts"]
    assert path.endswith("hook_melody.mid") and job["message"] == "4 notes"
    data = open(path, "rb").read()
    assert data[:4] == b"MThd" and b"Vocal Melody" in data
    # tempo meta event for 120 BPM = 500000 us per quarter
    assert b"\xff\x51\x03\x07\xa1\x20" in data


def test_melody_job_needs_stems_and_bpm(client, ingested):
    job = wait_job(client, client.post(f"{API}/jobs/melody", json={"track_id": ingested}).json()["job_id"])
    assert job["status"] == "failed" and job["error_code"] == "BPM_MISSING"
    client.patch(f"{API}/tracks/{ingested}/analysis", json={"bpm_override": 120})
    job = wait_job(client, client.post(f"{API}/jobs/melody", json={"track_id": ingested}).json()["job_id"])
    assert job["error_code"] == "STEMS_MISSING"
    assert client.post(f"{API}/jobs/melody", json={"track_id": ingested, "quantize": "1/3"}).status_code == 422


def test_melody_job_reports_silence(client, tmp_path):
    tid = _vocals_track(client, tmp_path, [440.0])
    stem = next((client.settings.projects_root / "pm" / "stems").iterdir()) / "vocals.wav"
    sf.write(str(stem), np.zeros((44100 * 3, 2), dtype="float32"), 44100)
    job = wait_job(client, client.post(f"{API}/jobs/melody", json={"track_id": tid}).json()["job_id"])
    assert job["status"] == "failed" and job["error_code"] == "NO_MELODY_FOUND"


# ---------------------------------------------------------------- import chords from a MIDI file + styles
def _chord_smf(chords, bpm=128.0, bar_chords=1):
    ppq, notes = 480, []
    for i, sym in enumerate(chords):
        for p in g.voice_chord(sym, 4, 0, "close"):
            notes.append(g.Note(i * 4 * ppq, 4 * ppq, p, 90, 0))
        notes.append(g.Note(i * 4 * ppq, 4 * ppq, g.voice_chord(sym, 2, 0, "close")[0], 100, 0))
    return g.build_smf(bpm, ppq, "Chords", notes)


def test_import_detects_chords_key_and_tempo():
    from app.services import midi_import as mi

    out = mi.analyze(_chord_smf(["Em", "C", "G", "D"], bpm=128))
    assert out["bpm"] == 128 and out["bars"] == 4
    assert [(c["bar"], c["symbol"], c["beats"]) for c in out["chords"]] == [(1, "Em", 4), (2, "C", 4), (3, "G", 4), (4, "D", 4)]
    assert out["key"] in ("E minor", "G major", "Em", "G")
    assert out["numerals"][0] in ("i", "vi") and len(out["numerals"]) == 4


def test_import_sevenths_and_half_bar_changes():
    from app.services import midi_import as mi

    ppq, notes = 480, []
    for i, sym in enumerate(["Am7", "D7", "Gmaj7", "Cmaj7"]):
        for p in g.voice_chord(sym, 4, 0, "close"):
            notes.append(g.Note(i * 2 * ppq, 2 * ppq, p, 90, 0))
    out = mi.analyze(g.build_smf(120, ppq, "x", notes))
    assert [c["symbol"] for c in out["chords"]] == ["Am7", "D7", "Gmaj7", "Cmaj7"]
    assert [(c["bar"], c["beat_offset"]) for c in out["chords"]] == [(1, 0), (1, 2), (2, 0), (2, 2)]


def test_import_ignores_drums_and_rejects_bad_files():
    from app.services import midi_import as mi

    smf = g.build_smf_channels(140, 480, {0: [g.Note(0, 1920, 60, 90, 0), g.Note(0, 1920, 64, 90, 0), g.Note(0, 1920, 67, 90, 0)],
                                         9: [g.Note(0, 100, 36, 100, 9)]})
    assert mi.analyze(smf)["chords"][0]["symbol"] == "C"
    with pytest.raises(mi.MidiImportError):
        mi.analyze(b"not midi")
    with pytest.raises(mi.MidiImportError):
        mi.analyze(g.build_smf_channels(140, 480, {9: [g.Note(0, 100, 36, 100, 9)]}))


def test_styles_are_valid_spec_fields():
    from app.services import styles

    assert len(styles.list_styles()) >= 5
    for s in styles.list_styles():
        sp = MidiSpec(chords=[ChordEvent(bar=1, symbol="Em")], **s["fields"])
        assert g.bass_notes_for(sp) and g.chord_notes_for(sp) and g.lead_notes_for(sp)  # every named bass shape exists
    with pytest.raises(ValueError):
        styles.style_fields("nope")


def test_import_endpoint_then_generate_in_style(client, tmp_path):
    f = tmp_path / "prog.mid"
    f.write_bytes(_chord_smf(PROG))
    r = client.post(f"{API}/midi/import-chords", json={"path": str(f)})
    assert r.status_code == 200, r.text
    found = r.json()
    assert len(found["chords"]) == 4
    style = next(s for s in client.get(f"{API}/midi/styles").json() if s["name"] == "vinahouse_drop")
    job = client.post(f"{API}/midi/generate", json={"project_id": "default", "name": "imp", "spec": {
        **style["fields"], "bpm": found["bpm"], "bars": found["bars"], "key": found["key"], "chords": found["chords"]}}).json()
    done = wait_job(client, job["job_id"])
    assert done["status"] == "completed" and any(a.endswith("imp_combined.mid") for a in done["artifacts"])
    assert client.post(f"{API}/midi/import-chords", json={"path": str(tmp_path / "x.txt")}).status_code == 422


def test_import_accepts_a_generated_file_from_the_projects_root(client):
    job = client.post(f"{API}/midi/generate", json={"project_id": "default", "name": "again", "spec": {
        "bars": 4, "chords": [{"bar": i + 1, "symbol": c} for i, c in enumerate(PROG)], "outputs": ["chords"]}}).json()
    path = wait_job(client, job["job_id"])["artifacts"][0]
    r = client.post(f"{API}/midi/import-chords", json={"path": path})
    assert r.status_code == 200, r.text
    assert [c["symbol"] for c in r.json()["chords"]] == PROG
