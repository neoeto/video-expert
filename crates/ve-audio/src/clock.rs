use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, AtomicU64, Ordering, fence};

use ve_core::TimeUs;

/// Master playback clock driven by the audio hardware output callback.
/// Video frames synchronize against this monotonic clock to eliminate A/V drift.
#[derive(Debug)]
pub struct AudioClock {
    version: AtomicU64,
    base_time_us: AtomicI64,
    frames_played: AtomicU64,
    sample_rate: AtomicU32,
    playing: AtomicBool,
}

impl AudioClock {
    pub fn new(sample_rate: u32) -> Self {
        Self {
            version: AtomicU64::new(0),
            base_time_us: AtomicI64::new(0),
            frames_played: AtomicU64::new(0),
            sample_rate: AtomicU32::new(sample_rate.max(8_000)),
            playing: AtomicBool::new(false),
        }
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate.load(Ordering::Relaxed)
    }

    pub fn set_sample_rate(&self, sr: u32) {
        self.sample_rate.store(sr.max(8_000), Ordering::Relaxed);
    }

    pub fn is_playing(&self) -> bool {
        self.playing.load(Ordering::Acquire)
    }

    pub fn set_playing(&self, playing: bool) {
        self.playing.store(playing, Ordering::Release);
    }

    pub fn frames_played(&self) -> u64 {
        self.frames_played.load(Ordering::Acquire)
    }

    pub fn seek(&self, time_us: TimeUs) {
        // Odd version marks an in-progress update so concurrent readers never observe
        // a torn (new base_time_us, old frames_played) pair.
        self.version.fetch_add(1, Ordering::AcqRel);
        self.base_time_us.store(time_us.max(0), Ordering::Release);
        self.frames_played.store(0, Ordering::Release);
        self.version.fetch_add(1, Ordering::Release);
    }

    pub fn advance_frames(&self, frames: u64) {
        if self.is_playing() {
            self.frames_played.fetch_add(frames, Ordering::AcqRel);
        }
    }

    pub fn current_time_us(&self) -> TimeUs {
        loop {
            let v1 = self.version.load(Ordering::Acquire);
            if v1 & 1 != 0 {
                std::hint::spin_loop();
                continue;
            }
            let base = self.base_time_us.load(Ordering::Acquire);
            let frames = self.frames_played.load(Ordering::Acquire);
            let sr = self.sample_rate.load(Ordering::Relaxed).max(1) as u64;
            fence(Ordering::Acquire);
            let v2 = self.version.load(Ordering::Acquire);
            if v1 == v2 {
                let elapsed_us = ((frames as u128 * 1_000_000) / sr as u128) as i64;
                return base + elapsed_us;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_seek_resets_elapsed_frames() {
        let clock = AudioClock::new(48_000);
        clock.seek(2_000_000);
        clock.set_playing(true);
        clock.advance_frames(48_000);
        assert_eq!(clock.current_time_us(), 3_000_000);

        clock.seek(0);
        assert_eq!(clock.frames_played(), 0);
        assert_eq!(clock.current_time_us(), 0);
    }

    #[test]
    fn clock_does_not_advance_while_paused() {
        let clock = AudioClock::new(48_000);
        clock.seek(1_000_000);
        clock.advance_frames(24_000);
        assert_eq!(clock.current_time_us(), 1_000_000);
    }
}
