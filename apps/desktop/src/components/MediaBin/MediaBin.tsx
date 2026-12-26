import { useRef, useState } from "react";
import {
  AlertTriangle,
  Film,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Music,
  Palette,
  Plus,
  Type,
  Upload,
} from "lucide-react";
import { type InternalDragPayload, useEditorStore } from "../../store/editorStore";
import type { ColorGrading, TextContent, TransitionKind } from "../../types/editor";
import { formatDurationShort, formatFileSize } from "../../utils/timecode";

type BinTab = "media" | "text" | "transitions" | "filters";

const TEXT_PRESETS: Array<{ label: string; desc: string; preset: Partial<TextContent> }> = [
  {
    label: "标准白字字幕",
    desc: "清晰黑边 + 半透底栏",
    preset: {
      text: "在此输入字幕内容",
      fontSize: 58,
      colorRgba: [1, 1, 1, 1],
      strokeColorRgba: [0, 0, 0, 0.9],
      strokeWidth: 4,
      bgColorRgba: [0, 0, 0, 0.45],
    },
  },
  {
    label: "主标题 · 醒目大字",
    desc: "96px 粗描边开场标题",
    preset: {
      text: "精彩开场标题",
      fontSize: 96,
      colorRgba: [1, 0.96, 0.82, 1],
      strokeColorRgba: [0.08, 0.08, 0.12, 1],
      strokeWidth: 7,
      bgColorRgba: [0, 0, 0, 0],
    },
  },
  {
    label: "赛博霓虹青",
    desc: "电光青字 + 深蓝胶囊",
    preset: {
      text: "VIDEO EXPERT",
      fontSize: 72,
      colorRgba: [0, 0.85, 1, 1],
      strokeColorRgba: [0, 0.2, 0.35, 1],
      strokeWidth: 5,
      bgColorRgba: [0.05, 0.1, 0.2, 0.72],
    },
  },
  {
    label: "高亮黄字综艺",
    desc: "短视频高频强调样式",
    preset: {
      text: "重点高能时刻！",
      fontSize: 78,
      colorRgba: [1, 0.84, 0.08, 1],
      strokeColorRgba: [0.1, 0.06, 0, 1],
      strokeWidth: 6,
      bgColorRgba: [0, 0, 0, 0],
    },
  },
];

const TRANSITION_LIST: Array<{ kind: TransitionKind; name: string; desc: string }> = [
  { kind: "crossDissolve", name: "叠化 Cross Dissolve", desc: "经典平滑融合过渡" },
  { kind: "wipeLeft", name: "左擦除 Wipe Left", desc: "柔和羽化从右向左擦入" },
  { kind: "wipeRight", name: "右擦除 Wipe Right", desc: "柔和羽化从左向右擦入" },
  { kind: "slideLeft", name: "左推入 Slide Left", desc: "紧凑动感横向推动" },
  { kind: "slideRight", name: "右推入 Slide Right", desc: "反向横向画面推入" },
  { kind: "zoomIn", name: "缩放叠化 Zoom In", desc: "镜头推进动感转场" },
];

const FILTER_PRESETS: Array<{ name: string; badge: string; color: ColorGrading }> = [
  {
    name: "原始还原",
    badge: "Default",
    color: {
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
    },
  },
  {
    name: "电影青橙",
    badge: "Teal & Orange",
    color: {
      exposure: 0.05,
      brightness: -0.02,
      contrast: 0.22,
      saturation: 0.14,
      temperature: 0.28,
      tint: -0.1,
      vignette: 0.3,
      sharpen: 0.15,
      lutPath: null,
      lutIntensity: 1,
    },
  },
  {
    name: "温暖日系",
    badge: "Warm Film",
    color: {
      exposure: 0.15,
      brightness: 0.05,
      contrast: -0.08,
      saturation: -0.12,
      temperature: 0.35,
      tint: 0.08,
      vignette: 0.15,
      sharpen: 0,
      lutPath: null,
      lutIntensity: 1,
    },
  },
  {
    name: "赛博冷调",
    badge: "Cyber Cold",
    color: {
      exposure: 0,
      brightness: -0.03,
      contrast: 0.28,
      saturation: 0.25,
      temperature: -0.42,
      tint: 0.22,
      vignette: 0.35,
      sharpen: 0.2,
      lutPath: null,
      lutIntensity: 1,
    },
  },
  {
    name: "高反差黑白",
    badge: "Noir B&W",
    color: {
      exposure: 0.05,
      brightness: 0,
      contrast: 0.42,
      saturation: -1.0,
      temperature: 0,
      tint: 0,
      vignette: 0.45,
      sharpen: 0.25,
      lutPath: null,
      lutIntensity: 1,
    },
  },
];

