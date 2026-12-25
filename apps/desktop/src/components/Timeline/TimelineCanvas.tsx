import { useCallback, useEffect, useRef, useState } from "react";
import {
  Eye,
  EyeOff,
  Film,
  Lock,
  Magnet,
  Music,
  Plus,
  Redo2,
  Scissors,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEditorStore } from "../../store/editorStore";
import type { Clip, TimeUs, Track, TrackKind } from "../../types/editor";
import { formatTimecode, US_PER_SEC } from "../../utils/timecode";

const RULER_HEIGHT = 28;
const TRACK_HEIGHT = 56;
const TRACK_GAP = 6;
const TRIM_HANDLE_PX = 9;
const SNAP_THRESHOLD_PX = 10;

interface DragOperation {
  mode: "scrub" | "move" | "trim-left" | "trim-right";
  clipId?: string;
  origTrackIndex?: number;
  origStartUs?: TimeUs;
  origDurationUs?: TimeUs;
  origSourceInUs?: TimeUs;
  speed?: number;
  startClientX: number;
  startClientY: number;
  previewStartUs?: TimeUs;
  previewDurationUs?: TimeUs;
  previewSourceInUs?: TimeUs;
  previewTrackIndex?: number;
  snapLineUs?: TimeUs | null;
}

export function TimelineCanvas() {
  const project = useEditorStore((s) => s.project);
  const canUndo = useEditorStore((s) => s.canUndo);
  const canRedo = useEditorStore((s) => s.canRedo);
  const durationUs = useEditorStore((s) => s.durationUs);
  const playheadUs = useEditorStore((s) => s.playheadUs);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const zoomPxPerSec = useEditorStore((s) => s.zoomPxPerSec);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const waveforms = useEditorStore((s) => s.waveforms);

  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const deleteSelected = useEditorStore((s) => s.deleteSelected);
  const detachAudio = useEditorStore((s) => s.detachAudio);
  const dispatchEdit = useEditorStore((s) => s.dispatchEdit);
  const selectClip = useEditorStore((s) => s.selectClip);
  const setPlayhead = useEditorStore((s) => s.setPlayhead);
  const setZoom = useEditorStore((s) => s.setZoom);
  const toggleSnap = useEditorStore((s) => s.toggleSnap);
  const getSelectedClip = useEditorStore((s) => s.getSelectedClip);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<DragOperation | null>(null);
  const [scrollX, setScrollX] = useState(0);
  const [viewportSize, setViewportSize] = useState({ width: 900, height: 260 });
  const [, setDragTick] = useState(0);

  const tracks = project?.timeline.tracks ?? [];
  const fps = project?.settings.fps ?? { num: 30, den: 1 };

  const usToX = useCallback(
    (us: TimeUs) => (us / US_PER_SEC) * zoomPxPerSec - scrollX,
    [zoomPxPerSec, scrollX]
  );

  const xToUs = useCallback(
    (x: number) => Math.max(0, Math.round(((x + scrollX) / zoomPxPerSec) * US_PER_SEC)),
    [zoomPxPerSec, scrollX]
  );

  // Measure timeline viewport via ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewportSize({
          width: Math.max(200, Math.floor(entry.contentRect.width)),
          height: Math.max(180, Math.floor(entry.contentRect.height)),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const getSnapPoints = useCallback(
    (excludeClipId?: string): TimeUs[] => {
      const pts: TimeUs[] = [0, playheadUs];
      for (const track of tracks) {
        for (const c of track.clips) {
          if (c.id === excludeClipId) continue;
          pts.push(c.timelineStartUs);
          pts.push(c.timelineStartUs + c.durationUs);
        }
      }
      return pts;
    },
    [tracks, playheadUs]
  );

  const applySnap = useCallback(
    (rawUs: TimeUs, excludeClipId?: string): { snapped: TimeUs; guide: TimeUs | null } => {
      if (!snapEnabled) return { snapped: Math.max(0, rawUs), guide: null };
      const thresholdUs = (SNAP_THRESHOLD_PX / zoomPxPerSec) * US_PER_SEC;
      let best = Math.max(0, rawUs);
      let bestDist = thresholdUs + 1;
      let guide: TimeUs | null = null;
      for (const pt of getSnapPoints(excludeClipId)) {
        const d = Math.abs(rawUs - pt);
        if (d < bestDist) {
          bestDist = d;
          best = pt;
          guide = pt;
        }
      }
      return { snapped: Math.max(0, best), guide };
    },
    [snapEnabled, zoomPxPerSec, getSnapPoints]
  );

  // High-DPI Canvas 2D Render Pass
  const drawTimeline = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const w = viewportSize.width;
    const h = Math.max(viewportSize.height, RULER_HEIGHT + tracks.length * (TRACK_HEIGHT + TRACK_GAP) + 32);

    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = "#0F1117";
    ctx.fillRect(0, 0, w, h);

    // Ruler background
    ctx.fillStyle = "#141720";
    ctx.fillRect(0, 0, w, RULER_HEIGHT);
    ctx.strokeStyle = "#252936";
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT);
    ctx.lineTo(w, RULER_HEIGHT);
    ctx.stroke();

    // Adaptive ruler ticks
    const targetSecStep =
      zoomPxPerSec >= 180 ? 0.5 : zoomPxPerSec >= 80 ? 1 : zoomPxPerSec >= 35 ? 2 : 5;
    const startSec = Math.max(0, Math.floor(scrollX / zoomPxPerSec / targetSecStep) * targetSecStep);
    const endSec = (scrollX + w) / zoomPxPerSec + targetSecStep;

    ctx.font = "10px 'JetBrains Mono', Menlo, monospace";
    ctx.textBaseline = "top";

    for (let s = startSec; s <= endSec; s += targetSecStep) {
      const x = Math.round(usToX(s * US_PER_SEC)) + 0.5;
      if (x < -40 || x > w + 40) continue;

      ctx.strokeStyle = "#394054";
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT - 10);
      ctx.lineTo(x, RULER_HEIGHT);
      ctx.stroke();

      // Subtle vertical grid line across tracks
      ctx.strokeStyle = "rgba(255,255,255,0.03)";
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT);
      ctx.lineTo(x, h);
      ctx.stroke();

      ctx.fillStyle = "#8B93A7";
      ctx.fillText(formatTimecode(s * US_PER_SEC, fps), x + 4, 5);
    }

    const drag = dragRef.current;

    // Draw Track Lanes & Clips
    tracks.forEach((track, tIdx) => {
      const y = RULER_HEIGHT + 4 + tIdx * (TRACK_HEIGHT + TRACK_GAP);
      ctx.fillStyle = tIdx % 2 === 0 ? "#12151D" : "#151822";
      ctx.fillRect(0, y, w, TRACK_HEIGHT);

      if (track.locked) {
        ctx.fillStyle = "rgba(255,255,255,0.02)";
        ctx.fillRect(0, y, w, TRACK_HEIGHT);
      }

      for (const clip of track.clips) {
        const isDragged = drag && drag.clipId === clip.id;
        const startUs = isDragged && drag.previewStartUs !== undefined ? drag.previewStartUs : clip.timelineStartUs;
        const durUs = isDragged && drag.previewDurationUs !== undefined ? drag.previewDurationUs : clip.durationUs;
        const targetTrackIdx =
          isDragged && drag.previewTrackIndex !== undefined ? drag.previewTrackIndex : tIdx;

        const cy = RULER_HEIGHT + 4 + targetTrackIdx * (TRACK_HEIGHT + TRACK_GAP) + 3;
        const ch = TRACK_HEIGHT - 6;
        const cx = usToX(startUs);
        const cw = Math.max(8, (durUs / US_PER_SEC) * zoomPxPerSec);

        if (cx + cw < 0 || cx > w) continue;

        const isSelected = clip.id === selectedClipId;
        const fill =
          clip.kind === "audio"
            ? "#123D2B"
            : clip.kind === "text"
              ? "#422E0D"
              : "#17314A";
        const border = isSelected
          ? "#00D1FF"
          : clip.kind === "audio"
            ? "#22C55E"
            : clip.kind === "text"
              ? "#F59E0B"
              : "#38BDF8";

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(cx, cy, cw, ch, 6);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.clip();

        // Draw audio waveform peaks inside Audio clips (or Video clips with attached audio)
        const wf = clip.assetId ? waveforms[clip.assetId] : undefined;
        const showWaveform =
          wf &&
          wf.peaks.length > 0 &&
          (clip.kind === "audio" || (clip.kind === "video" && !clip.audioDetached));

        if (showWaveform && wf) {
          const waveTop = clip.kind === "audio" ? cy + 14 : cy + ch * 0.56;
          const waveHeight = clip.kind === "audio" ? ch - 18 : ch * 0.4;
          const midY = waveTop + waveHeight * 0.5;

          ctx.fillStyle =
            clip.kind === "audio"
              ? "rgba(52, 211, 153, 0.72)"
              : "rgba(56, 189, 248, 0.35)";

          const stepPx = 2;
          const startDrawX = Math.max(0, Math.floor(cx));
          const endDrawX = Math.min(w, Math.ceil(cx + cw));
          for (let px = startDrawX; px < endDrawX; px += stepPx) {
            const localTimelineSec = (px - cx) / zoomPxPerSec;
            const srcSec = clip.sourceInUs / US_PER_SEC + localTimelineSec * clip.speed;
            const bucketIdx = Math.floor(srcSec * wf.bucketsPerSec);
            if (bucketIdx < 0 || bucketIdx * 2 + 1 >= wf.peaks.length) continue;
            const minV = wf.peaks[bucketIdx * 2];
            const maxV = wf.peaks[bucketIdx * 2 + 1];
            const topY = midY - maxV * (waveHeight * 0.5);
            const botY = midY - minV * (waveHeight * 0.5);
            const barH = Math.max(1.5, botY - topY);
            ctx.fillRect(px, topY, 1.5, barH);
          }
        }

        // Top accent bar inside clip
        ctx.fillStyle = border;
        ctx.globalAlpha = 0.25;
        ctx.fillRect(cx, cy, cw, 16);
        ctx.globalAlpha = 1;

        // Clip label
        ctx.fillStyle = "#F1F5F9";
        ctx.font = "500 11px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textBaseline = "middle";
        const badge =
          clip.speed !== 1 ? ` ${clip.speed.toFixed(1)}x` : "";
        const detachedMark = clip.audioDetached ? " [静音/已分离]" : "";
        ctx.fillText(`${clip.name}${badge}${detachedMark}`, cx + 8, cy + 9);

        // Transition indicator on left edge
        if (clip.transitionIn) {
          const trW = Math.min(cw * 0.5, (clip.transitionIn.durationUs / US_PER_SEC) * zoomPxPerSec);
          ctx.fillStyle = "rgba(0, 209, 255, 0.28)";
          ctx.fillRect(cx, cy, trW, ch);
          ctx.fillStyle = "#00D1FF";
          ctx.fillRect(cx, cy, 3, ch);
        }

        // Keyframe diamonds along clip bottom
        const allKfOffsets = Object.values(clip.keyframes)
          .flat()
          .map((k) => k.timeOffsetUs);
        for (const offset of allKfOffsets) {
          const kx = cx + (offset / US_PER_SEC) * zoomPxPerSec;
          const ky = cy + ch - 7;
          ctx.fillStyle = "#FACC15";
          ctx.beginPath();
          ctx.moveTo(kx, ky - 4);
          ctx.lineTo(kx + 4, ky);
          ctx.lineTo(kx, ky + 4);
          ctx.lineTo(kx - 4, ky);
          ctx.closePath();
          ctx.fill();
        }

        ctx.restore();

        // Outer border & trim handles
        ctx.strokeStyle = border;
        ctx.lineWidth = isSelected ? 2 : 1;
        ctx.beginPath();
        ctx.roundRect(cx, cy, cw, ch, 6);
        ctx.stroke();

        if (isSelected) {
          ctx.fillStyle = "#00D1FF";
          ctx.fillRect(cx + 2, cy + ch * 0.28, 3, ch * 0.44);
          ctx.fillRect(cx + cw - 5, cy + ch * 0.28, 3, ch * 0.44);
        }
      }
    });

    // Snap vertical guide line
    if (drag && drag.snapLineUs !== null && drag.snapLineUs !== undefined) {
      const sx = Math.round(usToX(drag.snapLineUs)) + 0.5;
      ctx.strokeStyle = "#00D1FF";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, RULER_HEIGHT);
      ctx.lineTo(sx, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Playhead needle & scrubber head
    const px = Math.round(usToX(playheadUs)) + 0.5;
    if (px >= -10 && px <= w + 10) {
      ctx.strokeStyle = "#FF3B5C";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();

      ctx.fillStyle = "#FF3B5C";
      ctx.beginPath();
      ctx.moveTo(px - 6, 0);
      ctx.lineTo(px + 6, 0);
      ctx.lineTo(px + 6, 10);
      ctx.lineTo(px, 16);
      ctx.lineTo(px - 6, 10);
      ctx.closePath();
      ctx.fill();
    }
  }, [
    viewportSize,
    tracks,
    scrollX,
    zoomPxPerSec,
    usToX,
    fps,
    selectedClipId,
    waveforms,
    playheadUs,
  ]);

  useEffect(() => {
    drawTimeline();
  }, [drawTimeline]);

  // Hit testing helper
  const hitTestClip = (
    localX: number,
    localY: number
  ): { trackIdx: number; clip: Clip; edge: "left" | "right" | "body" } | null => {
    if (localY < RULER_HEIGHT) return null;
    const tIdx = Math.floor((localY - RULER_HEIGHT - 4) / (TRACK_HEIGHT + TRACK_GAP));
    if (tIdx < 0 || tIdx >= tracks.length) return null;
    const track = tracks[tIdx];
    for (const clip of track.clips) {
      const cx = usToX(clip.timelineStartUs);
      const cw = Math.max(8, (clip.durationUs / US_PER_SEC) * zoomPxPerSec);
      if (localX >= cx && localX <= cx + cw) {
        if (localX <= cx + TRIM_HANDLE_PX) {
          return { trackIdx: tIdx, clip, edge: "left" };
        }
        if (localX >= cx + cw - TRIM_HANDLE_PX) {
          return { trackIdx: tIdx, clip, edge: "right" };
        }
        return { trackIdx: tIdx, clip, edge: "body" };
      }
    }
    return null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    canvas.setPointerCapture(e.pointerId);

    if (y <= RULER_HEIGHT) {
      setPlayhead(xToUs(x));
      dragRef.current = {
        mode: "scrub",
        startClientX: e.clientX,
        startClientY: e.clientY,
      };
      return;
    }

    const hit = hitTestClip(x, y);
    if (!hit) {
      selectClip(null, null);
      setPlayhead(xToUs(x));
      dragRef.current = {
        mode: "scrub",
        startClientX: e.clientX,
        startClientY: e.clientY,
      };
      return;
    }

    const track = tracks[hit.trackIdx];
    selectClip(hit.clip.id, track.id);
    if (track.locked) return;

    dragRef.current = {
      mode: hit.edge === "left" ? "trim-left" : hit.edge === "right" ? "trim-right" : "move",
      clipId: hit.clip.id,
      origTrackIndex: hit.trackIdx,
      origStartUs: hit.clip.timelineStartUs,
      origDurationUs: hit.clip.durationUs,
      origSourceInUs: hit.clip.sourceInUs,
      speed: hit.clip.speed,
      startClientX: e.clientX,
      startClientY: e.clientY,
      previewStartUs: hit.clip.timelineStartUs,
      previewDurationUs: hit.clip.durationUs,
      previewSourceInUs: hit.clip.sourceInUs,
      previewTrackIndex: hit.trackIdx,
      snapLineUs: null,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;

    if (drag.mode === "scrub") {
      setPlayhead(xToUs(x));
      return;
    }

    const dxPx = e.clientX - drag.startClientX;
    const deltaUs = Math.round((dxPx / zoomPxPerSec) * US_PER_SEC);

    if (drag.mode === "move" && drag.origStartUs !== undefined && drag.origTrackIndex !== undefined) {
      const rawStart = Math.max(0, drag.origStartUs + deltaUs);
      const { snapped, guide } = applySnap(rawStart, drag.clipId);
      const dyTracks = Math.round((e.clientY - drag.startClientY) / (TRACK_HEIGHT + TRACK_GAP));
      const candidateTrack = Math.max(0, Math.min(tracks.length - 1, drag.origTrackIndex + dyTracks));
      const origKind = tracks[drag.origTrackIndex]?.kind;
      const targetTrackIdx =
        tracks[candidateTrack]?.kind === origKind && !tracks[candidateTrack]?.locked
          ? candidateTrack
          : drag.origTrackIndex;

      drag.previewStartUs = snapped;
      drag.previewTrackIndex = targetTrackIdx;
      drag.snapLineUs = guide;
      setDragTick((v) => v + 1);
      drawTimeline();
    } else if (
      drag.mode === "trim-right" &&
      drag.origDurationUs !== undefined &&
      drag.origStartUs !== undefined
    ) {
      const rawEnd = Math.max(drag.origStartUs + 100_000, drag.origStartUs + drag.origDurationUs + deltaUs);
      const { snapped, guide } = applySnap(rawEnd, drag.clipId);
      drag.previewDurationUs = Math.max(100_000, snapped - drag.origStartUs);
      drag.snapLineUs = guide;
      setDragTick((v) => v + 1);
      drawTimeline();
    } else if (
      drag.mode === "trim-left" &&
      drag.origStartUs !== undefined &&
      drag.origDurationUs !== undefined &&
      drag.origSourceInUs !== undefined
    ) {
      const origEnd = drag.origStartUs + drag.origDurationUs;
      const maxStart = origEnd - 100_000;
      const minStart = Math.max(0, drag.origStartUs - Math.round(drag.origSourceInUs / (drag.speed ?? 1)));
      const rawStart = Math.max(minStart, Math.min(maxStart, drag.origStartUs + deltaUs));
      const { snapped, guide } = applySnap(rawStart, drag.clipId);
      const clampedStart = Math.max(minStart, Math.min(maxStart, snapped));
      const shift = clampedStart - drag.origStartUs;
      drag.previewStartUs = clampedStart;
      drag.previewDurationUs = origEnd - clampedStart;
      drag.previewSourceInUs = Math.max(0, drag.origSourceInUs + Math.round(shift * (drag.speed ?? 1)));
      drag.snapLineUs = guide;
      setDragTick((v) => v + 1);
      drawTimeline();
    }
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.mode === "scrub" || !drag.clipId) {
      drawTimeline();
      return;
    }

    if (drag.mode === "move" && drag.previewStartUs !== undefined && drag.previewTrackIndex !== undefined) {
      const targetTrack = tracks[drag.previewTrackIndex];
      if (targetTrack && (drag.previewStartUs !== drag.origStartUs || drag.previewTrackIndex !== drag.origTrackIndex)) {
        void dispatchEdit({
          type: "moveClip",
          clipId: drag.clipId,
          targetTrackId: targetTrack.id,
          newStartUs: drag.previewStartUs,
        });
      }
    } else if (
      (drag.mode === "trim-left" || drag.mode === "trim-right") &&
      drag.previewStartUs !== undefined &&
      drag.previewDurationUs !== undefined &&
      drag.previewSourceInUs !== undefined
    ) {
      if (
        drag.previewStartUs !== drag.origStartUs ||
        drag.previewDurationUs !== drag.origDurationUs
      ) {
        void dispatchEdit({
          type: "trimClip",
          clipId: drag.clipId,
          newStartUs: drag.previewStartUs,
          newDurationUs: drag.previewDurationUs,
          newSourceInUs: drag.previewSourceInUs,
        });
      }
    }
    drawTimeline();
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      setZoom(zoomPxPerSec * factor);
    } else {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      setScrollX((prev) => Math.max(0, prev + delta));
    }
  };

  const selectedClip = getSelectedClip();
  const canDetachSelected = Boolean(
    selectedClip &&
      selectedClip.kind === "video" &&
      !selectedClip.audioDetached &&
      selectedClip.assetId &&
      project?.assets[selectedClip.assetId]?.hasAudio
  );

  const toggleTrackFlag = (track: Track, key: "muted" | "solo" | "locked" | "visible") => {
    void dispatchEdit({
      type: "setTrackFlags",
      trackId: track.id,
      [key]: !track[key],
    });
  };

  const addTrack = (kind: TrackKind) => {
    void dispatchEdit({ type: "addTrack", kind, name: null });
  };

  return (
    <section className="h-[300px] shrink-0 bg-studio-panel border-t border-studio-border flex flex-col select-none">
      {/* Timeline Action Toolbar */}
      <div className="h-10 px-3 border-b border-studio-border flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1">
          <button
            disabled={!canUndo}
            onClick={() => void undo()}
            className="p-1.5 rounded text-studio-muted hover:text-studio-text hover:bg-studio-elevated disabled:opacity-30 transition"
            title="撤销 (⌘Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            disabled={!canRedo}
            onClick={() => void redo()}
            className="p-1.5 rounded text-studio-muted hover:text-studio-text hover:bg-studio-elevated disabled:opacity-30 transition"
            title="重做 (⇧⌘Z)"
          >
            <Redo2 className="w-4 h-4" />
          </button>

          <div className="h-4 w-px bg-studio-border mx-1.5" />

          <button
            onClick={() => void splitAtPlayhead()}
            className="flex items-center gap-1 px-2.5 py-1 rounded text-xs text-studio-text bg-studio-elevated hover:bg-studio-hover border border-studio-border transition"
            title="在播放头处分割片段 (B)"
          >
            <Scissors className="w-3.5 h-3.5 text-[#00D1FF]" />
            分割
          </button>

          <button
            disabled={!selectedClipId}
            onClick={() => void deleteSelected(false)}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs text-studio-muted hover:text-rose-400 hover:bg-studio-elevated disabled:opacity-30 transition"
            title="删除选中片段 (Delete)"
          >
            <Trash2 className="w-3.5 h-3.5" />
            删除
          </button>

          <button
            disabled={!canDetachSelected}
            onClick={() => selectedClip && void detachAudio(selectedClip.id)}
            className="flex items-center gap-1 px-2.5 py-1 rounded text-xs bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 disabled:opacity-30 disabled:cursor-not-allowed transition"
            title="将选中视频的内嵌音轨分离到独立音频轨"
          >
            <Music className="w-3.5 h-3.5" />
            提取音频
          </button>

          <div className="h-4 w-px bg-studio-border mx-1.5" />

          <button
            onClick={() => addTrack("video")}
            className="flex items-center gap-0.5 px-2 py-1 rounded text-[11px] text-studio-muted hover:text-sky-300 hover:bg-studio-elevated transition"
            title="新增视频轨"
          >
            <Plus className="w-3 h-3" />
            视频轨
          </button>
          <button
            onClick={() => addTrack("audio")}
            className="flex items-center gap-0.5 px-2 py-1 rounded text-[11px] text-studio-muted hover:text-emerald-300 hover:bg-studio-elevated transition"
            title="新增音频轨"
          >
            <Plus className="w-3 h-3" />
            音频轨
          </button>
          <button
            onClick={() => addTrack("text")}
            className="flex items-center gap-0.5 px-2 py-1 rounded text-[11px] text-studio-muted hover:text-amber-300 hover:bg-studio-elevated transition"
            title="新增文字轨"
          >
            <Plus className="w-3 h-3" />
            文字轨
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={toggleSnap}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] border transition ${
              snapEnabled
                ? "border-[#00D1FF]/50 bg-[#00D1FF]/15 text-[#00D1FF]"
                : "border-studio-border text-studio-muted"
            }`}
            title="磁吸对齐开关 (N)"
          >
            <Magnet className="w-3.5 h-3.5" />
            磁吸
          </button>

          <div className="flex items-center gap-1.5 ml-2">
            <button
              onClick={() => setZoom(zoomPxPerSec * 0.8)}
              className="p-1 rounded text-studio-muted hover:text-studio-text hover:bg-studio-elevated"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={15}
              max={360}
              value={zoomPxPerSec}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="w-24 h-1.5"
            />
            <button
              onClick={() => setZoom(zoomPxPerSec * 1.25)}
              className="p-1 rounded text-studio-muted hover:text-studio-text hover:bg-studio-elevated"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Track Headers + High-DPI Canvas Area */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Track Headers */}
        <div className="w-[180px] shrink-0 bg-studio-panel border-r border-studio-border flex flex-col overflow-y-auto">
          <div className="h-[28px] shrink-0 border-b border-studio-border px-3 flex items-center text-[10px] font-mono text-studio-muted">
            总长 {formatTimecode(durationUs, fps)}
          </div>
          <div className="flex flex-col pt-1 gap-[6px]">
            {tracks.map((track) => {
              const TrackIcon =
                track.kind === "audio" ? Music : track.kind === "text" ? Type : Film;
              const stripe =
                track.kind === "audio"
                  ? "bg-emerald-500"
                  : track.kind === "text"
                    ? "bg-amber-400"
                    : "bg-sky-400";
              return (
                <div
                  key={track.id}
                  style={{ height: TRACK_HEIGHT }}
                  className="px-2.5 flex items-center justify-between bg-[#12151D] border-y border-studio-border/40 relative"
                >
                  <span className={`absolute left-0 top-1 bottom-1 w-1 rounded-r ${stripe}`} />
                  <div className="flex items-center gap-1.5 min-w-0 pl-1.5">
                    <TrackIcon className="w-3.5 h-3.5 text-studio-muted shrink-0" />
                    <span className="text-[11px] font-medium text-studio-text truncate">
                      {track.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    {(track.kind === "video" || track.kind === "text") && (
                      <button
                        onClick={() => toggleTrackFlag(track, "visible")}
                        className={`p-1 rounded ${
                          track.visible ? "text-studio-muted hover:text-studio-text" : "text-rose-400"
                        }`}
                        title="显示 / 隐藏轨道"
                      >
                        {track.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                      </button>
                    )}
                    {(track.kind === "audio" || track.kind === "video") && (
                      <button
                        onClick={() => toggleTrackFlag(track, "muted")}
                        className={`p-1 rounded ${
                          track.muted ? "text-rose-400" : "text-studio-muted hover:text-studio-text"
                        }`}
                        title="静音轨道"
                      >
                        {track.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                      </button>
                    )}
                    <button
                      onClick={() => toggleTrackFlag(track, "locked")}
                      className={`p-1 rounded ${
                        track.locked ? "text-amber-400" : "text-studio-muted hover:text-studio-text"
                      }`}
                      title="锁定 / 解锁轨道"
                    >
                      {track.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Canvas Timeline */}
        <div
          ref={containerRef}
          onWheel={onWheel}
          className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden relative bg-[#0F1117]"
        >
          <canvas
            ref={canvasRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            className="block w-full cursor-pointer"
            style={{
              height: Math.max(
                viewportSize.height,
                RULER_HEIGHT + tracks.length * (TRACK_HEIGHT + TRACK_GAP) + 32
              ),
            }}
          />
        </div>
      </div>
    </section>
  );
}
