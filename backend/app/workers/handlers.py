"""Job handlers shared by the HTTP API and the CLI."""
from __future__ import annotations

import glob
import shutil
import time
import uuid
from pathlib import Path
from typing import Any

from app.core.config import AUDIO_EXTENSIONS, STEM_NAMES
from app.core.fsutil import atomic_write_bytes, atomic_write_json, cache_key, ensure_within, safe_join, validate_id
from app.core.logging import get_logger
from app.schemas.models import MashupTimeline, MidiSpec, TrackAnalysis
from app.services import analysis, backup, dsp, health, ingest, library, melody, midi_gen, naming, stems
from app.workers.queue import Canceled, JobContext, JobError

log = get_logger("handlers")


def project_dir(ctx: JobContext, project_id: str) -> Path:
    validate_id(project_id, "project_id")
    p = safe_join(ctx.settings.projects_root, project_id)
    for sub in ("raw", "stems", "midi", "renders"):
        (p / sub).mkdir(parents=True, exist_ok=True)
    return p


def _track(ctx: JobContext, track_id: str) -> dict[str, Any]:
    validate_id(track_id, "track_id")
    t = ctx.db.get_track(track_id)
    if not t:
        raise JobError("TRACK_NOT_FOUND", f"unknown track {track_id}")
    return t


def load_analysis(track: dict[str, Any]) -> TrackAnalysis:
    if track["analysis"]:
        return TrackAnalysis.model_validate(track["analysis"])
    return TrackAnalysis(track_id=track["track_id"], sha256=track["sha256"])


def save_project_json(ctx: JobContext, project_id: str) -> None:
    pdir = project_dir(ctx, project_id)
    tracks = ctx.db.list_tracks(project_id)
    atomic_write_json(pdir / "project.json", {
        "project_id": project_id,
        "tracks": [{"track_id": t["track_id"], "title": t["title"], "sha256": t["sha256"],
                    "wav": t["wav_path"], "analysis": t["analysis"]} for t in tracks],
    })


