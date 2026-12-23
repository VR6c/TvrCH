"""EQ, de-reverb, fades, quick render, naming templates, arrangement versions, job resume, health check."""
import json
import os
import shutil
import sys

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.services import effects, naming
from tests.conftest import HERE, make_track, wait_job

API = "/api/v1"
SR = 44100
rms = lambda a: float(np.sqrt(np.mean(np.asarray(a, dtype=np.float64) ** 2)))  # noqa: E731


def tone(freq, secs=1.0, amp=0.3):
    t = np.arange(int(secs * SR)) / SR
    y = (amp * np.sin(2 * np.pi * freq * t)).astype("float32")
    return np.stack([y, y], axis=1)


@pytest.fixture
def pair(client, ingested, tmp_path):
    other = client.post(f"{API}/tracks/ingest", json={"path": str(make_track(tmp_path / "b.wav", bpm=140)), "project_id": "p1"}).json()
    wait_job(client, other["job"]["job_id"])
    ids = [ingested, other["track_id"]]
    for t in ids:
        wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": t}).json()["job_id"])
        client.patch(f"{API}/tracks/{t}/analysis", json={"bpm_override": 140, "downbeat_override": 0.0, "key_override": "Em"})
    return ids


def tl(ids, regions=None, **extra):
    regions = regions or [{"start_bar": 1, "length_bars": 4}]
    return {"project_id": "p1", "target_bpm": 140, "markers": [], **extra,
            "tracks": [{"track_id": t, "regions": regions, "stems": extra.pop("stems", {}) if False else {}} for t in ids]}


def render(client, timeline, mode="preview", **kw):
    job = wait_job(client, client.post(f"{API}/jobs/render", json={"timeline": timeline, "mode": mode, **kw}).json()["job_id"])
    return job


# ---------------------------------------------------------------- EQ (#41)
def level_db(x, freq, sr=SR):
    """Level of one frequency in x, via a narrow DFT bin."""
    n = len(x)
    t = np.arange(n) / sr
    c = np.abs(np.sum(x * np.exp(-2j * np.pi * freq * t))) * 2 / n
    return 20 * np.log10(c + 1e-12)


@pytest.mark.parametrize("band,kw,hit,other", [
    ("low", dict(low_db=12), 40, 1000), ("mid", dict(mid_db=-12), 1000, 40), ("high", dict(high_db=12), 12000, 1000)])
def test_each_band_moves_its_own_region_and_leaves_the_rest(band, kw, hit, other):
    x = tone(hit, 1.0, 0.1)[:, 0] + tone(other, 1.0, 0.1)[:, 0]
    x = np.stack([x, x], axis=1)
    y = effects.three_band_eq(x, SR, **kw)
    hit_change = level_db(y[:, 0], hit) - level_db(x[:, 0], hit)
    other_change = level_db(y[:, 0], other) - level_db(x[:, 0], other)
    assert abs(hit_change) > 8 and (hit_change > 0) == (list(kw.values())[0] > 0), band
    assert abs(other_change) < 1.5, band


