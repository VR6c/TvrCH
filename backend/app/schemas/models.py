from __future__ import annotations

from typing import Literal

import numpy as np
from pydantic import BaseModel, Field, computed_field

BassMode = Literal["offbeat_donk", "drop_anchor_em", "drop_anchor_g", "root_sustained"]
JobType = Literal["ingest", "separate", "analyze", "midi", "render", "scan", "cleanup_preview", "melody", "backup", "restore", "benchmark", "health"]
JobStatus = Literal["queued", "running", "completed", "failed", "canceled"]


class ChordEvent(BaseModel):
    bar: int = Field(ge=1, description="1-based bar number")
    beats: float = Field(default=4.0, gt=0, description="duration in beats")
    symbol: str
    beat_offset: float = Field(default=0.0, ge=0, description="start offset inside the bar, in beats")
    midi_notes: list[int] = Field(default_factory=list)


class Cue(BaseModel):
    sec: float = Field(ge=0, description="position in the track's audio, seconds")
    label: str = Field(max_length=40)


class TrackAnalysis(BaseModel):
    track_id: str
    sha256: str
    bpm_detected: float | None = None
    bpm_override: float | None = None
    bpm_scale: Literal[0.5, 1.0, 2.0] = 1.0  # half-/double-time toggle (FR-07)
    key_detected: str | None = None
    key_override: str | None = None
    downbeat_detected: float | None = None
    downbeat_override: float | None = None
    beats: list[float] = Field(default_factory=list)
    chords: list[ChordEvent] = Field(default_factory=list)
    chords_edited: bool = False
    cues: list[Cue] = Field(default_factory=list)

    # Manual overrides always win (spec 2.4).
    @computed_field  # type: ignore[prop-decorator]
    @property
    def bpm(self) -> float | None:
        base = self.bpm_override if self.bpm_override is not None else self.bpm_detected
        return None if base is None else round(base * self.bpm_scale, 3)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def key(self) -> str | None:
        return self.key_override or self.key_detected

    @computed_field  # type: ignore[prop-decorator]
    @property
    def downbeat_sec(self) -> float:
        if self.downbeat_override is not None:
            return self.downbeat_override
        return self.downbeat_detected or 0.0

    @computed_field  # type: ignore[prop-decorator]
    @property
    def bar_confidence(self) -> list[float]:
        """Per-bar confidence (0..1) that the drawn grid matches the detected beats."""
        from app.services.grid import bar_confidence

        return bar_confidence(self.beats, self.bpm_override or self.bpm_detected, self.downbeat_sec)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def tempo_drift_pct(self) -> float | None:
        """How far the beats wander from one constant tempo, as % of a beat (largest slow excursion).

        The beat tracker snaps beats to ~23 ms frames and is unreliable on the first and last beats, so the first
        and last two are ignored and the residuals from a straight-line fit are averaged over 16 beats. A steady
        track then reads under 1%; a tempo that sways or ramps reads in the tens. Above ~3% the grid is suspect.
        """
        b = np.asarray(self.beats, dtype=float)
        if len(b) < 24:
            return None
        iv = np.diff(b)
        med = float(np.median(iv))
        steps = np.round(iv / med)  # skipped beats become whole-beat steps, doubled ones are dropped
        keep = steps >= 1
        idx = np.concatenate([[0.0], np.cumsum(steps[keep])])
        t = np.concatenate([[b[0]], b[1:][keep]])[2:-2]
        idx = idx[2:-2]
        if len(t) < 16:
            return None
        slope, icpt = np.polyfit(idx, t, 1)
        res = t - (slope * idx + icpt)
        smooth = np.convolve(res, np.ones(16) / 16, mode="valid")
        return round(float(np.abs(smooth).max() / slope * 100), 2)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def camelot(self) -> str | None:
        from app.services.theory import camelot

        return camelot(self.key) if self.key else None


class AnalysisOverrides(BaseModel):
    bpm_override: float | None = Field(default=None, gt=20, lt=400)
    bpm_scale: Literal[0.5, 1.0, 2.0] | None = None
    key_override: str | None = None
    downbeat_override: float | None = Field(default=None, ge=0)
    chords: list[ChordEvent] | None = None
    cues: list[Cue] | None = Field(default=None, max_length=64)
    clear: list[Literal["bpm_override", "key_override", "downbeat_override"]] = Field(default_factory=list)


