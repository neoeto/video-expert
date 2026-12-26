import { useEffect } from "react";
import { ExportModal } from "./components/Export/ExportModal";
import { InspectorPanel } from "./components/Inspector/InspectorPanel";
import { MediaBin } from "./components/MediaBin/MediaBin";
import { PreviewMonitor } from "./components/Preview/PreviewMonitor";
import { TimelineCanvas } from "./components/Timeline/TimelineCanvas";
import { TopBar } from "./components/TopBar/TopBar";
import { useEditorStore } from "./store/editorStore";

export function App() {
  const init = useEditorStore((s) => s.init);
  const toast = useEditorStore((s) => s.toast);

  useEffect(() => {
    void init();
  }, [init]);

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

      if (e.code === "Space") {
        e.preventDefault();
        void store.togglePlay();
      } else if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        void store.undo();
      } else if (mod && ((e.key.toLowerCase() === "z" && e.shiftKey) || e.key.toLowerCase() === "y")) {
        e.preventDefault();
        void store.redo();
      } else if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        void store.splitAtPlayhead();
      } else if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        void store.addMarkerAtPlayhead();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        if (store.selectedClipId || store.selectedKeyframe || store.selectedMarkerId) {
          e.preventDefault();
          void store.deleteSelected(e.shiftKey);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        store.stepFrame(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        store.stepFrame(1);
      } else if (e.key.toLowerCase() === "n") {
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
    <div className="h-screen w-screen flex flex-col bg-studio-bg text-studio-text overflow-hidden">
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
