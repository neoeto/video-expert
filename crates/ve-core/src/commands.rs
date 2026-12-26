use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{CoreError, CoreResult};
use crate::model::{
    AudioSettings, BlendMode, Clip, ClipKind, ColorGrading, Keyframe, MaskConfig, MediaAsset,
    Project, ProjectSettings, TextContent, TimelineMarker, Track, TrackKind, Transform2D,
    Transition,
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
    RenameTrack {
        track_id: String,
        name: String,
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
    MoveKeyframesAtTime {
        clip_id: String,
        from_offset_us: TimeUs,
        to_offset_us: TimeUs,
    },
    RemoveKeyframesAtTime {
        clip_id: String,
        time_offset_us: TimeUs,
    },
    AddMarker {
        time_us: TimeUs,
        label: String,
        color: String,
    },
    UpdateMarker {
        marker_id: String,
        time_us: Option<TimeUs>,
        label: Option<String>,
        color: Option<String>,
    },
    RemoveMarker {
        marker_id: String,
    },
    UnlinkClip {
        clip_id: String,
    },
    LinkClips {
        clip_a_id: String,
        clip_b_id: String,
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
    pub created_marker_id: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Debug, Clone)]
pub struct CommandHistory {
    undo_stack: Vec<Project>,
    redo_stack: Vec<Project>,
    max_depth: usize,
    last_coalesce_key: Option<String>,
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
            last_coalesce_key: None,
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
        self.last_coalesce_key = None;
    }

    pub fn execute(&mut self, project: &mut Project, cmd: EditCommand) -> CoreResult<EditResult> {
        self.execute_with_coalesce(project, cmd, None)
    }

    /// Executes an edit command with optional transaction coalescing.
    /// Consecutive edits sharing the same `coalesce_key` (e.g. a single slider drag gesture)
    /// collapse into a single undo entry pointing to the state before the gesture began.
    pub fn execute_with_coalesce(
        &mut self,
        project: &mut Project,
        cmd: EditCommand,
        coalesce_key: Option<&str>,
    ) -> CoreResult<EditResult> {
        let should_coalesce = coalesce_key.is_some()
            && self.last_coalesce_key.as_deref() == coalesce_key
            && !self.undo_stack.is_empty();

        let mut res = if should_coalesce {
            apply_command(project, cmd)?
        } else {
            let before = project.clone();
            let res = apply_command(project, cmd)?;
            self.undo_stack.push(before);
            if self.undo_stack.len() > self.max_depth {
                self.undo_stack.remove(0);
            }
            self.last_coalesce_key = coalesce_key.map(str::to_string);
            res
        };

        self.redo_stack.clear();
        res.can_undo = self.can_undo();
        res.can_redo = self.can_redo();
        Ok(res)
    }

    pub fn undo(&mut self, project: &mut Project) -> CoreResult<EditResult> {
        let prev = self.undo_stack.pop().ok_or(CoreError::NothingToUndo)?;
        let current = std::mem::replace(project, prev);
        self.redo_stack.push(current);
        self.last_coalesce_key = None;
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
        self.last_coalesce_key = None;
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
            if project.timeline.tracks.len() <= 1 {
                return Err(CoreError::InvalidParams(
                    "cannot remove the last remaining track".into(),
                ));
            }
            let idx = project
                .timeline
                .tracks
                .iter()
                .position(|t| t.id == track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id.clone()))?;
            ensure_track_unlocked(&project.timeline.tracks[idx])?;
            let removed_track = project.timeline.tracks.remove(idx);
            for removed_clip in &removed_track.clips {
                if let Some(linked_id) = &removed_clip.linked_clip_id {
                    if let Some((lti, lci)) = project.find_clip_mut(linked_id) {
                        project.timeline.tracks[lti].clips[lci].linked_clip_id = None;
                    }
                }
            }
        }

        EditCommand::RenameTrack { track_id, name } => {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(CoreError::InvalidParams(
                    "track name cannot be empty".into(),
                ));
            }
            let track = project
                .timeline
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or(CoreError::TrackNotFound(track_id))?;
            track.name = trimmed.to_string();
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
                .ok_or(CoreError::TrackNotFound(track_id))?;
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
            if let Some(linked_id) = &removed.linked_clip_id {
                if let Some((lti, lci)) = project.find_clip_mut(linked_id) {
                    project.timeline.tracks[lti].clips[lci].linked_clip_id = None;
                }
            }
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

        EditCommand::MoveKeyframesAtTime {
            clip_id,
            from_offset_us,
            to_offset_us,
        } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or(CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            let clip = &mut project.timeline.tracks[ti].clips[ci];
            let clamped_to = to_offset_us.clamp(0, clip.duration_us);
            for list in clip.keyframes.values_mut() {
                if let Some(idx) = list
                    .iter()
                    .position(|k| (k.time_offset_us - from_offset_us).abs() < 1_000)
                {
                    let mut moved = list.remove(idx);
                    moved.time_offset_us = clamped_to;
                    list.retain(|k| (k.time_offset_us - clamped_to).abs() >= 1_000);
                    list.push(moved);
                    list.sort_by_key(|k| k.time_offset_us);
                }
            }
        }

        EditCommand::RemoveKeyframesAtTime {
            clip_id,
            time_offset_us,
        } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or(CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            let clip = &mut project.timeline.tracks[ti].clips[ci];
            for list in clip.keyframes.values_mut() {
                list.retain(|k| (k.time_offset_us - time_offset_us).abs() >= 1_000);
            }
        }

        EditCommand::AddMarker {
            time_us,
            label,
            color,
        } => {
            let id = Uuid::new_v4().to_string();
            let marker = TimelineMarker {
                id: id.clone(),
                time_us: time_us.max(0),
                label: if label.trim().is_empty() {
                    "标记点".to_string()
                } else {
                    label.trim().to_string()
                },
                color: if color.trim().is_empty() {
                    "#F59E0B".to_string()
                } else {
                    color
                },
            };
            project.timeline.markers.push(marker);
            project.timeline.markers.sort_by_key(|m| m.time_us);
            result.created_marker_id = Some(id);
        }

        EditCommand::UpdateMarker {
            marker_id,
            time_us,
            label,
            color,
        } => {
            let marker = project
                .timeline
                .markers
                .iter_mut()
                .find(|m| m.id == marker_id)
                .ok_or(CoreError::MarkerNotFound(marker_id))?;
            if let Some(t) = time_us {
                marker.time_us = t.max(0);
            }
            if let Some(l) = label {
                let trimmed = l.trim();
                marker.label = if trimmed.is_empty() {
                    "标记点".to_string()
                } else {
                    trimmed.to_string()
                };
            }
            if let Some(c) = color {
                if !c.trim().is_empty() {
                    marker.color = c;
                }
            }
            project.timeline.markers.sort_by_key(|m| m.time_us);
        }

        EditCommand::RemoveMarker { marker_id } => {
            let idx = project
                .timeline
                .markers
                .iter()
                .position(|m| m.id == marker_id)
                .ok_or(CoreError::MarkerNotFound(marker_id))?;
            project.timeline.markers.remove(idx);
        }

        EditCommand::UnlinkClip { clip_id } => {
            let (ti, ci) = project
                .find_clip_mut(&clip_id)
                .ok_or(CoreError::ClipNotFound(clip_id))?;
            ensure_track_unlocked(&project.timeline.tracks[ti])?;
            let sibling_id = project.timeline.tracks[ti].clips[ci].linked_clip_id.take();
            if let Some(sid) = sibling_id {
                if let Some((sti, sci)) = project.find_clip_mut(&sid) {
                    if !project.timeline.tracks[sti].locked {
                        project.timeline.tracks[sti].clips[sci].linked_clip_id = None;
                    }
                }
            }
        }

        EditCommand::LinkClips {
            clip_a_id,
            clip_b_id,
        } => {
            if clip_a_id == clip_b_id {
                return Err(CoreError::InvalidParams(
                    "cannot link a clip to itself".into(),
                ));
            }
            let (ti_a, ci_a) = project
                .find_clip_mut(&clip_a_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_a_id.clone()))?;
            let (ti_b, ci_b) = project
                .find_clip_mut(&clip_b_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_b_id.clone()))?;
            ensure_track_unlocked(&project.timeline.tracks[ti_a])?;
            ensure_track_unlocked(&project.timeline.tracks[ti_b])?;

            // Clear any old links on either side
            let old_a = project.timeline.tracks[ti_a].clips[ci_a]
                .linked_clip_id
                .take();
            let old_b = project.timeline.tracks[ti_b].clips[ci_b]
                .linked_clip_id
                .take();
            for old_id in [old_a, old_b].into_iter().flatten() {
                if let Some((oti, oci)) = project.find_clip_mut(&old_id) {
                    project.timeline.tracks[oti].clips[oci].linked_clip_id = None;
                }
            }

            project.timeline.tracks[ti_a].clips[ci_a].linked_clip_id = Some(clip_b_id);
            project.timeline.tracks[ti_b].clips[ci_b].linked_clip_id = Some(clip_a_id);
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

        let marker_cmd: EditCommand = serde_json::from_str(
            r##"{
                "type": "addMarker",
                "timeUs": 2500000,
                "label": "节拍点",
                "color": "#00D1FF"
            }"##,
        )
        .expect("should deserialize addMarker with camelCase fields");
        assert!(matches!(
            marker_cmd,
            EditCommand::AddMarker {
                time_us: 2_500_000,
                ..
            }
        ));

        let move_kf_cmd: EditCommand = serde_json::from_str(
            r#"{
                "type": "moveKeyframesAtTime",
                "clipId": "clip-1",
                "fromOffsetUs": 100000,
                "toOffsetUs": 500000
            }"#,
        )
        .expect("should deserialize moveKeyframesAtTime with camelCase fields");
        assert!(matches!(
            move_kf_cmd,
            EditCommand::MoveKeyframesAtTime {
                from_offset_us: 100_000,
                to_offset_us: 500_000,
                ..
            }
        ));
    }

    #[test]
    fn coalesced_commands_collapse_into_single_undo_step() {
        let mut project = Project::new("CoalesceTest");
        let mut history = CommandHistory::default();
        let track_id = project.timeline.tracks[0].id.clone();

        for i in 1..=5 {
            history
                .execute_with_coalesce(
                    &mut project,
                    EditCommand::RenameTrack {
                        track_id: track_id.clone(),
                        name: format!("轨道 {i}"),
                    },
                    Some("rename-gesture-1"),
                )
                .unwrap();
        }
        assert_eq!(project.timeline.tracks[0].name, "轨道 5");

        // A single undo reverts the entire coalesced gesture back to original name
        history.undo(&mut project).unwrap();
        assert_eq!(project.timeline.tracks[0].name, "视频轨 1");
        assert!(!history.can_undo());

        // Redo restores the final coalesced state
        history.redo(&mut project).unwrap();
        assert_eq!(project.timeline.tracks[0].name, "轨道 5");
    }

    #[test]
    fn markers_crud_and_undo_redo() {
        let mut project = Project::new("MarkersTest");
        let mut history = CommandHistory::default();

        let add = history
            .execute(
                &mut project,
                EditCommand::AddMarker {
                    time_us: 3_000_000,
                    label: "副歌开始".into(),
                    color: "#F59E0B".into(),
                },
            )
            .unwrap();
        let marker_id = add.created_marker_id.expect("created marker id");
        assert_eq!(project.timeline.markers.len(), 1);
        assert_eq!(project.timeline.markers[0].label, "副歌开始");

        history
            .execute(
                &mut project,
                EditCommand::UpdateMarker {
                    marker_id: marker_id.clone(),
                    time_us: Some(4_500_000),
                    label: Some("高潮".into()),
                    color: Some("#00D1FF".into()),
                },
            )
            .unwrap();
        assert_eq!(project.timeline.markers[0].time_us, 4_500_000);
        assert_eq!(project.timeline.markers[0].label, "高潮");

        history
            .execute(&mut project, EditCommand::RemoveMarker { marker_id })
            .unwrap();
        assert!(project.timeline.markers.is_empty());

        history.undo(&mut project).unwrap();
        assert_eq!(project.timeline.markers.len(), 1);
        assert_eq!(project.timeline.markers[0].label, "高潮");
    }
}
