"""FFmpeg normalization, metadata probe, loudness / clipping report (FR-01..03)."""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

from app.core.fsutil import PathError


class IngestError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def probe(path: Path) -> dict[str, Any]:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        raise IngestError("PROBE_FAILED", r.stderr.strip() or "ffprobe failed")
    data = json.loads(r.stdout)
    audio = next((s for s in data.get("streams", []) if s.get("codec_type") == "audio"), None)
    if not audio:
        raise IngestError("NO_AUDIO_STREAM", "file has no audio stream")
    fmt = data.get("format", {})
    return {
        "duration_sec": float(fmt.get("duration") or audio.get("duration") or 0),
        "codec": audio.get("codec_name"),
        "sample_rate": int(audio.get("sample_rate", 0)),
        "channels": int(audio.get("channels", 0)),
        "tags": {k.lower(): v for k, v in (fmt.get("tags") or {}).items()},
    }


def normalize(src: Path, dst: Path, sample_rate: int) -> None:
    """Decode anything to 24-bit stereo PCM WAV at the working rate, keeping tags."""
    tmp = dst.with_name(f".{dst.stem}.part.wav")
    r = subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vn", "-map_metadata", "0",
         "-ac", "2", "-ar", str(sample_rate), "-c:a", "pcm_s24le", str(tmp)],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise IngestError("NORMALIZE_FAILED", r.stderr.strip()[-500:])
    tmp.replace(dst)


def sha256_pcm(path: Path) -> str:
    """Content hash of decoded samples only, so tag edits never bust the cache."""
    h = hashlib.sha256()
    with sf.SoundFile(path) as f:
        h.update(f"{f.samplerate}|{f.channels}".encode())
        for block in f.blocks(blocksize=1 << 18, dtype="int32"):
            h.update(block.tobytes())
    return h.hexdigest()


def _db(x: float) -> float:
    return round(20 * np.log10(max(x, 1e-10)), 2)


def loudness_report(path: Path) -> dict[str, Any]:
    peak, sq, n, clipped = 0.0, 0.0, 0, 0
    with sf.SoundFile(path) as f:
        for block in f.blocks(blocksize=1 << 18, dtype="float32"):
            a = np.abs(block)
            peak = max(peak, float(a.max(initial=0)))
            sq += float(np.sum(block.astype(np.float64) ** 2))
            n += block.size
            clipped += int(np.count_nonzero(a >= 0.9999))
    rep: dict[str, Any] = {
        "peak_dbfs": _db(peak),
        "rms_dbfs": _db(np.sqrt(sq / max(n, 1))),
        "clipped_samples": clipped,
        "clipping": clipped > 0,
        "lufs": _lufs(path),
    }
    return rep


def _lufs(path: Path) -> float | None:
    r = subprocess.run(
        ["ffmpeg", "-v", "info", "-nostats", "-i", str(path), "-af", "loudnorm=print_format=json", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", r.stderr, re.S)
    if not m:
        return None
    try:
        v = float(json.loads(m.group(0))["input_i"])
        return v if np.isfinite(v) else None
    except (ValueError, KeyError):
        return None


def check_source(path: Path, allowed_ext: set[str]) -> None:
    if not path.is_file():
        raise PathError(f"not a file: {path}")
    if path.suffix.lower() not in allowed_ext:
        raise IngestError("UNSUPPORTED_FORMAT", f"unsupported extension {path.suffix}")
