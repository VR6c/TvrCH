"""Library + arrangement backup and restore (zip).

A backup holds the library database (tracks, analyses, caches), settings, and per project: project.json,
arrangements, MIDI. With include_audio it also carries the normalised raw audio and stems. Without it, restore
rebuilds raw audio from the original source files where they still exist.
"""
from __future__ import annotations

import json
import sqlite3
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any, Callable

from app import __version__
from app.core.config import Settings
from app.core.db import Database
from app.core.fsutil import safe_join
from app.core.settings_store import load_overrides, settings_path

FORMAT = 1
ALLOWED_TOP = {"manifest.json", "library.sqlite3", "settings.json"}
SMALL = ("project.json",)


class BackupError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _rows(db: Database) -> tuple[list[dict], list[dict]]:
    return db.query("SELECT * FROM tracks"), db.query("SELECT * FROM cache")


def create_backup(settings: Settings, db: Database, dest: Path, include_audio: bool,
                  progress: Callable[[float, str], None], check_cancel: Callable[[], None]) -> dict[str, Any]:
    tracks, cache = _rows(db)
    files: list[tuple[Path, str]] = []
    for proj in sorted(p for p in settings.projects_root.iterdir() if p.is_dir()) if settings.projects_root.is_dir() else []:
        subs = ["arrangements", "midi"] + (["raw", "stems"] if include_audio else [])
        if (proj / "project.json").is_file():
            files.append((proj / "project.json", f"projects/{proj.name}/project.json"))
        for sub in subs:
            for f in sorted((proj / sub).rglob("*")) if (proj / sub).is_dir() else []:
                if f.is_file() and not f.is_symlink() and not f.name.startswith("."):
                    files.append((f, f"projects/{proj.name}/{f.relative_to(proj).as_posix()}"))
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(f".{dest.name}.part")
    manifest = {"format": FORMAT, "created": time.time(), "app_version": __version__, "include_audio": include_audio,
                "projects_root": str(settings.projects_root), "tracks": len(tracks), "files": len(files)}
    try:
        with tempfile.TemporaryDirectory() as tmp:
            snap = Path(tmp) / "library.sqlite3"
            src = sqlite3.connect(settings.db_path)
            dst = sqlite3.connect(snap)
            try:
                src.backup(dst)  # consistent snapshot even while jobs write
                dst.execute("DELETE FROM jobs")  # job history is not library state
                dst.commit()
            finally:
                src.close()
                dst.close()
            with zipfile.ZipFile(part, "w") as z:
                z.writestr("manifest.json", json.dumps(manifest, indent=2), zipfile.ZIP_DEFLATED)
                z.write(snap, "library.sqlite3", zipfile.ZIP_DEFLATED)
                saved = load_overrides(settings)
                if saved:
                    z.writestr("settings.json", json.dumps(saved), zipfile.ZIP_DEFLATED)
                for i, (f, arc) in enumerate(files):
                    check_cancel()
                    progress(0.05 + 0.9 * i / max(len(files), 1), arc)
                    z.write(f, arc, zipfile.ZIP_STORED if f.suffix.lower() in (".wav", ".flac") else zipfile.ZIP_DEFLATED)
        part.replace(dest)
    finally:
        part.unlink(missing_ok=True)
    return {**manifest, "bytes": dest.stat().st_size}


def _check_members(z: zipfile.ZipFile) -> dict[str, Any]:
    names = z.namelist()
    if "manifest.json" not in names:
        raise BackupError("BACKUP_INVALID", "this is not a TVR Mashup Studio backup (no manifest)")
    try:
        manifest = json.loads(z.read("manifest.json"))
    except ValueError as e:
        raise BackupError("BACKUP_INVALID", "the backup manifest is unreadable") from e
    if manifest.get("format") != FORMAT:
        raise BackupError("BACKUP_UNSUPPORTED", f"backup format {manifest.get('format')!r} is not supported")
    for n in names:
        parts = Path(n).parts
        if n.startswith("/") or ".." in parts or "\\" in n or (n not in ALLOWED_TOP and parts[:1] != ("projects",)):
            raise BackupError("BACKUP_UNSAFE", f"unsafe path in backup: {n!r}")
    return manifest


def restore_backup(settings: Settings, db: Database, src: Path, progress: Callable[[float, str], None],
                   check_cancel: Callable[[], None]) -> dict[str, Any]:
    from app.services import ingest  # local: avoids an import cycle at module load

    if not zipfile.is_zipfile(src):
        raise BackupError("BACKUP_INVALID", "this file is not a backup archive")
    with zipfile.ZipFile(src) as z:
        manifest = _check_members(z)
        members = [n for n in z.namelist() if n.startswith("projects/") and not n.endswith("/")]
        for i, n in enumerate(members):
            check_cancel()
            progress(0.05 + 0.6 * i / max(len(members), 1), n)
            out = safe_join(settings.projects_root, *Path(n).parts[1:])
            out.parent.mkdir(parents=True, exist_ok=True)
            tmp = out.with_name(f".{out.name}.restore")
            with z.open(n) as r, open(tmp, "wb") as w:
                while chunk := r.read(1 << 20):
                    w.write(chunk)
            tmp.replace(out)
        with tempfile.TemporaryDirectory() as tmp:
            snap = Path(tmp) / "library.sqlite3"
            snap.write_bytes(z.read("library.sqlite3"))
            conn = sqlite3.connect(snap)
            conn.row_factory = sqlite3.Row
            old_root = manifest["projects_root"]
            new_root = str(settings.projects_root)

            def fix(text: str | None) -> str | None:
                return text.replace(old_root, new_root) if text else text

            try:
                tracks = [dict(r) for r in conn.execute("SELECT * FROM tracks")]
                cache = [dict(r) for r in conn.execute("SELECT * FROM cache")]
            finally:
                conn.close()
        progress(0.7, "restoring library")
        for t in tracks:
            t["wav_path"] = fix(t["wav_path"])
            db.execute(
                "INSERT OR REPLACE INTO tracks(track_id,project_id,sha256,title,source_path,wav_path,metadata,loudness,analysis,created)"
                " VALUES(?,?,?,?,?,?,?,?,?,?)",
                (t["track_id"], t["project_id"], t["sha256"], t["title"], t["source_path"], t["wav_path"],
                 t["metadata"], t["loudness"], t["analysis"], t["created"]))
        for c in cache:
            db.execute("INSERT OR REPLACE INTO cache(key,kind,value,created) VALUES(?,?,?,?)",
                       (c["key"], c["kind"], fix(c["value"]), c["created"]))
        if "settings.json" in z.namelist():  # model / device only: library folders are machine-specific
            from app.core.settings_store import apply_overrides, update as save

            saved = json.loads(z.read("settings.json"))
            apply_overrides(settings, {k: v for k, v in saved.items() if k != "read_roots"})
            save(settings, read_roots=None, stem_model=saved.get("stem_model"), device=saved.get("device"))
    progress(0.85, "checking audio")
    rebuilt = missing = 0
    for t in tracks:
        check_cancel()
        wav = Path(t["wav_path"])
        if wav.is_file():
            continue
        srcfile = Path(t["source_path"]) if t["source_path"] else None
        if srcfile and srcfile.is_file():
            wav.parent.mkdir(parents=True, exist_ok=True)
            ingest.normalize(srcfile, wav, settings.sample_rate)
            rebuilt += 1
        else:
            missing += 1
    return {"tracks": len(tracks), "files": len(members), "rebuilt_audio": rebuilt, "missing_audio": missing}
