use std::sync::Arc;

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

pub struct AudioPlaybackEngine {
    clock: Arc<AudioClock>,
    producer: Arc<Mutex<HeapProd<f32>>>,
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
        let rb = HeapRb::<f32>::new(preferred_sample_rate as usize * 2 * 2); // 2 seconds stereo buffer
        let (prod, cons) = rb.split();
        let clock = Arc::new(AudioClock::new(preferred_sample_rate));

        match Self::build_cpal_stream(preferred_sample_rate, cons, Arc::clone(&clock)) {
            Ok((stream, actual_sr, channels)) => {
                clock.set_sample_rate(actual_sr);
                info!(
                    sample_rate = actual_sr,
                    channels = channels,
                    "Initialized cpal audio playback engine"
                );
                Self {
                    clock,
                    producer: Arc::new(Mutex::new(prod)),
                    sample_rate: actual_sr,
                    channels,
                    _stream: Some(stream),
                }
            }
            Err(err) => {
                warn!("Audio device unavailable ({err}); running in silent clock mode");
                Self {
                    clock,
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
        mut consumer: HeapCons<f32>,
        clock: Arc<AudioClock>,
    ) -> Result<(cpal::Stream, u32, usize), AudioEngineError> {
        let host = cpal::default_host();
        let device = host
            .default_output_device()
            .ok_or(AudioEngineError::NoOutputDevice)?;
        let default_cfg = device
            .default_output_config()
            .map_err(|e| AudioEngineError::DeviceError(e.to_string()))?;

        let sample_rate = default_cfg.sample_rate().0.max(preferred_sr.min(48_000));
        let channels = default_cfg.channels() as usize;
        let config = cpal::StreamConfig {
            channels: default_cfg.channels(),
            sample_rate: cpal::SampleRate(default_cfg.sample_rate().0),
            buffer_size: cpal::BufferSize::Default,
        };
        let actual_sr = config.sample_rate.0;
        let _ = sample_rate;

        let err_fn = |err| warn!("cpal audio output stream error: {err}");

        let stream = device
            .build_output_stream(
                &config,
                move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                    let playing = clock.is_playing();
                    let frames = data.len() / channels.max(1);
                    if !playing {
                        data.fill(0.0);
                        return;
                    }
                    for frame in data.chunks_mut(channels.max(1)) {
                        let l = consumer.try_pop().unwrap_or(0.0);
                        let r = consumer.try_pop().unwrap_or(l);
                        if channels >= 2 {
                            frame[0] = l;
                            frame[1] = r;
                            for ch in frame.iter_mut().skip(2) {
                                *ch = 0.0;
                            }
                        } else if channels == 1 {
                            frame[0] = (l + r) * 0.5;
                        }
                    }
                    clock.advance_frames(frames as u64);
                },
                err_fn,
                None,
            )
            .map_err(|e| AudioEngineError::DeviceError(e.to_string()))?;

        stream
            .play()
            .map_err(|e| AudioEngineError::DeviceError(e.to_string()))?;

        Ok((stream, actual_sr, channels))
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

    pub fn start(&self, start_time_us: TimeUs) {
        self.clock.seek(start_time_us);
        self.clock.set_playing(true);
    }

    pub fn pause(&self) {
        self.clock.set_playing(false);
    }

    pub fn seek(&self, time_us: TimeUs) {
        self.clock.seek(time_us);
    }

    /// Pushes interleaved stereo f32 samples into the lock-free playback ring buffer.
    /// Returns number of float samples pushed.
    pub fn push_stereo_samples(&self, samples: &[f32]) -> usize {
        let mut prod = self.producer.lock();
        prod.push_slice(samples)
    }

    pub fn vacant_stereo_frames(&self) -> usize {
        let prod = self.producer.lock();
        prod.vacant_len() / 2
    }
}
