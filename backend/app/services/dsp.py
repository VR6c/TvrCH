"""Per-stem Rubber Band stretch/pitch, vocal cleanup, non-destructive mashup bounce (FR-12..15).

Source files are never modified: stretched stems are cached under renders/_stretch/.
Bars are 1-based and 4/4 throughout.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from typing import Callable

import numpy as np
import soundfile as sf

from app.core.config import STEM_NAMES
from app.core.fsutil import atomic_write_json, cache_key, publish_dir
from app.services import effects, fl_template
from app.schemas.models import MashupTimeline, StemState, TimelineTrack, TrackAnalysis

FADE_SEC = 0.005
OUT_SUBTYPE = "PCM_24"

# (extension, ffmpeg output args). Sources are always 24-bit WAV written by us.
ENCODERS: dict[str, tuple[str, list[str]]] = {
    "wav24": (".wav", []),
    "wav16": (".wav", ["-af", "aresample=dither_method=triangular", "-c:a", "pcm_s16le"]),
    "flac": (".flac", ["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24"]),
    "mp3": (".mp3", ["-c:a", "libmp3lame", "-b:a", "320k"]),
    "aac": (".m4a", ["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"]),
}

CLEANUP_FILTERS = {
    "light": "highpass=f=100,agate=threshold=0.01:ratio=1.5:attack=5:release=150",
    "heavy": "highpass=f=140,agate=threshold=0.03:ratio=3:attack=3:release=100",
}


class DspError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def rubberband_available() -> bool:
    return shutil.which("rubberband") is not None


def _run(cmd: list[str], register_proc: Callable[[subprocess.Popen | None], None]) -> None:
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    register_proc(proc)
    try:
        _, err = proc.communicate()
    finally:
        register_proc(None)
    if proc.returncode != 0:
        raise DspError("DSP_FAILED", err.decode(errors="replace")[-400:])


def write_audio(base: Path, data: np.ndarray, sr: int, fmt: str, register_proc) -> Path:
    """Write `data` as base + the format's extension (atomically); returns the final path."""
    ext, args = ENCODERS[fmt]
    final = base.with_name(base.name + ext)
    if fmt == "wav24":
        tmp = final.with_name(f".{final.stem}.part.wav")
        sf.write(str(tmp), data, sr, subtype=OUT_SUBTYPE)
        tmp.replace(final)
        return final
    src = base.with_name(f".{base.name}.src.wav")
    tmp = final.with_name(f".{final.stem}.part{ext}")
    try:
        sf.write(str(src), data, sr, subtype=OUT_SUBTYPE)
        _run(["ffmpeg", "-y", "-v", "error", "-i", str(src), *args, str(tmp)], register_proc)
        tmp.replace(final)
    finally:
        src.unlink(missing_ok=True)
        tmp.unlink(missing_ok=True)
    return final


def stretch_pitch(src: Path, dst: Path, time_ratio: float, semitones: float, register_proc) -> None:
    """time_ratio = output duration / input duration (Rubber Band -t)."""
    if not rubberband_available():
        raise DspError("RUBBERBAND_MISSING", "rubberband CLI not found (brew install rubberband)")
    tmp = dst.with_name(f".{dst.stem}.part.wav")
    _run(["rubberband", "-q", "-t", f"{time_ratio:.6f}", "-p", f"{semitones:.4f}", str(src), str(tmp)], register_proc)
    tmp.replace(dst)


def apply_vocal_cleanup(src: Path, dst: Path, preset: str, register_proc) -> None:
    tmp = dst.with_name(f".{dst.stem}.part.wav")
    if preset in ("spectral", "denoise", "dereverb"):  # high-pass first, then the spectral stage
        stage = {"spectral": effects.spectral_gate, "denoise": effects.denoise, "dereverb": effects.dereverb}[preset]
        hp = dst.with_name(f".{dst.stem}.hp.wav")
        try:
            _run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-af", "highpass=f=100", "-c:a", "pcm_f32le", str(hp)],
                 register_proc)
            audio, sr = sf.read(str(hp), dtype="float32", always_2d=True)
        finally:
            hp.unlink(missing_ok=True)
        sf.write(str(tmp), stage(audio, sr), sr, subtype=OUT_SUBTYPE)
        tmp.replace(dst)
        return
    _run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-af", CLEANUP_FILTERS[preset], "-c:a", "pcm_s24le", str(tmp)],
         register_proc)
    tmp.replace(dst)


