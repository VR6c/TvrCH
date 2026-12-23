//! Real-time safe playback maths. Nothing here allocates or locks.

use signalsmith_stretch::Stretch;

use crate::bundle::Lane;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Ramp {
    None,
    /// Fade in over this many output frames (after a seek/start, to avoid a click).
    In(usize),
    /// Fade out over this many frames, then silence (after a stop).
    Out(usize),
}

/// What the host tells us about the playhead for this block.
#[derive(Clone, Copy, Debug, Default)]
pub struct Playhead {
    pub beats: Option<f64>,
    pub seconds: Option<f64>,
    pub tempo: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SyncMode {
    /// Stay locked to the host's beat grid, time-stretching so the pitch is kept.
    Stretch,
    /// Stay locked to the host's beat grid; audio is varispeeded (pitch moves) when the host tempo differs.
    FollowHost,
    /// Play at the bundle's own speed, starting from the host's time position.
    Native,
}

/// Where to read in the bundle, in source seconds, and how fast the source advances per host second.
pub fn source_position(mode: SyncMode, head: Playhead, target_bpm: f64) -> Option<(f64, f64)> {
    match mode {
        SyncMode::Stretch | SyncMode::FollowHost => {
            let beats = head.beats?;
            let tempo = head.tempo?;
            Some((beats * 60.0 / target_bpm, tempo / target_bpm))
        }
        SyncMode::Native => Some((head.seconds?, 1.0)),
    }
}

fn ramp_gain(ramp: Ramp, i: usize) -> f32 {
    match ramp {
        Ramp::None => 1.0,
        Ramp::In(n) if i < n => i as f32 / n as f32,
        Ramp::In(_) => 1.0,
        Ramp::Out(n) if i < n => 1.0 - i as f32 / n as f32,
        Ramp::Out(_) => 0.0,
    }
}

/// Linear-interpolated read of `lane`, starting at `pos` frames and advancing `step` frames per
/// output frame. Overwrites `out_l`/`out_r`; anything outside the file is silence.
pub fn fill(lane: &Lane, pos: f64, step: f64, ramp: Ramp, out_l: &mut [f32], out_r: &mut [f32]) {
    let last = lane.frames as isize - 1;
    for (i, (l, r)) in out_l.iter_mut().zip(out_r.iter_mut()).enumerate() {
        let p = pos + i as f64 * step;
        let gain = ramp_gain(ramp, i);
        if p < 0.0 || gain == 0.0 {
            *l = 0.0;
            *r = 0.0;
            continue;
        }
        let i0 = p as isize; // p >= 0, so this floors
        if i0 > last {
            *l = 0.0;
            *r = 0.0;
            continue;
        }
        let i1 = (i0 + 1).min(last);
        let frac = (p - i0 as f64) as f32;
        let (a, b) = (i0 as usize * 2, i1 as usize * 2);
        *l = (lane.data[a] + (lane.data[b] - lane.data[a]) * frac) * gain;
        *r = (lane.data[a + 1] + (lane.data[b + 1] - lane.data[a + 1]) * frac) * gain;
    }
}

/// Copy `len` interleaved-stereo frames starting at `start` (may be negative); outside the file is silence.
fn copy_window(lane: &Lane, start: i64, len: usize, dst: &mut [f32]) {
    for j in 0..len {
        let idx = start + j as i64;
        let (l, r) = if idx >= 0 && (idx as usize) < lane.frames {
            let k = idx as usize * 2;
            (lane.data[k], lane.data[k + 1])
        } else {
            (0.0, 0.0)
        };
        dst[j * 2] = l;
        dst[j * 2 + 1] = r;
    }
}

/// Largest source/output ratio the stretcher is asked to handle per block.
pub const MAX_STRETCH_STEP: f64 = 8.0;

/// Pitch-preserving playback of one lane, locked to an absolute source position.
///
/// The whole file is in memory, so the stretcher's latency is hidden by reading ahead:
/// output frame `t` after a seek is exactly the content at `x0 + step * t`, with no delay.
pub struct StretchLane {
    stretch: Stretch,
    preroll: Vec<f32>,
    in_buf: Vec<f32>,
    out_buf: Vec<f32>,
    /// Exact input cursor (lane frames), and the integer frames fed so far.
    cursor: f64,
    fed: i64,
    /// Throwaway frames run after each seek so this lane's FFT hop lands on a different block
    /// from the other lanes; otherwise all lanes do their heavy work on the same block.
    stagger: usize,
}

impl StretchLane {
    /// `sample_rate` sizes the analysis window; `max_block` is the largest host block.
    pub fn new(sample_rate: u32, max_block: usize) -> Self {
        let preroll_frames = (sample_rate as f64 * 0.15) as usize + 16; // one block + one interval
        Self {
            stretch: Stretch::preset_default(2, sample_rate),
            preroll: vec![0.0; preroll_frames * 2],
            in_buf: vec![0.0; (max_block as f64 * MAX_STRETCH_STEP).ceil() as usize * 2 + 16],
            out_buf: vec![0.0; max_block * 2],
            cursor: 0.0,
            fed: 0,
            stagger: 0,
        }
    }

