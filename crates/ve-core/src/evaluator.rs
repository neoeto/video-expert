use serde::{Deserialize, Serialize};

use crate::model::{
    BlendMode, Clip, ClipKind, ColorGrading, EasingKind, Keyframe, MaskConfig, Project,
    TextContent, TrackKind, Transform2D, TransitionKind,
};
use crate::time::TimeUs;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPlan {
    pub time_us: TimeUs,
    pub width: u32,
    pub height: u32,
    pub background_rgba: [f32; 4],
    /// Ordered bottom-to-top for compositing
    pub layers: Vec<RenderLayer>,
    pub audio_layers: Vec<AudioLayerPlan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "layerType", rename_all = "camelCase")]
pub enum RenderLayer {
    Video(VideoLayerPlan),
    Text(TextLayerPlan),
    Transition(TransitionEval),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoLayerPlan {
    pub clip_id: String,
    pub asset_id: String,
    pub source_time_us: TimeUs,
    pub is_image: bool,
    pub transform: Transform2D,
    pub color: ColorGrading,
    pub blend_mode: BlendMode,
    pub mask: Option<MaskConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextLayerPlan {
    pub clip_id: String,
    pub text: TextContent,
    pub transform: Transform2D,
    pub blend_mode: BlendMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionEval {
    pub kind: TransitionKind,
    /// Normalized 0.0 (fully outgoing) -> 1.0 (fully incoming)
    pub progress: f32,
    pub outgoing: VideoLayerPlan,
    pub incoming: VideoLayerPlan,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioLayerPlan {
    pub clip_id: String,
    pub asset_id: String,
    pub source_time_us: TimeUs,
    pub speed: f64,
    pub gain: f32,
    pub pan: f32,
    #[serde(default)]
    pub reversed: bool,
}

pub fn interpolate_keyframes(keyframes: &[Keyframe], local_time_us: TimeUs, default_val: f64) -> f64 {
    if keyframes.is_empty() {
        return default_val;
    }
    if local_time_us <= keyframes[0].time_offset_us {
        return keyframes[0].value;
    }
    let last = keyframes.last().unwrap();
    if local_time_us >= last.time_offset_us {
        return last.value;
    }

    for pair in keyframes.windows(2) {
        let a = &pair[0];
        let b = &pair[1];
        if local_time_us >= a.time_offset_us && local_time_us <= b.time_offset_us {
            if a.easing == EasingKind::Hold || b.time_offset_us == a.time_offset_us {
                return a.value;
            }
            let raw_t = (local_time_us - a.time_offset_us) as f64
                / (b.time_offset_us - a.time_offset_us) as f64;
            let eased_t = match a.easing {
                EasingKind::Linear => raw_t,
                EasingKind::EaseIn => raw_t * raw_t,
                EasingKind::EaseOut => 1.0 - (1.0 - raw_t) * (1.0 - raw_t),
                EasingKind::EaseInOut => {
                    if raw_t < 0.5 {
                        2.0 * raw_t * raw_t
                    } else {
                        1.0 - (-2.0 * raw_t + 2.0).powi(2) / 2.0
                    }
                }
                EasingKind::Hold => 0.0,
            };
            return a.value + (b.value - a.value) * eased_t;
        }
    }
    default_val
}

fn evaluate_transform(clip: &Clip, local_time_us: TimeUs) -> Transform2D {
    let mut t = clip.transform;
    let eval = |prop: &str, base: f32| -> f32 {
        clip.keyframes
            .get(prop)
            .map(|kfs| interpolate_keyframes(kfs, local_time_us, base as f64) as f32)
            .unwrap_or(base)
    };
    t.x = eval("transform.x", t.x);
    t.y = eval("transform.y", t.y);
    t.scale_x = eval("transform.scaleX", t.scale_x);
    t.scale_y = eval("transform.scaleY", t.scale_y);
    t.rotation_deg = eval("transform.rotationDeg", t.rotation_deg);
    t.opacity = eval("transform.opacity", t.opacity).clamp(0.0, 1.0);
    t
}

fn evaluate_color(clip: &Clip, local_time_us: TimeUs) -> ColorGrading {
    let mut c = clip.color.clone();
    let eval = |prop: &str, base: f32| -> f32 {
        clip.keyframes
            .get(prop)
            .map(|kfs| interpolate_keyframes(kfs, local_time_us, base as f64) as f32)
            .unwrap_or(base)
    };
    c.exposure = eval("color.exposure", c.exposure).clamp(-2.0, 2.0);
    c.brightness = eval("color.brightness", c.brightness).clamp(-1.0, 1.0);
    c.contrast = eval("color.contrast", c.contrast).clamp(-1.0, 1.0);
    c.saturation = eval("color.saturation", c.saturation).clamp(-1.0, 1.0);
    c.temperature = eval("color.temperature", c.temperature).clamp(-1.0, 1.0);
    c.tint = eval("color.tint", c.tint).clamp(-1.0, 1.0);
    c.vignette = eval("color.vignette", c.vignette).clamp(0.0, 1.0);
    c.sharpen = eval("color.sharpen", c.sharpen).clamp(0.0, 1.0);
    c.lut_intensity = eval("color.lutIntensity", c.lut_intensity).clamp(0.0, 1.0);
    c
}

fn build_video_layer(clip: &Clip, time_us: TimeUs) -> Option<VideoLayerPlan> {
    let asset_id = clip.asset_id.clone()?;
    let local_us = (time_us - clip.timeline_start_us).max(0);
    Some(VideoLayerPlan {
        clip_id: clip.id.clone(),
        asset_id,
        source_time_us: clip.source_time_at(time_us),
        is_image: clip.kind == ClipKind::Image,
        transform: evaluate_transform(clip, local_us),
        color: evaluate_color(clip, local_us),
        blend_mode: clip.blend_mode,
        mask: clip.mask,
    })
}

pub fn evaluate_audio_mix(project: &Project, time_us: TimeUs) -> Vec<AudioLayerPlan> {
    let any_solo = project
        .timeline
        .tracks
        .iter()
        .any(|t| t.solo && (t.kind == TrackKind::Audio || t.kind == TrackKind::Video));

    let mut out = Vec::new();
    for track in &project.timeline.tracks {
        if track.muted || (any_solo && !track.solo) {
            continue;
        }
        for clip in &track.clips {
            if !clip.contains_time(time_us) {
                continue;
            }
            let has_playable_audio = match clip.kind {
                ClipKind::Audio => !clip.freeze_frame,
                ClipKind::Video => !clip.audio_detached && !clip.freeze_frame,
                ClipKind::Image | ClipKind::Text => false,
            };
            if !has_playable_audio || clip.audio.muted {
                continue;
            }
            let Some(asset_id) = clip.asset_id.as_ref() else {
                continue;
            };
            if let Some(asset) = project.assets.get(asset_id) {
                if !asset.has_audio {
                    continue;
                }
            }

            let local_us = (time_us - clip.timeline_start_us).max(0);
            let remaining_us = (clip.timeline_end_us() - time_us).max(0);
            let animated_volume = clip
                .keyframes
                .get("audio.volume")
                .map(|kfs| interpolate_keyframes(kfs, local_us, clip.audio.volume as f64) as f32)
                .unwrap_or(clip.audio.volume)
                .clamp(0.0, 4.0);
            if animated_volume <= 0.0001 {
                continue;
            }

            let mut env = 1.0_f32;
            if clip.audio.fade_in_us > 0 && local_us < clip.audio.fade_in_us {
                env *= (local_us as f32 / clip.audio.fade_in_us as f32).clamp(0.0, 1.0);
            }
            if clip.audio.fade_out_us > 0 && remaining_us < clip.audio.fade_out_us {
                env *= (remaining_us as f32 / clip.audio.fade_out_us as f32).clamp(0.0, 1.0);
            }

            let gain = (animated_volume * env).clamp(0.0, 4.0);
            if gain <= 0.0001 {
                continue;
            }

            out.push(AudioLayerPlan {
                clip_id: clip.id.clone(),
                asset_id: asset_id.clone(),
                source_time_us: clip.source_time_at(time_us),
                speed: clip.speed,
                gain,
                pan: clip.audio.pan.clamp(-1.0, 1.0),
                reversed: clip.reversed,
            });
        }
    }
    out
}

pub fn evaluate_timeline(project: &Project, time_us: TimeUs) -> RenderPlan {
    let mut layers = Vec::new();

    // Video tracks first (bottom-to-top in track order), then Text tracks on top
    let video_tracks = project
        .timeline
        .tracks
        .iter()
        .filter(|t| t.visible && t.kind == TrackKind::Video);

    for track in video_tracks {
        for (idx, clip) in track.clips.iter().enumerate() {
            if !clip.contains_time(time_us) {
                continue;
            }
            // Check if this clip has an active transition_in bridging from the immediately adjacent previous clip
            if let Some(tr) = clip.transition_in {
                let local_us = time_us - clip.timeline_start_us;
                if tr.duration_us > 0 && local_us >= 0 && local_us < tr.duration_us && idx > 0 {
                    let prev_clip = &track.clips[idx - 1];
                    let gap = (clip.timeline_start_us - prev_clip.timeline_end_us()).abs();
                    if gap <= 50_000 {
                        if let (Some(outgoing), Some(incoming)) = (
                            build_video_layer(prev_clip, prev_clip.timeline_end_us().saturating_sub(1)),
                            build_video_layer(clip, time_us),
                        ) {
                            let progress =
                                (local_us as f32 / tr.duration_us as f32).clamp(0.0, 1.0);
                            layers.push(RenderLayer::Transition(TransitionEval {
                                kind: tr.kind,
                                progress,
                                outgoing,
                                incoming,
                            }));
                            continue;
                        }
                    }
                }
            }

            if let Some(video_layer) = build_video_layer(clip, time_us) {
                layers.push(RenderLayer::Video(video_layer));
            }
        }
    }

    let text_tracks = project
        .timeline
        .tracks
        .iter()
        .filter(|t| t.visible && t.kind == TrackKind::Text);

    for track in text_tracks {
        for clip in &track.clips {
            if !clip.contains_time(time_us) {
                continue;
            }
            if let Some(text) = &clip.text {
                let local_us = (time_us - clip.timeline_start_us).max(0);
                layers.push(RenderLayer::Text(TextLayerPlan {
                    clip_id: clip.id.clone(),
                    text: text.clone(),
                    transform: evaluate_transform(clip, local_us),
                    blend_mode: clip.blend_mode,
                }));
            }
        }
    }

    let audio_layers = evaluate_audio_mix(project, time_us);

    RenderPlan {
        time_us,
        width: project.settings.width,
        height: project.settings.height,
        background_rgba: project.settings.background_rgba,
        layers,
        audio_layers,
    }
}

pub fn compute_snap_points(
    project: &Project,
    exclude_clip_id: Option<&str>,
    playhead_us: TimeUs,
) -> Vec<TimeUs> {
    let mut pts = vec![0, playhead_us.max(0)];
    for marker in &project.timeline.markers {
        pts.push(marker.time_us);
    }
    for track in &project.timeline.tracks {
        for clip in &track.clips {
            if Some(clip.id.as_str()) == exclude_clip_id {
                continue;
            }
            pts.push(clip.timeline_start_us);
            pts.push(clip.timeline_end_us());
        }
    }
    pts.sort_unstable();
    pts.dedup();
    pts
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{CommandHistory, EditCommand};
    use crate::model::{MediaAsset, MediaKind, Transition};
    use crate::time::{FrameRate, format_timecode};

    fn sample_video_asset() -> MediaAsset {
        MediaAsset {
            id: "asset-v1".into(),
            name: "demo.mp4".into(),
            path: "/tmp/demo.mp4".into(),
            kind: MediaKind::Video,
            duration_us: 10_000_000,
            width: 1920,
            height: 1080,
            fps: Some(FrameRate::FPS_30),
            has_video: true,
            has_audio: true,
            audio_channels: 2,
            sample_rate: 48_000,
            video_codec: Some("h264".into()),
            audio_codec: Some("aac".into()),
            file_size_bytes: 1_024_000,
        }
    }

    #[test]
    fn frame_rate_timecode_precision() {
        let fps = FrameRate::FPS_30;
        let t = fps.frame_to_time_us(90);
        assert_eq!(t, 3_000_000);
        assert_eq!(fps.time_us_to_frame(t), 90);
        assert_eq!(format_timecode(3_500_000, fps), "00:00:03:15");
    }

    #[test]
    fn split_clip_with_speed_and_undo_redo() {
        let mut project = Project::new("Test");
        let mut history = CommandHistory::default();

        let asset = sample_video_asset();
        history
            .execute(&mut project, EditCommand::ImportAsset { asset })
            .unwrap();
        let res = history
            .execute(
                &mut project,
                EditCommand::AddClipFromAsset {
                    asset_id: "asset-v1".into(),
                    track_id: None,
                    timeline_start_us: 1_000_000,
                },
            )
            .unwrap();
        let clip_id = res.created_clip_ids[0].clone();

        // Speed up to 2.0x -> duration halves from 10s to 5s
        history
            .execute(
                &mut project,
                EditCommand::SetClipSpeed {
                    clip_id: clip_id.clone(),
                    speed: 2.0,
                },
            )
            .unwrap();
        assert_eq!(project.find_clip(&clip_id).unwrap().1.duration_us, 5_000_000);

        // Split at timeline 3s (2s into clip -> 4s in source media at 2x speed)
        let split_res = history
            .execute(
                &mut project,
                EditCommand::SplitClip {
                    clip_id: clip_id.clone(),
                    split_time_us: 3_000_000,
                },
            )
            .unwrap();
        let right_id = split_res.created_clip_ids[0].clone();
        let left = project.find_clip(&clip_id).unwrap().1;
        let right = project.find_clip(&right_id).unwrap().1;
        assert_eq!(left.duration_us, 2_000_000);
        assert_eq!(right.timeline_start_us, 3_000_000);
        assert_eq!(right.duration_us, 3_000_000);
        assert_eq!(right.source_in_us, 4_000_000);

        // Undo split -> back to 1 clip of 5s
        history.undo(&mut project).unwrap();
        assert!(project.find_clip(&right_id).is_none());
        assert_eq!(project.find_clip(&clip_id).unwrap().1.duration_us, 5_000_000);

        // Redo split
        history.redo(&mut project).unwrap();
        assert!(project.find_clip(&right_id).is_some());
    }

    #[test]
    fn detach_audio_creates_aligned_audio_clip_and_mutes_video_audio() {
        let mut project = Project::new("AudioDetach");
        let mut history = CommandHistory::default();

        history
            .execute(
                &mut project,
                EditCommand::ImportAsset {
                    asset: sample_video_asset(),
                },
            )
            .unwrap();
        let add = history
            .execute(
                &mut project,
                EditCommand::AddClipFromAsset {
                    asset_id: "asset-v1".into(),
                    track_id: None,
                    timeline_start_us: 2_000_000,
                },
            )
            .unwrap();
        let video_clip_id = add.created_clip_ids[0].clone();

        // Before detach: 1 audio layer coming from video clip
        let plan_before = evaluate_timeline(&project, 3_000_000);
        assert_eq!(plan_before.audio_layers.len(), 1);
        assert_eq!(plan_before.audio_layers[0].clip_id, video_clip_id);

        // Detach audio
        let detach = history
            .execute(
                &mut project,
                EditCommand::DetachAudio {
                    clip_id: video_clip_id.clone(),
                },
            )
            .unwrap();
        let audio_clip_id = detach.created_clip_ids[0].clone();

        let video_clip = project.find_clip(&video_clip_id).unwrap().1;
        let audio_clip = project.find_clip(&audio_clip_id).unwrap().1;
        assert!(video_clip.audio_detached);
        assert_eq!(audio_clip.kind, ClipKind::Audio);
        assert_eq!(audio_clip.timeline_start_us, 2_000_000);
        assert_eq!(audio_clip.duration_us, 10_000_000);

        // After detach: still exactly 1 audio layer, now from detached audio clip
        let plan_after = evaluate_timeline(&project, 3_000_000);
        assert_eq!(plan_after.audio_layers.len(), 1);
        assert_eq!(plan_after.audio_layers[0].clip_id, audio_clip_id);

        // Undo restores original state
        history.undo(&mut project).unwrap();
        assert!(!project.find_clip(&video_clip_id).unwrap().1.audio_detached);
        assert!(project.find_clip(&audio_clip_id).is_none());
    }

    #[test]
    fn evaluate_transition_and_keyframes() {
        let mut project = Project::new("TransitionAndKeyframes");
        let mut history = CommandHistory::default();

        history
            .execute(
                &mut project,
                EditCommand::ImportAsset {
                    asset: sample_video_asset(),
                },
            )
            .unwrap();
        let video_track_id = project.timeline.tracks[0].id.clone();

        let c1 = history
            .execute(
                &mut project,
                EditCommand::AddClipFromAsset {
                    asset_id: "asset-v1".into(),
                    track_id: Some(video_track_id.clone()),
                    timeline_start_us: 0,
                },
            )
            .unwrap()
            .created_clip_ids[0]
            .clone();

        let split = history
            .execute(
                &mut project,
                EditCommand::SplitClip {
                    clip_id: c1,
                    split_time_us: 5_000_000,
                },
            )
            .unwrap();
        let c2 = split.created_clip_ids[0].clone();

        history
            .execute(
                &mut project,
                EditCommand::UpdateClipTransition {
                    clip_id: c2.clone(),
                    transition_in: Some(Transition {
                        kind: TransitionKind::CrossDissolve,
                        duration_us: 1_000_000,
                    }),
                },
            )
            .unwrap();

        // Add opacity keyframe 0.0 -> 1.0 on c2
        history
            .execute(
                &mut project,
                EditCommand::UpsertKeyframe {
                    clip_id: c2.clone(),
                    property: "transform.opacity".into(),
                    keyframe: Keyframe {
                        time_offset_us: 0,
                        value: 0.0,
                        easing: EasingKind::Linear,
                    },
                },
            )
            .unwrap();
        history
            .execute(
                &mut project,
                EditCommand::UpsertKeyframe {
                    clip_id: c2,
                    property: "transform.opacity".into(),
                    keyframe: Keyframe {
                        time_offset_us: 2_000_000,
                        value: 1.0,
                        easing: EasingKind::Linear,
                    },
                },
            )
            .unwrap();

        // Halfway through 1s transition at 5.5s
        let plan = evaluate_timeline(&project, 5_500_000);
        assert_eq!(plan.layers.len(), 1);
        match &plan.layers[0] {
            RenderLayer::Transition(tr) => {
                assert_eq!(tr.kind, TransitionKind::CrossDissolve);
                assert!((tr.progress - 0.5).abs() < 1e-4);
                assert!((tr.incoming.transform.opacity - 0.25).abs() < 1e-4);
            }
            _ => panic!("expected Transition layer"),
        }
    }

    #[test]
    fn evaluates_color_and_audio_volume_keyframes_and_moves_them() {
        let mut project = Project::new("ColorAudioKeyframes");
        let mut history = CommandHistory::default();

        history
            .execute(
                &mut project,
                EditCommand::ImportAsset {
                    asset: sample_video_asset(),
                },
            )
            .unwrap();
        let clip_id = history
            .execute(
                &mut project,
                EditCommand::AddClipFromAsset {
                    asset_id: "asset-v1".into(),
                    track_id: None,
                    timeline_start_us: 0,
                },
            )
            .unwrap()
            .created_clip_ids[0]
            .clone();

        // Keyframe exposure 0.0 -> 1.0 and audio volume 0.2 -> 1.0 over 2s
        for (prop, v0, v1) in [("color.exposure", 0.0, 1.0), ("audio.volume", 0.2, 1.0)] {
            history
                .execute(
                    &mut project,
                    EditCommand::UpsertKeyframe {
                        clip_id: clip_id.clone(),
                        property: prop.into(),
                        keyframe: Keyframe {
                            time_offset_us: 0,
                            value: v0,
                            easing: EasingKind::Linear,
                        },
                    },
                )
                .unwrap();
            history
                .execute(
                    &mut project,
                    EditCommand::UpsertKeyframe {
                        clip_id: clip_id.clone(),
                        property: prop.into(),
                        keyframe: Keyframe {
                            time_offset_us: 2_000_000,
                            value: v1,
                            easing: EasingKind::Linear,
                        },
                    },
                )
                .unwrap();
        }

        let plan = evaluate_timeline(&project, 1_000_000);
        match &plan.layers[0] {
            RenderLayer::Video(v) => assert!((v.color.exposure - 0.5).abs() < 1e-4),
            _ => panic!("expected Video layer"),
        }
        assert_eq!(plan.audio_layers.len(), 1);
        assert!((plan.audio_layers[0].gain - 0.6).abs() < 1e-4);

        // Move both keyframes at 2s -> 4s atomically
        history
            .execute(
                &mut project,
                EditCommand::MoveKeyframesAtTime {
                    clip_id: clip_id.clone(),
                    from_offset_us: 2_000_000,
                    to_offset_us: 4_000_000,
                },
            )
            .unwrap();
        let plan_after_move = evaluate_timeline(&project, 1_000_000);
        match &plan_after_move.layers[0] {
            RenderLayer::Video(v) => assert!((v.color.exposure - 0.25).abs() < 1e-4),
            _ => panic!("expected Video layer"),
        }

        // Remove keyframes at 4s atomically
        history
            .execute(
                &mut project,
                EditCommand::RemoveKeyframesAtTime {
                    clip_id,
                    time_offset_us: 4_000_000,
                },
            )
            .unwrap();
        let plan_after_rm = evaluate_timeline(&project, 1_000_000);
        match &plan_after_rm.layers[0] {
            RenderLayer::Video(v) => assert!((v.color.exposure - 0.0).abs() < 1e-4),
            _ => panic!("expected Video layer"),
        }
    }
}
