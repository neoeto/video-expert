import { useRef } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Crop,
  Diamond,
  Download,
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  Gauge,
  Layers,
  Link2,
  Music,
  Palette,
  Rewind,
  RotateCcw,
  Scissors,
  Sliders,
  Snowflake,
  Type,
  Unlink2,
  Volume2,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../../api/bridge";
import { type InspectorTab, useEditorStore } from "../../store/editorStore";
import type {
  BlendMode,
  Clip,
  ColorGrading,
  EasingKind,
  Keyframe,
  MaskShape,
  TextAlign,
  TimeUs,
  TransitionKind,
} from "../../types/editor";

const SPEED_PRESETS = [0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 4.0];

const BLEND_MODES: Array<{ value: BlendMode; label: string }> = [
  { value: "normal", label: "正常 Normal" },
  { value: "multiply", label: "正片叠底 Multiply" },
  { value: "screen", label: "滤色 Screen" },
  { value: "overlay", label: "叠加 Overlay" },
  { value: "softLight", label: "柔光 SoftLight" },
  { value: "add", label: "线性减淡 Add" },
  { value: "difference", label: "差值 Difference" },
];

const TRANSITION_OPTIONS: Array<{ value: TransitionKind; label: string }> = [
  { value: "crossDissolve", label: "叠化 Cross Dissolve" },
  { value: "wipeLeft", label: "左擦除 Wipe Left" },
  { value: "wipeRight", label: "右擦除 Wipe Right" },
  { value: "slideLeft", label: "左推入 Slide Left" },
  { value: "slideRight", label: "右推入 Slide Right" },
  { value: "zoomIn", label: "缩放叠化 Zoom In" },
];

const EASING_OPTIONS: Array<{ value: EasingKind; label: string }> = [
  { value: "linear", label: "线性 Linear" },
  { value: "easeIn", label: "缓入 EaseIn" },
  { value: "easeOut", label: "缓出 EaseOut" },
  { value: "easeInOut", label: "缓入缓出 EaseInOut" },
  { value: "hold", label: "定格 Hold" },
];

const BUILTIN_LUT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "无 3D LUT" },
  { value: "builtin://cinematic-teal-orange", label: "内置 · 电影青橙 (Teal & Orange)" },
  { value: "builtin://kodak-2383", label: "内置 · 柯达胶片 (Kodak 2383)" },
  { value: "builtin://fuji-velvia", label: "内置 · 富士反转 (Fuji Velvia)" },
  { value: "builtin://vintage-matte", label: "内置 · 复古哑光 (Vintage Matte)" },
  { value: "builtin://noir-cinema", label: "内置 · 银盐黑白 (Noir Cinema)" },
];

const KF_TOLERANCE_US = 25_000; // 25ms snap window for active keyframe detection

function interpolateKeyframesLocal(
  keyframes: Keyframe[] | undefined,
  localTimeUs: TimeUs,
  fallback: number
): number {
  if (!keyframes || keyframes.length === 0) return fallback;
  if (localTimeUs <= keyframes[0].timeOffsetUs) return keyframes[0].value;
  const last = keyframes[keyframes.length - 1];
  if (localTimeUs >= last.timeOffsetUs) return last.value;
  for (let i = 0; i < keyframes.length - 1; i++) {
    const a = keyframes[i];
    const b = keyframes[i + 1];
    if (localTimeUs >= a.timeOffsetUs && localTimeUs <= b.timeOffsetUs) {
      if (a.easing === "hold" || b.timeOffsetUs === a.timeOffsetUs) {
        return a.value;
      }
      const rawT =
        (localTimeUs - a.timeOffsetUs) / (b.timeOffsetUs - a.timeOffsetUs);
      let eased = rawT;
      if (a.easing === "easeIn") eased = rawT * rawT;
      else if (a.easing === "easeOut") eased = 1 - (1 - rawT) * (1 - rawT);
      else if (a.easing === "easeInOut") {
        eased =
          rawT < 0.5
            ? 2 * rawT * rawT
            : 1 - Math.pow(-2 * rawT + 2, 2) / 2;
      }
      return a.value + (b.value - a.value) * eased;
    }
  }
  return fallback;
}

