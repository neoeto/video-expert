use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{CoreError, CoreResult};
use crate::model::{
    AudioSettings, BlendMode, Clip, ClipKind, ColorGrading, Keyframe, MaskConfig, MediaAsset,
    Project, ProjectSettings, TextContent, Track, TrackKind, Transform2D, Transition,
};
use crate::time::TimeUs;

const MIN_CLIP_DURATION_US: TimeUs = 50_000; // 50ms

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum EditCommand {
    ImportAsset {
        asset: MediaAsset,
    },
    RemoveAsset {
        asset_id: String,
    },
    AddTrack {
        kind: TrackKind,
        name: Option<String>,
    },
    RemoveTrack {
        track_id: String,
    },
    SetTrackFlags {
        track_id: String,
        muted: Option<bool>,
        solo: Option<bool>,
        locked: Option<bool>,
        visible: Option<bool>,
    },
    AddClipFromAsset {
        asset_id: String,
        track_id: Option<String>,
        timeline_start_us: TimeUs,
    },
    AddTextClip {
        track_id: Option<String>,
        timeline_start_us: TimeUs,
        duration_us: TimeUs,
        text: TextContent,
    },
    MoveClip {
        clip_id: String,
        target_track_id: String,
        new_start_us: TimeUs,
    },
    TrimClip {
        clip_id: String,
        new_start_us: TimeUs,
        new_duration_us: TimeUs,
        new_source_in_us: TimeUs,
    },
    SplitClip {
        clip_id: String,
        split_time_us: TimeUs,
    },
    DeleteClip {
        clip_id: String,
        ripple: bool,
    },
    /// Extract embedded audio from a video clip onto an independent audio track,
    /// muting/detaching audio on the source video clip in one atomic undoable step.
    DetachAudio {
        clip_id: String,
    },
    SetClipSpeed {
        clip_id: String,
        speed: f64,
    },
    UpdateClipTransform {
        clip_id: String,
        transform: Transform2D,
    },
    UpdateClipColor {
        clip_id: String,
        color: ColorGrading,
    },
    UpdateClipAudio {
        clip_id: String,
        audio: AudioSettings,
    },
    UpdateClipBlendMode {
        clip_id: String,
        blend_mode: BlendMode,
    },
    UpdateClipMask {
        clip_id: String,
        mask: Option<MaskConfig>,
    },
    UpdateClipTransition {
        clip_id: String,
        transition_in: Option<Transition>,
    },
    UpdateTextContent {
        clip_id: String,
        text: TextContent,
    },
    UpsertKeyframe {
        clip_id: String,
        property: String,
        keyframe: Keyframe,
    },
    RemoveKeyframe {
        clip_id: String,
        property: String,
        time_offset_us: TimeUs,
    },
    UpdateProjectSettings {
        settings: ProjectSettings,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditResult {
    pub created_clip_ids: Vec<String>,
    pub created_track_id: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Debug, Clone)]
pub struct CommandHistory {
    undo_stack: Vec<Project>,
    redo_stack: Vec<Project>,
    max_depth: usize,
}

impl Default for CommandHistory {
    fn default() -> Self {
        Self::new(200)
    }
}

impl CommandHistory {
    pub fn new(max_depth: usize) -> Self {
        Self {
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            max_depth: max_depth.max(1),
        }
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn clear(&mut self) {
        self.undo_stack.clear();
        self.redo_stack.clear();
    }

    pub fn execute(&mut self, project: &mut Project, cmd: EditCommand) -> CoreResult<EditResult> {
        let before = project.clone();
        let mut res = apply_command(project, cmd)?;

        self.undo_stack.push(before);
        if self.undo_stack.len() > self.max_depth {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();

        res.can_undo = self.can_undo();
        res.can_redo = self.can_redo();
        Ok(res)
    }

    pub fn undo(&mut self, project: &mut Project) -> CoreResult<EditResult> {
        let prev = self.undo_stack.pop().ok_or(CoreError::NothingToUndo)?;
        let current = std::mem::replace(project, prev);
        self.redo_stack.push(current);
        Ok(EditResult {
            can_undo: self.can_undo(),
            can_redo: self.can_redo(),
            ..Default::default()
        })
    }

    pub fn redo(&mut self, project: &mut Project) -> CoreResult<EditResult> {
        let next = self.redo_stack.pop().ok_or(CoreError::NothingToRedo)?;
        let current = std::mem::replace(project, next);
        self.undo_stack.push(current);
        Ok(EditResult {
            can_undo: self.can_undo(),
            can_redo: self.can_redo(),
            ..Default::default()
        })
    }
}

fn find_or_create_track(
    project: &mut Project,
    preferred_id: Option<&str>,
    required_kind: TrackKind,
    start_us: TimeUs,
    duration_us: TimeUs,
) -> (usize, Option<String>) {
    if let Some(tid) = preferred_id {
        if let Some(idx) = project
            .timeline
            .tracks
            .iter()
            .position(|t| t.id == tid && !t.locked)
        {
            return (idx, None);
        }
    }

    if let Some(idx) = project.timeline.tracks.iter().position(|t| {
        t.kind == required_kind && !t.locked && !t.has_overlap(start_us, duration_us, None)
    }) {
        return (idx, None);
    }

    let count = project
        .timeline
        .tracks
        .iter()
        .filter(|t| t.kind == required_kind)
        .count()
        + 1;
    let label = match required_kind {
        TrackKind::Video => format!("视频轨 {count}"),
        TrackKind::Audio => format!("音频轨 {count}"),
        TrackKind::Text => format!("文字轨 {count}"),
        TrackKind::Effect => format!("特效轨 {count}"),
    };
    let track = Track::new(required_kind, label);
    let created_id = track.id.clone();
    project.timeline.tracks.push(track);
    (project.timeline.tracks.len() - 1, Some(created_id))
}

fn ensure_track_unlocked(track: &Track) -> CoreResult<()> {
    if track.locked {
        Err(CoreError::TrackLocked(track.id.clone()))
    } else {
        Ok(())
    }
}

pub fn apply_command(project: &mut Project, cmd: EditCommand) -> CoreResult<EditResult> {
    let mut result = EditResult::default();

    match cmd {
        EditCommand::ImportAsset { asset } => {
            project.assets.insert(asset.id.clone(), asset);
        }

        EditCommand::RemoveAsset { asset_id } => {
            if project.assets.remove(&asset_id).is_none() {
                return Err(CoreError::AssetNotFound(asset_id));
            }
            for track in &mut project.timeline.tracks {
                if !track.locked {
                    track
                        .clips
                        .retain(|c| c.asset_id.as_deref() != Some(asset_id.as_str()));
                }
            }
        }

        EditCommand::AddTrack { kind, name } => {
            let count = project
                .timeline
                .tracks
                .iter()
                .filter(|t| t.kind == kind)
                .count()
                + 1;
            let track_name = name.unwrap_or_else(|| match kind {
                TrackKind::Video => format!("视频轨 {count}"),
                TrackKind::Audio => format!("音频轨 {count}"),
                TrackKind::Text => format!("文字轨 {count}"),
                TrackKind::Effect => format!("特效轨 {count}"),
            });
            let track = Track::new(kind, track_name);
            result.created_track_id = Some(track.id.clone());
            project.timeline.tracks.push(track);
        }

        EditCommand::RemoveTrack { track_id } => {
            let idx = project
                .timeline
                .tracks
                .iter()
                .position(|t| t.id == track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id.clone()))?;
            ensure_track_unlocked(&project.timeline.tracks[idx])?;
            project.timeline.tracks.remove(idx);
        }

        EditCommand::SetTrackFlags {
            track_id,
            muted,
            solo,
            locked,
            visible,
        } => {
            let track = project
                .timeline
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id))?;
            if let Some(v) = muted {
                track.muted = v;
            }
            if let Some(v) = solo {
                track.solo = v;
            }
            if let Some(v) = locked {
                track.locked = v;
            }
            if let Some(v) = visible {
                track.visible = v;
            }
        }

        EditCommand::AddClipFromAsset {
            asset_id,
            track_id,
            timeline_start_us,
        } => {
            let asset = project
                .assets
                .get(&asset_id)
                .cloned()
                .ok_or_else(|| CoreError::AssetNotFound(asset_id))?;
            let clip = Clip::new_from_asset(&asset, timeline_start_us.max(0));
            let target_kind = match clip.kind {
                ClipKind::Audio => TrackKind::Audio,
                ClipKind::Text => TrackKind::Text,
                ClipKind::Video | ClipKind::Image => TrackKind::Video,
            };
            let (track_idx, created_track_id) = find_or_create_track(
                project,
                track_id.as_deref(),
                target_kind,
                clip.timeline_start_us,
                clip.duration_us,
            );
            result.created_track_id = created_track_id;
            result.created_clip_ids.push(clip.id.clone());
            let track = &mut project.timeline.tracks[track_idx];
            ensure_track_unlocked(track)?;
            track.clips.push(clip);
            track.sort_clips();
        }

        EditCommand::AddTextClip {
            track_id,
            timeline_start_us,
            duration_us,
            text,
        } => {
            let clip = Clip::new_text(timeline_start_us.max(0), duration_us.max(MIN_CLIP_DURATION_US), text);
            let (track_idx, created_track_id) = find_or_create_track(
                project,
                track_id.as_deref(),
                TrackKind::Text,
                clip.timeline_start_us,
                clip.duration_us,
            );
            result.created_track_id = created_track_id;
            result.created_clip_ids.push(clip.id.clone());
            let track = &mut project.timeline.tracks[track_idx];
            ensure_track_unlocked(track)?;
            track.clips.push(clip);
            track.sort_clips();
        }

        EditCommand::MoveClip {
            clip_id,
            target_track_id,
            new_start_us,
        } => {
            let (src_ti, src_ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            ensure_track_unlocked(&project.timeline.tracks[src_ti])?;

            let dst_ti = project
                .timeline
                .tracks
                .iter()
                .position(|t| t.id == target_track_id)
                .ok_or_else(|| CoreError::TrackNotFound(target_track_id))?;
            ensure_track_unlocked(&project.timeline.tracks[dst_ti])?;

            let mut clip = project.timeline.tracks[src_ti].clips.remove(src_ci);
            clip.timeline_start_us = new_start_us.max(0);
            project.timeline.tracks[dst_ti].clips.push(clip);
            project.timeline.tracks[dst_ti].sort_clips();
        }

        EditCommand::TrimClip {
            clip_id,
            new_start_us,
            new_duration_us,
            new_source_in_us,
        } => {
            if new_duration_us < MIN_CLIP_DURATION_US {
                return Err(CoreError::InvalidParams(
                    "clip duration must be at least 50ms".into(),
                ));
            }
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;

            let clip = &mut project.timeline.tracks[ti].clips[ci];
            clip.timeline_start_us = new_start_us.max(0);
            clip.duration_us = new_duration_us;
            clip.source_in_us = new_source_in_us.max(0);
            project.timeline.tracks[ti].sort_clips();
        }

        EditCommand::SplitClip {
            clip_id,
            split_time_us,
        } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;

            let orig = &project.timeline.tracks[ti].clips[ci];
            let start = orig.timeline_start_us;
            let end = orig.timeline_end_us();
            if split_time_us <= start + MIN_CLIP_DURATION_US
                || split_time_us >= end - MIN_CLIP_DURATION_US
            {
                return Err(CoreError::InvalidSplitTime {
                    split_time_us,
                    start_us: start,
                    end_us: end,
                });
            }

            let left_duration = split_time_us - start;
            let right_duration = end - split_time_us;
            let right_source_in = orig.source_time_at(split_time_us);

            let mut right_clip = orig.clone();
            right_clip.id = Uuid::new_v4().to_string();
            right_clip.timeline_start_us = split_time_us;
            right_clip.duration_us = right_duration;
            right_clip.source_in_us = right_source_in;
            right_clip.transition_in = None;
            right_clip.linked_clip_id = None;

            // Partition keyframes around split boundary
            let mut left_kfs = orig.keyframes.clone();
            for kfs in left_kfs.values_mut() {
                kfs.retain(|k| k.time_offset_us <= left_duration);
            }
            for kfs in right_clip.keyframes.values_mut() {
                kfs.retain(|k| k.time_offset_us >= left_duration);
                for k in kfs.iter_mut() {
                    k.time_offset_us -= left_duration;
                }
            }

            let right_id = right_clip.id.clone();
            let left_clip = &mut project.timeline.tracks[ti].clips[ci];
            left_clip.duration_us = left_duration;
            left_clip.keyframes = left_kfs;

            project.timeline.tracks[ti].clips.push(right_clip);
            project.timeline.tracks[ti].sort_clips();
            result.created_clip_ids.push(right_id);
        }

        EditCommand::DeleteClip { clip_id, ripple } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;

            let removed = project.timeline.tracks[ti].clips.remove(ci);
            if ripple {
                let shift = removed.duration_us;
                let removed_end = removed.timeline_end_us();
                for clip in &mut project.timeline.tracks[ti].clips {
                    if clip.timeline_start_us >= removed_end {
                        clip.timeline_start_us = (clip.timeline_start_us - shift).max(0);
                    }
                }
            }
        }

        EditCommand::DetachAudio { clip_id } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;

            let src_clip = project.timeline.tracks[ti].clips[ci].clone();
            if src_clip.kind != ClipKind::Video {
                return Err(CoreError::CannotDetachAudio(
                    clip_id,
                    "only video clips can detach audio".into(),
                ));
            }
            if src_clip.audio_detached {
                return Err(CoreError::CannotDetachAudio(
                    clip_id,
                    "audio is already detached".into(),
                ));
            }
            let asset_id = src_clip.asset_id.clone().ok_or_else(|| {
                CoreError::CannotDetachAudio(clip_id.clone(), "clip has no media asset".into())
            })?;
            let asset = project
                .assets
                .get(&asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?;
            if !asset.has_audio {
                return Err(CoreError::CannotDetachAudio(
                    clip_id,
                    "source media has no audio stream".into(),
                ));
            }

            let audio_clip_id = Uuid::new_v4().to_string();
            let audio_clip = Clip {
                id: audio_clip_id.clone(),
                name: format!("{} (音频)", src_clip.name),
                asset_id: Some(asset_id),
                kind: ClipKind::Audio,
                timeline_start_us: src_clip.timeline_start_us,
                duration_us: src_clip.duration_us,
                source_in_us: src_clip.source_in_us,
                speed: src_clip.speed,
                transform: Transform2D::default(),
                color: ColorGrading::default(),
                audio: src_clip.audio,
                blend_mode: BlendMode::Normal,
                mask: None,
                transition_in: None,
                text: None,
                keyframes: Default::default(),
                audio_detached: false,
                linked_clip_id: Some(src_clip.id.clone()),
            };

            let (audio_ti, created_track_id) = find_or_create_track(
                project,
                None,
                TrackKind::Audio,
                audio_clip.timeline_start_us,
                audio_clip.duration_us,
            );
            result.created_track_id = created_track_id;
            result.created_clip_ids.push(audio_clip_id.clone());

            project.timeline.tracks[ti].clips[ci].audio_detached = true;
            project.timeline.tracks[ti].clips[ci].linked_clip_id = Some(audio_clip_id);

            project.timeline.tracks[audio_ti].clips.push(audio_clip);
            project.timeline.tracks[audio_ti].sort_clips();
        }

        EditCommand::SetClipSpeed { clip_id, speed } => {
            if !(0.1..=16.0).contains(&speed) {
                return Err(CoreError::InvalidParams(
                    "speed must be within 0.1x..16.0x".into(),
                ));
            }
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;

            let clip = &mut project.timeline.tracks[ti].clips[ci];
            let source_span = clip.source_duration_us();
            clip.speed = speed;
            clip.duration_us = ((source_span as f64) / speed)
                .round()
                .max(MIN_CLIP_DURATION_US as f64) as TimeUs;
        }

        EditCommand::UpdateClipTransform { clip_id, transform } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            project.timeline.tracks[ti].clips[ci].transform = transform;
        }

        EditCommand::UpdateClipColor { clip_id, color } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            project.timeline.tracks[ti].clips[ci].color = color;
        }

        EditCommand::UpdateClipAudio { clip_id, audio } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            project.timeline.tracks[ti].clips[ci].audio = audio;
        }

        EditCommand::UpdateClipBlendMode {
            clip_id,
            blend_mode,
        } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            project.timeline.tracks[ti].clips[ci].blend_mode = blend_mode;
        }

        EditCommand::UpdateClipMask { clip_id, mask } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            project.timeline.tracks[ti].clips[ci].mask = mask;
        }

        EditCommand::UpdateClipTransition {
            clip_id,
            transition_in,
        } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            project.timeline.tracks[ti].clips[ci].transition_in = transition_in;
        }

        EditCommand::UpdateTextContent { clip_id, text } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            let clip = &mut project.timeline.tracks[ti].clips[ci];
            let label = text
                .text
                .lines()
                .next()
                .unwrap_or("字幕")
                .chars()
                .take(16)
                .collect::<String>();
            if !label.is_empty() {
                clip.name = label;
            }
            clip.text = Some(text);
        }

        EditCommand::UpsertKeyframe {
            clip_id,
            property,
            keyframe,
        } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            let list = project.timeline.tracks[ti].clips[ci]
                .keyframes
                .entry(property)
                .or_default();
            if let Some(existing) = list
                .iter_mut()
                .find(|k| (k.time_offset_us - keyframe.time_offset_us).abs() < 1_000)
            {
                *existing = keyframe;
            } else {
                list.push(keyframe);
                list.sort_by_key(|k| k.time_offset_us);
            }
        }

        EditCommand::RemoveKeyframe {
            clip_id,
            property,
            time_offset_us,
        } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            if let Some(list) = project.timeline.tracks[ti].clips[ci]
                .keyframes
                .get_mut(&property)
            {
                list.retain(|k| (k.time_offset_us - time_offset_us).abs() >= 1_000);
            }
        }

        EditCommand::UpdateProjectSettings { settings } => {
            project.settings = settings;
        }
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_camel_case_edit_commands() {
        let cmd: EditCommand = serde_json::from_str(
            r#"{
                "type": "addClipFromAsset",
                "assetId": "asset-1",
                "trackId": null,
                "timelineStartUs": 1500000
            }"#,
        )
        .expect("should deserialize addClipFromAsset with camelCase fields");

        match cmd {
            EditCommand::AddClipFromAsset {
                asset_id,
                track_id,
                timeline_start_us,
            } => {
                assert_eq!(asset_id, "asset-1");
                assert_eq!(track_id, None);
                assert_eq!(timeline_start_us, 1_500_000);
            }
            other => panic!("unexpected variant: {other:?}"),
        }

        let move_cmd: EditCommand = serde_json::from_str(
            r#"{
                "type": "moveClip",
                "clipId": "clip-1",
                "targetTrackId": "track-2",
                "newStartUs": 500000
            }"#,
        )
        .expect("should deserialize moveClip with camelCase fields");

        assert!(matches!(
            move_cmd,
            EditCommand::MoveClip {
                clip_id,
                target_track_id,
                new_start_us: 500_000,
            } if clip_id == "clip-1" && target_track_id == "track-2"
        ));

        let trim_cmd: EditCommand = serde_json::from_str(
            r#"{
                "type": "trimClip",
                "clipId": "clip-1",
                "newStartUs": 100000,
                "newDurationUs": 2000000,
                "newSourceInUs": 50000
            }"#,
        )
        .expect("should deserialize trimClip with camelCase fields");

        assert!(matches!(
            trim_cmd,
            EditCommand::TrimClip {
                new_start_us: 100_000,
                new_duration_us: 2_000_000,
                new_source_in_us: 50_000,
                ..
            }
        ));
    }
}
