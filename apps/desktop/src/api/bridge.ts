import { Channel, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AudioExportRequest,
  EditCommand,
  ExportProgress,
  ProjectSnapshot,
  RecentProjectEntry,
  RecoveryInfo,
  RelinkResult,
  TimeUs,
  VideoExportRequest,
  WaveformData,
} from "../types/editor";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface DecodedPreviewFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface PlaybackStatus {
  playing: boolean;
  timeUs: TimeUs;
}

export const api = {
  async getProjectSnapshot(): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("get_project_snapshot");
  },

  async newProject(name: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("new_project", { name });
  },

  async saveProject(path: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("save_project", { path });
  },

  async openProject(path: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("open_project", { path });
  },

  async listRecentProjects(): Promise<RecentProjectEntry[]> {
    return invoke<RecentProjectEntry[]>("list_recent_projects");
  },

  async autosaveProject(): Promise<void> {
    return invoke<void>("autosave_project");
  },

  async getRecoveryInfo(): Promise<RecoveryInfo | null> {
    return invoke<RecoveryInfo | null>("get_recovery_info");
  },

  async restoreAutosave(): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("restore_autosave");
  },

  async discardAutosave(): Promise<void> {
    return invoke<void>("discard_autosave");
  },

  async relinkAsset(assetId: string, newPath: string): Promise<RelinkResult> {
    return invoke<RelinkResult>("relink_asset", { assetId, newPath });
  },

  async importMediaFiles(paths: string[]): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("import_media_files", { paths });
  },

  async dispatchEdit(
    command: EditCommand,
    coalesceKey?: string | null
  ): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("dispatch_edit", {
      command,
      coalesceKey: coalesceKey ?? null,
    });
  },

  async validateLutFile(path: string): Promise<number> {
    return invoke<number>("validate_lut_file", { path });
  },

  async undo(): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("undo_edit");
  },

  async redo(): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("redo_edit");
  },

  async detachAudio(clipId: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("detach_audio", { clipId });
  },

  async getWaveform(assetId: string, bucketsPerSec = 60): Promise<WaveformData> {
    return invoke<WaveformData>("get_waveform", { assetId, bucketsPerSec });
  },

  async getAssetThumbnailUrl(
    assetId: string,
    timeUs = 0,
    width = 240,
    height = 135
  ): Promise<string> {
    const raw = await invoke<ArrayBuffer>("get_asset_thumbnail", {
      assetId,
      timeUs,
      width,
      height,
    });
    const blob = new Blob([raw], { type: "image/jpeg" });
    return URL.createObjectURL(blob);
  },

  async renderPreviewFrame(
    timeUs: TimeUs,
    width: number,
    height: number
  ): Promise<DecodedPreviewFrame> {
    const raw = await invoke<ArrayBuffer>("render_preview_frame", {
      timeUs: Math.max(0, Math.round(timeUs)),
      width: Math.round(width),
      height: Math.round(height),
    });
    const view = new DataView(raw);
    const w = view.getUint32(0, true);
    const h = view.getUint32(4, true);
    const rgba = new Uint8ClampedArray(raw, 8, w * h * 4);
    return { width: w, height: h, rgba };
  },

  async startPlayback(startTimeUs: TimeUs): Promise<void> {
    return invoke<void>("start_playback", {
      startTimeUs: Math.max(0, Math.round(startTimeUs)),
    });
  },

  async pausePlayback(): Promise<PlaybackStatus> {
    return invoke<PlaybackStatus>("pause_playback");
  },

  async getPlaybackStatus(): Promise<PlaybackStatus> {
    return invoke<PlaybackStatus>("get_playback_status");
  },

  async startVideoExport(
    request: VideoExportRequest,
    onProgress: (p: ExportProgress) => void
  ): Promise<string> {
    const channel = new Channel<ExportProgress>();
    channel.onmessage = onProgress;
    return invoke<string>("start_video_export", { request, onProgress: channel });
  },

  async startAudioExport(
    request: AudioExportRequest,
    onProgress: (p: ExportProgress) => void
  ): Promise<string> {
    const channel = new Channel<ExportProgress>();
    channel.onmessage = onProgress;
    return invoke<string>("start_audio_export", { request, onProgress: channel });
  },

  async cancelExport(jobId: string): Promise<void> {
    return invoke<void>("cancel_export", { jobId });
  },

  async pickMediaFiles(): Promise<string[]> {
    const selected = await open({
      multiple: true,
      title: "选择视频、音频或图片素材",
      filters: [
        {
          name: "媒体文件",
          extensions: [
            "mp4",
            "mov",
            "mkv",
            "webm",
            "avi",
            "m4v",
            "mp3",
            "wav",
            "aac",
            "m4a",
            "flac",
            "ogg",
            "png",
            "jpg",
            "jpeg",
            "webp",
          ],
        },
      ],
    });
    if (!selected) return [];
    return Array.isArray(selected) ? selected : [selected];
  },

  async pickOpenProject(): Promise<string | null> {
    const selected = await open({
      multiple: false,
      title: "打开 VideoExpert 工程文件",
      filters: [{ name: "VideoExpert 工程", extensions: ["veproj", "json"] }],
    });
    return typeof selected === "string" ? selected : null;
  },

  async pickSaveProject(defaultName: string): Promise<string | null> {
    return save({
      title: "保存工程文件",
      defaultPath: `${defaultName}.veproj.json`,
      filters: [{ name: "VideoExpert 工程", extensions: ["json", "veproj"] }],
    });
  },

  async pickExportPath(defaultPath: string, filterName: string, ext: string): Promise<string | null> {
    return save({
      title: "选择导出路径",
      defaultPath,
      filters: [{ name: filterName, extensions: [ext] }],
    });
  },

  async pickLutFile(): Promise<string | null> {
    const selected = await open({
      multiple: false,
      title: "导入 3D LUT (.cube) 调色文件",
      filters: [{ name: "3D LUT (.cube)", extensions: ["cube"] }],
    });
    return typeof selected === "string" ? selected : null;
  },

  async pickRelinkFile(fileName: string): Promise<string | null> {
    const selected = await open({
      multiple: false,
      title: `重新定位缺失素材：${fileName}`,
    });
    return typeof selected === "string" ? selected : null;
  },
};
