//! The audio thread must not allocate. The stretcher is C++, so Rust's allocator can't see it;
//! this counts libc malloc calls instead. Run with `tools/rt_alloc_check.sh` (macOS).

#![cfg(target_os = "macos")]
use std::ffi::{c_char, c_void};

use tvr_mashup_player::bundle::Lane;
use tvr_mashup_player::engine::{fill, Ramp, StretchLane};

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

fn counter() -> (extern "C" fn(), extern "C" fn() -> i64) {
    let rtld_default = -2isize as *mut c_void;
    unsafe {
        let b = dlsym(rtld_default, c"mc_begin".as_ptr());
        let e = dlsym(rtld_default, c"mc_end".as_ptr());
        assert!(!b.is_null() && !e.is_null(), "malloc counter not loaded; run tools/rt_alloc_check.sh");
        (std::mem::transmute(b), std::mem::transmute(e))
    }
}

#[test]
#[ignore = "needs the malloc interposer; run tools/rt_alloc_check.sh"]
fn playback_path_never_allocates() {
    let sr = 44100u32;
    let frames = sr as usize * 8;
    let data: Vec<f32> = (0..frames).flat_map(|i| { let v = ((i as f32) * 0.05).sin() * 0.4; [v, v] }).collect();
    let lane = Lane { label: "t".into(), sample_rate: sr as f32, frames, data };

    let max_block = 512;
    let mut st = StretchLane::new(sr, max_block).with_stagger(sr, 5, 8); // construction may allocate
    let (mut l, mut r) = (vec![0.0f32; max_block], vec![0.0f32; max_block]);
    let (begin, end) = counter();

    begin();
    let step = 1.07;
    let mut x = 0.5;
    for b in 0..400 {
        // Start, seeks (every 100 blocks), then steady blocks of mixed sizes.
        let seek = b % 100 == 0;
        let n = [512, 256, 64, 480][b % 4];
        let ramp = if seek { Ramp::In(128) } else { Ramp::None };
        if seek { x = 0.5 + b as f64 * 0.01; }
        st.render(&lane, x, step, sr as f64, seek, ramp, &mut l[..n], &mut r[..n]);
        x += n as f64 * step / sr as f64;
    }
    for _ in 0..100 {
        fill(&lane, 1000.0, 1.07, Ramp::None, &mut l, &mut r);
    }
    let allocs = end();
    assert_eq!(allocs, 0, "the playback path made {allocs} heap allocations");
}

/// Control: proves the counter sees both Rust and C++ allocations, so a zero above means something.
#[test]
#[ignore = "needs the malloc interposer; run tools/rt_alloc_check.sh"]
fn counter_sees_rust_and_cpp_allocations() {
    let (begin, end) = counter();
    begin();
    let v: Vec<u8> = vec![1; 4096];
    std::hint::black_box(&v);
    let rust_allocs = end();
    assert!(rust_allocs > 0, "counter missed a Rust allocation");

    begin();
    let st = StretchLane::new(44100, 256); // constructs the C++ stretcher
    std::hint::black_box(&st);
    let cpp_allocs = end();
    assert!(cpp_allocs > 0, "counter missed the C++ stretcher's allocations");
    eprintln!("control: rust={rust_allocs}, stretcher construction={cpp_allocs} allocations");
}
