"""Grid confidence, tempo map, bass presets, counter-melody, transpose, substitutions, progressions, MIDI write-back."""
import json

import numpy as np
import pytest

from app.schemas.models import ChordEvent, MidiSpec, TrackAnalysis
from app.services import grid, harmony, midi_gen as g
from tests.conftest import make_track, wait_job

API = "/api/v1"
PROG = ["Em", "C", "G", "D"]


def spec(**kw):
    base = dict(bars=8, chords=[ChordEvent(bar=i + 1, symbol=c) for i, c in enumerate(PROG)], outputs=["bass"])
    return MidiSpec(**{**base, **kw})


def steady(n=60, period=0.4286, offset=0.0):
    return [offset + i * period for i in range(n)]


# ---------------------------------------------------------------- bar confidence (#19)
def test_a_matching_grid_scores_high_everywhere():
    c = grid.bar_confidence(steady(), 60 / 0.4286, 0.0)
    assert len(c) == 15 and min(c) == 1.0


def test_confidence_survives_frame_quantisation():
    frame = 512 / 22050
    beats = list(np.round(np.arange(60) * 0.4286 / frame) * frame)
    assert min(grid.bar_confidence(beats, 60 / 0.4286, 0.0)) >= 0.7


def test_a_wrong_downbeat_or_bpm_lowers_confidence_and_fixing_it_restores_it():
    beats = steady(offset=0.35)
    wrong = grid.bar_confidence(beats, 60 / 0.4286, 0.0)         # downbeat 0.35 s early on the grid
    assert np.mean(wrong) < 0.5
    fixed = grid.bar_confidence(beats, 60 / 0.4286, 0.35)
    assert np.mean(fixed) == 1.0
    off_bpm = grid.bar_confidence(steady(), 130.0, 0.0)           # grid drifts away from the beats
    assert np.mean(off_bpm) < 0.4 and np.mean(off_bpm) < np.mean(fixed)


def test_a_bar_with_a_missing_beat_is_flagged_and_a_tail_glitch_is_local():
    beats = steady()
    del beats[10]
    c = grid.bar_confidence(beats, 60 / 0.4286, 0.0)
    assert c[2] < 1.0 and c[0] == 1.0 and c[8] == 1.0
    glitch = steady()
    glitch[-1] += 0.2
    c2 = grid.bar_confidence(glitch, 60 / 0.4286, 0.0)
    assert c2[-1] < 1.0 and min(c2[:-1]) == 1.0


def test_confidence_is_empty_without_beats_or_tempo():
    assert grid.bar_confidence([], 140, 0) == [] and grid.bar_confidence(steady(), None, 0) == []


def test_analysis_exposes_bar_confidence_using_the_override_not_the_scale():
    a = TrackAnalysis(track_id="t", sha256="x", beats=steady(), bpm_detected=60 / 0.4286, downbeat_detected=0.0)
    assert len(a.model_dump()["bar_confidence"]) == 15 and min(a.bar_confidence) == 1.0
    half = a.model_copy(update={"bpm_scale": 0.5})
    assert half.bar_confidence == a.bar_confidence  # half-time is a reading of the grid, not a different grid
    wrong = a.model_copy(update={"downbeat_override": 0.3})
    assert np.mean(wrong.bar_confidence) < 0.6


def test_real_analysis_of_a_steady_track_has_high_confidence_in_the_middle(tmp_path):
    from app.services import analysis
    r = analysis.analyze_audio(make_track(tmp_path / "s.wav", bpm=140.0, secs=24.0), lambda *a: None)
    a = TrackAnalysis(track_id="t", sha256="x", beats=r["beats"], bpm_detected=r["bpm_detected"], downbeat_detected=r["downbeat_detected"])
    assert np.median(a.bar_confidence) >= 0.8


# ---------------------------------------------------------------- tempo map (#40)
def test_steady_track_gives_one_tempo_point():
    frame = 512 / 22050
    beats = list(np.round(np.arange(60) * 0.4286 / frame) * frame)
    tm = grid.tempo_map_from_beats(beats, 0.0, 140.0)
    assert len(tm) == 1 and tm[0]["beat"] == 0 and tm[0]["bpm"] == pytest.approx(140, abs=1.5)


def test_a_tempo_ramp_produces_rising_points_on_bar_lines():
    i = np.arange(120)
    beats = list(np.cumsum(60 / (120 + i * 0.1)))   # 120 -> ~132 BPM over 120 beats
    tm = grid.tempo_map_from_beats(beats, beats[0], 120.0)
    assert len(tm) >= 4
    assert [p["bpm"] for p in tm] == sorted(p["bpm"] for p in tm)
    assert all(p["beat"] % 4 == 0 for p in tm) and tm[0]["beat"] == 0
    assert tm[-1]["bpm"] > tm[0]["bpm"] + 5


