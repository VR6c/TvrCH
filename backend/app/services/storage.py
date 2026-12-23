"""Disk usage report and safe cache cleanup. Never touches raw audio, project.json, MIDI or arrangements."""
from __future__ import annotations

import os
import shutil
import time
from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.core.db import Database

CLEAN_KINDS = ("stretch_cache", "old_previews", "orphan_stems", "old_bundles")
DAY = 86400


def _size(p: Path) -> int:
    if p.is_symlink():
        return 0
    if p.is_file():
        return p.stat().st_size
    total = 0
    for dirpath, dirnames, files in os.walk(p, followlinks=False):
        dirnames[:] = [d for d in dirnames if not (Path(dirpath) / d).is_symlink()]
        for f in files:
            fp = Path(dirpath) / f
            if not fp.is_symlink():
                try:
                    total += fp.stat().st_size
                except OSError:
                    pass
    return total


def _projects(settings: Settings) -> list[Path]:
    root = settings.projects_root
    return sorted(p for p in root.iterdir() if p.is_dir() and not p.is_symlink()) if root.is_dir() else []


def usage(settings: Settings) -> dict[str, Any]:
    projects = []
    total = 0
    for p in _projects(settings):
        renders = p / "renders"
        stretch = renders / "_stretch"
        parts = {
            "raw": _size(p / "raw"), "stems": _size(p / "stems"), "midi": _size(p / "midi"),
            "renders": _size(renders) - (_size(stretch) if stretch.exists() else 0),
            "stretch_cache": _size(stretch) if stretch.exists() else 0,
        }
        parts["other"] = max(0, _size(p) - sum(parts.values()))
        size = sum(parts.values())
        total += size
        projects.append({"project_id": p.name, "total": size, **parts})
    data = {"database": _size(settings.db_path) if settings.db_path.exists() else 0, "logs": _size(settings.log_dir)}
    return {"projects": projects, "projects_total": total, **data, "total": total + sum(data.values())}


def _referenced_stem_dirs(db: Database) -> set[Path]:
    out: set[Path] = set()
    for row in db.query("SELECT value FROM cache WHERE kind='stems'"):
        try:
            import json

            out.add(Path(json.loads(row["value"])["dir"]).resolve())
        except (KeyError, ValueError):
            continue
    return out


def cleanup(settings: Settings, db: Database, kinds: list[str], older_than_days: float,
            dry_run: bool = True) -> dict[str, Any]:
    unknown = set(kinds) - set(CLEAN_KINDS)
    if unknown:
        raise ValueError(f"unknown cleanup kind(s): {', '.join(sorted(unknown))}")
    cutoff = time.time() - older_than_days * DAY
    targets: list[tuple[str, Path]] = []
    referenced = _referenced_stem_dirs(db) if "orphan_stems" in kinds else set()
    for p in _projects(settings):
        if "stretch_cache" in kinds and (p / "renders" / "_stretch").is_dir():
            targets += [("stretch_cache", f) for f in (p / "renders" / "_stretch").iterdir()
                        if f.is_file() and not f.is_symlink() and f.stat().st_mtime <= cutoff]
        if "old_previews" in kinds and (p / "renders").is_dir():
            targets += [("old_previews", f) for f in (p / "renders").glob("*_preview.*")
                        if f.is_file() and not f.is_symlink() and f.stat().st_mtime <= cutoff]
        if "old_bundles" in kinds and (p / "renders").is_dir():
            targets += [("old_bundles", f) for f in (p / "renders").glob("bundle_*")
                        if f.is_dir() and not f.is_symlink() and f.stat().st_mtime <= cutoff]
        if "orphan_stems" in kinds and (p / "stems").is_dir():
            targets += [("orphan_stems", d) for d in (p / "stems").iterdir()
                        if d.is_dir() and not d.is_symlink() and d.resolve() not in referenced and d.stat().st_mtime <= cutoff]
    root = settings.projects_root.resolve()
    items = []
    freed = 0
    for kind, path in targets:
        if not path.resolve().is_relative_to(root):  # belt and braces: never leave the projects root
            continue
        size = _size(path)
        items.append({"kind": kind, "path": str(path.relative_to(settings.projects_root)), "bytes": size})
        freed += size
        if not dry_run:
            shutil.rmtree(path, ignore_errors=True) if path.is_dir() else path.unlink(missing_ok=True)
    if not dry_run:  # cache rows that point at stems we no longer have would cause misleading "cache hits"
        for row in db.query("SELECT key, value FROM cache WHERE kind='stems'"):
            import json

            try:
                if not Path(json.loads(row["value"])["dir"]).is_dir():
                    db.execute("DELETE FROM cache WHERE key=?", (row["key"],))
            except (KeyError, ValueError):
                db.execute("DELETE FROM cache WHERE key=?", (row["key"],))
    return {"dry_run": dry_run, "freed_bytes": freed, "count": len(items), "items": items[:200]}