    /// Spread `slots` lanes evenly across the stretcher's hop (`slot` in `0..slots`).
    pub fn with_stagger(mut self, sample_rate: u32, slot: usize, slots: usize) -> Self {
        let hop = (sample_rate as f64 * 0.03) as usize; // preset_default's interval
        self.stagger = hop * slot / slots.max(1);
        self
    }

    /// Advance the stream by `n` output frames, leaving the result in `out_buf`.
    fn feed(&mut self, lane: &Lane, n: usize, step: f64) {
        self.cursor += n as f64 * step;
        let target = self.cursor.floor() as i64;
        let in_len = ((target - self.fed).max(0) as usize).min(self.in_buf.len() / 2);
        copy_window(lane, self.fed, in_len, &mut self.in_buf);
        self.fed = target;
        self.stretch.process(&self.in_buf[..in_len * 2], &mut self.out_buf[..n * 2]);
    }

    /// Render `out_l.len()` frames. `x_sec` is the source time of the first frame, `step` the lane
    /// frames consumed per output frame. `seek` must be true at a start, jump or bundle change.
    #[allow(clippy::too_many_arguments)]
    pub fn render(&mut self, lane: &Lane, x_sec: f64, step: f64, host_sr: f64, seek: bool, ramp: Ramp, out_l: &mut [f32], out_r: &mut [f32]) {
        let n = out_l.len();
        if seek {
            // Start the stream `stagger` frames early, run those frames and discard them, so the
            // real output still begins exactly at `x_sec` but this lane's hop phase is shifted.
            let warm = self.stagger;
            let ahead = self.stretch.input_latency() as f64 + step * self.stretch.output_latency() as f64;
            let x_start = x_sec * lane.sample_rate as f64 - warm as f64 * step;
            let p = (x_start + ahead).round() as i64;
            let pre = self.preroll.len() / 2;
            copy_window(lane, p - pre as i64, pre, &mut self.preroll);
            self.stretch.seek(&self.preroll[..], step);
            // Playing lane_sr material at host_sr moves its pitch by host_sr/lane_sr; undo that.
            self.stretch.set_transpose_factor((lane.sample_rate as f64 / host_sr) as f32, None);
            self.cursor = p as f64;
            self.fed = p;
            let chunk = self.out_buf.len() / 2;
            let mut left = warm;
            while left > 0 {
                let m = left.min(chunk);
                self.feed(lane, m, step);
                left -= m;
            }
        }
        self.feed(lane, n, step);
        for i in 0..n {
            let g = ramp_gain(ramp, i);
            out_l[i] = self.out_buf[i * 2] * g;
            out_r[i] = self.out_buf[i * 2 + 1] * g;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp_lane(frames: usize) -> Lane {
        // left = frame index, right = -frame index
        let data = (0..frames).flat_map(|i| [i as f32, -(i as f32)]).collect();
        Lane { label: "t".into(), sample_rate: 44100.0, frames, data }
    }

    #[test]
    fn unit_step_copies_the_source() {
        let lane = ramp_lane(16);
        let (mut l, mut r) = ([0.0; 4], [0.0; 4]);
        fill(&lane, 4.0, 1.0, Ramp::None, &mut l, &mut r);
        assert_eq!(l, [4.0, 5.0, 6.0, 7.0]);
        assert_eq!(r, [-4.0, -5.0, -6.0, -7.0]);
    }

    #[test]
    fn fractional_step_interpolates() {
        let lane = ramp_lane(16);
        let (mut l, mut r) = ([0.0; 4], [0.0; 4]);
        fill(&lane, 0.0, 0.5, Ramp::None, &mut l, &mut r);
        assert_eq!(l, [0.0, 0.5, 1.0, 1.5]);
    }

    #[test]
    fn before_start_and_after_end_are_silent() {
        let lane = ramp_lane(4);
        let (mut l, mut r) = ([9.0; 6], [9.0; 6]);
        fill(&lane, -2.0, 1.0, Ramp::None, &mut l, &mut r);
        assert_eq!(l, [0.0, 0.0, 0.0, 1.0, 2.0, 3.0]);
        fill(&lane, 2.0, 1.0, Ramp::None, &mut l, &mut r);
        assert_eq!(l, [2.0, 3.0, 0.0, 0.0, 0.0, 0.0]);
    }

    #[test]
    fn ramps_shape_the_block() {
        let mut lane = ramp_lane(8);
        lane.data.iter_mut().for_each(|s| *s = 1.0);
        let (mut l, mut r) = ([0.0; 4], [0.0; 4]);
        fill(&lane, 0.0, 1.0, Ramp::In(2), &mut l, &mut r);
        assert_eq!(l, [0.0, 0.5, 1.0, 1.0]);
        fill(&lane, 0.0, 1.0, Ramp::Out(2), &mut l, &mut r);
        assert_eq!(l, [1.0, 0.5, 0.0, 0.0]);
    }

    #[test]
    fn follow_host_locks_to_beats_and_scales_rate() {
        let head = Playhead { beats: Some(8.0), seconds: Some(99.0), tempo: Some(140.0) };
        let (sec, rate) = source_position(SyncMode::FollowHost, head, 120.0).unwrap();
        assert!((sec - 4.0).abs() < 1e-12); // 8 beats at 120 BPM
        assert!((rate - 140.0 / 120.0).abs() < 1e-12);
    }

    #[test]
    fn native_uses_time_at_unit_rate_and_needs_a_position() {
        let head = Playhead { beats: None, seconds: Some(3.0), tempo: None };
        assert_eq!(source_position(SyncMode::Native, head, 128.0), Some((3.0, 1.0)));
        assert_eq!(source_position(SyncMode::FollowHost, head, 128.0), None);
    }

    /// Real backend bundle -> engine: bar 3 at the bundle's tempo must contain audio.
    #[test]
    fn real_bundle_plays_at_the_host_beat_position() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../projects/collect_money/renders/bundle_fulltest_bundle");
        if !dir.is_dir() {
            return;
        }
        let b = crate::bundle::load(&dir).unwrap();
        let head = Playhead { beats: Some(8.0), seconds: None, tempo: Some(b.target_bpm) };
        let (sec, rate) = source_position(SyncMode::FollowHost, head, b.target_bpm).unwrap();
        assert!((rate - 1.0).abs() < 1e-12);
        let (mut l, mut r) = (vec![0.0f32; 512], vec![0.0f32; 512]);
        let mut peak = 0.0f32;
        for lane in b.lanes.iter().flatten() {
            fill(lane, sec * lane.sample_rate as f64, lane.sample_rate as f64 / 44100.0 * rate, Ramp::None, &mut l, &mut r);
            peak = l.iter().chain(r.iter()).fold(peak, |m, s| m.max(s.abs()));
        }
        assert!(peak > 0.001, "expected audio at beat 8, got peak {peak}");
        assert!(peak <= 1.5);
    }

    fn sine_lane(sr: u32, secs: f64, hz: f64, start_sec: f64) -> Lane {
        let frames = (secs * sr as f64) as usize;
        let mut data = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let t = i as f64 / sr as f64;
            let v = if t >= start_sec { (2.0 * std::f64::consts::PI * hz * t).sin() as f32 * 0.5 } else { 0.0 };
            data.extend([v, v]);
        }
        Lane { label: "sine".into(), sample_rate: sr as f32, frames, data }
    }

