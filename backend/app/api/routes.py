from __future__ import annotations

import base64
import binascii

import hmac
import uuid
from typing import Any

import importlib.util
import json
import shutil
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

from app.core import settings_store
from app.core.fsutil import PathError, atomic_write_json, ensure_within, safe_join, validate_id
from app.schemas.models import (
    AnalysisOverrides, ArrangementDoc, ChordImportRequest, BackupRequest, HealthRequest, VersionSave, MidiWriteRequest, SubstitutionRequest, CleanupPreviewRequest, CleanupRequest, RestoreRequest, CompatRequest, IngestRequest, MelodyRequest, JobRecord, MashupTimeline, MidiRequest,
    RenderRequest, ScanRequest, SettingsUpdate, SnapRequest, TrackAnalysis, TrackJobRequest,
)
from app.services import analysis as analysis_svc, harmony, library, midi_gen, midi_import, styles, naming, storage, theory, updates
from app.workers.handlers import load_analysis
from app.workers.queue import JobManager


def _token_ok(expected: str, got: str | None) -> bool:
    return bool(got) and hmac.compare_digest(expected, got or "")


def require_token(request: Request, x_tvr_token: str | None = Header(default=None),
                  token: str | None = Query(default=None)) -> None:
    # Query param exists only because <audio>/<img> elements cannot set headers.
    if not _token_ok(request.app.state.settings.token, x_tvr_token or token):
        raise HTTPException(401, "missing or invalid X-TVR-Token")


router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_token)])
ws_router = APIRouter(prefix="/api/v1")


def mgr(request: Request) -> JobManager:
    return request.app.state.jobs


def _job_out(job: dict[str, Any]) -> dict[str, Any]:
    return JobRecord(**{k: job[k] for k in JobRecord.model_fields}).model_dump()


def _submit(request: Request, type_: str, params: dict[str, Any], track_id=None, project_id=None) -> dict:
    try:
        return _job_out(mgr(request).submit(type_, params, track_id, project_id))
    except (PathError, ValueError) as e:
        raise HTTPException(400, str(e))


def _track_or_404(request: Request, track_id: str) -> dict[str, Any]:
    try:
        validate_id(track_id, "track_id")
    except PathError as e:
        raise HTTPException(400, str(e))
    t = request.app.state.db.get_track(track_id)
    if not t:
        raise HTTPException(404, "track not found")
    return t


@router.post("/tracks/ingest", status_code=202)
def ingest(body: IngestRequest, request: Request):
    try:
        validate_id(body.project_id, "project_id")
    except PathError as e:
        raise HTTPException(400, str(e))
    track_id = uuid.uuid4().hex[:12]
    params = {**body.model_dump(), "track_id": track_id}
    return {"track_id": track_id, "job": _submit(request, "ingest", params, track_id, body.project_id)}


@router.get("/tracks")
def list_tracks(request: Request, project_id: str | None = None):
    return request.app.state.db.list_tracks(project_id)


@router.post("/library/scan", status_code=202)
def scan_library(body: ScanRequest, request: Request):
    """Index a folder of audio: ingest new files and (optionally) analyze them."""
    try:
        validate_id(body.project_id, "project_id")
    except PathError as e:
        raise HTTPException(400, str(e))
    return _submit(request, "scan", body.model_dump(), None, body.project_id)


@router.get("/library")
def query_library(
    request: Request, q: str | None = None, bpm_min: float | None = None, bpm_max: float | None = None,
    fold_bpm: bool = False, key: str | None = None, camelot: str | None = None,
    compatible_with: str | None = None, tolerance_pct: float = Query(default=6.0, gt=0, le=50),
    sort: str = Query(default="added", pattern="^(added|name|bpm|key)$"), project_id: str | None = None,
):
    """Search the library by BPM range, key, or compatibility with another track (best match first)."""
    ref = _track_or_404(request, compatible_with) if compatible_with else None
    try:
        return library.query_library(
            request.app.state.db.list_tracks(project_id), q=q, bpm_min=bpm_min, bpm_max=bpm_max,
            fold_bpm=fold_bpm, key=key, camelot=camelot, compatible_with=ref,
            tolerance_pct=tolerance_pct, sort=sort)
    except ValueError as e:
        raise HTTPException(422, str(e))