def test_tempo_map_falls_back_without_enough_beats():
    assert grid.tempo_map_from_beats([], 0, 128.0) == [{"beat": 0.0, "bpm": 128.0}]
    assert grid.tempo_map_from_beats([], 0, None) == []


def test_tempo_map_is_written_into_the_midi_conductor(tmp_path):
    s = spec(tempo_map=[{"beat": 0, "bpm": 120}, {"beat": 8, "bpm": 130}], bpm=120)
    (f,) = g.generate_midi_files(s, tmp_path, "t")
    data = f.read_bytes()
    assert data.count(b"\xff\x51\x03") == 2
    assert b"\xff\x51\x03" + (500000).to_bytes(3, "big") in data           # 120 BPM
    assert b"\xff\x51\x03" + round(60_000_000 / 130).to_bytes(3, "big") in data


def test_midi_job_can_use_the_tracks_own_tempo_map(client, ingested):
    wait_job(client, client.post(f"{API}/jobs/analyze", json={"track_id": ingested}).json()["job_id"])
    body = {"project_id": "p1", "name": "tm", "track_id": ingested, "use_track_tempo_map": True,
            "spec": {"bars": 4, "outputs": ["bass"]}}
    job = wait_job(client, client.post(f"{API}/midi/generate", json=body).json()["job_id"])
    assert job["status"] == "completed", job
    assert open(job["artifacts"][0], "rb").read().count(b"\xff\x51\x03") >= 1


# ---------------------------------------------------------------- bass presets (#33)
def test_every_preset_fits_its_bar_and_is_deterministic():
    names = [p["name"] for p in g.bass_presets()]
    assert len(names) == len(set(names)) >= 8
    for n in names:
        notes = g.bass_notes_for(spec(bass_preset=n))
        assert notes and all(0 <= x.tick < 8 * 4 * 480 for x in notes), n
        assert [(x.tick, x.pitch) for x in notes] == [(x.tick, x.pitch) for x in g.bass_notes_for(spec(bass_preset=n))]
        assert all(x.channel == 1 and 20 <= x.pitch <= 70 for x in notes)


def test_preset_patterns_play_where_they_say():
    ticks = lambda name: sorted({x.tick % (4 * 480) for x in g.bass_notes_for(spec(bass_preset=name, bars=1))})
    step = 480 // 4
    assert ticks("classic_donk") == [2 * step, 6 * step, 10 * step, 14 * step]
    assert ticks("rolling") == [s * step for s in (2, 3, 6, 7, 10, 11, 14, 15)]
    assert ticks("gallop")[:3] == [0, 3 * step, 4 * step]
    assert ticks("sub_pulse") == [0, 12 * step]


def test_presets_follow_the_chord_roots_and_octave_jump_leaps():
    n = g.bass_notes_for(spec(bass_preset="classic_donk"))
    assert {x.pitch % 12 for x in n if x.tick < 4 * 480} == {4}              # Em bar -> E
    assert {x.pitch % 12 for x in n if 4 * 480 <= x.tick < 8 * 480} == {0}   # C bar -> C
    jump = [x.pitch for x in g.bass_notes_for(spec(bass_preset="octave_jump", bars=1))]
    assert jump[1] - jump[0] == 12 and jump[2] == jump[0]
    sub = g.bass_notes_for(spec(bass_preset="sub_pulse", bars=1))
    assert sub[1].pitch - sub[0].pitch == 7 and sub[0].dur == 12 * 120


def test_anchor_presets_reuse_the_legacy_modes():
    a = g.bass_notes_for(spec(bass_preset="anchor_em"))
    legacy = g.bass_notes_for(spec(bass_mode="drop_anchor_em"))
    assert [(x.tick, x.pitch, x.dur) for x in a] == [(x.tick, x.pitch, x.dur) for x in legacy]
    assert a[0].dur == 4 * 480 and a[0].pitch % 12 == 4


def test_unknown_preset_is_an_error_and_files_are_named_after_the_preset(tmp_path):
    with pytest.raises(ValueError):
        g.bass_notes_for(spec(bass_preset="nope"))
    (f,) = g.generate_midi_files(spec(bass_preset="gallop"), tmp_path, "t")
    assert f.name == "t_bass_gallop.mid"


