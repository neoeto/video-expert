use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use ve_core::{
    CommandHistory, EditCommand, FrameRate, Project, TextContent, Transition, TransitionKind,
};
use ve_export::{
    AudioTimelineExportConfig, VideoExportConfig, export_audio_timeline, export_video,
};
use ve_media::{
    AudioExportFormat, AudioExtractOptions, MediaManager, extract_audio_file, find_ffmpeg_binary,
    probe_media,
};
use ve_render::GpuCompositor;

#[test]
fn end_to_end_probe_detach_audio_gpu_render_and_export() {
    let tmp = std::env::temp_dir().join(format!("ve_e2e_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();

    // 1. Synthesize a 2-second 640x360 H.264 + 440Hz AAC test video via ffmpeg
    let src_video = tmp.join("source.mp4");
    let ffmpeg = find_ffmpeg_binary().expect("ffmpeg installed");
    let status = Command::new(&ffmpeg)
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=30:duration=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
        ])
        .arg(&src_video)
        .status()
        .expect("run ffmpeg testsrc");
    assert!(status.success(), "ffmpeg failed to generate test clip");

    // 2. Probe media & register in MediaManager
    let asset = probe_media(&src_video).expect("probe generated mp4");
    assert!(asset.has_video);
    assert!(asset.has_audio);
    assert_eq!(asset.width, 640);
    assert_eq!(asset.height, 360);

    let media = MediaManager::default();
    media.register_asset(&asset);

    // 3. Verify native libav waveform extraction & frame decoding
    let wf = media.get_waveform(&asset.id, 50).expect("waveform peaks");
    assert!(wf.peaks.len() >= 100, "expected >= 100 peak values");
    let max_peak = wf.peaks.iter().copied().fold(0.0_f32, f32::max);
    assert!(max_peak > 0.05, "sine wave should produce visible waveform peak, got {max_peak}");

    // 4. Verify standalone audio file extraction (WAV + MP3)
    let wav_out = tmp.join("extracted.wav");
    extract_audio_file(&AudioExtractOptions {
        input_path: src_video.clone(),
        output_path: wav_out.clone(),
        format: AudioExportFormat::Wav,
        bitrate_kbps: 192,
        sample_rate: 48_000,
        start_us: None,
        duration_us: None,
        stream_copy_if_possible: false,
    })
    .expect("extract WAV");
    let probed_wav = probe_media(&wav_out).expect("probe extracted wav");
    assert!(!probed_wav.has_video);
    assert!(probed_wav.has_audio);

    let mp3_out = tmp.join("extracted.mp3");
    extract_audio_file(&AudioExtractOptions {
        input_path: src_video.clone(),
        output_path: mp3_out.clone(),
        format: AudioExportFormat::Mp3,
        bitrate_kbps: 192,
        sample_rate: 48_000,
        start_us: Some(500_000),
        duration_us: Some(1_000_000),
        stream_copy_if_possible: false,
    })
    .expect("extract trimmed MP3");
    let probed_mp3 = probe_media(&mp3_out).expect("probe extracted mp3");
    assert!(probed_mp3.has_audio);

    // 5. Build multi-track timeline: split + cross-dissolve + detach audio + Chinese text overlay
    let mut project = Project::new("E2E Test");
    let mut history = CommandHistory::default();
    history
        .execute(
            &mut project,
            EditCommand::ImportAsset {
                asset: asset.clone(),
            },
        )
        .unwrap();
    let clip_id = history
        .execute(
            &mut project,
            EditCommand::AddClipFromAsset {
                asset_id: asset.id.clone(),
                track_id: None,
                timeline_start_us: 0,
            },
        )
        .unwrap()
        .created_clip_ids[0]
        .clone();

    // Detach audio onto independent audio track
    history
        .execute(
            &mut project,
            EditCommand::DetachAudio {
                clip_id: clip_id.clone(),
            },
        )
        .unwrap();

    // Split video clip at 1.0s and apply CrossDissolve transition
    let right_id = history
        .execute(
            &mut project,
            EditCommand::SplitClip {
                clip_id: clip_id.clone(),
                split_time_us: 1_000_000,
            },
        )
        .unwrap()
        .created_clip_ids[0]
        .clone();
    history
        .execute(
            &mut project,
            EditCommand::UpdateClipTransition {
                clip_id: right_id,
                transition_in: Some(Transition {
                    kind: TransitionKind::CrossDissolve,
                    duration_us: 400_000,
                }),
            },
        )
        .unwrap();

    // Add Chinese subtitle clip
    history
        .execute(
            &mut project,
            EditCommand::AddTextClip {
                track_id: None,
                timeline_start_us: 200_000,
                duration_us: 1_500_000,
                text: TextContent {
                    text: "剪映级引擎测试 VideoExpert".into(),
                    ..Default::default()
                },
            },
        )
        .unwrap();

    // 6. Export audio-only mixed timeline
    let cancel = Arc::new(AtomicBool::new(false));
    let mixed_wav = tmp.join("timeline_mix.wav");
    export_audio_timeline(
        "job-audio",
        &project,
        &media,
        &AudioTimelineExportConfig {
            output_path: mixed_wav.clone(),
            format: AudioExportFormat::Wav,
            bitrate_kbps: 192,
            sample_rate: 48_000,
        },
        &cancel,
        |_| {},
    )
    .expect("export timeline audio");
    assert!(probe_media(&mixed_wav).unwrap().has_audio);

    // 7. Export GPU-rendered MP4 video
    let mut compositor = GpuCompositor::new().expect("wgpu compositor");
    let mp4_out = tmp.join("final_export.mp4");
    let mut last_pct = 0.0_f32;
    export_video(
        "job-video",
        &project,
        &media,
        &mut compositor,
        &VideoExportConfig {
            output_path: mp4_out.clone(),
            width: 640,
            height: 360,
            fps: FrameRate::FPS_30,
            video_bitrate_kbps: 2500,
            audio_bitrate_kbps: 128,
            prefer_hardware_encoder: true,
        },
        &cancel,
        |p| {
            last_pct = p.percent;
        },
    )
    .expect("export final mp4");
    assert!((last_pct - 100.0).abs() < 0.01);

    let probed_final = probe_media(&mp4_out).expect("probe final exported mp4");
    assert!(probed_final.has_video);
    assert!(probed_final.has_audio);
    assert_eq!(probed_final.width, 640);
    assert_eq!(probed_final.height, 360);
    assert!(probed_final.duration_us >= 1_800_000);

    let _ = std::fs::remove_dir_all(&tmp);
}