def run_ingest(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    s = ctx.settings
    track_id = validate_id(p["track_id"], "track_id")
    src = ensure_within(p["path"], s.read_roots)
    ingest.check_source(src, AUDIO_EXTENSIONS)
    pdir = project_dir(ctx, p["project_id"])
    ctx.progress(0.05, "probing")
    meta = ingest.probe(src)
    ctx.check_cancel()
    ctx.progress(0.2, "normalizing")
    wav = pdir / "raw" / f"{track_id}.wav"
    ingest.normalize(src, wav, s.sample_rate)
    ctx.check_cancel()
    ctx.progress(0.6, "hashing")
    sha = ingest.sha256_pcm(wav)
    if p.get("dedupe"):
        dup = ctx.db.find_track_by_sha(sha)
        if dup:  # same audio already indexed: keep one copy, follow the file if it moved
            wav.unlink(missing_ok=True)
            moved = bool(dup["source_path"]) and not Path(dup["source_path"]).exists()
            if moved:
                ctx.db.update_track_source(dup["track_id"], str(src))
            p["_duplicate_of"] = dup["track_id"]
            p["_moved"] = moved
            return []
    ctx.progress(0.75, "measuring loudness")
    loud = ingest.loudness_report(wav)
    ctx.db.insert_track({
        "track_id": track_id, "project_id": p["project_id"], "sha256": sha,
        "title": p.get("title") or meta["tags"].get("title") or src.stem,
        "source_path": str(src), "wav_path": str(wav), "metadata": meta, "loudness": loud,
    })
    save_project_json(ctx, p["project_id"])
    return [str(wav)]


class _SubContext:
    """Maps a nested handler's 0..1 progress onto a slice of the parent job."""

    def __init__(self, ctx: JobContext, lo: float, hi: float, label: str):
        self._ctx, self._lo, self._hi, self._label = ctx, lo, hi, label
        self.settings, self.db, self.job_id = ctx.settings, ctx.db, ctx.job_id
        self.check_cancel, self.register_proc = ctx.check_cancel, ctx.register_proc

    def progress(self, fraction: float, message: str = "") -> None:
        self._ctx.progress(self._lo + (self._hi - self._lo) * fraction, f"{self._label}: {message}")


def run_scan(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    """Index a folder: ingest every audio file not already in the library, then analyze it."""
    s = ctx.settings
    root = ensure_within(p["path"], s.read_roots)
    if not root.is_dir():
        raise JobError("NOT_A_FOLDER", f"not a folder: {root}")
    validate_id(p["project_id"], "project_id")
    known = {t["source_path"] for t in ctx.db.list_tracks() if t["source_path"]}
    everything = list(library.iter_audio_files(root, AUDIO_EXTENSIONS, p.get("recursive", True)))
    files = [f for f in everything if str(f.resolve()) not in known]
    ctx.progress(0.0, f"found {len(files)} new file{'s' if len(files) != 1 else ''}")
    added: list[str] = []
    failed: list[str] = []
    moved = dupes = 0
    for i, f in enumerate(files):
        ctx.check_cancel()
        lo, hi = i / len(files), (i + 1) / len(files)
        track_id = uuid.uuid4().hex[:12]
        try:
            ip = {"path": str(f), "project_id": p["project_id"], "track_id": track_id, "dedupe": True}
            run_ingest(_SubContext(ctx, lo, lo + (hi - lo) * (0.5 if p.get("analyze", True) else 1), f.name), ip)
            if ip.get("_duplicate_of"):
                moved += ip["_moved"]
                dupes += not ip["_moved"]
                continue
            added.append(track_id)
            if p.get("analyze", True):
                try:
                    run_analyze(_SubContext(ctx, lo + (hi - lo) * 0.5, hi, f.name), {"track_id": track_id})
                except Canceled:
                    raise
                except Exception as e:  # analysis is advisory: keep the track, report it
                    log.warning("scan: analysis failed for %s: %s", f, e)
        except Canceled:
            raise
        except Exception as e:
            failed.append(f.name)
            log.warning("scan: skipped %s: %s", f, e)
    known_n = len(everything) - len(files)
    parts = [f"indexed {len(added)}", f"already known {known_n + dupes}"]
    if moved:
        parts.append(f"moved {moved}")
    if failed:
        parts.append(f"failed {len(failed)} ({', '.join(failed[:3])}{'…' if len(failed) > 3 else ''})")
    ctx.final_message = ", ".join(parts)
    return added


def run_separate(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    s = ctx.settings
    t = _track(ctx, p["track_id"])
    pdir = project_dir(ctx, t["project_id"])
    key = cache_key(t["sha256"], "stems", {"model": s.stem_model, "version": s.stem_version})
    final = pdir / "stems" / key[:16]

    if not p.get("force"):
        hit = ctx.db.cache_get(key)
        if hit and stems.has_all_stems(Path(hit["dir"])):
            src = Path(hit["dir"])
            if src != final:  # cached by another project: materialise a copy here
                tmp = final.with_name(final.name + ".tmp")
                shutil.rmtree(tmp, ignore_errors=True)
                shutil.copytree(src, tmp)
                from app.core.fsutil import publish_dir
                publish_dir(tmp, final)
            ctx.progress(1.0, "cache hit")
            return [str(final / f"{n}.wav") for n in STEM_NAMES]

    stems.separate(s, Path(t["wav_path"]), final, ctx.progress, ctx.check_cancel, ctx.register_proc)
    ctx.db.cache_put(key, "stems", {"dir": str(final), "model": s.stem_model})
    return [str(final / f"{n}.wav") for n in STEM_NAMES]


def run_analyze(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    s = ctx.settings
    t = _track(ctx, p["track_id"])
    key = cache_key(t["sha256"], "analysis", {"version": s.analysis_version})
    result = None if p.get("force") else ctx.db.cache_get(key)
    if result:
        ctx.progress(0.9, "cache hit")
    else:
        result = analysis.analyze_audio(Path(t["wav_path"]), ctx.progress)
        ctx.db.cache_put(key, "analysis", result)
    # Merge: manual overrides and hand-edited chords survive re-analysis.
    cur = load_analysis(t)
    fields = {k: result[k] for k in ("bpm_detected", "key_detected", "downbeat_detected", "beats")}
    if not cur.chords_edited:
        from app.services.midi_gen import fill_chord_midi_notes
        from app.schemas.models import ChordEvent
        fields["chords"] = fill_chord_midi_notes([ChordEvent(**c) for c in result["chords"]])
    merged = cur.model_copy(update=fields)
    ctx.db.set_analysis(t["track_id"], merged.model_dump(mode="json"))
    save_project_json(ctx, t["project_id"])
    return []


def run_midi(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    spec = MidiSpec.model_validate(p["spec"])
    pdir = project_dir(ctx, p["project_id"])
    if not spec.chords and p.get("track_id"):
        spec = spec.model_copy(update={"chords": load_analysis(_track(ctx, p["track_id"])).chords})
    if p.get("use_track_tempo_map") and p.get("track_id"):
        from app.services import grid
        from app.schemas.models import TempoPoint

        an = load_analysis(_track(ctx, p["track_id"]))
        points = grid.tempo_map_from_beats(an.beats, an.downbeat_sec, an.bpm)
        spec = spec.model_copy(update={"tempo_map": [TempoPoint(**x) for x in points],
                                       "bpm": points[0]["bpm"] if points else spec.bpm})
    ctx.progress(0.3, "building midi")
    out_dir = pdir / "midi"
    if p.get("draft"):
        out_dir = pdir / "midi_draft"
        shutil.rmtree(out_dir, ignore_errors=True)
    files = midi_gen.generate_midi_files(spec, out_dir, p.get("name", "mashup"))
    return [str(f) for f in files]


def run_render(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    tl = MashupTimeline.model_validate(p["timeline"])
    pdir = project_dir(ctx, tl.project_id)
    analyses, dirs, lufs = {}, {}, {}
    for tt in tl.tracks:
        t = _track(ctx, tt.track_id)
        analyses[tt.track_id] = load_analysis(t)
        lufs[tt.track_id] = (t["loudness"] or {}).get("lufs")
        key = cache_key(t["sha256"], "stems", {"model": ctx.settings.stem_model, "version": ctx.settings.stem_version})
        hit = ctx.db.cache_get(key)
        if not hit or not stems.has_all_stems(Path(hit["dir"])):
            raise JobError("STEMS_MISSING", f"track {tt.track_id} has not been separated yet")
        dirs[tt.track_id] = Path(hit["dir"])
    mode = p.get("mode", "preview")
    fmt = p.get("format", "wav24")
    name = p.get("name") or ctx.job_id
    if p.get("name_template") and mode != "quick":
        first, second = (_track(ctx, tt.track_id) for tt in tl.tracks[:2]) if len(tl.tracks) >= 2 else (_track(ctx, tl.tracks[0].track_id),) * 2
        a = analyses[tl.tracks[0].track_id]
        values = {"title_a": first["title"] or "A", "title_b": second["title"] or "B", "bpm": f"{tl.target_bpm:g}",
                  "key": a.key or "nokey", "camelot": a.camelot or "", "date": time.strftime("%Y-%m-%d"),
                  "time": time.strftime("%H%M"), "format": fmt}
        base = naming.render_name(p["name_template"], values) or ctx.job_id
        renders = pdir / "renders"
        name = naming.unique(base, lambda n: (renders / f"bundle_{n}").exists() or any(renders.glob(f"{glob.escape(n)}_preview.*")))
    else:
        validate_id(name, "render name")
    window = (float(p.get("from_bar", 1.0)), float(p.get("bars", 16.0))) if mode == "quick" else None
    return dsp.render_timeline(tl, analyses, dirs, pdir, name, mode,
                               ctx.settings.sample_rate, ctx.progress, ctx.check_cancel, ctx.register_proc, lufs, fmt, window)


def run_melody(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    """Vocal stem -> melody .mid on the track's own tempo grid."""
    t = _track(ctx, p["track_id"])
    an = load_analysis(t)
    if not an.bpm:
        raise JobError("BPM_MISSING", "analyze the track or set its BPM first")
    key = cache_key(t["sha256"], "stems", {"model": ctx.settings.stem_model, "version": ctx.settings.stem_version})
    hit = ctx.db.cache_get(key)
    if not hit or not stems.has_all_stems(Path(hit["dir"])):
        raise JobError("STEMS_MISSING", "separate the stems first")
    notes = melody.extract_melody(Path(hit["dir"]) / "vocals.wav", an.bpm, an.downbeat_sec, 480,
                                  p.get("quantize", "1/16"), ctx.progress, ctx.check_cancel)
    name = "".join(c if c.isalnum() or c in "_-" else "_" for c in (p.get("name") or t["title"] or "track"))[:40]
    out = project_dir(ctx, t["project_id"]) / "midi" / f"{name}_melody.mid"
    atomic_write_bytes(out, midi_gen.build_smf(an.bpm, 480, "Vocal Melody", notes))
    ctx.final_message = f"{len(notes)} notes"
    return [str(out)]


def run_health(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    results = health.run_checks(ctx.settings, ctx.db, ctx.progress, ctx.check_cancel, bool(p.get("deep")))
    ctx.db.cache_put("health|last", "health", {"at": time.time(), "deep": bool(p.get("deep")), "results": results})
    ctx.final_message = health.summary(results)
    return []


def run_cleanup_preview(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    """Render the cleaned vocal stem so the UI can A/B it. Shares its cache with mashup renders."""
    t = _track(ctx, p["track_id"])
    key = cache_key(t["sha256"], "stems", {"model": ctx.settings.stem_model, "version": ctx.settings.stem_version})
    hit = ctx.db.cache_get(key)
    if not hit or not stems.has_all_stems(Path(hit["dir"])):
        raise JobError("STEMS_MISSING", "separate the stems first")
    pdir = project_dir(ctx, t["project_id"])
    out_dir = pdir / "renders" / "_stretch"
    out_dir.mkdir(parents=True, exist_ok=True)
    ck = cache_key(t["sha256"], "vocal_cleanup", {"preset": p["preset"]})
    out = out_dir / f"{ck[:20]}.wav"
    if not out.exists():
        ctx.progress(0.2, f"cleaning vocals ({p['preset']})")
        dsp.apply_vocal_cleanup(Path(hit["dir"]) / "vocals.wav", out, p["preset"], ctx.register_proc)
    return [str(Path(hit["dir"]) / "vocals.wav"), str(out)]


def _within(ctx: JobContext, path: str) -> Path:
    return ensure_within(path, ctx.settings.read_roots)


def run_backup(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    dest = _within(ctx, p["path"])
    if dest.suffix.lower() != ".zip":
        dest = dest.with_name(dest.name + ".zip")
    info = backup.create_backup(ctx.settings, ctx.db, dest, bool(p.get("include_audio")), ctx.progress, ctx.check_cancel)
    ctx.final_message = f"{info['tracks']} tracks, {info['files']} files, {info['bytes'] / 1e6:.1f} MB"
    return [str(dest)]


def run_restore(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    try:
        r = backup.restore_backup(ctx.settings, ctx.db, _within(ctx, p["path"]), ctx.progress, ctx.check_cancel)
    except backup.BackupError as e:
        raise JobError(e.code, str(e)) from e
    msg = f"restored {r['tracks']} tracks"
    if r["rebuilt_audio"]:
        msg += f", rebuilt audio for {r['rebuilt_audio']}"
    if r["missing_audio"]:
        msg += f", {r['missing_audio']} without audio (re-import them)"
    ctx.final_message = msg
    return []


def run_benchmark(ctx: JobContext, p: dict[str, Any]) -> list[str]:
    """Time a real stem separation on 20 s of synthetic audio with the configured model and device."""
    import shutil
    import tempfile
    import time

    import numpy as np
    import soundfile as sf

    s = ctx.settings
    secs, sr = 20, s.sample_rate
    t = np.arange(secs * sr) / sr
    rng = np.random.default_rng(0)
    mono = 0.3 * np.sin(2 * np.pi * 110 * t) + 0.2 * np.sin(2 * np.pi * 440 * t) + 0.05 * rng.standard_normal(t.size)
    tmp = Path(tempfile.mkdtemp(prefix="tvr-bench-", dir=s.data_dir))
    device_used = {"name": "?"}

    def prog(f: float, msg: str = "") -> None:
        if " on " in msg:
            device_used["name"] = msg.rsplit(" on ", 1)[1]
        ctx.progress(f, msg)

    try:
        wav = tmp / "bench.wav"
        sf.write(str(wav), np.stack([mono, mono], axis=1).astype("float32"), sr, subtype="PCM_16")
        t0 = time.perf_counter()
        stems.separate(s, wav, tmp / "out", prog, ctx.check_cancel, ctx.register_proc)
        wall = time.perf_counter() - t0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    speed = secs / wall
    result = {"model": s.stem_model, "device_setting": s.device, "device": device_used["name"], "audio_sec": secs,
              "wall_sec": round(wall, 2), "speed": round(speed, 2), "minutes_per_4min_track": round(240 / speed / 60, 2),
              "at": time.time()}
    ctx.db.cache_put(f"benchmark|{s.stem_model}|{s.device}", "benchmark", result)
    ctx.final_message = f"{speed:.1f}x real time on {device_used['name']} (about {240 / speed:.0f} s per 4-minute track)"
    return []


HANDLERS = {
    "ingest": run_ingest, "separate": run_separate, "analyze": run_analyze,
    "midi": run_midi, "render": run_render, "scan": run_scan, "cleanup_preview": run_cleanup_preview, "melody": run_melody, "backup": run_backup, "restore": run_restore, "benchmark": run_benchmark, "health": run_health,
}