def _gain_curve(st: StemState, n: int, sr: int, start_bar: float, bar_sec: float) -> np.ndarray | float:
    base = st.gain_db
    if not st.envelope:
        return 10 ** (base / 20)
    pts = sorted(st.envelope)
    bars = start_bar + (np.arange(n) / sr) / bar_sec
    db = np.interp(bars, [p[0] for p in pts], [p[1] for p in pts]) + base
    return 10 ** (db / 20)


def _audible(track: TimelineTrack, stem: str) -> bool:
    st = track.stems.get(stem, StemState())
    if st.mute:
        return False
    any_solo = any(s.solo for s in track.stems.values())
    return st.solo or not any_solo


SEGMENT_GRID_SEC = 4.0
SEGMENT_MARGIN_SEC = 0.3


def _segment(work: Path, sr: int, ratio: float, shift: float, a0: int, n: int, stretch_dir: Path, cache_id: str,
             register_proc) -> np.ndarray:
    """Samples [a0, a0+n) of a stem *after* time-stretch and pitch shift, stretching only the part needed.

    Used for quick auditions: stretching a whole track to hear 16 bars is wasteful. The source is cut on a 4 s grid
    (so neighbouring auditions share cache files) with a margin for the stretcher's start-up.
    """
    if abs(ratio - 1) <= 1e-4 and abs(shift) <= 1e-4:
        data, _ = sf.read(str(work), start=max(a0, 0), frames=n, dtype="float32", always_2d=True)
        return data
    s0, s1 = a0 / sr, (a0 + n) / sr
    g0 = max(0.0, np.floor((s0 / ratio - SEGMENT_MARGIN_SEC) / SEGMENT_GRID_SEC) * SEGMENT_GRID_SEC)
    g1 = np.ceil((s1 / ratio + SEGMENT_MARGIN_SEC) / SEGMENT_GRID_SEC) * SEGMENT_GRID_SEC
    seg = stretch_dir / f"seg_{cache_key(cache_id, 'segment', {'g0': g0, 'g1': g1, 'ratio': round(ratio, 6), 'shift': shift})[:20]}.wav"
    if not seg.exists():
        raw, _ = sf.read(str(work), start=int(g0 * sr), frames=int((g1 - g0) * sr), dtype="float32", always_2d=True)
        tmp = seg.with_name(f".{seg.stem}.in.wav")
        try:
            sf.write(str(tmp), raw, sr, subtype=OUT_SUBTYPE)
            stretch_pitch(tmp, seg, ratio, shift, register_proc)
        finally:
            tmp.unlink(missing_ok=True)
    data, _ = sf.read(str(seg), dtype="float32", always_2d=True)
    off = int(round((s0 - g0 * ratio) * sr))
    return data[max(off, 0):max(off, 0) + n]


def _edge_envelope(pos: np.ndarray, length_sec: float, fade_in_sec: float, fade_out_sec: float) -> np.ndarray:
    """Gain for samples `pos` seconds into a region: a 5 ms click-guard at both ends plus optional musical fades."""
    env = np.minimum(np.clip(pos / FADE_SEC, 0, 1), np.clip((length_sec - pos) / FADE_SEC, 0, 1))
    if fade_in_sec > 0:
        env = env * np.sin(np.clip(pos / fade_in_sec, 0, 1) * np.pi / 2)
    if fade_out_sec > 0:
        env = env * np.sin(np.clip((length_sec - pos) / fade_out_sec, 0, 1) * np.pi / 2)
    return env.astype(np.float32)


