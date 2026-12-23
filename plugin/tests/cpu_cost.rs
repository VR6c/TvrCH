//! How much of a core 8 stretched stereo lanes take. `cargo test --release --test cpu_cost -- --ignored --nocapture`

use std::time::Instant;
use tvr_mashup_player::bundle::Lane;
use tvr_mashup_player::engine::{Ramp, StretchLane};

#[test]
#[ignore = "benchmark"]
fn eight_stretched_lanes() {
    let sr = 44100u32;
    let frames = sr as usize * 30;
    let data: Vec<f32> = (0..frames).flat_map(|i| { let v = ((i as f32) * 0.03).sin() * 0.3; [v, v] }).collect();
    let lane = Lane { label: "t".into(), sample_rate: sr as f32, frames, data };
    for block in [64usize, 256, 1024] {
        let mut lanes: Vec<StretchLane> = (0..8).map(|i| StretchLane::new(sr, block).with_stagger(sr, i, 8)).collect();
        let (mut l, mut r) = (vec![0.0f32; block], vec![0.0f32; block]);
        let blocks = sr as usize * 10 / block; // 10 s of audio
        let t = Instant::now();
        let mut worst = 0.0f64; // steady-state blocks only
        let mut seek_cost = 0.0f64;
        for b in 0..blocks {
            let t0 = Instant::now();
            let x = 1.0 + (b * block) as f64 * 1.1 / sr as f64;
            for st in lanes.iter_mut() {
                st.render(&lane, x, 1.1, sr as f64, b == 0, Ramp::None, &mut l, &mut r);
            }
            let dt = t0.elapsed().as_secs_f64();
            if b == 0 { seek_cost = dt } else { worst = worst.max(dt) }
        }
        let used = t.elapsed().as_secs_f64() / 10.0;
        let budget = block as f64 / sr as f64;
        eprintln!("block {block:5}: {:5.1}% of one core | steady worst {:5.1}% of {:.1} ms budget | start/seek block {:5.1} ms ({:.0}% of budget)", used * 100.0, worst / budget * 100.0, budget * 1000.0, seek_cost * 1000.0, seek_cost / budget * 100.0);
    }
}
