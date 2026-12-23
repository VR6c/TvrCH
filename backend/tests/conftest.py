import sys
import time
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

HERE = Path(__file__).parent


def make_track(path: Path, bpm=140.0, secs=24.0, sr=44100, chord=(52, 55, 59), lead_in=0.0):
    """Kick on every beat (accented on the bar) + a held Em pad."""
    t = np.arange(int(secs * sr)) / sr
    y = np.zeros_like(t)
    beat = 60 / bpm
    for i in range(int((secs - lead_in) / beat)):
        s = int((lead_in + i * beat) * sr)
        n = int(0.12 * sr)
        k = np.arange(n) / sr
        amp = 0.6 if i % 4 == 0 else 0.4
        y[s:s + n] += amp * np.sin(2 * np.pi * (110 * np.exp(-k * 25)) * k) * np.exp(-k * 18)
    for m in chord:
        y += 0.08 * np.sin(2 * np.pi * 440 * 2 ** ((m - 69) / 12) * t)
    stereo = np.stack([y, y], axis=1).astype("float32")
    sf.write(str(path), stereo, sr, subtype="PCM_16")
    return path


@pytest.fixture
def settings(tmp_path):
    s = Settings(
        projects_root=tmp_path / "projects", data_dir=tmp_path / "data", read_roots=[tmp_path],
        token="testtoken", demucs_cmd=[sys.executable, str(HERE / "fake_demucs.py")],
    )
    s.ensure_dirs()
    return s


@pytest.fixture
def client(settings):
    app = create_app(settings)
    with TestClient(app, headers={"X-TVR-Token": "testtoken"}) as c:
        c.settings = settings
        yield c


@pytest.fixture
def wav(tmp_path):
    return make_track(tmp_path / "song.wav")


def wait_job(client, job_id, timeout=120):
    end = time.time() + timeout
    while time.time() < end:
        j = client.get(f"/api/v1/jobs/{job_id}").json()
        if j["status"] in ("completed", "failed", "canceled"):
            return j
        time.sleep(0.05)
    raise TimeoutError(job_id)


@pytest.fixture
def ingested(client, wav):
    r = client.post("/api/v1/tracks/ingest", json={"path": str(wav), "project_id": "p1"})
    assert r.status_code == 202, r.text
    job = wait_job(client, r.json()["job"]["job_id"])
    assert job["status"] == "completed", job
    return r.json()["track_id"]