def test_preset_endpoint(client):
    items = client.get(f"{API}/midi/presets").json()
    assert {"classic_donk", "rolling", "anchor_em"} <= {p["name"] for p in items}
    donk = next(p for p in items if p["name"] == "classic_donk")
    assert donk["steps"][0] == [2, 1, 0, 110] and donk["desc"]
    assert client.post(f"{API}/midi/generate", json={"spec": {"bass_preset": "gallop", "outputs": ["bass"]}}).status_code == 202


# ---------------------------------------------------------------- counter melody (#36)
def test_counter_melody_sits_below_the_lead_in_key_on_chord_tones():
    s = spec(outputs=["counter"], key="Em", bars=16)
    lead, counter = g.lead_notes_for(s), g.counter_notes_for(s)
    assert counter and all(n.channel == 4 for n in counter)
    scale = {4, 6, 7, 9, 11, 0, 2}
    assert all(n.pitch % 12 in scale for n in counter)
    sounding = lambda tick: [l.pitch for l in lead if l.tick <= tick][-1]
    assert all(n.pitch < sounding(n.tick) - 2 for n in counter)
    assert max(n.pitch for n in counter) < min(n.pitch for n in lead) + 5


def test_counter_melody_moves_against_the_lead_and_avoids_parallel_perfects():
    contrary = total = 0
    for seed in range(1, 9):
        s = spec(outputs=["counter"], key="Em", bars=16, seed=seed)
        lead, counter = g.lead_notes_for(s), g.counter_notes_for(s)
        at = lambda tick: [l.pitch for l in lead if l.tick <= tick][-1]
        for a, b in zip(counter, counter[1:]):
            dl, dc = at(b.tick) - at(a.tick), b.pitch - a.pitch
            if dl and dc:
                total += 1
                contrary += (dl > 0) != (dc > 0)
        ints = [(at(n.tick) - n.pitch) % 12 for n in counter]
        parallels = sum(1 for x, y in zip(ints, ints[1:]) if x == y and x in (0, 7))
        assert parallels <= 1, seed
    assert total > 20 and contrary / total >= 0.6


def test_counter_melody_is_deterministic_and_needs_chords(tmp_path):
    s = spec(outputs=["counter"], seed=4)
    assert [(n.tick, n.pitch) for n in g.counter_notes_for(s)] == [(n.tick, n.pitch) for n in g.counter_notes_for(s)]
    assert [(n.tick, n.pitch) for n in g.counter_notes_for(s)] != [(n.tick, n.pitch) for n in g.counter_notes_for(spec(outputs=["counter"], seed=5))]
    with pytest.raises(ValueError):
        g.counter_notes_for(MidiSpec(bars=4, outputs=["counter"]))
    files = g.generate_midi_files(spec(outputs=["counter", "combined"]), tmp_path, "t")
    assert "t_counter.mid" in {f.name for f in files}
    assert b"Counter Melody" in (tmp_path / "t_combined.mid").read_bytes()


# ---------------------------------------------------------------- transpose (#35)
def note_ons(path):
    """(channel, pitch) of every note-on in a file written by our generator (running status is not used)."""
    d, out, i = path.read_bytes(), [], 0
    while i < len(d) - 2:
        if 0x90 <= d[i] <= 0x9F and d[i + 2] > 0 and d[i + 1] < 128:
            out.append((d[i] & 0x0F, d[i + 1]))
            i += 3
        else:
            i += 1
    return out


def test_transpose_moves_pitched_parts_but_never_the_kick(tmp_path):
    s0 = spec(outputs=["chords", "bass", "lead"], include_sidechain_trigger=True, key="Em")
    f0 = {f.name: f for f in g.generate_midi_files(s0, tmp_path / "a", "t")}
    f2 = {f.name: f for f in g.generate_midi_files(s0.model_copy(update={"transpose": 2}), tmp_path / "b", "t")}
    assert f0["t_sidechain.mid"].read_bytes() == f2["t_sidechain.mid"].read_bytes()     # kick untouched
    for name in ("t_chords.mid", "t_bass_offbeat_donk.mid", "t_lead_pluck.mid"):
        before, after = note_ons(f0[name]), note_ons(f2[name])
        assert before and [(c, p + 2) for c, p in before] == after, name


def test_transpose_helper_skips_drums_and_rejects_out_of_range():
    notes = [g.Note(0, 120, 36, 100, 9), g.Note(0, 120, 60, 100, 0)]
    out = g._transposed(notes, 5)
    assert [(n.pitch, n.channel) for n in out] == [(36, 9), (65, 0)]
    assert g._transposed(notes, 0) is notes
    with pytest.raises(ValueError):
        g._transposed([g.Note(0, 1, 125, 100, 0)], 5)


