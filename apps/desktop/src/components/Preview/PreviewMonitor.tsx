import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  SkipBack,
} from "lucide-react";
import { api, isTauriRuntime } from "../../api/bridge";
import { useEditorStore } from "../../store/editorStore";
import { formatTimecode } from "../../utils/timecode";

const ASPECT_PRESETS = [
  { label: "16:9", width: 1920, height: 1080 },
  { label: "9:16", width: 1080, height: 1920 },
  { label: "1:1", width: 1080, height: 1080 },
];

export function PreviewMonitor() {
  const project = useEditorStore((s) => s.project);
  const playheadUs = useEditorStore((s) => s.playheadUs);
  const durationUs = useEditorStore((s) => s.durationUs);
  const playing = useEditorStore((s) => s.playing);
  const renderRevision = useEditorStore((s) => s.renderRevision);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const getSelectedClip = useEditorStore((s) => s.getSelectedClip);
  const togglePlay = useEditorStore((s) => s.togglePlay);
  const setPlayhead = useEditorStore((s) => s.setPlayhead);
  const setPlaying = useEditorStore((s) => s.setPlaying);
  const stepFrame = useEditorStore((s) => s.stepFrame);
  const dispatchEdit = useEditorStore((s) => s.dispatchEdit);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inFlightRef = useRef(false);
  const pendingTimeRef = useRef<number | null>(null);
  const [renderMs, setRenderMs] = useState<number>(0);

  const settings = project?.settings ?? {
    width: 1920,
    height: 1080,
    fps: { num: 30, den: 1 },
    sampleRate: 48000,
    backgroundRgba: [0, 0, 0, 1] as [number, number, number, number],
  };

  // Compute preview render dimensions preserving project aspect ratio (max 960px longest side)
  const previewScale = Math.min(1, 960 / Math.max(settings.width, settings.height));
  const previewW = Math.max(64, Math.round((settings.width * previewScale) / 2) * 2);
  const previewH = Math.max(64, Math.round((settings.height * previewScale) / 2) * 2);

  const renderFrameAt = useCallback(
    async (timeUs: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (!isTauriRuntime()) {
        // Clean studio placeholder when running in standalone browser dev preview
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        if (canvas.width !== previewW || canvas.height !== previewH) {
          canvas.width = previewW;
          canvas.height = previewH;
        }
        ctx.fillStyle = "#08090C";
        ctx.fillRect(0, 0, previewW, previewH);
        ctx.strokeStyle = "#1E2433";
        ctx.strokeRect(1, 1, previewW - 2, previewH - 2);
        ctx.fillStyle = "#64748B";
        ctx.font = "600 18px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("VideoExpert wgpu GPU Preview", previewW / 2, previewH / 2 - 8);
        ctx.font = "13px monospace";
        ctx.fillText(
          formatTimecode(timeUs, settings.fps),
          previewW / 2,
          previewH / 2 + 18
        );
        return;
      }

      if (inFlightRef.current) {
        pendingTimeRef.current = timeUs;
        return;
      }
      inFlightRef.current = true;
      const t0 = performance.now();
      try {
        const frame = await api.renderPreviewFrame(timeUs, previewW, previewH);
        const ctx = canvas.getContext("2d");
        if (ctx) {
          if (canvas.width !== frame.width || canvas.height !== frame.height) {
            canvas.width = frame.width;
            canvas.height = frame.height;
          }
          const copy = new Uint8ClampedArray(frame.rgba);
          const imgData = new ImageData(copy, frame.width, frame.height);
          ctx.putImageData(imgData, 0, 0);
        }
        setRenderMs(Math.round(performance.now() - t0));
      } catch {
        // Ignore transient decode errors during rapid scrubbing
      } finally {
        inFlightRef.current = false;
        if (pendingTimeRef.current !== null) {
          const next = pendingTimeRef.current;
          pendingTimeRef.current = null;
          void renderFrameAt(next);
        }
      }
    },
    [previewW, previewH, settings.fps]
  );

  // Trigger render on scrub or edit revision
  useEffect(() => {
    void renderFrameAt(playheadUs);
  }, [playheadUs, renderRevision, renderFrameAt]);

  // Real-time playback loop synced to Rust AudioClock
  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let active = true;

    const tick = async () => {
      if (!active) return;
      if (isTauriRuntime()) {
        const opId = useEditorStore.getState().playbackOpId;
        try {
          const status = await api.getPlaybackStatus();
          const cur = useEditorStore.getState();
          if (!active || !cur.playing || cur.playbackOpId !== opId) return;
          useEditorStore.setState({ playheadUs: status.timeUs });
          void renderFrameAt(status.timeUs);
          if (!status.playing) {
            setPlaying(false);
            return;
          }
        } catch {
          setPlaying(false);
          return;
        }
      }
      rafId = requestAnimationFrame(() => {
        void tick();
      });
    };

    rafId = requestAnimationFrame(() => {
      void tick();
    });
    return () => {
      active = false;
      cancelAnimationFrame(rafId);
    };
  }, [playing, renderFrameAt, setPlaying]);

  // Direct canvas drag to reposition selected visual clip transform.x / transform.y
  const dragRef = useRef<{
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    clipId: string;
    coalesceKey: string;
  } | null>(null);

  const onCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const clip = getSelectedClip();
    if (!clip || clip.kind === "audio") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: clip.transform.x,
      origY: clip.transform.y,
      clipId: clip.id,
      coalesceKey: `preview-drag:${clip.id}:${Date.now()}`,
    };
  };

  const onCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas) return;
    const clip = getSelectedClip();
    if (!clip || clip.id !== drag.clipId) return;

    const rect = canvas.getBoundingClientRect();
    const dx = ((e.clientX - drag.startClientX) / Math.max(1, rect.width)) * 2;
    const dy = ((e.clientY - drag.startClientY) / Math.max(1, rect.height)) * 2;
    void dispatchEdit(
      {
        type: "updateClipTransform",
        clipId: clip.id,
        transform: {
          ...clip.transform,
          x: Number((drag.origX + dx).toFixed(3)),
          y: Number((drag.origY + dy).toFixed(3)),
        },
      },
      { quiet: true, coalesceKey: drag.coalesceKey }
    );
  };

  const onCanvasPointerUp = () => {
    dragRef.current = null;
  };

  const selectedClip = getSelectedClip();
  const canDragSelected = Boolean(selectedClip && selectedClip.kind !== "audio" && selectedClipId);

  return (
    <section className="flex-1 min-w-0 bg-studio-bg flex flex-col overflow-hidden">
      {/* Monitor Header */}
      <div className="h-9 px-4 border-b border-studio-border/60 flex items-center justify-between text-[11px] text-studio-muted shrink-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-studio-text">播放器</span>
          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-studio-elevated">
            GPU {renderMs}ms
          </span>
          {canDragSelected && (
            <span className="text-[10px] text-[#00D1FF]/80">
              可直接在画面拖拽调整位置
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {ASPECT_PRESETS.map((preset) => {
            const active =
              settings.width === preset.width && settings.height === preset.height;
            return (
              <button
                key={preset.label}
                onClick={() =>
                  void dispatchEdit({
                    type: "updateProjectSettings",
                    settings: {
                      ...settings,
                      width: preset.width,
                      height: preset.height,
                    },
                  })
                }
                className={`px-2 py-0.5 rounded text-[10px] font-mono transition ${
                  active
                    ? "bg-[#00D1FF]/20 text-[#00D1FF] border border-[#00D1FF]/40"
                    : "text-studio-muted hover:text-studio-text hover:bg-studio-elevated"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Video Canvas Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-4 relative overflow-hidden">
        <div className="relative max-w-full max-h-full flex items-center justify-center shadow-2xl shadow-black/70 rounded overflow-hidden ring-1 ring-studio-border">
          <canvas
            ref={canvasRef}
            width={previewW}
            height={previewH}
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={onCanvasPointerUp}
            className={`max-w-full max-h-full object-contain bg-black ${
              canDragSelected ? "cursor-move" : "cursor-default"
            }`}
            style={{
              aspectRatio: `${settings.width} / ${settings.height}`,
              maxHeight: "calc(100vh - 430px)",
            }}
          />
        </div>
      </div>

      {/* Transport Controls */}
      <div className="h-11 px-4 border-t border-studio-border bg-studio-panel/80 flex items-center justify-between shrink-0">
        <div className="font-mono text-xs flex items-center gap-1.5">
          <span className="text-[#00D1FF] font-semibold">
            {formatTimecode(playheadUs, settings.fps)}
          </span>
          <span className="text-studio-muted">/</span>
          <span className="text-studio-muted">
            {formatTimecode(durationUs, settings.fps)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setPlayhead(0)}
            className="p-1.5 rounded hover:bg-studio-elevated text-studio-muted hover:text-studio-text transition"
            title="回到开头"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            onClick={() => stepFrame(-1)}
            className="p-1.5 rounded hover:bg-studio-elevated text-studio-muted hover:text-studio-text transition"
            title="上一帧 (←)"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={() => void togglePlay()}
            className="w-8 h-8 rounded-full bg-[#00D1FF] text-[#081018] hover:bg-[#33DBFF] flex items-center justify-center shadow-md shadow-cyan-500/20 transition"
            title="播放 / 暂停 (Space)"
          >
            {playing ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>
          <button
            onClick={() => stepFrame(1)}
            className="p-1.5 rounded hover:bg-studio-elevated text-studio-muted hover:text-studio-text transition"
            title="下一帧 (→)"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="text-[11px] text-studio-muted font-mono">
          {previewW}×{previewH} 实时渲染
        </div>
      </div>
    </section>
  );
}
