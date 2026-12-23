# TVR Mashup Player (VST3 / CLAP)

Plays a TVR Mashup Studio **DAW bundle** in sync with the host transport. The backend already
renders each stem at the target BPM, pitch-shifted, with bar 1 at t = 0, so the plugin only
locks those files to the host's beat position.

## Build

```sh
cargo test
cargo xtask bundle tvr_mashup_player --release   # -> target/bundled/*.vst3, *.clap
```

Build on the architecture of the host that will load it (an x86_64 build only loads in an x86_64 / Rosetta host).

## Install (macOS)

```sh
cp -R target/bundled/tvr_mashup_player.vst3 ~/Library/Audio/Plug-Ins/VST3/
xattr -dr com.apple.quarantine ~/Library/Audio/Plug-Ins/VST3/tvr_mashup_player.vst3  # unsigned build
```

Rescan plugins in FL Studio, then add **TVR Mashup Player** as a generator.

## Use

1. In TVR Mashup Studio: Mashup → **Export DAW bundle** → **Send to plugin**.
2. The plugin watches `~/Documents/TVR Mashup Studio/Plugin/current` and reloads by itself.
   Type another folder in the plugin to load a bundle from elsewhere.
3. Set the FL project tempo to the bundle's BPM (shown in the plugin) and press play.

* **Follow host, keep pitch** (default): locked to the beat grid. If the host tempo differs from
  the bundle's, the audio is time-stretched (Signalsmith Stretch) and the pitch stays put. It adds
  no latency: the plugin reads ahead in the file. Best within about ±25 % of the bundle BPM.
* **Follow host, varispeed**: same lock, but the audio is resampled, so the pitch moves with the tempo.
* **Native speed**: plays at the bundle's own speed from the host's time position.
* Pick the **Mix + 8 stems** I/O layout to get one stereo output per stem for separate mixer tracks.
  Stem outputs ignore the plugin's mute/solo.

## Try it without a DAW (standalone)

```sh
cargo run --release --features standalone --bin tvr_mashup_player_standalone -- --tempo 128
```

Runs the plugin as an app with its GUI. The fake transport is always playing from 0 at `--tempo`
(default 120), so set it to the bundle's BPM, or something else to hear the stretching. Other flags:
`--period-size 512`, `--sample-rate 48000`, `--audio-layout 2` (Mix + 8 stems), `--backend dummy`
(no sound). The folder field in the GUI loads any bundle. There is no stop or seek: restart the app.

Run it from a normal terminal session in your desktop login. A GUI launched from a headless or
background shell can get stuck in the kernel and need a reboot to clear.

## Tests

```sh
cargo test                        # unit tests, incl. stretch pitch/alignment on synthetic signals
tools/rt_alloc_check.sh           # macOS: zero heap allocations in the stretch/playback maths
tools/standalone_smoke.sh         # headless standalone on a real bundle, with nih-plug's alloc assertions on
cargo test --release --test cpu_cost -- --ignored --nocapture   # CPU cost of 8 stretched lanes
```

## Performance (8 stretched stereo lanes, release build, this Mac)

| Host buffer | Average load | Worst steady block | Start/seek block |
|---|---|---|---|
| 64 frames (1.5 ms) | 12 % of a core | 64 % of its budget | 4.2 ms |
| 256 frames (5.8 ms) | 12 % of a core | 26 % of its budget | 6.6 ms |
| 1024 frames (23 ms) | 12 % of a core | 17 % of its budget | 7.8 ms |

Lanes are staggered so their FFT work doesn't pile onto one block. Pressing play or seeking costs a
one-off spike (all 8 lanes re-prime); at buffers of 256 frames or less that can briefly overrun, so
use 512+ if you hear a click on start. The audio path makes zero heap allocations
(`tools/rt_alloc_check.sh`).

## Limits

* Pitch-shifting by key isn't in the plugin; the backend already applies key shifts when it renders the bundle.
* Stems are decoded into memory (~85 MB per 4-minute stereo stem; up to 8).
* Not signed or notarised.
