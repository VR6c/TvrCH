//! Reads a TVR Mashup Studio "DAW bundle": `project.json` + `stems/{track_id}_{stem}.wav`.
//!
//! The backend renders every lane at the project's target BPM, already stretched and pitch-shifted,
//! with bar 1 at t = 0. The plugin therefore only has to play them against the host's beat position.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Deserialize;

pub const STEMS: [&str; 4] = ["drums", "bass", "vocals", "other"];
pub const MAX_TRACKS: usize = 2;
pub const MAX_LANES: usize = MAX_TRACKS * STEMS.len();

#[derive(Deserialize)]
struct ProjectFile {
    timeline: TimelineFile,
}

#[derive(Deserialize)]
struct TimelineFile {
    target_bpm: f64,
    tracks: Vec<TrackFile>,
    #[serde(default)]
    markers: Vec<MarkerFile>,
}

#[derive(Deserialize)]
struct TrackFile {
    track_id: String,
}

#[derive(Deserialize)]
struct MarkerFile {
    bar: f64,
    label: String,
}

/// One stem, decoded to interleaved stereo `f32`.
pub struct Lane {
    pub label: String,
    pub sample_rate: f32,
    pub frames: usize,
    pub data: Vec<f32>,
}

pub struct Bundle {
    pub dir: PathBuf,
    /// Modification time of `project.json`; a change means the app exported a new bundle.
    pub stamp: SystemTime,
    pub target_bpm: f64,
    pub lanes: [Option<Lane>; MAX_LANES],
    /// `(bar, label)` pairs from the timeline.
    pub markers: Vec<(f64, String)>,
    pub duration_sec: f64,
}

impl std::fmt::Debug for Bundle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Bundle").field("dir", &self.dir).field("target_bpm", &self.target_bpm).field("lanes", &self.lane_count()).finish()
    }
}

impl Bundle {
    pub fn lane_count(&self) -> usize {
        self.lanes.iter().flatten().count()
    }
}

pub fn project_stamp(dir: &Path) -> Option<SystemTime> {
    std::fs::metadata(dir.join("project.json")).and_then(|m| m.modified()).ok()
}

pub fn load(dir: &Path) -> Result<Bundle, String> {
    let json_path = dir.join("project.json");
    let stamp = project_stamp(dir).ok_or_else(|| format!("no project.json in {}", dir.display()))?;
    let text = std::fs::read_to_string(&json_path).map_err(|e| format!("{}: {e}", json_path.display()))?;
    let project: ProjectFile = serde_json::from_str(&text).map_err(|e| format!("project.json: {e}"))?;
    let tl = project.timeline;
    if !(tl.target_bpm > 0.0) {
        return Err("project.json has no valid target_bpm".into());
    }

    let mut lanes: [Option<Lane>; MAX_LANES] = Default::default();
    let mut duration_sec = 0.0f64;
    for (ti, track) in tl.tracks.iter().take(MAX_TRACKS).enumerate() {
        for (si, stem) in STEMS.iter().enumerate() {
            let path = dir.join("stems").join(format!("{}_{stem}.wav", track.track_id));
            if !path.is_file() {
                continue;
            }
            let (data, sample_rate) = read_wav(&path)?;
            let frames = data.len() / 2;
            duration_sec = duration_sec.max(frames as f64 / sample_rate as f64);
            let letter = if ti == 0 { 'A' } else { 'B' };
            let mut name = stem.to_string();
            name[..1].make_ascii_uppercase();
            lanes[ti * STEMS.len() + si] =
                Some(Lane { label: format!("{letter} {name}"), sample_rate, frames, data });
        }
    }
    if lanes.iter().all(Option::is_none) {
        return Err(format!("no stems found in {}", dir.join("stems").display()));
    }

    Ok(Bundle {
        dir: dir.to_path_buf(),
        stamp,
        target_bpm: tl.target_bpm,
        lanes,
        markers: tl.markers.into_iter().map(|m| (m.bar, m.label)).collect(),
        duration_sec,
    })
}

