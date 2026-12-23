"""Export formats, vocal denoise, third-track layer."""
import json
import os

import numpy as np
import pytest
import soundfile as sf

from app.services import dsp
from tests.conftest import make_track, wait_job

API = "/api/v1"
SR = 44100


@pytest.fixture
def trio(client, ingested, tmp_path):
    ids = [ingested]
    for name, bpm in (("b", 140.0), ("c", 140.0)):
        r = client.post(f"{API}/tracks/ingest", json={"path": str(make_track(tmp_path / f"{name}.wav", bpm=bpm)), "project_id": "p1"}).json()
        wait_job(client, r["job"]["job_id"])
        ids.append(r["track_id"])
    for t in ids:
        wait_job(client, client.post(f"{API}/jobs/separate", json={"track_id": t}).json()["job_id"])
        client.patch(f"{API}/tracks/{t}/analysis", json={"bpm_override": 140, "downbeat_override": 0.0})
    return ids


def _tl(ids, **extra):
    return {"project_id": "p1", "target_bpm": 140, "tracks": [
        {"track_id": t, "regions": [{"start_bar": 1, "length_bars": 2}]} for t in ids], "markers": [], **extra}


def _render(client, tl, mode="preview", fmt=None):
    body = {"timeline": tl, "mode": mode, **({"format": fmt} if fmt else {})}
    job = wait_job(client, client.post(f"{API}/jobs/render", json=body).json()["job_id"])
    assert job["status"] == "completed", job
    return job


# ---------------------------------------------------------------- export formats
@pytest.mark.parametrize("fmt,ext,check", [
    ("wav24", ".wav", lambda i: i.subtype == "PCM_24"),
    ("wav16", ".wav", lambda i: i.subtype == "PCM_16"),
    ("flac", ".flac", lambda i: i.format == "FLAC" and i.subtype == "PCM_24"),
    ("mp3", ".mp3", lambda i: i.format == "MP3"),
    ("aac", ".m4a", None),
])
def test_preview_formats(client, trio, fmt, ext, check):
    job = _render(client, _tl(trio[:2]), "preview", fmt)
    (path,) = job["artifacts"]
    assert path.endswith(f"_preview{ext}") and os.path.getsize(path) > 10_000
    if check:
        info = sf.info(path)
        assert check(info) and info.samplerate == SR and abs(info.duration - 2 * 240 / 140) < 0.3
    assert not [f for f in os.listdir(os.path.dirname(path)) if f.startswith(".")]  # no temp files left behind


def test_default_format_is_unchanged_24bit_wav(client, trio):
    (path,) = _render(client, _tl(trio[:2]))["artifacts"]
    assert path.endswith("_preview.wav") and sf.info(path).subtype == "PCM_24"


def test_bundle_in_flac_converts_stems_preview_and_kit(client, trio):
    job = _render(client, _tl(trio[:2]), "bundle", "flac")
    root = os.path.commonpath(job["artifacts"])
    rel = {os.path.relpath(p, root) for p in job["artifacts"]}
    assert "preview.flac" in rel and f"stems/{trio[0]}_drums.flac" in rel and not any(r.endswith(".wav") for r in rel)
    assert json.load(open(f"{root}/project.json"))["audio_format"] == "flac"
    csv = open(f"{root}/fl_template/arrangement.csv").read()
    assert f"../stems/{trio[0]}_drums.flac" in csv
    assert "../preview.flac" in open(f"{root}/fl_template/README.md").read()


def test_wav16_is_dithered_not_truncated(tmp_path):
    t = np.arange(SR) / SR
    quiet = (0.00002 * np.sin(2 * np.pi * 440 * t)).astype("float32")  # well under 1 LSB of 16-bit
    dsp.write_audio(tmp_path / "q", np.stack([quiet, quiet], axis=1), SR, "wav16", lambda p: None)
    out, _ = sf.read(str(tmp_path / "q.wav"), dtype="int16")
    assert np.abs(out).max() >= 1  # triangular dither keeps sub-LSB detail alive instead of rounding to silence


def test_unknown_format_is_rejected(client, trio):
    r = client.post(f"{API}/jobs/render", json={"timeline": _tl(trio[:2]), "format": "ogg"})
    assert r.status_code == 422


