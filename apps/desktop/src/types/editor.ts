export type TimeUs = number;

export interface FrameRate {
  num: number;
  den: number;
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: FrameRate;
  sampleRate: number;
  backgroundRgba: [number, number, number, number];
}

export type MediaKind = "video" | "audio" | "image";

export interface MediaAsset {
  id: string;
  name: string;
  path: string;
  kind: MediaKind;
  durationUs: TimeUs;
  width: number;
  height: number;
  fps: FrameRate | null;
  hasVideo: boolean;
  hasAudio: boolean;
  audioChannels: number;
  sampleRate: number;
  videoCodec: string | null;
  audioCodec: string | null;
  fileSizeBytes: number;
}

export type TrackKind = "video" | "audio" | "text" | "effect";
export type ClipKind = "video" | "audio" | "image" | "text";

export interface Transform2D {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  anchorX: number;
  anchorY: number;
  opacity: number;
  flipH: boolean;
  flipV: boolean;
  cropLeft: number;
  cropRight: number;
  cropTop: number;
  cropBottom: number;
}

export interface ColorGrading {
  exposure: number;
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  vignette: number;
  sharpen: number;
  lutPath: string | null;
  lutIntensity: number;
}

export interface AudioSettings {
  volume: number;
  pan: number;
  fadeInUs: TimeUs;
  fadeOutUs: TimeUs;
  muted: boolean;
}

export type BlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "softLight"
  | "add"
  | "difference";

export type MaskShape = "linear" | "circle" | "rectangle";

export interface MaskConfig {
  shape: MaskShape;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  rotationDeg: number;
  feather: number;
  inverted: boolean;
}

export type TransitionKind =
  | "crossDissolve"
  | "wipeLeft"
  | "wipeRight"
  | "slideLeft"
  | "slideRight"
  | "zoomIn";

export interface Transition {
  kind: TransitionKind;
  durationUs: TimeUs;
}

export type TextAlign = "left" | "center" | "right";

export interface TextContent {
  text: string;
  fontFamily: string;
  fontSize: number;
  colorRgba: [number, number, number, number];
  strokeColorRgba: [number, number, number, number];
  strokeWidth: number;
  bgColorRgba: [number, number, number, number];
  bgPadding: number;
  bgRadius: number;
  align: TextAlign;
}

export type EasingKind = "linear" | "easeIn" | "easeOut" | "easeInOut" | "hold";

export interface Keyframe {
  timeOffsetUs: TimeUs;
  value: number;
  easing: EasingKind;
}

export interface Clip {
  id: string;
  name: string;
  assetId: string | null;
  kind: ClipKind;
  timelineStartUs: TimeUs;
  durationUs: TimeUs;
  sourceInUs: TimeUs;
  speed: number;
  transform: Transform2D;
  color: ColorGrading;
  audio: AudioSettings;
  blendMode: BlendMode;
  mask: MaskConfig | null;
  transitionIn: Transition | null;
  text: TextContent | null;
  keyframes: Record<string, Keyframe[]>;
  audioDetached: boolean;
  linkedClipId: string | null;
  reversed: boolean;
  freezeFrame: boolean;
}

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  clips: Clip[];
  muted: boolean;
  solo: boolean;
  locked: boolean;
  visible: boolean;
}

export interface TimelineMarker {
  id: string;
  timeUs: TimeUs;
  label: string;
  color: string;
}

export interface Timeline {
  tracks: Track[];
  markers: TimelineMarker[];
}

export interface Project {
  schemaVersion: number;
  id: string;
  name: string;
  settings: ProjectSettings;
  assets: Record<string, MediaAsset>;
  timeline: Timeline;
}

export interface ProjectSnapshot {
  project: Project;
  canUndo: boolean;
  canRedo: boolean;
  durationUs: TimeUs;
  currentProjectPath: string | null;
  dirty: boolean;
  missingAssetIds: string[];
}

export interface RecentProjectEntry {
  path: string;
  name: string;
  lastOpenedMs: number;
}

export interface RecoveryInfo {
  projectName: string;
  originalPath: string | null;
  savedAtMs: number;
}

export interface RelinkResult {
  snapshot: ProjectSnapshot;
  relinkedCount: number;
}

export interface ClipMoveItem {
  clipId: string;
  targetTrackId: string;
  newStartUs: TimeUs;
}

export interface WaveformData {
  assetId: string;
  bucketsPerSec: number;
  /** Interleaved [min, max] pairs normalized in [-1, 1] */
  peaks: number[];
}

