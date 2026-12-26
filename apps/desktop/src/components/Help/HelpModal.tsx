import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Compass,
  HelpCircle,
  Keyboard,
  Layers,
  Music,
  Palette,
  Scissors,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Type,
  X,
} from "lucide-react";
import { useEditorStore } from "../../store/editorStore";

type HelpTab = "quickstart" | "features" | "shortcuts" | "faq";

interface FeatureGuideItem {
  category: string;
  title: string;
  summary: string;
  howTo: string[];
  icon: typeof Scissors;
  accent: string;
}

const FEATURE_GUIDES: FeatureGuideItem[] = [
  {
    category: "剪辑与时间轴",
    title: "悬停扫帧缩略图 & 胶片缩略图条",
    summary: "鼠标划过视频轨即可实时预览任意时间点画面，快速精准定位剪辑帧。",
    howTo: [
      "将鼠标移到时间轴视频轨的片段上并左右移动，上方会自动浮现对应时间点的视频缩略图与时间码。",
      "视频片段内部自动平铺胶片缩略图与音频波形，缩小时可全局总览，放大（⌘+ / ⌘- 或 ⌘+滚轮）可逐帧精剪。",
      "支持从电脑桌面直接把视频/音频/图片拖入素材库，或直接拖到时间轴指定轨道位置自动落轨。",
    ],
    icon: Scissors,
    accent: "text-sky-400",
  },
  {
    category: "剪辑与时间轴",
    title: "高效分割、波纹裁剪、多选与踩点标记",
    summary: "提供类剪映/Premiere 高频剪辑工具，单手快捷键即可完成粗剪。",
    howTo: [
      "按 B 在播放头分割当前片段；按 ⇧B 一键全轨分割所有未锁定轨道。",
      "按 Q（波纹削头）/ W（波纹去尾）裁剪当前片段并自动把后续片段向前合拢。",
      "按住 Shift 点击可多选片段，或在时间轴空白处框选多个片段，支持同步拖拽移动、批量删除及 ⌘C / ⌘V / ⌘D 复制复刻。",
      "按 M 或点击「打标」在播放头添加彩色标记点，双击或右键标记可编辑备注和颜色，拖拽片段会自动磁吸对齐到标记点。",
    ],
    icon: Layers,
    accent: "text-[#00D1FF]",
  },
  {
    category: "时间特效",
    title: "变速、音画同步倒放与定格帧",
    summary: "非破坏性时间控制，随时开启、关闭或撤销，无需预先转码。",
    howTo: [
      "选中视频或音频片段，在右侧检视器「变速」页可拖动或点选 0.25x–4.0x 倍速。",
      "点击时间轴「倒放」按钮或检视器「片段倒放」，可使画面与声音同步倒序播放（片段会显示 [倒放] 标识）。",
      "将播放头移至想要定格的瞬间，点击「定格」按钮即可插入 2 秒静帧片段，拖动边缘可自由拉长或缩短定格时长。",
    ],
    icon: Sparkles,
    accent: "text-purple-400",
  },
  {
    category: "画面与构图",
    title: "播放器操控框、裁剪、镜像与蒙版",
    summary: "所见即所得（WYSIWYG）直接操控画面，所有变换由 GPU 实时合成。",
    howTo: [
      "选中可见片段后，播放器会自动显示蓝色操控框：拖动框内移动位置（靠近中心自动吸附并显示十字线）、拖动四角等比缩放（按住 Shift 自由拉伸）、拖动顶部圆柄旋转（按住 Shift 按 15° 吸附）。",
      "点击播放器顶部「安全区」按钮可开启 80%/90% 构图参考线，也可一键切换 16:9 / 9:16 / 1:1 画幅。",
      "在右侧检视器「画面」页可设置水平镜像、垂直翻转、四边画面裁剪、7 种混合模式及线性/圆形/矩形羽化蒙版。",
    ],
    icon: Sliders,
    accent: "text-cyan-400",
  },
  {
    category: "调色与滤镜",
    title: "GPU 实时调色、锐化与 3D LUT (.cube)",
    summary: "内置电影感 3D LUT 与基础调色，支持导入专业 .cube 调色文件。",
    howTo: [
      "在左侧「滤镜」面板点击或直接拖动风格预设/电影 3D LUT 到时间轴视频片段上即可一键生效。",
      "在右侧检视器「调色」页可精调曝光、亮度、对比度、饱和度、色温、色调、GPU 锐化与暗角。",
      "点击「.cube」按钮可导入本地任意标准 3D LUT 文件，并通过「LUT 强度」滑块控制融合比例。",
    ],
    icon: Palette,
    accent: "text-amber-400",
  },
  {
    category: "关键帧动画",
    title: "全属性关键帧、缓动曲线与拖拽编辑",
    summary: "支持位置、缩放、旋转、不透明度、调色及音量随时间平滑动态变化。",
    howTo: [
      "在右侧检视器任意带菱形图标的参数旁，点击菱形即可在当前播放头打关键帧（再次点击删除）；左右箭头可快速跳转到上/下一个关键帧。",
      "当播放头停在关键帧上时，可下拉切换 5 种缓动曲线（线性 / 缓入 / 缓出 / 缓入缓出 / 定格）。",
      "时间轴片段底部的黄色菱形可直接点击选中、左右拖动调整关键帧时间，或按 Delete 键删除。",
    ],
    icon: Sparkles,
    accent: "text-yellow-400",
  },
  {
    category: "文字与转场",
    title: "中文花字字幕与 GPU 转场",
    summary: "支持双击画面直接改字，内置 6 种实时 WGSL GPU 转场效果。",
    howTo: [
      "在左侧「文字」面板点击或拖拽花字模板到时间轴即可添加字幕；在播放器中双击字幕框可直接原地输入文字，也可在右侧调整字号、描边与对齐。",
      "保证同一视频轨上两段视频首尾相邻后，在左侧「转场」面板拖动转场到后一段视频，或选中后一段视频点击应用。",
      "点击时间轴片段左侧的青色转场色块，可在右侧检视器精调转场时长（0.2s–3.0s）、切换类型或移除转场。",
    ],
    icon: Type,
    accent: "text-amber-300",
  },
  {
    category: "音频与混音",
    title: "一键分离音频、多轨混音与纯音频提取",
    summary: "支持视频音轨一键分离编辑，以及 WAV / MP3 / AAC / FLAC 极速提取导出。",
    howTo: [
      "选中视频片段后，点击时间轴「分离音频」或检视器「音频 → 一键分离音频到时间轴」，即可将原声分离到独立音频轨（可撤销）。",
      "轨道头支持隐藏（眼睛）、静音（喇叭）、独奏（S）、锁定（锁头）、双击重命名及删除轨道。",
      "点击顶部栏「提取/导出音频」可导出整条时间轴混音；点击素材库卡片上的音符图标或检视器提取按钮，可直接无损（Stream Copy）或转码提取单个素材/裁剪段的音频。",
    ],
    icon: Music,
    accent: "text-emerald-400",
  },
  {
    category: "工程管理",
    title: "自动保存、崩溃恢复与缺失素材重连",
    summary: "自动备份编辑进度，文件移动或改名后支持同目录一键批量重连。",
    howTo: [
      "双击顶部栏中央的工程名可直接重命名；工程名旁出现琥珀色圆点表示有未保存更改，按 ⌘S 即可快速保存。",
      "系统每 20 秒在后台自动备份未保存工程，若软件异常关闭，下次启动会自动弹窗提示恢复。",
      "点击「打开」旁的下拉箭头可快速访问最近打开的工程；若原媒体文件被移动，顶部栏与素材库会提示「缺失」，点击定位其中一个文件即可自动批量重连同目录素材。",
    ],
    icon: ShieldCheck,
    accent: "text-emerald-300",
  },
];

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string[]; desc: string }>;
}> = [
  {
    title: "播放与导航",
    items: [
      { keys: ["Space"], desc: "播放 / 暂停" },
      { keys: ["←", "→"], desc: "逐帧后退 / 前进" },
      { keys: ["⌘ +", "⌘ -"], desc: "放大 / 缩小时间轴（支持 ⌘ + 滚轮）" },
      { keys: ["N"], desc: "切换时间轴磁吸对齐" },
    ],
  },
  {
    title: "高频剪辑与多选",
    items: [
      { keys: ["B"], desc: "在播放头位置分割当前片段" },
      { keys: ["⇧", "B"], desc: "在播放头位置全轨分割" },
      { keys: ["Q", "W"], desc: "波纹削头 / 波纹去尾（自动合拢）" },
      { keys: ["M"], desc: "在播放头添加时间轴标记点" },
      { keys: ["Delete"], desc: "删除选中片段 / 关键帧 / 标记点" },
      { keys: ["⇧", "Delete"], desc: "波纹删除选中片段" },
    ],
  },
  {
    title: "剪贴板与撤销",
    items: [
      { keys: ["⌘", "C"], desc: "复制选中的片段（支持多选）" },
      { keys: ["⌘", "V"], desc: "在播放头处粘贴片段" },
      { keys: ["⌘", "D"], desc: "紧接末尾复刻选中片段" },
      { keys: ["⌘", "Z"], desc: "撤销上一步操作" },
      { keys: ["⇧", "⌘", "Z"], desc: "重做（或 ⌘Y）" },
    ],
  },
  {
    title: "工程与辅助",
    items: [
      { keys: ["⌘", "S"], desc: "快速保存工程" },
      { keys: ["⇧", "⌘", "S"], desc: "工程另存为" },
      { keys: ["?"], desc: "打开 / 关闭本使用帮助（或 F1）" },
      { keys: ["Esc"], desc: "关闭弹窗或退出文字编辑" },
    ],
  },
];

