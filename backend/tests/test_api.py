import os
import time

import soundfile as sf

from tests.conftest import make_track, wait_job

API = "/api/v1"


def test_auth_required(client):
    bare = type(client)(client.app)  # no token header
    assert bare.get(f"{API}/tracks").status_code == 401
    assert client.get(f"{API}/tracks").status_code == 200
    assert client.get("/healthz").status_code == 200


def test_ingest_report_and_path_guard(client, ingested, tmp_path):
    t = client.get(f"{API}/tracks/{ingested}").json()
    assert t["loudness"]["peak_dbfs"] < 0 and t["loudness"]["clipped_samples"] == 0
    assert t["metadata"]["duration_sec"] > 20
    info = sf.info(t["wav_path"])
    assert info.samplerate == 44100 and info.channels == 2 and info.subtype == "PCM_24"
    assert len(t["sha256"]) == 64
    r = client.post(f"{API}/tracks/ingest", json={"path": "/etc/hosts"})
    job = wait_job(client, r.json()["job"]["job_id"])
    assert job["status"] == "failed" and job["error_code"] == "PATH_NOT_ALLOWED"
    assert client.post(f"{API}/tracks/ingest", json={"path": "x", "project_id": "../evil"}).status_code == 400


def test_ingest_rejects_bad_extension(client, tmp_path):
    f = tmp_path / "a.txt"; f.write_text("nope")
    job = wait_job(client, client.post(f"{API}/tracks/ingest", json={"path": str(f)}).json()["job"]["job_id"])
    assert job["status"] == "failed" and job["error_code"] == "UNSUPPORTED_FORMAT"


def test_clipping_detected(client, tmp_path):
    import numpy as np
    p = tmp_path / "clip.wav"
    sf.write(str(p), np.clip(np.random.randn(44100 * 2, 2) * 2, -1, 1).astype("float32"), 44100, subtype="PCM_16")
    r = client.post(f"{API}/tracks/ingest", json={"path": str(p)}).json()
    assert wait_job(client, r["job"]["job_id"])["status"] == "completed"
    assert client.get(f"{API}/tracks/{r['track_id']}").json()["loudness"]["clipping"] is True


def test_analyze_and_overrides(client, ingested):
    job = wait_job(client, client.post(f"{API}/jobs/analyze", json={"track_id": ingested}).json()["job_id"])
    assert job["status"] == "completed", job
    a = client.get(f"{API}/tracks/{ingested}").json()["analysis"]
    assert abs(a["bpm_detected"] - 140) < 1.0 or abs(a["bpm_detected"] - 70) < 0.5
    assert a["key_detected"] and a["chords"]
    # overrides win and survive a forced re-analysis
    p = client.patch(f"{API}/tracks/{ingested}/analysis",
                     json={"bpm_override": 140, "key_override": "Em", "downbeat_override": 0.1,
                           "chords": [{"bar": 1, "symbol": "Em"}, {"bar": 2, "symbol": "C"}]}).json()
    assert (p["bpm"], p["key"], p["camelot"], p["downbeat_sec"]) == (140, "Em", "9A", 0.1)
    assert client.patch(f"{API}/tracks/{ingested}/analysis", json={"bpm_scale": 0.5}).json()["bpm"] == 70
    wait_job(client, client.post(f"{API}/jobs/analyze", json={"track_id": ingested, "force": True}).json()["job_id"])
    a2 = client.get(f"{API}/tracks/{ingested}").json()["analysis"]
    assert a2["key"] == "Em" and a2["bpm_override"] == 140 and [c["symbol"] for c in a2["chords"]] == ["Em", "C"]
    assert client.patch(f"{API}/tracks/{ingested}/analysis", json={"key_override": "H#"}).status_code == 422


def test_separate_cache_hit(client, ingested):
    j1 = wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    assert j1["status"] == "completed" and len(j1["artifacts"]) == 4 and j1["message"] == "done"
    assert all(os.path.exists(a) for a in j1["artifacts"])
    t0 = time.time()
    j2 = wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    assert j2["status"] == "completed" and time.time() - t0 < 0.5  # NFR-02
    assert j2["artifacts"] == j1["artifacts"]
    # the cache hit is visible in the job's last progress message before completion
    assert not [p for p in os.listdir(os.path.dirname(j1["artifacts"][0]) + "/..") if p.endswith(".tmp")]