# ---------------------------------------------------------------- denoise
def test_denoise_lowers_a_steady_noise_floor(tmp_path):
    rng = np.random.default_rng(3)
    n = SR * 6
    t = np.arange(n) / SR
    voice = np.where((t > 1) & (t < 2) | (t > 4) & (t < 5), 0.4 * np.sin(2 * np.pi * 330 * t), 0)
    x = (voice + 0.03 * rng.standard_normal(n)).astype("float32")
    src, dst = tmp_path / "in.wav", tmp_path / "out.wav"
    sf.write(str(src), np.stack([x, x], axis=1), SR, subtype="PCM_24")
    dsp.apply_vocal_cleanup(src, dst, "denoise", lambda p: None)
    y, _ = sf.read(str(dst), dtype="float32")
    gap = slice(int(2.5 * SR), int(3.8 * SR))
    sung = slice(int(1.2 * SR), int(1.8 * SR))
    rms = lambda a: float(np.sqrt(np.mean(a ** 2)))
    assert rms(y[gap]) < 0.35 * rms(x[gap])     # more than 9 dB quieter between phrases
    assert rms(y[sung]) > 0.7 * rms(x[sung])    # the voice survives


def test_denoise_preset_is_accepted_everywhere(client, trio):
    job = wait_job(client, client.post(f"{API}/jobs/cleanup-preview", json={"track_id": trio[0], "preset": "denoise"}).json()["job_id"])
    assert job["status"] == "completed", job
    _render(client, _tl(trio[:2], vocal_cleanup="denoise"))


# ---------------------------------------------------------------- third-track layer
def test_layer_adds_one_stem_of_a_third_track(client, trio):
    a, b, c = trio
    tl = _tl(trio)
    tl["tracks"][2]["only_stem"] = "drums"
    tl["tracks"][2]["regions"] = [{"start_bar": 2, "length_bars": 1}]
    job = _render(client, tl, "bundle")
    root = os.path.commonpath(job["artifacts"])
    stems = sorted(os.listdir(f"{root}/stems"))
    assert stems.count(f"{c}_drums.wav") == 1 and sum(s.startswith(c) for s in stems) == 1  # only the layered stem
    assert sum(s.startswith(a) for s in stems) == 4 and sum(s.startswith(b) for s in stems) == 4
    layer = sf.read(f"{root}/stems/{c}_drums.wav")[0]
    bar = int(240 / 140 * SR)
    assert np.abs(layer[:bar - 2000]).max() == 0 and np.abs(layer[bar + 2000:2 * bar - 2000]).max() > 0.01
    rows = open(f"{root}/fl_template/arrangement.csv").read().strip().splitlines()
    assert len(rows) == 1 + 4 + 4 + 1 and sum(r.split(",")[0] == c for r in rows) == 1


def test_layer_is_unaffected_by_the_a_to_b_swap(client, trio):
    a, b, c = trio
    tl = _tl(trio, markers=[{"bar": 2, "label": "swap", "type": "swap", "preset": "cut"}])
    tl["tracks"][2]["only_stem"] = "drums"
    job = _render(client, tl, "bundle")
    root = os.path.commonpath(job["artifacts"])
    layer = sf.read(f"{root}/stems/{c}_drums.wav")[0]
    cut = int(240 / 140 * SR)
    assert np.abs(layer[:cut - 2000]).max() > 0.01 and np.abs(layer[cut + 2000:2 * cut - 2000]).max() > 0.01
    a_drums = sf.read(f"{root}/stems/{a}_drums.wav")[0]
    assert np.abs(a_drums[cut + 2000:]).max() == 0  # A still leaves at the cut


def test_layer_is_audible_in_the_preview_and_respects_missing_stems(client, trio, tmp_path):
    a, b, c = trio
    plain = sf.read(_render(client, _tl(trio[:2]))["artifacts"][0])[0]
    tl = _tl(trio)
    tl["tracks"][2]["only_stem"] = "bass"
    tl["tracks"][2]["regions"] = [{"start_bar": 2, "length_bars": 1}]
    layered = sf.read(_render(client, tl)["artifacts"][0])[0]
    assert layered.shape == plain.shape
    bar = int(240 / 140 * SR)
    rms = lambda a: float(np.sqrt(np.mean(a ** 2)))
    # the layer adds energy in bar 2 only; the mix is then peak-normalised, so bar 1 ends up quieter than before
    assert rms(layered[:bar]) < 0.95 * rms(plain[:bar])
    bad = {"project_id": "p1", "tracks": [{"track_id": c, "only_stem": "tuba", "regions": [{"length_bars": 1}]}]}
    assert client.post(f"{API}/jobs/render", json={"timeline": bad}).status_code == 422
