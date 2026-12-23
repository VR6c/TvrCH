"""FL Studio hand-off kit written into DAW bundles.

FL project files (.flp) are a closed binary format, so instead of faking one the bundle carries everything needed
to rebuild the arrangement in under a minute: tempo, a marker/tempo MIDI file FL can import, a placement table, and
step-by-step instructions. Every stem file already starts at bar 1, so each one is dropped at the playlist origin.
"""
from __future__ import annotations

from pathlib import Path

from app.core.config import STEM_NAMES
from app.core.fsutil import atomic_write_bytes
from app.schemas.models import MashupTimeline
from app.services.midi_gen import build_marker_smf

PPQN = 480


def _csv_cell(v: object) -> str:
    s = str(v)
    return f'"{s}"' if any(c in s for c in ',"\n') else s


def write_fl_template(bundle_dir: Path, timeline: MashupTimeline, bpm: float, ext: str = ".wav") -> None:
    out = bundle_dir / "fl_template"
    out.mkdir(parents=True, exist_ok=True)
    bar_sec = 240.0 / bpm

    atomic_write_bytes(out / "tempo.txt", f"{bpm:g}\n".encode())

    markers = sorted(timeline.markers, key=lambda m: m.bar)
    atomic_write_bytes(out / "markers_and_tempo.mid", build_marker_smf(bpm, PPQN, [(m.bar, m.label) for m in markers]))

    rows = [["track", "stem", "file", "playlist_start_bar", "audible_regions"]]
    for t in timeline.tracks:
        regions = "; ".join(f"bar {r.start_bar:g} for {r.length_bars:g} bars" for r in t.regions)
        for s in ([t.only_stem] if t.only_stem else STEM_NAMES):
            rows.append([t.track_id, s, f"../stems/{t.track_id}_{s}{ext}", "1", regions])
    atomic_write_bytes(out / "arrangement.csv", ("\n".join(",".join(_csv_cell(c) for c in r) for r in rows) + "\n").encode())

    marker_lines = "\n".join(f"- bar {m.bar:g}: {m.label}" + (f" ({m.preset.replace('_', ' ')})" if m.preset != "none" else "")
                             for m in markers) or "- (none)"
    atomic_write_bytes(out / "README.md", f"""# FL Studio hand-off

Project tempo: **{bpm:g} BPM** (4/4). All stems start at bar 1 and are already time-stretched, pitch-shifted and
gain-staged, so they line up when dropped at the start of the Playlist.

1. New project, set the tempo to {bpm:g}.
2. *Optional:* File > Import > MIDI file > `markers_and_tempo.mid` (tick **Import tempo** / markers) to get the
   bar markers below on the timeline.
3. Drag every file from `../stems/` into the Playlist at bar 1 (one track per file, or use the Channel rack's
   Sampler). `arrangement.csv` lists each file and the bars where it is audible.
4. Add the `.mid` files from `../midi/` to Piano roll channels if you generated chords or bass.
5. `../preview{ext}` is the reference stereo bounce; drop it on a muted track to A/B your rebuild.

Markers:
{marker_lines}

Cut / crossfade hand-overs are already in the stem files. Risers (filter sweep, drum roll) are baked into
`preview{ext}` only; the stems stay clean so you can use your own.
""".encode())
