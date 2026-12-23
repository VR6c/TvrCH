"""User-editable settings persisted to data/settings.json (atomic writes, NFR-04)."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.core.fsutil import atomic_write_json

STEM_MODELS = ("htdemucs", "htdemucs_ft", "mdx_extra")
DEVICES = ("auto", "cpu", "mps")


class SettingsError(ValueError):
    pass


def settings_path(s: Settings) -> Path:
    return s.data_dir / "settings.json"


def load_overrides(s: Settings) -> dict[str, Any]:
    try:
        return json.loads(settings_path(s).read_text())
    except (OSError, ValueError):
        return {}


def apply_overrides(s: Settings, o: dict[str, Any]) -> None:
    """Environment variables win over the file for read roots (they pin the sandbox for the whole run)."""
    if not s.read_roots_locked and o.get("read_roots"):
        s.read_roots = [Path(r).expanduser().resolve() for r in o["read_roots"]]
    if o.get("stem_model") in STEM_MODELS:
        s.stem_model = o["stem_model"]
    if o.get("device") in DEVICES:
        s.device = o["device"]
    if isinstance(o.get("export_name_template"), str):
        try:
            from app.services.naming import validate_template

            validate_template(o["export_name_template"])
            s.export_name_template = o["export_name_template"]
        except ValueError:
            pass  # a hand-edited bad template must not stop the app starting
    if isinstance(o.get("update_feed_url"), str) and not os.environ.get("TVR_UPDATE_URL"):
        s.update_feed_url = o["update_feed_url"]


def validate_roots(roots: list[str]) -> list[Path]:
    out: list[Path] = []
    for r in roots:
        p = Path(r).expanduser().resolve()
        if not p.is_dir():
            raise SettingsError(f"not a folder: {r}")
        if p == Path(p.anchor):
            raise SettingsError("the filesystem root cannot be a library folder")
        if p not in out:
            out.append(p)
    if not out:
        raise SettingsError("at least one library folder is required")
    return out


def update(s: Settings, *, read_roots: list[str] | None, stem_model: str | None, device: str | None,
           update_feed_url: str | None = None, export_name_template: str | None = None) -> None:
    if read_roots is not None and s.read_roots_locked:
        raise SettingsError("library folders are pinned by TVR_READ_ROOTS and cannot be changed here")
    roots = validate_roots(read_roots) if read_roots is not None else None
    saved = load_overrides(s)
    if roots is not None:
        s.read_roots = roots
        saved["read_roots"] = [str(r) for r in roots]
    if stem_model is not None:
        s.stem_model = saved["stem_model"] = stem_model
    if device is not None:
        s.device = saved["device"] = device
    if export_name_template is not None:
        from app.services.naming import render_name, sample_values

        try:
            if not render_name(export_name_template, sample_values()):
                raise ValueError("the name template produces an empty name")
        except ValueError as e:
            raise SettingsError(str(e)) from e
        s.export_name_template = saved["export_name_template"] = export_name_template
    if update_feed_url is not None:
        url = update_feed_url.strip()
        if url and not url.startswith(("http://", "https://")):
            raise SettingsError("the update feed must be an http(s) URL")
        if os.environ.get("TVR_UPDATE_URL"):
            raise SettingsError("the update feed is pinned by TVR_UPDATE_URL")
        s.update_feed_url = saved["update_feed_url"] = url
    atomic_write_json(settings_path(s), saved)