def test_cancel_cleans_up(client, ingested, monkeypatch):
    client.settings.demucs_cmd += []  # same fake
    monkeypatch.setenv("FAKE_DEMUCS_SLEEP", "5")
    jid = client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"]
    for _ in range(100):
        if client.get(f"{API}/jobs/{jid}").json()["status"] == "running":
            break
        time.sleep(0.05)
    time.sleep(0.5)
    client.post(f"{API}/jobs/{jid}/cancel")
    job = wait_job(client, jid, 20)
    assert job["status"] == "canceled"
    stems_dir = client.settings.projects_root / "p1" / "stems"
    assert list(stems_dir.iterdir()) == []  # FR-05: no partial artifacts


def test_midi_job_and_chord_draft(client, ingested):
    body = {"project_id": "p1", "name": "demo", "spec": {"bpm": 140, "bars": 8, "bass_mode": "drop_anchor_em",
            "include_sidechain_trigger": True, "outputs": ["bass"]}}
    job = wait_job(client, client.post(f"{API}/midi/generate", json=body).json()["job_id"])
    assert job["status"] == "completed" and len(job["artifacts"]) == 2
    assert all(open(a, "rb").read(4) == b"MThd" for a in job["artifacts"])
    bad = {**body, "spec": {**body["spec"], "outputs": ["chords"]}}
    assert wait_job(client, client.post(f"{API}/midi/generate", json=bad).json()["job_id"])["status"] == "failed"


def test_compat_endpoint(client, ingested, tmp_path):
    other = make_track(tmp_path / "b.wav", bpm=70)
    r = client.post(f"{API}/tracks/ingest", json={"path": str(other), "project_id": "p1"}).json()
    wait_job(client, r["job"]["job_id"])
    assert client.post(f"{API}/compat", json={"track_a": ingested, "track_b": r["track_id"]}).status_code == 409
    for tid, bpm, key in ((ingested, 140, "G"), (r["track_id"], 70, "Em")):
        client.patch(f"{API}/tracks/{tid}/analysis", json={"bpm_override": bpm, "key_override": key})
    res = client.post(f"{API}/compat", json={"track_a": ingested, "track_b": r["track_id"]}).json()
    assert res["compatible"] and res["tempo_ratio_b"] == 2.0


def test_websocket_progress(client, ingested):
    with client.websocket_connect(f"{API}/ws/jobs?token=testtoken") as ws:
        jid = client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"]
        seen = []
        while True:
            ev = ws.receive_json()
            if ev["job_id"] == jid:
                seen.append(ev["status"])
                if ev["status"] == "completed":
                    break
    assert "running" in seen and seen[-1] == "completed"


def test_websocket_rejects_bad_token(client):
    import pytest
    from starlette.websockets import WebSocketDisconnect
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"{API}/ws/jobs?token=nope"):
            pass


def _timeline(a, b):
    return {"project_id": "p1", "target_bpm": 140, "vocal_cleanup": "light", "tracks": [
        {"track_id": a, "regions": [{"start_bar": 1, "length_bars": 4}],
         "stems": {"vocals": {"mute": True}}},
        {"track_id": b, "regions": [{"start_bar": 3, "length_bars": 4, "source_offset_bars": 1}],
         "stems": {"drums": {"gain_db": -6, "envelope": [[3, -20], [5, 0]]}}},
    ], "markers": [{"bar": 3, "label": "Em swap", "type": "swap"}]}


def test_render_preview_and_bundle(client, ingested, tmp_path):
    other = make_track(tmp_path / "b.wav", bpm=140)
    r = client.post(f"{API}/tracks/ingest", json={"path": str(other), "project_id": "p1"}).json()
    wait_job(client, r["job"]["job_id"])
    b = r["track_id"]
    for t in (ingested, b):
        wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": t}).json()["job_id"])
        client.patch(f"{API}/tracks/{t}/analysis", json={"bpm_override": 140, "downbeat_override": 0.0})
    # vocal_cleanup uses ffmpeg only; ratio == 1 so no rubberband needed
    prev = wait_job(client, client.post(f"{API}/jobs/render", json={"timeline": _timeline(ingested, b), "mode": "preview"}).json()["job_id"])
    assert prev["status"] == "completed", prev
    info = sf.info(prev["artifacts"][0])
    assert abs(info.duration - 6 * 240 / 140) < 0.5
    bundle = wait_job(client, client.post(f"{API}/jobs/render", json={"timeline": _timeline(ingested, b), "mode": "bundle"}).json()["job_id"])
    assert bundle["status"] == "completed", bundle
    names = {os.path.relpath(p, os.path.commonpath(bundle["artifacts"])) for p in bundle["artifacts"]}
    assert "project.json" in names and "preview.wav" in names and f"stems/{b}_drums.wav" in names
    assert sum(n.startswith("stems/") for n in names) == 8
    # source stems are untouched (non-destructive)
    t = client.get(f"{API}/tracks/{ingested}").json()
    assert sf.info(t["wav_path"]).duration > 20


