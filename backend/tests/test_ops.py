"""Cue points, storage cleanup, backup / restore, update check, benchmark."""
import json
import os
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.services import updates
from tests.conftest import HERE, make_track, wait_job
import sys

API = "/api/v1"
DAY = 86400


# ---------------------------------------------------------------- cues
def test_cues_are_stored_sorted_and_survive_reanalysis(client, ingested):
    r = client.patch(f"{API}/tracks/{ingested}/analysis", json={"cues": [
        {"sec": 12.5, "label": "drop"}, {"sec": 1.0, "label": "intro"}]})
    assert r.status_code == 200 and [c["label"] for c in r.json()["cues"]] == ["intro", "drop"]
    wait_job(client, client.post(f"{API}/jobs/analyze", json={"track_id": ingested, "force": True}).json()["job_id"])
    assert [c["sec"] for c in client.get(f"{API}/tracks/{ingested}").json()["analysis"]["cues"]] == [1.0, 12.5]
    assert client.patch(f"{API}/tracks/{ingested}/analysis", json={"cues": []}).json()["cues"] == []


def test_cue_validation(client, ingested):
    bad = [{"cues": [{"sec": -1, "label": "x"}]}, {"cues": [{"sec": 1, "label": "x" * 41}]},
           {"cues": [{"sec": i, "label": "c"} for i in range(65)]}]
    for body in bad:
        assert client.patch(f"{API}/tracks/{ingested}/analysis", json=body).status_code == 422


# ---------------------------------------------------------------- storage
def _age(path: Path, days: float):
    t = time.time() - days * DAY
    os.utime(path, (t, t))


def test_usage_breaks_down_by_project(client, ingested):
    wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    u = client.get(f"{API}/storage").json()
    (p,) = u["projects"]
    assert p["project_id"] == "p1" and p["raw"] > 0 and p["stems"] > p["raw"] and p["midi"] == 0
    assert u["projects_total"] == p["total"] and u["total"] >= u["projects_total"] and u["database"] > 0


def test_cleanup_dry_run_then_real(client, ingested):
    wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    renders = client.settings.projects_root / "p1" / "renders"
    (renders / "_stretch").mkdir(parents=True, exist_ok=True)
    old, new = renders / "_stretch" / "old.wav", renders / "_stretch" / "new.wav"
    old.write_bytes(b"x" * 1000); new.write_bytes(b"y" * 500); _age(old, 40)
    prev_old, prev_new = renders / "a_preview.wav", renders / "b_preview.wav"
    prev_old.write_bytes(b"z" * 2000); prev_new.write_bytes(b"z" * 10); _age(prev_old, 60)
    bundle = renders / "bundle_x"; bundle.mkdir(); (bundle / "f.wav").write_bytes(b"b" * 300); _age(bundle, 90)
    req = {"kinds": ["stretch_cache", "old_previews"], "older_than_days": 30}
    dry = client.post(f"{API}/storage/cleanup", json=req).json()
    assert dry["dry_run"] and dry["count"] == 2 and dry["freed_bytes"] == 3000
    assert old.exists() and prev_old.exists()  # dry run deletes nothing
    done = client.post(f"{API}/storage/cleanup", json={**req, "dry_run": False}).json()
    assert done["freed_bytes"] == 3000
    assert not old.exists() and not prev_old.exists()
    assert new.exists() and prev_new.exists() and bundle.exists()  # recent files and un-selected kinds are kept


def test_cleanup_never_touches_raw_or_referenced_stems(client, ingested):
    wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    proj = client.settings.projects_root / "p1"
    stems_root = proj / "stems"
    referenced = next(d for d in stems_root.iterdir())
    orphan = stems_root / "deadbeefdeadbeef"; orphan.mkdir(); (orphan / "drums.wav").write_bytes(b"o" * 100)
    for p in (orphan, referenced):
        _age(p, 100)
    r = client.post(f"{API}/storage/cleanup", json={"kinds": ["orphan_stems"], "older_than_days": 0, "dry_run": False}).json()
    assert [i["path"] for i in r["items"]] == ["p1/stems/deadbeefdeadbeef"]
    assert referenced.exists() and not orphan.exists()
    assert list((proj / "raw").glob("*.wav"))  # raw audio is never a cleanup target