def render_timeline(
    timeline: MashupTimeline,
    analyses: dict[str, TrackAnalysis],
    stem_dirs: dict[str, Path],
    project_dir: Path,
    name: str,
    mode: str,
    sample_rate: int,
    progress: Callable[[float, str], None],
    check_cancel: Callable[[], None],
    register_proc: Callable[[subprocess.Popen | None], None],
    loudness_lufs: dict[str, float | None] | None = None,
    fmt: str = "wav24",
    window: tuple[float, float] | None = None,
) -> list[str]:
    """Bounce the timeline. mode: preview (stereo mix), bundle (aligned stems + mix + project), quick (a short
    16-bit audition of `window` = (from_bar, bars), built without stretching whole tracks)."""
    quick = mode == "quick"
    if quick and window is None:
        raise DspError("NO_WINDOW", "a quick render needs a window")
    target = timeline.target_bpm
    match_db = effects.loudness_match_gains(loudness_lufs or {}) if timeline.match_loudness else {}
    bar_sec = 240.0 / target
    ends = [r.start_bar - 1 + r.length_bars for t in timeline.tracks for r in t.regions]
    if not ends:
        raise DspError("EMPTY_TIMELINE", "timeline has no regions")
    w0 = (window[0] - 1) if quick else 0.0
    w1 = w0 + window[1] if quick else float("inf")
    if quick:
        if not any(r.start_bar - 1 < w1 and r.start_bar - 1 + r.length_bars > w0 for t in timeline.tracks for r in t.regions):
            raise DspError("NOTHING_IN_WINDOW", "no regions play in that part of the timeline")
        total = int(np.ceil(window[1] * bar_sec * sample_rate))
        fmt = "wav16"
    else:
        total = int(np.ceil(max(ends) * bar_sec * sample_rate)) + sample_rate // 10
    mix = np.zeros((total, 2), dtype=np.float32)

    renders = project_dir / "renders"
    stretch_dir = renders / "_stretch"
    stretch_dir.mkdir(parents=True, exist_ok=True)
    bundle_tmp = renders / f".{name}.tmp"
    if mode == "bundle":
        shutil.rmtree(bundle_tmp, ignore_errors=True)
        (bundle_tmp / "stems").mkdir(parents=True)

    jobs = [(t, s) for t in timeline.tracks for s in STEM_NAMES]
    try:
        for i, (track, stem) in enumerate(jobs):
            check_cancel()
            progress(0.05 + 0.85 * i / len(jobs), f"{track.track_id}:{stem}")
            an = analyses[track.track_id]
            if not an.bpm:
                raise DspError("BPM_MISSING", f"track {track.track_id} has no BPM; analyze or set an override")
            if track.only_stem and stem != track.only_stem:
                continue  # a layer contributes a single stem
            if not _audible(track, stem) and mode in ("preview", "quick"):
                continue
            src = stem_dirs[track.track_id] / f"{stem}.wav"
            ratio = an.bpm / target
            work = src
            if stem == "vocals" and timeline.vocal_cleanup != "none":
                k = cache_key(an.sha256, "vocal_cleanup", {"preset": timeline.vocal_cleanup})
                work = stretch_dir / f"{k[:20]}.wav"
                if not work.exists():
                    apply_vocal_cleanup(src, work, timeline.vocal_cleanup, register_proc)
            st = track.stems.get(stem, StemState())
            eq = (st.eq_low_db, st.eq_mid_db, st.eq_high_db)
            cleanup_id = timeline.vocal_cleanup if stem == "vocals" else "none"
            if quick:
                audio = None
                if sf.info(str(work)).samplerate != sample_rate:
                    raise DspError("SAMPLE_RATE_MISMATCH", f"{work.name} is not {sample_rate} Hz")
                sr = sample_rate
                seg_id = f"{an.sha256}|{stem}|{cleanup_id}"

                def fetch(a0: int, n: int, work=work, ratio=ratio, shift=track.key_shift_semitones, seg_id=seg_id) -> np.ndarray:
                    seg = _segment(work, sample_rate, ratio, shift, a0, n, stretch_dir, seg_id, register_proc)
                    return effects.three_band_eq(seg, sample_rate, *eq)
            else:
                if abs(ratio - 1) > 1e-4 or abs(track.key_shift_semitones) > 1e-4:
                    k = cache_key(an.sha256, "stretch", {
                        "stem": stem, "ratio": round(ratio, 6), "shift": track.key_shift_semitones, "cleanup": cleanup_id})
                    cached = stretch_dir / f"{k[:20]}.wav"
                    if not cached.exists():
                        stretch_pitch(work, cached, ratio, track.key_shift_semitones, register_proc)
                    work = cached
                audio, sr = sf.read(str(work), dtype="float32", always_2d=True)
                if sr != sample_rate:
                    raise DspError("SAMPLE_RATE_MISMATCH", f"{work.name} is {sr} Hz, expected {sample_rate}")
                audio = effects.three_band_eq(audio, sr, *eq)  # one pass over the whole stem: no filter start-up clicks

                def fetch(a0: int, n: int, audio=audio) -> np.ndarray:
                    return audio[a0:a0 + n]
            lane = np.zeros_like(mix)
            for r in track.regions:
                rs = r.start_bar - 1
                ov0, ov1 = max(rs, w0), min(rs + r.length_bars, w1)
                if ov1 <= ov0:
                    continue
                src_off = r.source_offset_bars + (ov0 - rs)
                a0 = int(round((an.downbeat_sec * ratio + src_off * bar_sec) * sr))
                chunk = fetch(a0, int(round((ov1 - ov0) * bar_sec * sr)))
                if chunk.shape[0] == 0:
                    continue
                n = chunk.shape[0]
                g = _gain_curve(st, n, sr, ov0 + 1, bar_sec)
                chunk = chunk * (g.astype(np.float32).reshape(-1, 1) if isinstance(g, np.ndarray) else np.float32(g))
                pos = (ov0 - rs) * bar_sec + np.arange(n) / sr
                chunk = chunk * _edge_envelope(pos, r.length_bars * bar_sec, r.fade_in_bars * bar_sec, r.fade_out_bars * bar_sec)[:, None]
                p0 = int(round((ov0 - w0) * bar_sec * sr))
                end = min(p0 + n, total)
                if end > p0:
                    lane[p0:end] += chunk[: end - p0]
            if track.track_id in match_db:
                lane *= np.float32(10 ** (match_db[track.track_id] / 20))
            t_index = [t.track_id for t in timeline.tracks].index(track.track_id)
            for mk in timeline.markers:
                g = effects.swap_gain(total, sr, bar_sec, mk.bar - w0, mk.length_bars, mk.preset, incoming=t_index >= 1) if t_index < 2 else None
                if g is not None:
                    lane *= g[:, None]
            if mode == "bundle":
                write_audio(bundle_tmp / "stems" / f"{track.track_id}_{stem}", lane, sr, fmt, register_proc)
            if _audible(track, stem):
                mix += lane
            del lane, audio

        for mk in timeline.markers:  # risers are part of the stereo mix only, never of the aligned stems
            rel = mk.bar - w0  # marker position relative to the start of what we render
            if rel < 1:
                continue
            end = int(round((rel - 1) * bar_sec * sample_rate))
            span = int(round(mk.length_bars * bar_sec * sample_rate))
            if mk.preset == "filter_sweep":
                effects.filter_sweep(mix, sample_rate, end - span, end)
            elif mk.preset == "drum_roll":
                mix += effects.drum_roll(total, sample_rate, bar_sec, rel, mk.length_bars)
        peak = float(np.abs(mix).max())
        if peak > 0.89:  # keep headroom at ~ -1 dBFS
            mix *= np.float32(0.89 / peak)
        progress(0.95, "writing preview")
        if quick:
            return [str(write_audio(renders / f"{name}_quick", mix, sample_rate, fmt, register_proc))]
        if mode == "preview":
            return [str(write_audio(renders / f"{name}_preview", mix, sample_rate, fmt, register_proc))]

        write_audio(bundle_tmp / "preview", mix, sample_rate, fmt, register_proc)
        midi_src = project_dir / "midi"
        if midi_src.is_dir():
            shutil.copytree(midi_src, bundle_tmp / "midi")
        atomic_write_json(bundle_tmp / "project.json", {
            "timeline": timeline.model_dump(mode="json"),
            "tracks": {k: v.model_dump(mode="json") for k, v in analyses.items()},
            "sample_rate": sample_rate,
            "loudness_match_db": match_db,
            "audio_format": fmt,
        })
        fl_template.write_fl_template(bundle_tmp, timeline, target, ENCODERS[fmt][0])
        final = renders / f"bundle_{name}"
        publish_dir(bundle_tmp, final)
        return sorted(str(p) for p in final.rglob("*") if p.is_file())
    finally:
        shutil.rmtree(bundle_tmp, ignore_errors=True)  # no partial bundles on cancel/failure