def test_flat_eq_is_a_no_op_and_the_eq_is_stable():
    x = tone(440)
    assert effects.three_band_eq(x, SR) is x
    y = effects.three_band_eq(x, SR, 12, 12, 12)
    assert np.isfinite(y).all() and y.shape == x.shape and np.abs(y).max() < 20
    cut = effects.three_band_eq(tone(1000), SR, 0, -12, 0)
    assert rms(cut[SR // 2:]) < 0.35 * rms(tone(1000)[SR // 2:])


def test_stem_eq_is_applied_when_rendering_and_validated(client, pair):
    flat = render(client, tl(pair), "bundle")
    boosted_tl = tl(pair)
    boosted_tl["tracks"][0]["stems"] = {"drums": {"eq_low_db": 12}}
    boosted = render(client, boosted_tl, "bundle")
    a = os.path.commonpath(flat["artifacts"]); b = os.path.commonpath(boosted["artifacts"])
    f = sf.read(f"{a}/stems/{pair[0]}_drums.wav")[0]
    e = sf.read(f"{b}/stems/{pair[0]}_drums.wav")[0]
    other_f = sf.read(f"{a}/stems/{pair[1]}_drums.wav")[0]
    other_e = sf.read(f"{b}/stems/{pair[1]}_drums.wav")[0]
    assert rms(e) > 1.3 * rms(f)                    # the kick is low-end heavy, so +12 dB lows is clearly louder
    assert rms(other_e) == pytest.approx(rms(other_f), rel=1e-3)   # other lanes untouched
    bad = tl(pair); bad["tracks"][0]["stems"] = {"drums": {"eq_mid_db": 20}}
    assert client.post(f"{API}/jobs/render", json={"timeline": bad}).status_code == 422


# ---------------------------------------------------------------- de-reverb (#49)
def reverberant_vocal():
    rng = np.random.default_rng(2)
    dry = np.zeros(SR * 4, dtype=np.float64)
    t = np.arange(SR * 4) / SR
    for start in (0.5, 2.2):                      # two 0.4 s sung notes
        m = (t >= start) & (t < start + 0.4)
        dry[m] = 0.5 * np.sin(2 * np.pi * 330 * t[m]) + 0.25 * np.sin(2 * np.pi * 660 * t[m])
    ir_t = np.arange(int(0.9 * SR)) / SR
    ir = rng.standard_normal(len(ir_t)) * 10 ** (-3 * ir_t / 0.6)   # RT60 0.6 s: -60 dB at 0.6 s
    ir[0] = 1.0
    wet = np.convolve(dry, ir)[: len(dry)] * 0.05
    wet = wet / np.abs(wet).max() * 0.5
    return np.stack([wet, wet], axis=1).astype("float32")


def test_dereverb_cuts_the_tail_but_keeps_the_note():
    x = reverberant_vocal()
    y = effects.dereverb(x, SR, t60=0.6)
    tail = slice(int(1.05 * SR), int(1.6 * SR))     # after the first note ends at 0.9 s
    note = slice(int(0.55 * SR), int(0.85 * SR))
    assert rms(y[tail]) < 0.5 * rms(x[tail])        # at least ~6 dB less tail
    assert rms(y[note]) > 0.7 * rms(x[note])        # the sung note survives
    assert y.shape == x.shape and np.isfinite(y).all()


def test_dereverb_strength_zero_is_nearly_transparent_and_silence_stays_silent():
    x = reverberant_vocal()
    y = effects.dereverb(x, SR, strength=0.0)
    assert rms(y - x) < 0.02 * rms(x)
    assert np.abs(effects.dereverb(np.zeros((SR, 2), dtype="float32"), SR)).max() == 0


def test_dereverb_is_a_cleanup_preset_everywhere(client, pair):
    job = wait_job(client, client.post(f"{API}/jobs/cleanup-preview", json={"track_id": pair[0], "preset": "dereverb"}).json()["job_id"])
    assert job["status"] == "completed", job
    assert render(client, tl(pair, vocal_cleanup="dereverb"))["status"] == "completed"


# ---------------------------------------------------------------- fades (#59)
def test_fade_in_and_out_shape_the_region(client, pair):
    t = tl(pair, regions=[{"start_bar": 1, "length_bars": 4, "fade_in_bars": 1, "fade_out_bars": 1}])
    job = render(client, t, "bundle")
    root = os.path.commonpath(job["artifacts"])
    y = sf.read(f"{root}/stems/{pair[0]}_drums.wav")[0]
    bar = int(240 / 140 * SR)
    q = bar // 4
    start, middle, end = rms(y[:q]), rms(y[2 * bar:2 * bar + q]), rms(y[4 * bar - q:4 * bar])
    assert start < 0.45 * middle and end < 0.45 * middle
    assert rms(y[bar + bar // 2: bar + bar // 2 + q]) > 0.6 * middle   # fully faded in by the second bar
    flat = render(client, tl(pair), "bundle")
    yf = sf.read(f"{os.path.commonpath(flat['artifacts'])}/stems/{pair[0]}_drums.wav")[0]
    assert rms(yf[:q]) > 0.7 * rms(yf[2 * bar:2 * bar + q])           # no fade configured: starts at full level


def test_fades_use_a_smooth_equal_power_curve_and_validate():
    from app.services.dsp import _edge_envelope
    pos = np.arange(0, 4.0, 0.01)
    env = _edge_envelope(pos, 4.0, 1.0, 1.0)
    assert env[0] == 0 and env[200] == pytest.approx(1.0) and env[-1] < 0.1
    assert env[50] == pytest.approx(np.sin(0.5 * np.pi / 2), abs=0.01)
    assert np.all(np.diff(env[:100]) >= -1e-6)                         # monotonic fade-in
    flat = _edge_envelope(np.arange(0, 1, 0.001), 1.0, 0, 0)
    assert flat[0] == 0 and flat[100] == 1.0 and flat[-1] <= 0.2001    # only the 5 ms click guard


def test_region_fade_validation(client, pair):
    bad = tl(pair, regions=[{"start_bar": 1, "length_bars": 4, "fade_in_bars": 17}])
    assert client.post(f"{API}/jobs/render", json={"timeline": bad}).status_code == 422
    neg = tl(pair, regions=[{"start_bar": 1, "length_bars": 4, "fade_out_bars": -1}])
    assert client.post(f"{API}/jobs/render", json={"timeline": neg}).status_code == 422


# ---------------------------------------------------------------- quick render (#67)
def test_quick_render_is_a_short_window_in_16_bit(client, pair):
    t = tl(pair, regions=[{"start_bar": 1, "length_bars": 16}])
    job = render(client, t, "quick", from_bar=5, bars=2)
    assert job["status"] == "completed", job
    (path,) = job["artifacts"]
    info = sf.info(path)
    assert path.endswith("_quick.wav") and info.subtype == "PCM_16"
    assert info.duration == pytest.approx(2 * 240 / 140, abs=0.02)


def test_quick_window_matches_the_same_part_of_a_full_render(client, pair):
    t = tl(pair, regions=[{"start_bar": 1, "length_bars": 8}])
    full = sf.read(render(client, t, "preview")["artifacts"][0])[0]
    quick = sf.read(render(client, t, "quick", from_bar=3, bars=2)["artifacts"][0])[0]
    bar = int(round(240 / 140 * SR))
    ref = full[2 * bar:4 * bar]
    n = min(len(ref), len(quick))
    assert n > 2 * bar - 100
    # both are peak-normalised separately, so compare the shape, not the level
    a, b = ref[:n, 0], quick[:n, 0]
    corr = float(np.corrcoef(a[2000:-2000], b[2000:-2000])[0, 1])
    assert corr > 0.98


def test_quick_render_with_stretch_and_pitch_uses_segments(client, pair):
    client.patch(f"{API}/tracks/{pair[1]}/analysis", json={"bpm_override": 120})
    t = tl(pair, regions=[{"start_bar": 1, "length_bars": 16}])
    t["tracks"][1]["key_shift_semitones"] = 2
    job = render(client, t, "quick", from_bar=9, bars=2)
    if job["status"] == "failed" and job["error_code"] == "RUBBERBAND_MISSING":
        pytest.skip("rubberband not installed")
    assert job["status"] == "completed", job
    assert sf.info(job["artifacts"][0]).duration == pytest.approx(2 * 240 / 140, abs=0.02)
    cache = client.settings.projects_root / "p1" / "renders" / "_stretch"
    segs = list(cache.glob("seg_*.wav"))
    assert segs and not list(cache.glob(".*"))
    full_stretch = [f for f in cache.glob("*.wav") if not f.name.startswith("seg_")]
    assert full_stretch == []        # a quick audition never stretches whole tracks
    before = len(segs)
    render(client, t, "quick", from_bar=9, bars=2)
    assert len(list(cache.glob("seg_*.wav"))) == before   # repeat audition reuses the segment cache


def test_quick_render_respects_regions_markers_and_errors(client, pair):
    t = tl(pair, regions=[{"start_bar": 9, "length_bars": 2}])
    nothing = render(client, t, "quick", from_bar=1, bars=4)
    assert nothing["status"] == "failed" and nothing["error_code"] == "NOTHING_IN_WINDOW"
    t2 = tl(pair, regions=[{"start_bar": 1, "length_bars": 8}])
    t2["markers"] = [{"bar": 1, "label": "early", "type": "swap", "preset": "drum_roll"},
                     {"bar": 4, "label": "swap", "type": "swap", "preset": "cut"}]
    ok = render(client, t2, "quick", from_bar=3, bars=3)     # a marker before the window and one inside it
    assert ok["status"] == "completed", ok
    assert client.post(f"{API}/jobs/render", json={"timeline": t2, "mode": "quick", "bars": 100}).status_code == 422
    assert client.post(f"{API}/jobs/render", json={"timeline": t2, "mode": "quick", "from_bar": 0}).status_code == 422


# ---------------------------------------------------------------- naming (#84)
def test_template_expansion_and_sanitising():
    v = naming.sample_values()
    assert naming.render_name("{title_a} x {title_b} [{bpm}bpm {key}]", v) == "Collect Money x Night Drive [140bpm Em]"
    assert naming.render_name("{camelot}-{format}", v) == "9A-wav24"
    assert naming.render_name("{title_a}/../{title_b}", {**v, "title_a": "A/B: C*"}) == "A B C . Night Drive"
    assert naming.safe_filename("  ..hidden. ") == "hidden"
    assert naming.safe_filename("x" * 200) == "x" * 80
    assert naming.render_name("{title_a}", {**v, "title_a": "///"}) == ""


def test_template_validation():
    for bad in ("{nope}", "{title_a", "title_a}", "{}", "{title_a.__class__}"):
        with pytest.raises(ValueError):
            naming.validate_template(bad)
    naming.validate_template("plain text {bpm}")


def test_unique_names():
    taken = {"mix", "mix (2)"}
    assert naming.unique("mix", lambda n: n in taken) == "mix (3)"
    assert naming.unique("free", lambda n: n in taken) == "free"


def test_templated_renders_get_readable_unique_names(client, pair):
    t = tl(pair)
    a = render(client, t, "preview", name_template="{title_a} x {title_b} [{bpm}bpm {key}]")
    name = os.path.basename(a["artifacts"][0])
    assert name == "song x b [140bpm Em]_preview.wav"
    b = render(client, t, "preview", name_template="{title_a} x {title_b} [{bpm}bpm {key}]")
    assert os.path.basename(b["artifacts"][0]) == "song x b [140bpm Em] (2)_preview.wav"
    assert os.path.exists(a["artifacts"][0])    # the first export is untouched
    bundle = render(client, t, "bundle", name_template="{title_a}-{format}", format="flac")
    assert "bundle_song-flac" in bundle["artifacts"][0]


def test_template_in_the_api_and_settings(client, pair):
    assert client.post(f"{API}/jobs/render", json={"timeline": tl(pair), "name_template": "{wat}"}).status_code == 422
    p = client.get(f"{API}/naming/preview", params={"template": "{title_a} [{key}]"}).json()
    assert p["name"] == "Collect Money [Em]" and "bpm" in p["placeholders"]
    assert client.get(f"{API}/naming/preview", params={"template": "{x}"}).status_code == 422
    assert client.get(f"{API}/naming/preview", params={"template": "///"}).status_code == 422
    assert client.get(f"{API}/settings").json()["export_name_template"] == "{title_a} x {title_b} [{bpm}bpm {key}]"
    r = client.put(f"{API}/settings", json={"export_name_template": "{title_a} - {title_b}"})
    assert r.status_code == 200 and r.json()["export_name_template"] == "{title_a} - {title_b}"
    saved = json.loads((client.settings.data_dir / "settings.json").read_text())
    assert saved["export_name_template"] == "{title_a} - {title_b}"
    for bad in ("{nope}", "///", ""):
        assert client.put(f"{API}/settings", json={"export_name_template": bad}).status_code == 422


# ---------------------------------------------------------------- versions (#68)
def doc(ids, bpm=140):
    return {"ids": ids, "timeline": {"project_id": "p1", "target_bpm": bpm, "tracks": [
        {"track_id": t, "regions": [{"length_bars": 4}]} for t in ids], "markers": []}}


def test_versions_save_list_load_delete(client, pair):
    a, b = pair
    base = f"{API}/arrangements/{a}/{b}/versions"
    assert client.get(base).json() == []
    r = client.put(base, json={"name": "Longer intro!", "doc": doc(pair, 138)})
    assert r.json() == {"slug": "longer-intro", "name": "Longer intro!"}
    client.put(base, json={"name": "Club mix", "doc": doc(pair, 142)})
    names = [v["name"] for v in client.get(base).json()]
    assert set(names) == {"Longer intro!", "Club mix"} and names[0] == "Club mix"     # newest first
    assert client.get(f"{base}/longer-intro").json()["timeline"]["target_bpm"] == 138
    assert client.delete(f"{base}/longer-intro").json() == {"ok": True}
    assert client.get(f"{base}/longer-intro").status_code == 404
    assert client.delete(f"{base}/longer-intro").status_code == 404


def test_saving_under_the_same_name_replaces_and_versions_do_not_touch_autosave(client, pair):
    a, b = pair
    base = f"{API}/arrangements/{a}/{b}"
    client.put(base, json=doc(pair, 130))
    client.put(f"{base}/versions", json={"name": "v1", "doc": doc(pair, 140)})
    client.put(f"{base}/versions", json={"name": "V1", "doc": doc(pair, 150)})   # same slug
    assert len(client.get(f"{base}/versions").json()) == 1
    assert client.get(f"{base}/versions/v1").json()["timeline"]["target_bpm"] == 150
    assert client.get(base).json()["timeline"]["target_bpm"] == 130          # the autosave is separate
    assert client.get(f"{API}/tracks/{a}/mashup-shift").json()[0]["with_track"] == b   # versions dir is not scanned as an arrangement


def test_version_validation_and_limit(client, pair):
    a, b = pair
    base = f"{API}/arrangements/{a}/{b}/versions"
    assert client.put(base, json={"name": "x", "doc": doc([b, a])}).status_code == 422
    assert client.put(base, json={"name": "", "doc": doc(pair)}).status_code == 422
    assert client.put(base, json={"name": "y" * 41, "doc": doc(pair)}).status_code == 422
    assert client.get(f"{base}/..%2Fevil").status_code in (400, 404)
    assert client.get(f"{base}/bad.name").status_code == 400
    assert client.get(f"{API}/arrangements/{a}/nope/versions").status_code == 404
    for i in range(50):
        assert client.put(base, json={"name": f"v{i}", "doc": doc(pair)}).status_code == 200
    assert client.put(base, json={"name": "one-too-many", "doc": doc(pair)}).status_code == 409
    assert client.put(base, json={"name": "v3", "doc": doc(pair, 99)}).status_code == 200     # replacing is still allowed


# ---------------------------------------------------------------- resume (#95)
def make_stale(client, job_id="deadjob0000000001", type_="analyze", track_id=None, params=None):
    db = client.app.state.db
    db.insert_job({"job_id": job_id, "type": type_, "params": params or {}, "track_id": track_id, "project_id": "p1"})
    db.execute("UPDATE jobs SET status='running', owner_pid=? WHERE job_id=?", (999999, job_id))
    return job_id


def restart(client):
    """A new backend on the same database: what happens when the app is reopened after a crash."""
    app = create_app(client.settings)
    return TestClient(app, headers={"X-TVR-Token": "testtoken"})


def test_a_job_orphaned_by_a_restart_is_listed_and_can_be_resumed(client, ingested):
    jid = make_stale(client, track_id=ingested, params={"track_id": ingested, "force": False})
    with restart(client) as c2:
        c2.settings = client.settings
        j = c2.get(f"{API}/jobs/{jid}").json()
        assert j["status"] == "failed" and j["error_code"] == "SIDECAR_RESTART"
        assert [x["job_id"] for x in c2.get(f"{API}/interrupted-jobs").json()] == [jid]
        new = c2.post(f"{API}/jobs/{jid}/resume").json()
        assert new["type"] == "analyze" and new["track_id"] == ingested and new["job_id"] != jid
        assert wait_job(c2, new["job_id"])["status"] == "completed"
        assert c2.get(f"{API}/interrupted-jobs").json() == []
        assert c2.post(f"{API}/jobs/{jid}/resume").status_code == 409            # only once


def test_resume_all_and_dismiss(client, ingested):
    a = make_stale(client, "aaaa000000000001", track_id=ingested, params={"track_id": ingested})
    b = make_stale(client, "bbbb000000000002", track_id=ingested, params={"track_id": ingested})
    c = make_stale(client, "cccc000000000003", track_id=ingested, params={"track_id": ingested})
    with restart(client) as c2:
        c2.settings = client.settings
        assert len(c2.get(f"{API}/interrupted-jobs").json()) == 3
        assert c2.post(f"{API}/jobs/{a}/dismiss").json() == {"ok": True}
        assert {j["job_id"] for j in c2.get(f"{API}/interrupted-jobs").json()} == {b, c}
        resumed = c2.post(f"{API}/interrupted-jobs/resume").json()
        assert len(resumed) == 2 and all(wait_job(c2, r["job_id"])["status"] == "completed" for r in resumed)
        assert c2.get(f"{API}/interrupted-jobs").json() == []
        d = make_stale(client, "dddd000000000004", track_id=ingested, params={"track_id": ingested})
    with restart(client) as c3:
        assert c3.post(f"{API}/interrupted-jobs/dismiss").json() == {"dismissed": 1}
        assert c3.get(f"{API}/interrupted-jobs").json() == []
        assert c3.post(f"{API}/jobs/{d}/resume").status_code == 409                # dismissed jobs stay dismissed


def test_resume_rejects_ordinary_failures_and_unknown_jobs(client, ingested):
    job = wait_job(client, client.post(f"{API}/jobs/melody", json={"track_id": ingested}).json()["job_id"])
    assert job["status"] == "failed" and job["error_code"] != "SIDECAR_RESTART"
    assert client.post(f"{API}/jobs/{job['job_id']}/resume").status_code == 409
    assert client.post(f"{API}/jobs/nope/resume").status_code == 404
    assert client.post(f"{API}/jobs/nope/dismiss").status_code == 404


def test_a_live_owner_is_never_marked_interrupted(client, ingested):
    db = client.app.state.db
    db.insert_job({"job_id": "live000000000001", "type": "analyze", "params": {}, "track_id": ingested, "project_id": "p1"})
    db.execute("UPDATE jobs SET status='running', owner_pid=? WHERE job_id=?", (os.getppid(), "live000000000001"))
    with restart(client) as c2:
        assert c2.get(f"{API}/jobs/live000000000001").json()["status"] == "running"
        assert c2.get(f"{API}/interrupted-jobs").json() == []


def test_resumed_scan_and_old_database_migration(client, tmp_path, ingested):
    import sqlite3
    folder = tmp_path / "crate"; folder.mkdir()
    make_track(folder / "x.wav", bpm=128.0)  # different audio from the ingested track, or the scan skips it as a duplicate
    jid = make_stale(client, "scan000000000001", "scan", None, {"path": str(folder), "project_id": "p1", "analyze": False, "recursive": True})
    with restart(client) as c2:
        c2.settings = client.settings
        new = c2.post(f"{API}/jobs/{jid}/resume").json()
        done = wait_job(c2, new["job_id"])
        assert done["status"] == "completed" and len(done["artifacts"]) == 1
    old = tmp_path / "old.sqlite3"
    conn = sqlite3.connect(old)
    conn.executescript("CREATE TABLE jobs (job_id TEXT PRIMARY KEY, type TEXT, status TEXT, progress REAL, message TEXT, error_code TEXT, artifacts TEXT, params TEXT, track_id TEXT, project_id TEXT, created REAL, updated REAL);")
    conn.commit(); conn.close()
    from app.core.db import Database
    cols = {r["name"] for r in Database(old).query("PRAGMA table_info(jobs)")}
    assert {"owner_pid", "resumed_by"} <= cols


# ---------------------------------------------------------------- health (#97)
def run_health(client, deep=False):
    job = wait_job(client, client.post(f"{API}/jobs/health", json={"deep": deep}).json()["job_id"], 120)
    return job, client.get(f"{API}/health").json()


def test_health_check_reports_every_component_and_is_remembered(client):
    assert client.get(f"{API}/health").json() is None
    job, last = run_health(client)
    assert job["status"] == "completed", job
    results = {r["id"]: r for r in last["results"]}
    assert set(results) == {"python", "ffmpeg", "ffprobe", "rubberband", "soundfile", "librosa", "dsp", "demucs", "writable", "disk", "database", "roots"}
    assert all(r["status"] in ("ok", "warn", "fail") and r["detail"] for r in results.values())
    assert results["python"]["status"] == "ok" and results["database"]["status"] == "ok" and results["writable"]["status"] == "ok"
    assert results["demucs"]["status"] == "ok"            # the test settings use a fake demucs command
    assert job["message"].startswith(f"{sum(r['status'] == 'ok' for r in last['results'])} ok")
    assert not [p for p in client.settings.data_dir.iterdir() if p.name.startswith("tvr-health-")]


def test_a_missing_tool_is_a_failed_check_with_a_fix(client, monkeypatch):
    real = shutil.which
    monkeypatch.setattr(shutil, "which", lambda name, *a, **k: None if name in ("ffmpeg", "ffprobe", "rubberband") else real(name, *a, **k))
    job, last = run_health(client)
    assert job["status"] == "completed"
    res = {r["id"]: r for r in last["results"]}
    assert res["ffmpeg"]["status"] == "fail" and "brew install ffmpeg" in res["ffmpeg"]["fix"]
    assert res["ffprobe"]["status"] == "fail"
    assert res["rubberband"]["status"] == "warn" and "brew install rubberband" in res["rubberband"]["fix"]
    assert "failed" in job["message"] and "warning" in job["message"]


def test_low_disk_space_and_unreachable_folders_are_flagged(client, monkeypatch, tmp_path):
    from collections import namedtuple
    Usage = namedtuple("Usage", "total used free")
    monkeypatch.setattr(shutil, "disk_usage", lambda p: Usage(500e9, 499.5e9, 0.5e9))
    client.settings.read_roots = [tmp_path / "gone"]
    _, last = run_health(client)
    res = {r["id"]: r for r in last["results"]}
    assert res["disk"]["status"] == "fail" and "0.5 GB" in res["disk"]["detail"]
    assert res["roots"]["status"] == "warn" and "gone" in res["roots"]["detail"]
    monkeypatch.setattr(shutil, "disk_usage", lambda p: Usage(500e9, 497e9, 3e9))
    _, last = run_health(client)
    assert {r["id"]: r for r in last["results"]}["disk"]["status"] == "warn"


def test_a_crashing_check_becomes_a_failed_result_not_a_failed_job(client, monkeypatch):
    from app.services import dsp
    monkeypatch.setattr(dsp, "rubberband_available", lambda: True)
    monkeypatch.setattr(dsp, "stretch_pitch", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    job, last = run_health(client)
    assert job["status"] == "completed"
    r = {x["id"]: x for x in last["results"]}["rubberband"]
    assert r["status"] == "fail" and "boom" in r["detail"]


def test_deep_check_separates_a_sample(client):
    _, last = run_health(client, deep=True)
    d = {r["id"]: r for r in last["results"]}["demucs"]
    assert d["status"] == "ok" and "separated 6 s of audio" in d["detail"]
    client.settings.demucs_cmd = [sys.executable, "-c", "import sys; sys.exit(2)"]
    _, last = run_health(client, deep=True)
    assert {r["id"]: r for r in last["results"]}["demucs"]["status"] == "fail"
