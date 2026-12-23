"""Demucs / HTDemucs runner with MPS->CPU fallback, cancellation and atomic publish (FR-04/05)."""
from __future__ import annotations

import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Callable

from app.core.config import STEM_NAMES, Settings
from app.core.fsutil import publish_dir
from app.core.logging import get_logger

log = get_logger("stems")
_PCT = re.compile(rb"(\d{1,3})%")


class StemError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def has_all_stems(d: Path) -> bool:
    return d.is_dir() and all((d / f"{s}.wav").is_file() for s in STEM_NAMES)


def pick_devices(preference: str = "auto") -> list[str]:
    if preference == "cpu":
        return ["cpu"]
    try:
        import torch  # type: ignore

        if torch.backends.mps.is_available():
            return ["mps", "cpu"]  # "mps" falls back to CPU too: an MPS failure should not fail the job
    except Exception:  # torch missing or broken -> let demucs report it on CPU
        pass
    return ["cpu"]


def _command(settings: Settings, wav: Path, out: Path, device: str) -> list[str]:
    base = settings.demucs_cmd or [sys.executable, "-m", "demucs.separate"]
    return [*base, "-n", settings.stem_model, "-d", device, "-o", str(out), "--filename", "{stem}.wav", str(wav)]


def separate(
    settings: Settings,
    wav: Path,
    final_dir: Path,
    progress: Callable[[float, str], None],
    check_cancel: Callable[[], None],
    register_proc: Callable[[subprocess.Popen | None], None],
) -> Path:
    tmp = final_dir.with_name(final_dir.name + ".tmp")
    if tmp.exists():
        shutil.rmtree(tmp)
    last_err = ""
    try:
        for device in pick_devices(settings.device):
            out = tmp / "run"
            if out.exists():
                shutil.rmtree(out)
            out.mkdir(parents=True)
            progress(0.02, f"separating on {device}")
            proc = subprocess.Popen(
                _command(settings, wav, out, device), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE
            )
            register_proc(proc)
            tail = b""
            try:
                assert proc.stderr is not None
                while True:
                    chunk = proc.stderr.read1(512)  # type: ignore[attr-defined]
                    if not chunk:
                        break
                    tail = (tail + chunk)[-2000:]
                    hits = _PCT.findall(chunk)
                    if hits:
                        progress(0.05 + 0.9 * min(int(hits[-1]), 100) / 100, f"separating on {device}")
                proc.wait()
            finally:
                register_proc(None)
            check_cancel()
            produced = next((p.parent for p in out.rglob("drums.wav")), None)
            if proc.returncode == 0 and produced and has_all_stems(produced):
                publish_dir(produced, final_dir)
                return final_dir
            last_err = tail.decode(errors="replace")[-500:]
            log.warning("separation failed on %s: %s", device, last_err)
        raise StemError("SEPARATION_FAILED", last_err or "demucs failed (is demucs installed? pip install -e '.[stems]')")
    finally:  # FR-05: never leave partial artifacts behind
        shutil.rmtree(tmp, ignore_errors=True)
