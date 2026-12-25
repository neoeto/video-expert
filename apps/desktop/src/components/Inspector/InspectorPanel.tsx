import { useState } from "react";
import {
  Diamond,
  Download,
  Gauge,
  Music,
  Palette,
  RotateCcw,
  Scissors,
  Sliders,
  Type,
  Volume2,
} from "lucide-react";
import { useEditorStore } from "../../store/editorStore";
import type {
  BlendMode,
  Clip,
  ColorGrading,
  MaskShape,
  TextAlign,
} from "../../types/editor";

type InspectorTab = "video" | "color" | "audio" | "speed" | "text";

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

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (val: number) => void;
  onKeyframe?: () => void;
  hasKeyframe?: boolean;
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  suffix = "",
  onChange,
  onKeyframe,
  hasKeyframe,
}: SliderRowProps) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-studio-muted">{label}</span>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-studio-text">
            {value.toFixed(step >= 1 ? 0 : 2)}
            {suffix}
          </span>
          {onKeyframe && (
            <button
              onClick={onKeyframe}
              className={`p-0.5 rounded transition ${
                hasKeyframe
                  ? "text-[#00D1FF]"
                  : "text-studio-muted/60 hover:text-[#00D1FF]"
              }`}
              title="在当前播放头打关键帧"
            >
              <Diamond className="w-3 h-3 fill-current" />
            </button>
          )}
        </div>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full h-1.5 bg-studio-elevated rounded-lg cursor-pointer"
      />
    </div>
  );
}

