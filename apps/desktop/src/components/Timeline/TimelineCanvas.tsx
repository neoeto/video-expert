import { useCallback, useEffect, useRef, useState } from "react";
import {
  Copy,
  Eye,
  EyeOff,
  Film,
  Flag,
  Lock,
  Magnet,
  Music,
  Plus,
  Redo2,
  Rewind,
  Scissors,
  Snowflake,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api, isTauriRuntime } from "../../api/bridge";
import { useEditorStore } from "../../store/editorStore";
import type {
  Clip,
  ClipMoveItem,
  TimelineMarker,
  TimeUs,
  Track,
  TrackKind,
} from "../../types/editor";
import { formatTimecode, US_PER_SEC } from "../../utils/timecode";

const RULER_HEIGHT = 28;
const TRACK_HEIGHT = 56;
const TRACK_GAP = 6;
const TRIM_HANDLE_PX = 9;
const SNAP_THRESHOLD_PX = 10;
const KF_HIT_RADIUS_PX = 8;

const MARKER_COLORS = [
  "#F59E0B",
  "#00D1FF",
  "#22C55E",
  "#EC4899",
  "#A855F7",
  "#EF4444",
];

// Lightweight bounded filmstrip cache keyed by `${assetId}:${bucketUs}`
const filmstripImages = new Map<string, HTMLImageElement>();
const filmstripPending = new Set<string>();
let activeFilmstripFetches = 0;
const MAX_CONCURRENT_FILMSTRIP = 3;

// Bounded hover-scrub thumbnail cache keyed by `${assetId}:${bucketUs}` (240x135)
const hoverThumbUrls = new Map<string, string>();
const MAX_HOVER_THUMB_CACHE = 160;

interface HoverPreviewState {
  clipId: string;
  assetId: string;
  clipName: string;
  reversed: boolean;
  freezeFrame: boolean;
  timelineUs: TimeUs;
  sourceUs: TimeUs;
  bucketUs: TimeUs;
  localX: number;
  trackIdx: number;
  clientX: number;
  anchorTopY: number;
  thumbUrl: string | null;
}

function resolveClipSourceTimeUs(clip: Clip, timelineUs: TimeUs): TimeUs {
  if (clip.freezeFrame) return clip.sourceInUs;
  if (clip.kind === "image") return 0;
  const localUs = Math.max(0, Math.min(clip.durationUs, timelineUs - clip.timelineStartUs));
  const off = Math.round(localUs * clip.speed);
  if (clip.reversed) {
    const span = Math.round(clip.durationUs * clip.speed);
    return clip.sourceInUs + Math.max(0, span - off);
  }
  return clip.sourceInUs + off;
}

function findNearestCachedHoverThumb(
  assetId: string,
  targetBucketUs: TimeUs,
  fallbackThumb?: string
): string | null {
  const exact = hoverThumbUrls.get(`${assetId}:${targetBucketUs}`);
  if (exact) return exact;
  let bestUrl: string | null = null;
  let bestDist = Infinity;
  const prefix = `${assetId}:`;
  for (const [k, url] of hoverThumbUrls.entries()) {
    if (!k.startsWith(prefix)) continue;
    const b = Number(k.slice(prefix.length));
    const d = Math.abs(b - targetBucketUs);
    if (d < bestDist) {
      bestDist = d;
      bestUrl = url;
    }
  }
  return bestUrl ?? fallbackThumb ?? null;
}

interface DragOperation {
  mode:
    | "scrub"
    | "move"
    | "trim-left"
    | "trim-right"
    | "keyframe"
    | "marker"
    | "marquee";
  clipId?: string;
  markerId?: string;
  origTrackIndex?: number;
  origStartUs?: TimeUs;
  origDurationUs?: TimeUs;
  origSourceInUs?: TimeUs;
  origKfOffsetUs?: TimeUs;
  origMarkerTimeUs?: TimeUs;
  speed?: number;
  startClientX: number;
  startClientY: number;
  startLocalX?: number;
  startLocalY?: number;
  curLocalX?: number;
  curLocalY?: number;
  previewStartUs?: TimeUs;
  previewDurationUs?: TimeUs;
  previewSourceInUs?: TimeUs;
  previewTrackIndex?: number;
  previewKfOffsetUs?: TimeUs;
  previewMarkerTimeUs?: TimeUs;
  /** For multi-clip move: original positions of all selected clips */
  multiOrig?: Array<{ clipId: string; trackIndex: number; startUs: TimeUs }>;
  multiDeltaUs?: TimeUs;
  snapLineUs?: TimeUs | null;
}

function getUniqueKeyframeOffsets(clip: Clip): TimeUs[] {
  const all = Object.values(clip.keyframes)
    .flat()
    .map((k) => k.timeOffsetUs)
    .sort((a, b) => a - b);
  const unique: TimeUs[] = [];
  for (const offset of all) {
    if (unique.length === 0 || Math.abs(offset - unique[unique.length - 1]) >= 1_000) {
      unique.push(offset);
    }
  }
  return unique;
}