def test_render_requires_stems(client, ingested):
    tl = {"project_id": "p1", "tracks": [{"track_id": ingested, "regions": [{"length_bars": 2}]}]}
    client.patch(f"{API}/tracks/{ingested}/analysis", json={"bpm_override": 140})
    job = wait_job(client, client.post(f"{API}/jobs/render", json={"timeline": tl}).json()["job_id"])
    assert job["status"] == "failed" and job["error_code"] == "STEMS_MISSING"


import pytest
from app.services import dsp


@pytest.mark.skipif(not dsp.rubberband_available(), reason="rubberband CLI not installed (brew install rubberband)")
def test_render_with_stretch_and_pitch(client, ingested):
    wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    client.patch(f"{API}/tracks/{ingested}/analysis", json={"bpm_override": 140, "downbeat_override": 0.0})
    tl = {"project_id": "p1", "target_bpm": 128, "tracks": [
        {"track_id": ingested, "key_shift_semitones": 2, "regions": [{"length_bars": 4}]}]}
    job = wait_job(client, client.post(f"{API}/jobs/render", json={"timeline": tl}).json()["job_id"], 180)
    assert job["status"] == "completed", job
    assert abs(sf.info(job["artifacts"][0]).duration - 4 * 240 / 128) < 0.5


def test_render_reports_missing_rubberband(client, ingested, monkeypatch):
    monkeypatch.setattr(dsp, "rubberband_available", lambda: False)
    wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    client.patch(f"{API}/tracks/{ingested}/analysis", json={"bpm_override": 140})
    tl = {"project_id": "p1", "target_bpm": 128, "tracks": [{"track_id": ingested, "regions": [{"length_bars": 2}]}]}
    job = wait_job(client, client.post(f"{API}/jobs/render", json={"timeline": tl}).json()["job_id"])
    assert job["status"] == "failed" and job["error_code"] == "RUBBERBAND_MISSING"


def test_waveform_files_and_jobs(client, ingested):
    w = client.get(f"{API}/tracks/{ingested}/waveform?bins=500").json()
    assert len(w["peaks"]) == 500 and w["duration"] > 20 and w["peaks"][0][0] <= w["peaks"][0][1]
    t = client.get(f"{API}/tracks/{ingested}").json()
    bare = type(client)(client.app)
    assert bare.get(f"{API}/files", params={"path": t["wav_path"]}).status_code == 401
    assert bare.get(f"{API}/files", params={"path": t["wav_path"], "token": "testtoken"}).status_code == 200
    assert client.get(f"{API}/files", params={"path": "/etc/hosts"}).status_code == 403
    assert any(j["type"] == "ingest" for j in client.get(f"{API}/jobs").json())


def test_scan_indexes_folder_and_skips_known(client, tmp_path):
    folder = tmp_path / "crate"
    (folder / "sub").mkdir(parents=True)
    make_track(folder / "a.wav", bpm=140.0)
    make_track(folder / "sub" / "b.wav", bpm=128.0)
    (folder / "notes.txt").write_text("ignore me")
    (folder / ".hidden.wav").write_bytes(b"")
    r = client.post(f"{API}/library/scan", json={"path": str(folder), "project_id": "lib"})
    assert r.status_code == 202, r.text
    job = wait_job(client, r.json()["job_id"])
    assert job["status"] == "completed", job
    assert len(job["artifacts"]) == 2
    rows = client.get(f"{API}/library", params={"project_id": "lib"}).json()
    assert len(rows) == 2 and all(row["analysis"]["bpm"] for row in rows)
    # rescan: nothing new
    job2 = wait_job(client, client.post(f"{API}/library/scan", json={"path": str(folder), "project_id": "lib"}).json()["job_id"])
    assert job2["status"] == "completed" and job2["artifacts"] == []
    assert len(client.get(f"{API}/library", params={"project_id": "lib"}).json()) == 2


