"""Transitions, vocal de-bleed, loudness matching, grid tools, FL kit, arrangements and settings."""
import json

import numpy as np
import pytest
import soundfile as sf

from app.core.config import Settings
from app.core import settings_store
from app.schemas.models import TrackAnalysis
from app.services import analysis, effects, stems
from tests.conftest import make_track, wait_job

API = "/api/v1"
SR = 44100


# ---------------------------------------------------------------- effects
def test_cut_and_crossfade_hand_over_a_to_b():
    bar_sec = 240 / 140
    n = int(8 * bar_sec * SR)
    end = int(4 * bar_sec * SR)  # marker at bar 5
    a = effects.swap_gain(n, SR, bar_sec, 5, 2, "cut", incoming=False)
    b = effects.swap_gain(n, SR, bar_sec, 5, 2, "cut", incoming=True)
    assert a[end - 1000] == pytest.approx(1) and a[end + 1000] == pytest.approx(0)
    assert b[end - 1000] == pytest.approx(0) and b[end + 1000] == pytest.approx(1)
    fa = effects.swap_gain(n, SR, bar_sec, 5, 2, "crossfade", incoming=False)
    fb = effects.swap_gain(n, SR, bar_sec, 5, 2, "crossfade", incoming=True)
    mid = end - int(bar_sec * SR)  # halfway through the 2-bar fade
    assert fa[mid] == pytest.approx(fb[mid], abs=0.01)
    assert np.allclose(fa ** 2 + fb ** 2, 1, atol=1e-4)  # equal power
    assert fa[0] == pytest.approx(1) and fb[0] == pytest.approx(0) and fb[-1] == pytest.approx(1)
    assert effects.swap_gain(n, SR, bar_sec, 5, 2, "filter_sweep", True) is None