def test_transpose_through_the_api_and_validation(client, ingested):
    body = {"project_id": "p1", "name": "tr", "spec": {"bars": 2, "outputs": ["bass"], "transpose": -3}}
    job = wait_job(client, client.post(f"{API}/midi/generate", json=body).json()["job_id"])
    assert job["status"] == "completed"
    assert client.post(f"{API}/midi/generate", json={**body, "spec": {**body["spec"], "transpose": 30}}).status_code == 422


def test_mashup_shift_lists_what_saved_arrangements_use(client, ingested, tmp_path):
    other = client.post(f"{API}/tracks/ingest", json={"path": str(make_track(tmp_path / "b.wav")), "project_id": "p1"}).json()
    wait_job(client, other["job"]["job_id"])
    b = other["track_id"]
    assert client.get(f"{API}/tracks/{ingested}/mashup-shift").json() == []
    tl = {"project_id": "p1", "target_bpm": 140, "tracks": [
        {"track_id": ingested, "key_shift_semitones": 0, "regions": [{"length_bars": 4}]},
        {"track_id": b, "key_shift_semitones": -2, "regions": [{"length_bars": 4}]}]}
    assert client.put(f"{API}/arrangements/{ingested}/{b}", json={"ids": [ingested, b], "timeline": tl}).status_code == 200
    mine = client.get(f"{API}/tracks/{ingested}/mashup-shift").json()
    assert [(m["with_track"], m["shift_semitones"]) for m in mine] == [(b, 0)]
    theirs = client.get(f"{API}/tracks/{b}/mashup-shift").json()
    assert theirs[0]["shift_semitones"] == -2 and theirs[0]["with_track"] == ingested
    assert client.get(f"{API}/tracks/missing/mashup-shift").status_code == 404


# ---------------------------------------------------------------- substitutions (#37)
def syms(chord, **kw):
    return {s["symbol"] for s in harmony.substitutions(chord, **kw)}


def test_major_and_minor_chords_get_their_relatives():
    assert {"Am", "Em", "Cmaj7", "Csus2", "Csus4"} <= syms("C")
    assert {"C", "F", "Am7", "Asus2"} <= syms("Am")   # relative major C, submediant F


def test_dominant_sevenths_get_a_tritone_substitution():
    assert "C#7" in syms("G7") and "Gsus4" in syms("G7")


def test_secondary_dominant_of_the_next_chord_and_borrowed_chords():
    s = harmony.substitutions("C", key="C", nxt="Am")
    assert any(x["symbol"] == "E7" and "secondary dominant" in x["reason"] for x in s)
    assert "Fm" in syms("F", key="C") and "A#" in syms("G", key="C")   # borrowed iv and bVII


def test_substitutions_are_valid_unique_and_exclude_the_original():
    for chord in ["C", "Em", "G7", "Dm7", "Bdim", "Fmaj7", "A/C#", "Gsus4"]:
        out = harmony.substitutions(chord, key="C", nxt="C")
        symbols = [x["symbol"] for x in out]
        assert symbols and len(symbols) == len(set(symbols)) <= 8 and chord not in symbols
        for sym in symbols:
            from app.services.theory import chord_notes
            assert chord_notes(sym), sym
        assert all(x["reason"] for x in out)


def test_substitution_endpoint(client):
    r = client.post(f"{API}/theory/substitutions", json={"chords": ["Em", "C", "G"], "key": "Em"}).json()
    assert [x["chord"] for x in r] == ["Em", "C", "G"]
    assert any("secondary dominant" in s["reason"] for s in r[0]["suggestions"])   # B7 -> Em? next is C: G7
    assert client.post(f"{API}/theory/substitutions", json={"chords": ["Xyz"]}).status_code == 422
    assert client.post(f"{API}/theory/substitutions", json={"chords": []}).status_code == 422


# ---------------------------------------------------------------- progressions (#38)
def test_numerals_realise_in_any_key():
    assert harmony.realize("i VI III VII", "Em") == ["Em", "C", "G", "D"]
    assert harmony.realize("i VI III VII", "Am") == ["Am", "F", "C", "G"]
    assert harmony.realize("I V vi IV", "C") == ["C", "G", "Am", "F"]
    assert harmony.realize("I V vi IV", "G") == ["G", "D", "Em", "C"]
    assert harmony.realize("ii7 V7 Imaj7 vi7", "C") == ["Dm7", "G7", "Cmaj7", "Am7"]
    assert harmony.realize("I bVII IV I", "D") == ["D", "C", "G", "D"]
    assert harmony.realize("i VII VI V", "F#m") == ["F#m", "E", "D", "C#"]


