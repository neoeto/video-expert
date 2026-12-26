import { create } from "zustand";
import { api, isTauriRuntime } from "../api/bridge";
import type {
  Clip,
  ColorGrading,
  EditCommand,
  MediaKind,
  Project,
  ProjectSnapshot,
  RecentProjectEntry,
  RecoveryInfo,
  TextContent,
  TimeUs,
  TransitionKind,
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

export type InternalDragPayload =
  | {
      kind: "asset";
      assetId: string;
      label: string;
      durationUs: TimeUs;
      mediaKind: MediaKind;
    }
  | {
      kind: "text";
      label: string;
      preset: Partial<TextContent>;
    }
  | {
      kind: "transition";
      label: string;
      transitionKind: TransitionKind;
    }
  | {
      kind: "filter";
      label: string;
      color: ColorGrading;
    }
  | {
      kind: "lut";
      label: string;
      lutSpec: string;
    };

export interface ActiveInternalDrag {
  payload: InternalDragPayload;
  clientX: number;
  clientY: number;
}

interface EditorState {
  project: Project | null;
  canUndo: boolean;
  canRedo: boolean;
  durationUs: TimeUs;
  currentProjectPath: string | null;
  dirty: boolean;
  missingAssetIds: string[];
  recentProjects: RecentProjectEntry[];
  recoveryInfo: RecoveryInfo | null;
  relinkModalOpen: boolean;
  helpModalOpen: boolean;

  playheadUs: TimeUs;
  playing: boolean;
  playbackOpId: number;
  selectedClipId: string | null;
  selectedClipIds: string[];
  selectedTrackId: string | null;
  selectedKeyframe: SelectedKeyframe | null;
  selectedMarkerId: string | null;
  clipboardClips: Clip[];
  activeDrag: ActiveInternalDrag | null;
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
  openProjectByPath: (path: string) => Promise<void>;
  saveProject: (saveAs?: boolean) => Promise<void>;
  saveProjectDialog: () => Promise<void>;
  refreshRecentProjects: () => Promise<void>;
  restoreAutosave: () => Promise<void>;
  discardAutosave: () => Promise<void>;
  autosaveNow: () => Promise<void>;
  openRelinkModal: () => void;
  closeRelinkModal: () => void;
  openHelpModal: () => void;
  closeHelpModal: () => void;
  toggleHelpModal: () => void;
  relinkAssetDialog: (assetId: string) => Promise<void>;

  importMediaDialog: () => Promise<void>;
  importMediaPaths: (
    paths: string[],
    dropTarget?: { startUs: TimeUs; trackId?: string | null }
  ) => Promise<void>;
  dispatchEdit: (
    cmd: EditCommand,
    opts?: boolean | DispatchEditOptions
  ) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  detachAudio: (clipId: string) => Promise<void>;
  splitAtPlayhead: () => Promise<void>;
  splitAllAtPlayhead: () => Promise<void>;
  rippleTrimHead: () => Promise<void>;
  rippleTrimTail: () => Promise<void>;
  freezeFrameAtPlayhead: () => Promise<void>;
  toggleReverseSelected: () => Promise<void>;
  deleteSelected: (ripple?: boolean) => Promise<void>;
  copySelectedClips: () => void;
  pasteClipsAtPlayhead: () => Promise<void>;
  duplicateSelectedClips: () => Promise<void>;
  addMarkerAtPlayhead: (label?: string, color?: string) => Promise<void>;
  addAssetToTimeline: (
    assetId: string,
    startUs?: TimeUs,
    trackId?: string | null
  ) => Promise<void>;
  addTextClipAtPlayhead: (
    preset?: Partial<TextContent>,
    startUs?: TimeUs,
    trackId?: string | null
  ) => Promise<void>;

  selectClip: (clipId: string | null, trackId?: string | null) => void;
  selectClips: (clipIds: string[], primaryTrackId?: string | null) => void;
  toggleClipSelection: (clipId: string, trackId?: string | null) => void;
  selectKeyframe: (kf: SelectedKeyframe | null) => void;
  selectMarker: (markerId: string | null) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  deleteSelectedKeyframe: () => Promise<void>;
  startInternalDrag: (payload: InternalDragPayload, clientX: number, clientY: number) => void;
  updateInternalDrag: (clientX: number, clientY: number) => void;
  endInternalDrag: () => void;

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
  getSelectedClips: () => Clip[];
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

function findClipUnderPlayhead(
  project: Project,
  playheadUs: TimeUs,
  preferredClip: Clip | null
): Clip | null {
  if (
    preferredClip &&
    playheadUs > preferredClip.timelineStartUs + 50_000 &&
    playheadUs < preferredClip.timelineStartUs + preferredClip.durationUs - 50_000
  ) {
    return preferredClip;
  }
  for (const track of project.timeline.tracks) {
    if (track.locked) continue;
    const found = track.clips.find(
      (c) =>
        playheadUs > c.timelineStartUs + 50_000 &&
        playheadUs < c.timelineStartUs + c.durationUs - 50_000
    );
    if (found) return found;
  }
  return null;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  project: null,
  canUndo: false,
  canRedo: false,
  durationUs: 0,
  currentProjectPath: null,
  dirty: false,
  missingAssetIds: [],
  recentProjects: [],
  recoveryInfo: null,
  relinkModalOpen: false,
  helpModalOpen: false,

  playheadUs: 0,
  playing: false,
  playbackOpId: 0,
  selectedClipId: null,
  selectedClipIds: [],
  selectedTrackId: null,
  selectedKeyframe: null,
  selectedMarkerId: null,
  clipboardClips: [],
  activeDrag: null,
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
    const validIds = new Set<string>();
    for (const t of snap.project.timeline.tracks) {
      for (const c of t.clips) validIds.add(c.id);
    }
    const prevSelected = get().selectedClipIds.filter((id) => validIds.has(id));
    const nextPrimary =
      prevSelected.length > 0 ? prevSelected[prevSelected.length - 1] : null;

    set((s) => ({
      project: snap.project,
      canUndo: snap.canUndo,
      canRedo: snap.canRedo,
      durationUs: snap.durationUs,
      currentProjectPath: snap.currentProjectPath,
      dirty: snap.dirty,
      missingAssetIds: snap.missingAssetIds,
      selectedClipIds: prevSelected,
      selectedClipId: nextPrimary,
      renderRevision: s.renderRevision + 1,
    }));

    const missingSet = new Set(snap.missingAssetIds);
    for (const asset of Object.values(snap.project.assets)) {
      if (missingSet.has(asset.id)) continue;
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
      const [snap, recent, recovery] = await Promise.all([
        api.getProjectSnapshot(),
        api.listRecentProjects().catch(() => []),
        api.getRecoveryInfo().catch(() => null),
      ]);
      get().applySnapshot(snap);
      set({ recentProjects: recent, recoveryInfo: recovery });
    } catch (e) {
      get().showToast(`初始化工程失败: ${String(e)}`, "error");
    }
  },

  async refreshRecentProjects() {
    if (!isTauriRuntime()) return;
    try {
      const recent = await api.listRecentProjects();
      set({ recentProjects: recent });
    } catch {
      // ignore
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
      selectedClipIds: [],
      selectedKeyframe: null,
      selectedMarkerId: null,
      recoveryInfo: null,
      relinkModalOpen: false,
    }));
    get().applySnapshot(snap);
    get().showToast("已新建空白工程", "success");
  },

  async openProjectByPath(path: string) {
    if (!isTauriRuntime()) return;
    try {
      const snap = await api.openProject(path);
      set((s) => ({
        playheadUs: 0,
        playing: false,
        playbackOpId: s.playbackOpId + 1,
        selectedClipId: null,
        selectedClipIds: [],
        selectedKeyframe: null,
        selectedMarkerId: null,
        recoveryInfo: null,
        relinkModalOpen: snap.missingAssetIds.length > 0,
      }));
      get().applySnapshot(snap);
      void get().refreshRecentProjects();
      if (snap.missingAssetIds.length > 0) {
        get().showToast(
          `工程已加载，但有 ${snap.missingAssetIds.length} 个缺失素材需要重连`,
          "error"
        );
      } else {
        get().showToast("工程已加载", "success");
      }
    } catch (e) {
      get().showToast(`打开工程失败: ${String(e)}`, "error");
    }
  },

  async openProjectDialog() {
    if (!isTauriRuntime()) return;
    try {
      const path = await api.pickOpenProject();
      if (!path) return;
      await get().openProjectByPath(path);
    } catch (e) {
      get().showToast(`打开工程失败: ${String(e)}`, "error");
    }
  },

  async saveProject(saveAs = false) {
    if (!isTauriRuntime()) return;
    try {
      let path = saveAs ? null : get().currentProjectPath;
      if (!path) {
        const name = get().project?.name || "untitled";
        path = await api.pickSaveProject(name);
      }
      if (!path) return;
      const snap = await api.saveProject(path);
      get().applySnapshot(snap);
      void get().refreshRecentProjects();
      get().showToast("工程保存成功", "success");
    } catch (e) {
      get().showToast(`保存失败: ${String(e)}`, "error");
    }
  },

  async saveProjectDialog() {
    await get().saveProject(true);
  },

  async restoreAutosave() {
    if (!isTauriRuntime()) return;
    try {
      const snap = await api.restoreAutosave();
      set({
        recoveryInfo: null,
        relinkModalOpen: snap.missingAssetIds.length > 0,
      });
      get().applySnapshot(snap);
      get().showToast("已恢复上次自动保存的工程", "success");
    } catch (e) {
      get().showToast(`恢复自动保存失败: ${String(e)}`, "error");
      set({ recoveryInfo: null });
    }
  },

  async discardAutosave() {
    if (isTauriRuntime()) {
      await api.discardAutosave().catch(() => undefined);
    }
    set({ recoveryInfo: null });
  },

  async autosaveNow() {
    if (!isTauriRuntime() || !get().dirty) return;
    await api.autosaveProject().catch(() => undefined);
  },

  openRelinkModal() {
    set({ relinkModalOpen: true });
  },

  closeRelinkModal() {
    set({ relinkModalOpen: false });
  },

  openHelpModal() {
    set({ helpModalOpen: true });
  },

  closeHelpModal() {
    set({ helpModalOpen: false });
  },

  toggleHelpModal() {
    set((s) => ({ helpModalOpen: !s.helpModalOpen }));
  },

  async relinkAssetDialog(assetId: string) {
    if (!isTauriRuntime()) return;
    const asset = get().project?.assets[assetId];
    if (!asset) return;
    try {
      const picked = await api.pickRelinkFile(asset.name);
      if (!picked) return;
      const res = await api.relinkAsset(assetId, picked);
      // Clear cached thumbnail/waveform for relinked assets so they reload cleanly
      loadingThumbs.delete(assetId);
      loadingWaveforms.delete(assetId);
      set((s) => {
        const nextThumbs = { ...s.thumbnails };
        const nextWaves = { ...s.waveforms };
        delete nextThumbs[assetId];
        delete nextWaves[assetId];
        return { thumbnails: nextThumbs, waveforms: nextWaves };
      });
      get().applySnapshot(res.snapshot);
      if (res.snapshot.missingAssetIds.length === 0) {
        set({ relinkModalOpen: false });
      }
      get().showToast(
        res.relinkedCount > 1
          ? `已重连 ${res.relinkedCount} 个同目录缺失素材`
          : `已重连素材：${asset.name}`,
        "success"
      );
    } catch (e) {
      get().showToast(`重连失败: ${String(e)}`, "error");
    }
  },

  async importMediaPaths(paths, dropTarget) {
    if (!isTauriRuntime()) {
      get().showToast("请通过 pnpm dev 启动桌面应用以导入本地媒体", "info");
      return;
    }
    if (paths.length === 0) return;
    try {
      const existingIds = new Set(Object.keys(get().project?.assets ?? {}));
      const snap = await api.importMediaFiles(paths);
      get().applySnapshot(snap);

      const newlyAdded = Object.values(snap.project.assets).filter(
        (a) => !existingIds.has(a.id)
      );
      if (dropTarget && newlyAdded.length > 0) {
        let cursor = Math.max(0, Math.round(dropTarget.startUs));
        for (const asset of newlyAdded) {
          await get().dispatchEdit({
            type: "addClipFromAsset",
            assetId: asset.id,
            trackId: dropTarget.trackId ?? null,
            timelineStartUs: cursor,
          });
          cursor += Math.max(asset.durationUs || 5_000_000, 100_000);
        }
        get().showToast(`已导入并落轨 ${newlyAdded.length} 个素材`, "success");
      } else {
        get().showToast(`已导入 ${paths.length} 个素材`, "success");
      }
    } catch (e) {
      get().showToast(`导入素材失败: ${String(e)}`, "error");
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
      await get().importMediaPaths(paths);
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
    const { project, playheadUs } = get();
    if (!project) return;
    const target = findClipUnderPlayhead(project, playheadUs, get().getSelectedClip());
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

  async splitAllAtPlayhead() {
    const { playheadUs } = get();
    const ok = await get().dispatchEdit({
      type: "splitAllAtTime",
      splitTimeUs: Math.round(playheadUs),
    });
    if (ok) {
      get().showToast("已全轨分割当前播放头处所有片段 (⇧B)", "success");
    }
  },

  async rippleTrimHead() {
    const { project, playheadUs } = get();
    if (!project) return;
    const target = findClipUnderPlayhead(project, playheadUs, get().getSelectedClip());
    if (!target) {
      get().showToast("请将播放头置于片段内部以执行波纹削头 (Q)", "info");
      return;
    }
    const ok = await get().dispatchEdit({
      type: "rippleTrimHead",
      clipId: target.id,
      playheadUs: Math.round(playheadUs),
    });
    if (ok) {
      get().setPlayhead(target.timelineStartUs);
      get().showToast("已波纹削头并自动合拢 (Q)", "success");
    }
  },

  async rippleTrimTail() {
    const { project, playheadUs } = get();
    if (!project) return;
    const target = findClipUnderPlayhead(project, playheadUs, get().getSelectedClip());
    if (!target) {
      get().showToast("请将播放头置于片段内部以执行波纹去尾 (W)", "info");
      return;
    }
    const ok = await get().dispatchEdit({
      type: "rippleTrimTail",
      clipId: target.id,
      playheadUs: Math.round(playheadUs),
    });
    if (ok) {
      get().showToast("已波纹去尾并自动合拢 (W)", "success");
    }
  },

  async freezeFrameAtPlayhead() {
    const { project, playheadUs } = get();
    if (!project) return;
    const sel = get().getSelectedClip();
    let target: Clip | null = null;
    if (sel && (sel.kind === "video" || sel.kind === "image")) {
      target = sel;
    } else {
      for (const track of project.timeline.tracks) {
        if (track.locked || track.kind !== "video") continue;
        const found = track.clips.find(
          (c) => playheadUs >= c.timelineStartUs && playheadUs <= c.timelineStartUs + c.durationUs
        );
        if (found) {
          target = found;
          break;
        }
      }
    }
    if (!target) {
      get().showToast("请选中或在视频片段上方放置播放头以插入定格帧", "info");
      return;
    }
    const ok = await get().dispatchEdit({
      type: "freezeFrame",
      clipId: target.id,
      freezeTimeUs: Math.round(playheadUs),
      durationUs: 2_000_000,
    });
    if (ok) {
      get().showToast("已插入 2.0s 定格帧（可拖动边缘调整时长）", "success");
    }
  },

  async toggleReverseSelected() {
    const clip = get().getSelectedClip();
    if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) {
      get().showToast("请先选中一个视频或音频片段", "info");
      return;
    }
    const next = !clip.reversed;
    const ok = await get().dispatchEdit({
      type: "setClipReversed",
      clipId: clip.id,
      reversed: next,
    });
    if (ok) {
      get().showToast(next ? "已开启倒放（含音频倒放）" : "已恢复正向播放", "success");
    }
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
    const ids = get().selectedClipIds;
    if (ids.length === 0) return;
    const ok =
      ids.length === 1
        ? await get().dispatchEdit({ type: "deleteClip", clipId: ids[0], ripple })
        : await get().dispatchEdit({ type: "deleteClips", clipIds: ids, ripple });
    if (ok) {
      set({ selectedClipId: null, selectedClipIds: [], selectedKeyframe: null });
    }
  },

  copySelectedClips() {
    const clips = get().getSelectedClips();
    if (clips.length === 0) {
      get().showToast("请先选中至少一个片段再复制", "info");
      return;
    }
    set({ clipboardClips: clips.map((c) => structuredClone(c)) });
    get().showToast(`已复制 ${clips.length} 个片段 (⌘C)`, "info");
  },

  async pasteClipsAtPlayhead() {
    const clips = get().clipboardClips;
    if (clips.length === 0) {
      get().showToast("剪贴板为空，请先 ⌘C 复制片段", "info");
      return;
    }
    const ok = await get().dispatchEdit({
      type: "pasteClips",
      clips,
      targetStartUs: Math.round(get().playheadUs),
    });
    if (ok) {
      get().showToast(`已在播放头粘贴 ${clips.length} 个片段 (⌘V)`, "success");
    }
  },

  async duplicateSelectedClips() {
    const clips = get().getSelectedClips();
    if (clips.length === 0) return;
    const maxEnd = Math.max(...clips.map((c) => c.timelineStartUs + c.durationUs));
    const ok = await get().dispatchEdit({
      type: "pasteClips",
      clips: clips.map((c) => structuredClone(c)),
      targetStartUs: maxEnd,
    });
    if (ok) {
      get().showToast(`已复刻 ${clips.length} 个片段 (⌘D)`, "success");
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

  async addAssetToTimeline(assetId, startUs, trackId = null) {
    const targetStart = startUs ?? get().playheadUs;
    const ok = await get().dispatchEdit({
      type: "addClipFromAsset",
      assetId,
      trackId,
      timelineStartUs: Math.max(0, Math.round(targetStart)),
    });
    if (ok) {
      get().showToast("已添加到时间轴", "success");
    }
  },

  async addTextClipAtPlayhead(preset, startUs, trackId = null) {
    const text: TextContent = {
      text: "双击画面或在右侧编辑字幕",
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
      trackId,
      timelineStartUs: Math.max(0, Math.round(startUs ?? get().playheadUs)),
      durationUs: 4_000_000,
      text,
    });
  },

  selectClip(clipId, trackId = null) {
    set({
      selectedClipId: clipId,
      selectedClipIds: clipId ? [clipId] : [],
      selectedTrackId: trackId,
      selectedKeyframe: null,
      selectedMarkerId: null,
    });
  },

  selectClips(clipIds, primaryTrackId = null) {
    const unique = Array.from(new Set(clipIds));
    set({
      selectedClipIds: unique,
      selectedClipId: unique.length > 0 ? unique[unique.length - 1] : null,
      selectedTrackId: primaryTrackId,
      selectedKeyframe: null,
      selectedMarkerId: null,
    });
  },

  toggleClipSelection(clipId, trackId = null) {
    const cur = get().selectedClipIds;
    const exists = cur.includes(clipId);
    const next = exists ? cur.filter((id) => id !== clipId) : [...cur, clipId];
    set({
      selectedClipIds: next,
      selectedClipId: next.length > 0 ? next[next.length - 1] : null,
      selectedTrackId: trackId,
      selectedKeyframe: null,
      selectedMarkerId: null,
    });
  },

  startInternalDrag(payload, clientX, clientY) {
    set({ activeDrag: { payload, clientX, clientY } });
  },

  updateInternalDrag(clientX, clientY) {
    const cur = get().activeDrag;
    if (!cur) return;
    set({ activeDrag: { ...cur, clientX, clientY } });
  },

  endInternalDrag() {
    set({ activeDrag: null });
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

  getSelectedClips() {
    const { project, selectedClipIds } = get();
    if (!project || selectedClipIds.length === 0) return [];
    const setIds = new Set(selectedClipIds);
    const out: Clip[] = [];
    for (const t of project.timeline.tracks) {
      for (const c of t.clips) {
        if (setIds.has(c.id)) out.push(c);
      }
    }
    return out;
  },
}));