def test_filter_sweep_removes_lows_progressively():
    t = np.arange(SR * 4) / SR
    low = np.sin(2 * np.pi * 80 * t).astype("float32")
    mix = np.stack([low, low], axis=1)
    effects.filter_sweep(mix, SR, 0, len(mix), 60, 4000)
    rms = lambda x: float(np.sqrt(np.mean(x ** 2)))
    assert rms(mix[-SR:]) < 0.1 * rms(low[-SR:])      # 80 Hz gone by the end of the sweep
    assert rms(mix[:SR // 4, 0]) > 0.5 * rms(low[:SR // 4])  # almost untouched at the start


def test_drum_roll_is_deterministic_and_confined():
    bar_sec = 240 / 140
    n = int(8 * bar_sec * SR)
    r1 = effects.drum_roll(n, SR, bar_sec, 5, 2)
    r2 = effects.drum_roll(n, SR, bar_sec, 5, 2)
    assert np.array_equal(r1, r2)
    start = int(2 * bar_sec * SR)
    assert np.abs(r1[: start - 10]).max() == 0 and np.abs(r1[start:]).max() > 0.05


def test_spectral_gate_cuts_bleed_but_keeps_the_voice():
    rng = np.random.default_rng(0)
    n = SR * 6
    t = np.arange(n) / SR
    voice = np.where((t > 1) & (t < 2) | (t > 4) & (t < 5), 0.5 * np.sin(2 * np.pi * 440 * t), 0)
    bleed = 0.02 * rng.standard_normal(n)  # constant low-level hiss between phrases
    x = (voice + bleed).astype("float32")
    out = effects.spectral_gate(np.stack([x, x], axis=1), SR)
    gap = slice(int(2.5 * SR), int(3.5 * SR))
    sung = slice(int(1.2 * SR), int(1.8 * SR))
    assert np.sqrt(np.mean(out[gap] ** 2)) < 0.4 * np.sqrt(np.mean(x[gap] ** 2))
    assert np.sqrt(np.mean(out[sung] ** 2)) > 0.8 * np.sqrt(np.mean(x[sung] ** 2))
    assert out.shape == (n, 2)


def test_loudness_match_gains():
    g = effects.loudness_match_gains({"a": -8.0, "b": -14.0, "c": None})
    assert g == {"a": -3.0, "b": 3.0}
    assert effects.loudness_match_gains({"a": -8.0, "b": None}) == {}
    assert effects.loudness_match_gains({"a": -2.0, "b": -40.0})["b"] == 12.0  # clamped


# ---------------------------------------------------------------- grid tools
def _drift(beats):
    return TrackAnalysis(track_id="t", sha256="x", beats=list(beats)).tempo_drift_pct


def test_tempo_drift_is_near_zero_for_steady_grids():
    steady = [i * 0.4286 for i in range(60)]
    assert _drift(steady) == pytest.approx(0, abs=0.01)
    frame = 512 / 22050  # the beat tracker's time resolution
    quantised = np.round(np.arange(60) * 0.4286 / frame) * frame
    assert _drift(quantised) < 1.5
    skipped = [x for i, x in enumerate(steady) if i != 20]  # a skipped beat is not drift
    assert _drift(skipped) < 0.1
    bad_tail = steady[:-2] + [steady[-3] + 0.37, steady[-3] + 0.74]  # tracker artefacts at the end are ignored
    assert _drift(bad_tail) < 0.1


def test_tempo_drift_flags_a_swaying_or_ramping_tempo():
    i = np.arange(60)
    sway = np.cumsum(0.4286 * (1 + 0.06 * np.sin(2 * np.pi * i / 40)))
    assert _drift(sway) > 10
    ramp = np.cumsum(0.4286 * (1 + 0.004 * i))  # 0.4% faster every beat
    assert _drift(ramp) > 10


def test_tempo_drift_needs_enough_beats():
    assert _drift([]) is None and _drift([i * 0.43 for i in range(23)]) is None
    assert _drift([i * 0.43 for i in range(24)]) is not None


def test_a_real_analysis_of_a_steady_track_is_not_flagged(tmp_path):
    """Regression: the first version read 3.75% on this track and would have warned on every steady song."""
    wav = make_track(tmp_path / "steady.wav", bpm=140.0, secs=24.0)
    beats = analysis.analyze_audio(wav, lambda *a: None)["beats"]
    assert _drift(beats) < 1.5


def test_snap_to_onset_finds_the_kick():
    y = np.zeros(SR, dtype="float32")
    y[int(0.5 * SR):int(0.5 * SR) + 2000] = 0.8 * np.sin(np.arange(2000) * 0.2)
    t, moved = analysis.snap_to_onset(y, SR, 0.52, 60)
    assert moved and abs(t - 0.5) < 0.003
    assert analysis.snap_to_onset(np.zeros(SR, dtype="float32"), SR, 0.5, 60) == (0.5, False)


def test_snap_downbeat_endpoint(client, ingested):
    # make_track puts the first kick at t=0; ask to snap from 30 ms late
    r = client.post(f"{API}/tracks/{ingested}/snap-downbeat", json={"time_sec": 0.03, "window_ms": 60})
    assert r.status_code == 200
    body = r.json()
    assert body["snapped"] and abs(body["downbeat_sec"]) < 0.01
    assert client.get(f"{API}/tracks/{ingested}").json()["analysis"]["downbeat_override"] == body["downbeat_sec"]
    assert client.post(f"{API}/tracks/nope/snap-downbeat", json={"time_sec": 1}).status_code == 404


def test_device_preference():
    assert stems.pick_devices("cpu") == ["cpu"]


# ---------------------------------------------------------------- arrangements
def _tl(a, b):
    return {"project_id": "p1", "target_bpm": 142, "tracks": [
        {"track_id": a, "regions": [{"start_bar": 1, "length_bars": 8}]},
        {"track_id": b, "regions": [{"start_bar": 5, "length_bars": 8}]}],
        "markers": [{"bar": 5, "label": "swap", "type": "swap", "preset": "crossfade", "length_bars": 2}]}


@pytest.fixture
def pair(client, ingested, tmp_path):
    other = make_track(tmp_path / "b.wav", bpm=140)
    r = client.post(f"{API}/tracks/ingest", json={"path": str(other), "project_id": "p1"}).json()
    wait_job(client, r["job"]["job_id"])
    return ingested, r["track_id"]


def test_arrangement_roundtrip(client, pair):
    a, b = pair
    assert client.get(f"{API}/arrangements/{a}/{b}").json() is None
    doc = {"ids": [a, b], "timeline": _tl(a, b)}
    assert client.put(f"{API}/arrangements/{a}/{b}", json=doc).status_code == 200
    got = client.get(f"{API}/arrangements/{a}/{b}").json()
    assert got["timeline"]["target_bpm"] == 142 and got["timeline"]["markers"][0]["preset"] == "crossfade"
    assert client.get(f"{API}/arrangements/{b}/{a}").json() is None  # order matters: A is the base
    assert client.put(f"{API}/arrangements/{b}/{a}", json=doc).status_code == 422
    assert client.get(f"{API}/arrangements/{a}/missing").status_code == 404
    p = client.settings.projects_root / "p1" / "arrangements" / f"{a}__{b}.json"
    p.write_text("{corrupt")
    assert client.get(f"{API}/arrangements/{a}/{b}").json() is None  # corrupt file never blocks the editor


# ---------------------------------------------------------------- settings
def test_settings_roundtrip_and_validation(client, tmp_path):
    s = client.get(f"{API}/settings").json()
    assert s["stem_model"] == "htdemucs" and s["device"] == "auto" and s["tools"]["ffmpeg"]
    crate = tmp_path / "crate"; crate.mkdir()
    r = client.put(f"{API}/settings", json={"read_roots": [str(crate)], "stem_model": "htdemucs_ft", "device": "cpu"})
    assert r.status_code == 200 and r.json()["read_roots"] == [str(crate.resolve())]
    assert client.settings.stem_model == "htdemucs_ft" and client.settings.device == "cpu"
    saved = json.loads((client.settings.data_dir / "settings.json").read_text())
    assert saved["device"] == "cpu"
    # the new root is live: scanning outside it is now refused
    job = wait_job(client, client.post(f"{API}/library/scan", json={"path": str(tmp_path)}).json()["job_id"])
    assert job["error_code"] == "PATH_NOT_ALLOWED"
    for bad in ({"read_roots": ["/definitely/not/here"]}, {"read_roots": ["/"]}, {"read_roots": []},
                {"stem_model": "nope"}, {"device": "gpu"}):
        assert client.put(f"{API}/settings", json=bad).status_code == 422, bad


def test_settings_load_and_env_pin(tmp_path, monkeypatch):
    data = tmp_path / "data"; data.mkdir()
    crate = tmp_path / "crate"; crate.mkdir()
    (data / "settings.json").write_text(json.dumps({"read_roots": [str(crate)], "stem_model": "mdx_extra", "device": "cpu"}))
    monkeypatch.setenv("TVR_DATA_DIR", str(data))
    monkeypatch.delenv("TVR_READ_ROOTS", raising=False)
    from app.core.config import load_settings
    s = load_settings()
    assert s.read_roots == [crate.resolve()] and s.stem_model == "mdx_extra" and s.device == "cpu"
    monkeypatch.setenv("TVR_READ_ROOTS", str(tmp_path))
    pinned = load_settings()
    assert pinned.read_roots == [tmp_path.resolve()] and pinned.read_roots_locked
    with pytest.raises(settings_store.SettingsError):
        settings_store.update(pinned, read_roots=[str(crate)], stem_model=None, device=None)


# ---------------------------------------------------------------- render features
def _ready(client, pair):
    for t in pair:
        wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": t}).json()["job_id"])
        client.patch(f"{API}/tracks/{t}/analysis", json={"bpm_override": 140, "downbeat_override": 0.0})


def test_cleanup_preview_job_caches_and_renders(client, pair):
    a, _ = pair
    _ready(client, pair)
    job = wait_job(client, client.post(f"{API}/jobs/cleanup-preview", json={"track_id": a, "preset": "spectral"}).json()["job_id"])
    assert job["status"] == "completed", job
    original, cleaned = job["artifacts"]
    assert sf.info(original).frames == sf.info(cleaned).frames
    assert client.get(f"{API}/files", params={"path": cleaned}).status_code == 200
    again = wait_job(client, client.post(f"{API}/jobs/cleanup-preview", json={"track_id": a, "preset": "spectral"}).json()["job_id"])
    assert again["artifacts"] == job["artifacts"]
    assert client.post(f"{API}/jobs/cleanup-preview", json={"track_id": a, "preset": "bogus"}).status_code == 422


def test_cleanup_preview_requires_stems(client, ingested):
    job = wait_job(client, client.post(f"{API}/jobs/cleanup-preview", json={"track_id": ingested, "preset": "light"}).json()["job_id"])
    assert job["status"] == "failed" and job["error_code"] == "STEMS_MISSING"


def test_render_with_transitions_loudness_and_fl_kit(client, pair):
    a, b = pair
    _ready(client, pair)
    markers = [
        {"bar": 3, "label": "riser", "type": "transition", "preset": "filter_sweep", "length_bars": 2},
        {"bar": 5, "label": "roll", "type": "transition", "preset": "drum_roll", "length_bars": 1},
        {"bar": 5, "label": "swap", "type": "swap", "preset": "cut"},
    ]
    tl = {"project_id": "p1", "target_bpm": 140, "vocal_cleanup": "spectral", "match_loudness": True,
          "tracks": [{"track_id": a, "regions": [{"start_bar": 1, "length_bars": 8}]},
                     {"track_id": b, "regions": [{"start_bar": 1, "length_bars": 8}]}], "markers": markers}
    job = wait_job(client, client.post(f"{API}/jobs/render", json={"timeline": tl, "mode": "bundle"}).json()["job_id"])
    assert job["status"] == "completed", job
    root = next(p for p in job["artifacts"] if p.endswith("project.json")).rsplit("/", 1)[0]
    stems_a = sf.read(f"{root}/stems/{a}_drums.wav")[0]
    stems_b = sf.read(f"{root}/stems/{b}_drums.wav")[0]
    cut = int(4 * 240 / 140 * SR)
    assert np.abs(stems_a[cut + 2000:]).max() == 0 and np.abs(stems_a[:cut - 2000]).max() > 0.01   # A leaves at the cut
    assert np.abs(stems_b[:cut - 2000]).max() == 0 and np.abs(stems_b[cut + 2000:]).max() > 0.01   # B enters at the cut
    meta = json.load(open(f"{root}/project.json"))
    assert "loudness_match_db" in meta
    kit = f"{root}/fl_template"
    assert open(f"{kit}/tempo.txt").read().strip() == "140"
    mid = open(f"{kit}/markers_and_tempo.mid", "rb").read()
    assert mid[:4] == b"MThd" and b"riser" in mid and b"swap" in mid and b"\xff\x06" in mid
    rows = open(f"{kit}/arrangement.csv").read().strip().splitlines()
    assert len(rows) == 9 and rows[1].split(",")[2] == f"../stems/{a}_drums.wav"
    assert "Project tempo: **140 BPM**" in open(f"{kit}/README.md").read()
    # risers live in the stereo preview only
    prev = sf.read(f"{root}/preview.wav")[0]
    assert np.abs(prev).max() > 0


def test_loudness_matching_changes_levels(client, pair):
    a, b = pair
    _ready(client, pair)
    db = client.app.state.db
    for tid, lufs in ((a, -8.0), (b, -16.0)):
        t = db.get_track(tid)
        db.execute("UPDATE tracks SET loudness=? WHERE track_id=?", (json.dumps({**t["loudness"], "lufs": lufs}), tid))
    base = {"project_id": "p1", "target_bpm": 140,
            "tracks": [{"track_id": t, "regions": [{"start_bar": 1, "length_bars": 2}]} for t in (a, b)]}
    def peak_of(tl, tid):
        j = wait_job(client, client.post(f"{API}/jobs/render", json={"timeline": tl, "mode": "bundle"}).json()["job_id"])
        assert j["status"] == "completed", j
        root = next(p for p in j["artifacts"] if p.endswith("project.json")).rsplit("/", 1)[0]
        return float(np.abs(sf.read(f"{root}/stems/{tid}_drums.wav")[0]).max()), json.load(open(f"{root}/project.json"))
    flat_b, _ = peak_of(base, b)
    matched_b, meta = peak_of({**base, "match_loudness": True}, b)
    assert meta["loudness_match_db"] == {a: -4.0, b: 4.0}
    assert matched_b == pytest.approx(flat_b * 10 ** (4 / 20), rel=0.02)


def test_denoise_effect_keeps_shape_and_never_amplifies():
    rng = np.random.default_rng(5)
    x = (0.02 * rng.standard_normal(SR * 3)).astype("float32")
    out = effects.denoise(np.stack([x, x], axis=1), SR)
    assert out.shape == (SR * 3, 2) and np.sqrt(np.mean(out ** 2)) < 0.5 * np.sqrt(np.mean(x ** 2))