export type AudioExportFormat = "wav" | "mp3" | "aac" | "flac";

export interface VideoExportRequest {
  outputPath: string;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  preferHardwareEncoder: boolean;
}

export interface AudioExportRequest {
  outputPath: string;
  format: AudioExportFormat;
  bitrateKbps: number;
  sampleRate: number;
  /** If set, extracts audio from a single asset/range; otherwise mixes the entire timeline */
  assetId?: string | null;
  startUs?: TimeUs | null;
  durationUs?: TimeUs | null;
  streamCopyIfPossible?: boolean;
}

export interface ExportProgress {
  jobId: string;
  percent: number;
  currentFrame: number;
  totalFrames: number;
  fps: number;
  etaSeconds: number;
  stage: string;
  done: boolean;
  error: string | null;
}

export type EditCommand =
  | { type: "renameProject"; name: string }
  | { type: "relinkAsset"; assetId: string; newPath: string }
  | { type: "addTrack"; kind: TrackKind; name?: string | null }
  | { type: "removeTrack"; trackId: string }
  | { type: "renameTrack"; trackId: string; name: string }
  | {
      type: "setTrackFlags";
      trackId: string;
      muted?: boolean | null;
      solo?: boolean | null;
      locked?: boolean | null;
      visible?: boolean | null;
    }
  | {
      type: "addClipFromAsset";
      assetId: string;
      trackId?: string | null;
      timelineStartUs: TimeUs;
    }
  | {
      type: "addTextClip";
      trackId?: string | null;
      timelineStartUs: TimeUs;
      durationUs: TimeUs;
      text: TextContent;
    }
  | {
      type: "moveClip";
      clipId: string;
      targetTrackId: string;
      newStartUs: TimeUs;
    }
  | { type: "moveClips"; moves: ClipMoveItem[] }
  | {
      type: "trimClip";
      clipId: string;
      newStartUs: TimeUs;
      newDurationUs: TimeUs;
      newSourceInUs: TimeUs;
    }
  | { type: "rippleTrimHead"; clipId: string; playheadUs: TimeUs }
  | { type: "rippleTrimTail"; clipId: string; playheadUs: TimeUs }
  | { type: "splitClip"; clipId: string; splitTimeUs: TimeUs }
  | { type: "splitAllAtTime"; splitTimeUs: TimeUs }
  | { type: "deleteClip"; clipId: string; ripple: boolean }
  | { type: "deleteClips"; clipIds: string[]; ripple: boolean }
  | { type: "pasteClips"; clips: Clip[]; targetStartUs: TimeUs }
  | {
      type: "freezeFrame";
      clipId: string;
      freezeTimeUs: TimeUs;
      durationUs: TimeUs;
    }
  | { type: "detachAudio"; clipId: string }
  | { type: "setClipSpeed"; clipId: string; speed: number }
  | { type: "setClipReversed"; clipId: string; reversed: boolean }
  | { type: "updateClipTransform"; clipId: string; transform: Transform2D }
  | { type: "updateClipColor"; clipId: string; color: ColorGrading }
  | { type: "updateClipAudio"; clipId: string; audio: AudioSettings }
  | { type: "updateClipBlendMode"; clipId: string; blendMode: BlendMode }
  | { type: "updateClipMask"; clipId: string; mask: MaskConfig | null }
  | {
      type: "updateClipTransition";
      clipId: string;
      transitionIn: Transition | null;
    }
  | { type: "updateTextContent"; clipId: string; text: TextContent }
  | {
      type: "upsertKeyframe";
      clipId: string;
      property: string;
      keyframe: Keyframe;
    }
  | {
      type: "removeKeyframe";
      clipId: string;
      property: string;
      timeOffsetUs: TimeUs;
    }
  | {
      type: "moveKeyframesAtTime";
      clipId: string;
      fromOffsetUs: TimeUs;
      toOffsetUs: TimeUs;
    }
  | {
      type: "removeKeyframesAtTime";
      clipId: string;
      timeOffsetUs: TimeUs;
    }
  | {
      type: "addMarker";
      timeUs: TimeUs;
      label: string;
      color: string;
    }
  | {
      type: "updateMarker";
      markerId: string;
      timeUs?: TimeUs | null;
      label?: string | null;
      color?: string | null;
    }
  | { type: "removeMarker"; markerId: string }
  | { type: "unlinkClip"; clipId: string }
  | { type: "linkClips"; clipAId: string; clipBId: string }
  | { type: "updateProjectSettings"; settings: ProjectSettings };