export function TimelineCanvas() {
  const project = useEditorStore((s) => s.project);
  const canUndo = useEditorStore((s) => s.canUndo);
  const canRedo = useEditorStore((s) => s.canRedo);
  const durationUs = useEditorStore((s) => s.durationUs);
  const playheadUs = useEditorStore((s) => s.playheadUs);
  const playing = useEditorStore((s) => s.playing);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const selectedKeyframe = useEditorStore((s) => s.selectedKeyframe);
  const selectedMarkerId = useEditorStore((s) => s.selectedMarkerId);
  const missingAssetIds = useEditorStore((s) => s.missingAssetIds);
  const activeDrag = useEditorStore((s) => s.activeDrag);
  const zoomPxPerSec = useEditorStore((s) => s.zoomPxPerSec);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const waveforms = useEditorStore((s) => s.waveforms);
  const thumbnails = useEditorStore((s) => s.thumbnails);

  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const splitAllAtPlayhead = useEditorStore((s) => s.splitAllAtPlayhead);
  const freezeFrameAtPlayhead = useEditorStore((s) => s.freezeFrameAtPlayhead);
  const toggleReverseSelected = useEditorStore((s) => s.toggleReverseSelected);
  const deleteSelected = useEditorStore((s) => s.deleteSelected);
  const copySelectedClips = useEditorStore((s) => s.copySelectedClips);
  const detachAudio = useEditorStore((s) => s.detachAudio);
  const addMarkerAtPlayhead = useEditorStore((s) => s.addMarkerAtPlayhead);
  const addAssetToTimeline = useEditorStore((s) => s.addAssetToTimeline);
  const addTextClipAtPlayhead = useEditorStore((s) => s.addTextClipAtPlayhead);
  const dispatchEdit = useEditorStore((s) => s.dispatchEdit);
  const selectClip = useEditorStore((s) => s.selectClip);
  const selectClips = useEditorStore((s) => s.selectClips);
  const toggleClipSelection = useEditorStore((s) => s.toggleClipSelection);
  const selectKeyframe = useEditorStore((s) => s.selectKeyframe);
  const selectMarker = useEditorStore((s) => s.selectMarker);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setPlayhead = useEditorStore((s) => s.setPlayhead);
  const setZoom = useEditorStore((s) => s.setZoom);
  const toggleSnap = useEditorStore((s) => s.toggleSnap);
  const getSelectedClip = useEditorStore((s) => s.getSelectedClip);
  const updateInternalDrag = useEditorStore((s) => s.updateInternalDrag);
  const endInternalDrag = useEditorStore((s) => s.endInternalDrag);
  const showToast = useEditorStore((s) => s.showToast);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<DragOperation | null>(null);
  const [scrollX, setScrollX] = useState(0);
  const [viewportSize, setViewportSize] = useState({ width: 900, height: 260 });
  const [, setDragTick] = useState(0);
  const [filmstripTick, setFilmstripTick] = useState(0);
  const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(null);
  const hoverInFlightRef = useRef(false);
  const hoverPendingRef = useRef<{ assetId: string; bucketUs: TimeUs } | null>(null);

  // Inline track rename state
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [editingTrackName, setEditingTrackName] = useState("");

  // Floating marker editor popover state
  const [editingMarker, setEditingMarker] = useState<{
    id: string;
    label: string;
    color: string;
    x: number;
  } | null>(null);

  const tracks = project?.timeline.tracks ?? [];
  const markers = project?.timeline.markers ?? [];
  const fps = project?.settings.fps ?? { num: 30, den: 1 };

  const usToX = useCallback(
    (us: TimeUs) => (us / US_PER_SEC) * zoomPxPerSec - scrollX,
    [zoomPxPerSec, scrollX]
  );

  const xToUs = useCallback(
    (x: number) => Math.max(0, Math.round(((x + scrollX) / zoomPxPerSec) * US_PER_SEC)),
    [zoomPxPerSec, scrollX]
  );

  // Expose timeline drop coordinate resolver for OS file drag-and-drop in App.tsx
  useEffect(() => {
    const win = window as unknown as {
      __veResolveTimelineDrop?: (
        clientX: number,
        clientY: number
      ) => { startUs: TimeUs; trackId: string | null } | null;
    };
    win.__veResolveTimelineDrop = (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const tIdx = Math.floor((localY - RULER_HEIGHT - 4) / (TRACK_HEIGHT + TRACK_GAP));
      const track = tIdx >= 0 && tIdx < tracks.length ? tracks[tIdx] : null;
      return {
        startUs: xToUs(localX),
        trackId: track && !track.locked ? track.id : null,
      };
    };
    return () => {
      delete win.__veResolveTimelineDrop;
    };
  }, [tracks, xToUs]);

  // Playback auto-scroll: keep playhead inside viewport during active playback
  useEffect(() => {
    if (!playing) return;
    const px = usToX(playheadUs);
    if (px > viewportSize.width - 48 || px < 0) {
      const targetScroll = Math.max(
        0,
        (playheadUs / US_PER_SEC) * zoomPxPerSec - viewportSize.width * 0.25
      );
      setScrollX(targetScroll);
    }
  }, [playing, playheadUs, usToX, viewportSize.width, zoomPxPerSec]);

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

  const requestFilmstripTile = useCallback((assetId: string, bucketUs: TimeUs) => {
    if (!isTauriRuntime()) return;
    const key = `${assetId}:${bucketUs}`;
    if (
      filmstripImages.has(key) ||
      filmstripPending.has(key) ||
      activeFilmstripFetches >= MAX_CONCURRENT_FILMSTRIP
    ) {
      return;
    }
    filmstripPending.add(key);
    activeFilmstripFetches += 1;
    void api
      .getAssetThumbnailUrl(assetId, bucketUs, 128, 72)
      .then((url) => {
        const img = new Image();
        img.onload = () => {
          filmstripImages.set(key, img);
          if (filmstripImages.size > 320) {
            const firstKey = filmstripImages.keys().next().value;
            if (firstKey) filmstripImages.delete(firstKey);
          }
          setFilmstripTick((v) => v + 1);
        };
        img.src = url;
      })
      .catch(() => {
        // ignore transient thumbnail decode miss
      })
      .finally(() => {
        filmstripPending.delete(key);
        activeFilmstripFetches = Math.max(0, activeFilmstripFetches - 1);
      });
  }, []);

  const requestHoverThumbnail = useCallback((assetId: string, bucketUs: TimeUs) => {
    if (!isTauriRuntime()) return;
    const key = `${assetId}:${bucketUs}`;
    if (hoverThumbUrls.has(key)) return;
    if (hoverInFlightRef.current) {
      hoverPendingRef.current = { assetId, bucketUs };
      return;
    }
    hoverInFlightRef.current = true;
    void api
      .getAssetThumbnailUrl(assetId, bucketUs, 240, 135)
      .then((url) => {
        hoverThumbUrls.set(key, url);
        if (hoverThumbUrls.size > MAX_HOVER_THUMB_CACHE) {
          const oldest = hoverThumbUrls.keys().next().value;
          if (oldest) {
            const oldUrl = hoverThumbUrls.get(oldest);
            hoverThumbUrls.delete(oldest);
            if (oldUrl) URL.revokeObjectURL(oldUrl);
          }
        }
        setHoverPreview((prev) => {
          if (!prev || prev.assetId !== assetId) return prev;
          if (prev.bucketUs === bucketUs || !prev.thumbUrl) {
            return { ...prev, thumbUrl: url };
          }
          return prev;
        });
      })
      .catch(() => {
        // ignore transient decode miss while scrubbing rapidly
      })
      .finally(() => {
        hoverInFlightRef.current = false;
        const next = hoverPendingRef.current;
        hoverPendingRef.current = null;
        if (next) {
          requestHoverThumbnail(next.assetId, next.bucketUs);
        }
      });
  }, []);

  const getSnapPoints = useCallback(
    (excludeClipIds?: Set<string>, excludeMarkerId?: string): TimeUs[] => {
      const pts: TimeUs[] = [0, playheadUs];
      for (const m of markers) {
        if (m.id === excludeMarkerId) continue;
        pts.push(m.timeUs);
      }
      for (const track of tracks) {
        for (const c of track.clips) {
          if (excludeClipIds?.has(c.id)) continue;
          pts.push(c.timelineStartUs);
          pts.push(c.timelineStartUs + c.durationUs);
        }
      }
      return pts;
    },
    [tracks, markers, playheadUs]
  );

  const applySnap = useCallback(
    (
      rawUs: TimeUs,
      excludeClipIds?: Set<string>,
      excludeMarkerId?: string
    ): { snapped: TimeUs; guide: TimeUs | null } => {
      if (!snapEnabled) return { snapped: Math.max(0, rawUs), guide: null };
      const thresholdUs = (SNAP_THRESHOLD_PX / zoomPxPerSec) * US_PER_SEC;
      let best = Math.max(0, rawUs);
      let bestDist = thresholdUs + 1;
      let guide: TimeUs | null = null;
      for (const pt of getSnapPoints(excludeClipIds, excludeMarkerId)) {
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

  // Resolve internal MediaBin drag hover over canvas
  const computeInternalDropPreview = useCallback(() => {
    if (!activeDrag || !canvasRef.current) return null;
    const rect = canvasRef.current.getBoundingClientRect();
    const lx = activeDrag.clientX - rect.left;
    const ly = activeDrag.clientY - rect.top;
    if (lx < 0 || lx > rect.width || ly < 0 || ly > rect.height) return null;

    const tIdx = Math.floor((ly - RULER_HEIGHT - 4) / (TRACK_HEIGHT + TRACK_GAP));
    const hoveredTrack = tIdx >= 0 && tIdx < tracks.length ? tracks[tIdx] : null;
    const { payload } = activeDrag;

    if (payload.kind === "asset" || payload.kind === "text") {
      const reqKind: TrackKind =
        payload.kind === "text"
          ? "text"
          : payload.mediaKind === "audio"
            ? "audio"
            : "video";
      const targetTrack =
        hoveredTrack && hoveredTrack.kind === reqKind && !hoveredTrack.locked
          ? hoveredTrack
          : tracks.find((t) => t.kind === reqKind && !t.locked) ?? null;
      const targetTrackIdx = targetTrack
        ? tracks.findIndex((t) => t.id === targetTrack.id)
        : Math.max(0, Math.min(tracks.length - 1, tIdx));
      const { snapped, guide } = applySnap(xToUs(lx));
      return {
        mode: "place" as const,
        trackId: targetTrack?.id ?? null,
        trackIdx: targetTrackIdx,
        startUs: snapped,
        durationUs: payload.kind === "text" ? 4_000_000 : payload.durationUs,
        guide,
      };
    }

    // Transition / Filter / LUT -> target hovered visual clip
    if (hoveredTrack && !hoveredTrack.locked) {
      for (const clip of hoveredTrack.clips) {
        if (clip.kind !== "video" && clip.kind !== "image") continue;
        const cx = usToX(clip.timelineStartUs);
        const cw = Math.max(8, (clip.durationUs / US_PER_SEC) * zoomPxPerSec);
        if (lx >= cx && lx <= cx + cw) {
          return {
            mode: "apply" as const,
            clip,
            trackIdx: tIdx,
          };
        }
      }
    }
    return null;
  }, [activeDrag, tracks, applySnap, xToUs, usToX, zoomPxPerSec]);

  // Global listeners to track and drop MediaBin internal drags onto TimelineCanvas
  useEffect(() => {
    if (!activeDrag) return;
    const onMove = (e: PointerEvent) => {
      updateInternalDrag(e.clientX, e.clientY);
    };
    const onUp = () => {
      const preview = computeInternalDropPreview();
      const drag = useEditorStore.getState().activeDrag;
      endInternalDrag();
      if (!preview || !drag) return;

      const { payload } = drag;
      if (preview.mode === "place") {
        if (payload.kind === "asset") {
          void addAssetToTimeline(payload.assetId, preview.startUs, preview.trackId);
        } else if (payload.kind === "text") {
          void addTextClipAtPlayhead(payload.preset, preview.startUs, preview.trackId);
        }
      } else if (preview.mode === "apply") {
        const clip = preview.clip;
        if (payload.kind === "transition") {
          void dispatchEdit({
            type: "updateClipTransition",
            clipId: clip.id,
            transitionIn: { kind: payload.transitionKind, durationUs: 600_000 },
          });
          selectClip(clip.id);
          setInspectorTab("video");
          showToast(`已为「${clip.name}」添加转场：${payload.label}`, "success");
        } else if (payload.kind === "filter") {
          void dispatchEdit({
            type: "updateClipColor",
            clipId: clip.id,
            color: payload.color,
          });
          selectClip(clip.id);
          setInspectorTab("color");
          showToast(`已应用调色：${payload.label}`, "success");
        } else if (payload.kind === "lut") {
          void dispatchEdit({
            type: "updateClipColor",
            clipId: clip.id,
            color: {
              ...clip.color,
              lutPath: payload.lutSpec,
              lutIntensity: clip.color.lutIntensity > 0 ? clip.color.lutIntensity : 1,
            },
          });
          selectClip(clip.id);
          setInspectorTab("color");
          showToast(`已应用 3D LUT：${payload.label}`, "success");
        }
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [
    activeDrag,
    updateInternalDrag,
    endInternalDrag,
    computeInternalDropPreview,
    addAssetToTimeline,
    addTextClipAtPlayhead,
    dispatchEdit,
    selectClip,
    setInspectorTab,
    showToast,
  ]);

  // High-DPI Canvas 2D Render Pass
  const drawTimeline = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const w = viewportSize.width;
    const h = Math.max(
      viewportSize.height,
      RULER_HEIGHT + tracks.length * (TRACK_HEIGHT + TRACK_GAP) + 32
    );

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
    const startSec = Math.max(
      0,
      Math.floor(scrollX / zoomPxPerSec / targetSecStep) * targetSecStep
    );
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

      ctx.strokeStyle = "rgba(255,255,255,0.03)";
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT);
      ctx.lineTo(x, h);
      ctx.stroke();

      ctx.fillStyle = "#8B93A7";
      ctx.fillText(formatTimecode(s * US_PER_SEC, fps), x + 4, 5);
    }

    const drag = dragRef.current;
    const selectedSet = new Set(selectedClipIds);
    const missingSet = new Set(missingAssetIds);
    const dropPreview = computeInternalDropPreview();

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
        let startUs = clip.timelineStartUs;
        let durUs = clip.durationUs;
        let targetTrackIdx = tIdx;

        if (drag && drag.mode === "move") {
          if (drag.multiOrig && drag.multiOrig.length > 1) {
            const entry = drag.multiOrig.find((m) => m.clipId === clip.id);
            if (entry) {
              startUs = Math.max(0, entry.startUs + (drag.multiDeltaUs ?? 0));
              if (clip.id === drag.clipId && drag.previewTrackIndex !== undefined) {
                targetTrackIdx = drag.previewTrackIndex;
              }
            }
          } else if (drag.clipId === clip.id) {
            if (drag.previewStartUs !== undefined) startUs = drag.previewStartUs;
            if (drag.previewTrackIndex !== undefined) targetTrackIdx = drag.previewTrackIndex;
          }
        } else if (
          drag &&
          (drag.mode === "trim-left" || drag.mode === "trim-right") &&
          drag.clipId === clip.id
        ) {
          if (drag.previewStartUs !== undefined) startUs = drag.previewStartUs;
          if (drag.previewDurationUs !== undefined) durUs = drag.previewDurationUs;
        }

        const cy = RULER_HEIGHT + 4 + targetTrackIdx * (TRACK_HEIGHT + TRACK_GAP) + 3;
        const ch = TRACK_HEIGHT - 6;
        const cx = usToX(startUs);
        const cw = Math.max(8, (durUs / US_PER_SEC) * zoomPxPerSec);

        if (cx + cw < 0 || cx > w) continue;

        const isSelected = selectedSet.has(clip.id);
        const isPrimary = clip.id === selectedClipId;
        const isMissing = clip.assetId ? missingSet.has(clip.assetId) : false;
        const isDropTarget =
          dropPreview?.mode === "apply" && dropPreview.clip.id === clip.id;

        const fill = isMissing
          ? "#3B1B1E"
          : clip.freezeFrame
            ? "#1A2E4C"
            : clip.kind === "audio"
              ? "#123D2B"
              : clip.kind === "text"
                ? "#422E0D"
                : "#17314A";
        const border = isDropTarget
          ? "#FACC15"
          : isSelected
            ? "#00D1FF"
            : isMissing
              ? "#F43F5E"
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

        // Filmstrip thumbnails for video & image clips
        if (
          (clip.kind === "video" || clip.kind === "image") &&
          clip.assetId &&
          !isMissing &&
          cw >= 24
        ) {
          const tileW = Math.max(44, Math.round((ch - 14) * (16 / 9)));
          const visStart = Math.max(cx, 0);
          const visEnd = Math.min(cx + cw, w);
          const firstTileIdx = Math.max(0, Math.floor((visStart - cx) / tileW));
          const lastTileIdx = Math.ceil((visEnd - cx) / tileW);
          ctx.save();
          ctx.globalAlpha = 0.5;
          for (let ti = firstTileIdx; ti < lastTileIdx; ti++) {
            const tx = cx + ti * tileW;
            const localSec = (ti * tileW) / zoomPxPerSec;
            let srcUs = clip.sourceInUs;
            if (!clip.freezeFrame && clip.kind === "video") {
              const span = Math.round(clip.durationUs * clip.speed);
              const off = Math.round(localSec * US_PER_SEC * clip.speed);
              srcUs = clip.reversed
                ? clip.sourceInUs + Math.max(0, span - off)
                : clip.sourceInUs + off;
            }
            const bucketUs =
              clip.kind === "image"
                ? 0
                : Math.max(0, Math.floor(srcUs / 500_000) * 500_000);
            const key = `${clip.assetId}:${bucketUs}`;
            const img = filmstripImages.get(key);
            if (img) {
              ctx.drawImage(img, tx, cy + 16, tileW, ch - 16);
            } else {
              requestFilmstripTile(clip.assetId, bucketUs);
            }
          }
          ctx.restore();
        }

        // Draw audio waveform peaks inside Audio clips (or Video clips with attached audio)
        const wf = clip.assetId ? waveforms[clip.assetId] : undefined;
        const showWaveform =
          wf &&
          wf.peaks.length > 0 &&
          !clip.freezeFrame &&
          (clip.kind === "audio" || (clip.kind === "video" && !clip.audioDetached));

        if (showWaveform && wf) {
          const waveTop = clip.kind === "audio" ? cy + 14 : cy + ch * 0.56;
          const waveHeight = clip.kind === "audio" ? ch - 18 : ch * 0.4;
          const midY = waveTop + waveHeight * 0.5;

          ctx.fillStyle =
            clip.kind === "audio"
              ? "rgba(52, 211, 153, 0.72)"
              : "rgba(56, 189, 248, 0.45)";

          const stepPx = 2;
          const startDrawX = Math.max(0, Math.floor(cx));
          const endDrawX = Math.min(w, Math.ceil(cx + cw));
          const clipSourceSpanSec = (clip.durationUs / US_PER_SEC) * clip.speed;
          for (let px = startDrawX; px < endDrawX; px += stepPx) {
            const localTimelineSec = (px - cx) / zoomPxPerSec;
            const offsetSec = localTimelineSec * clip.speed;
            const srcSec = clip.reversed
              ? clip.sourceInUs / US_PER_SEC + Math.max(0, clipSourceSpanSec - offsetSec)
              : clip.sourceInUs / US_PER_SEC + offsetSec;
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
        ctx.fillStyle = "rgba(10, 12, 18, 0.55)";
        ctx.fillRect(cx, cy, cw, 16);
        ctx.fillStyle = border;
        ctx.globalAlpha = 0.3;
        ctx.fillRect(cx, cy, cw, 16);
        ctx.globalAlpha = 1;

        // Clip label
        ctx.fillStyle = "#F1F5F9";
        ctx.font = "500 11px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textBaseline = "middle";
        const badge = clip.speed !== 1 ? ` ${clip.speed.toFixed(1)}x` : "";
        const detachedMark = clip.audioDetached && !clip.freezeFrame ? " [静音]" : "";
        const linkMark = clip.linkedClipId ? " [关联]" : "";
        const revMark = clip.reversed ? " [倒放]" : "";
        const freezeMark = clip.freezeFrame ? " [定格]" : "";
        const missingMark = isMissing ? " [缺失]" : "";
        ctx.fillText(
          `${clip.name}${badge}${revMark}${freezeMark}${detachedMark}${linkMark}${missingMark}`,
          cx + 8,
          cy + 9
        );

        // Transition indicator on left edge
        if (clip.transitionIn) {
          const trW = Math.min(
            cw * 0.5,
            Math.max(12, (clip.transitionIn.durationUs / US_PER_SEC) * zoomPxPerSec)
          );
          ctx.fillStyle = "rgba(0, 209, 255, 0.28)";
          ctx.fillRect(cx, cy, trW, ch);
          ctx.fillStyle = "#00D1FF";
          ctx.fillRect(cx, cy, 3, ch);
        }

        // Interactive keyframe diamonds along clip bottom
        const kfOffsets = getUniqueKeyframeOffsets(clip);
        for (const origOffset of kfOffsets) {
          const isKfDragged =
            drag &&
            drag.mode === "keyframe" &&
            drag.clipId === clip.id &&
            drag.origKfOffsetUs !== undefined &&
            Math.abs(drag.origKfOffsetUs - origOffset) < 1_000;
          const displayOffset =
            isKfDragged && drag.previewKfOffsetUs !== undefined
              ? drag.previewKfOffsetUs
              : origOffset;
          const isKfSelected =
            selectedKeyframe !== null &&
            selectedKeyframe.clipId === clip.id &&
            Math.abs(selectedKeyframe.timeOffsetUs - origOffset) < 1_000;

          const kx = cx + (displayOffset / US_PER_SEC) * zoomPxPerSec;
          const ky = cy + ch - 8;
          const r = isKfSelected ? 5.5 : 4.5;

          ctx.fillStyle = isKfSelected ? "#00D1FF" : "#FACC15";
          ctx.beginPath();
          ctx.moveTo(kx, ky - r);
          ctx.lineTo(kx + r, ky);
          ctx.lineTo(kx, ky + r);
          ctx.lineTo(kx - r, ky);
          ctx.closePath();
          ctx.fill();

          if (isKfSelected) {
            ctx.strokeStyle = "#FFFFFF";
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
        }

        ctx.restore();

        // Outer border & trim handles
        ctx.strokeStyle = border;
        ctx.lineWidth = isDropTarget ? 2.5 : isSelected ? 2 : 1;
        ctx.beginPath();
        ctx.roundRect(cx, cy, cw, ch, 6);
        ctx.stroke();

        if (isPrimary) {
          ctx.fillStyle = "#00D1FF";
          ctx.fillRect(cx + 2, cy + ch * 0.28, 3, ch * 0.44);
          ctx.fillRect(cx + cw - 5, cy + ch * 0.28, 3, ch * 0.44);
        }
      }
    });

    // Draw internal drag-and-drop ghost clip preview
    if (dropPreview?.mode === "place" && activeDrag) {
      const gy = RULER_HEIGHT + 4 + dropPreview.trackIdx * (TRACK_HEIGHT + TRACK_GAP) + 3;
      const gh = TRACK_HEIGHT - 6;
      const gx = usToX(dropPreview.startUs);
      const gw = Math.max(24, (dropPreview.durationUs / US_PER_SEC) * zoomPxPerSec);

      ctx.save();
      ctx.fillStyle = "rgba(0, 209, 255, 0.22)";
      ctx.strokeStyle = "#00D1FF";
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.roundRect(gx, gy, gw, gh, 6);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#E0F7FF";
      ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText(`+ ${activeDrag.payload.label}`, gx + 8, gy + gh / 2);
      ctx.restore();

      if (dropPreview.guide !== null) {
        const sx = Math.round(usToX(dropPreview.guide)) + 0.5;
        ctx.strokeStyle = "#00D1FF";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, RULER_HEIGHT);
        ctx.lineTo(sx, h);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Draw Marquee selection rectangle
    if (
      drag &&
      drag.mode === "marquee" &&
      drag.startLocalX !== undefined &&
      drag.startLocalY !== undefined &&
      drag.curLocalX !== undefined &&
      drag.curLocalY !== undefined
    ) {
      const rx = Math.min(drag.startLocalX, drag.curLocalX);
      const ry = Math.min(drag.startLocalY, drag.curLocalY);
      const rw = Math.abs(drag.curLocalX - drag.startLocalX);
      const rh = Math.abs(drag.curLocalY - drag.startLocalY);
      ctx.save();
      ctx.fillStyle = "rgba(0, 209, 255, 0.14)";
      ctx.strokeStyle = "#00D1FF";
      ctx.lineWidth = 1;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      ctx.restore();
    }

    // Draw Timeline Markers on ruler & subtle vertical guide lines across tracks
    for (const marker of markers) {
      const isMarkerDragged =
        drag && drag.mode === "marker" && drag.markerId === marker.id;
      const mTime =
        isMarkerDragged && drag.previewMarkerTimeUs !== undefined
          ? drag.previewMarkerTimeUs
          : marker.timeUs;
      const mx = Math.round(usToX(mTime)) + 0.5;
      if (mx < -60 || mx > w + 60) continue;

      const isSelected = marker.id === selectedMarkerId;

      ctx.save();
      ctx.strokeStyle = marker.color;
      ctx.globalAlpha = isSelected ? 0.65 : 0.28;
      ctx.lineWidth = isSelected ? 1.5 : 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(mx, RULER_HEIGHT);
      ctx.lineTo(mx, h);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      ctx.save();
      ctx.font = "600 9px -apple-system, BlinkMacSystemFont, sans-serif";
      const text = marker.label.slice(0, 12);
      const textW = ctx.measureText(text).width;
      const pillW = Math.max(14, textW + 10);
      const pillH = 14;
      const pillY = RULER_HEIGHT - pillH - 1;

      ctx.fillStyle = marker.color;
      ctx.beginPath();
      ctx.moveTo(mx, RULER_HEIGHT);
      ctx.lineTo(mx - 4, pillY + pillH - 2);
      ctx.lineTo(mx - 4, pillY);
      ctx.lineTo(mx + pillW - 4, pillY);
      ctx.lineTo(mx + pillW - 4, pillY + pillH - 2);
      ctx.lineTo(mx + 4, pillY + pillH - 2);
      ctx.closePath();
      ctx.fill();

      if (isSelected) {
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }

      ctx.fillStyle = "#0A0D14";
      ctx.textBaseline = "middle";
      ctx.fillText(text, mx + 1, pillY + pillH / 2 - 0.5);
      ctx.restore();
    }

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

    // Hover skimmer vertical guide line inside hovered video track
    if (hoverPreview && !drag && !activeDrag) {
      const hy = RULER_HEIGHT + 4 + hoverPreview.trackIdx * (TRACK_HEIGHT + TRACK_GAP);
      const hx = Math.round(hoverPreview.localX) + 0.5;
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx, hy + TRACK_HEIGHT);
      ctx.stroke();
      ctx.fillStyle = "#00D1FF";
      ctx.beginPath();
      ctx.moveTo(hx - 4, hy);
      ctx.lineTo(hx + 4, hy);
      ctx.lineTo(hx, hy + 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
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
    markers,
    scrollX,
    zoomPxPerSec,
    usToX,
    fps,
    selectedClipId,
    selectedClipIds,
    selectedKeyframe,
    selectedMarkerId,
    missingAssetIds,
    activeDrag,
    computeInternalDropPreview,
    waveforms,
    playheadUs,
    filmstripTick,
    requestFilmstripTile,
    hoverPreview,
  ]);

  useEffect(() => {
    drawTimeline();
  }, [drawTimeline]);

  // Hit test markers on the ruler
  const hitTestMarker = (localX: number, localY: number): TimelineMarker | null => {
    if (localY > RULER_HEIGHT + 2) return null;
    for (let i = markers.length - 1; i >= 0; i--) {
      const m = markers[i];
      const mx = usToX(m.timeUs);
      const pillW = Math.max(18, Math.min(12, m.label.length) * 8 + 14);
      if (localX >= mx - 6 && localX <= mx + pillW) {
        return m;
      }
    }
    return null;
  };

  // Hit test keyframe diamonds along clip bottom
  const hitTestKeyframe = (
    localX: number,
    localY: number
  ): { trackIdx: number; clip: Clip; offsetUs: TimeUs } | null => {
    if (localY < RULER_HEIGHT) return null;
    const tIdx = Math.floor((localY - RULER_HEIGHT - 4) / (TRACK_HEIGHT + TRACK_GAP));
    if (tIdx < 0 || tIdx >= tracks.length) return null;
    const track = tracks[tIdx];
    const cy = RULER_HEIGHT + 4 + tIdx * (TRACK_HEIGHT + TRACK_GAP) + 3;
    const ch = TRACK_HEIGHT - 6;
    const ky = cy + ch - 8;
    if (Math.abs(localY - ky) > KF_HIT_RADIUS_PX) return null;

    for (const clip of track.clips) {
      const cx = usToX(clip.timelineStartUs);
      for (const offsetUs of getUniqueKeyframeOffsets(clip)) {
        const kx = cx + (offsetUs / US_PER_SEC) * zoomPxPerSec;
        if (Math.abs(localX - kx) <= KF_HIT_RADIUS_PX) {
          return { trackIdx: tIdx, clip, offsetUs };
        }
      }
    }
    return null;
  };

  // Hit test clips (and left transition strip)
  const hitTestClip = (
    localX: number,
    localY: number
  ): {
    trackIdx: number;
    clip: Clip;
    edge: "left" | "right" | "transition" | "body";
  } | null => {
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
        if (clip.transitionIn) {
          const trW = Math.min(
            cw * 0.5,
            Math.max(12, (clip.transitionIn.durationUs / US_PER_SEC) * zoomPxPerSec)
          );
          if (localX <= cx + trW) {
            return { trackIdx: tIdx, clip, edge: "transition" };
          }
        }
        return { trackIdx: tIdx, clip, edge: "body" };
      }
    }
    return null;
  };

  const openMarkerEditor = (marker: TimelineMarker) => {
    const mx = Math.max(12, Math.min(viewportSize.width - 230, usToX(marker.timeUs)));
    setEditingMarker({
      id: marker.id,
      label: marker.label,
      color: marker.color,
      x: mx,
    });
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    setEditingMarker(null);
    setHoverPreview(null);
    canvas.setPointerCapture(e.pointerId);

    // 1. Ruler markers
    const hitMarker = hitTestMarker(x, y);
    if (hitMarker) {
      selectMarker(hitMarker.id);
      setPlayhead(hitMarker.timeUs);
      dragRef.current = {
        mode: "marker",
        markerId: hitMarker.id,
        origMarkerTimeUs: hitMarker.timeUs,
        previewMarkerTimeUs: hitMarker.timeUs,
        startClientX: e.clientX,
        startClientY: e.clientY,
        snapLineUs: null,
      };
      return;
    }

    if (y <= RULER_HEIGHT) {
      selectMarker(null);
      setPlayhead(xToUs(x));
      dragRef.current = {
        mode: "scrub",
        startClientX: e.clientX,
        startClientY: e.clientY,
      };
      return;
    }

    // 2. Keyframe diamonds
    const hitKf = hitTestKeyframe(x, y);
    if (hitKf) {
      const track = tracks[hitKf.trackIdx];
      selectClip(hitKf.clip.id, track.id);
      selectKeyframe({ clipId: hitKf.clip.id, timeOffsetUs: hitKf.offsetUs });
      setPlayhead(hitKf.clip.timelineStartUs + hitKf.offsetUs);
      if (track.locked) return;
      dragRef.current = {
        mode: "keyframe",
        clipId: hitKf.clip.id,
        origStartUs: hitKf.clip.timelineStartUs,
        origDurationUs: hitKf.clip.durationUs,
        origKfOffsetUs: hitKf.offsetUs,
        previewKfOffsetUs: hitKf.offsetUs,
        startClientX: e.clientX,
        startClientY: e.clientY,
        snapLineUs: null,
      };
      return;
    }

    // 3. Clips
    const hit = hitTestClip(x, y);
    if (!hit) {
      selectClip(null, null);
      setPlayhead(xToUs(x));
      dragRef.current = {
        mode: "marquee",
        startClientX: e.clientX,
        startClientY: e.clientY,
        startLocalX: x,
        startLocalY: y,
        curLocalX: x,
        curLocalY: y,
      };
      return;
    }

    const track = tracks[hit.trackIdx];
    let nextSelectedIds = selectedClipIds;
    if (e.shiftKey) {
      toggleClipSelection(hit.clip.id, track.id);
      return;
    } else if (!selectedClipIds.includes(hit.clip.id)) {
      selectClip(hit.clip.id, track.id);
      nextSelectedIds = [hit.clip.id];
    }

    if (hit.edge === "transition") {
      setInspectorTab("video");
      showToast("可在右侧检视器调整转场类型、时长或移除", "info");
    }
    if (track.locked) return;

    const multiOrig =
      hit.edge === "body" && nextSelectedIds.length > 1
        ? tracks.flatMap((t, ti) =>
            t.locked
              ? []
              : t.clips
                  .filter((c) => nextSelectedIds.includes(c.id))
                  .map((c) => ({
                    clipId: c.id,
                    trackIndex: ti,
                    startUs: c.timelineStartUs,
                  }))
          )
        : undefined;

    dragRef.current = {
      mode:
        hit.edge === "left"
          ? "trim-left"
          : hit.edge === "right"
            ? "trim-right"
            : "move",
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
      multiOrig,
      multiDeltaUs: 0,
      snapLineUs: null,
    };
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hitMarker = hitTestMarker(x, y);
    if (hitMarker) {
      selectMarker(hitMarker.id);
      openMarkerEditor(hitMarker);
    }
  };

  const onContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hitMarker = hitTestMarker(x, y);
    if (hitMarker) {
      e.preventDefault();
      selectMarker(hitMarker.id);
      openMarkerEditor(hitMarker);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // Hover skim thumbnail preview when moving over a video track clip (without active drag)
    if (!drag) {
      if (activeDrag || editingMarker) {
        if (hoverPreview) setHoverPreview(null);
        return;
      }
      const hit = hitTestClip(x, y);
      const track = hit ? tracks[hit.trackIdx] : null;
      const missingSet = new Set(missingAssetIds);
      if (
        hit &&
        track &&
        track.kind === "video" &&
        (hit.clip.kind === "video" || hit.clip.kind === "image") &&
        hit.clip.assetId &&
        !missingSet.has(hit.clip.assetId)
      ) {
        const timelineUs = Math.max(
          hit.clip.timelineStartUs,
          Math.min(hit.clip.timelineStartUs + hit.clip.durationUs, xToUs(x))
        );
        const sourceUs = resolveClipSourceTimeUs(hit.clip, timelineUs);
        const bucketUs =
          hit.clip.kind === "image"
            ? 0
            : Math.max(0, Math.floor(sourceUs / 250_000) * 250_000);
        const thumbUrl = findNearestCachedHoverThumb(
          hit.clip.assetId,
          bucketUs,
          thumbnails[hit.clip.assetId]
        );
        requestHoverThumbnail(hit.clip.assetId, bucketUs);
        const trackTopInCanvas =
          RULER_HEIGHT + 4 + hit.trackIdx * (TRACK_HEIGHT + TRACK_GAP);
        setHoverPreview({
          clipId: hit.clip.id,
          assetId: hit.clip.assetId,
          clipName: hit.clip.name,
          reversed: hit.clip.reversed,
          freezeFrame: hit.clip.freezeFrame,
          timelineUs,
          sourceUs,
          bucketUs,
          localX: x,
          trackIdx: hit.trackIdx,
          clientX: e.clientX,
          anchorTopY: rect.top + trackTopInCanvas,
          thumbUrl,
        });
      } else if (hoverPreview) {
        setHoverPreview(null);
      }
      return;
    }

    if (drag.mode === "scrub") {
      setPlayhead(xToUs(x));
      return;
    }

    if (drag.mode === "marquee") {
      drag.curLocalX = x;
      drag.curLocalY = y;
      const rx1 = Math.min(drag.startLocalX ?? x, x);
      const rx2 = Math.max(drag.startLocalX ?? x, x);
      const ry1 = Math.min(drag.startLocalY ?? y, y);
      const ry2 = Math.max(drag.startLocalY ?? y, y);
      if (Math.hypot(rx2 - rx1, ry2 - ry1) >= 5) {
        const hitIds: string[] = [];
        tracks.forEach((track, tIdx) => {
          const cy1 = RULER_HEIGHT + 4 + tIdx * (TRACK_HEIGHT + TRACK_GAP) + 3;
          const cy2 = cy1 + TRACK_HEIGHT - 6;
          if (cy2 < ry1 || cy1 > ry2) return;
          for (const clip of track.clips) {
            const cx1 = usToX(clip.timelineStartUs);
            const cx2 = cx1 + Math.max(8, (clip.durationUs / US_PER_SEC) * zoomPxPerSec);
            if (cx2 >= rx1 && cx1 <= rx2) {
              hitIds.push(clip.id);
            }
          }
        });
        selectClips(hitIds);
      }
      setDragTick((v) => v + 1);
      drawTimeline();
      return;
    }

    const dxPx = e.clientX - drag.startClientX;
    const deltaUs = Math.round((dxPx / zoomPxPerSec) * US_PER_SEC);

    if (drag.mode === "marker" && drag.origMarkerTimeUs !== undefined) {
      const rawTime = Math.max(0, drag.origMarkerTimeUs + deltaUs);
      const { snapped, guide } = applySnap(rawTime, undefined, drag.markerId);
      drag.previewMarkerTimeUs = snapped;
      drag.snapLineUs = guide;
      setDragTick((v) => v + 1);
      drawTimeline();
      return;
    }

    if (
      drag.mode === "keyframe" &&
      drag.origKfOffsetUs !== undefined &&
      drag.origStartUs !== undefined &&
      drag.origDurationUs !== undefined
    ) {
      const rawOffset = Math.max(
        0,
        Math.min(drag.origDurationUs, drag.origKfOffsetUs + deltaUs)
      );
      const rawAbs = drag.origStartUs + rawOffset;
      const exclude = drag.clipId ? new Set([drag.clipId]) : undefined;
      const { snapped, guide } = applySnap(rawAbs, exclude);
      const snappedOffset = Math.max(
        0,
        Math.min(drag.origDurationUs, snapped - drag.origStartUs)
      );
      drag.previewKfOffsetUs = snappedOffset;
      drag.snapLineUs = guide;
      setDragTick((v) => v + 1);
      drawTimeline();
      return;
    }

    if (
      drag.mode === "move" &&
      drag.origStartUs !== undefined &&
      drag.origTrackIndex !== undefined
    ) {
      const exclude = new Set(
        drag.multiOrig && drag.multiOrig.length > 1
          ? drag.multiOrig.map((m) => m.clipId)
          : drag.clipId
            ? [drag.clipId]
            : []
      );
      const minGroupStart = drag.multiOrig
        ? Math.min(...drag.multiOrig.map((m) => m.startUs))
        : drag.origStartUs;
      const clampedDelta = Math.max(-minGroupStart, deltaUs);
      const rawStart = Math.max(0, drag.origStartUs + clampedDelta);
      const { snapped, guide } = applySnap(rawStart, exclude);
      const snappedDelta = Math.max(-minGroupStart, snapped - drag.origStartUs);

      const dyTracks = Math.round(
        (e.clientY - drag.startClientY) / (TRACK_HEIGHT + TRACK_GAP)
      );
      const candidateTrack = Math.max(
        0,
        Math.min(tracks.length - 1, drag.origTrackIndex + dyTracks)
      );
      const origKind = tracks[drag.origTrackIndex]?.kind;
      const targetTrackIdx =
        tracks[candidateTrack]?.kind === origKind && !tracks[candidateTrack]?.locked
          ? candidateTrack
          : drag.origTrackIndex;

      drag.previewStartUs = Math.max(0, drag.origStartUs + snappedDelta);
      drag.multiDeltaUs = snappedDelta;
      drag.previewTrackIndex = targetTrackIdx;
      drag.snapLineUs = guide;
      setDragTick((v) => v + 1);
      drawTimeline();
    } else if (
      drag.mode === "trim-right" &&
      drag.origDurationUs !== undefined &&
      drag.origStartUs !== undefined
    ) {
      const rawEnd = Math.max(
        drag.origStartUs + 100_000,
        drag.origStartUs + drag.origDurationUs + deltaUs
      );
      const exclude = drag.clipId ? new Set([drag.clipId]) : undefined;
      const { snapped, guide } = applySnap(rawEnd, exclude);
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
      const minStart = Math.max(
        0,
        drag.origStartUs - Math.round(drag.origSourceInUs / (drag.speed ?? 1))
      );
      const rawStart = Math.max(minStart, Math.min(maxStart, drag.origStartUs + deltaUs));
      const exclude = drag.clipId ? new Set([drag.clipId]) : undefined;
      const { snapped, guide } = applySnap(rawStart, exclude);
      const clampedStart = Math.max(minStart, Math.min(maxStart, snapped));
      const shift = clampedStart - drag.origStartUs;
      drag.previewStartUs = clampedStart;
      drag.previewDurationUs = origEnd - clampedStart;
      drag.previewSourceInUs = Math.max(
        0,
        drag.origSourceInUs + Math.round(shift * (drag.speed ?? 1))
      );
      drag.snapLineUs = guide;
      setDragTick((v) => v + 1);
      drawTimeline();
    }
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.mode === "scrub" || drag.mode === "marquee") {
      drawTimeline();
      return;
    }

    if (
      drag.mode === "marker" &&
      drag.markerId &&
      drag.previewMarkerTimeUs !== undefined &&
      drag.previewMarkerTimeUs !== drag.origMarkerTimeUs
    ) {
      void dispatchEdit({
        type: "updateMarker",
        markerId: drag.markerId,
        timeUs: drag.previewMarkerTimeUs,
      });
      setPlayhead(drag.previewMarkerTimeUs);
      drawTimeline();
      return;
    }

    if (
      drag.mode === "keyframe" &&
      drag.clipId &&
      drag.origKfOffsetUs !== undefined &&
      drag.previewKfOffsetUs !== undefined &&
      drag.origStartUs !== undefined &&
      Math.abs(drag.previewKfOffsetUs - drag.origKfOffsetUs) >= 1_000
    ) {
      const newOffset = drag.previewKfOffsetUs;
      void dispatchEdit({
        type: "moveKeyframesAtTime",
        clipId: drag.clipId,
        fromOffsetUs: drag.origKfOffsetUs,
        toOffsetUs: newOffset,
      });
      selectKeyframe({ clipId: drag.clipId, timeOffsetUs: newOffset });
      setPlayhead(drag.origStartUs + newOffset);
      drawTimeline();
      return;
    }

    if (!drag.clipId) {
      drawTimeline();
      return;
    }

    if (drag.mode === "move") {
      if (drag.multiOrig && drag.multiOrig.length > 1) {
        const delta = drag.multiDeltaUs ?? 0;
        if (delta !== 0) {
          const moves: ClipMoveItem[] = drag.multiOrig
            .map((m) => {
              const t = tracks[m.trackIndex];
              if (!t) return null;
              return {
                clipId: m.clipId,
                targetTrackId: t.id,
                newStartUs: Math.max(0, m.startUs + delta),
              };
            })
            .filter((x): x is ClipMoveItem => x !== null);
          if (moves.length > 0) {
            void dispatchEdit({ type: "moveClips", moves });
          }
        }
      } else if (
        drag.previewStartUs !== undefined &&
        drag.previewTrackIndex !== undefined
      ) {
        const targetTrack = tracks[drag.previewTrackIndex];
        if (
          targetTrack &&
          (drag.previewStartUs !== drag.origStartUs ||
            drag.previewTrackIndex !== drag.origTrackIndex)
        ) {
          void dispatchEdit({
            type: "moveClip",
            clipId: drag.clipId,
            targetTrackId: targetTrack.id,
            newStartUs: drag.previewStartUs,
          });
        }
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
    setHoverPreview(null);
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
      !selectedClip.freezeFrame &&
      selectedClip.assetId &&
      project?.assets[selectedClip.assetId]?.hasAudio
  );

  const toggleTrackFlag = (
    track: Track,
    key: "muted" | "solo" | "locked" | "visible"
  ) => {
    void dispatchEdit({
      type: "setTrackFlags",
      trackId: track.id,
      [key]: !track[key],
    });
  };

  const addTrack = (kind: TrackKind) => {
    void dispatchEdit({ type: "addTrack", kind, name: null });
  };

  const commitTrackRename = (trackId: string) => {
    const trimmed = editingTrackName.trim();
    setEditingTrackId(null);
    if (!trimmed) return;
    void dispatchEdit({ type: "renameTrack", trackId, name: trimmed });
  };

  const handleRemoveTrack = (track: Track) => {
    if (track.locked || tracks.length <= 1) return;
    void dispatchEdit({ type: "removeTrack", trackId: track.id });
    showToast(`已删除轨道「${track.name}」（可 ⌘Z 撤销）`, "info");
  };

  const saveMarkerEdit = () => {
    if (!editingMarker) return;
    void dispatchEdit({
      type: "updateMarker",
      markerId: editingMarker.id,
      label: editingMarker.label,
      color: editingMarker.color,
    });
    setEditingMarker(null);
  };

  const removeEditingMarker = () => {
    if (!editingMarker) return;
    void dispatchEdit({
      type: "removeMarker",
      markerId: editingMarker.id,
    });
    selectMarker(null);
    setEditingMarker(null);
  };

  return (
    <section className="h-[300px] shrink-0 bg-studio-panel border-t border-studio-border flex flex-col select-none">
      {/* Timeline Action Toolbar */}
      <div className="h-10 px-3 border-b border-studio-border flex items-center justify-between shrink-0 gap-2 overflow-x-auto">
        <div className="flex items-center gap-1 shrink-0">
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

          <div className="h-4 w-px bg-studio-border mx-1" />

          <button
            onClick={() => void splitAtPlayhead()}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs text-studio-text bg-studio-elevated hover:bg-studio-hover border border-studio-border transition"
            title="在播放头处分割片段 (B)；按 ⇧B 全轨分割"
          >
            <Scissors className="w-3.5 h-3.5 text-[#00D1FF]" />
            分割
          </button>

          <button
            onClick={() => void splitAllAtPlayhead()}
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-studio-muted hover:text-[#00D1FF] hover:bg-studio-elevated transition"
            title="全轨分割播放头处所有片段 (⇧B)"
          >
            全轨
          </button>

          <button
            disabled={selectedClipIds.length === 0}
            onClick={copySelectedClips}
            className="p-1.5 rounded text-studio-muted hover:text-studio-text hover:bg-studio-elevated disabled:opacity-30 transition"
            title="复制选中片段 (⌘C / ⌘V 粘贴 / ⌘D 复刻)"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>

          <button
            disabled={
              selectedClipIds.length === 0 && !selectedKeyframe && !selectedMarkerId
            }
            onClick={() => void deleteSelected(false)}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs text-studio-muted hover:text-rose-400 hover:bg-studio-elevated disabled:opacity-30 transition"
            title="删除选中项 (Delete；Shift+Delete 波纹删除)"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => void addMarkerAtPlayhead()}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 transition"
            title="在播放头位置添加标记点 (M)"
          >
            <Flag className="w-3.5 h-3.5" />
            打标
          </button>

          <button
            onClick={() => void freezeFrameAtPlayhead()}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30 transition"
            title="在播放头位置插入 2s 视频定格帧"
          >
            <Snowflake className="w-3.5 h-3.5" />
            定格
          </button>

          <button
            disabled={
              !selectedClip ||
              (selectedClip.kind !== "video" && selectedClip.kind !== "audio") ||
              selectedClip.freezeFrame
            }
            onClick={() => void toggleReverseSelected()}
            className={`flex items-center gap-1 px-2 py-1 rounded text-xs border disabled:opacity-30 transition ${
              selectedClip?.reversed
                ? "bg-purple-500/25 text-purple-200 border-purple-400/60"
                : "bg-studio-elevated text-studio-muted border-studio-border hover:text-purple-300"
            }`}
            title="开启 / 关闭选中片段倒放"
          >
            <Rewind className="w-3.5 h-3.5" />
            倒放
          </button>

          <button
            disabled={!canDetachSelected}
            onClick={() => selectedClip && void detachAudio(selectedClip.id)}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 disabled:opacity-30 disabled:cursor-not-allowed transition"
            title="将选中视频的内嵌音轨分离到独立音频轨"
          >
            <Music className="w-3.5 h-3.5" />
            分离音频
          </button>

          <div className="h-4 w-px bg-studio-border mx-1" />

          <button
            onClick={() => addTrack("video")}
            className="flex items-center gap-0.5 px-1.5 py-1 rounded text-[11px] text-studio-muted hover:text-sky-300 hover:bg-studio-elevated transition"
            title="新增视频轨"
          >
            <Plus className="w-3 h-3" />
            视频
          </button>
          <button
            onClick={() => addTrack("audio")}
            className="flex items-center gap-0.5 px-1.5 py-1 rounded text-[11px] text-studio-muted hover:text-emerald-300 hover:bg-studio-elevated transition"
            title="新增音频轨"
          >
            <Plus className="w-3 h-3" />
            音频
          </button>
          <button
            onClick={() => addTrack("text")}
            className="flex items-center gap-0.5 px-1.5 py-1 rounded text-[11px] text-studio-muted hover:text-amber-300 hover:bg-studio-elevated transition"
            title="新增文字轨"
          >
            <Plus className="w-3 h-3" />
            文字
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {selectedClipIds.length > 1 && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#00D1FF]/15 text-[#00D1FF] border border-[#00D1FF]/30">
              已选 {selectedClipIds.length} 段
            </span>
          )}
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

          <div className="flex items-center gap-1.5 ml-1">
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
              className="w-20 h-1.5"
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
        <div className="w-[204px] shrink-0 bg-studio-panel border-r border-studio-border flex flex-col overflow-y-auto">
          <div className="h-[28px] shrink-0 border-b border-studio-border px-3 flex items-center justify-between text-[10px] font-mono text-studio-muted">
            <span>总长 {formatTimecode(durationUs, fps)}</span>
            {markers.length > 0 && (
              <span className="text-amber-400">{markers.length} 标记</span>
            )}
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
              const isRenaming = editingTrackId === track.id;

              return (
                <div
                  key={track.id}
                  style={{ height: TRACK_HEIGHT }}
                  className="px-2 flex items-center justify-between bg-[#12151D] border-y border-studio-border/40 relative gap-1"
                >
                  <span className={`absolute left-0 top-1 bottom-1 w-1 rounded-r ${stripe}`} />
                  <div className="flex items-center gap-1.5 min-w-0 pl-1.5 flex-1">
                    <TrackIcon className="w-3.5 h-3.5 text-studio-muted shrink-0" />
                    {isRenaming ? (
                      <input
                        autoFocus
                        value={editingTrackName}
                        onChange={(e) => setEditingTrackName(e.target.value)}
                        onBlur={() => commitTrackRename(track.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitTrackRename(track.id);
                          if (e.key === "Escape") setEditingTrackId(null);
                        }}
                        className="w-full px-1 py-0.5 text-[11px] bg-studio-elevated border border-[#00D1FF] rounded text-studio-text focus:outline-none"
                      />
                    ) : (
                      <span
                        onDoubleClick={() => {
                          setEditingTrackId(track.id);
                          setEditingTrackName(track.name);
                        }}
                        className="text-[11px] font-medium text-studio-text truncate cursor-text"
                        title="双击重命名轨道"
                      >
                        {track.name}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    {(track.kind === "video" || track.kind === "text") && (
                      <button
                        onClick={() => toggleTrackFlag(track, "visible")}
                        className={`p-1 rounded ${
                          track.visible
                            ? "text-studio-muted hover:text-studio-text"
                            : "text-rose-400"
                        }`}
                        title="显示 / 隐藏轨道"
                      >
                        {track.visible ? (
                          <Eye className="w-3 h-3" />
                        ) : (
                          <EyeOff className="w-3 h-3" />
                        )}
                      </button>
                    )}
                    {(track.kind === "audio" || track.kind === "video") && (
                      <>
                        <button
                          onClick={() => toggleTrackFlag(track, "muted")}
                          className={`p-1 rounded ${
                            track.muted
                              ? "text-rose-400"
                              : "text-studio-muted hover:text-studio-text"
                          }`}
                          title="静音轨道 (Mute)"
                        >
                          {track.muted ? (
                            <VolumeX className="w-3 h-3" />
                          ) : (
                            <Volume2 className="w-3 h-3" />
                          )}
                        </button>
                        <button
                          onClick={() => toggleTrackFlag(track, "solo")}
                          className={`w-4 h-4 rounded text-[9px] font-bold flex items-center justify-center transition ${
                            track.solo
                              ? "bg-amber-400 text-[#0B0D12]"
                              : "text-studio-muted hover:text-amber-300 hover:bg-studio-elevated"
                          }`}
                          title="独奏轨道 (Solo)"
                        >
                          S
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => toggleTrackFlag(track, "locked")}
                      className={`p-1 rounded ${
                        track.locked
                          ? "text-amber-400"
                          : "text-studio-muted hover:text-studio-text"
                      }`}
                      title="锁定 / 解锁轨道"
                    >
                      {track.locked ? (
                        <Lock className="w-3 h-3" />
                      ) : (
                        <Unlock className="w-3 h-3" />
                      )}
                    </button>
                    <button
                      disabled={track.locked || tracks.length <= 1}
                      onClick={() => handleRemoveTrack(track)}
                      className="p-1 rounded text-studio-muted hover:text-rose-400 disabled:opacity-20 transition"
                      title="删除轨道"
                    >
                      <Trash2 className="w-3 h-3" />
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
            onPointerLeave={() => {
              hoverPendingRef.current = null;
              setHoverPreview(null);
            }}
            onDoubleClick={onDoubleClick}
            onContextMenu={onContextMenu}
            className="block w-full cursor-pointer"
            style={{
              height: Math.max(
                viewportSize.height,
                RULER_HEIGHT + tracks.length * (TRACK_HEIGHT + TRACK_GAP) + 32
              ),
            }}
          />

          {/* Floating Video Track Hover-Scrub Thumbnail Preview */}
          {hoverPreview && !activeDrag && (
            <div
              style={{
                left: Math.max(
                  12,
                  Math.min(
                    (typeof window !== "undefined" ? window.innerWidth : 1200) - 224,
                    hoverPreview.clientX - 106
                  )
                ),
                top: Math.max(12, hoverPreview.anchorTopY - 154),
              }}
              className="fixed z-50 pointer-events-none w-[212px] rounded-lg bg-[#0B0D13]/95 border border-[#00D1FF]/60 shadow-2xl shadow-black/80 overflow-hidden backdrop-blur-md"
            >
              <div className="relative aspect-video bg-black flex items-center justify-center overflow-hidden">
                {hoverPreview.thumbUrl ? (
                  <img
                    src={hoverPreview.thumbUrl}
                    alt={hoverPreview.clipName}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <Film className="w-6 h-6 text-studio-muted/50" />
                )}
                <div className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 border border-white/10 font-mono text-[10px] text-[#00D1FF]">
                  {formatTimecode(hoverPreview.timelineUs, fps)}
                </div>
              </div>
              <div className="px-2 py-1 flex items-center justify-between gap-1.5 text-[10px] bg-studio-panel/95 border-t border-studio-border/70">
                <span className="text-studio-text truncate font-medium">
                  {hoverPreview.clipName}
                </span>
                <span className="font-mono text-studio-muted shrink-0">
                  {hoverPreview.freezeFrame
                    ? "定格"
                    : hoverPreview.reversed
                      ? "倒放"
                      : formatTimecode(hoverPreview.sourceUs, fps)}
                </span>
              </div>
            </div>
          )}

          {/* Floating Marker Editor Popover */}
          {editingMarker && (
            <div
              style={{ left: editingMarker.x, top: RULER_HEIGHT + 6 }}
              className="absolute z-30 w-56 p-3 rounded-lg bg-studio-panel/95 border border-studio-border shadow-2xl backdrop-blur-md flex flex-col gap-2.5"
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-studio-text">
                <span className="flex items-center gap-1">
                  <Flag className="w-3 h-3 text-amber-400" />
                  编辑标记点
                </span>
                <button
                  onClick={() => setEditingMarker(null)}
                  className="text-studio-muted hover:text-studio-text"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <input
                autoFocus
                value={editingMarker.label}
                onChange={(e) =>
                  setEditingMarker({ ...editingMarker, label: e.target.value })
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveMarkerEdit();
                  if (e.key === "Escape") setEditingMarker(null);
                }}
                placeholder="标记备注（如：副歌/转场）"
                className="w-full px-2 py-1 rounded bg-studio-elevated border border-studio-border text-xs text-studio-text focus:outline-none focus:border-[#00D1FF]"
              />
              <div className="flex items-center gap-1.5">
                {MARKER_COLORS.map((c) => (
                  <button
                    key={c}
                    onClick={() => setEditingMarker({ ...editingMarker, color: c })}
                    style={{ backgroundColor: c }}
                    className={`w-5 h-5 rounded-full transition ${
                      editingMarker.color === c
                        ? "ring-2 ring-white scale-110"
                        : "opacity-75 hover:opacity-100"
                    }`}
                  />
                ))}
              </div>
              <div className="flex items-center justify-between pt-1">
                <button
                  onClick={removeEditingMarker}
                  className="text-[11px] text-rose-400 hover:underline flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  删除
                </button>
                <button
                  onClick={saveMarkerEdit}
                  className="px-2.5 py-1 rounded text-[11px] font-medium bg-[#00D1FF] text-[#081018] hover:bg-[#33DBFF] transition"
                >
                  保存
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