    /// Run the stretcher for `secs` of output in 256-frame blocks, starting at source time `x0`.
    fn run_stretch(lane: &Lane, x0: f64, rate: f64, host_sr: f64, secs: f64) -> Vec<f32> {
        let step = rate * lane.sample_rate as f64 / host_sr;
        let mut st = StretchLane::new(host_sr as u32, 256);
        let (mut l, mut r) = (vec![0.0f32; 256], vec![0.0f32; 256]);
        let mut out = Vec::new();
        let blocks = (secs * host_sr / 256.0) as usize;
        for b in 0..blocks {
            let x = x0 + b as f64 * 256.0 * rate / host_sr;
            st.render(lane, x, step, host_sr, b == 0, Ramp::None, &mut l, &mut r);
            out.extend_from_slice(&l);
        }
        out
    }

    fn zero_crossings(x: &[f32]) -> usize {
        x.windows(2).filter(|w| (w[0] < 0.0) != (w[1] < 0.0)).count()
    }

    #[test]
    fn stretching_keeps_pitch_while_varispeed_moves_it() {
        let lane = sine_lane(44100, 6.0, 1000.0, 0.0);
        // Host is 10% faster than the bundle: step 1.1. Look at 0.5 s of steady output.
        let out = run_stretch(&lane, 1.0, 1.1, 44100.0, 1.5);
        let steady = &out[44100 / 2..44100]; // 0.5 s
        let hz = zero_crossings(steady) as f64 / 2.0 / 0.5;
        assert!((hz - 1000.0).abs() < 15.0, "stretched pitch should stay ~1000 Hz, got {hz}");

        // Same material varispeeded would be ~1100 Hz.
        let (mut l, mut r) = (vec![0.0; 22050], vec![0.0; 22050]);
        fill(&lane, 44100.0, 1.1, Ramp::None, &mut l, &mut r);
        let hz_var = zero_crossings(&l) as f64 / 2.0 / 0.5;
        assert!((hz_var - 1100.0).abs() < 15.0, "varispeed control should be ~1100 Hz, got {hz_var}");
    }

