"""Library indexing: folder discovery and BPM / key / compatibility queries over indexed tracks."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Iterator

from app.schemas.models import TrackAnalysis
from app.services import theory


def iter_audio_files(root: Path, exts: set[str], recursive: bool = True) -> Iterator[Path]:
    """Audio files under root in a stable order; hidden files/folders are skipped."""
    if not recursive:
        yield from sorted(p for p in root.iterdir() if _is_audio(p, exts))
        return
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
        for name in sorted(filenames):
            p = Path(dirpath) / name
            if _is_audio(p, exts):
                yield p


def _is_audio(p: Path, exts: set[str]) -> bool:
    return not p.name.startswith(".") and p.suffix.lower() in exts and p.is_file()


def _analysis_of(track: dict[str, Any]) -> TrackAnalysis:
    if track["analysis"]:
        return TrackAnalysis.model_validate(track["analysis"])
    return TrackAnalysis(track_id=track["track_id"], sha256=track["sha256"])


def query_library(
    tracks: list[dict[str, Any]],
    *,
    q: str | None = None,
    bpm_min: float | None = None,
    bpm_max: float | None = None,
    fold_bpm: bool = False,
    key: str | None = None,
    camelot: str | None = None,
    compatible_with: dict[str, Any] | None = None,
    tolerance_pct: float = 6.0,
    sort: str = "added",
) -> list[dict[str, Any]]:
    """Filter and sort tracks by their effective (override-aware) BPM and key.

    fold_bpm treats a half/double-time track as matching the BPM window too (68 matches 136).
    With compatible_with, each row gets a `compat` score against that track and incompatible rows are dropped.
    """
    ref = None
    if compatible_with is not None:
        ra = _analysis_of(compatible_with)
        if not (ra.key and ra.bpm):
            raise ValueError("reference track needs BPM and key")
        ref = ra
    needle = (q or "").strip().lower()
    want_camelot = camelot.upper() if camelot else None
    want_key = theory.key_name(*theory.parse_key(key)) if key else None

    rows: list[dict[str, Any]] = []
    for t in tracks:
        if ref is not None and t["track_id"] == compatible_with["track_id"]:
            continue
        a = _analysis_of(t)
        if needle and not any(needle in str(f).lower() for f in (t.get("title"), a.key, a.camelot, a.bpm) if f):
            continue
        if bpm_min is not None or bpm_max is not None:
            if a.bpm is None:
                continue
            cands = theory.bpm_candidates(a.bpm) if fold_bpm else [a.bpm]
            if not any((bpm_min is None or c >= bpm_min) and (bpm_max is None or c <= bpm_max) for c in cands):
                continue
        if want_camelot and a.camelot != want_camelot:
            continue
        if want_key and not (a.key and theory.key_name(*theory.parse_key(a.key)) == want_key):
            continue
        row = {**t, "analysis": a.model_dump(mode="json")}
        if ref is not None:
            if not (a.key and a.bpm):
                continue
            c = theory.compatibility(ref.key, ref.bpm, a.key, a.bpm, tolerance_pct)
            if not c["compatible"]:
                continue
            row["compat"] = c
        rows.append(row)

    def camelot_rank(r: dict[str, Any]) -> float:
        code = r["analysis"].get("camelot")
        return float("inf") if not code else int(code[:-1]) * 2 + (code[-1] == "B")

    keyfn = {
        "added": lambda r: r["created"],
        "name": lambda r: (r.get("title") or "").lower(),
        "bpm": lambda r: r["analysis"]["bpm"] if r["analysis"]["bpm"] is not None else float("inf"),
        "key": camelot_rank,
    }
    if ref is not None:
        rows.sort(key=lambda r: -r["compat"]["score"])
    else:
        rows.sort(key=keyfn[sort])
    return rows
