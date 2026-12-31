use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use ve_core::{TimeUs, us_to_seconds};

use crate::error::{MediaError, MediaResult};
use crate::probe::{find_ffmpeg_binary, new_hidden_command};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformData {
    pub asset_id: String,
    pub buckets_per_sec: u32,
    /// Interleaved [min, max] pairs normalized in [-1.0, 1.0]
    pub peaks: Vec<f32>,
}

/// Computes downsampled min/max peak buckets from interleaved stereo f32 PCM samples.
pub fn compute_waveform_from_pcm(
    asset_id: impl Into<String>,
    stereo_pcm: &[f32],
    sample_rate: u32,
    buckets_per_sec: u32,
) -> WaveformData {
    let bps = buckets_per_sec.max(1);
    let total_frames = stereo_pcm.len() / 2;
    if total_frames == 0 || sample_rate == 0 {
        return WaveformData {
            asset_id: asset_id.into(),
            buckets_per_sec: bps,
            peaks: Vec::new(),
        };
    }

    let frames_per_bucket = ((sample_rate as f64) / (bps as f64)).max(1.0) as usize;
    let num_buckets = total_frames.div_ceil(frames_per_bucket);
    let mut peaks = Vec::with_capacity(num_buckets * 2);

    for b in 0..num_buckets {
        let start = b * frames_per_bucket;
        let end = ((b + 1) * frames_per_bucket).min(total_frames);
        let mut min_v = 0.0_f32;
        let mut max_v = 0.0_f32;
        for f in start..end {
            let mono = (stereo_pcm[f * 2] + stereo_pcm[f * 2 + 1]) * 0.5;
            if mono < min_v {
                min_v = mono;
            }
            if mono > max_v {
                max_v = mono;
            }
        }
        peaks.push(min_v.clamp(-1.0, 1.0));
        peaks.push(max_v.clamp(-1.0, 1.0));
    }

    WaveformData {
        asset_id: asset_id.into(),
        buckets_per_sec: bps,
        peaks,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioExportFormat {
    Wav,
    Mp3,
    Aac,
    Flac,
}

#[derive(Debug, Clone)]
pub struct AudioExtractOptions {
    pub input_path: PathBuf,
    pub output_path: PathBuf,
    pub format: AudioExportFormat,
    pub bitrate_kbps: u32,
    pub sample_rate: u32,
    pub start_us: Option<TimeUs>,
    pub duration_us: Option<TimeUs>,
    pub stream_copy_if_possible: bool,
}

/// Extracts audio from a video/audio file into WAV / MP3 / AAC / FLAC.
/// Supports optional sub-range trimming and lossless stream copy when format matches.
pub fn extract_audio_file(opts: &AudioExtractOptions) -> MediaResult<()> {
    if !opts.input_path.exists() {
        return Err(MediaError::FileNotFound(
            opts.input_path.display().to_string(),
        ));
    }
    if let Some(parent) = opts.output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let ffmpeg = find_ffmpeg_binary()?;
    let mut cmd = new_hidden_command(ffmpeg);
    cmd.args(["-y", "-v", "error"]);

    if let Some(start_us) = opts.start_us {
        if start_us > 0 {
            cmd.args(["-ss", &format!("{:.6}", us_to_seconds(start_us))]);
        }
    }

    cmd.arg("-i").arg(&opts.input_path);

    if let Some(dur_us) = opts.duration_us {
        if dur_us > 0 {
            cmd.args(["-t", &format!("{:.6}", us_to_seconds(dur_us))]);
        }
    }

    cmd.arg("-vn"); // strip video

    let can_copy = opts.stream_copy_if_possible
        && opts.format == AudioExportFormat::Aac
        && opts.start_us.is_none()
        && opts.duration_us.is_none();

    if can_copy {
        cmd.args(["-c:a", "copy"]);
    } else {
        let sr = opts.sample_rate.max(8_000).to_string();
        let br = format!("{}k", opts.bitrate_kbps.clamp(64, 512));
        match opts.format {
            AudioExportFormat::Wav => {
                cmd.args(["-c:a", "pcm_s16le", "-ar", &sr, "-ac", "2"]);
            }
            AudioExportFormat::Mp3 => {
                cmd.args(["-c:a", "libmp3lame", "-b:a", &br, "-ar", &sr, "-ac", "2"]);
            }
            AudioExportFormat::Aac => {
                cmd.args(["-c:a", "aac", "-b:a", &br, "-ar", &sr, "-ac", "2"]);
            }
            AudioExportFormat::Flac => {
                cmd.args(["-c:a", "flac", "-ar", &sr, "-ac", "2"]);
            }
        }
    }

    cmd.arg(&opts.output_path);

    let out = cmd.output()?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        return Err(MediaError::AudioExtractFailed(stderr));
    }
    Ok(())
}
