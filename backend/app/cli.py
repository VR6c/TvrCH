"""CLI parity with the HTTP API: runs the same job handlers in-process."""
from __future__ import annotations

import argparse
from pathlib import Path
import json
import sys
import uuid

from app.core.config import load_settings
from app.core.db import Database
from app.schemas.models import MidiSpec
from app.services import theory
from app.workers.handlers import HANDLERS, load_analysis
from app.workers.queue import JobManager


def _run_job(mgr: JobManager, type_: str, params: dict, track_id=None, project_id=None) -> dict:
    job = mgr.submit(type_, params, track_id, project_id)
    last = [-1.0]

    def show(ev: dict) -> None:
        if ev["job_id"] == job["job_id"] and ev["progress"] - last[0] >= 0.05:
            last[0] = ev["progress"]
            print(f"  [{ev['type']}] {ev['progress']:.0%} {ev['stage']}", file=sys.stderr)

    mgr.listeners.append(show)
    return mgr.wait(job["job_id"], timeout=60 * 60)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser("tvr")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("ingest"); p.add_argument("path"); p.add_argument("--project", default="default")
    for name in ("separate", "analyze", "show"):
        p = sub.add_parser(name); p.add_argument("track_id")
        if name != "show":
            p.add_argument("--force", action="store_true")
    p = sub.add_parser("midi")
    p.add_argument("--bpm", type=float, default=140.0)
    p.add_argument("--bars", type=int, default=8)
    p.add_argument("--chords", default="", help="comma list e.g. Em,C,G,D (one per bar)")
    p.add_argument("--mode", default="offbeat_donk",
                   choices=["offbeat_donk", "drop_anchor_em", "drop_anchor_g", "root_sustained"])
    p.add_argument("--sidechain", action="store_true")
    p.add_argument("--project", default="default"); p.add_argument("--name", default="mashup")
    p.add_argument("--track", default=None, help="use this track's chord draft")
    p.add_argument("--import-midi", default=None, help="analyze this .mid and use its tempo and chords")
    p.add_argument("--style", default=None, help="style preset, e.g. vinahouse_drop, melodic_house, trance, lofi")
    p = sub.add_parser("scan"); p.add_argument("path"); p.add_argument("--project", default="default")
    p.add_argument("--no-analyze", action="store_true"); p.add_argument("--flat", action="store_true", help="skip subfolders")
    p = sub.add_parser("compat"); p.add_argument("track_a"); p.add_argument("track_b")
    sub.add_parser("serve")
    a = ap.parse_args(argv)

    if a.cmd == "serve":
        from app.main import run
        run()
        return 0

    s = load_settings(); s.ensure_dirs()
    db = Database(s.db_path)
    mgr = JobManager(s, db, HANDLERS)
    try:
        if a.cmd == "show":
            t = db.get_track(a.track_id)
            print(json.dumps(load_analysis(t).model_dump(mode="json") if t else None, indent=2))
            return 0
        if a.cmd == "compat":
            x, y = (load_analysis(db.get_track(i)) for i in (a.track_a, a.track_b))
            print(json.dumps(theory.compatibility(x.key, x.bpm, y.key, y.bpm), indent=2))
            return 0
        if a.cmd == "ingest":
            tid = uuid.uuid4().hex[:12]
            job = _run_job(mgr, "ingest", {"path": a.path, "project_id": a.project, "track_id": tid}, tid, a.project)
            print(json.dumps({"track_id": tid, **{k: job[k] for k in ("status", "message", "artifacts")}}, indent=2))
        elif a.cmd == "scan":
            job = _run_job(mgr, "scan", {"path": a.path, "project_id": a.project, "recursive": not a.flat,
                                         "analyze": not a.no_analyze}, None, a.project)
            print(json.dumps({"added": job["artifacts"], **{k: job[k] for k in ("status", "message", "error_code")}}, indent=2))
        elif a.cmd in ("separate", "analyze"):
            t = db.get_track(a.track_id)
            job = _run_job(mgr, a.cmd, {"track_id": a.track_id, "force": a.force}, a.track_id, t["project_id"] if t else None)
            print(json.dumps({k: job[k] for k in ("status", "message", "error_code", "artifacts")}, indent=2))
        elif a.cmd == "midi":
            from app.schemas.models import ChordEvent
            from app.services import midi_import, styles
            chords = [ChordEvent(bar=i + 1, symbol=c.strip()) for i, c in enumerate(a.chords.split(",")) if c.strip()]
            fields: dict = dict(bpm=a.bpm, bars=a.bars, bass_mode=a.mode, include_sidechain_trigger=a.sidechain,
                                outputs=["chords", "bass"] if (chords or a.track or a.import_midi) else ["bass"])
            if a.import_midi:
                found = midi_import.analyze(Path(a.import_midi).expanduser().read_bytes())
                chords = [ChordEvent(**c) for c in found["chords"]]
                fields.update(bpm=found["bpm"], bars=found["bars"], key=found["key"])
            if a.style:
                fields.update(styles.style_fields(a.style))
                if a.import_midi:
                    fields["bpm"] = found["bpm"]  # keep the imported file's tempo
                if not chords and not a.track:
                    fields["outputs"] = ["bass"]
            spec = MidiSpec(chords=chords, **fields)
            job = _run_job(mgr, "midi", {"spec": spec.model_dump(mode="json"), "project_id": a.project,
                                         "name": a.name, "track_id": a.track}, a.track, a.project)
            print(json.dumps({k: job[k] for k in ("status", "message", "error_code", "artifacts")}, indent=2))
        return 0 if job["status"] == "completed" else 1
    finally:
        mgr.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