def test_cleanup_prunes_cache_rows_for_deleted_stems(client, ingested):
    import shutil
    wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    shutil.rmtree(next((client.settings.projects_root / "p1" / "stems").iterdir()))
    client.post(f"{API}/storage/cleanup", json={"kinds": ["stretch_cache"], "dry_run": False})
    assert client.app.state.db.query("SELECT 1 FROM cache WHERE kind='stems'") == []


def test_cleanup_validation_and_busy_guard(client, ingested, monkeypatch):
    assert client.post(f"{API}/storage/cleanup", json={"kinds": []}).status_code == 422
    assert client.post(f"{API}/storage/cleanup", json={"kinds": ["raw"]}).status_code == 422
    monkeypatch.setattr(client.app.state.db, "has_active_jobs", lambda: True)
    assert client.post(f"{API}/storage/cleanup", json={"kinds": ["stretch_cache"], "dry_run": False}).status_code == 409
    assert client.post(f"{API}/storage/cleanup", json={"kinds": ["stretch_cache"]}).status_code == 200  # dry run is fine


# ---------------------------------------------------------------- backup / restore
def _fresh_client(tmp_path, name):
    s = Settings(projects_root=tmp_path / name / "projects", data_dir=tmp_path / name / "data",
                 read_roots=[tmp_path], token="testtoken", demucs_cmd=[sys.executable, str(HERE / "fake_demucs.py")])
    s.ensure_dirs()
    return s


def test_backup_and_restore_onto_a_fresh_machine(client, ingested, tmp_path):
    client.patch(f"{API}/tracks/{ingested}/analysis", json={"bpm_override": 140, "key_override": "Em", "cues": [{"sec": 2, "label": "drop"}]})
    a = client.get(f"{API}/tracks/{ingested}").json()
    tl = {"project_id": "p1", "target_bpm": 141, "tracks": [{"track_id": ingested, "regions": [{"length_bars": 4}]}] * 2}
    arr = client.settings.projects_root / "p1" / "arrangements"; arr.mkdir()
    (arr / f"{ingested}__{ingested}.json").write_text(json.dumps({"ids": [ingested, ingested], "timeline": tl}))
    (client.settings.projects_root / "p1" / "midi").mkdir(exist_ok=True)
    (client.settings.projects_root / "p1" / "midi" / "hook.mid").write_bytes(b"MThd")
    dest = tmp_path / "backups" / "lib.zip"
    job = wait_job(client, client.post(f"{API}/backup", json={"path": str(dest)}).json()["job_id"])
    assert job["status"] == "completed", job
    assert dest.is_file() and job["artifacts"] == [str(dest)] and "1 tracks" in job["message"]
    names = zipfile.ZipFile(dest).namelist()
    assert "manifest.json" in names and "library.sqlite3" in names
    assert f"projects/p1/arrangements/{ingested}__{ingested}.json" in names and "projects/p1/midi/hook.mid" in names
    assert not any("/raw/" in n or "/stems/" in n for n in names)  # audio excluded by default

    other = _fresh_client(tmp_path, "other")
    with TestClient(create_app(other), headers={"X-TVR-Token": "testtoken"}) as c2:
        c2.settings = other
        assert c2.get(f"{API}/tracks").json() == []
        job = wait_job(c2, c2.post(f"{API}/restore", json={"path": str(dest)}).json()["job_id"])
        assert job["status"] == "completed", job
        assert "restored 1 tracks, rebuilt audio for 1" in job["message"]  # source file still exists
        t = c2.get(f"{API}/tracks/{ingested}").json()
        assert t["analysis"]["bpm"] == 140 and t["analysis"]["key"] == "Em" and t["analysis"]["cues"][0]["label"] == "drop"
        assert t["wav_path"].startswith(str(other.projects_root)) and Path(t["wav_path"]).is_file()
        assert sf.info(t["wav_path"]).samplerate == 44100
        assert c2.get(f"{API}/arrangements/{ingested}/{ingested}").json()["timeline"]["target_bpm"] == 141
        assert (other.projects_root / "p1" / "midi" / "hook.mid").read_bytes() == b"MThd"
        # restore is repeatable and leaves one copy of everything
        wait_job(c2, c2.post(f"{API}/restore", json={"path": str(dest)}).json()["job_id"])
        assert len(c2.get(f"{API}/tracks").json()) == 1


