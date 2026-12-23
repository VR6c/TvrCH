//! State shared by the audio thread, the editor and the background loader.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicPtr, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use arc_swap::ArcSwapOption;
use nih_plug::prelude::AtomicF32;

use crate::bundle::{self, Bundle, MAX_LANES};

pub struct Shared {
    /// Current bundle, for the editor and the loader. Not for the audio thread: `ArcSwap::load`
    /// allocates a per-thread node the first time a thread calls it.
    pub bundle: ArcSwapOption<Bundle>,
    /// The same bundle as a raw pointer for the audio thread (null = none). It points into the `Arc`
    /// held by `bundle`; see `publish` for why it is never dangling while `in_block` is set.
    pub rt_bundle: AtomicPtr<Bundle>,
    /// True while the audio thread is inside `process` and may be using `rt_bundle`.
    pub in_block: AtomicBool,
    pub status: Mutex<Status>,
    pub force_reload: AtomicBool,
    pub stop: AtomicBool,
    // Live readouts for the editor.
    pub host_tempo: AtomicF32,
    pub playing: AtomicBool,
    pub play_pos_sec: AtomicF32,
    pub peaks: [AtomicF32; MAX_LANES],
}

#[derive(Clone, Default)]
pub struct Status {
    pub loading: bool,
    pub error: Option<String>,
}

impl Shared {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            bundle: ArcSwapOption::empty(),
            rt_bundle: AtomicPtr::new(std::ptr::null_mut()),
            in_block: AtomicBool::new(false),
            status: Mutex::new(Status::default()),
            force_reload: AtomicBool::new(false),
            stop: AtomicBool::new(false),
            host_tempo: AtomicF32::new(0.0),
            playing: AtomicBool::new(false),
            play_pos_sec: AtomicF32::new(0.0),
            peaks: std::array::from_fn(|_| AtomicF32::new(0.0)),
        })
    }

    fn set_status(&self, loading: bool, error: Option<String>) {
        if let Ok(mut s) = self.status.lock() {
            *s = Status { loading, error };
        }
    }

    /// Make `new` the current bundle without ever freeing one the audio thread might be reading.
    ///
    /// The audio thread sets `in_block` before it loads `rt_bundle` and clears it when the block
    /// ends (all `SeqCst`). After the swap we wait until we see `in_block` clear: either that block
    /// has finished with the old bundle, or the next one will load the new pointer. Only then is the
    /// old bundle dropped, and always on this thread, never the audio thread.
    pub fn publish(&self, new: Bundle) {
        let new = Arc::new(new);
        let ptr = Arc::as_ptr(&new) as *mut Bundle;
        let old = self.bundle.swap(Some(new));
        self.rt_bundle.store(ptr, Ordering::SeqCst);
        while self.in_block.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(1));
        }
        drop(old);
    }

    /// Watches `path` and (re)loads when the target folder changes or its `project.json` is
    /// rewritten, so a new "Send to plugin" in the desktop app shows up without touching the editor.
    /// Runs until `stop` is set.
    pub fn watch(self: Arc<Self>, path: impl Fn() -> PathBuf + Send + 'static) {
        std::thread::Builder::new()
            .name("tvr-bundle-watch".into())
            .spawn(move || {
                let mut failed: Option<(PathBuf, Option<std::time::SystemTime>)> = None;
                while !self.stop.load(Ordering::Relaxed) {
                    let dir = path();
                    let stamp = bundle::project_stamp(&dir);
                    let loaded = self.bundle.load();
                    let current = loaded.as_ref().map(|b| (b.dir.clone(), Some(b.stamp)));
                    drop(loaded);
                    let forced = self.force_reload.swap(false, Ordering::Relaxed);
                    let wanted = (dir.clone(), stamp);
                    // Don't retry a failing bundle every second; only when it changes or on request.
                    let stale = current.as_ref() != Some(&wanted) && failed.as_ref() != Some(&wanted);
                    if stamp.is_some() && (stale || forced) {
                        self.set_status(true, None);
                        match bundle::load(&dir) {
                            Ok(b) => {
                                failed = None;
                                nih_plug::nih_log!("TVR Mashup Player: loaded {} stems at {:.2} BPM from {}", b.lane_count(), b.target_bpm, b.dir.display());
                                self.publish(b);
                                self.set_status(false, None);
                            }
                            Err(e) => {
                                failed = Some(wanted);
                                self.set_status(false, Some(e));
                            }
                        }
                    } else if stamp.is_none() && current.is_none() {
                        self.set_status(false, Some(format!("No bundle at {}", dir.display())));
                    }
                    std::thread::sleep(Duration::from_millis(1000));
                }
            })
            .ok();
    }
}

/// Marks the audio thread as inside `process` for as long as it lives.
pub struct BlockGuard<'a>(&'a AtomicBool);

impl<'a> BlockGuard<'a> {
    pub fn enter(flag: &'a AtomicBool) -> Self {
        flag.store(true, Ordering::SeqCst);
        Self(flag)
    }
}

impl Drop for BlockGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    fn fake(bpm: f64) -> Bundle {
        Bundle {
            dir: PathBuf::new(),
            stamp: SystemTime::UNIX_EPOCH,
            target_bpm: bpm,
            lanes: Default::default(),
            markers: Vec::new(),
            duration_sec: bpm * 2.0,
        }
    }

    /// An "audio thread" hammers the read side while bundles are swapped. With `MallocScribble=1`
    /// freed memory is overwritten, so reading a freed bundle fails the invariant below.
    #[test]
    fn swapping_never_frees_a_bundle_in_use() {
        let shared = Shared::new();
        shared.publish(fake(100.0));
        let started = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let reader = {
            let shared = shared.clone();
            let started = started.clone();
            std::thread::spawn(move || {
                let mut reads = 0u64;
                while !shared.stop.load(Ordering::Relaxed) {
                    let _g = BlockGuard::enter(&shared.in_block);
                    let p = shared.rt_bundle.load(Ordering::SeqCst);
                    let b = unsafe { p.as_ref() }.expect("bundle");
                    for _ in 0..200 {
                        assert_eq!(b.duration_sec, b.target_bpm * 2.0, "read a freed or torn bundle");
                    }
                    reads += 1;
                    started.store(true, Ordering::SeqCst);
                    drop(_g);
                    std::thread::sleep(Duration::from_micros(100)); // a real audio thread idles between blocks
                }
                reads
            })
        };
        // Don't start swapping until the reader is really running, or it may never read at all.
        while !started.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(1));
        }
        for i in 0..500 {
            shared.publish(fake(101.0 + i as f64));
        }
        shared.stop.store(true, Ordering::Relaxed);
        assert!(reader.join().unwrap() > 0);
    }
}