const FAQ_ITEMS: Array<{ q: string; a: string }> = [
  {
    q: "为什么连续拖动调色或画面滑块很多次，按一次 ⌘Z 就能撤回整次拖动？",
    a: "VideoExpert 内置了编辑事务合并（Transaction Coalescing）机制：从鼠标按下拖动到松手的整段连续调整会自动合并为 1 条撤销记录，既保证实时流畅预览，又不会刷爆撤销栈。",
  },
  {
    q: "为什么我给视频加了转场，播放时没有看到过渡效果？",
    a: "入场转场作用于同一视频轨上“紧密相邻”的两段视频交界处（间隔需小于 0.05 秒）。请开启磁吸（N）将两段视频首尾贴合，再给后一段视频应用转场即可。",
  },
  {
    q: "移动或重命名原视频文件后，打开工程提示「素材缺失」怎么办？",
    a: "点击顶部栏或素材库的「缺失 / 重连」按钮打开重连窗口，点击「定位文件」找到移动后的任意一个文件，系统会自动扫描该文件夹并一次性批量重连其余同名缺失素材。",
  },
  {
    q: "只想从视频里提取背景音乐或某一段人声，怎么操作最快？",
    a: "有 3 种方式：① 导出整条时间轴混音：点击右上角「提取/导出音频」；② 提取整段原素材：将鼠标悬停在素材库视频卡片上点击绿色音符图标（选 AAC 时可勾选无损 Stream Copy 极速直出）；③ 仅提取裁剪片段：在时间轴选中裁剪后的片段，在右侧「音频」页点击「提取该片段导出」。",
  },
  {
    q: "导出视频的画质和预览会不一样吗？",
    a: "不会。预览与离线导出共用同一套 Rust wgpu WGSL GPU 合成管线与音频混音器，确保调色、3D LUT、锐化、裁剪、蒙版、关键帧、转场和中文花字完全所见即所得（WYSIWYG），默认优先启用系统硬件编码器（macOS VideoToolbox / Windows MediaFoundation）。",
  },
];

