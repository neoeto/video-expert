import { create } from "zustand";
import { api, isTauriRuntime } from "../api/bridge";
import type {
  Clip,
  EditCommand,
  Project,
  ProjectSnapshot,
  TextContent,
  TimeUs,
  WaveformData,
} from "../types/editor";

interface ToastMessage {
  id: number;
  text: string;
  kind: "info" | "success" | "error";
}

export type InspectorTab = "video" | "color" | "audio" | "speed" | "text";

export interface SelectedKeyframe {
  clipId: string;
  timeOffsetUs: TimeUs;
}

export interface DispatchEditOptions {
  quiet?: boolean;
  coalesceKey?: string | null;
}

interface EditorState {
  project: Project | null;
  canUndo: boolean;
  canRedo: boolean;
  durationUs: TimeUs;
  playheadUs: TimeUs;
  playing: boolean;
  playbackOpId: number;
  selectedClipId: string | null;
  selectedTrackId: string | null;
  selectedKeyframe: SelectedKeyframe | null;
  selectedMarkerId: string | null;
  inspectorTab: InspectorTab;
  zoomPxPerSec: number;
  snapEnabled: boolean;
  renderRevision: number;
  waveforms: Record<string, WaveformData>;
  thumbnails: Record<string, string>;
  exportModal: {
    open: boolean;
    mode: "video" | "audio";
    assetId: string | null;
    startUs: TimeUs | null;
    durationUs: TimeUs | null;
  };
  toast: ToastMessage | null;
  isNative: boolean;

  init: () => Promise<void>;
  applySnapshot: (snap: ProjectSnapshot) => void;
  showToast: (text: string, kind?: "info" | "success" | "error") => void;
  newProject: (name?: string) => Promise<void>;
  openProjectDialog: () => Promise<void>;
  saveProjectDialog: () => Promise<void>;
  importMediaDialog: () => Promise<void>;
  dispatchEdit: (
    cmd: EditCommand,
    opts?: boolean | DispatchEditOptions
  ) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  detachAudio: (clipId: string) => Promise<void>;
  splitAtPlayhead: () => Promise<void>;
  deleteSelected: (ripple?: boolean) => Promise<void>;
  addMarkerAtPlayhead: (label?: string, color?: string) => Promise<void>;
  addAssetToTimeline: (assetId: string, startUs?: TimeUs) => Promise<void>;
  addTextClipAtPlayhead: (preset?: Partial<TextContent>) => Promise<void>;
  selectClip: (clipId: string | null, trackId?: string | null) => void;
  selectKeyframe: (kf: SelectedKeyframe | null) => void;
  selectMarker: (markerId: string | null) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  deleteSelectedKeyframe: () => Promise<void>;
  setPlayhead: (timeUs: TimeUs) => void;
  setPlaying: (playing: boolean) => void;
  togglePlay: () => Promise<void>;
  stepFrame: (delta: number) => void;
  setZoom: (pxPerSec: number) => void;
  toggleSnap: () => void;
  ensureWaveform: (assetId: string) => Promise<void>;
  ensureThumbnail: (assetId: string) => Promise<void>;
  openExportModal: (
    mode: "video" | "audio",
    opts?: { assetId?: string | null; startUs?: TimeUs | null; durationUs?: TimeUs | null }
  ) => void;
  closeExportModal: () => void;
  getSelectedClip: () => Clip | null;
}

const loadingWaveforms = new Set<string>();
const loadingThumbs = new Set<string>();

let playbackQueue: Promise<void> = Promise.resolve();

