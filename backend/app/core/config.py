from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

STUDIO_ROOT = Path(__file__).resolve().parents[3]

AUDIO_EXTENSIONS = {".wav", ".mp3", ".flac", ".m4a"}
STEM_NAMES = ("drums", "bass", "vocals", "other")


@dataclass
class Settings:
    projects_root: Path
    data_dir: Path
    read_roots: list[Path]
    token: str = field(default_factory=lambda: secrets.token_urlsafe(24))
    host: str = "127.0.0.1"
    port: int = 8765
    sample_rate: int = 44100
    stem_model: str = "htdemucs"
    # Bump to invalidate cached stems / analyses when pipeline behaviour changes.
    stem_version: str = "1"
    analysis_version: str = "1"
    device: str = "auto"  # auto | cpu | mps (stem separation)
    update_feed_url: str = ""  # JSON feed for "check for updates"; empty = disabled
    export_name_template: str = "{title_a} x {title_b} [{bpm}bpm {key}]"  # file names for rendered mashups
    read_roots_locked: bool = False  # True when TVR_READ_ROOTS pins the sandbox
    heavy_concurrency: int = 1
    light_concurrency: int = 2
    demucs_cmd: list[str] | None = None  # override (tests / custom installs)

    @property
    def db_path(self) -> Path:
        return self.data_dir / "tvr.sqlite3"

    @property
    def log_dir(self) -> Path:
        return self.data_dir / "logs"

    def ensure_dirs(self) -> None:
        for p in (self.projects_root, self.data_dir, self.log_dir):
            p.mkdir(parents=True, exist_ok=True)


def load_settings() -> Settings:
    projects = Path(os.environ.get("TVR_PROJECTS_ROOT", STUDIO_ROOT / "projects")).resolve()
    data = Path(os.environ.get("TVR_DATA_DIR", STUDIO_ROOT / "data")).resolve()
    roots_env = os.environ.get("TVR_READ_ROOTS")
    roots = [Path(r).expanduser().resolve() for r in roots_env.split(os.pathsep)] if roots_env else [Path.home().resolve()]
    s = Settings(
        projects_root=projects,
        data_dir=data,
        read_roots=roots,
        host="127.0.0.1",  # NFR-05: never configurable to a public interface
        port=int(os.environ.get("TVR_PORT", "8765")),
    )
    s.read_roots_locked = bool(roots_env)
    s.update_feed_url = os.environ.get("TVR_UPDATE_URL", "")
    from app.core.settings_store import apply_overrides, load_overrides

    apply_overrides(s, load_overrides(s))
    if os.environ.get("TVR_TOKEN"):
        s.token = os.environ["TVR_TOKEN"]
    if os.environ.get("TVR_DEMUCS_CMD"):
        s.demucs_cmd = os.environ["TVR_DEMUCS_CMD"].split()
    return s
