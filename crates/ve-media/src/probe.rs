use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Deserialize;
use uuid::Uuid;
use ve_core::{FrameRate, MediaAsset, MediaKind, seconds_to_us};

use crate::error::{MediaError, MediaResult};

/// Creates a `Command` that suppresses console window popups on Windows
/// (where the GUI app runs with `windows_subsystem = "windows"`).
pub fn new_hidden_command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub fn find_ffprobe_binary() -> MediaResult<PathBuf> {
    find_binary("ffprobe")
}

pub fn find_ffmpeg_binary() -> MediaResult<PathBuf> {
    find_binary("ffmpeg")
}

fn find_binary(name: &str) -> MediaResult<PathBuf> {
    let exe_suffix = if cfg!(target_os = "windows") { ".exe" } else { "" };
    let bin_filename = format!("{name}{exe_suffix}");

    // 1. Explicit environment variable override (VE_FFMPEG_BIN / VE_FFPROBE_BIN)
    let env_key = format!("VE_{}_BIN", name.to_ascii_uppercase());
    if let Ok(raw) = std::env::var(&env_key) {
        let p = PathBuf::from(raw);
        if p.exists() {
            return Ok(p);
        }
    }

    // 2. Bundled sidecar next to current executable (VideoExpert.app/Contents/MacOS/ffmpeg or Windows app dir)
    if let Ok(cur_exe) = std::env::current_exe() {
        if let Some(dir) = cur_exe.parent() {
            let bundled = dir.join(&bin_filename);
            if bundled.exists() {
                return Ok(bundled);
            }
            // macOS bundle Resources fallback
            let res_bundled = dir.join("../Resources").join(&bin_filename);
            if res_bundled.exists() {
                return Ok(res_bundled);
            }
        }
    }

    // 3. System / Homebrew fallback (development builds)
    let candidates = [
        PathBuf::from(format!("/opt/homebrew/bin/{bin_filename}")),
        PathBuf::from(format!("/usr/local/bin/{bin_filename}")),
        PathBuf::from(format!("/usr/bin/{bin_filename}")),
    ];
    for cand in &candidates {
        if cand.exists() {
            return Ok(cand.clone());
        }
    }
    if new_hidden_command(&bin_filename)
        .arg("-version")
        .output()
        .is_ok()
    {
        return Ok(PathBuf::from(bin_filename));
    }
    Err(MediaError::BinaryNotFound(name.to_string()))
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    streams: Option<Vec<FfprobeStream>>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    r_frame_rate: Option<String>,
    avg_frame_rate: Option<String>,
    channels: Option<u16>,
    sample_rate: Option<String>,
    duration: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
    size: Option<String>,
}

fn parse_ratio(s: &str) -> Option<FrameRate> {
    let mut parts = s.split('/');
    let num: u32 = parts.next()?.parse().ok()?;
    let den: u32 = parts.next().unwrap_or("1").parse().ok()?;
    if num == 0 || den == 0 {
        return None;
    }
    Some(FrameRate::new(num, den))
}

fn is_image_extension(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    matches!(
        ext.as_deref(),
        Some("png" | "jpg" | "jpeg" | "webp" | "bmp" | "tiff" | "tif")
    )
}

pub fn probe_media(path: &Path) -> MediaResult<MediaAsset> {
    if !path.exists() {
        return Err(MediaError::FileNotFound(path.display().to_string()));
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("untitled")
        .to_string();
    let file_size_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);

    // Fast path for static images using `image` crate
    if is_image_extension(path) {
        if let Ok((w, h)) = image::image_dimensions(path) {
            return Ok(MediaAsset {
                id: Uuid::new_v4().to_string(),
                name,
                path: path.to_string_lossy().to_string(),
                kind: MediaKind::Image,
                duration_us: 5_000_000,
                width: w,
                height: h,
                fps: None,
                has_video: true,
                has_audio: false,
                audio_channels: 0,
                sample_rate: 0,
                video_codec: path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|s| s.to_ascii_lowercase()),
                audio_codec: None,
                file_size_bytes,
            });
        }
    }

    let ffprobe = find_ffprobe_binary()?;
    let output = new_hidden_command(ffprobe)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        return Err(MediaError::ProbeFailed(path.display().to_string(), stderr));
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&output.stdout)
        .map_err(|e| MediaError::ProbeFailed(path.display().to_string(), e.to_string()))?;

    let streams = parsed.streams.unwrap_or_default();
    let video_stream = streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video"));
    let audio_stream = streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("audio"));

    let duration_secs: f64 = parsed
        .format
        .as_ref()
        .and_then(|f| f.duration.as_deref())
        .or_else(|| video_stream.and_then(|s| s.duration.as_deref()))
        .or_else(|| audio_stream.and_then(|s| s.duration.as_deref()))
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let has_video = video_stream.is_some();
    let has_audio = audio_stream.is_some();

    let kind = if has_video {
        MediaKind::Video
    } else if has_audio {
        MediaKind::Audio
    } else {
        return Err(MediaError::ProbeFailed(
            path.display().to_string(),
            "no audio or video streams found".into(),
        ));
    };

    let fps = video_stream.and_then(|v| {
        v.avg_frame_rate
            .as_deref()
            .and_then(parse_ratio)
            .or_else(|| v.r_frame_rate.as_deref().and_then(parse_ratio))
    });

    let size_bytes = parsed
        .format
        .as_ref()
        .and_then(|f| f.size.as_deref())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(file_size_bytes);

    Ok(MediaAsset {
        id: Uuid::new_v4().to_string(),
        name,
        path: path.to_string_lossy().to_string(),
        kind,
        duration_us: seconds_to_us(duration_secs).max(100_000),
        width: video_stream.and_then(|v| v.width).unwrap_or(0),
        height: video_stream.and_then(|v| v.height).unwrap_or(0),
        fps,
        has_video,
        has_audio,
        audio_channels: audio_stream.and_then(|a| a.channels).unwrap_or(0),
        sample_rate: audio_stream
            .and_then(|a| a.sample_rate.as_deref())
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0),
        video_codec: video_stream.and_then(|v| v.codec_name.clone()),
        audio_codec: audio_stream.and_then(|a| a.codec_name.clone()),
        file_size_bytes: size_bytes,
    })
}