interface KeyframeBinding {
  keyframes: Keyframe[];
  activeKf: Keyframe | null;
  prevKf: Keyframe | null;
  nextKf: Keyframe | null;
  onToggle: () => void;
  onJump: (offsetUs: TimeUs) => void;
  onChangeEasing: (easing: EasingKind) => void;
}

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  coalescePrefix: string;
  onChange: (val: number, coalesceKey: string | null) => void;
  kf?: KeyframeBinding;
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  suffix = "",
  coalescePrefix,
  onChange,
  kf,
}: SliderRowProps) {
  const gestureKeyRef = useRef<string | null>(null);

  const beginGesture = () => {
    gestureKeyRef.current = `${coalescePrefix}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;
  };
  const endGesture = () => {
    gestureKeyRef.current = null;
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11px] gap-1">
        <span className="text-studio-muted truncate">{label}</span>
        <div className="flex items-center gap-1 shrink-0">
          <span className="font-mono text-studio-text text-[10px]">
            {value.toFixed(step >= 1 ? 0 : 2)}
            {suffix}
          </span>
          {kf && (
            <div className="flex items-center gap-0.5 ml-0.5">
              <button
                disabled={!kf.prevKf}
                onClick={() => kf.prevKf && kf.onJump(kf.prevKf.timeOffsetUs)}
                className="p-0.5 rounded text-studio-muted hover:text-studio-text disabled:opacity-25 transition"
                title="跳转到上一个关键帧"
              >
                <ChevronLeft className="w-3 h-3" />
              </button>
              <button
                onClick={kf.onToggle}
                className={`p-0.5 rounded transition ${
                  kf.activeKf
                    ? "text-amber-400 hover:text-amber-300"
                    : kf.keyframes.length > 0
                      ? "text-[#00D1FF] hover:text-[#33DBFF]"
                      : "text-studio-muted/55 hover:text-[#00D1FF]"
                }`}
                title={
                  kf.activeKf
                    ? "删除当前播放头处的关键帧"
                    : "在当前播放头打关键帧"
                }
              >
                <Diamond className="w-3 h-3 fill-current" />
              </button>
              <button
                disabled={!kf.nextKf}
                onClick={() => kf.nextKf && kf.onJump(kf.nextKf.timeOffsetUs)}
                className="p-0.5 rounded text-studio-muted hover:text-studio-text disabled:opacity-25 transition"
                title="跳转到下一个关键帧"
              >
                <ChevronRight className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>
      </div>

      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={beginGesture}
        onPointerUp={endGesture}
        onBlur={endGesture}
        onChange={(e) => {
          const nextVal = parseFloat(e.target.value);
          if (!gestureKeyRef.current) {
            beginGesture();
          }
          onChange(nextVal, gestureKeyRef.current);
        }}
        className="w-full h-1.5 bg-studio-elevated rounded-lg cursor-pointer"
      />

      {kf?.activeKf && (
        <div className="flex items-center justify-between text-[10px] pl-1 pt-0.5 text-amber-300/90">
          <span>关键帧缓动</span>
          <select
            value={kf.activeKf.easing}
            onChange={(e) => kf.onChangeEasing(e.target.value as EasingKind)}
            className="px-1.5 py-0.5 rounded bg-studio-elevated border border-amber-400/30 text-[10px] text-amber-200 focus:outline-none"
          >
            {EASING_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

export function InspectorPanel() {
  const tab = useEditorStore((s) => s.inspectorTab);
  const setTab = useEditorStore((s) => s.setInspectorTab);
  const project = useEditorStore((s) => s.project);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const playheadUs = useEditorStore((s) => s.playheadUs);
  const dispatchEdit = useEditorStore((s) => s.dispatchEdit);
  const detachAudio = useEditorStore((s) => s.detachAudio);
  const freezeFrameAtPlayhead = useEditorStore((s) => s.freezeFrameAtPlayhead);
  const toggleReverseSelected = useEditorStore((s) => s.toggleReverseSelected);
  const openExportModal = useEditorStore((s) => s.openExportModal);
  const setPlayhead = useEditorStore((s) => s.setPlayhead);
  const showToast = useEditorStore((s) => s.showToast);

  let clip: Clip | null = null;
  if (project && selectedClipId) {
    for (const t of project.timeline.tracks) {
      const f = t.clips.find((c) => c.id === selectedClipId);
      if (f) {
        clip = f;
        break;
      }
    }
  }

  if (!clip) {
    return (
      <aside className="w-[320px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col p-4">
        <div className="text-xs font-semibold text-studio-text mb-3 pb-2 border-b border-studio-border">
          属性检视器
        </div>
        <div className="flex-1 flex flex-col items-center justify-center text-center text-xs text-studio-muted px-4 leading-relaxed">
          <Sliders className="w-8 h-8 mb-3 opacity-30" />
          点击时间轴上的任意片段，即可调整画面变换、GPU 调色与 3D LUT、转场时长、蒙版混合模式、关键帧缓动、变速、文字样式，或一键分离/提取音频。
        </div>
      </aside>
    );
  }

  const activeClip = clip;
  const asset = activeClip.assetId ? project?.assets[activeClip.assetId] : null;
  let linkedSibling: Clip | null = null;
  if (activeClip.linkedClipId && project) {
    for (const t of project.timeline.tracks) {
      const found = t.clips.find((c) => c.id === activeClip.linkedClipId);
      if (found) {
        linkedSibling = found;
        break;
      }
    }
  }

  const effectiveTab: InspectorTab =
    activeClip.kind === "text" && (tab === "audio" || tab === "color" || tab === "speed")
      ? "text"
      : activeClip.kind === "audio" && (tab === "video" || tab === "color" || tab === "text")
        ? "audio"
        : tab;

  const localOffsetUs = Math.max(
    0,
    Math.min(activeClip.durationUs, Math.round(playheadUs - activeClip.timelineStartUs))
  );

  const makeKeyframeBinding = (
    properties: string[],
    currentValue: number
  ): KeyframeBinding => {
    const primary = properties[0];
    const list = activeClip.keyframes[primary] ?? [];
    const activeKf =
      list.find((k) => Math.abs(k.timeOffsetUs - localOffsetUs) <= KF_TOLERANCE_US) ?? null;
    const prevKf =
      [...list]
        .reverse()
        .find((k) => k.timeOffsetUs < localOffsetUs - KF_TOLERANCE_US) ?? null;
    const nextKf =
      list.find((k) => k.timeOffsetUs > localOffsetUs + KF_TOLERANCE_US) ?? null;

    return {
      keyframes: list,
      activeKf,
      prevKf,
      nextKf,
      onJump: (offsetUs) => setPlayhead(activeClip.timelineStartUs + offsetUs),
      onToggle: () => {
        const gestureKey = `kf-toggle:${activeClip.id}:${primary}:${Date.now()}`;
        if (activeKf) {
          for (const prop of properties) {
            void dispatchEdit(
              {
                type: "removeKeyframe",
                clipId: activeClip.id,
                property: prop,
                timeOffsetUs: activeKf.timeOffsetUs,
              },
              { coalesceKey: gestureKey }
            );
          }
          showToast("已删除当前关键帧", "info");
        } else {
          for (const prop of properties) {
            void dispatchEdit(
              {
                type: "upsertKeyframe",
                clipId: activeClip.id,
                property: prop,
                keyframe: {
                  timeOffsetUs: localOffsetUs,
                  value: currentValue,
                  easing: "easeInOut",
                },
              },
              { coalesceKey: gestureKey }
            );
          }
          showToast("已在播放头添加关键帧", "success");
        }
      },
      onChangeEasing: (easing) => {
        if (!activeKf) return;
        const gestureKey = `kf-ease:${activeClip.id}:${primary}:${Date.now()}`;
        for (const prop of properties) {
          const propList = activeClip.keyframes[prop] ?? [];
          const match = propList.find(
            (k) => Math.abs(k.timeOffsetUs - activeKf.timeOffsetUs) <= KF_TOLERANCE_US
          );
          if (match) {
            void dispatchEdit(
              {
                type: "upsertKeyframe",
                clipId: activeClip.id,
                property: prop,
                keyframe: { ...match, easing },
              },
              { coalesceKey: gestureKey }
            );
          }
        }
      },
    };
  };

  // Syncs any active keyframe on `properties` when user adjusts a slider at a keyframed playhead position
  const syncKeyframeOnSlide = (
    properties: string[],
    value: number,
    coalesceKey: string | null
  ) => {
    for (const prop of properties) {
      const list = activeClip.keyframes[prop];
      if (!list || list.length === 0) continue;
      const existing = list.find(
        (k) => Math.abs(k.timeOffsetUs - localOffsetUs) <= KF_TOLERANCE_US
      );
      void dispatchEdit(
        {
          type: "upsertKeyframe",
          clipId: activeClip.id,
          property: prop,
          keyframe: {
            timeOffsetUs: existing ? existing.timeOffsetUs : localOffsetUs,
            value,
            easing: existing ? existing.easing : "easeInOut",
          },
        },
        { quiet: true, coalesceKey }
      );
    }
  };

  const resetColor = () => {
    const neutral: ColorGrading = {
      exposure: 0,
      brightness: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      vignette: 0,
      sharpen: 0,
      lutPath: null,
      lutIntensity: 1,
    };
    void dispatchEdit({
      type: "updateClipColor",
      clipId: activeClip.id,
      color: neutral,
    });
  };

  const handleImportCubeLut = async () => {
    if (!isTauriRuntime()) {
      showToast("请在桌面端 Tauri 运行时中导入 .cube 文件", "info");
      return;
    }
    try {
      const filePath = await api.pickLutFile();
      if (!filePath) return;
      const lutSize = await api.validateLutFile(filePath);
      const ok = await dispatchEdit({
        type: "updateClipColor",
        clipId: activeClip.id,
        color: {
          ...activeClip.color,
          lutPath: filePath,
          lutIntensity:
            activeClip.color.lutIntensity > 0 ? activeClip.color.lutIntensity : 1,
        },
      });
      if (ok) {
        showToast(`已加载 3D LUT (${lutSize}³)`, "success");
      }
    } catch (e) {
      showToast(`LUT 加载失败: ${String(e)}`, "error");
    }
  };

  const tabItems: Array<{
    id: InspectorTab;
    label: string;
    icon: typeof Sliders;
    show: boolean;
  }> = [
    { id: "video", label: "画面", icon: Sliders, show: activeClip.kind !== "audio" },
    {
      id: "color",
      label: "调色",
      icon: Palette,
      show: activeClip.kind === "video" || activeClip.kind === "image",
    },
    {
      id: "audio",
      label: "音频",
      icon: Volume2,
      show: activeClip.kind === "video" || activeClip.kind === "audio",
    },
    {
      id: "speed",
      label: "变速",
      icon: Gauge,
      show: activeClip.kind === "video" || activeClip.kind === "audio",
    },
    { id: "text", label: "文字", icon: Type, show: activeClip.kind === "text" },
  ];

  // Evaluate live values at playhead for keyframeable properties
  const evalScaleX = interpolateKeyframesLocal(
    activeClip.keyframes["transform.scaleX"],
    localOffsetUs,
    activeClip.transform.scaleX
  );
  const evalX = interpolateKeyframesLocal(
    activeClip.keyframes["transform.x"],
    localOffsetUs,
    activeClip.transform.x
  );
  const evalY = interpolateKeyframesLocal(
    activeClip.keyframes["transform.y"],
    localOffsetUs,
    activeClip.transform.y
  );
  const evalRot = interpolateKeyframesLocal(
    activeClip.keyframes["transform.rotationDeg"],
    localOffsetUs,
    activeClip.transform.rotationDeg
  );
  const evalOpacity = interpolateKeyframesLocal(
    activeClip.keyframes["transform.opacity"],
    localOffsetUs,
    activeClip.transform.opacity
  );

  const evalExposure = interpolateKeyframesLocal(
    activeClip.keyframes["color.exposure"],
    localOffsetUs,
    activeClip.color.exposure
  );
  const evalBrightness = interpolateKeyframesLocal(
    activeClip.keyframes["color.brightness"],
    localOffsetUs,
    activeClip.color.brightness
  );
  const evalContrast = interpolateKeyframesLocal(
    activeClip.keyframes["color.contrast"],
    localOffsetUs,
    activeClip.color.contrast
  );
  const evalSaturation = interpolateKeyframesLocal(
    activeClip.keyframes["color.saturation"],
    localOffsetUs,
    activeClip.color.saturation
  );
  const evalTemperature = interpolateKeyframesLocal(
    activeClip.keyframes["color.temperature"],
    localOffsetUs,
    activeClip.color.temperature
  );
  const evalTint = interpolateKeyframesLocal(
    activeClip.keyframes["color.tint"],
    localOffsetUs,
    activeClip.color.tint
  );
  const evalVignette = interpolateKeyframesLocal(
    activeClip.keyframes["color.vignette"],
    localOffsetUs,
    activeClip.color.vignette
  );
  const evalSharpen = interpolateKeyframesLocal(
    activeClip.keyframes["color.sharpen"],
    localOffsetUs,
    activeClip.color.sharpen
  );
  const evalLutIntensity = interpolateKeyframesLocal(
    activeClip.keyframes["color.lutIntensity"],
    localOffsetUs,
    activeClip.color.lutIntensity
  );
  const evalAudioVolume = interpolateKeyframesLocal(
    activeClip.keyframes["audio.volume"],
    localOffsetUs,
    activeClip.audio.volume
  );

  const isBuiltinLut =
    !activeClip.color.lutPath ||
    BUILTIN_LUT_OPTIONS.some((o) => o.value === activeClip.color.lutPath);
  const customLutFileName =
    activeClip.color.lutPath && !isBuiltinLut
      ? activeClip.color.lutPath.split(/[\\/]/).pop() ?? activeClip.color.lutPath
      : null;

  return (
    <aside className="w-[320px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col overflow-hidden">
      {/* Clip Title */}
      <div className="px-3.5 py-2.5 border-b border-studio-border flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-studio-text truncate">
            {activeClip.name}
          </div>
          <div className="text-[10px] text-studio-muted font-mono mt-0.5">
            {activeClip.kind.toUpperCase()} ·{" "}
            {(activeClip.durationUs / 1_000_000).toFixed(2)}s ·{" "}
            {activeClip.speed.toFixed(2)}x
          </div>
        </div>
        {linkedSibling && (
          <button
            onClick={() => {
              void dispatchEdit({ type: "unlinkClip", clipId: activeClip.id });
              showToast("已解除音视频关联", "info");
            }}
            className="shrink-0 flex items-center gap-1 px-2 py-1 rounded text-[10px] bg-sky-500/15 text-sky-300 border border-sky-500/30 hover:bg-sky-500/25 transition"
            title={`已关联：${linkedSibling.name}（点击解除关联）`}
          >
            <Unlink2 className="w-3 h-3" />
            解绑
          </button>
        )}
      </div>

      {/* Linked sibling hint */}
      {linkedSibling && (
        <div className="px-3.5 py-1.5 bg-sky-500/5 border-b border-studio-border/60 flex items-center gap-1.5 text-[10px] text-sky-300/90">
          <Link2 className="w-3 h-3 shrink-0" />
          <span className="truncate">已关联片段：{linkedSibling.name}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex border-b border-studio-border px-2 pt-1.5 gap-0.5">
        {tabItems
          .filter((t) => t.show)
          .map((t) => {
            const Icon = t.icon;
            const active = effectiveTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`flex-1 flex items-center justify-center gap-1 py-1.5 text-[11px] font-medium rounded-t border-b-2 transition ${
                  active
                    ? "text-[#00D1FF] border-[#00D1FF] bg-studio-elevated/60"
                    : "text-studio-muted border-transparent hover:text-studio-text"
                }`}
              >
                <Icon className="w-3 h-3" />
                {t.label}
              </button>
            );
          })}
      </div>

      {/* Inspector Content */}
      <div className="flex-1 overflow-y-auto p-3.5 flex flex-col gap-4">
        {effectiveTab === "video" && (
          <>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-studio-text">基础变换</span>
              <button
                onClick={() =>
                  void dispatchEdit({
                    type: "updateClipTransform",
                    clipId: activeClip.id,
                    transform: {
                      x: 0,
                      y: 0,
                      scaleX: 1,
                      scaleY: 1,
                      rotationDeg: 0,
                      anchorX: 0,
                      anchorY: 0,
                      opacity: 1,
                      flipH: false,
                      flipV: false,
                      cropLeft: 0,
                      cropRight: 0,
                      cropTop: 0,
                      cropBottom: 0,
                    },
                  })
                }
                className="text-[10px] text-studio-muted hover:text-[#00D1FF] flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                重置
              </button>
            </div>

            <SliderRow
              label="缩放 Scale"
              value={evalScaleX}
              min={0.1}
              max={3.0}
              step={0.01}
              suffix="x"
              coalescePrefix={`scale:${activeClip.id}`}
              kf={makeKeyframeBinding(
                ["transform.scaleX", "transform.scaleY"],
                evalScaleX
              )}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipTransform",
                    clipId: activeClip.id,
                    transform: { ...activeClip.transform, scaleX: v, scaleY: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["transform.scaleX", "transform.scaleY"], v, ck);
              }}
            />
            <SliderRow
              label="位置 X"
              value={evalX}
              min={-1.5}
              max={1.5}
              step={0.01}
              coalescePrefix={`posX:${activeClip.id}`}
              kf={makeKeyframeBinding(["transform.x"], evalX)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipTransform",
                    clipId: activeClip.id,
                    transform: { ...activeClip.transform, x: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["transform.x"], v, ck);
              }}
            />
            <SliderRow
              label="位置 Y"
              value={evalY}
              min={-1.5}
              max={1.5}
              step={0.01}
              coalescePrefix={`posY:${activeClip.id}`}
              kf={makeKeyframeBinding(["transform.y"], evalY)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipTransform",
                    clipId: activeClip.id,
                    transform: { ...activeClip.transform, y: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["transform.y"], v, ck);
              }}
            />
            <SliderRow
              label="旋转角度"
              value={evalRot}
              min={-180}
              max={180}
              step={1}
              suffix="°"
              coalescePrefix={`rot:${activeClip.id}`}
              kf={makeKeyframeBinding(["transform.rotationDeg"], evalRot)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipTransform",
                    clipId: activeClip.id,
                    transform: { ...activeClip.transform, rotationDeg: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["transform.rotationDeg"], v, ck);
              }}
            />
            <SliderRow
              label="不透明度"
              value={evalOpacity}
              min={0}
              max={1}
              step={0.01}
              coalescePrefix={`opacity:${activeClip.id}`}
              kf={makeKeyframeBinding(["transform.opacity"], evalOpacity)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipTransform",
                    clipId: activeClip.id,
                    transform: { ...activeClip.transform, opacity: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["transform.opacity"], v, ck);
              }}
            />

            {/* Flip H/V & Crop */}
            <div className="pt-2 border-t border-studio-border flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-studio-text flex items-center gap-1.5">
                  <Crop className="w-3.5 h-3.5 text-[#00D1FF]" />
                  镜像翻转与画面裁剪
                </span>
                {(activeClip.transform.cropLeft > 0 ||
                  activeClip.transform.cropRight > 0 ||
                  activeClip.transform.cropTop > 0 ||
                  activeClip.transform.cropBottom > 0) && (
                  <button
                    onClick={() =>
                      void dispatchEdit({
                        type: "updateClipTransform",
                        clipId: activeClip.id,
                        transform: {
                          ...activeClip.transform,
                          cropLeft: 0,
                          cropRight: 0,
                          cropTop: 0,
                          cropBottom: 0,
                        },
                      })
                    }
                    className="text-[10px] text-studio-muted hover:text-[#00D1FF]"
                  >
                    重置裁剪
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() =>
                    void dispatchEdit({
                      type: "updateClipTransform",
                      clipId: activeClip.id,
                      transform: {
                        ...activeClip.transform,
                        flipH: !activeClip.transform.flipH,
                      },
                    })
                  }
                  className={`py-1.5 px-2 rounded text-[11px] border flex items-center justify-center gap-1.5 transition ${
                    activeClip.transform.flipH
                      ? "border-[#00D1FF] bg-[#00D1FF]/15 text-[#00D1FF]"
                      : "border-studio-border bg-studio-elevated text-studio-muted hover:text-studio-text"
                  }`}
                >
                  <FlipHorizontal2 className="w-3.5 h-3.5" />
                  水平镜像
                </button>
                <button
                  onClick={() =>
                    void dispatchEdit({
                      type: "updateClipTransform",
                      clipId: activeClip.id,
                      transform: {
                        ...activeClip.transform,
                        flipV: !activeClip.transform.flipV,
                      },
                    })
                  }
                  className={`py-1.5 px-2 rounded text-[11px] border flex items-center justify-center gap-1.5 transition ${
                    activeClip.transform.flipV
                      ? "border-[#00D1FF] bg-[#00D1FF]/15 text-[#00D1FF]"
                      : "border-studio-border bg-studio-elevated text-studio-muted hover:text-studio-text"
                  }`}
                >
                  <FlipVertical2 className="w-3.5 h-3.5" />
                  垂直翻转
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <SliderRow
                  label="左裁 Left"
                  value={(activeClip.transform.cropLeft ?? 0) * 100}
                  min={0}
                  max={85}
                  step={1}
                  suffix="%"
                  coalescePrefix={`cropL:${activeClip.id}`}
                  onChange={(v, ck) =>
                    void dispatchEdit(
                      {
                        type: "updateClipTransform",
                        clipId: activeClip.id,
                        transform: { ...activeClip.transform, cropLeft: v / 100 },
                      },
                      { quiet: true, coalesceKey: ck }
                    )
                  }
                />
                <SliderRow
                  label="右裁 Right"
                  value={(activeClip.transform.cropRight ?? 0) * 100}
                  min={0}
                  max={85}
                  step={1}
                  suffix="%"
                  coalescePrefix={`cropR:${activeClip.id}`}
                  onChange={(v, ck) =>
                    void dispatchEdit(
                      {
                        type: "updateClipTransform",
                        clipId: activeClip.id,
                        transform: { ...activeClip.transform, cropRight: v / 100 },
                      },
                      { quiet: true, coalesceKey: ck }
                    )
                  }
                />
                <SliderRow
                  label="上裁 Top"
                  value={(activeClip.transform.cropTop ?? 0) * 100}
                  min={0}
                  max={85}
                  step={1}
                  suffix="%"
                  coalescePrefix={`cropT:${activeClip.id}`}
                  onChange={(v, ck) =>
                    void dispatchEdit(
                      {
                        type: "updateClipTransform",
                        clipId: activeClip.id,
                        transform: { ...activeClip.transform, cropTop: v / 100 },
                      },
                      { quiet: true, coalesceKey: ck }
                    )
                  }
                />
                <SliderRow
                  label="下裁 Bottom"
                  value={(activeClip.transform.cropBottom ?? 0) * 100}
                  min={0}
                  max={85}
                  step={1}
                  suffix="%"
                  coalescePrefix={`cropB:${activeClip.id}`}
                  onChange={(v, ck) =>
                    void dispatchEdit(
                      {
                        type: "updateClipTransform",
                        clipId: activeClip.id,
                        transform: { ...activeClip.transform, cropBottom: v / 100 },
                      },
                      { quiet: true, coalesceKey: ck }
                    )
                  }
                />
              </div>
            </div>

            {/* Transition In Editor (Video & Image clips) */}
            {(activeClip.kind === "video" || activeClip.kind === "image") && (
              <div className="pt-2 border-t border-studio-border flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-studio-text flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-[#00D1FF]" />
                    入场转场 (Transition In)
                  </span>
                  {activeClip.transitionIn && (
                    <button
                      onClick={() => {
                        void dispatchEdit({
                          type: "updateClipTransition",
                          clipId: activeClip.id,
                          transitionIn: null,
                        });
                        showToast("已移除入场转场", "info");
                      }}
                      className="text-[10px] text-rose-400 hover:underline"
                    >
                      移除转场
                    </button>
                  )}
                </div>

                <select
                  value={activeClip.transitionIn?.kind ?? ""}
                  onChange={(e) => {
                    const val = e.target.value as TransitionKind | "";
                    if (!val) {
                      void dispatchEdit({
                        type: "updateClipTransition",
                        clipId: activeClip.id,
                        transitionIn: null,
                      });
                    } else {
                      void dispatchEdit({
                        type: "updateClipTransition",
                        clipId: activeClip.id,
                        transitionIn: {
                          kind: val,
                          durationUs: activeClip.transitionIn?.durationUs ?? 600_000,
                        },
                      });
                    }
                  }}
                  className="w-full px-2.5 py-1.5 rounded bg-studio-elevated border border-studio-border text-xs text-studio-text"
                >
                  <option value="">无转场</option>
                  {TRANSITION_OPTIONS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>

                {activeClip.transitionIn && (
                  <SliderRow
                    label="转场时长"
                    value={activeClip.transitionIn.durationUs / 1_000_000}
                    min={0.2}
                    max={Math.min(3.0, Math.max(0.2, activeClip.durationUs / 1_000_000))}
                    step={0.05}
                    suffix="s"
                    coalescePrefix={`tr-dur:${activeClip.id}`}
                    onChange={(v, ck) =>
                      void dispatchEdit(
                        {
                          type: "updateClipTransition",
                          clipId: activeClip.id,
                          transitionIn: {
                            ...activeClip.transitionIn!,
                            durationUs: Math.round(v * 1_000_000),
                          },
                        },
                        { quiet: true, coalesceKey: ck }
                      )
                    }
                  />
                )}
              </div>
            )}

            {/* Blend Mode */}
            <div className="pt-2 border-t border-studio-border flex flex-col gap-2">
              <label className="text-[11px] font-semibold text-studio-text">
                混合模式 (Blend Mode)
              </label>
              <select
                value={activeClip.blendMode}
                onChange={(e) =>
                  void dispatchEdit({
                    type: "updateClipBlendMode",
                    clipId: activeClip.id,
                    blendMode: e.target.value as BlendMode,
                  })
                }
                className="w-full px-2.5 py-1.5 rounded bg-studio-elevated border border-studio-border text-xs text-studio-text"
              >
                {BLEND_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            {/* GPU Mask */}
            <div className="pt-2 border-t border-studio-border flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-studio-text">
                  GPU 蒙版 (Mask)
                </span>
                {activeClip.mask && (
                  <button
                    onClick={() =>
                      void dispatchEdit({
                        type: "updateClipMask",
                        clipId: activeClip.id,
                        mask: null,
                      })
                    }
                    className="text-[10px] text-rose-400 hover:underline"
                  >
                    移除蒙版
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(["linear", "circle", "rectangle"] as MaskShape[]).map((shape) => {
                  const active = activeClip.mask?.shape === shape;
                  const label =
                    shape === "linear" ? "线性" : shape === "circle" ? "圆形" : "矩形";
                  return (
                    <button
                      key={shape}
                      onClick={() =>
                        void dispatchEdit({
                          type: "updateClipMask",
                          clipId: activeClip.id,
                          mask: {
                            shape,
                            centerX: 0.5,
                            centerY: 0.5,
                            width: 0.6,
                            height: 0.6,
                            rotationDeg: 0,
                            feather: 0.08,
                            inverted: false,
                          },
                        })
                      }
                      className={`py-1.5 rounded text-[11px] border transition ${
                        active
                          ? "border-[#00D1FF] bg-[#00D1FF]/15 text-[#00D1FF]"
                          : "border-studio-border bg-studio-elevated text-studio-muted hover:text-studio-text"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {activeClip.mask && (
                <div className="flex flex-col gap-2.5 pt-1">
                  <SliderRow
                    label="蒙版宽度"
                    value={activeClip.mask.width}
                    min={0.05}
                    max={1.5}
                    step={0.01}
                    coalescePrefix={`mask-w:${activeClip.id}`}
                    onChange={(v, ck) =>
                      void dispatchEdit(
                        {
                          type: "updateClipMask",
                          clipId: activeClip.id,
                          mask: { ...activeClip.mask!, width: v },
                        },
                        { quiet: true, coalesceKey: ck }
                      )
                    }
                  />
                  <SliderRow
                    label="蒙版羽化"
                    value={activeClip.mask.feather}
                    min={0.001}
                    max={0.5}
                    step={0.01}
                    coalescePrefix={`mask-f:${activeClip.id}`}
                    onChange={(v, ck) =>
                      void dispatchEdit(
                        {
                          type: "updateClipMask",
                          clipId: activeClip.id,
                          mask: { ...activeClip.mask!, feather: v },
                        },
                        { quiet: true, coalesceKey: ck }
                      )
                    }
                  />
                  <label className="flex items-center gap-2 text-[11px] text-studio-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeClip.mask.inverted}
                      onChange={(e) =>
                        void dispatchEdit({
                          type: "updateClipMask",
                          clipId: activeClip.id,
                          mask: { ...activeClip.mask!, inverted: e.target.checked },
                        })
                      }
                    />
                    反转蒙版区域
                  </label>
                </div>
              )}
            </div>
          </>
        )}

        {effectiveTab === "color" && (
          <>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-studio-text">
                GPU 实时调色与锐化
              </span>
              <button
                onClick={resetColor}
                className="text-[10px] text-studio-muted hover:text-[#00D1FF] flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                重置全部
              </button>
            </div>

            {/* 3D LUT Box */}
            <div className="p-3 rounded-lg bg-amber-500/5 border border-amber-500/25 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-amber-300 flex items-center gap-1.5">
                  <Palette className="w-3.5 h-3.5" />
                  3D LUT 电影调色 (.cube)
                </span>
                {activeClip.color.lutPath && (
                  <button
                    onClick={() =>
                      void dispatchEdit({
                        type: "updateClipColor",
                        clipId: activeClip.id,
                        color: { ...activeClip.color, lutPath: null },
                      })
                    }
                    className="text-[10px] text-studio-muted hover:text-rose-400 flex items-center gap-0.5"
                  >
                    <X className="w-3 h-3" />
                    清除
                  </button>
                )}
              </div>

              <div className="flex gap-1.5">
                <select
                  value={isBuiltinLut ? (activeClip.color.lutPath ?? "") : "__custom__"}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "__custom__") return;
                    void dispatchEdit({
                      type: "updateClipColor",
                      clipId: activeClip.id,
                      color: {
                        ...activeClip.color,
                        lutPath: val || null,
                        lutIntensity:
                          activeClip.color.lutIntensity > 0
                            ? activeClip.color.lutIntensity
                            : 1,
                      },
                    });
                  }}
                  className="flex-1 min-w-0 px-2 py-1.5 rounded bg-studio-elevated border border-studio-border text-[11px] text-studio-text"
                >
                  {BUILTIN_LUT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {customLutFileName && (
                    <option value="__custom__">自定义: {customLutFileName}</option>
                  )}
                </select>
                <button
                  onClick={() => void handleImportCubeLut()}
                  className="shrink-0 px-2.5 py-1.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[11px] text-amber-200 flex items-center gap-1 transition"
                  title="导入本地 .cube 3D LUT 文件"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  .cube
                </button>
              </div>

              {activeClip.color.lutPath && (
                <SliderRow
                  label="LUT 强度"
                  value={evalLutIntensity * 100}
                  min={0}
                  max={100}
                  step={1}
                  suffix="%"
                  coalescePrefix={`lut-int:${activeClip.id}`}
                  kf={makeKeyframeBinding(["color.lutIntensity"], evalLutIntensity)}
                  onChange={(v, ck) => {
                    const norm = v / 100;
                    void dispatchEdit(
                      {
                        type: "updateClipColor",
                        clipId: activeClip.id,
                        color: { ...activeClip.color, lutIntensity: norm },
                      },
                      { quiet: true, coalesceKey: ck }
                    );
                    syncKeyframeOnSlide(["color.lutIntensity"], norm, ck);
                  }}
                />
              )}
            </div>

            <SliderRow
              label="曝光 Exposure"
              value={evalExposure}
              min={-2}
              max={2}
              step={0.02}
              coalescePrefix={`exp:${activeClip.id}`}
              kf={makeKeyframeBinding(["color.exposure"], evalExposure)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipColor",
                    clipId: activeClip.id,
                    color: { ...activeClip.color, exposure: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["color.exposure"], v, ck);
              }}
            />
            <SliderRow
              label="亮度 Brightness"
              value={evalBrightness}
              min={-0.6}
              max={0.6}
              step={0.01}
              coalescePrefix={`bri:${activeClip.id}`}
              kf={makeKeyframeBinding(["color.brightness"], evalBrightness)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipColor",
                    clipId: activeClip.id,
                    color: { ...activeClip.color, brightness: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["color.brightness"], v, ck);
              }}
            />
            <SliderRow
              label="对比度 Contrast"
              value={evalContrast}
              min={-0.8}
              max={1.0}
              step={0.01}
              coalescePrefix={`con:${activeClip.id}`}
              kf={makeKeyframeBinding(["color.contrast"], evalContrast)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipColor",
                    clipId: activeClip.id,
                    color: { ...activeClip.color, contrast: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["color.contrast"], v, ck);
              }}
            />
            <SliderRow
              label="饱和度 Saturation"
              value={evalSaturation}
              min={-1.0}
              max={1.0}
              step={0.01}
              coalescePrefix={`sat:${activeClip.id}`}
              kf={makeKeyframeBinding(["color.saturation"], evalSaturation)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipColor",
                    clipId: activeClip.id,
                    color: { ...activeClip.color, saturation: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["color.saturation"], v, ck);
              }}
            />
            <SliderRow
              label="色温 Temperature"
              value={evalTemperature}
              min={-1.0}
              max={1.0}
              step={0.01}
              coalescePrefix={`temp:${activeClip.id}`}
              kf={makeKeyframeBinding(["color.temperature"], evalTemperature)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipColor",
                    clipId: activeClip.id,
                    color: { ...activeClip.color, temperature: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["color.temperature"], v, ck);
              }}
            />
            <SliderRow
              label="色调 Tint"
              value={evalTint}
              min={-1.0}
              max={1.0}
              step={0.01}
              coalescePrefix={`tint:${activeClip.id}`}
              kf={makeKeyframeBinding(["color.tint"], evalTint)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipColor",
                    clipId: activeClip.id,
                    color: { ...activeClip.color, tint: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["color.tint"], v, ck);
              }}
            />
            <SliderRow
              label="锐化 Sharpen"
              value={evalSharpen}
              min={0}
              max={1}
              step={0.01}
              coalescePrefix={`sharpen:${activeClip.id}`}
              kf={makeKeyframeBinding(["color.sharpen"], evalSharpen)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipColor",
                    clipId: activeClip.id,
                    color: { ...activeClip.color, sharpen: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["color.sharpen"], v, ck);
              }}
            />
            <SliderRow
              label="暗角 Vignette"
              value={evalVignette}
              min={0}
              max={1}
              step={0.01}
              coalescePrefix={`vig:${activeClip.id}`}
              kf={makeKeyframeBinding(["color.vignette"], evalVignette)}
              onChange={(v, ck) => {
                void dispatchEdit(
                  {
                    type: "updateClipColor",
                    clipId: activeClip.id,
                    color: { ...activeClip.color, vignette: v },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["color.vignette"], v, ck);
              }}
            />
          </>
        )}

        {effectiveTab === "audio" && (
          <>
            {/* Audio Extraction Hero Box */}
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex flex-col gap-2">
              <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                <Music className="w-3.5 h-3.5" />
                音频提取与分离
              </div>

              {activeClip.kind === "video" && (
                <button
                  disabled={activeClip.audioDetached || !asset?.hasAudio}
                  onClick={() => void detachAudio(activeClip.id)}
                  className="w-full py-2 px-3 rounded-md text-xs font-medium bg-emerald-500 text-[#05180D] hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 transition"
                >
                  <Scissors className="w-3.5 h-3.5" />
                  {activeClip.audioDetached
                    ? "已分离到独立音频轨"
                    : !asset?.hasAudio
                      ? "该视频无内嵌音轨"
                      : "一键分离音频到时间轴"}
                </button>
              )}

              {activeClip.assetId && asset?.hasAudio && (
                <button
                  onClick={() =>
                    openExportModal("audio", {
                      assetId: activeClip.assetId,
                      startUs: activeClip.sourceInUs,
                      durationUs: Math.round(activeClip.durationUs * activeClip.speed),
                    })
                  }
                  className="w-full py-1.5 px-3 rounded-md text-xs font-medium bg-studio-elevated hover:bg-studio-hover text-emerald-300 border border-emerald-500/30 flex items-center justify-center gap-1.5 transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  提取该片段导出 WAV / MP3 / AAC
                </button>
              )}
            </div>

            <SliderRow
              label="音量 Volume"
              value={evalAudioVolume * 100}
              min={0}
              max={200}
              step={1}
              suffix="%"
              coalescePrefix={`vol:${activeClip.id}`}
              kf={makeKeyframeBinding(["audio.volume"], evalAudioVolume)}
              onChange={(v, ck) => {
                const gain = v / 100;
                void dispatchEdit(
                  {
                    type: "updateClipAudio",
                    clipId: activeClip.id,
                    audio: { ...activeClip.audio, volume: gain },
                  },
                  { quiet: true, coalesceKey: ck }
                );
                syncKeyframeOnSlide(["audio.volume"], gain, ck);
              }}
            />
            <SliderRow
              label="声像 Pan (左/右)"
              value={activeClip.audio.pan}
              min={-1}
              max={1}
              step={0.05}
              coalescePrefix={`pan:${activeClip.id}`}
              onChange={(v, ck) =>
                void dispatchEdit(
                  {
                    type: "updateClipAudio",
                    clipId: activeClip.id,
                    audio: { ...activeClip.audio, pan: v },
                  },
                  { quiet: true, coalesceKey: ck }
                )
              }
            />
            <SliderRow
              label="淡入时长 Fade In"
              value={activeClip.audio.fadeInUs / 1_000_000}
              min={0}
              max={5}
              step={0.1}
              suffix="s"
              coalescePrefix={`fadeIn:${activeClip.id}`}
              onChange={(v, ck) =>
                void dispatchEdit(
                  {
                    type: "updateClipAudio",
                    clipId: activeClip.id,
                    audio: {
                      ...activeClip.audio,
                      fadeInUs: Math.round(v * 1_000_000),
                    },
                  },
                  { quiet: true, coalesceKey: ck }
                )
              }
            />
            <SliderRow
              label="淡出时长 Fade Out"
              value={activeClip.audio.fadeOutUs / 1_000_000}
              min={0}
              max={5}
              step={0.1}
              suffix="s"
              coalescePrefix={`fadeOut:${activeClip.id}`}
              onChange={(v, ck) =>
                void dispatchEdit(
                  {
                    type: "updateClipAudio",
                    clipId: activeClip.id,
                    audio: {
                      ...activeClip.audio,
                      fadeOutUs: Math.round(v * 1_000_000),
                    },
                  },
                  { quiet: true, coalesceKey: ck }
                )
              }
            />
            <label className="flex items-center gap-2 text-xs text-studio-muted cursor-pointer">
              <input
                type="checkbox"
                checked={activeClip.audio.muted}
                onChange={(e) =>
                  void dispatchEdit({
                    type: "updateClipAudio",
                    clipId: activeClip.id,
                    audio: { ...activeClip.audio, muted: e.target.checked },
                  })
                }
              />
              静音此片段
            </label>
          </>
        )}

        {effectiveTab === "speed" && (
          <div className="flex flex-col gap-3">
            <SliderRow
              label="播放倍速 Speed"
              value={activeClip.speed}
              min={0.25}
              max={4.0}
              step={0.05}
              suffix="x"
              coalescePrefix={`speed:${activeClip.id}`}
              onChange={(v, ck) =>
                void dispatchEdit(
                  {
                    type: "setClipSpeed",
                    clipId: activeClip.id,
                    speed: v,
                  },
                  { quiet: true, coalesceKey: ck }
                )
              }
            />
            <div className="grid grid-cols-4 gap-1.5">
              {SPEED_PRESETS.map((sp) => (
                <button
                  key={sp}
                  onClick={() =>
                    void dispatchEdit({
                      type: "setClipSpeed",
                      clipId: activeClip.id,
                      speed: sp,
                    })
                  }
                  className={`py-1.5 rounded text-xs font-mono border transition ${
                    Math.abs(activeClip.speed - sp) < 0.02
                      ? "border-[#00D1FF] bg-[#00D1FF]/20 text-[#00D1FF]"
                      : "border-studio-border bg-studio-elevated text-studio-muted hover:text-studio-text"
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>

            {/* Reverse & Freeze Frame */}
            <div className="pt-3 border-t border-studio-border flex flex-col gap-2">
              <span className="text-[11px] font-semibold text-studio-text">
                时间特效（倒放 / 定格）
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  disabled={activeClip.freezeFrame}
                  onClick={() => void toggleReverseSelected()}
                  className={`py-2 px-2.5 rounded-md text-xs font-medium border flex items-center justify-center gap-1.5 disabled:opacity-35 transition ${
                    activeClip.reversed
                      ? "border-purple-400 bg-purple-500/20 text-purple-200"
                      : "border-studio-border bg-studio-elevated text-studio-muted hover:text-studio-text"
                  }`}
                >
                  <Rewind className="w-3.5 h-3.5" />
                  {activeClip.reversed ? "已开启倒放" : "片段倒放"}
                </button>
                {activeClip.kind === "video" && (
                  <button
                    onClick={() => void freezeFrameAtPlayhead()}
                    className="py-2 px-2.5 rounded-md text-xs font-medium border border-sky-500/35 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 flex items-center justify-center gap-1.5 transition"
                  >
                    <Snowflake className="w-3.5 h-3.5" />
                    插入定格帧
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {effectiveTab === "text" && activeClip.text && (
          <div className="flex flex-col gap-3">
            <label className="text-[11px] font-semibold text-studio-text">
              字幕文本内容
            </label>
            <textarea
              rows={3}
              value={activeClip.text.text}
              onChange={(e) =>
                void dispatchEdit(
                  {
                    type: "updateTextContent",
                    clipId: activeClip.id,
                    text: { ...activeClip.text!, text: e.target.value },
                  },
                  { coalesceKey: `text-edit:${activeClip.id}` }
                )
              }
              className="w-full p-2.5 rounded-md bg-studio-elevated border border-studio-border text-xs text-studio-text focus:outline-none focus:border-[#00D1FF]"
            />

            <SliderRow
              label="字号 Font Size"
              value={activeClip.text.fontSize}
              min={20}
              max={180}
              step={1}
              suffix="px"
              coalescePrefix={`font-size:${activeClip.id}`}
              onChange={(v, ck) =>
                void dispatchEdit(
                  {
                    type: "updateTextContent",
                    clipId: activeClip.id,
                    text: { ...activeClip.text!, fontSize: v },
                  },
                  { quiet: true, coalesceKey: ck }
                )
              }
            />
            <SliderRow
              label="描边宽度 Stroke"
              value={activeClip.text.strokeWidth}
              min={0}
              max={16}
              step={1}
              suffix="px"
              coalescePrefix={`stroke:${activeClip.id}`}
              onChange={(v, ck) =>
                void dispatchEdit(
                  {
                    type: "updateTextContent",
                    clipId: activeClip.id,
                    text: { ...activeClip.text!, strokeWidth: v },
                  },
                  { quiet: true, coalesceKey: ck }
                )
              }
            />

            <div className="grid grid-cols-3 gap-1.5">
              {(["left", "center", "right"] as TextAlign[]).map((align) => (
                <button
                  key={align}
                  onClick={() =>
                    void dispatchEdit({
                      type: "updateTextContent",
                      clipId: activeClip.id,
                      text: { ...activeClip.text!, align },
                    })
                  }
                  className={`py-1.5 rounded text-[11px] border transition ${
                    activeClip.text!.align === align
                      ? "border-amber-400 bg-amber-400/15 text-amber-300"
                      : "border-studio-border bg-studio-elevated text-studio-muted"
                  }`}
                >
                  {align === "left" ? "左对齐" : align === "center" ? "居中" : "右对齐"}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
