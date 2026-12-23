"""Environment health checks, each on a tiny sample, so a broken install is found before a long job fails."""
from __future__ import annotations

import importlib.util
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

import numpy as np
import soundfile as sf

from app.core.config import Settings
from app.core.db import Database

MIN_FREE_GB_WARN, MIN_FREE_GB_FAIL = 5.0, 1.0


def _result(id_: str, label: str, status: str, detail: str, fix: str = "", ms: float = 0.0) -> dict[str, Any]:
    return {"id": id_, "label": label, "status": status, "detail": detail, "fix": fix, "ms": round(ms)}


def _tone(path: Path, secs: float = 1.0, sr: int = 44100) -> None:
    t = np.arange(int(secs * sr)) / sr
    y = (0.3 * np.sin(2 * np.pi * 440 * t)).astype("float32")
    sf.write(str(path), np.stack([y, y], axis=1), sr, subtype="PCM_16")


def run_checks(settings: Settings, db: Database, progress: Callable[[float, str], None],
               check_cancel: Callable[[], None], deep: bool = False) -> list[dict[str, Any]]:
    from app.services import analysis, dsp, effects, stems

    tmp = Path(tempfile.mkdtemp(prefix="tvr-health-", dir=settings.data_dir))
    wav = tmp / "tone.wav"
    _tone(wav)
    out: list[dict[str, Any]] = []

    def check(id_: str, label: str, fn: Callable[[], tuple[str, str, str] | None]) -> None:
        check_cancel()
        progress(0.05 + 0.9 * len(out) / 12, label)
        t0 = time.perf_counter()
        try:
            r = fn() or ("ok", "works", "")
            out.append(_result(id_, label, r[0], r[1], r[2], (time.perf_counter() - t0) * 1000))
        except Exception as e:  # a failing check is a result, not a crash
            out.append(_result(id_, label, "fail", str(e)[:300] or e.__class__.__name__, "", (time.perf_counter() - t0) * 1000))

    def python() -> tuple[str, str, str]:
        v = sys.version_info
        ok = (v.major, v.minor) >= (3, 11)
        return ("ok" if ok else "fail", f"Python {v.major}.{v.minor}.{v.micro}", "" if ok else "Python 3.11 or newer is required")

    def ffmpeg() -> tuple[str, str, str]:
        if not shutil.which("ffmpeg"):
            return ("fail", "ffmpeg was not found", "brew install ffmpeg")
        flac = tmp / "t.flac"
        r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(wav), "-c:a", "flac", str(flac)], capture_output=True, text=True)
        if r.returncode != 0 or not flac.is_file():
            return ("fail", f"encoding failed: {r.stderr.strip()[:150]}", "Reinstall ffmpeg: brew reinstall ffmpeg")
        return ("ok", "can decode and encode audio", "")

    def ffprobe() -> tuple[str, str, str]:
        if not shutil.which("ffprobe"):
            return ("fail", "ffprobe was not found", "It ships with ffmpeg: brew install ffmpeg")
        r = subprocess.run(["ffprobe", "-v", "error", "-show_format", str(wav)], capture_output=True, text=True)
        return ("ok", "can read file metadata", "") if r.returncode == 0 else ("fail", r.stderr.strip()[:150], "")

    def rubberband() -> tuple[str, str, str]:
        if not dsp.rubberband_available():
            return ("warn", "rubberband was not found: tempo and pitch changes will fail", "brew install rubberband")
        dsp.stretch_pitch(wav, tmp / "s.wav", 1.1, 2.0, lambda p: None)
        return ("ok", "can stretch and pitch-shift audio", "")

    def soundfile() -> tuple[str, str, str]:
        data, sr = sf.read(str(wav))
        return ("ok", f"read {len(data)} samples at {sr} Hz", "")

    def librosa() -> tuple[str, str, str]:
        try:
            import librosa as lb  # noqa: F401
        except ImportError:
            return ("warn", "librosa is not installed: BPM and key analysis is unavailable", "pip install -e '.[analysis]'")
        y, sr = lb.load(str(wav), sr=22050, mono=True)
        lb.onset.onset_strength(y=y, sr=sr)
        return ("ok", f"analysis libraries load (librosa {lb.__version__})", "")

    def dsp_ok() -> tuple[str, str, str]:
        x = np.random.default_rng(0).standard_normal((44100, 2)).astype("float32") * 0.1
        effects.spectral_gate(x, 44100)
        effects.three_band_eq(x, 44100, 3, -2, 1)
        return ("ok", "cleanup filters and EQ run", "")

    def demucs() -> tuple[str, str, str]:
        if not (settings.demucs_cmd or importlib.util.find_spec("demucs")):
            return ("warn", "demucs is not installed: stem separation is unavailable", "pip install -e '.[stems]'")
        if not deep:
            return ("ok", "demucs is installed (run the deep check to test a separation)", "")
        long = tmp / "long.wav"
        _tone(long, 6.0)
        t0 = time.perf_counter()
        stems.separate(settings, long, tmp / "sep", lambda *a: None, check_cancel, lambda p: None)
        return ("ok", f"separated 6 s of audio in {time.perf_counter() - t0:.1f} s with {settings.stem_model}", "")

    def writable() -> tuple[str, str, str]:
        for d in (settings.projects_root, settings.data_dir):
            probe = d / ".health-probe"
            probe.write_text("ok")
            probe.unlink()
        return ("ok", "projects and data folders are writable", "")

    def disk() -> tuple[str, str, str]:
        free = shutil.disk_usage(settings.projects_root).free / 1e9
        if free < MIN_FREE_GB_FAIL:
            return ("fail", f"only {free:.1f} GB free", "Free disk space (Settings > Disk usage)")
        if free < MIN_FREE_GB_WARN:
            return ("warn", f"{free:.1f} GB free: stems and renders need room", "Free disk space (Settings > Disk usage)")
        return ("ok", f"{free:.0f} GB free", "")

    def database() -> tuple[str, str, str]:
        conn = sqlite3.connect(settings.db_path)
        try:
            res = conn.execute("PRAGMA integrity_check").fetchone()[0]
        finally:
            conn.close()
        return ("ok", "library database is intact", "") if res == "ok" else ("fail", f"database reports: {res}", "Restore a backup (Settings > Backup)")

    def roots() -> tuple[str, str, str]:
        missing = [str(r) for r in settings.read_roots if not r.is_dir()]
        return ("ok", f"{len(settings.read_roots)} library folder(s) reachable", "") if not missing else (
            "warn", f"missing: {', '.join(missing)}", "Edit library folders in Settings")

    try:
        check("python", "Python", python)
        check("ffmpeg", "ffmpeg", ffmpeg)
        check("ffprobe", "ffprobe", ffprobe)
        check("rubberband", "rubberband", rubberband)
        check("soundfile", "Audio file library", soundfile)
        check("librosa", "Analysis libraries", librosa)
        check("dsp", "Audio effects", dsp_ok)
        check("demucs", "Stem separation", demucs)
        check("writable", "Folders", writable)
        check("disk", "Disk space", disk)
        check("database", "Library database", database)
        check("roots", "Library folders", roots)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return out


def summary(results: list[dict[str, Any]]) -> str:
    n = lambda s: sum(r["status"] == s for r in results)  # noqa: E731
    parts = [f"{n('ok')} ok"]
    if n("warn"):
        parts.append(f"{n('warn')} warning{'s' if n('warn') != 1 else ''}")
    if n("fail"):
        parts.append(f"{n('fail')} failed")
    return ", ".join(parts)