@router.get("/tracks/{track_id}")
def get_track(track_id: str, request: Request):
    t = _track_or_404(request, track_id)
    t["analysis"] = load_analysis(t).model_dump(mode="json")
    return t


@router.patch("/tracks/{track_id}/analysis")
def patch_analysis(track_id: str, body: AnalysisOverrides, request: Request):
    """FR-07: manual overrides (BPM incl. 0.5x/2x, key, downbeat nudge, chords)."""
    t = _track_or_404(request, track_id)
    an = load_analysis(t)
    upd: dict[str, Any] = {}
    for f in ("bpm_override", "bpm_scale", "downbeat_override"):
        v = getattr(body, f)
        if v is not None:
            upd[f] = v
    if body.key_override is not None:
        try:
            theory.parse_key(body.key_override)
        except ValueError as e:
            raise HTTPException(422, str(e))
        upd["key_override"] = body.key_override
    if body.cues is not None:
        upd["cues"] = sorted(body.cues, key=lambda c: c.sec)
    if body.chords is not None:
        try:
            upd["chords"] = [c.model_copy(update={"midi_notes": theory.chord_notes(c.symbol)}) for c in body.chords]
        except ValueError as e:
            raise HTTPException(422, str(e))
        upd["chords_edited"] = True
    for f in body.clear:
        upd[f] = None
    an = TrackAnalysis.model_validate({**an.model_dump(), **upd})
    request.app.state.db.set_analysis(track_id, an.model_dump(mode="json"))
    return an.model_dump(mode="json")


@router.post("/jobs/separate", status_code=202)
def separate(body: TrackJobRequest, request: Request):
    t = _track_or_404(request, body.track_id)
    return _submit(request, "separate", body.model_dump(), t["track_id"], t["project_id"])


@router.post("/jobs/analyze", status_code=202)
def analyze(body: TrackJobRequest, request: Request):
    t = _track_or_404(request, body.track_id)
    return _submit(request, "analyze", body.model_dump(), t["track_id"], t["project_id"])


@router.post("/midi/generate", status_code=202)
def midi_generate(body: MidiRequest, request: Request):
    if body.track_id:
        _track_or_404(request, body.track_id)
    return _submit(request, "midi", body.model_dump(), body.track_id, body.project_id)


@router.post("/jobs/render", status_code=202)
def render(body: RenderRequest, request: Request):
    tl: MashupTimeline = body.timeline
    for t in tl.tracks:
        _track_or_404(request, t.track_id)
    if body.name_template:
        try:
            naming.validate_template(body.name_template)
        except ValueError as e:
            raise HTTPException(422, str(e))
    return _submit(request, "render", {"timeline": tl.model_dump(mode="json"), "mode": body.mode, "format": body.format,
                                       "from_bar": body.from_bar, "bars": body.bars, "name_template": body.name_template},
                   None, tl.project_id)


@router.get("/jobs/{job_id}")
def get_job(job_id: str, request: Request):
    job = request.app.state.db.get_job(job_id)
    if not job:
        raise HTTPException(404, "job not found")
    return _job_out(job)


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str, request: Request):
    job = mgr(request).cancel(job_id)
    if not job:
        raise HTTPException(404, "job not found")
    return _job_out(job)


@router.post("/compat")
def compat(body: CompatRequest, request: Request):
    """FR-08: score a 2-in-1 pairing from effective (override-aware) BPM and key."""
    a, b = (load_analysis(_track_or_404(request, i)) for i in (body.track_a, body.track_b))
    if not (a.key and a.bpm and b.key and b.bpm):
        raise HTTPException(409, "both tracks need BPM and key (analyze or override first)")
    return theory.compatibility(a.key, a.bpm, b.key, b.bpm, body.tempo_tolerance_pct)


@ws_router.websocket("/ws/jobs")
async def ws_jobs(ws: WebSocket, token: str | None = None):
    if not _token_ok(ws.app.state.settings.token, token):
        await ws.close(code=4401)
        return
    hub = ws.app.state.hub
    await hub.connect(ws)
    try:
        while True:
            await ws.receive_text()  # keep-alive; server only pushes
    except WebSocketDisconnect:
        pass
    finally:
        hub.disconnect(ws)