export function HelpModal() {
  const open = useEditorStore((s) => s.helpModalOpen);
  const closeHelpModal = useEditorStore((s) => s.closeHelpModal);

  const [tab, setTab] = useState<HelpTab>("quickstart");
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeHelpModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, closeHelpModal]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredFeatures = useMemo(() => {
    if (!normalizedQuery) return FEATURE_GUIDES;
    return FEATURE_GUIDES.filter(
      (f) =>
        f.title.toLowerCase().includes(normalizedQuery) ||
        f.category.toLowerCase().includes(normalizedQuery) ||
        f.summary.toLowerCase().includes(normalizedQuery) ||
        f.howTo.some((step) => step.toLowerCase().includes(normalizedQuery))
    );
  }, [normalizedQuery]);

  const filteredShortcuts = useMemo(() => {
    if (!normalizedQuery) return SHORTCUT_GROUPS;
    return SHORTCUT_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter(
        (item) =>
          item.desc.toLowerCase().includes(normalizedQuery) ||
          item.keys.some((k) => k.toLowerCase().includes(normalizedQuery))
      ),
    })).filter((g) => g.items.length > 0);
  }, [normalizedQuery]);

  const filteredFaq = useMemo(() => {
    if (!normalizedQuery) return FAQ_ITEMS;
    return FAQ_ITEMS.filter(
      (item) =>
        item.q.toLowerCase().includes(normalizedQuery) ||
        item.a.toLowerCase().includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  if (!open) return null;

  const navItems: Array<{ id: HelpTab; label: string; icon: typeof Compass }> = [
    { id: "quickstart", label: "快速上手", icon: Compass },
    { id: "features", label: "功能详解", icon: BookOpen },
    { id: "shortcuts", label: "快捷键速查", icon: Keyboard },
    { id: "faq", label: "常见问题", icon: HelpCircle },
  ];

  return (
    <div
      onClick={closeHelpModal}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[620px] max-h-[86vh] rounded-xl bg-studio-panel border border-studio-border shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-studio-border flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-[#00D1FF]/15 border border-[#00D1FF]/35 flex items-center justify-center text-[#00D1FF]">
              <BookOpen className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-studio-text">
                VideoExpert 使用帮助与功能指南
              </h2>
              <p className="text-[11px] text-studio-muted">
                了解全部核心功能、操作技巧与高频剪辑快捷键（按 ? 随时呼出）
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-studio-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (e.target.value.trim() && tab === "quickstart") {
                    setTab("features");
                  }
                }}
                placeholder="搜索功能或快捷键（如：LUT、倒放、标记）"
                className="w-64 pl-8 pr-3 py-1.5 rounded-lg bg-studio-elevated border border-studio-border text-xs text-studio-text placeholder:text-studio-muted/70 focus:outline-none focus:border-[#00D1FF]"
              />
            </div>
            <button
              onClick={closeHelpModal}
              className="p-1.5 rounded-lg text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
              title="关闭 (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Nav + Scrollable Content */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <nav className="w-44 shrink-0 border-r border-studio-border bg-studio-bg/40 p-2.5 flex flex-col gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-left transition ${
                    active
                      ? "bg-[#00D1FF]/15 text-[#00D1FF] border border-[#00D1FF]/35"
                      : "text-studio-muted hover:text-studio-text hover:bg-studio-elevated border border-transparent"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  {item.label}
                </button>
              );
            })}

            <div className="mt-auto p-2.5 rounded-lg bg-studio-elevated/70 border border-studio-border/60 text-[10px] text-studio-muted leading-relaxed">
              <div className="font-semibold text-studio-text mb-1">小提示</div>
              Windows 用户请将快捷键中的 <span className="font-mono text-[#00D1FF]">⌘</span> 替换为{" "}
              <span className="font-mono text-[#00D1FF]">Ctrl</span>。
            </div>
          </nav>

          <div className="flex-1 overflow-y-auto p-5">
            {tab === "quickstart" && (
              <div className="flex flex-col gap-5">
                {/* 4-pane Studio Layout Overview */}
                <div className="p-4 rounded-xl bg-studio-elevated/60 border border-studio-border">
                  <div className="text-xs font-semibold text-studio-text mb-3">
                    工作室四象限界面一览
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-[11px]">
                    <div className="p-2.5 rounded-lg bg-studio-panel border border-studio-border">
                      <div className="font-semibold text-sky-300">① 左侧素材库</div>
                      <p className="text-studio-muted mt-1 leading-relaxed">
                        管理视频/音频/图片素材、中文花字模板、GPU 转场与调色/3D LUT 滤镜，全部支持直接拖拽到时间轴。
                      </p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-studio-panel border border-studio-border">
                      <div className="font-semibold text-[#00D1FF]">② 中央播放器</div>
                      <p className="text-studio-muted mt-1 leading-relaxed">
                        实时 GPU 预览画面，支持画幅切换（16:9 / 9:16 / 1:1）、安全区参考线、操控框缩放旋转及双击改字幕。
                      </p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-studio-panel border border-studio-border">
                      <div className="font-semibold text-amber-300">③ 右侧属性检视器</div>
                      <p className="text-studio-muted mt-1 leading-relaxed">
                        精调选中片段的变换、裁剪、转场、调色/LUT、关键帧缓动、音量、倍速、倒放及字幕样式。
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 p-2.5 rounded-lg bg-studio-panel border border-studio-border text-[11px]">
                    <span className="font-semibold text-emerald-300">④ 底部多轨时间轴：</span>
                    <span className="text-studio-muted">
                      支持多视频/文字/音频轨混剪、悬停扫帧缩略图预览、音频波形、多选框选、踩点标记、关键帧拖动与磁吸对齐。
                    </span>
                  </div>
                </div>

                {/* 5-step Quick Workflow */}
                <div className="flex flex-col gap-2.5">
                  <div className="text-xs font-semibold text-studio-text">
                    5 步快速完成一条视频剪辑
                  </div>
                  {[
                    {
                      step: "01",
                      title: "导入素材并落轨",
                      desc: "点击左侧「导入」按钮，或直接从桌面把 MP4 / MOV / WAV / PNG 拖进窗口；拖到时间轴可直接落轨，或点击素材卡片上的 + 号添加到播放头位置。",
                    },
                    {
                      step: "02",
                      title: "粗剪与节奏编排",
                      desc: "鼠标在视频轨上移动即可悬停预览任意时间点缩略图；按 Space 预览，按 B 分割、Q/W 波纹削头去尾、M 打踩点标记，拖动片段边缘即可精细裁剪。",
                    },
                    {
                      step: "03",
                      title: "画面构图、字幕与风格化",
                      desc: "在播放器直接拖动操控框调整位置/缩放/旋转；从左侧拖入文字模板（双击画面改字）、转场（放于相邻视频交界处）或电影 3D LUT / 调色滤镜。",
                    },
                    {
                      step: "04",
                      title: "音频分离与混音",
                      desc: "选中视频点击「分离音频」可将原声拆到独立音频轨；在检视器调整音量、关键帧淡入淡出，或在轨道头使用静音与独奏（S）试听。",
                    },
                    {
                      step: "05",
                      title: "保存工程与硬件加速导出",
                      desc: "按 ⌘S 保存 .veproj.json 工程（后台每 20 秒自动备份防丢失）；点击右上角「导出视频」生成硬件加速 MP4，或点击「提取/导出音频」输出 WAV/MP3/AAC/FLAC。",
                    },
                  ].map((item) => (
                    <div
                      key={item.step}
                      className="p-3 rounded-lg bg-studio-elevated/50 border border-studio-border flex items-start gap-3"
                    >
                      <span className="px-2 py-0.5 rounded bg-[#00D1FF]/15 border border-[#00D1FF]/35 font-mono text-[11px] font-bold text-[#00D1FF] shrink-0 mt-0.5">
                        {item.step}
                      </span>
                      <div className="text-xs leading-relaxed">
                        <div className="font-semibold text-studio-text">{item.title}</div>
                        <div className="text-studio-muted mt-0.5">{item.desc}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === "features" && (
              <div className="flex flex-col gap-3">
                {filteredFeatures.length === 0 ? (
                  <div className="py-12 text-center text-xs text-studio-muted">
                    未找到包含「{query}」的功能说明，试试搜索“关键帧”、“倒放”、“LUT”或“音频”。
                  </div>
                ) : (
                  filteredFeatures.map((feat) => {
                    const Icon = feat.icon;
                    return (
                      <div
                        key={feat.title}
                        className="p-4 rounded-xl bg-studio-elevated/50 border border-studio-border flex flex-col gap-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Icon className={`w-4 h-4 shrink-0 ${feat.accent}`} />
                            <h3 className="text-xs font-semibold text-studio-text">
                              {feat.title}
                            </h3>
                          </div>
                          <span className="text-[10px] px-2 py-0.5 rounded bg-studio-panel border border-studio-border text-studio-muted">
                            {feat.category}
                          </span>
                        </div>
                        <p className="text-[11px] text-studio-muted">{feat.summary}</p>
                        <ul className="flex flex-col gap-1.5 mt-1 pl-4 list-disc text-[11px] text-studio-text/90 leading-relaxed">
                          {feat.howTo.map((step, idx) => (
                            <li key={idx}>{step}</li>
                          ))}
                        </ul>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {tab === "shortcuts" && (
              <div className="grid grid-cols-2 gap-4">
                {filteredShortcuts.length === 0 ? (
                  <div className="col-span-2 py-12 text-center text-xs text-studio-muted">
                    未匹配到相关快捷键。
                  </div>
                ) : (
                  filteredShortcuts.map((group) => (
                    <div
                      key={group.title}
                      className="p-4 rounded-xl bg-studio-elevated/50 border border-studio-border flex flex-col gap-2.5"
                    >
                      <div className="text-xs font-semibold text-[#00D1FF] pb-1.5 border-b border-studio-border/60">
                        {group.title}
                      </div>
                      <div className="flex flex-col gap-2">
                        {group.items.map((item) => (
                          <div
                            key={item.desc}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span className="text-studio-muted">{item.desc}</span>
                            <div className="flex items-center gap-1 shrink-0">
                              {item.keys.map((k) => (
                                <kbd
                                  key={k}
                                  className="px-1.5 py-0.5 rounded bg-studio-panel border border-studio-border font-mono text-[10px] text-studio-text shadow-sm"
                                >
                                  {k}
                                </kbd>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {tab === "faq" && (
              <div className="flex flex-col gap-3">
                {filteredFaq.length === 0 ? (
                  <div className="py-12 text-center text-xs text-studio-muted">
                    未找到匹配的常见问题。
                  </div>
                ) : (
                  filteredFaq.map((item) => (
                    <div
                      key={item.q}
                      className="p-4 rounded-xl bg-studio-elevated/50 border border-studio-border flex flex-col gap-1.5"
                    >
                      <div className="text-xs font-semibold text-studio-text flex items-start gap-2">
                        <span className="text-[#00D1FF] font-mono">Q.</span>
                        <span>{item.q}</span>
                      </div>
                      <p className="text-[11px] text-studio-muted leading-relaxed pl-5">
                        {item.a}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-studio-border bg-studio-bg/40 flex items-center justify-between text-[11px] text-studio-muted shrink-0">
          <span>VideoExpert Studio · 跨平台 GPU 非线性视频剪辑工作室</span>
          <button
            onClick={closeHelpModal}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#00D1FF] text-[#081018] hover:bg-[#33DBFF] transition"
          >
            开始剪辑
          </button>
        </div>
      </div>
    </div>
  );
}