def test_scan_path_guard(client, tmp_path):
    job = wait_job(client, client.post(f"{API}/library/scan", json={"path": "/etc"}).json()["job_id"])
    assert job["status"] == "failed" and job["error_code"] == "PATH_NOT_ALLOWED"


def test_library_filters_and_compat(client, tmp_path):
    ids = {}
    for name, bpm in (("fast", 140.0), ("slow", 120.0)):
        f = make_track(tmp_path / f"{name}.wav", bpm=bpm)
        r = client.post(f"{API}/tracks/ingest", json={"path": str(f), "project_id": "q"}).json()
        wait_job(client, r["job"]["job_id"])
        ids[name] = r["track_id"]
        client.patch(f"{API}/tracks/{r['track_id']}/analysis", json={"bpm_override": bpm, "key_override": "Em"})
    got = lambda **p: [t["track_id"] for t in client.get(f"{API}/library", params=p).json()]
    assert got(bpm_min=135, bpm_max=145) == [ids["fast"]]
    assert set(got(key="Em")) == set(ids.values()) and set(got(camelot="9A")) == set(ids.values())
    assert got(key="G") == []
    client.patch(f"{API}/tracks/{ids['slow']}/analysis", json={"bpm_override": 70})
    assert got(bpm_min=135, bpm_max=145) == [ids["fast"]]
    assert set(got(bpm_min=135, bpm_max=145, fold_bpm="true")) == set(ids.values())
    best = client.get(f"{API}/library", params={"compatible_with": ids["fast"]}).json()
    assert [t["track_id"] for t in best] == [ids["slow"]] and best[0]["compat"]["compatible"]
    assert client.get(f"{API}/library", params={"compatible_with": "nope"}).status_code == 404


def test_scan_summary_and_failures(client, tmp_path):
    folder = tmp_path / "crate"
    folder.mkdir()
    make_track(folder / "ok.wav")
    (folder / "broken.mp3").write_bytes(b"not audio")
    job = wait_job(client, client.post(f"{API}/library/scan", json={"path": str(folder), "analyze": False}).json()["job_id"])
    assert job["status"] == "completed" and len(job["artifacts"]) == 1
    assert job["message"] == "indexed 1, already known 0, failed 1 (broken.mp3)"


def test_scan_detects_moved_and_duplicate_files(client, tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir(); b.mkdir()
    song = make_track(a / "song.wav")
    scan = lambda d: wait_job(client, client.post(f"{API}/library/scan", json={"path": str(d), "analyze": False}).json()["job_id"])
    first = scan(a)
    (tid,) = first["artifacts"]
    song.rename(b / "renamed.wav")  # moved + renamed: same audio
    second = scan(b)
    assert second["artifacts"] == [] and "moved 1" in second["message"]
    assert len(client.get(f"{API}/library").json()) == 1
    assert client.get(f"{API}/tracks/{tid}").json()["source_path"] == str(b / "renamed.wav")
    raws = list((client.settings.projects_root / "default" / "raw").glob("*.wav"))
    assert len(raws) == 1  # the duplicate's normalized copy was discarded
    import shutil
    shutil.copy(b / "renamed.wav", a / "copy.wav")  # a true copy: original still exists
    third = scan(a)
    assert third["artifacts"] == [] and "already known 1" in third["message"]
    assert len(client.get(f"{API}/library").json()) == 1


def test_startup_sweeps_orphans_only_when_idle(settings):
    from app.main import create_app
    stems = settings.projects_root / "p1" / "stems"
    raw = settings.projects_root / "p1" / "raw"
    (stems / "abc.tmp" / "run").mkdir(parents=True)
    (stems / "keep").mkdir()
    raw.mkdir(parents=True)
    (raw / ".t1.part.wav").write_bytes(b"x")
    (raw / "t1.wav").write_bytes(b"x")
    create_app(settings)
    assert not (stems / "abc.tmp").exists() and not (raw / ".t1.part.wav").exists()
    assert (stems / "keep").exists() and (raw / "t1.wav").exists()
