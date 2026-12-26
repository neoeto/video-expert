import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Frame,
  Pause,
  Play,
  RotateCw,
  SkipBack,
} from "lucide-react";
import { api, isTauriRuntime } from "../../api/bridge";
import { useEditorStore } from "../../store/editorStore";
import type { Keyframe, TimeUs } from "../../types/editor";
import { formatTimecode } from "../../utils/timecode";

const ASPECT_PRESETS = [
  { label: "16:9", width: 1920, height: 1080 },
  { label: "9:16", width: 1080, height: 1920 },
  { label: "1:1", width: 1080, height: 1080 },
];

function evalKf(keyframes: Keyframe[] | undefined, localUs: TimeUs, fallback: number): number {
  if (!keyframes || keyframes.length === 0) return fallback;
  if (localUs <= keyframes[0].timeOffsetUs) return keyframes[0].value;
  const last = keyframes[keyframes.length - 1];
  if (localUs >= last.timeOffsetUs) return last.value;
  for (let i = 0; i < keyframes.length - 1; i++) {
    const a = keyframes[i];
    const b = keyframes[i + 1];
    if (localUs >= a.timeOffsetUs && localUs <= b.timeOffsetUs) {
      if (a.easing === "hold" || b.timeOffsetUs === a.timeOffsetUs) return a.value;
      const t = (localUs - a.timeOffsetUs) / (b.timeOffsetUs - a.timeOffsetUs);
      let e = t;
      if (a.easing === "easeIn") e = t * t;
      else if (a.easing === "easeOut") e = 1 - (1 - t) * (1 - t);
      else if (a.easing === "easeInOut") e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      return a.value + (b.value - a.value) * e;
    }
  }
  return fallback;
}

type GizmoHandle =
  | "move"
  | "nw"
  | "ne"
  | "sw"
  | "se"
  | "n"
  | "s"
  | "e"
  | "w"
  | "rotate";

