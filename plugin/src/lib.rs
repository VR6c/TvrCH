//! TVR Mashup Player: plays a TVR Mashup Studio bundle in sync with the host transport.

pub mod bundle;
pub mod editor;
pub mod engine;
pub mod shared;

use std::num::NonZeroU32;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use nih_plug::prelude::*;
use nih_plug_egui::EguiState;

use bundle::{MAX_LANES, MAX_TRACKS, STEMS};
use engine::{Playhead, Ramp, StretchLane, MAX_STRETCH_STEP};
use shared::{BlockGuard, Shared};

/// Length of the click-avoidance fade after a seek, start or stop.
const FADE_FRAMES: usize = 128;
/// A jump bigger than this (seconds) between where we expected to be and where the host says we
/// are counts as a seek.
const SEEK_TOLERANCE_SEC: f64 = 0.002;

#[derive(Enum, PartialEq, Eq, Clone, Copy)]
pub enum SyncModeParam {
    #[id = "stretch"]
    #[name = "Follow host, keep pitch"]
    Stretch,
    #[id = "follow"]
    #[name = "Follow host, varispeed"]
    FollowHost,
    #[id = "native"]
    #[name = "Native speed"]
    Native,
}

#[derive(Params)]
pub struct LaneParams {
    #[id = "gain"]
    pub gain: FloatParam,
    #[id = "mute"]
    pub mute: BoolParam,
    #[id = "solo"]
    pub solo: BoolParam,
}

impl LaneParams {
    fn new(i: usize) -> Self {
        let track = if i / STEMS.len() == 0 { 'A' } else { 'B' };
        let name = format!("{track} {}", STEMS[i % STEMS.len()]);
        Self {
            gain: FloatParam::new(
                format!("{name} gain"),
                1.0,
                FloatRange::Skewed { min: util::db_to_gain(-60.0), max: util::db_to_gain(12.0), factor: FloatRange::gain_skew_factor(-60.0, 12.0) },
            )
            .with_smoother(SmoothingStyle::Logarithmic(30.0))
            .with_unit(" dB")
            .with_value_to_string(formatters::v2s_f32_gain_to_db(1))
            .with_string_to_value(formatters::s2v_f32_gain_to_db()),
            mute: BoolParam::new(format!("{name} mute"), false),
            solo: BoolParam::new(format!("{name} solo"), false),
        }
    }
}

#[derive(Params)]
pub struct PlayerParams {
    #[persist = "editor-state"]
    pub editor_state: Arc<EguiState>,
    /// Bundle folder; empty means the default folder the desktop app writes to.
    #[persist = "bundle-path"]
    pub bundle_path: Mutex<String>,
    #[id = "master"]
    pub master: FloatParam,
    #[id = "mode"]
    pub mode: EnumParam<SyncModeParam>,
    #[nested(array, group = "Lane")]
    pub lanes: [LaneParams; MAX_LANES],
}

impl Default for PlayerParams {
    fn default() -> Self {
        Self {
            editor_state: EguiState::from_size(560, 520),
            bundle_path: Mutex::new(String::new()),
            master: FloatParam::new(
                "Master",
                1.0,
                FloatRange::Skewed { min: util::db_to_gain(-30.0), max: util::db_to_gain(12.0), factor: FloatRange::gain_skew_factor(-30.0, 12.0) },
            )
            .with_smoother(SmoothingStyle::Logarithmic(30.0))
            .with_unit(" dB")
            .with_value_to_string(formatters::v2s_f32_gain_to_db(1))
            .with_string_to_value(formatters::s2v_f32_gain_to_db()),
            mode: EnumParam::new("Sync mode", SyncModeParam::Stretch),
            lanes: std::array::from_fn(LaneParams::new),
        }
    }
}

impl PlayerParams {
    pub fn bundle_dir(&self) -> PathBuf {
        match self.bundle_path.lock() {
            Ok(p) if !p.trim().is_empty() => PathBuf::from(p.trim()),
            _ => bundle::default_dir(),
        }
    }
}

pub struct Player {
    params: Arc<PlayerParams>,
    shared: Arc<Shared>,
    watching: bool,
    host_sr: f32,
    /// Per-lane render scratch, allocated in `initialize` so `process` never allocates.
    lane_l: Vec<f32>,
    lane_r: Vec<f32>,
    gain: Vec<f32>,
    stretchers: Vec<StretchLane>,
    /// Where the previous block ended (source seconds), to tell a seek from normal playback.
    expected_sec: Option<f64>,
    last_rate: f64,
    /// Identity of the bundle and render path used last block; a change needs a fresh seek.
    last_bundle: usize,
    last_stretched: bool,
}

