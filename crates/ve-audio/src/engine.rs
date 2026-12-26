use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use parking_lot::Mutex;
use ringbuf::{
    HeapCons, HeapProd, HeapRb,
    traits::{Consumer, Observer, Producer, Split},
};
use thiserror::Error;
use tracing::{info, warn};
use ve_core::TimeUs;

use crate::clock::AudioClock;

#[derive(Debug, Error)]
pub enum AudioEngineError {
    #[error("no default audio output device available")]
    NoOutputDevice,
    #[error("audio device error: {0}")]
    DeviceError(String),
}

/// Stereo PCM frame tagged with the playback session epoch that produced it.
/// Tagging frames allows lock-free, instantaneous flushing of stale buffered audio on pause/seek
/// without ever racing with the real-time audio callback thread.
#[derive(Debug, Clone, Copy, Default)]
struct StampedStereoFrame {
    epoch: u64,
    left: f32,
    right: f32,
}

fn render_audio_callback(
    consumer: &mut HeapCons<StampedStereoFrame>,
    clock: &AudioClock,
    playback_epoch: &AtomicU64,
    channels: usize,
    data: &mut [f32],
) {
    let ch_count = channels.max(1);
    let current_epoch = playback_epoch.load(Ordering::Acquire);

    // Always discard any stale frames belonging to previous playback epochs,
    // even while paused, so the ring buffer empties immediately on pause/seek
    // while preserving newly pre-buffered frames for `current_epoch`.
    while let Some(front) = consumer.first() {
        if front.epoch != current_epoch {
            let _ = consumer.try_pop();
        } else {
            break;
        }
    }

    if !clock.is_playing() {
        data.fill(0.0);
        return;
    }

    let frames = data.len() / ch_count;
    for frame in data.chunks_mut(ch_count) {
        let (l, r) = loop {
            match consumer.try_pop() {
                Some(f) if f.epoch == current_epoch => break (f.left, f.right),
                Some(_) => continue,
                None => break (0.0, 0.0),
            }
        };
        if ch_count >= 2 {
            frame[0] = l;
            frame[1] = r;
            for ch in frame.iter_mut().skip(2) {
                *ch = 0.0;
            }
        } else {
            frame[0] = (l + r) * 0.5;
        }
    }

    // Only advance the clock if this playback session is still active and was not
    // superseded by a pause/seek mid-callback.
    if playback_epoch.load(Ordering::Acquire) == current_epoch && clock.is_playing() {
        clock.advance_frames(frames as u64);
    }
}

pub struct AudioPlaybackEngine {
    clock: Arc<AudioClock>,
    playback_epoch: Arc<AtomicU64>,
    epoch_pushed_frames: AtomicU64,
    producer: Arc<Mutex<HeapProd<StampedStereoFrame>>>,
    sample_rate: u32,
    channels: usize,
    _stream: Option<cpal::Stream>,
}

// cpal::Stream is not Send on some platforms; AudioPlaybackEngine is controlled via Arc<Mutex<...>>
// or kept on a dedicated audio controller thread. We wrap stream lifecycle safely.
unsafe impl Send for AudioPlaybackEngine {}
unsafe impl Sync for AudioPlaybackEngine {}

impl AudioPlaybackEngine {
    /// Initializes system audio output via cpal. If no audio hardware is available (e.g. headless CI),
    /// creates a silent virtual engine so clock & APIs remain usable.
    pub fn new(preferred_sample_rate: u32) -> Self {
        let clock = Arc::new(AudioClock::new(preferred_sample_rate));
        let playback_epoch = Arc::new(AtomicU64::new(1));

        match Self::build_cpal_stream(
            preferred_sample_rate,
            Arc::clone(&clock),
            Arc::clone(&playback_epoch),
        ) {
            Ok((stream, prod, actual_sr, channels)) => {
                info!(
                    sample_rate = actual_sr,
                    channels = channels,
                    "Initialized cpal audio playback engine"
                );
                Self {
                    clock,
                    playback_epoch,
                    epoch_pushed_frames: AtomicU64::new(0),
                    producer: Arc::new(Mutex::new(prod)),
                    sample_rate: actual_sr,
                    channels,
                    _stream: Some(stream),
                }
            }
            Err(err) => {
                warn!("Audio device unavailable ({err}); running in silent clock mode");
                let rb = HeapRb::<StampedStereoFrame>::new(preferred_sample_rate.max(8_000) as usize * 2);
                let (prod, _cons) = rb.split();
                Self {
                    clock,
                    playback_epoch,
                    epoch_pushed_frames: AtomicU64::new(0),
                    producer: Arc::new(Mutex::new(prod)),
                    sample_rate: preferred_sample_rate,
                    channels: 2,
                    _stream: None,
                }
            }
        }
    }

