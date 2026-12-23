"""Atomic writes (NFR-04), hashing, and path-traversal guards (NFR-06)."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import uuid
from pathlib import Path
from typing import Any, Iterable

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class PathError(ValueError):
    code = "PATH_NOT_ALLOWED"


def validate_id(value: str, what: str = "id") -> str:
    if not isinstance(value, str) or not _ID_RE.match(value):
        raise PathError(f"invalid {what}: {value!r}")
    return value


def ensure_within(path: Path | str, roots: Iterable[Path]) -> Path:
    p = Path(path).expanduser().resolve()
    for root in roots:
        if p == root or p.is_relative_to(root):
            return p
    raise PathError(f"path outside allowed roots: {p}")


def safe_join(root: Path, *parts: str) -> Path:
    root = root.resolve()
    p = root.joinpath(*parts).resolve()
    if not (p == root or p.is_relative_to(root)):
        raise PathError(f"path escapes root: {p}")
    return p


def _tmp_name(path: Path) -> Path:
    # Unique per call: two threads (two jobs finishing together) writing the same file must not share a temp file.
    return path.with_name(f".{path.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")


def atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = _tmp_name(path)
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def atomic_write_json(path: Path, obj: Any) -> None:
    atomic_write_bytes(path, json.dumps(obj, indent=2, sort_keys=True, default=str).encode())


def publish_dir(tmp_dir: Path, final_dir: Path) -> None:
    """Atomically move a fully-written directory into place."""
    final_dir.parent.mkdir(parents=True, exist_ok=True)
    if final_dir.exists():
        shutil.rmtree(final_dir)
    os.replace(tmp_dir, final_dir)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def stable_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str)


def cache_key(content_sha: str, kind: str, params: dict[str, Any]) -> str:
    """NFR-03: deterministic key from content hash + model/config version."""
    return sha256_bytes(f"{content_sha}|{kind}|{stable_json(params)}".encode())


def sweep_orphans(projects_root: Path) -> list[Path]:
    """Remove partial artifacts a crashed or killed process left behind (FR-05).

    Only call when no job is queued or running: these paths belong to in-flight work otherwise.
    """
    removed: list[Path] = []
    if not projects_root.is_dir():
        return removed
    for project in projects_root.iterdir():
        for p in [*project.glob("stems/*.tmp"), *project.glob("raw/.*.part.wav"),
                  *project.glob("*/.*.tmp"), *project.glob("*/*.tmp")]:
            if p in removed:
                continue
            shutil.rmtree(p, ignore_errors=True) if p.is_dir() else p.unlink(missing_ok=True)
            removed.append(p)
    return removed