function enqueuePlaybackOp<T>(op: () => Promise<T>): Promise<T> {
  const next = playbackQueue.then(op, op);
  playbackQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function createBrowserFallbackProject(): Project {
  return {
    schemaVersion: 1,
    id: "web-preview",
    name: "未命名工程 (浏览器预览模式)",
    settings: {
      width: 1920,
      height: 1080,
      fps: { num: 30, den: 1 },
      sampleRate: 48000,
      backgroundRgba: [0, 0, 0, 1],
    },
    assets: {},
    timeline: {
      tracks: [
        {
          id: "t-v1",
          name: "视频轨 1",
          kind: "video",
          clips: [],
          muted: false,
          solo: false,
          locked: false,
          visible: true,
        },
        {
          id: "t-t1",
          name: "文字轨 1",
          kind: "text",
          clips: [],
          muted: false,
          solo: false,
          locked: false,
          visible: true,
        },
        {
          id: "t-a1",
          name: "音频轨 1",
          kind: "audio",
          clips: [],
          muted: false,
          solo: false,
          locked: false,
          visible: true,
        },
      ],
      markers: [],
    },
  };
}

export const useEditorStore = create<EditorState>((set, get) => ({
  project: null,
  canUndo: false,
  canRedo: false,
  durationUs: 0,
  playheadUs: 0,
  playing: false,
  playbackOpId: 0,
  selectedClipId: null,
  selectedTrackId: null,
  selectedKeyframe: null,
  selectedMarkerId: null,
  inspectorTab: "video",
  zoomPxPerSec: 90,
  snapEnabled: true,
  renderRevision: 0,
  waveforms: {},
  thumbnails: {},
  exportModal: {
    open: false,
    mode: "video",
    assetId: null,
    startUs: null,
    durationUs: null,
  },
  toast: null,
  isNative: isTauriRuntime(),

  showToast(text, kind = "info") {
    const id = Date.now();
    set({ toast: { id, text, kind } });
    setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 3200);
  },

  applySnapshot(snap) {
    set((s) => ({
      project: snap.project,
      canUndo: snap.canUndo,
      canRedo: snap.canRedo,
      durationUs: snap.durationUs,
      renderRevision: s.renderRevision + 1,
    }));
    // Kick off lazy thumbnails & waveforms for any assets in the project
    for (const asset of Object.values(snap.project.assets)) {
      if (asset.hasVideo) {
        void get().ensureThumbnail(asset.id);
      }
      if (asset.hasAudio) {
        void get().ensureWaveform(asset.id);
      }
    }
  },

  async init() {
    if (!isTauriRuntime()) {
      set({
        project: createBrowserFallbackProject(),
        isNative: false,
      });
      return;
    }
    try {
      const snap = await api.getProjectSnapshot();
      get().applySnapshot(snap);
    } catch (e) {
      get().showToast(`初始化工程失败: ${String(e)}`, "error");
    }
  },

  async newProject(name = "未命名工程") {
    if (!isTauriRuntime()) return;
    const snap = await api.newProject(name);
    set((s) => ({
      playheadUs: 0,
      playing: false,
      playbackOpId: s.playbackOpId + 1,
      selectedClipId: null,
    }));
    get().applySnapshot(snap);
    get().showToast("已新建空白工程", "success");
  },

  async openProjectDialog() {
    if (!isTauriRuntime()) return;
    try {
      const path = await api.pickOpenProject();
      if (!path) return;
      const snap = await api.openProject(path);
      set((s) => ({
        playheadUs: 0,
        playing: false,
        playbackOpId: s.playbackOpId + 1,
        selectedClipId: null,
      }));
      get().applySnapshot(snap);
      get().showToast("工程已加载", "success");
    } catch (e) {
      get().showToast(`打开工程失败: ${String(e)}`, "error");
    }
  },

  async saveProjectDialog() {
    if (!isTauriRuntime()) return;
    try {
      const name = get().project?.name || "untitled";
      const path = await api.pickSaveProject(name);
      if (!path) return;
      await api.saveProject(path);
      get().showToast("工程保存成功", "success");
    } catch (e) {
      get().showToast(`保存失败: ${String(e)}`, "error");
    }
  },

  async importMediaDialog() {
    if (!isTauriRuntime()) {
      get().showToast("请通过 pnpm dev 启动桌面应用以导入本地媒体", "info");
      return;
    }
    try {
      const paths = await api.pickMediaFiles();
      if (paths.length === 0) return;
      const snap = await api.importMediaFiles(paths);
      get().applySnapshot(snap);
      get().showToast(`已导入 ${paths.length} 个素材`, "success");
    } catch (e) {
      get().showToast(`导入素材失败: ${String(e)}`, "error");
    }
  },

  async dispatchEdit(cmd, opts = false) {
    if (!isTauriRuntime()) return false;
    const quiet = typeof opts === "boolean" ? opts : Boolean(opts?.quiet);
    const coalesceKey = typeof opts === "boolean" ? null : (opts?.coalesceKey ?? null);
    try {
      const snap = await api.dispatchEdit(cmd, coalesceKey);
      get().applySnapshot(snap);
      return true;
    } catch (e) {
      if (!quiet) {
        get().showToast(`编辑失败: ${String(e)}`, "error");
      }
      return false;
    }
  },

  async undo() {
    if (!isTauriRuntime() || !get().canUndo) return;
    try {
      const snap = await api.undo();
      get().applySnapshot(snap);
    } catch (e) {
      get().showToast(String(e), "error");
    }
  },

  async redo() {
    if (!isTauriRuntime() || !get().canRedo) return;
    try {
      const snap = await api.redo();
      get().applySnapshot(snap);
    } catch (e) {
      get().showToast(String(e), "error");
    }
  },

  async detachAudio(clipId) {
    if (!isTauriRuntime()) return;
    try {
      const snap = await api.detachAudio(clipId);
      get().applySnapshot(snap);
      get().showToast("已分离音频到独立音频轨", "success");
    } catch (e) {
      get().showToast(`分离音频失败: ${String(e)}`, "error");
    }
  },

  async splitAtPlayhead() {
    const { project, playheadUs, selectedClipId } = get();
    if (!project) return;

    // Prefer selected clip if playhead intersects it; otherwise split the topmost clip under playhead
    let target: Clip | null = null;
    if (selectedClipId) {
      const sel = get().getSelectedClip();
      if (sel && playheadUs > sel.timelineStartUs && playheadUs < sel.timelineStartUs + sel.durationUs) {
        target = sel;
      }
    }
    if (!target) {
      for (const track of project.timeline.tracks) {
        if (track.locked) continue;
        const found = track.clips.find(
          (c) => playheadUs > c.timelineStartUs + 50_000 && playheadUs < c.timelineStartUs + c.durationUs - 50_000
        );
        if (found) {
          target = found;
          break;
        }
      }
    }
    if (!target) {
      get().showToast("请将播放指针移动到可分割的片段内部", "info");
      return;
    }
    await get().dispatchEdit({
      type: "splitClip",
      clipId: target.id,
      splitTimeUs: Math.round(playheadUs),
    });
  },

  async deleteSelected(ripple = false) {
    const selectedKf = get().selectedKeyframe;
    if (selectedKf) {
      await get().deleteSelectedKeyframe();
      return;
    }
    const selectedMarkerId = get().selectedMarkerId;
    if (selectedMarkerId) {
      const ok = await get().dispatchEdit({
        type: "removeMarker",
        markerId: selectedMarkerId,
      });
      if (ok) {
        set({ selectedMarkerId: null });
        get().showToast("已删除标记点", "info");
      }
      return;
    }
    const clipId = get().selectedClipId;
    if (!clipId) return;
    const ok = await get().dispatchEdit({ type: "deleteClip", clipId, ripple });
    if (ok) {
      set({ selectedClipId: null, selectedKeyframe: null });
    }
  },

  async addMarkerAtPlayhead(label, color = "#F59E0B") {
    const { project, playheadUs } = get();
    const count = (project?.timeline.markers.length ?? 0) + 1;
    const ok = await get().dispatchEdit({
      type: "addMarker",
      timeUs: Math.max(0, Math.round(playheadUs)),
      label: label?.trim() || `标记 ${count}`,
      color,
    });
    if (ok) {
      get().showToast("已在播放头添加标记点 (M)", "success");
    }
  },

  selectKeyframe(kf) {
    set({ selectedKeyframe: kf, selectedMarkerId: null });
  },

  selectMarker(markerId) {
    set({ selectedMarkerId: markerId, selectedKeyframe: null });
  },

  setInspectorTab(tab) {
    set({ inspectorTab: tab });
  },

  async deleteSelectedKeyframe() {
    const kf = get().selectedKeyframe;
    if (!kf) return;
    const ok = await get().dispatchEdit({
      type: "removeKeyframesAtTime",
      clipId: kf.clipId,
      timeOffsetUs: kf.timeOffsetUs,
    });
    if (ok) {
      set({ selectedKeyframe: null });
      get().showToast("已删除关键帧", "info");
    }
  },

  async addAssetToTimeline(assetId, startUs) {
    const targetStart = startUs ?? get().playheadUs;
    const ok = await get().dispatchEdit({
      type: "addClipFromAsset",
      assetId,
      trackId: null,
      timelineStartUs: Math.max(0, Math.round(targetStart)),
    });
    if (ok) {
      get().showToast("已添加到时间轴", "success");
    }
  },

  async addTextClipAtPlayhead(preset) {
    const text: TextContent = {
      text: "双击或在右侧编辑字幕",
      fontFamily: "PingFang SC",
      fontSize: 64,
      colorRgba: [1, 1, 1, 1],
      strokeColorRgba: [0, 0, 0, 0.85],
      strokeWidth: 4,
      bgColorRgba: [0, 0, 0, 0.45],
      bgPadding: 16,
      bgRadius: 10,
      align: "center",
      ...preset,
    };
    await get().dispatchEdit({
      type: "addTextClip",
      trackId: null,
      timelineStartUs: Math.max(0, Math.round(get().playheadUs)),
      durationUs: 4_000_000,
      text,
    });
  },

  selectClip(clipId, trackId = null) {
    set({
      selectedClipId: clipId,
      selectedTrackId: trackId,
      selectedKeyframe: null,
      selectedMarkerId: null,
    });
  },

  setPlayhead(timeUs) {
    const clamped = Math.max(0, Math.round(timeUs));
    const nextOpId = get().playbackOpId + 1;
    if (get().playing && isTauriRuntime()) {
      set({ playing: false, playheadUs: clamped, playbackOpId: nextOpId });
      void enqueuePlaybackOp(() => api.pausePlayback());
    } else {
      set({ playheadUs: clamped, playbackOpId: nextOpId });
    }
  },

  setPlaying(playing) {
    set((s) => ({ playing, playbackOpId: s.playbackOpId + 1 }));
  },

  async togglePlay() {
    const { playing, playheadUs, durationUs } = get();
    if (!isTauriRuntime()) {
      set((s) => ({ playing: !s.playing, playbackOpId: s.playbackOpId + 1 }));
      return;
    }
    if (playing) {
      const opId = get().playbackOpId + 1;
      set({ playing: false, playbackOpId: opId });
      const status = await enqueuePlaybackOp(() => api.pausePlayback());
      if (get().playbackOpId === opId) {
        set({ playing: false, playheadUs: status.timeUs });
      }
    } else {
      if (durationUs <= 0) {
        get().showToast("时间轴为空，请先添加素材", "info");
        return;
      }
      const opId = get().playbackOpId + 1;
      const start = playheadUs >= durationUs - 50_000 ? 0 : playheadUs;
      set({ playbackOpId: opId });
      await enqueuePlaybackOp(() => api.startPlayback(start));
      if (get().playbackOpId === opId) {
        set({ playing: true, playheadUs: start });
      } else {
        void enqueuePlaybackOp(() => api.pausePlayback());
      }
    }
  },

  stepFrame(delta) {
    const fps = get().project?.settings.fps ?? { num: 30, den: 1 };
    const frameUs = Math.round((1_000_000 * fps.den) / Math.max(1, fps.num));
    get().setPlayhead(Math.max(0, get().playheadUs + delta * frameUs));
  },

  setZoom(pxPerSec) {
    set({ zoomPxPerSec: Math.max(15, Math.min(400, pxPerSec)) });
  },

  toggleSnap() {
    set((s) => ({ snapEnabled: !s.snapEnabled }));
  },

  async ensureWaveform(assetId) {
    if (!isTauriRuntime() || get().waveforms[assetId] || loadingWaveforms.has(assetId)) {
      return;
    }
    loadingWaveforms.add(assetId);
    try {
      const wf = await api.getWaveform(assetId, 60);
      set((s) => ({ waveforms: { ...s.waveforms, [assetId]: wf } }));
    } catch {
      // ignore assets without audio
    } finally {
      loadingWaveforms.delete(assetId);
    }
  },

  async ensureThumbnail(assetId) {
    if (!isTauriRuntime() || get().thumbnails[assetId] || loadingThumbs.has(assetId)) {
      return;
    }
    loadingThumbs.add(assetId);
    try {
      const url = await api.getAssetThumbnailUrl(assetId, 0, 240, 135);
      set((s) => ({ thumbnails: { ...s.thumbnails, [assetId]: url } }));
    } catch {
      // ignore thumbnail decode failure
    } finally {
      loadingThumbs.delete(assetId);
    }
  },

  openExportModal(mode, opts) {
    set({
      exportModal: {
        open: true,
        mode,
        assetId: opts?.assetId ?? null,
        startUs: opts?.startUs ?? null,
        durationUs: opts?.durationUs ?? null,
      },
    });
  },

  closeExportModal() {
    set((s) => ({ exportModal: { ...s.exportModal, open: false } }));
  },

  getSelectedClip() {
    const { project, selectedClipId } = get();
    if (!project || !selectedClipId) return null;
    for (const t of project.timeline.tracks) {
      const found = t.clips.find((c) => c.id === selectedClipId);
      if (found) return found;
    }
    return null;
  },
}));