class TempoPoint(BaseModel):
    beat: float = Field(ge=0)
    bpm: float = Field(gt=20, lt=400)


class MidiSpec(BaseModel):
    bpm: float = Field(default=140.0, gt=20, lt=400)
    ppqn: int = 480
    bars: int = Field(default=8, ge=1, le=512)
    chords: list[ChordEvent] = Field(default_factory=list)
    bass_mode: BassMode = "offbeat_donk"
    bass_octave: int = Field(default=2, ge=0, le=6)
    include_sidechain_trigger: bool = False
    chord_octave: int = Field(default=4, ge=1, le=7)
    inversion: int = Field(default=0, ge=0, le=3)
    outputs: list[Literal["chords", "bass", "lead", "counter", "combined"]] = Field(default_factory=lambda: ["chords", "bass"])
    voicing: Literal["close", "spread", "drop2", "power"] = "close"
    chord_style: Literal["block", "arp_up", "arp_down", "arp_updown", "alberti"] = "block"
    arp_rate: Literal[0.5, 0.25] = 0.25  # beats per arpeggio step: 1/8 or 1/16
    lead_style: Literal["pluck", "stab", "sustained"] = "pluck"
    lead_octave: int = Field(default=5, ge=3, le=7)
    key: str | None = None  # lead scale; inferred from the chords when empty
    seed: int = 1  # same seed + same inputs -> identical lead (NFR-03)
    bass_preset: str | None = None  # a named bass shape from the preset library (overrides bass_mode patterning)
    transpose: int = Field(default=0, ge=-24, le=24)  # semitones, applied to every pitched part (not the kick)
    tempo_map: list[TempoPoint] = Field(default_factory=list)  # tempo changes for tracks that do not hold one BPM


class StemState(BaseModel):
    gain_db: float = 0.0
    mute: bool = False
    solo: bool = False
    envelope: list[tuple[float, float]] = Field(default_factory=list, description="(bar, gain_db) points")
    eq_low_db: float = Field(default=0.0, ge=-12, le=12)   # shelf @ 120 Hz
    eq_mid_db: float = Field(default=0.0, ge=-12, le=12)   # bell @ 1 kHz
    eq_high_db: float = Field(default=0.0, ge=-12, le=12)  # shelf @ 6 kHz


class Region(BaseModel):
    start_bar: float = Field(default=1.0, ge=1, description="timeline position, 1-based bars")
    length_bars: float = Field(gt=0)
    source_offset_bars: float = Field(default=0.0, ge=0, description="bars into the source after its downbeat")
    fade_in_bars: float = Field(default=0.0, ge=0, le=16)
    fade_out_bars: float = Field(default=0.0, ge=0, le=16)


class TimelineTrack(BaseModel):
    track_id: str
    only_stem: Literal["drums", "bass", "vocals", "other"] | None = None  # a layer: just this stem of a third track
    key_shift_semitones: float = Field(default=0.0, ge=-12, le=12)
    stems: dict[str, StemState] = Field(default_factory=dict)  # keyed by drums/bass/vocals/other
    regions: list[Region] = Field(default_factory=list)


TransitionPreset = Literal["none", "cut", "crossfade", "filter_sweep", "drum_roll"]
VocalCleanup = Literal["none", "light", "heavy", "spectral", "denoise", "dereverb"]
AudioFormat = Literal["wav24", "wav16", "flac", "mp3", "aac"]


class Marker(BaseModel):
    bar: float = Field(ge=1)
    label: str
    type: Literal["cue", "transition", "swap"] = "cue"
    # Audible transition ending at this marker: cut / crossfade hand A -> B; filter_sweep / drum_roll are risers.
    preset: TransitionPreset = "none"
    length_bars: float = Field(default=2.0, ge=0.25, le=16)


class MashupTimeline(BaseModel):
    project_id: str
    target_bpm: float = Field(default=140.0, gt=20, lt=400)
    tracks: list[TimelineTrack] = Field(default_factory=list)
    markers: list[Marker] = Field(default_factory=list)
    vocal_cleanup: VocalCleanup = "none"
    match_loudness: bool = False  # bring tracks to the same integrated loudness before mixing


