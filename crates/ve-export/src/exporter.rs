use std::io::Write;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tracing::{info, warn};
use ve_audio::mix_audio_block;
use ve_core::{FrameRate, Project, evaluate_timeline};
use ve_media::{AudioExportFormat, MediaManager, find_ffmpeg_binary, new_hidden_command};
use ve_render::GpuCompositor;

#[derive(Debug, Error)]
pub enum ExportError {
    #[error("project timeline is empty (duration = 0)")]
    EmptyTimeline,
    #[error("export canceled by user")]
    Canceled,
    #[error("media error: {0}")]
    Media(#[from] ve_media::MediaError),
    #[error("render error: {0}")]
    Render(#[from] ve_render::RenderError),
    #[error("encoder error: {0}")]
    Encoder(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

pub type ExportResult<T> = Result<T, ExportError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoExportConfig {
    pub output_path: PathBuf,
    pub width: u32,
    pub height: u32,
    pub fps: FrameRate,
    pub video_bitrate_kbps: u32,
    pub audio_bitrate_kbps: u32,
    pub prefer_hardware_encoder: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTimelineExportConfig {
    pub output_path: PathBuf,
    pub format: AudioExportFormat,
    pub bitrate_kbps: u32,
    pub sample_rate: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub job_id: String,
    pub percent: f32,
    pub current_frame: u64,
    pub total_frames: u64,
    pub fps: f32,
    pub eta_seconds: f32,
    pub stage: String,
    pub done: bool,
    pub error: Option<String>,
}

fn select_video_encoder(prefer_hw: bool) -> &'static str {
    if !prefer_hw {
        return "libx264";
    }
    if cfg!(target_os = "macos") {
        "h264_videotoolbox"
    } else if cfg!(target_os = "windows") {
        "h264_mf"
    } else {
        "libx264"
    }
}

/// Renders the entire timeline via `GpuCompositor` (WYSIWYG) and encodes to MP4/MOV
/// with hardware acceleration (VideoToolbox / MediaFoundation / fallback libx264) + mixed AAC audio.
pub fn export_video<F>(
    job_id: &str,
    project: &Project,
    media: &MediaManager,
    compositor: &mut GpuCompositor,
    config: &VideoExportConfig,
    cancel: &Arc<AtomicBool>,
    mut on_progress: F,
) -> ExportResult<()>
where
    F: FnMut(ExportProgress),
{
    let duration_us = project.duration_us();
    if duration_us <= 0 {
        return Err(ExportError::EmptyTimeline);
    }
    if let Some(parent) = config.output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let width = (config.width & !1).max(2);
    let height = (config.height & !1).max(2);
    let total_frames = config.fps.time_us_to_frame(duration_us).max(1) as u64;
    let sample_rate = project.settings.sample_rate.max(44_100);

    // Stage 1: Mix full timeline stereo audio into a temporary raw f32le file
    on_progress(ExportProgress {
        job_id: job_id.to_string(),
        percent: 0.0,
        current_frame: 0,
        total_frames,
        fps: 0.0,
        eta_seconds: 0.0,
        stage: "正在混音音频轨...".into(),
        done: false,
        error: None,
    });

    let temp_audio_path = std::env::temp_dir().join(format!("ve_export_audio_{job_id}.f32le"));
    {
        let mut f = std::fs::File::create(&temp_audio_path)?;
        let total_audio_frames =
            ((duration_us as u128 * sample_rate as u128) / 1_000_000) as usize;
        let chunk_frames = sample_rate as usize; // 1s chunks
        let mut offset = 0usize;
        while offset < total_audio_frames {
            if cancel.load(Ordering::Acquire) {
                let _ = std::fs::remove_file(&temp_audio_path);
                return Err(ExportError::Canceled);
            }
            let n = (total_audio_frames - offset).min(chunk_frames);
            let t_us = ((offset as i128 * 1_000_000) / sample_rate as i128) as i64;
            let block = mix_audio_block(project, media, t_us, n, sample_rate);
            let bytes: &[u8] = unsafe {
                std::slice::from_raw_parts(block.as_ptr() as *const u8, block.len() * 4)
            };
            f.write_all(bytes)?;
            offset += n;
        }
    }

    let ffmpeg = find_ffmpeg_binary()?;
    let encoder = select_video_encoder(config.prefer_hardware_encoder);
    let fps_arg = format!("{}/{}", config.fps.num, config.fps.den);
    let size_arg = format!("{width}x{height}");
    let vbr = format!("{}k", config.video_bitrate_kbps.clamp(500, 100_000));
    let abr = format!("{}k", config.audio_bitrate_kbps.clamp(64, 512));

    let spawn_ffmpeg = |vcodec: &str| -> std::io::Result<std::process::Child> {
        let mut cmd = new_hidden_command(&ffmpeg);
        cmd.args([
            "-y",
            "-v",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s:v",
            &size_arg,
            "-r",
            &fps_arg,
            "-i",
            "pipe:0",
            "-f",
            "f32le",
            "-ar",
            &sample_rate.to_string(),
            "-ac",
            "2",
            "-i",
        ])
        .arg(&temp_audio_path)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            vcodec,
            "-b:v",
            &vbr,
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            &abr,
            "-movflags",
            "+faststart",
            "-shortest",
        ])
        .arg(&config.output_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
        cmd.spawn()
    };

    info!(
        encoder = encoder,
        width = width,
        height = height,
        total_frames = total_frames,
        "Starting video export"
    );

    let result = run_video_encode_loop(
        job_id,
        project,
        media,
        compositor,
        width,
        height,
        config.fps,
        total_frames,
        cancel,
        &mut on_progress,
        || spawn_ffmpeg(encoder),
    );

    // If hardware encoder failed on this host, transparently retry with libx264
    let final_result = match result {
        Err(ExportError::Encoder(msg)) if encoder != "libx264" => {
            warn!("Hardware encoder {encoder} failed ({msg}), retrying with libx264");
            run_video_encode_loop(
                job_id,
                project,
                media,
                compositor,
                width,
                height,
                config.fps,
                total_frames,
                cancel,
                &mut on_progress,
                || spawn_ffmpeg("libx264"),
            )
        }
        other => other,
    };

    let _ = std::fs::remove_file(&temp_audio_path);

    if final_result.is_ok() {
        on_progress(ExportProgress {
            job_id: job_id.to_string(),
            percent: 100.0,
            current_frame: total_frames,
            total_frames,
            fps: 0.0,
            eta_seconds: 0.0,
            stage: "导出完成".into(),
            done: true,
            error: None,
        });
    }

    final_result
}

#[allow(clippy::too_many_arguments)]
fn run_video_encode_loop<F, S>(
    job_id: &str,
    project: &Project,
    media: &MediaManager,
    compositor: &mut GpuCompositor,
    width: u32,
    height: u32,
    fps: FrameRate,
    total_frames: u64,
    cancel: &Arc<AtomicBool>,
    on_progress: &mut F,
    spawn_fn: S,
) -> ExportResult<()>
where
    F: FnMut(ExportProgress),
    S: FnOnce() -> std::io::Result<std::process::Child>,
{
    let mut child = spawn_fn()?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| ExportError::Encoder("failed to open ffmpeg stdin".into()))?;

    let provider = media.as_export_frame_provider();
    let started = Instant::now();
    let mut write_failed = false;

    for frame_idx in 0..total_frames {
        if cancel.load(Ordering::Acquire) {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(ExportError::Canceled);
        }

        let time_us = fps.frame_to_time_us(frame_idx as i64);
        let plan = evaluate_timeline(project, time_us);
        let frame = compositor.render_plan(&plan, &provider, width, height)?;
        if stdin.write_all(&frame.data).is_err() {
            write_failed = true;
            break;
        }

        if frame_idx % 5 == 0 || frame_idx + 1 == total_frames {
            let elapsed = started.elapsed().as_secs_f32().max(0.001);
            let cur_fps = (frame_idx + 1) as f32 / elapsed;
            let remaining = total_frames.saturating_sub(frame_idx + 1) as f32;
            let eta = if cur_fps > 0.01 {
                remaining / cur_fps
            } else {
                0.0
            };
            on_progress(ExportProgress {
                job_id: job_id.to_string(),
                percent: ((frame_idx + 1) as f32 / total_frames as f32) * 99.0,
                current_frame: frame_idx + 1,
                total_frames,
                fps: cur_fps,
                eta_seconds: eta,
                stage: "GPU 渲染与硬编导出中...".into(),
                done: false,
                error: None,
            });
        }
    }

    drop(stdin);
    let output = child.wait_with_output()?;
    if write_failed || !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        return Err(ExportError::Encoder(if stderr.is_empty() {
            "ffmpeg exited with error".into()
        } else {
            stderr
        }));
    }
    Ok(())
}

/// Mixes the entire timeline's audio tracks and exports a standalone audio file (WAV/MP3/AAC/FLAC)
/// without invoking GPU video rendering.
pub fn export_audio_timeline<F>(
    job_id: &str,
    project: &Project,
    media: &MediaManager,
    config: &AudioTimelineExportConfig,
    cancel: &Arc<AtomicBool>,
    mut on_progress: F,
) -> ExportResult<()>
where
    F: FnMut(ExportProgress),
{
    let duration_us = project.duration_us();
    if duration_us <= 0 {
        return Err(ExportError::EmptyTimeline);
    }
    if let Some(parent) = config.output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let sample_rate = config.sample_rate.max(8_000);
    let total_audio_frames =
        ((duration_us as u128 * sample_rate as u128) / 1_000_000).max(1) as usize;
    let ffmpeg = find_ffmpeg_binary()?;
    let br = format!("{}k", config.bitrate_kbps.clamp(64, 512));

    let mut cmd = new_hidden_command(ffmpeg);
    cmd.args([
        "-y",
        "-v",
        "error",
        "-f",
        "f32le",
        "-ar",
        &sample_rate.to_string(),
        "-ac",
        "2",
        "-i",
        "pipe:0",
    ]);

    match config.format {
        AudioExportFormat::Wav => {
            cmd.args(["-c:a", "pcm_s16le"]);
        }
        AudioExportFormat::Mp3 => {
            cmd.args(["-c:a", "libmp3lame", "-b:a", &br]);
        }
        AudioExportFormat::Aac => {
            cmd.args(["-c:a", "aac", "-b:a", &br]);
        }
        AudioExportFormat::Flac => {
            cmd.args(["-c:a", "flac"]);
        }
    }
    cmd.arg(&config.output_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn()?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| ExportError::Encoder("failed to open ffmpeg audio stdin".into()))?;

    let chunk_frames = (sample_rate as usize / 2).max(4096); // 0.5s chunks
    let mut offset = 0usize;
    let started = Instant::now();

    while offset < total_audio_frames {
        if cancel.load(Ordering::Acquire) {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(ExportError::Canceled);
        }
        let n = (total_audio_frames - offset).min(chunk_frames);
        let t_us = ((offset as i128 * 1_000_000) / sample_rate as i128) as i64;
        let block = mix_audio_block(project, media, t_us, n, sample_rate);
        let bytes: &[u8] =
            unsafe { std::slice::from_raw_parts(block.as_ptr() as *const u8, block.len() * 4) };
        stdin.write_all(bytes)?;
        offset += n;

        let elapsed = started.elapsed().as_secs_f32().max(0.001);
        let pct = (offset as f32 / total_audio_frames as f32) * 99.0;
        on_progress(ExportProgress {
            job_id: job_id.to_string(),
            percent: pct,
            current_frame: offset as u64,
            total_frames: total_audio_frames as u64,
            fps: (offset as f32 / sample_rate as f32) / elapsed,
            eta_seconds: 0.0,
            stage: "正在提取并导出纯音频...".into(),
            done: false,
            error: None,
        });
    }

    drop(stdin);
    let out = child.wait_with_output()?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        return Err(ExportError::Encoder(stderr));
    }

    on_progress(ExportProgress {
        job_id: job_id.to_string(),
        percent: 100.0,
        current_frame: total_audio_frames as u64,
        total_frames: total_audio_frames as u64,
        fps: 0.0,
        eta_seconds: 0.0,
        stage: "音频导出完成".into(),
        done: true,
        error: None,
    });
    Ok(())
}
