use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use tracing::warn;
use ve_audio::{AudioPlaybackEngine, mix_audio_block};
use ve_core::{CommandHistory, Project, TimeUs};
use ve_media::MediaManager;
use ve_render::GpuCompositor;

pub struct PlaybackState {
    pub playing: bool,
    pub start_wall: Instant,
    pub start_time_us: TimeUs,
    pub stop_flag: Option<Arc<AtomicBool>>,
}

pub struct AppState {
    pub project: Arc<Mutex<Project>>,
    pub history: Mutex<CommandHistory>,
    pub media: Arc<MediaManager>,
    pub audio: Arc<AudioPlaybackEngine>,
    pub compositor: Mutex<Option<GpuCompositor>>,
    pub playback: Mutex<PlaybackState>,
    pub export_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub current_project_path: Mutex<Option<String>>,
    pub dirty: AtomicBool,
}

impl AppState {
    pub fn new() -> Self {
        let compositor = match GpuCompositor::new() {
            Ok(c) => Some(c),
            Err(err) => {
                warn!("GPU compositor init deferred/failed: {err}");
                None
            }
        };
        let audio = Arc::new(AudioPlaybackEngine::new(48_000));
        Self {
            project: Arc::new(Mutex::new(Project::new("未命名工程"))),
            history: Mutex::new(CommandHistory::default()),
            media: Arc::new(MediaManager::default()),
            audio,
            compositor: Mutex::new(compositor),
            playback: Mutex::new(PlaybackState {
                playing: false,
                start_wall: Instant::now(),
                start_time_us: 0,
                stop_flag: None,
            }),
            export_cancels: Mutex::new(HashMap::new()),
            current_project_path: Mutex::new(None),
            dirty: AtomicBool::new(false),
        }
    }

    pub fn stop_playback(&self) {
        let mut pb = self.playback.lock();
        if let Some(flag) = pb.stop_flag.take() {
            flag.store(true, Ordering::Release);
        }
        pb.playing = false;
        self.audio.pause();
    }

    pub fn start_playback(&self, start_time_us: TimeUs) {
        self.stop_playback();

        let clamped = start_time_us.max(0);
        let duration_us = self.project.lock().duration_us();
        if duration_us <= 0 {
            return;
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let epoch = self.audio.begin_session(clamped);
        {
            let mut pb = self.playback.lock();
            pb.playing = true;
            pb.start_wall = Instant::now();
            pb.start_time_us = clamped;
            pb.stop_flag = Some(Arc::clone(&stop_flag));
        }

        if !self.audio.has_hardware_output() {
            self.audio.activate_session(epoch);
            return;
        }

        let project_arc = Arc::clone(&self.project);
        let media_arc = Arc::clone(&self.media);
        let audio_arc = Arc::clone(&self.audio);
        let sample_rate = audio_arc.sample_rate().max(8_000);

        // Dedicated real-time audio mixer feeder pumping epoch-tagged frames into the ring buffer.
        // We keep ~250ms buffered ahead (inside a 2s ring buffer) so playback stays glitch-free
        // while leaving ample headroom for instantaneous seek/restart without waiting for drain.
        std::thread::spawn(move || {
            let block_frames = (sample_rate as usize / 25).max(512); // ~40ms blocks
            let target_buffer_frames = ((sample_rate as usize) / 4).max(block_frames * 3);
            let mut frames_mixed: u64 = 0;
            let mut activated = false;

            while !stop_flag.load(Ordering::Acquire) && audio_arc.current_epoch() == epoch {
                let cursor_us = clamped
                    + ((frames_mixed as i128 * 1_000_000) / sample_rate as i128) as TimeUs;
                let total_dur = project_arc.lock().duration_us();
                if cursor_us >= total_dur {
                    if !activated {
                        audio_arc.activate_session(epoch);
                    }
                    break;
                }

                let buffered = audio_arc.buffered_frames_for_epoch(epoch);
                if buffered < target_buffer_frames && audio_arc.vacant_stereo_frames() >= block_frames
                {
                    let proj_snapshot = project_arc.lock().clone();
                    let samples = mix_audio_block(
                        &proj_snapshot,
                        media_arc.as_ref(),
                        cursor_us,
                        block_frames,
                        sample_rate,
                    );
                    if stop_flag.load(Ordering::Acquire) || audio_arc.current_epoch() != epoch {
                        break;
                    }
                    let pushed = audio_arc.push_stereo_frames_for_epoch(epoch, &samples);
                    if pushed == 0 {
                        break;
                    }
                    frames_mixed += pushed as u64;
                    if !activated {
                        // Start the hardware clock only once the first block at `clamped` is queued
                        // so A/V never drifts if initial audio decode/mix takes a few milliseconds.
                        audio_arc.activate_session(epoch);
                        activated = true;
                    }
                } else {
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
        });
    }

    pub fn current_playback_time_us(&self) -> (bool, TimeUs) {
        let pb = self.playback.lock();
        if !pb.playing {
            return (false, self.audio.clock().current_time_us());
        }
        let t = if self.audio.has_hardware_output() {
            self.audio.clock().current_time_us()
        } else {
            pb.start_time_us + pb.start_wall.elapsed().as_micros() as TimeUs
        };
        (true, t)
    }
}