class JobRecord(BaseModel):
    job_id: str
    type: JobType
    status: JobStatus
    progress: float = 0.0
    message: str = ""
    error_code: str | None = None
    artifacts: list[str] = Field(default_factory=list)
    track_id: str | None = None
    project_id: str | None = None


# ---- request bodies
class IngestRequest(BaseModel):
    path: str
    project_id: str = "default"
    title: str | None = None


class ScanRequest(BaseModel):
    path: str
    project_id: str = "default"
    recursive: bool = True
    analyze: bool = True  # also detect BPM / key for every newly indexed track


class TrackJobRequest(BaseModel):
    track_id: str
    force: bool = False


class ChordImportRequest(BaseModel):
    path: str
    data_b64: str | None = None  # file bytes sent by the app, so a file the user picked anywhere can be read


class MidiRequest(BaseModel):
    project_id: str = "default"
    name: str = "mashup"
    spec: MidiSpec
    track_id: str | None = None  # if set and spec.chords is empty, use the track's chord draft
    use_track_tempo_map: bool = False  # write the track's own tempo changes into the file
    draft: bool = False  # write to a scratch folder that is cleared on the next draft, not the project's midi folder


class RenderRequest(BaseModel):
    timeline: MashupTimeline
    mode: Literal["preview", "bundle", "quick"] = "preview"
    format: AudioFormat = "wav24"
    from_bar: float = Field(default=1.0, ge=1)   # quick mode: where the audition starts (timeline bars, 1-based)
    bars: float = Field(default=16.0, gt=0, le=64)  # quick mode: how many bars to render
    name_template: str | None = Field(default=None, max_length=120)


class CompatRequest(BaseModel):
    track_a: str
    track_b: str
    tempo_tolerance_pct: float = Field(default=6.0, gt=0, le=50)


class SnapRequest(BaseModel):
    time_sec: float = Field(ge=0)
    window_ms: float = Field(default=60.0, gt=0, le=250)


class ArrangementDoc(BaseModel):
    """A saved 2-in-1 arrangement: restored whenever the same two tracks are chosen again."""
    ids: list[str] = Field(min_length=2, max_length=2)
    timeline: MashupTimeline


class CleanupPreviewRequest(BaseModel):
    track_id: str
    preset: Literal["light", "heavy", "spectral", "denoise", "dereverb"]


class SettingsUpdate(BaseModel):
    read_roots: list[str] | None = None
    stem_model: Literal["htdemucs", "htdemucs_ft", "mdx_extra"] | None = None
    device: Literal["auto", "cpu", "mps"] | None = None
    update_feed_url: str | None = Field(default=None, max_length=500)
    export_name_template: str | None = Field(default=None, min_length=1, max_length=120)


class MelodyRequest(BaseModel):
    track_id: str
    name: str | None = None
    quantize: Literal["none", "1/8", "1/16"] = "1/16"


class BackupRequest(BaseModel):
    path: str
    include_audio: bool = False


class RestoreRequest(BaseModel):
    path: str


class CleanupRequest(BaseModel):
    kinds: list[Literal["stretch_cache", "old_previews", "orphan_stems", "old_bundles"]] = Field(min_length=1)
    older_than_days: float = Field(default=30, ge=0, le=3650)
    dry_run: bool = True


class NoteIn(BaseModel):
    start: float = Field(ge=0, le=100000, description="beats")
    dur: float = Field(gt=0, le=10000, description="beats")
    pitch: int = Field(ge=0, le=127)
    vel: int = Field(default=100, ge=1, le=127)
    channel: int = Field(default=0, ge=0, le=15)


class MidiWriteRequest(BaseModel):
    project_id: str = "default"
    name: str = Field(min_length=1, max_length=60)
    bpm: float = Field(default=140.0, gt=20, lt=400)
    ppqn: int = 480
    notes: list[NoteIn] = Field(max_length=20000)
    tempo_map: list[TempoPoint] = Field(default_factory=list, max_length=500)


class SubstitutionRequest(BaseModel):
    chords: list[str] = Field(min_length=1, max_length=64)
    key: str | None = None


class VersionSave(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    doc: ArrangementDoc


class HealthRequest(BaseModel):
    deep: bool = False