@router.get("/jobs")
def list_jobs(request: Request, limit: int = 50):
    rows = request.app.state.db.query("SELECT job_id FROM jobs ORDER BY created DESC LIMIT ?", (min(limit, 200),))
    return [_job_out(request.app.state.db.get_job(r["job_id"])) for r in rows]


@router.get("/tracks/{track_id}/waveform")
def waveform(track_id: str, request: Request, bins: int = Query(default=2000, ge=100, le=20000)):
    """Min/max peak envelope for the UI waveform (mono mix)."""
    t = _track_or_404(request, track_id)
    cache = request.app.state.peaks
    key = (t["sha256"], bins)
    if key not in cache:
        with sf.SoundFile(t["wav_path"]) as f:
            per = max(1, f.frames // bins)
            peaks: list[list[float]] = []
            while len(peaks) < bins:
                blk = f.read(per, dtype="float32", always_2d=True)
                if blk.shape[0] == 0:
                    break
                m = blk.mean(axis=1)
                peaks.append([round(float(m.min()), 4), round(float(m.max()), 4)])
            cache[key] = {"duration": f.frames / f.samplerate, "peaks": peaks}
    return cache[key]


@router.get("/files")
def get_file(path: str, request: Request):
    """Serve audio produced by the studio (stems, renders, raw wav) - project roots only (NFR-06)."""
    try:
        p = ensure_within(path, [request.app.state.settings.projects_root.resolve()])
    except PathError as e:
        raise HTTPException(403, str(e))
    if not p.is_file():
        raise HTTPException(404, "file not found")
    return FileResponse(p)


@router.post("/tracks/{track_id}/snap-downbeat")
def snap_downbeat(track_id: str, body: SnapRequest, request: Request):
    """Snap a clicked grid position to the nearest kick / transient and store it as the downbeat override."""
    t = _track_or_404(request, track_id)
    with sf.SoundFile(t["wav_path"]) as f:
        sr = f.samplerate
        w = int(sr * body.window_ms / 1000)
        f.seek(max(0, int(body.time_sec * sr) - w - 1))
        y = f.read(2 * w + 4, dtype="float32", always_2d=True).mean(axis=1)
        offset = max(0, int(body.time_sec * sr) - w - 1)
    # analysis works on the slice, so shift the target into slice coordinates
    local, moved = analysis_svc.snap_to_onset(y, sr, body.time_sec - offset / sr, body.window_ms)
    snapped = round(local + offset / sr, 4)
    an = load_analysis(t)
    an = TrackAnalysis.model_validate({**an.model_dump(), "downbeat_override": snapped})
    request.app.state.db.set_analysis(track_id, an.model_dump(mode="json"))
    return {"snapped": moved, "downbeat_sec": snapped, "analysis": an.model_dump(mode="json")}


@router.post("/jobs/cleanup-preview", status_code=202)
def cleanup_preview(body: CleanupPreviewRequest, request: Request):
    t = _track_or_404(request, body.track_id)
    return _submit(request, "cleanup_preview", body.model_dump(), t["track_id"], t["project_id"])


@router.post("/jobs/melody", status_code=202)
def melody_job(body: MelodyRequest, request: Request):
    t = _track_or_404(request, body.track_id)
    return _submit(request, "melody", body.model_dump(), t["track_id"], t["project_id"])


def _arrangement_path(request: Request, a: str, b: str) -> Path:
    ta = _track_or_404(request, a)
    _track_or_404(request, b)
    return safe_join(request.app.state.settings.projects_root, ta["project_id"], "arrangements", f"{a}__{b}.json")


@router.get("/arrangements/{a}/{b}")
def get_arrangement(a: str, b: str, request: Request):
    p = _arrangement_path(request, a, b)
    try:
        return json.loads(p.read_text())
    except OSError:
        return None
    except ValueError:  # a corrupt file must not block the editor; the next save replaces it
        return None


@router.put("/arrangements/{a}/{b}")
def put_arrangement(a: str, b: str, body: ArrangementDoc, request: Request):
    if body.ids != [a, b]:
        raise HTTPException(422, "ids must match the URL")
    atomic_write_json(_arrangement_path(request, a, b), body.model_dump(mode="json"))
    return {"ok": True}


def _settings_out(s) -> dict[str, Any]:
    demucs = bool(s.demucs_cmd) or importlib.util.find_spec("demucs") is not None
    return {
        "read_roots": [str(p) for p in s.read_roots], "read_roots_locked": s.read_roots_locked,
        "stem_model": s.stem_model, "device": s.device, "update_feed_url": s.update_feed_url,
        "export_name_template": s.export_name_template,
        "stem_models": list(settings_store.STEM_MODELS), "devices": list(settings_store.DEVICES),
        "projects_root": str(s.projects_root), "data_dir": str(s.data_dir),
        "tools": {"ffmpeg": bool(shutil.which("ffmpeg")), "rubberband": bool(shutil.which("rubberband")), "demucs": demucs},
    }


@router.get("/settings")
def get_settings(request: Request):
    return _settings_out(request.app.state.settings)


@router.put("/settings")
def put_settings(body: SettingsUpdate, request: Request):
    s = request.app.state.settings
    try:
        settings_store.update(s, read_roots=body.read_roots, stem_model=body.stem_model, device=body.device,
                              update_feed_url=body.update_feed_url, export_name_template=body.export_name_template)
    except settings_store.SettingsError as e:
        raise HTTPException(422, str(e))
    return _settings_out(s)


@router.get("/storage")
def storage_usage(request: Request):
    return storage.usage(request.app.state.settings)


@router.post("/storage/cleanup")
def storage_cleanup(body: CleanupRequest, request: Request):
    """Free cache space. dry_run (the default) only reports what would go."""
    db = request.app.state.db
    if not body.dry_run and db.has_active_jobs():
        raise HTTPException(409, "wait for running jobs to finish before cleaning up")
    return storage.cleanup(request.app.state.settings, db, list(body.kinds), body.older_than_days, body.dry_run)


@router.post("/backup", status_code=202)
def make_backup(body: BackupRequest, request: Request):
    return _submit(request, "backup", body.model_dump(), None, None)


@router.post("/restore", status_code=202)
def restore(body: RestoreRequest, request: Request):
    return _submit(request, "restore", body.model_dump(), None, None)


@router.post("/jobs/benchmark", status_code=202)
def benchmark(request: Request):
    return _submit(request, "benchmark", {}, None, None)


@router.get("/benchmark")
def last_benchmark(request: Request):
    s = request.app.state.settings
    return request.app.state.db.cache_get(f"benchmark|{s.stem_model}|{s.device}")


@router.get("/updates/check")
def check_updates(request: Request, current: str | None = None):
    s = request.app.state.settings
    if not s.update_feed_url:
        raise HTTPException(409, "no update feed is configured (Settings > Updates)")
    from app import __version__

    try:
        return updates.check(s.update_feed_url, current or __version__)
    except updates.UpdateError as e:
        raise HTTPException(502 if e.code == "UPDATE_FEED_UNREACHABLE" else 422, f"{e.code}: {e}")


@router.get("/midi/presets")
def midi_presets():
    """Named Vinahouse bass shapes with the 16-step pattern each one plays."""
    return midi_gen.bass_presets()


@router.get("/midi/styles")
def midi_styles():
    """Style presets: each carries the MidiSpec fields that give the genre's sound."""
    return styles.list_styles()


@router.post("/midi/import-chords")
def midi_import_chords(body: ChordImportRequest, request: Request):
    """Read a .mid file and return its tempo, key and a chord draft (one chord per half bar, merged)."""
    if body.data_b64:
        try:
            return midi_import.analyze(base64.b64decode(body.data_b64, validate=True))
        except (ValueError, binascii.Error):
            raise HTTPException(422, "the MIDI data is not valid")
        except midi_import.MidiImportError as e:
            raise HTTPException(422, str(e))
    try:
        cfg = request.app.state.settings  # generated files live under the projects root, which may sit outside the library folders
        path = ensure_within(body.path, [*cfg.read_roots, cfg.projects_root.resolve()])
        if path.suffix.lower() not in (".mid", ".midi") or not path.is_file():
            raise HTTPException(422, "choose a .mid or .midi file")
        return midi_import.analyze(path.read_bytes())
    except PathError as e:
        raise HTTPException(400, str(e))
    except midi_import.MidiImportError as e:
        raise HTTPException(422, str(e))


@router.get("/progressions")
def progressions(key: str | None = None, everything: bool = False):
    try:
        return harmony.library(key, everything)
    except ValueError as e:
        raise HTTPException(422, str(e))


@router.post("/theory/substitutions")
def substitutions(body: SubstitutionRequest):
    """Alternatives for each chord, aware of the key and of the chord that follows."""
    out = []
    try:
        for i, c in enumerate(body.chords):
            nxt = body.chords[i + 1] if i + 1 < len(body.chords) else None
            out.append({"chord": c, "suggestions": harmony.substitutions(c, body.key, nxt)})
    except ValueError as e:
        raise HTTPException(422, str(e))
    return out


@router.post("/midi/write")
def midi_write(body: MidiWriteRequest, request: Request):
    """Write an edited note list (from the piano roll) as a new .mid in the project's midi folder."""
    try:
        validate_id(body.project_id, "project_id")
    except PathError as e:
        raise HTTPException(400, str(e))
    if not body.notes:
        raise HTTPException(422, "there are no notes to write")
    safe = "".join(c if c.isalnum() or c in "_-" else "_" for c in body.name).strip("_")[:50] or "edited"
    folder = safe_join(request.app.state.settings.projects_root, body.project_id, "midi")
    folder.mkdir(parents=True, exist_ok=True)
    path, n = folder / f"{safe}.mid", 2
    while path.exists():  # never overwrite an earlier file
        path, n = folder / f"{safe}_{n}.mid", n + 1
    by_channel: dict[int, list[midi_gen.Note]] = {}
    for x in body.notes:
        by_channel.setdefault(x.channel, []).append(
            midi_gen.Note(round(x.start * body.ppqn), max(1, round(x.dur * body.ppqn)), x.pitch, x.vel, x.channel))
    tmap = [(p.beat, p.bpm) for p in body.tempo_map] or None
    from app.core.fsutil import atomic_write_bytes

    atomic_write_bytes(path, midi_gen.build_smf_channels(body.bpm, body.ppqn, by_channel, tmap))
    return {"path": str(path), "notes": len(body.notes)}


@router.get("/tracks/{track_id}/mashup-shift")
def mashup_shift(track_id: str, request: Request):
    """Pitch shifts this track has in saved arrangements, newest first, so generated MIDI can match them."""
    _track_or_404(request, track_id)
    root = request.app.state.settings.projects_root
    db = request.app.state.db
    found = []
    for f in sorted(root.glob("*/arrangements/*.json")) if root.is_dir() else []:
        try:
            doc = json.loads(f.read_text())
            lanes = doc["timeline"]["tracks"]
        except (OSError, ValueError, KeyError):
            continue
        for lane in lanes[:2]:
            if lane.get("track_id") == track_id:
                other = next((x["track_id"] for x in lanes[:2] if x.get("track_id") != track_id), None)
                other_t = db.get_track(other) if other else None
                found.append({"with_track": other, "with_title": other_t["title"] if other_t else None,
                              "shift_semitones": lane.get("key_shift_semitones", 0), "saved_at": f.stat().st_mtime})
    return sorted(found, key=lambda x: -x["saved_at"])


@router.get("/naming/preview")
def naming_preview(template: str):
    """What a file name template produces for sample tracks, or why it is invalid."""
    try:
        name = naming.render_name(template, naming.sample_values())
    except ValueError as e:
        raise HTTPException(422, str(e))
    if not name:
        raise HTTPException(422, "the name template produces an empty name")
    return {"name": name, "placeholders": list(naming.PLACEHOLDERS)}


# ---- named arrangement versions
MAX_VERSIONS = 50


def _versions_dir(request: Request, a: str, b: str) -> Path:
    ta = _track_or_404(request, a)
    _track_or_404(request, b)
    return safe_join(request.app.state.settings.projects_root, ta["project_id"], "arrangements", f"{a}__{b}.versions")


def _slug(name: str) -> str:
    s = "".join(c if c.isalnum() else "-" for c in name.lower()).strip("-")
    while "--" in s:
        s = s.replace("--", "-")
    return s[:40] or "version"


@router.get("/arrangements/{a}/{b}/versions")
def list_versions(a: str, b: str, request: Request):
    d = _versions_dir(request, a, b)
    out = []
    for f in sorted(d.glob("*.json")) if d.is_dir() else []:
        try:
            doc = json.loads(f.read_text())
            out.append({"slug": f.stem, "name": doc["name"], "saved_at": f.stat().st_mtime})
        except (OSError, ValueError, KeyError):
            continue
    return sorted(out, key=lambda v: -v["saved_at"])


@router.put("/arrangements/{a}/{b}/versions")
def save_version(a: str, b: str, body: VersionSave, request: Request):
    if body.doc.ids != [a, b]:
        raise HTTPException(422, "ids must match the URL")
    d = _versions_dir(request, a, b)
    slug = _slug(body.name)
    path = d / f"{slug}.json"
    if not path.exists() and d.is_dir() and len(list(d.glob("*.json"))) >= MAX_VERSIONS:
        raise HTTPException(409, f"a pair can keep up to {MAX_VERSIONS} versions; delete one first")
    atomic_write_json(path, {"name": body.name.strip(), "doc": body.doc.model_dump(mode="json")})
    return {"slug": slug, "name": body.name.strip()}


def _version_path(request: Request, a: str, b: str, slug: str) -> Path:
    try:
        validate_id(slug, "version")
    except PathError as e:
        raise HTTPException(400, str(e))
    return _versions_dir(request, a, b) / f"{slug}.json"


@router.get("/arrangements/{a}/{b}/versions/{slug}")
def get_version(a: str, b: str, slug: str, request: Request):
    p = _version_path(request, a, b, slug)
    try:
        return json.loads(p.read_text())["doc"]
    except (OSError, ValueError, KeyError):
        raise HTTPException(404, "version not found")


@router.delete("/arrangements/{a}/{b}/versions/{slug}")
def delete_version(a: str, b: str, slug: str, request: Request):
    p = _version_path(request, a, b, slug)
    if not p.is_file():
        raise HTTPException(404, "version not found")
    p.unlink()
    return {"ok": True}


# ---- interrupted jobs
@router.get("/interrupted-jobs")
def interrupted_jobs(request: Request):
    """Jobs that were running when the app or backend stopped and have not been re-run or dismissed."""
    return [_job_out(j) for j in request.app.state.db.list_interrupted()]


def _resume_one(request: Request, job: dict[str, Any]) -> dict[str, Any]:
    new = _submit(request, job["type"], job["params"], job["track_id"], job["project_id"])
    request.app.state.db.mark_resumed(job["job_id"], new["job_id"])
    return new


@router.post("/interrupted-jobs/resume")
def resume_all(request: Request):
    return [_resume_one(request, j) for j in request.app.state.db.list_interrupted()]


@router.post("/jobs/{job_id}/resume")
def resume_job(job_id: str, request: Request):
    job = request.app.state.db.get_job(job_id)
    if not job:
        raise HTTPException(404, "job not found")
    if job["error_code"] != "SIDECAR_RESTART" or job.get("resumed_by"):
        raise HTTPException(409, "only an interrupted job that has not been resumed can be resumed")
    return _resume_one(request, job)


@router.post("/jobs/{job_id}/dismiss")
def dismiss_job(job_id: str, request: Request):
    job = request.app.state.db.get_job(job_id)
    if not job:
        raise HTTPException(404, "job not found")
    request.app.state.db.mark_resumed(job_id, "dismissed")
    return {"ok": True}


@router.post("/interrupted-jobs/dismiss")
def dismiss_all(request: Request):
    rows = request.app.state.db.list_interrupted()
    for j in rows:
        request.app.state.db.mark_resumed(j["job_id"], "dismissed")
    return {"dismissed": len(rows)}


# ---- health check
@router.post("/jobs/health", status_code=202)
def run_health_check(body: HealthRequest, request: Request):
    return _submit(request, "health", body.model_dump(), None, None)


@router.get("/health")
def last_health(request: Request):
    return request.app.state.db.cache_get("health|last")
