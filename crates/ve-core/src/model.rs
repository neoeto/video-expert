use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::time::{FrameRate, TimeUs};

pub const PROJECT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub settings: ProjectSettings,
    pub assets: HashMap<String, MediaAsset>,
    pub timeline: Timeline,
}

impl Project {
    pub fn new(name: impl Into<String>) -> Self {
        let mut timeline = Timeline::default();
        timeline.tracks.push(Track::new(TrackKind::Video, "视频轨 1"));
        timeline.tracks.push(Track::new(TrackKind::Text, "文字轨 1"));
        timeline.tracks.push(Track::new(TrackKind::Audio, "音频轨 1"));

        Self {
            schema_version: PROJECT_SCHEMA_VERSION,
            id: Uuid::new_v4().to_string(),
            name: name.into(),
            settings: ProjectSettings::default(),
            assets: HashMap::new(),
            timeline,
        }
    }

    pub fn duration_us(&self) -> TimeUs {
        self.timeline
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .map(|c| c.timeline_end_us())
            .max()
            .unwrap_or(0)
    }

    pub fn to_json_pretty(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string_pretty(self)
    }

    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }

    pub fn find_clip(&self, clip_id: &str) -> Option<(&Track, &Clip)> {
        for track in &self.timeline.tracks {
            if let Some(clip) = track.clips.iter().find(|c| c.id == clip_id) {
                return Some((track, clip));
            }
        }
        None
    }

    pub fn find_clip_mut(&mut self, clip_id: &str) -> Option<(usize, usize)> {
        for (ti, track) in self.timeline.tracks.iter().enumerate() {
            if let Some(ci) = track.clips.iter().position(|c| c.id == clip_id) {
                return Some((ti, ci));
            }
        }
        None
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub width: u32,
    pub height: u32,
    pub fps: FrameRate,
    pub sample_rate: u32,
    pub background_rgba: [f32; 4],
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: FrameRate::FPS_30,
            sample_rate: 48_000,
            background_rgba: [0.0, 0.0, 0.0, 1.0],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaKind {
    Video,
    Audio,
    Image,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: MediaKind,
    pub duration_us: TimeUs,
    pub width: u32,
    pub height: u32,
    pub fps: Option<FrameRate>,
    pub has_video: bool,
    pub has_audio: bool,
    pub audio_channels: u16,
    pub sample_rate: u32,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub file_size_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    pub tracks: Vec<Track>,
    pub markers: Vec<TimelineMarker>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineMarker {
    pub id: String,
    pub time_us: TimeUs,
    pub label: String,
    pub color: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackKind {
    Video,
    Audio,
    Text,
    Effect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    pub clips: Vec<Clip>,
    pub muted: bool,
    pub solo: bool,
    pub locked: bool,
    pub visible: bool,
}

impl Track {
    pub fn new(kind: TrackKind, name: impl Into<String>) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            name: name.into(),
            kind,
            clips: Vec::new(),
            muted: false,
            solo: false,
            locked: false,
            visible: true,
        }
    }

    pub fn sort_clips(&mut self) {
        self.clips.sort_by_key(|c| c.timeline_start_us);
    }

    pub fn has_overlap(&self, start_us: TimeUs, duration_us: TimeUs, exclude_clip_id: Option<&str>) -> bool {
        let end_us = start_us + duration_us;
        self.clips.iter().any(|c| {
            if Some(c.id.as_str()) == exclude_clip_id {
                return false;
            }
            let c_end = c.timeline_end_us();
            start_us < c_end && end_us > c.timeline_start_us
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClipKind {
    Video,
    Audio,
    Image,
    Text,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String,
    pub name: String,
    pub asset_id: Option<String>,
    pub kind: ClipKind,
    pub timeline_start_us: TimeUs,
    pub duration_us: TimeUs,
    pub source_in_us: TimeUs,
    pub speed: f64,
    pub transform: Transform2D,
    pub color: ColorGrading,
    pub audio: AudioSettings,
    pub blend_mode: BlendMode,
    pub mask: Option<MaskConfig>,
    pub transition_in: Option<Transition>,
    pub text: Option<TextContent>,
    pub keyframes: HashMap<String, Vec<Keyframe>>,
    pub audio_detached: bool,
    pub linked_clip_id: Option<String>,
    #[serde(default)]
    pub reversed: bool,
    #[serde(default)]
    pub freeze_frame: bool,
}

impl Clip {
    pub fn new_from_asset(asset: &MediaAsset, timeline_start_us: TimeUs) -> Self {
        let kind = match asset.kind {
            MediaKind::Video => ClipKind::Video,
            MediaKind::Audio => ClipKind::Audio,
            MediaKind::Image => ClipKind::Image,
        };
        let duration_us = if asset.kind == MediaKind::Image && asset.duration_us <= 0 {
            5_000_000
        } else {
            asset.duration_us.max(100_000)
        };
        Self {
            id: Uuid::new_v4().to_string(),
            name: asset.name.clone(),
            asset_id: Some(asset.id.clone()),
            kind,
            timeline_start_us: timeline_start_us.max(0),
            duration_us,
            source_in_us: 0,
            speed: 1.0,
            transform: Transform2D::default(),
            color: ColorGrading::default(),
            audio: AudioSettings::default(),
            blend_mode: BlendMode::Normal,
            mask: None,
            transition_in: None,
            text: None,
            keyframes: HashMap::new(),
            audio_detached: false,
            linked_clip_id: None,
            reversed: false,
            freeze_frame: false,
        }
    }

    pub fn new_text(timeline_start_us: TimeUs, duration_us: TimeUs, text: TextContent) -> Self {
        let preview_name = text
            .text
            .lines()
            .next()
            .unwrap_or("字幕")
            .chars()
            .take(16)
            .collect::<String>();
        Self {
            id: Uuid::new_v4().to_string(),
            name: if preview_name.is_empty() {
                "字幕".to_string()
            } else {
                preview_name
            },
            asset_id: None,
            kind: ClipKind::Text,
            timeline_start_us: timeline_start_us.max(0),
            duration_us: duration_us.max(100_000),
            source_in_us: 0,
            speed: 1.0,
            transform: Transform2D::default(),
            color: ColorGrading::default(),
            audio: AudioSettings::default(),
            blend_mode: BlendMode::Normal,
            mask: None,
            transition_in: None,
            text: Some(text),
            keyframes: HashMap::new(),
            audio_detached: false,
            linked_clip_id: None,
            reversed: false,
            freeze_frame: false,
        }
    }

    pub fn timeline_end_us(&self) -> TimeUs {
        self.timeline_start_us + self.duration_us
    }

    pub fn source_time_at(&self, timeline_time_us: TimeUs) -> TimeUs {
        if self.freeze_frame {
            return self.source_in_us;
        }
        let local = (timeline_time_us - self.timeline_start_us).max(0);
        let offset = ((local as f64) * self.speed).round() as TimeUs;
        if self.reversed {
            let span = self.source_duration_us();
            self.source_in_us + (span - offset).max(0)
        } else {
            self.source_in_us + offset
        }
    }

    pub fn source_duration_us(&self) -> TimeUs {
        ((self.duration_us as f64) * self.speed).round() as TimeUs
    }

    pub fn contains_time(&self, time_us: TimeUs) -> bool {
        time_us >= self.timeline_start_us && time_us < self.timeline_end_us()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transform2D {
    /// Normalized offset in canvas coordinates: 0.0 = center, -1.0..1.0
    pub x: f32,
    pub y: f32,
    pub scale_x: f32,
    pub scale_y: f32,
    pub rotation_deg: f32,
    pub anchor_x: f32,
    pub anchor_y: f32,
    pub opacity: f32,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default)]
    pub crop_left: f32,
    #[serde(default)]
    pub crop_right: f32,
    #[serde(default)]
    pub crop_top: f32,
    #[serde(default)]
    pub crop_bottom: f32,
}

impl Default for Transform2D {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            anchor_x: 0.0,
            anchor_y: 0.0,
            opacity: 1.0,
            flip_h: false,
            flip_v: false,
            crop_left: 0.0,
            crop_right: 0.0,
            crop_top: 0.0,
            crop_bottom: 0.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorGrading {
    /// -2.0 .. 2.0
    pub exposure: f32,
    /// -1.0 .. 1.0
    pub brightness: f32,
    /// -1.0 .. 1.0 (0 = neutral, maps to 1.0 contrast multiplier)
    pub contrast: f32,
    /// -1.0 .. 1.0 (0 = neutral, -1 = grayscale, +1 = 2x saturation)
    pub saturation: f32,
    /// -1.0 .. 1.0 (cool to warm)
    pub temperature: f32,
    /// -1.0 .. 1.0 (green to magenta)
    pub tint: f32,
    /// 0.0 .. 1.0
    pub vignette: f32,
    /// 0.0 .. 1.0
    pub sharpen: f32,
    pub lut_path: Option<String>,
    pub lut_intensity: f32,
}

impl Default for ColorGrading {
    fn default() -> Self {
        Self {
            exposure: 0.0,
            brightness: 0.0,
            contrast: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            tint: 0.0,
            vignette: 0.0,
            sharpen: 0.0,
            lut_path: None,
            lut_intensity: 1.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSettings {
    /// Linear gain (0.0 .. 2.0, default 1.0)
    pub volume: f32,
    /// -1.0 (left) .. 1.0 (right)
    pub pan: f32,
    pub fade_in_us: TimeUs,
    pub fade_out_us: TimeUs,
    pub muted: bool,
}

impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            volume: 1.0,
            pan: 0.0,
            fade_in_us: 0,
            fade_out_us: 0,
            muted: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[repr(u32)]
pub enum BlendMode {
    Normal = 0,
    Multiply = 1,
    Screen = 2,
    Overlay = 3,
    SoftLight = 4,
    Add = 5,
    Difference = 6,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MaskShape {
    Linear,
    Circle,
    Rectangle,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaskConfig {
    pub shape: MaskShape,
    pub center_x: f32,
    pub center_y: f32,
    pub width: f32,
    pub height: f32,
    pub rotation_deg: f32,
    pub feather: f32,
    pub inverted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[repr(u32)]
pub enum TransitionKind {
    CrossDissolve = 0,
    WipeLeft = 1,
    WipeRight = 2,
    SlideLeft = 3,
    SlideRight = 4,
    ZoomIn = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub kind: TransitionKind,
    pub duration_us: TimeUs,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextContent {
    pub text: String,
    pub font_family: String,
    pub font_size: f32,
    pub color_rgba: [f32; 4],
    pub stroke_color_rgba: [f32; 4],
    pub stroke_width: f32,
    pub bg_color_rgba: [f32; 4],
    pub bg_padding: f32,
    pub bg_radius: f32,
    pub align: TextAlign,
}

impl Default for TextContent {
    fn default() -> Self {
        Self {
            text: "默认字幕".to_string(),
            font_family: "PingFang SC".to_string(),
            font_size: 64.0,
            color_rgba: [1.0, 1.0, 1.0, 1.0],
            stroke_color_rgba: [0.0, 0.0, 0.0, 0.85],
            stroke_width: 4.0,
            bg_color_rgba: [0.0, 0.0, 0.0, 0.45],
            bg_padding: 16.0,
            bg_radius: 10.0,
            align: TextAlign::Center,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EasingKind {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Hold,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Keyframe {
    /// Offset relative to clip's timeline_start_us
    pub time_offset_us: TimeUs,
    pub value: f64,
    pub easing: EasingKind,
}