    #[test]
    fn output_is_aligned_to_the_requested_source_position() {
        // Silence, then a tone starting at 2.0 s of source time.
        let lane = sine_lane(44100, 6.0, 1000.0, 2.0);
        for rate in [1.0f64, 1.1, 0.9] {
            // Start 0.5 s before the onset; the tone should reach the output (2.0 - 1.5)/rate later.
            let out = run_stretch(&lane, 1.5, rate, 44100.0, 1.2);
            let env: Vec<f32> = out.chunks(64).map(|c| c.iter().fold(0.0f32, |m, s| m.max(s.abs()))).collect();
            let onset_frames = env.iter().position(|&e| e > 0.25).expect("tone never appeared") * 64;
            let expected = (0.5 / rate * 44100.0) as i64;
            let err_ms = (onset_frames as i64 - expected).abs() as f64 / 44.1;
            assert!(err_ms < 25.0, "rate {rate}: onset {onset_frames} vs expected {expected} ({err_ms:.1} ms off)");
        }
    }

    #[test]
    fn staggering_keeps_alignment_and_pitch() {
        let lane = sine_lane(44100, 6.0, 1000.0, 2.0);
        for slot in [0usize, 3, 7] {
            let step = 1.1;
            let mut st = StretchLane::new(44100, 256).with_stagger(44100, slot, 8);
            let (mut l, mut r) = (vec![0.0f32; 256], vec![0.0f32; 256]);
            let mut out = Vec::new();
            for b in 0..200 {
                let x = 1.5 + b as f64 * 256.0 * step / 44100.0;
                st.render(&lane, x, step, 44100.0, b == 0, Ramp::None, &mut l, &mut r);
                out.extend_from_slice(&l);
            }
            let env: Vec<f32> = out.chunks(64).map(|c| c.iter().fold(0.0f32, |m, s| m.max(s.abs()))).collect();
            let onset = env.iter().position(|&e| e > 0.25).expect("no tone") * 64;
            let expected = (0.5 / step * 44100.0) as i64;
            let err_ms = (onset as i64 - expected).abs() as f64 / 44.1;
            assert!(err_ms < 25.0, "slot {slot}: {err_ms:.1} ms off");
            let steady = &out[onset + 8000..onset + 8000 + 22050];
            let hz = zero_crossings(steady) as f64 / 2.0 / 0.5;
            assert!((hz - 1000.0).abs() < 15.0, "slot {slot}: pitch {hz}");
        }
    }

    #[test]
    fn handles_a_different_host_sample_rate_without_changing_pitch() {
        let lane = sine_lane(44100, 6.0, 1000.0, 0.0);
        let out = run_stretch(&lane, 1.0, 1.0, 48000.0, 1.5);
        let steady = &out[48000 / 2..48000];
        let hz = zero_crossings(steady) as f64 / 2.0 / 0.5;
        assert!((hz - 1000.0).abs() < 15.0, "got {hz} Hz");
    }

    #[test]
    fn reading_past_the_end_is_silent_not_a_crash() {
        let lane = sine_lane(44100, 1.0, 500.0, 0.0);
        let out = run_stretch(&lane, 5.0, 1.0, 44100.0, 0.5);
        assert!(out.iter().all(|s| s.abs() < 1e-3));
    }
}