export function InspectorPanel() {
  const [tab, setTab] = useState<InspectorTab>("video");
  const project = useEditorStore((s) => s.project);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const playheadUs = useEditorStore((s) => s.playheadUs);
  const dispatchEdit = useEditorStore((s) => s.dispatchEdit);
  const detachAudio = useEditorStore((s) => s.detachAudio);
  const openExportModal = useEditorStore((s) => s.openExportModal);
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
          点击时间轴上的任意片段，即可调整画面变换、GPU 调色、蒙版混合模式、关键帧、变速、文字样式，或一键分离/提取音频。
        </div>
      </aside>
    );
  }

  const activeClip = clip;
  const asset = activeClip.assetId ? project?.assets[activeClip.assetId] : null;
  const effectiveTab: InspectorTab =
    activeClip.kind === "text" && tab === "audio"
      ? "text"
      : activeClip.kind === "audio" && (tab === "video" || tab === "color" || tab === "text")
        ? "audio"
        : tab;

  const addKeyframe = (property: string, value: number) => {
    const offset = Math.max(
      0,
      Math.min(activeClip.durationUs, playheadUs - activeClip.timelineStartUs)
    );
    void dispatchEdit({
      type: "upsertKeyframe",
      clipId: activeClip.id,
      property,
      keyframe: {
        timeOffsetUs: Math.round(offset),
        value,
        easing: "easeInOut",
      },
    });
    showToast(`已添加关键帧：${property}`, "success");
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

  const tabItems: Array<{ id: InspectorTab; label: string; icon: typeof Sliders; show: boolean }> = [
    { id: "video", label: "画面", icon: Sliders, show: activeClip.kind !== "audio" },
    { id: "color", label: "调色", icon: Palette, show: activeClip.kind === "video" || activeClip.kind === "image" },
    { id: "audio", label: "音频", icon: Volume2, show: activeClip.kind === "video" || activeClip.kind === "audio" },
    { id: "speed", label: "变速", icon: Gauge, show: activeClip.kind === "video" || activeClip.kind === "audio" },
    { id: "text", label: "文字", icon: Type, show: activeClip.kind === "text" },
  ];

  return (
    <aside className="w-[320px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col overflow-hidden">
      {/* Clip Title */}
      <div className="px-3.5 py-2.5 border-b border-studio-border flex items-center justify-between">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-studio-text truncate">
            {activeClip.name}
          </div>
          <div className="text-[10px] text-studio-muted font-mono mt-0.5">
            {activeClip.kind.toUpperCase()} · {(activeClip.durationUs / 1_000_000).toFixed(2)}s ·{" "}
            {activeClip.speed.toFixed(2)}x
          </div>
        </div>
      </div>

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
              value={activeClip.transform.scaleX}
              min={0.1}
              max={3.0}
              step={0.01}
              suffix="x"
              hasKeyframe={Boolean(activeClip.keyframes["transform.scaleX"]?.length)}
              onKeyframe={() => {
                addKeyframe("transform.scaleX", activeClip.transform.scaleX);
                addKeyframe("transform.scaleY", activeClip.transform.scaleY);
              }}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipTransform",
                  clipId: activeClip.id,
                  transform: { ...activeClip.transform, scaleX: v, scaleY: v },
                })
              }
            />
            <SliderRow
              label="位置 X"
              value={activeClip.transform.x}
              min={-1.5}
              max={1.5}
              step={0.01}
              hasKeyframe={Boolean(activeClip.keyframes["transform.x"]?.length)}
              onKeyframe={() => addKeyframe("transform.x", activeClip.transform.x)}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipTransform",
                  clipId: activeClip.id,
                  transform: { ...activeClip.transform, x: v },
                })
              }
            />
            <SliderRow
              label="位置 Y"
              value={activeClip.transform.y}
              min={-1.5}
              max={1.5}
              step={0.01}
              hasKeyframe={Boolean(activeClip.keyframes["transform.y"]?.length)}
              onKeyframe={() => addKeyframe("transform.y", activeClip.transform.y)}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipTransform",
                  clipId: activeClip.id,
                  transform: { ...activeClip.transform, y: v },
                })
              }
            />
            <SliderRow
              label="旋转角度"
              value={activeClip.transform.rotationDeg}
              min={-180}
              max={180}
              step={1}
              suffix="°"
              hasKeyframe={Boolean(activeClip.keyframes["transform.rotationDeg"]?.length)}
              onKeyframe={() =>
                addKeyframe("transform.rotationDeg", activeClip.transform.rotationDeg)
              }
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipTransform",
                  clipId: activeClip.id,
                  transform: { ...activeClip.transform, rotationDeg: v },
                })
              }
            />
            <SliderRow
              label="不透明度"
              value={activeClip.transform.opacity}
              min={0}
              max={1}
              step={0.01}
              hasKeyframe={Boolean(activeClip.keyframes["transform.opacity"]?.length)}
              onKeyframe={() =>
                addKeyframe("transform.opacity", activeClip.transform.opacity)
              }
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipTransform",
                  clipId: activeClip.id,
                  transform: { ...activeClip.transform, opacity: v },
                })
              }
            />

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
                    onChange={(v) =>
                      void dispatchEdit({
                        type: "updateClipMask",
                        clipId: activeClip.id,
                        mask: { ...activeClip.mask!, width: v },
                      })
                    }
                  />
                  <SliderRow
                    label="蒙版羽化"
                    value={activeClip.mask.feather}
                    min={0.001}
                    max={0.5}
                    step={0.01}
                    onChange={(v) =>
                      void dispatchEdit({
                        type: "updateClipMask",
                        clipId: activeClip.id,
                        mask: { ...activeClip.mask!, feather: v },
                      })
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
                GPU 实时调色
              </span>
              <button
                onClick={resetColor}
                className="text-[10px] text-studio-muted hover:text-[#00D1FF] flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                重置全部
              </button>
            </div>
            <SliderRow
              label="曝光 Exposure"
              value={activeClip.color.exposure}
              min={-2}
              max={2}
              step={0.02}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipColor",
                  clipId: activeClip.id,
                  color: { ...activeClip.color, exposure: v },
                })
              }
            />
            <SliderRow
              label="亮度 Brightness"
              value={activeClip.color.brightness}
              min={-0.6}
              max={0.6}
              step={0.01}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipColor",
                  clipId: activeClip.id,
                  color: { ...activeClip.color, brightness: v },
                })
              }
            />
            <SliderRow
              label="对比度 Contrast"
              value={activeClip.color.contrast}
              min={-0.8}
              max={1.0}
              step={0.01}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipColor",
                  clipId: activeClip.id,
                  color: { ...activeClip.color, contrast: v },
                })
              }
            />
            <SliderRow
              label="饱和度 Saturation"
              value={activeClip.color.saturation}
              min={-1.0}
              max={1.0}
              step={0.01}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipColor",
                  clipId: activeClip.id,
                  color: { ...activeClip.color, saturation: v },
                })
              }
            />
            <SliderRow
              label="色温 Temperature"
              value={activeClip.color.temperature}
              min={-1.0}
              max={1.0}
              step={0.01}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipColor",
                  clipId: activeClip.id,
                  color: { ...activeClip.color, temperature: v },
                })
              }
            />
            <SliderRow
              label="色调 Tint"
              value={activeClip.color.tint}
              min={-1.0}
              max={1.0}
              step={0.01}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipColor",
                  clipId: activeClip.id,
                  color: { ...activeClip.color, tint: v },
                })
              }
            />
            <SliderRow
              label="暗角 Vignette"
              value={activeClip.color.vignette}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipColor",
                  clipId: activeClip.id,
                  color: { ...activeClip.color, vignette: v },
                })
              }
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
              value={activeClip.audio.volume * 100}
              min={0}
              max={200}
              step={1}
              suffix="%"
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipAudio",
                  clipId: activeClip.id,
                  audio: { ...activeClip.audio, volume: v / 100 },
                })
              }
            />
            <SliderRow
              label="声像 Pan (左/右)"
              value={activeClip.audio.pan}
              min={-1}
              max={1}
              step={0.05}
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipAudio",
                  clipId: activeClip.id,
                  audio: { ...activeClip.audio, pan: v },
                })
              }
            />
            <SliderRow
              label="淡入时长 Fade In"
              value={activeClip.audio.fadeInUs / 1_000_000}
              min={0}
              max={5}
              step={0.1}
              suffix="s"
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipAudio",
                  clipId: activeClip.id,
                  audio: { ...activeClip.audio, fadeInUs: Math.round(v * 1_000_000) },
                })
              }
            />
            <SliderRow
              label="淡出时长 Fade Out"
              value={activeClip.audio.fadeOutUs / 1_000_000}
              min={0}
              max={5}
              step={0.1}
              suffix="s"
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateClipAudio",
                  clipId: activeClip.id,
                  audio: { ...activeClip.audio, fadeOutUs: Math.round(v * 1_000_000) },
                })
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
              onChange={(v) =>
                void dispatchEdit({
                  type: "setClipSpeed",
                  clipId: activeClip.id,
                  speed: v,
                })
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
                void dispatchEdit({
                  type: "updateTextContent",
                  clipId: activeClip.id,
                  text: { ...activeClip.text!, text: e.target.value },
                })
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
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateTextContent",
                  clipId: activeClip.id,
                  text: { ...activeClip.text!, fontSize: v },
                })
              }
            />
            <SliderRow
              label="描边宽度 Stroke"
              value={activeClip.text.strokeWidth}
              min={0}
              max={16}
              step={1}
              suffix="px"
              onChange={(v) =>
                void dispatchEdit({
                  type: "updateTextContent",
                  clipId: activeClip.id,
                  text: { ...activeClip.text!, strokeWidth: v },
                })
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