impl Default for Player {
    fn default() -> Self {
        Self {
            params: Arc::new(PlayerParams::default()),
            shared: Shared::new(),
            watching: false,
            host_sr: 44100.0,
            lane_l: Vec::new(),
            lane_r: Vec::new(),
            gain: Vec::new(),
            stretchers: Vec::new(),
            expected_sec: None,
            last_rate: 1.0,
            last_bundle: 0,
            last_stretched: false,
        }
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::Relaxed);
    }
}

impl Plugin for Player {
    const NAME: &'static str = "TVR Mashup Player";
    const VENDOR: &'static str = "TVR";
    const URL: &'static str = "";
    const EMAIL: &'static str = "";
    const VERSION: &'static str = env!("CARGO_PKG_VERSION");

    const AUDIO_IO_LAYOUTS: &'static [AudioIOLayout] = &[
        // Stereo mix only.
        AudioIOLayout {
            main_input_channels: None,
            main_output_channels: NonZeroU32::new(2),
            names: PortNames { layout: Some("Stereo mix"), main_output: Some("Mix"), ..PortNames::const_default() },
            ..AudioIOLayout::const_default()
        },
        // Mix plus one stereo output per stem lane, for routing stems to separate mixer tracks.
        AudioIOLayout {
            main_input_channels: None,
            main_output_channels: NonZeroU32::new(2),
            aux_output_ports: &[new_nonzero_u32(2); MAX_LANES],
            names: PortNames {
                layout: Some("Mix + 8 stems"),
                main_output: Some("Mix"),
                aux_outputs: &["A Drums", "A Bass", "A Vocals", "A Other", "B Drums", "B Bass", "B Vocals", "B Other"],
                ..PortNames::const_default()
            },
            ..AudioIOLayout::const_default()
        },
    ];

    type SysExMessage = ();
    type BackgroundTask = ();

    fn params(&self) -> Arc<dyn Params> {
        self.params.clone()
    }

    fn editor(&mut self, _async_executor: AsyncExecutor<Self>) -> Option<Box<dyn Editor>> {
        if cfg!(feature = "headless") {
            return None;
        }
        editor::create(self.params.clone(), self.shared.clone())
    }

    fn initialize(&mut self, _layout: &AudioIOLayout, config: &BufferConfig, _context: &mut impl InitContext<Self>) -> bool {
        self.host_sr = config.sample_rate;
        let n = config.max_buffer_size as usize;
        self.lane_l = vec![0.0; n];
        self.lane_r = vec![0.0; n];
        self.gain = vec![0.0; n];
        // One stretcher per lane, built here because creating them allocates.
        self.stretchers = (0..MAX_LANES)
            .map(|i| StretchLane::new(config.sample_rate as u32, n).with_stagger(config.sample_rate as u32, i, MAX_LANES))
            .collect();
        self.last_bundle = 0;
        if !self.watching {
            self.watching = true;
            let params = self.params.clone();
            self.shared.clone().watch(move || params.bundle_dir());
        }
        true
    }

    fn reset(&mut self) {
        self.expected_sec = None;
    }

    fn process(&mut self, buffer: &mut Buffer, aux: &mut AuxiliaryBuffers, context: &mut impl ProcessContext<Self>) -> ProcessStatus {
        let _in_block = BlockGuard::enter(&self.shared.in_block);
        let n = buffer.samples();
        for ch in buffer.as_slice() {
            ch.fill(0.0);
        }
        for out in aux.outputs.iter_mut() {
            for ch in out.as_slice() {
                ch.fill(0.0);
            }
        }
        let transport = context.transport();
        let playing = transport.playing;
        self.shared.playing.store(playing, Ordering::Relaxed);
        self.shared.host_tempo.store(transport.tempo.unwrap_or(0.0) as f32, Ordering::Relaxed);

        // SAFETY: `in_block` is set, so `Shared::publish` keeps the pointed-to bundle alive until
        // this block ends (see its docs). Only a shared reference is made.
        let Some(bundle) = (unsafe { self.shared.rt_bundle.load(Ordering::SeqCst).as_ref() }) else { return ProcessStatus::Normal };
        if n > self.lane_l.len() {
            return ProcessStatus::Normal; // host exceeded the max buffer size it promised
        }

        let mode = match self.params.mode.value() {
            SyncModeParam::Stretch => engine::SyncMode::Stretch,
            SyncModeParam::FollowHost => engine::SyncMode::FollowHost,
            SyncModeParam::Native => engine::SyncMode::Native,
        };
        let head = Playhead { beats: transport.pos_beats(), seconds: transport.pos_seconds(), tempo: transport.tempo };

        // Decide what to render: normal playback, a short fade-out after stop, or nothing.
        let (start_sec, rate, ramp) = match (playing, engine::source_position(mode, head, bundle.target_bpm)) {
            (true, Some((sec, rate))) => {
                let bundle_id = bundle as *const _ as usize;
                let stretching = mode == engine::SyncMode::Stretch;
                let changed = bundle_id != self.last_bundle || stretching != self.last_stretched;
                self.last_bundle = bundle_id;
                self.last_stretched = stretching;
                let seeked = changed || self.expected_sec.map_or(true, |e| (e - sec).abs() > SEEK_TOLERANCE_SEC);
                self.last_rate = rate;
                (sec, rate, if seeked { Ramp::In(FADE_FRAMES.min(n)) } else { Ramp::None })
            }
            _ => match self.expected_sec.take() {
                Some(sec) => (sec, self.last_rate, Ramp::Out(FADE_FRAMES.min(n))),
                None => {
                    for p in &self.shared.peaks {
                        p.store(0.0, Ordering::Relaxed);
                    }
                    return ProcessStatus::Normal;
                }
            },
        };
        let host_sr = self.host_sr as f64;
        let seek = !matches!(ramp, Ramp::None | Ramp::Out(_)); // a fade-in marks every start/jump
        let next_sec = start_sec + n as f64 * rate / host_sr;
        self.expected_sec = if matches!(ramp, Ramp::Out(_)) { None } else { Some(next_sec) };
        self.shared.play_pos_sec.store(start_sec as f32, Ordering::Relaxed);

        let any_solo = self.params.lanes.iter().any(|l| l.solo.value());
        let main = buffer.as_slice();
        for (i, lane) in bundle.lanes.iter().enumerate() {
            let Some(lane) = lane else { continue };
            let lp = &self.params.lanes[i];
            let pos = start_sec * lane.sample_rate as f64;
            let step = rate * lane.sample_rate as f64 / host_sr;
            // Pitch-preserving path; an absurd ratio falls back to varispeed rather than glitching.
            if mode == engine::SyncMode::Stretch && step > 1.0 / MAX_STRETCH_STEP && step < MAX_STRETCH_STEP {
                self.stretchers[i].render(lane, start_sec, step, host_sr, seek, ramp, &mut self.lane_l[..n], &mut self.lane_r[..n]);
            } else {
                engine::fill(lane, pos, step, ramp, &mut self.lane_l[..n], &mut self.lane_r[..n]);
            }
            lp.gain.smoothed.next_block(&mut self.gain[..n], n);

            let audible = if any_solo { lp.solo.value() } else { !lp.mute.value() };
            let mut peak = 0.0f32;
            for s in 0..n {
                let (l, r) = (self.lane_l[s] * self.gain[s], self.lane_r[s] * self.gain[s]);
                peak = peak.max(l.abs()).max(r.abs());
                if audible {
                    main[0][s] += l;
                    main[1][s] += r;
                }
                // Stem outputs carry the lane after gain but regardless of mute/solo, so a
                // mixer track fed from here keeps playing when the in-plugin mix is changed.
                if let Some(out) = aux.outputs.get_mut(i) {
                    let o = out.as_slice();
                    o[0][s] = l;
                    o[1][s] = r;
                }
            }
            self.shared.peaks[i].store(peak, Ordering::Relaxed);
        }

        self.params.master.smoothed.next_block(&mut self.gain[..n], n);
        for s in 0..n {
            main[0][s] *= self.gain[s];
            main[1][s] *= self.gain[s];
        }
        ProcessStatus::Normal
    }
}

impl ClapPlugin for Player {
    const CLAP_ID: &'static str = "com.tvr.mashup-player";
    const CLAP_DESCRIPTION: Option<&'static str> = Some("Plays TVR Mashup Studio bundles in sync with the host");
    const CLAP_MANUAL_URL: Option<&'static str> = None;
    const CLAP_SUPPORT_URL: Option<&'static str> = None;
    const CLAP_FEATURES: &'static [ClapFeature] = &[ClapFeature::Instrument, ClapFeature::Sampler, ClapFeature::Stereo];
}

impl Vst3Plugin for Player {
    const VST3_CLASS_ID: [u8; 16] = *b"TVRMashupPlayer1";
    const VST3_SUBCATEGORIES: &'static [Vst3SubCategory] = &[Vst3SubCategory::Instrument, Vst3SubCategory::Sampler, Vst3SubCategory::Stereo];
}

nih_export_clap!(Player);
nih_export_vst3!(Player);

const _: () = assert!(MAX_TRACKS * STEMS.len() == MAX_LANES);