interface GizmoDragState {
  handle: GizmoHandle;
  clipId: string;
  coalesceKey: string;
  startClientX: number;
  startClientY: number;
  origX: number;
  origY: number;
  origScaleX: number;
  origScaleY: number;
  origRotDeg: number;
  centerClientX: number;
  centerClientY: number;
  startDist: number;
  startAngleRad: number;
  fitW: number;
  fitH: number;
}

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
  const gizmoDragRef = useRef<GizmoDragState | null>(null);

  const [renderMs, setRenderMs] = useState<number>(0);
  const [displaySize, setDisplaySize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 360,
  });
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [snapGuides, setSnapGuides] = useState<{ x: boolean; y: boolean }>({
    x: false,
    y: false,
  });
  const [liveHud, setLiveHud] = useState<string | null>(null);
  const [inlineEditingTextClipId, setInlineEditingTextClipId] = useState<string | null>(
    null
  );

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

  // Measure displayed canvas CSS size so Transform Gizmo aligns pixel-perfectly
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setDisplaySize({ width: rect.width, height: rect.height });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [settings.width, settings.height]);

  // Close inline text editing if selection changes
  useEffect(() => {
    if (inlineEditingTextClipId && inlineEditingTextClipId !== selectedClipId) {
      setInlineEditingTextClipId(null);
    }
  }, [selectedClipId, inlineEditingTextClipId]);

  const renderFrameAt = useCallback(
    async (timeUs: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (!isTauriRuntime()) {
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

  const selectedClip = getSelectedClip();
  const isClipVisibleAtPlayhead = Boolean(
    selectedClip &&
      selectedClip.kind !== "audio" &&
      playheadUs >= selectedClip.timelineStartUs &&
      playheadUs <= selectedClip.timelineStartUs + selectedClip.durationUs
  );

  // Compute pixel-accurate gizmo box matching composite.wgsl aspect-contain + affine transform
  const gizmoGeometry = (() => {
    if (!selectedClip || !isClipVisibleAtPlayhead || playing) return null;
    const localUs = Math.max(0, playheadUs - selectedClip.timelineStartUs);
    const tx = evalKf(selectedClip.keyframes["transform.x"], localUs, selectedClip.transform.x);
    const ty = evalKf(selectedClip.keyframes["transform.y"], localUs, selectedClip.transform.y);
    const sx = evalKf(
      selectedClip.keyframes["transform.scaleX"],
      localUs,
      selectedClip.transform.scaleX
    );
    const sy = evalKf(
      selectedClip.keyframes["transform.scaleY"],
      localUs,
      selectedClip.transform.scaleY
    );
    const rotDeg = evalKf(
      selectedClip.keyframes["transform.rotationDeg"],
      localUs,
      selectedClip.transform.rotationDeg
    );

    const cw = Math.max(1, displaySize.width);
    const ch = Math.max(1, displaySize.height);
    const canvasAspect = cw / ch;

    const asset = selectedClip.assetId ? project?.assets[selectedClip.assetId] : null;
    const srcAspect =
      selectedClip.kind === "text" || !asset || asset.width <= 0 || asset.height <= 0
        ? canvasAspect
        : asset.width / asset.height;

    let fitW = cw;
    let fitH = ch;
    if (srcAspect > canvasAspect) {
      fitH = cw / srcAspect;
    } else {
      fitW = ch * srcAspect;
    }
    // For text clips, keep the gizmo compact around center so it's easy to grab and resize
    if (selectedClip.kind === "text") {
      fitW = cw * 0.68;
      fitH = ch * 0.24;
    }

    const boxW = Math.max(24, fitW * Math.abs(sx));
    const boxH = Math.max(20, fitH * Math.abs(sy));
    const centerX = cw * 0.5 + tx * cw * 0.5;
    const centerY = ch * 0.5 + ty * ch * 0.5;

    return {
      tx,
      ty,
      sx,
      sy,
      rotDeg,
      fitW,
      fitH,
      boxW,
      boxH,
      centerX,
      centerY,
      cropLeft: selectedClip.transform.cropLeft ?? 0,
      cropRight: selectedClip.transform.cropRight ?? 0,
      cropTop: selectedClip.transform.cropTop ?? 0,
      cropBottom: selectedClip.transform.cropBottom ?? 0,
    };
  })();

  const beginGizmoDrag = (handle: GizmoHandle, e: React.PointerEvent) => {
    e.stopPropagation();
    const clip = getSelectedClip();
    const canvas = canvasRef.current;
    if (!clip || !canvas || !gizmoGeometry) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    const rect = canvas.getBoundingClientRect();
    const centerClientX = rect.left + gizmoGeometry.centerX;
    const centerClientY = rect.top + gizmoGeometry.centerY;
    const dx = e.clientX - centerClientX;
    const dy = e.clientY - centerClientY;

    gizmoDragRef.current = {
      handle,
      clipId: clip.id,
      coalesceKey: `gizmo-${handle}:${clip.id}:${Date.now()}`,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: gizmoGeometry.tx,
      origY: gizmoGeometry.ty,
      origScaleX: gizmoGeometry.sx,
      origScaleY: gizmoGeometry.sy,
      origRotDeg: gizmoGeometry.rotDeg,
      centerClientX,
      centerClientY,
      startDist: Math.max(8, Math.hypot(dx, dy)),
      startAngleRad: Math.atan2(dy, dx),
      fitW: gizmoGeometry.fitW,
      fitH: gizmoGeometry.fitH,
    };
  };

  const onGizmoPointerMove = (e: React.PointerEvent) => {
    const drag = gizmoDragRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas) return;
    const clip = getSelectedClip();
    if (!clip || clip.id !== drag.clipId) return;

    const rect = canvas.getBoundingClientRect();
    const cw = Math.max(1, rect.width);
    const ch = Math.max(1, rect.height);

    let nextTransform = { ...clip.transform };

    if (drag.handle === "move") {
      const dx = ((e.clientX - drag.startClientX) / cw) * 2;
      const dy = ((e.clientY - drag.startClientY) / ch) * 2;
      let nx = drag.origX + dx;
      let ny = drag.origY + dy;
      const snapX = Math.abs(nx) < 0.025;
      const snapY = Math.abs(ny) < 0.025;
      if (snapX) nx = 0;
      if (snapY) ny = 0;
      setSnapGuides({ x: snapX, y: snapY });
      setLiveHud(`X ${nx.toFixed(2)}  Y ${ny.toFixed(2)}`);
      nextTransform.x = Number(nx.toFixed(3));
      nextTransform.y = Number(ny.toFixed(3));
    } else if (drag.handle === "rotate") {
      const curAngle = Math.atan2(
        e.clientY - drag.centerClientY,
        e.clientX - drag.centerClientX
      );
      let deltaDeg = ((curAngle - drag.startAngleRad) * 180) / Math.PI;
      let nextRot = drag.origRotDeg + deltaDeg;
      if (e.shiftKey) {
        nextRot = Math.round(nextRot / 15) * 15;
      }
      // Normalize to [-180, 180]
      while (nextRot > 180) nextRot -= 360;
      while (nextRot < -180) nextRot += 360;
      nextTransform.rotationDeg = Math.round(nextRot);
      setLiveHud(`${nextTransform.rotationDeg}°`);
    } else if (
      drag.handle === "nw" ||
      drag.handle === "ne" ||
      drag.handle === "sw" ||
      drag.handle === "se"
    ) {
      if (e.shiftKey) {
        // Free non-uniform scale in clip local axes
        const rad = (-drag.origRotDeg * Math.PI) / 180;
        const dx = e.clientX - drag.centerClientX;
        const dy = e.clientY - drag.centerClientY;
        const localX = Math.abs(dx * Math.cos(rad) - dy * Math.sin(rad));
        const localY = Math.abs(dx * Math.sin(rad) + dy * Math.cos(rad));
        const sx = Math.max(0.08, Math.min(4.0, (localX * 2) / Math.max(10, drag.fitW)));
        const sy = Math.max(0.08, Math.min(4.0, (localY * 2) / Math.max(10, drag.fitH)));
        nextTransform.scaleX = Number(sx.toFixed(3));
        nextTransform.scaleY = Number(sy.toFixed(3));
        setLiveHud(`${(sx * 100).toFixed(0)}% × ${(sy * 100).toFixed(0)}%`);
      } else {
        // Proportional uniform scale
        const curDist = Math.max(
          4,
          Math.hypot(e.clientX - drag.centerClientX, e.clientY - drag.centerClientY)
        );
        const ratio = curDist / drag.startDist;
        const sx = Math.max(0.08, Math.min(4.0, drag.origScaleX * ratio));
        const sy = Math.max(0.08, Math.min(4.0, drag.origScaleY * ratio));
        nextTransform.scaleX = Number(sx.toFixed(3));
        nextTransform.scaleY = Number(sy.toFixed(3));
        setLiveHud(`${(sx * 100).toFixed(0)}%`);
      }
    } else {
      // Edge handles: n, s, e, w
      const rad = (-drag.origRotDeg * Math.PI) / 180;
      const dx = e.clientX - drag.centerClientX;
      const dy = e.clientY - drag.centerClientY;
      const localX = Math.abs(dx * Math.cos(rad) - dy * Math.sin(rad));
      const localY = Math.abs(dx * Math.sin(rad) + dy * Math.cos(rad));
      if (drag.handle === "e" || drag.handle === "w") {
        const sx = Math.max(0.08, Math.min(4.0, (localX * 2) / Math.max(10, drag.fitW)));
        nextTransform.scaleX = Number(sx.toFixed(3));
        setLiveHud(`宽 ${(sx * 100).toFixed(0)}%`);
      } else {
        const sy = Math.max(0.08, Math.min(4.0, (localY * 2) / Math.max(10, drag.fitH)));
        nextTransform.scaleY = Number(sy.toFixed(3));
        setLiveHud(`高 ${(sy * 100).toFixed(0)}%`);
      }
    }

    void dispatchEdit(
      {
        type: "updateClipTransform",
        clipId: clip.id,
        transform: nextTransform,
      },
      { quiet: true, coalesceKey: drag.coalesceKey }
    );
  };

  const endGizmoDrag = () => {
    gizmoDragRef.current = null;
    setSnapGuides({ x: false, y: false });
    setLiveHud(null);
  };

  return (
    <section className="flex-1 min-w-0 bg-studio-bg flex flex-col overflow-hidden">
      {/* Monitor Header */}
      <div className="h-9 px-4 border-b border-studio-border/60 flex items-center justify-between text-[11px] text-studio-muted shrink-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-studio-text">播放器</span>
          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-studio-elevated">
            GPU {renderMs}ms
          </span>
          {gizmoGeometry && (
            <span className="text-[10px] text-[#00D1FF]/85">
              {selectedClip?.kind === "text"
                ? "拖拽变换 · 双击直接编辑文字"
                : "拖拽移动/缩放/旋转 · Shift 自由拉伸"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setShowSafeZone((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10px] flex items-center gap-1 border transition ${
              showSafeZone
                ? "bg-[#00D1FF]/15 text-[#00D1FF] border-[#00D1FF]/40"
                : "border-transparent text-studio-muted hover:text-studio-text hover:bg-studio-elevated"
            }`}
            title="切换安全区参考线 (80% 字幕安全区 / 90% 画面安全区)"
          >
            <Frame className="w-3 h-3" />
            安全区
          </button>

          <div className="h-3.5 w-px bg-studio-border" />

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

      {/* Video Canvas Viewport + Interactive Transform Gizmo */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-4 relative overflow-hidden">
        <div className="relative max-w-full max-h-full flex items-center justify-center shadow-2xl shadow-black/70 rounded ring-1 ring-studio-border">
          <canvas
            ref={canvasRef}
            width={previewW}
            height={previewH}
            className="max-w-full max-h-full object-contain bg-black rounded block"
            style={{
              aspectRatio: `${settings.width} / ${settings.height}`,
              maxHeight: "calc(100vh - 430px)",
            }}
          />

          {/* Safe Zone & Center Snap Guides Overlay */}
          <div className="absolute inset-0 pointer-events-none overflow-hidden rounded">
            {showSafeZone && (
              <>
                <div
                  className="absolute border border-dashed border-white/25"
                  style={{ inset: "5%" }}
                />
                <div
                  className="absolute border border-dashed border-[#00D1FF]/35"
                  style={{ inset: "10%" }}
                />
              </>
            )}
            {snapGuides.x && (
              <div className="absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-px bg-[#00D1FF] shadow-[0_0_8px_#00D1FF]" />
            )}
            {snapGuides.y && (
              <div className="absolute left-0 right-0 top-1/2 -translate-y-1/2 h-px bg-[#00D1FF] shadow-[0_0_8px_#00D1FF]" />
            )}
          </div>

          {/* Interactive Transform Gizmo Bounding Box */}
          {gizmoGeometry && selectedClip && (
            <div
              className="absolute inset-0 pointer-events-none"
              onPointerMove={onGizmoPointerMove}
              onPointerUp={endGizmoDrag}
            >
              <div
                onPointerDown={(e) => beginGizmoDrag("move", e)}
                onDoubleClick={(e) => {
                  if (selectedClip.kind === "text") {
                    e.stopPropagation();
                    setInlineEditingTextClipId(selectedClip.id);
                  }
                }}
                style={{
                  position: "absolute",
                  left: gizmoGeometry.centerX,
                  top: gizmoGeometry.centerY,
                  width: gizmoGeometry.boxW,
                  height: gizmoGeometry.boxH,
                  transform: `translate(-50%, -50%) rotate(${gizmoGeometry.rotDeg}deg)`,
                }}
                className="pointer-events-auto border border-[#00D1FF] shadow-[0_0_0_1px_rgba(0,0,0,0.6)] cursor-move select-none"
              >
                {/* Crop inner preview frame */}
                {(gizmoGeometry.cropLeft > 0 ||
                  gizmoGeometry.cropRight > 0 ||
                  gizmoGeometry.cropTop > 0 ||
                  gizmoGeometry.cropBottom > 0) && (
                  <div
                    className="absolute border border-dashed border-amber-400/80 pointer-events-none"
                    style={{
                      left: `${gizmoGeometry.cropLeft * 100}%`,
                      right: `${gizmoGeometry.cropRight * 100}%`,
                      top: `${gizmoGeometry.cropTop * 100}%`,
                      bottom: `${gizmoGeometry.cropBottom * 100}%`,
                    }}
                  />
                )}

                {/* Corner Scale Handles */}
                {(
                  [
                    { id: "nw", pos: "-left-1.5 -top-1.5 cursor-nwse-resize" },
                    { id: "ne", pos: "-right-1.5 -top-1.5 cursor-nesw-resize" },
                    { id: "sw", pos: "-left-1.5 -bottom-1.5 cursor-nesw-resize" },
                    { id: "se", pos: "-right-1.5 -bottom-1.5 cursor-nwse-resize" },
                  ] as Array<{ id: GizmoHandle; pos: string }>
                ).map((h) => (
                  <div
                    key={h.id}
                    onPointerDown={(e) => beginGizmoDrag(h.id, e)}
                    className={`absolute w-3 h-3 rounded-sm bg-white border-2 border-[#00D1FF] shadow ${h.pos}`}
                  />
                ))}

                {/* Edge Stretch Handles */}
                {(
                  [
                    { id: "n", pos: "left-1/2 -top-1 -translate-x-1/2 w-4 h-2 cursor-ns-resize" },
                    { id: "s", pos: "left-1/2 -bottom-1 -translate-x-1/2 w-4 h-2 cursor-ns-resize" },
                    { id: "w", pos: "top-1/2 -left-1 -translate-y-1/2 w-2 h-4 cursor-ew-resize" },
                    { id: "e", pos: "top-1/2 -right-1 -translate-y-1/2 w-2 h-4 cursor-ew-resize" },
                  ] as Array<{ id: GizmoHandle; pos: string }>
                ).map((h) => (
                  <div
                    key={h.id}
                    onPointerDown={(e) => beginGizmoDrag(h.id, e)}
                    className={`absolute rounded-full bg-[#00D1FF] border border-[#081018] ${h.pos}`}
                  />
                ))}

                {/* Top Rotation Stem & Handle */}
                <div className="absolute left-1/2 -top-7 -translate-x-1/2 flex flex-col items-center pointer-events-none">
                  <div
                    onPointerDown={(e) => beginGizmoDrag("rotate", e)}
                    className="pointer-events-auto w-5 h-5 rounded-full bg-[#0F1117] border-2 border-[#00D1FF] text-[#00D1FF] flex items-center justify-center cursor-grab active:cursor-grabbing shadow"
                    title="拖动旋转（按住 Shift 按 15° 吸附）"
                  >
                    <RotateCw className="w-2.5 h-2.5" />
                  </div>
                  <div className="w-px h-2 bg-[#00D1FF]" />
                </div>

                {/* Live HUD Readout during drag */}
                {liveHud && (
                  <div className="absolute left-1/2 -bottom-7 -translate-x-1/2 px-2 py-0.5 rounded bg-black/85 border border-[#00D1FF]/40 text-[10px] font-mono text-[#00D1FF] whitespace-nowrap pointer-events-none">
                    {liveHud}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Inline Preview Text Editor (Double-click text clip on canvas) */}
          {inlineEditingTextClipId &&
            selectedClip &&
            selectedClip.id === inlineEditingTextClipId &&
            selectedClip.text &&
            gizmoGeometry && (
              <div
                style={{
                  position: "absolute",
                  left: gizmoGeometry.centerX,
                  top: gizmoGeometry.centerY,
                  transform: "translate(-50%, -50%)",
                }}
                className="z-30 w-72 max-w-[90%] p-2 rounded-lg bg-[#0F1117]/95 border border-amber-400 shadow-2xl backdrop-blur-md"
              >
                <div className="text-[10px] text-amber-300 mb-1 flex items-center justify-between">
                  <span>实时编辑字幕（Esc 完成）</span>
                </div>
                <textarea
                  autoFocus
                  rows={2}
                  value={selectedClip.text.text}
                  onChange={(e) =>
                    void dispatchEdit(
                      {
                        type: "updateTextContent",
                        clipId: selectedClip.id,
                        text: { ...selectedClip.text!, text: e.target.value },
                      },
                      { coalesceKey: `inline-text:${selectedClip.id}` }
                    )
                  }
                  onBlur={() => setInlineEditingTextClipId(null)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setInlineEditingTextClipId(null);
                    }
                  }}
                  className="w-full p-2 rounded bg-studio-elevated border border-studio-border text-sm text-studio-text text-center focus:outline-none focus:border-amber-400"
                />
              </div>
            )}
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