def test_backup_with_audio_restores_stems_and_cache(client, ingested, tmp_path):
    wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
    dest = tmp_path / "full.zip"
    wait_job(client, client.post(f"{API}/backup", json={"path": str(dest), "include_audio": True}).json()["job_id"])
    names = zipfile.ZipFile(dest).namelist()
    assert any("/raw/" in n for n in names) and sum(n.endswith("drums.wav") for n in names) == 1
    other = _fresh_client(tmp_path, "other2")
    (tmp_path / "song.wav").unlink()  # the original is gone: only the backup has the audio
    with TestClient(create_app(other), headers={"X-TVR-Token": "testtoken"}) as c2:
        job = wait_job(c2, c2.post(f"{API}/restore", json={"path": str(dest)}).json()["job_id"])
        assert job["status"] == "completed" and "rebuilt" not in job["message"] and "without audio" not in job["message"]
        other.demucs_cmd = [sys.executable, "-c", "import sys; sys.exit(3)"]  # separation would fail if it actually ran
        sep = wait_job(c2, c2.post(f"{API}/jobs/separate", json={"track_id": ingested}).json()["job_id"])
        assert sep["status"] == "completed", sep  # served from the restored cache
        assert len(sep["artifacts"]) == 4 and all(Path(p).is_file() for p in sep["artifacts"])
        assert next(iter((other.projects_root / "p1" / "stems").iterdir())).is_dir()


def test_restore_reports_audio_that_cannot_be_rebuilt(client, ingested, tmp_path):
    dest = tmp_path / "lib.zip"
    wait_job(client, client.post(f"{API}/backup", json={"path": str(dest)}).json()["job_id"])
    (tmp_path / "song.wav").unlink()
    other = _fresh_client(tmp_path, "other3")
    with TestClient(create_app(other), headers={"X-TVR-Token": "testtoken"}) as c2:
        job = wait_job(c2, c2.post(f"{API}/restore", json={"path": str(dest)}).json()["job_id"])
        assert job["status"] == "completed" and "1 without audio" in job["message"]


def test_restore_rejects_unsafe_and_foreign_archives(client, tmp_path):
    def zipped(name, members):
        p = tmp_path / name
        with zipfile.ZipFile(p, "w") as z:
            for n, data in members.items():
                z.writestr(n, data)
        return p
    manifest = json.dumps({"format": 1, "projects_root": "/x"})
    cases = {
        "slip.zip": ({"manifest.json": manifest, "projects/../../evil.txt": "x"}, "BACKUP_UNSAFE"),
        "abs.zip": ({"manifest.json": manifest, "/etc/evil": "x"}, "BACKUP_UNSAFE"),
        "top.zip": ({"manifest.json": manifest, "stuff/evil": "x"}, "BACKUP_UNSAFE"),
        "nomanifest.zip": ({"projects/p/project.json": "{}"}, "BACKUP_INVALID"),
        "future.zip": ({"manifest.json": json.dumps({"format": 99})}, "BACKUP_UNSUPPORTED"),
    }
    for name, (members, code) in cases.items():
        job = wait_job(client, client.post(f"{API}/restore", json={"path": str(zipped(name, members))}).json()["job_id"])
        assert job["status"] == "failed" and job["error_code"] == code, (name, job)
    assert not (tmp_path / "evil.txt").exists() and not Path("/etc/evil").exists()
    notzip = tmp_path / "x.zip"; notzip.write_text("nope")
    assert wait_job(client, client.post(f"{API}/restore", json={"path": str(notzip)}).json()["job_id"])["error_code"] == "BACKUP_INVALID"
    assert wait_job(client, client.post(f"{API}/restore", json={"path": "/etc/hosts"}).json()["job_id"])["error_code"] == "PATH_NOT_ALLOWED"
    assert wait_job(client, client.post(f"{API}/backup", json={"path": "/etc/x.zip"}).json()["job_id"])["error_code"] == "PATH_NOT_ALLOWED"


# ---------------------------------------------------------------- updates
class Feed(BaseHTTPRequestHandler):
    body = b"{}"
    status = 200

    def do_GET(self):  # noqa: N802
        self.send_response(Feed.status)
        self.end_headers()
        self.wfile.write(Feed.body)

    def log_message(self, *a):
        pass