def test_library_filters_by_mode_and_puts_matches_first():
    minor = harmony.library("Em")
    assert minor and all(p["mode"] == "minor" for p in minor)
    assert minor[0]["id"] in {p["id"] for p in minor}
    anthem = next(p for p in minor if p["id"] == "vina_anthem")
    assert anthem["chords"] == ["Em", "C", "G", "D"]
    everything = harmony.library("Em", everything=True)
    assert {p["mode"] for p in everything} == {"minor", "major"} and everything[0]["mode"] == "minor"
    assert all(p["chords"] for p in everything)
    assert all(p["chords"] == [] for p in harmony.library())


def test_every_library_chord_is_playable_in_every_key():
    from app.services.theory import chord_notes
    for key in ("C", "Em", "F#", "Bbm", "G#m"):
        for p in harmony.library(key, everything=True):
            for c in p["chords"]:
                assert chord_notes(c), (key, p["id"], c)


def test_unknown_numerals_and_endpoint(client):
    with pytest.raises(ValueError):
        harmony.realize("i IX", "Em")
    r = client.get(f"{API}/progressions", params={"key": "Em"}).json()
    assert r and all(p["mode"] == "minor" for p in r)
    assert len(client.get(f"{API}/progressions", params={"key": "Em", "everything": "true"}).json()) > len(r)
    assert client.get(f"{API}/progressions", params={"key": "nope"}).status_code == 422
    assert client.get(f"{API}/progressions").json()[0]["numerals"]


# ---------------------------------------------------------------- midi write-back (#39)
def test_write_back_groups_channels_and_never_overwrites(client):
    notes = [{"start": 0, "dur": 1, "pitch": 64, "vel": 90, "channel": 0}, {"start": 1, "dur": 0.5, "pitch": 67, "channel": 0},
             {"start": 0, "dur": 0.25, "pitch": 36, "channel": 9}, {"start": 2, "dur": 2, "pitch": 40, "vel": 110, "channel": 1}]
    body = {"project_id": "p1", "name": "my edit!", "bpm": 128, "notes": notes}
    r1 = client.post(f"{API}/midi/write", json=body).json()
    assert r1["path"].endswith("/midi/my_edit.mid") and r1["notes"] == 4
    r2 = client.post(f"{API}/midi/write", json=body).json()
    assert r2["path"].endswith("my_edit_2.mid") and r1["path"] != r2["path"]
    data = open(r1["path"], "rb").read()
    assert data[:4] == b"MThd" and int.from_bytes(data[10:12], "big") == 4   # conductor + 3 channels
    assert data.count(b"MTrk") == 4 and b"Drums" in data and b"Channel 1" in data and b"Channel 2" in data
    assert b"\xff\x51\x03" + round(60_000_000 / 128).to_bytes(3, "big") in data


def test_write_back_round_trips_through_the_parser(client):
    from app.services import midi_gen
    notes = [{"start": 0.5, "dur": 1.25, "pitch": 60, "vel": 99, "channel": 0}]
    path = client.post(f"{API}/midi/write", json={"project_id": "p1", "name": "rt", "notes": notes}).json()["path"]
    data = open(path, "rb").read()
    assert bytes([0x90, 60, 99]) in data and bytes([0x80, 60, 0]) in data
    assert midi_gen.vlq(round(0.5 * 480)) in data


def test_write_back_validation(client):
    ok = {"start": 0, "dur": 1, "pitch": 60}
    base = {"project_id": "p1", "name": "x", "notes": [ok]}
    for bad in ({**base, "notes": []}, {**base, "notes": [{**ok, "pitch": 128}]}, {**base, "notes": [{**ok, "dur": 0}]},
                {**base, "notes": [{**ok, "channel": 16}]}, {**base, "name": ""}, {**base, "bpm": 5}):
        assert client.post(f"{API}/midi/write", json=bad).status_code == 422, bad
    assert client.post(f"{API}/midi/write", json={**base, "project_id": "../x"}).status_code == 400
    assert client.post(f"{API}/midi/write", json={**base, "notes": []}).status_code == 422
    r = client.post(f"{API}/midi/write", json={**base, "name": "../../etc/passwd"}).json()
    assert "/projects/p1/midi/" in r["path"].replace("\\", "/") and ".." not in r["path"]
