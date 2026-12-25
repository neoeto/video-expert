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
        {
            let mut pb = self.playback.lock();
            pb.playing = true;
            pb.start_wall = Instant::now();
            pb.start_time_us = clamped;
            pb.stop_flag = Some(Arc::clone(&stop_flag));
        }

        self.audio.start(clamped);

        let project_arc = Arc::clone(&self.project);
        let media_arc = Arc::clone(&self.media);
        let audio_arc = Arc::clone(&self.audio);
        let sample_rate = audio_arc.sample_rate();

        // Dedicated real-time audio mixer feeder pumping lock-free ring buffer
        std::thread::spawn(move || {
            let mut cursor_us = clamped;
            let block_frames = (sample_rate as usize / 25).max(512); // ~40ms blocks
            let block_us = ((block_frames as i128 * 1_000_000) / sample_rate as i128) as TimeUs;

            while !stop_flag.load(Ordering::Acquire) {
                let total_dur = project_arc.lock().duration_us();
                if cursor_us >= total_dur {
                    break;
                }
                if audio_arc.vacant_stereo_frames() >= block_frames {
                    let proj_snapshot = project_arc.lock().clone();
                    let samples = mix_audio_block(
                        &proj_snapshot,
                        media_arc.as_ref(),
                        cursor_us,
                        block_frames,
                        sample_rate,
                    );
                    audio_arc.push_stereo_samples(&samples);
                    cursor_us += block_us;
                } else {
                    std::thread::sleep(Duration::from_millis(8));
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