@pytest.fixture
def feed():
    srv = HTTPServer(("127.0.0.1", 0), Feed)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}/feed.json"
    srv.shutdown()


def test_version_comparison():
    assert updates.version_tuple("v1.10.0") > updates.version_tuple("1.9.9")
    assert updates.version_tuple("2.0") > updates.version_tuple("1.99.99")
    assert updates.version_tuple("1.2.3-beta") == (1, 2, 3)
    with pytest.raises(ValueError):
        updates.version_tuple("latest")


def test_update_check_reports_newer_version(feed):
    Feed.body = json.dumps({"version": "0.3.0", "url": "https://example.com/dl", "notes": "Faster stems"}).encode()
    r = updates.check(feed, "0.1.0")
    assert r["available"] and r["latest"] == "0.3.0" and r["url"] == "https://example.com/dl" and r["notes"] == "Faster stems"
    same = updates.check(feed, "0.3.0")
    assert not same["available"] and same["url"] is None and same["notes"] == ""


def test_update_check_failures(feed):
    for body, code in ((b"not json", "UPDATE_FEED_INVALID"), (b'{"nope": 1}', "UPDATE_FEED_INVALID"),
                       (b'{"version": "banana"}', "UPDATE_FEED_INVALID"),
                       (json.dumps({"version": "9.0.0", "url": "javascript:alert(1)"}).encode(), "UPDATE_FEED_INVALID"),
                       (b"x" * 70000, "UPDATE_FEED_INVALID")):
        Feed.body = body
        with pytest.raises(updates.UpdateError) as e:
            updates.check(feed, "0.1.0")
        assert e.value.code == code, body[:30]
    with pytest.raises(updates.UpdateError) as e:
        updates.check("http://127.0.0.1:1/none", "0.1.0", timeout=1)
    assert e.value.code == "UPDATE_FEED_UNREACHABLE"
    with pytest.raises(updates.UpdateError):
        updates.check("file:///etc/passwd", "0.1.0")


def test_update_endpoint_and_setting(client, feed):
    assert client.get(f"{API}/updates/check").status_code == 409  # no feed configured
    assert client.put(f"{API}/settings", json={"update_feed_url": "ftp://x"}).status_code == 422
    assert client.put(f"{API}/settings", json={"update_feed_url": feed}).json()["update_feed_url"] == feed
    Feed.body = json.dumps({"version": "0.2.0"}).encode()
    r = client.get(f"{API}/updates/check", params={"current": "0.1.0"}).json()
    assert r["available"] and r["latest"] == "0.2.0"
    assert not client.get(f"{API}/updates/check", params={"current": "0.2.0"}).json()["available"]
    Feed.body = b"garbage"
    assert client.get(f"{API}/updates/check").status_code == 422
    client.put(f"{API}/settings", json={"update_feed_url": ""})
    assert client.get(f"{API}/updates/check").status_code == 409


# ---------------------------------------------------------------- benchmark
def test_benchmark_records_speed_and_cleans_up(client):
    assert client.get(f"{API}/benchmark").json() is None
    job = wait_job(client, client.post(f"{API}/jobs/benchmark").json()["job_id"], 60)
    assert job["status"] == "completed", job
    assert "x real time" in job["message"] and "4-minute track" in job["message"]
    r = client.get(f"{API}/benchmark").json()
    assert r["model"] == "htdemucs" and r["audio_sec"] == 20 and r["speed"] > 0 and r["wall_sec"] > 0
    assert not [p for p in client.settings.data_dir.iterdir() if p.name.startswith("tvr-bench-")]
    client.put(f"{API}/settings", json={"stem_model": "mdx_extra"})
    assert client.get(f"{API}/benchmark").json() is None  # results are per model + device


def test_benchmark_failure_is_reported(client):
    client.settings.demucs_cmd = [sys.executable, "-c", "import sys; sys.exit(3)"]
    job = wait_job(client, client.post(f"{API}/jobs/benchmark").json()["job_id"], 60)
    assert job["status"] == "failed" and job["error_code"] == "SEPARATION_FAILED"
    assert not [p for p in client.settings.data_dir.iterdir() if p.name.startswith("tvr-bench-")]
