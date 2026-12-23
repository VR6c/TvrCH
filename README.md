# TVR-Mashup Studio

Local-first MIDI / Vinahouse mashup & stem system. Spec: `docs_SRS.txt`.

## Status
- **Phase 1 (backend core + CLI): implemented and tested** (`backend/`)
- **Phase 2 (Electron UI, `desktop/`): first version working.** Library, waveform + beatgrid + downbeat nudge, BPM/key overrides, chord draft, MIDI panel, 2-in-1 compat score, timeline editor, render, live job panel with cancel
- Phase 3: **library indexing implemented** (folder scan job, BPM/key/compatibility queries, "Scan folder" + "Fits selected" in the UI). Vocal cleanup presets, sidechain MIDI and export bundles already exist in the backend.

## Features
- **Library:** folder scan with BPM/key analysis, moved-file detection, BPM / key / "fits selected" filtering. Resizable panes that remember their width.
- **Mashup:** two-track timeline plus an optional third-track *layer* (one stem), undo/redo and autosave (restored when you pick the same pair again), **named versions** of an arrangement, a playhead with **split at playhead**, **click-to-audition** (a fast 16-bar render from any bar), fade handles on regions, per-stem 3-band EQ, zoomable timeline with a minimap, cue-point flags from each track, transition presets per marker (cut, crossfade, filter-sweep riser, drum-roll riser), loudness matching, vocal cleanup (light / heavy / spectral de-bleed / noise reduction / de-reverb) with an A/B preview.
- **Track tools:** tap tempo, snap-to-transient downbeat, tempo-drift warning, a per-bar **grid confidence** strip on the waveform, named cue points, chord substitution suggestions and a progression library, in-app MIDI preview (built-in synth).
- **MIDI:** chord voicings (close, spread, drop 2, power), arpeggio patterns, a seeded scale-aware lead melody and counter-melody, a combined multi-track file, named Vinahouse bass shapes, sidechain kick, transpose to match a mashup's pitch shift, a tempo map for tracks that drift, vocal-melody extraction (pYIN), and a **piano roll** to edit any generated file and save it as a new one. **Import chords from a .mid** (tempo, key, chords with Roman numerals) and generate it in a **style preset** (Vinahouse drop / rolling, afro house, afrobeats, electro house, Melbourne bounce, big room, future bass, reggaeton, UK garage, trap, drum & bass, deep house, techno, psytrance, synthwave, melodic house, trance, lo-fi, pop ballad); CLI: `midi --import-midi in.mid --style trance`.
- **Export:** WAV 24/16-bit, FLAC, MP3 or AAC. DAW bundle with aligned stems, MIDI, project.json and an `fl_template/` hand-off kit for FL Studio (tempo, marker MIDI, placement table, steps). A real `.flp` is not generated (closed format). The Mashup Player plugin reads WAV bundles only.
- **App:** light / dark / system theme, keyboard shortcut sheet (`?`), a first-launch welcome tour, notifications and dock progress for long jobs, and a prompt to re-run jobs that were interrupted by a crash.
- **Settings** (gear icon, `⌘,`): library folders, stem model, CPU/GPU, tool check, separation benchmark, disk usage with safe cache cleanup, library backup / restore, update check, export file-name templates (`{title_a} x {title_b} [{bpm}bpm {key}]`), and a health check that tests ffmpeg, rubberband, the analysis libraries, demucs, disk space and the database on tiny samples. Saved to `data/settings.json`; `TVR_READ_ROOTS` still pins the folders.
- **Updates:** set a JSON feed URL (`{"version","url","notes"}`) in Settings or `TVR_UPDATE_URL`. The app tells you when a newer version exists; it does not download or install anything.

## Backend setup (Python 3.11)
    cd backend
    python3.11 -m venv .venv && .venv/bin/pip install -e '.[dev,analysis]'
    .venv/bin/pip install -e '.[stems]'      # demucs + torch (large) for real stem separation
    brew install ffmpeg rubberband           # rubberband needed only for stretch/pitch renders
    .venv/bin/pytest                         # 181 tests; the rubberband one skips if missing

## Desktop app
    cd desktop && npm install
    npm run dev        # starts Electron; it spawns the backend sidecar from backend/.venv with a per-session token
    npm run build
    npm run check      # typecheck + 351 tests (component tests use jsdom + Testing Library)
    npm run pack       # unpacked .app in dist/ (unsigned); npm run dist builds a .dmg
### Packaged app
`npm run pack` bundles the Electron shell and the backend *source*; Python itself is not bundled. On first launch the app
finds Python 3.11+ (Homebrew, `/usr/local`, system), builds a private virtualenv in its user-data folder and installs the
backend dependencies (a few minutes, shown on the start-up screen). Stem separation (torch + demucs, several GB) is an
optional install from Settings > Required tools. Projects live in `~/Documents/TVR Mashup Studio/Projects`.
The build is unsigned, so macOS asks you to approve it on first open. ffmpeg and rubberband still come from Homebrew.

Env: `TVR_PYTHON` (interpreter), or `TVR_BASE_URL` + `TVR_TOKEN` to attach to an already-running backend.

## Run backend alone
    .venv/bin/python -m app serve            # prints: TVR_READY host=127.0.0.1 port=8765 token=...
All REST calls need header `X-TVR-Token`; the WebSocket is `/api/v1/ws/jobs?token=...`.

## CLI (same handlers as the API)
    python -m app.cli ingest ~/Music/song.mp3 --project demo
    python -m app.cli separate <track_id>      # second run is a cache hit
    python -m app.cli analyze <track_id>
    python -m app.cli midi --chords Em,C,G,D --mode drop_anchor_em --sidechain --bars 8
    python -m app.cli scan ~/Music/crate --project demo   # index a folder; skips files already known, follows moved files by audio hash
    python -m app.cli compat <track_a> <track_b>

Env: `TVR_PROJECTS_ROOT`, `TVR_DATA_DIR`, `TVR_READ_ROOTS` (os.pathsep list; default `$HOME`), `TVR_PORT`, `TVR_TOKEN`, `TVR_DEMUCS_CMD`, `TVR_UPDATE_URL`.