    fn build_cpal_stream(
        preferred_sr: u32,
        clock: Arc<AudioClock>,
        playback_epoch: Arc<AtomicU64>,
    ) -> Result<(cpal::Stream, HeapProd<StampedStereoFrame>, u32, usize), AudioEngineError> {
        let host = cpal::default_host();
        let device = host
            .default_output_device()
            .ok_or(AudioEngineError::NoOutputDevice)?;
        let default_cfg = device
            .default_output_config()
            .map_err(|e| AudioEngineError::DeviceError(e.to_string()))?;

        let channels = default_cfg.channels() as usize;
        let config = cpal::StreamConfig {
            channels: default_cfg.channels(),
            sample_rate: cpal::SampleRate(default_cfg.sample_rate().0),
            buffer_size: cpal::BufferSize::Default,
        };
        let actual_sr = config.sample_rate.0.max(8_000);
        let _ = preferred_sr;

        // Configure clock sample rate and ring buffer capacity (2 seconds) before starting the stream.
        clock.set_sample_rate(actual_sr);
        let rb = HeapRb::<StampedStereoFrame>::new(actual_sr as usize * 2);
        let (prod, mut consumer) = rb.split();

        let err_fn = |err| warn!("cpal audio output stream error: {err}");

        let stream = device
            .build_output_stream(
                &config,
                move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                    render_audio_callback(&mut consumer, &clock, &playback_epoch, channels, data);
                },
                err_fn,
                None,
            )
            .map_err(|e| AudioEngineError::DeviceError(e.to_string()))?;

        stream
            .play()
            .map_err(|e| AudioEngineError::DeviceError(e.to_string()))?;