/// Decode any 16/24/32-bit int or 32-bit float WAV to interleaved stereo.
pub fn read_wav(path: &Path) -> Result<(Vec<f32>, f32), String> {
    let mut reader = hound::WavReader::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let spec = reader.spec();
    let ch = spec.channels as usize;
    if ch == 0 {
        return Err(format!("{}: no channels", path.display()));
    }
    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader
            .samples::<f32>()
            .collect::<Result<_, _>>()
            .map_err(|e| format!("{}: {e}", path.display()))?,
        hound::SampleFormat::Int => {
            let scale = 1.0 / (1i64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .map(|s| s.map(|v| v as f32 * scale))
                .collect::<Result<_, _>>()
                .map_err(|e| format!("{}: {e}", path.display()))?
        }
    };
    let frames = interleaved.len() / ch;
    let mut out = Vec::with_capacity(frames * 2);
    for f in interleaved.chunks_exact(ch) {
        out.push(f[0]);
        out.push(if ch > 1 { f[1] } else { f[0] });
    }
    Ok((out, spec.sample_rate as f32))
}

/// `~/Documents/TVR Mashup Studio/Plugin/current` — where the desktop app's "Send to plugin" writes.
pub fn default_dir() -> PathBuf {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default();
    home.join("Documents").join("TVR Mashup Studio").join("Plugin").join("current")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_wav(path: &Path, sr: u32, bits: u16, ch: u16, frames: usize) {
        let spec = hound::WavSpec { channels: ch, sample_rate: sr, bits_per_sample: bits, sample_format: hound::SampleFormat::Int };
        let mut w = hound::WavWriter::create(path, spec).unwrap();
        let max = (1i64 << (bits - 1)) - 1;
        for _ in 0..frames {
            for c in 0..ch {
                w.write_sample(if c == 0 { (max / 2) as i32 } else { -(max / 4) as i32 }).unwrap();
            }
        }
        w.finalize().unwrap();
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tvr_plugin_test_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("stems")).unwrap();
        d
    }

    #[test]
    fn reads_24bit_stereo_and_scales_to_unit_range() {
        let d = tmp("wav24");
        write_wav(&d.join("a.wav"), 44100, 24, 2, 10);
        let (data, sr) = read_wav(&d.join("a.wav")).unwrap();
        assert_eq!(sr, 44100.0);
        assert_eq!(data.len(), 20);
        assert!((data[0] - 0.5).abs() < 1e-3 && (data[1] + 0.25).abs() < 1e-3);
    }

    #[test]
    fn mono_is_duplicated_to_both_channels() {
        let d = tmp("mono");
        write_wav(&d.join("m.wav"), 48000, 16, 1, 4);
        let (data, _) = read_wav(&d.join("m.wav")).unwrap();
        assert_eq!(data.len(), 8);
        assert_eq!(data[0], data[1]);
    }

    #[test]
    fn loads_lanes_in_track_then_stem_order() {
        let d = tmp("bundle");
        std::fs::write(
            d.join("project.json"),
            r#"{"sample_rate":44100,"timeline":{"target_bpm":128.5,"tracks":[{"track_id":"aa"},{"track_id":"bb"}],"markers":[{"bar":9.0,"label":"drop"}]}}"#,
        )
        .unwrap();
        write_wav(&d.join("stems/aa_bass.wav"), 44100, 24, 2, 100);
        write_wav(&d.join("stems/bb_vocals.wav"), 44100, 24, 2, 50);
        let b = load(&d).unwrap();
        assert_eq!(b.target_bpm, 128.5);
        assert_eq!(b.lane_count(), 2);
        assert_eq!(b.lanes[1].as_ref().unwrap().label, "A Bass");
        assert_eq!(b.lanes[6].as_ref().unwrap().label, "B Vocals");
        assert_eq!(b.markers, vec![(9.0, "drop".to_string())]);
    }

    #[test]
    fn errors_are_readable() {
        let d = tmp("empty");
        assert!(load(&d).unwrap_err().contains("no project.json"));
        std::fs::write(d.join("project.json"), r#"{"timeline":{"target_bpm":120,"tracks":[{"track_id":"x"}]}}"#).unwrap();
        assert!(load(&d).unwrap_err().contains("no stems"));
        std::fs::write(d.join("project.json"), "not json").unwrap();
        assert!(load(&d).unwrap_err().contains("project.json"));
    }

    /// Loads the real bundle the backend produced, when it is present in the repo.
    #[test]
    fn loads_a_real_backend_bundle() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../projects/collect_money/renders/bundle_fulltest_bundle");
        if !dir.is_dir() {
            return;
        }
        let b = load(&dir).unwrap();
        assert!(b.target_bpm > 60.0 && b.target_bpm < 220.0);
        assert!(b.lane_count() >= 1);
        assert!(b.duration_sec > 1.0);
    }
}
