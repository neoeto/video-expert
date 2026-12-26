import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Upload } from "lucide-react";
import { isTauriRuntime } from "./api/bridge";
import { ExportModal } from "./components/Export/ExportModal";
import { HelpModal } from "./components/Help/HelpModal";
import { InspectorPanel } from "./components/Inspector/InspectorPanel";
import { MediaBin } from "./components/MediaBin/MediaBin";
import { PreviewMonitor } from "./components/Preview/PreviewMonitor";
import { ProjectModals } from "./components/Project/ProjectModals";
import { TimelineCanvas } from "./components/Timeline/TimelineCanvas";
import { TopBar } from "./components/TopBar/TopBar";
import { useEditorStore } from "./store/editorStore";
import type { TimeUs } from "./types/editor";

export function App() {
  const init = useEditorStore((s) => s.init);
  const toast = useEditorStore((s) => s.toast);
  const activeDrag = useEditorStore((s) => s.activeDrag);
  const [osDropOverlay, setOsDropOverlay] = useState<{
    active: boolean;
    overTimeline: boolean;
  }>({ active: false, overTimeline: false });

  useEffect(() => {
    void init();
  }, [init]);

  // Periodic background autosave every 20s when dirty
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = window.setInterval(() => {
      void useEditorStore.getState().autosaveNow();
    }, 20_000);
    return () => window.clearInterval(timer);
  }, []);

  // Warn on page/window unload if there are unsaved edits
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (useEditorStore.getState().dirty) {
        void useEditorStore.getState().autosaveNow();
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // Native OS file drag-and-drop into MediaBin or directly onto TimelineCanvas
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;

    const resolveDrop = (physX: number, physY: number) => {
      const dpr = window.devicePixelRatio || 1;
      const win = window as unknown as {
        __veResolveTimelineDrop?: (
          clientX: number,
          clientY: number
        ) => { startUs: TimeUs; trackId: string | null } | null;
      };
      // Try logical coordinates first (macOS reports logical points), fallback to /dpr (Windows physical px)
      return (
        win.__veResolveTimelineDrop?.(physX, physY) ??
        win.__veResolveTimelineDrop?.(physX / dpr, physY / dpr) ??
        null
      );
    };

    void getCurrentWindow()
      .onDragDropEvent((event) => {
        if (disposed) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          const hit = resolveDrop(payload.position.x, payload.position.y);
          setOsDropOverlay({ active: true, overTimeline: Boolean(hit) });
        } else if (payload.type === "leave") {
          setOsDropOverlay({ active: false, overTimeline: false });
        } else if (payload.type === "drop") {
          setOsDropOverlay({ active: false, overTimeline: false });
          if (payload.paths.length > 0) {
            const hit = resolveDrop(payload.position.x, payload.position.y);
            void useEditorStore
              .getState()
              .importMediaPaths(payload.paths, hit ?? undefined);
          }
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // ignore if unavailable outside Tauri window
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Global CapCut-style NLE keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const store = useEditorStore.getState();
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (e.code === "Space") {
        e.preventDefault();
        void store.togglePlay();
      } else if (mod && key === "s") {
        e.preventDefault();
        void store.saveProject(e.shiftKey);
      } else if (mod && key === "z" && !e.shiftKey) {
        e.preventDefault();
        void store.undo();
      } else if (mod && ((key === "z" && e.shiftKey) || key === "y")) {
        e.preventDefault();
        void store.redo();
      } else if (mod && key === "c") {
        if (store.selectedClipIds.length > 0) {
          e.preventDefault();
          store.copySelectedClips();
        }
      } else if (mod && key === "v") {
        if (store.clipboardClips.length > 0) {
          e.preventDefault();
          void store.pasteClipsAtPlayhead();
        }
      } else if (mod && key === "d") {
        if (store.selectedClipIds.length > 0) {
          e.preventDefault();
          void store.duplicateSelectedClips();
        }
      } else if (key === "b" && e.shiftKey) {
        e.preventDefault();
        void store.splitAllAtPlayhead();
      } else if (key === "b") {
        e.preventDefault();
        void store.splitAtPlayhead();
      } else if (key === "q" && !mod) {
        e.preventDefault();
        void store.rippleTrimHead();
      } else if (key === "w" && !mod) {
        e.preventDefault();
        void store.rippleTrimTail();
      } else if (key === "m" && !mod) {
        e.preventDefault();
        void store.addMarkerAtPlayhead();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        if (
          store.selectedClipIds.length > 0 ||
          store.selectedKeyframe ||
          store.selectedMarkerId
        ) {
          e.preventDefault();
          void store.deleteSelected(e.shiftKey);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        store.stepFrame(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        store.stepFrame(1);
      } else if (e.key === "?" || e.key === "F1") {
        e.preventDefault();
        store.toggleHelpModal();
      } else if (key === "n" && !mod) {
        e.preventDefault();
        store.toggleSnap();
      } else if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        store.setZoom(store.zoomPxPerSec * 1.25);
      } else if (mod && e.key === "-") {
        e.preventDefault();
        store.setZoom(store.zoomPxPerSec * 0.8);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-studio-bg text-studio-text overflow-hidden relative">
      <TopBar />

      {/* Upper 3-pane workspace: MediaBin | PreviewMonitor | Inspector */}
      <main className="flex-1 min-h-0 flex overflow-hidden">
        <MediaBin />
        <PreviewMonitor />
        <InspectorPanel />
      </main>

      {/* Bottom full-width multi-track Canvas timeline */}
      <TimelineCanvas />

      <ExportModal />
      <ProjectModals />
      <HelpModal />

      {/* Floating Internal Drag Ghost Pill */}
      {activeDrag && (
        <div
          style={{
            left: activeDrag.clientX + 14,
            top: activeDrag.clientY + 14,
          }}
          className="fixed z-50 pointer-events-none px-3 py-1.5 rounded-lg bg-[#0F1117]/95 border border-[#00D1FF] shadow-2xl text-xs font-medium text-[#E0F7FF] flex items-center gap-1.5"
        >
          <span className="w-2 h-2 rounded-full bg-[#00D1FF]" />
          {activeDrag.payload.label}
        </div>
      )}

      {/* OS File Drag & Drop Overlay */}
      {osDropOverlay.active && (
        <div className="fixed inset-0 z-40 pointer-events-none bg-[#00D1FF]/10 border-2 border-dashed border-[#00D1FF] flex items-center justify-center backdrop-blur-[1px]">
          <div className="px-6 py-4 rounded-xl bg-studio-panel/95 border border-[#00D1FF]/60 shadow-2xl flex items-center gap-3">
            <Upload className="w-5 h-5 text-[#00D1FF]" />
            <div className="text-sm font-semibold text-studio-text">
              {osDropOverlay.overTimeline
                ? "释放文件：导入素材并直接落轨到时间轴"
                : "释放文件：导入到媒体素材库"}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded-lg text-xs font-medium shadow-xl border backdrop-blur-md transition ${
            toast.kind === "error"
              ? "bg-rose-950/90 border-rose-500/50 text-rose-200"
              : toast.kind === "success"
                ? "bg-emerald-950/90 border-emerald-500/50 text-emerald-200"
                : "bg-studio-elevated/95 border-studio-border text-studio-text"
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}

export default App;