        Ok((stream, prod, actual_sr, channels))
    }

    pub fn clock(&self) -> Arc<AudioClock> {
        Arc::clone(&self.clock)
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    pub fn channels(&self) -> usize {
        self.channels
    }

    pub fn has_hardware_output(&self) -> bool {
        self._stream.is_some()
    }

    pub fn current_epoch(&self) -> u64 {
        self.playback_epoch.load(Ordering::Acquire)
    }

    /// Starts a fresh playback epoch positioned at `start_time_us` while keeping output
    /// muted until `activate_session(epoch)` is called once the first audio block is queued.
    /// Any previously buffered audio frames are invalidated and discarded immediately.
    pub fn begin_session(&self, start_time_us: TimeUs) -> u64 {
        let _prod = self.producer.lock();
        self.clock.set_playing(false);
        let epoch = self.playback_epoch.fetch_add(1, Ordering::AcqRel) + 1;
        self.epoch_pushed_frames.store(0, Ordering::Release);
        self.clock.seek(start_time_us);
        epoch
    }

    /// Enables audio playback and clock advancement for `epoch` if it is still the active epoch.
    pub fn activate_session(&self, epoch: u64) -> bool {
        let _prod = self.producer.lock();
        if self.playback_epoch.load(Ordering::Acquire) != epoch {
            return false;
        }
        self.clock.set_playing(true);
        true
    }

    pub fn start(&self, start_time_us: TimeUs) -> u64 {
        let epoch = self.begin_session(start_time_us);
        self.activate_session(epoch);
        epoch
    }

    pub fn pause(&self) {
        let _prod = self.producer.lock();
        self.clock.set_playing(false);
        self.playback_epoch.fetch_add(1, Ordering::AcqRel);
        self.epoch_pushed_frames.store(0, Ordering::Release);
    }

    pub fn seek(&self, time_us: TimeUs) {
        let _prod = self.producer.lock();
        self.clock.set_playing(false);
        self.playback_epoch.fetch_add(1, Ordering::AcqRel);
        self.epoch_pushed_frames.store(0, Ordering::Release);
        self.clock.seek(time_us);
    }

    /// Pushes interleaved stereo f32 samples belonging to `epoch` into the lock-free ring buffer.
    /// Stale pushes from superseded epochs are ignored. Returns the number of stereo frames pushed.
    pub fn push_stereo_frames_for_epoch(&self, epoch: u64, samples: &[f32]) -> usize {
        let mut prod = self.producer.lock();
        if self.playback_epoch.load(Ordering::Acquire) != epoch {
            return 0;
        }
        let mut pushed = 0usize;
        for lr in samples.chunks_exact(2) {
            let frame = StampedStereoFrame {
                epoch,
                left: lr[0],
                right: lr[1],
            };
            if prod.try_push(frame).is_ok() {
                pushed += 1;
            } else {
                break;
            }
        }
        if pushed > 0 {
            self.epoch_pushed_frames
                .fetch_add(pushed as u64, Ordering::AcqRel);
        }
        pushed
    }

    /// Pushes interleaved stereo f32 samples for the current epoch.
    /// Returns number of float samples pushed.
    pub fn push_stereo_samples(&self, samples: &[f32]) -> usize {
        let epoch = self.current_epoch();
        self.push_stereo_frames_for_epoch(epoch, samples) * 2
    }

    /// Number of stereo frames currently queued for `epoch` (excluding stale frames awaiting drain).
    pub fn buffered_frames_for_epoch(&self, epoch: u64) -> usize {
        if self.playback_epoch.load(Ordering::Acquire) != epoch {
            return 0;
        }
        let pushed = self.epoch_pushed_frames.load(Ordering::Acquire);
        let played = self.clock.frames_played();
        pushed.saturating_sub(played) as usize
    }

    pub fn vacant_stereo_frames(&self) -> usize {
        let prod = self.producer.lock();
        prod.vacant_len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_test_engine(
        sample_rate: u32,
        capacity_frames: usize,
    ) -> (AudioPlaybackEngine, HeapCons<StampedStereoFrame>) {
        let rb = HeapRb::<StampedStereoFrame>::new(capacity_frames);
        let (prod, cons) = rb.split();
        let clock = Arc::new(AudioClock::new(sample_rate));
        let playback_epoch = Arc::new(AtomicU64::new(1));
        let engine = AudioPlaybackEngine {
            clock,
            playback_epoch,
            epoch_pushed_frames: AtomicU64::new(0),
            producer: Arc::new(Mutex::new(prod)),
            sample_rate,
            channels: 2,
            _stream: None,
        };
        (engine, cons)
    }

    #[test]
    fn seek_back_to_start_flushes_stale_buffered_audio_immediately() {
        let (engine, mut cons) = make_test_engine(48_000, 48_000);

        // Session 1: start at 0s and pre-buffer audio with marker value 0.25
        let ep1 = engine.begin_session(0);
        let old_samples = vec![0.25_f32; 2_000 * 2];
        assert_eq!(engine.push_stereo_frames_for_epoch(ep1, &old_samples), 2_000);
        assert!(engine.activate_session(ep1));

        // Play 500 frames (~10.4ms); 1,500 stale frames remain buffered in ringbuf
        let mut out = vec![0.0_f32; 500 * 2];
        render_audio_callback(&mut cons, &engine.clock, &engine.playback_epoch, 2, &mut out);
        assert!(out.iter().all(|&s| (s - 0.25).abs() < 1e-6));
        assert_eq!(engine.clock.frames_played(), 500);

        // Pause and immediately start Session 2 back at 0s (without waiting for a paused callback)
        engine.pause();
        let ep2 = engine.begin_session(0);

        // Late push from superseded Session 1 must be ignored
        assert_eq!(engine.push_stereo_frames_for_epoch(ep1, &old_samples), 0);

        // Push new audio from 0s with distinct marker value 0.75
        let new_samples = vec![0.75_f32; 1_000 * 2];
        assert_eq!(engine.push_stereo_frames_for_epoch(ep2, &new_samples), 1_000);

        // Even if a callback fires before activate_session, it drains stale ep1 frames
        // and preserves the newly queued ep2 frames while outputting silence
        let mut paused_out = vec![9.0_f32; 256 * 2];
        render_audio_callback(
            &mut cons,
            &engine.clock,
            &engine.playback_epoch,
            2,
            &mut paused_out,
        );
        assert!(paused_out.iter().all(|&s| s == 0.0));
        assert_eq!(engine.clock.current_time_us(), 0);
        assert_eq!(engine.buffered_frames_for_epoch(ep2), 1_000);

        // Activate Session 2: very first output sample must be 0.75 (0s audio), NOT stale 0.25
        assert!(engine.activate_session(ep2));
        let mut resumed_out = vec![0.0_f32; 512 * 2];
        render_audio_callback(
            &mut cons,
            &engine.clock,
            &engine.playback_epoch,
            2,
            &mut resumed_out,
        );
        assert!(resumed_out.iter().all(|&s| (s - 0.75).abs() < 1e-6));
        assert_eq!(engine.clock.frames_played(), 512);
    }

    #[test]
    fn paused_callback_drains_stale_frames() {
        let (engine, mut cons) = make_test_engine(48_000, 4_096);
        let ep1 = engine.start(1_000_000);
        let samples = vec![0.5_f32; 1_000 * 2];
        assert_eq!(engine.push_stereo_frames_for_epoch(ep1, &samples), 1_000);
        assert_eq!(engine.vacant_stereo_frames(), 3_096);

        engine.pause();
        let mut out = vec![1.0_f32; 128 * 2];
        render_audio_callback(&mut cons, &engine.clock, &engine.playback_epoch, 2, &mut out);
        assert!(out.iter().all(|&s| s == 0.0));
        assert_eq!(engine.vacant_stereo_frames(), 4_096);
    }
}