const BUILTIN_LUT_PRESETS: Array<{ name: string; badge: string; spec: string }> = [
  { name: "电影青橙 LUT", badge: "3D LUT · Teal & Orange", spec: "builtin://cinematic-teal-orange" },
  { name: "柯达 2383 胶片", badge: "3D LUT · Kodak 2383", spec: "builtin://kodak-2383" },
  { name: "富士反转色彩", badge: "3D LUT · Fuji Velvia", spec: "builtin://fuji-velvia" },
  { name: "复古哑光质感", badge: "3D LUT · Vintage Matte", spec: "builtin://vintage-matte" },
  { name: "银盐暗黑电影", badge: "3D LUT · Noir Cinema", spec: "builtin://noir-cinema" },
];

export function MediaBin() {
  const [tab, setTab] = useState<BinTab>("media");
  const project = useEditorStore((s) => s.project);
  const thumbnails = useEditorStore((s) => s.thumbnails);
  const missingAssetIds = useEditorStore((s) => s.missingAssetIds);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const getSelectedClip = useEditorStore((s) => s.getSelectedClip);
  const importMediaDialog = useEditorStore((s) => s.importMediaDialog);
  const addAssetToTimeline = useEditorStore((s) => s.addAssetToTimeline);
  const addTextClipAtPlayhead = useEditorStore((s) => s.addTextClipAtPlayhead);
  const dispatchEdit = useEditorStore((s) => s.dispatchEdit);
  const openExportModal = useEditorStore((s) => s.openExportModal);
  const openRelinkModal = useEditorStore((s) => s.openRelinkModal);
  const startInternalDrag = useEditorStore((s) => s.startInternalDrag);
  const showToast = useEditorStore((s) => s.showToast);

  // Pointer-threshold drag starter so clicks still work cleanly while drags stream smoothly to TimelineCanvas
  const suppressedClickRef = useRef(false);

  const armDrag = (payload: InternalDragPayload, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;

    const onMove = (ev: PointerEvent) => {
      if (!started && Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 6) {
        started = true;
        suppressedClickRef.current = true;
        startInternalDrag(payload, ev.clientX, ev.clientY);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (started) {
        setTimeout(() => {
          suppressedClickRef.current = false;
        }, 50);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const assets = project ? Object.values(project.assets) : [];
  const missingSet = new Set(missingAssetIds);

  const applyTransition = async (kind: TransitionKind) => {
    if (suppressedClickRef.current) return;
    if (!selectedClipId) {
      showToast("请先选中片段，或直接拖动转场到时间轴片段上", "info");
      return;
    }
    const ok = await dispatchEdit({
      type: "updateClipTransition",
      clipId: selectedClipId,
      transitionIn: { kind, durationUs: 600_000 },
    });
    if (ok) showToast("已为选中片段添加入场转场 (0.6s)", "success");
  };

  const applyFilter = async (color: ColorGrading, name: string) => {
    if (suppressedClickRef.current) return;
    if (!selectedClipId) {
      showToast("请先选中片段，或直接拖动滤镜到时间轴片段上", "info");
      return;
    }
    const ok = await dispatchEdit({
      type: "updateClipColor",
      clipId: selectedClipId,
      color,
    });
    if (ok) showToast(`已应用调色预设：${name}`, "success");
  };

  const applyLutPreset = async (spec: string, name: string) => {
    if (suppressedClickRef.current) return;
    const clip = getSelectedClip();
    if (!clip || (clip.kind !== "video" && clip.kind !== "image")) {
      showToast("请先选中视频/图片片段，或直接拖动 3D LUT 到时间轴片段上", "info");
      return;
    }
    const ok = await dispatchEdit({
      type: "updateClipColor",
      clipId: clip.id,
      color: {
        ...clip.color,
        lutPath: spec,
        lutIntensity: clip.color.lutIntensity > 0 ? clip.color.lutIntensity : 1,
      },
    });
    if (ok) showToast(`已应用 3D LUT：${name}`, "success");
  };

  const tabs: Array<{ id: BinTab; label: string; icon: typeof Film }> = [
    { id: "media", label: "素材", icon: Film },
    { id: "text", label: "文字", icon: Type },
    { id: "transitions", label: "转场", icon: Layers },
    { id: "filters", label: "滤镜", icon: Palette },
  ];

  return (
    <aside className="w-[310px] shrink-0 bg-studio-panel border-r border-studio-border flex flex-col overflow-hidden select-none">
      {/* Category Tab Strip */}
      <div className="flex border-b border-studio-border px-2 pt-2 gap-1">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-t-md border-b-2 transition ${
                active
                  ? "text-[#00D1FF] border-[#00D1FF] bg-studio-elevated/60"
                  : "text-studio-muted border-transparent hover:text-studio-text"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-3">
        {tab === "media" && (
          <div className="flex flex-col gap-3">
            <button
              onClick={() => void importMediaDialog()}
              className="w-full py-2.5 px-3 rounded-lg border border-dashed border-[#00D1FF]/50 bg-[#00D1FF]/5 hover:bg-[#00D1FF]/15 text-[#00D1FF] text-xs font-medium flex items-center justify-center gap-2 transition"
            >
              <Upload className="w-4 h-4" />
              导入或拖入视频 / 音频 / 图片
            </button>

            {missingAssetIds.length > 0 && (
              <button
                onClick={openRelinkModal}
                className="w-full px-3 py-2 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[11px] flex items-center justify-between hover:bg-amber-500/25 transition"
              >
                <span className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  {missingAssetIds.length} 个素材文件缺失
                </span>
                <span className="underline">重连</span>
              </button>
            )}

            {assets.length === 0 ? (
              <div className="text-center py-12 px-4 text-studio-muted text-xs leading-relaxed">
                <Film className="w-8 h-8 mx-auto mb-2 opacity-30" />
                点击上方按钮或直接从桌面拖入 MP4 / MOV / WAV / MP3 / PNG，
                <br />
                导入后可直接拖动到时间轴指定轨道。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {assets.map((asset) => {
                  const thumb = thumbnails[asset.id];
                  const isMissing = missingSet.has(asset.id);
                  return (
                    <div
                      key={asset.id}
                      onPointerDown={(e) => {
                        if ((e.target as HTMLElement).closest("button")) return;
                        armDrag(
                          {
                            kind: "asset",
                            assetId: asset.id,
                            label: asset.name,
                            durationUs:
                              asset.kind === "image" && asset.durationUs <= 0
                                ? 5_000_000
                                : Math.max(asset.durationUs, 100_000),
                            mediaKind: asset.kind,
                          },
                          e
                        );
                      }}
                      className={`group rounded-lg bg-studio-elevated border overflow-hidden flex flex-col cursor-grab active:cursor-grabbing transition ${
                        isMissing
                          ? "border-amber-500/60"
                          : "border-studio-border hover:border-[#00D1FF]/60"
                      }`}
                    >
                      <div className="relative aspect-video bg-[#0A0B0F] flex items-center justify-center overflow-hidden">
                        {thumb && !isMissing ? (
                          <img
                            src={thumb}
                            alt={asset.name}
                            draggable={false}
                            className="w-full h-full object-cover pointer-events-none"
                          />
                        ) : isMissing ? (
                          <AlertTriangle className="w-7 h-7 text-amber-400" />
                        ) : asset.kind === "audio" ? (
                          <Music className="w-7 h-7 text-emerald-400/70" />
                        ) : asset.kind === "image" ? (
                          <ImageIcon className="w-7 h-7 text-sky-400/70" />
                        ) : (
                          <Film className="w-7 h-7 text-studio-muted/50" />
                        )}

                        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-mono text-white">
                          {isMissing ? "缺失" : formatDurationShort(asset.durationUs)}
                        </span>

                        {/* Hover Quick Actions */}
                        <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5">
                          {isMissing ? (
                            <button
                              onClick={openRelinkModal}
                              className="px-2 py-1 rounded bg-amber-400 text-[#0B0D12] text-[10px] font-semibold"
                            >
                              重连文件
                            </button>
                          ) : (
                            <>
                              <button
                                onClick={() => void addAssetToTimeline(asset.id)}
                                className="p-1.5 rounded-full bg-[#00D1FF] text-[#081018] hover:scale-105 transition"
                                title="添加到时间轴播放头位置（也可直接拖动卡片落轨）"
                              >
                                <Plus className="w-4 h-4" />
                              </button>
                              {asset.hasAudio && (
                                <button
                                  onClick={() =>
                                    openExportModal("audio", {
                                      assetId: asset.id,
                                      startUs: null,
                                      durationUs: null,
                                    })
                                  }
                                  className="p-1.5 rounded-full bg-emerald-500 text-[#05180D] hover:scale-105 transition"
                                  title="提取并导出此素材的音频文件"
                                >
                                  <Music className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>

                      <div className="p-1.5">
                        <div
                          className="text-[11px] font-medium text-studio-text truncate flex items-center gap-1"
                          title={asset.name}
                        >
                          <GripVertical className="w-3 h-3 text-studio-muted/50 shrink-0" />
                          <span className="truncate">{asset.name}</span>
                        </div>
                        <div className="text-[10px] text-studio-muted flex items-center justify-between mt-0.5 pl-4">
                          <span>
                            {asset.width > 0 ? `${asset.width}×${asset.height}` : "纯音频"}
                          </span>
                          <span>{formatFileSize(asset.fileSizeBytes)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === "text" && (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] text-studio-muted mb-1">
              点击插入播放头，或直接拖拽模板到时间轴指定位置：
            </p>
            {TEXT_PRESETS.map((item) => (
              <button
                key={item.label}
                onPointerDown={(e) =>
                  armDrag(
                    { kind: "text", label: item.label, preset: item.preset },
                    e
                  )
                }
                onClick={() => {
                  if (!suppressedClickRef.current) {
                    void addTextClipAtPlayhead(item.preset);
                  }
                }}
                className="text-left p-3 rounded-lg bg-studio-elevated border border-studio-border hover:border-amber-400/60 hover:bg-studio-hover cursor-grab active:cursor-grabbing transition"
              >
                <div className="text-xs font-semibold text-amber-300 flex items-center justify-between">
                  <span>{item.label}</span>
                  <Plus className="w-3.5 h-3.5 opacity-70" />
                </div>
                <div className="text-[11px] text-studio-muted mt-1">{item.desc}</div>
              </button>
            ))}
          </div>
        )}

        {tab === "transitions" && (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] text-studio-muted mb-1">
              点击应用到选中片段，或直接拖到时间轴相邻视频交界处：
            </p>
            {TRANSITION_LIST.map((tr) => (
              <button
                key={tr.kind}
                onPointerDown={(e) =>
                  armDrag(
                    { kind: "transition", label: tr.name, transitionKind: tr.kind },
                    e
                  )
                }
                onClick={() => void applyTransition(tr.kind)}
                className="text-left p-3 rounded-lg bg-studio-elevated border border-studio-border hover:border-[#00D1FF]/60 hover:bg-studio-hover cursor-grab active:cursor-grabbing transition"
              >
                <div className="text-xs font-medium text-studio-text">{tr.name}</div>
                <div className="text-[11px] text-studio-muted mt-0.5">{tr.desc}</div>
              </button>
            ))}
          </div>
        )}

        {tab === "filters" && (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] text-studio-muted mb-1">
              点击或直接拖动到时间轴视频片段，一键应用 GPU 实时调色风格：
            </p>
            {FILTER_PRESETS.map((fp) => (
              <button
                key={fp.name}
                onPointerDown={(e) =>
                  armDrag(
                    { kind: "filter", label: fp.name, color: fp.color },
                    e
                  )
                }
                onClick={() => void applyFilter(fp.color, fp.name)}
                className="text-left p-3 rounded-lg bg-studio-elevated border border-studio-border hover:border-[#00D1FF]/60 hover:bg-studio-hover cursor-grab active:cursor-grabbing transition flex items-center justify-between"
              >
                <div>
                  <div className="text-xs font-medium text-studio-text">{fp.name}</div>
                  <div className="text-[10px] font-mono text-studio-muted mt-0.5">
                    {fp.badge}
                  </div>
                </div>
                <Palette className="w-4 h-4 text-[#00D1FF]/70" />
              </button>
            ))}

            <div className="pt-2 mt-1 border-t border-studio-border text-[11px] font-semibold text-studio-text">
              内置电影 3D LUT（可拖到片段或右侧导入 .cube）
            </div>
            {BUILTIN_LUT_PRESETS.map((lut) => (
              <button
                key={lut.spec}
                onPointerDown={(e) =>
                  armDrag(
                    { kind: "lut", label: lut.name, lutSpec: lut.spec },
                    e
                  )
                }
                onClick={() => void applyLutPreset(lut.spec, lut.name)}
                className="text-left p-2.5 rounded-lg bg-studio-elevated border border-studio-border hover:border-amber-400/60 hover:bg-studio-hover cursor-grab active:cursor-grabbing transition flex items-center justify-between"
              >
                <div>
                  <div className="text-xs font-medium text-amber-300">{lut.name}</div>
                  <div className="text-[10px] font-mono text-studio-muted mt-0.5">
                    {lut.badge}
                  </div>
                </div>
                <Palette className="w-3.5 h-3.5 text-amber-400/70" />
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
