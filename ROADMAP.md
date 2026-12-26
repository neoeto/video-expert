# VideoExpert 产品与技术开发路线图（Roadmap）

> **当前基线版本**：`v0.1.2`（Rust `wgpu` + 原生 `libav*` C FFI + `cpal` + Tauri v2 + React 19 + High-DPI Canvas 时间轴 MVP）  
> **文档目标**：规划 VideoExpert 从可用 MVP 演进为高性能、日用级类剪映（CapCut）跨平台桌面非线性视频编辑软件（NLE）的分阶段研发计划。

---

## 版本里程碑总览

| 版本 | 阶段主题 | 核心目标 | 预计周期 |
| :--- | :--- | :--- | :--- |
| **v0.2.0** | 既有能力闭环与基础体验打磨 | 补全后端已预留模型的前端/Shader 闭环，修复高频编辑痛点 | 1–2 周 |
| **v0.3.0** | 日用级 NLE 剪辑交互升级 | 画布操控框、全链路拖放、多选/剪贴板、胶片缩略图与工程安全 | 2–3 周 |
| **v0.4.0** | 字幕、专业音频与 GPU 视觉创作 | SRT + 离线 AI 字幕、口播静音剪辑、变速不变调、绿幕抠像与调节层 | 3–4 周 |
| **v0.5.0** | 4K 高性能管线与专业导出 | 入/出点区间导出、H.265/ProRes/GIF、代理媒体与帧预取加速 | 2–3 周 |

```mermaid
flowchart LR
    V01["v0.1.2 基线 MVP"] --> V02["v0.2.0 能力闭环与体验打磨"]
    V02 --> V03["v0.3.0 日用级剪辑交互"]
    V03 --> V04["v0.4.0 字幕/音频/GPU 创作"]
    V04 --> V05["v0.5.0 4K 引擎与专业导出"]
```

---

## 阶段一：v0.2.0 — 既有能力闭环与基础体验打磨（Quick Wins）

本阶段聚焦“后端已有数据结构或管线雏形、补齐 UI/命令/Shader 即可立即交付价值”的高性价比功能，以及影响日常使用手感的基础交互修复。

### 1.1 时间轴标记点（Markers / 踩点）`[P0]`
- **现状基础**：`crates/ve-core/src/model.rs` 已定义 `TimelineMarker`，`evaluator.rs` 的 `compute_snap_points` 已支持吸附到标记点。
- **涉及模块**：`ve-core`、`src-tauri`、`TimelineCanvas.tsx`、`App.tsx`
- **任务清单**：
  - [x] 在 `ve-core::EditCommand` 中新增 `AddMarker`、`UpdateMarker`、`RemoveMarker` 原子可逆命令。
  - [x] 时间轴标尺支持渲染彩色标记点旗标，支持点击跳转、双击编辑备注与颜色、右键删除。
  - [x] 绑定快捷键 `M` 在当前播放头位置添加标记点；拖拽/裁剪片段时自动磁吸至标记点。
- **验收标准**：按下 `M` 即时打点，支持 Undo/Redo，保存 `.veproj.json` 后重新打开完整还原。

### 1.2 关键帧完整管理 & 连续操作 Undo 事务合并 `[P0]`
- **现状基础**：`ve-core` 已支持 5 种缓动曲线与 `UpsertKeyframe` / `RemoveKeyframe`，但 UI 仅支持单向添加且硬编码 `easeInOut`；连续拖动滑块/画布会产生大量碎片 Undo 快照。
- **涉及模块**：`ve-core`、`editorStore.ts`、`InspectorPanel.tsx`、`TimelineCanvas.tsx`
- **任务清单**：
  - [x] 检视器支持关键帧前/后跳转按钮、删除当前帧关键帧、下拉选择缓动曲线（`Linear` / `EaseIn` / `EaseOut` / `EaseInOut` / `Hold`）。
  - [x] 时间轴片段上的关键帧菱形支持点击选中、左右拖动改时间、`Delete` 删除。
  - [x] 扩展关键帧支持属性：音频音量（`audio.volume`）与核心调色参数（曝光/饱和度）。
  - [x] 实现编辑事务合并（Transaction Coalescing）：滑块拖动或画布拖拽过程中预览更新不压栈，松手（`pointerUp`）时合并为 1 条 Undo 历史。
- **验收标准**：连续拖动调色滑块 3 秒后按一次 `⌘Z` 可一次性回到拖动前状态；关键帧增删改查全程可视化且支持回退。

### 1.3 3D LUT（`.cube`）与 GPU 锐化补全 `[P1]`
- **现状基础**：`ColorGrading` 已包含 `lut_path`、`lut_intensity`、`sharpen`，`composite.wgsl` 的 uniform 已预留 `sharpen` 字段。
- **涉及模块**：`ve-render`、`src-tauri`、`InspectorPanel.tsx`、`MediaBin.tsx`
- **任务清单**：
  - [x] 在 `composite.wgsl` 中实现 Unsharp Mask GPU 锐化算法。
  - [x] 在 `ve-render` 实现 `.cube` 3D LUT 文件解析与 `wgpu` 3D 纹理采样（三线性插值 + 强度混合）。
  - [x] 在检视器“调色”页新增锐化滑块、`.cube` LUT 导入按钮与强度滑块；内置 3–5 套经典电影感 LUT 预设。
- **验收标准**：加载 33×33×33 标准 `.cube` LUT 后实时预览帧率无明显下降，导出成片与预览像素一致（WYSIWYG）。

### 1.4 转场编辑闭环 & 轨道 Solo / 删除 `[P1]`
- **现状基础**：转场点击即应用固定 `0.6s` 且无法移除；`Track.solo` 已在 `evaluate_audio_mix` 生效但 UI 缺失入口。
- **涉及模块**：`TimelineCanvas.tsx`、`InspectorPanel.tsx`、`MediaBin.tsx`
- **任务清单**：
  - [x] 在时间轴轨道头增加 `S`（独奏 Solo）开关、轨道重命名与删除轨道按钮（含二次确认或支持 Undo）。
  - [x] 支持点击时间轴片段左侧转场色块进入转场编辑态：可调整转场时长（`0.2s–3.0s`）、切换转场类型或一键移除。
  - [x] 补充基础 `Linked Clip`（分离音视频关联）状态提示，支持可选“解除关联 / 重新关联”。
- **验收标准**：多音频轨场景下点击 `S` 仅播放独奏轨；转场时长实时反映在时间轴色块宽度与预览渲染中。

---

## 阶段二：v0.3.0 — 日用级 NLE 剪辑交互升级

本阶段目标是让 VideoExpert 的剪辑手感达到剪映 / Premiere 的日用标准，消除“只能点按钮、不能直觉操控”的交互断层。

### 2.1 预览画面可视化操控框（Transform Gizmo）`[P0]`
- **涉及模块**：`PreviewMonitor.tsx`、`InspectorPanel.tsx`、`ve-core`
- **任务清单**：
  - [x] 在播放器画布上方叠加 SVG/Canvas 交互层，选中视频/图片/文字片段时绘制实时包围盒（Bounding Box）。
  - [x] 支持四角等比缩放手柄、四边自由拉伸（按 `Shift` 切换）、顶部旋转手柄，以及中心十字/边缘居中磁吸参考线。
  - [x] 支持双击预览区中的文字片段直接进入内联文本编辑。
  - [x] 新增画面裁剪（Crop）与水平/垂直镜像翻转（Flip H/V）支持。
- **验收标准**：所有变换结果与 `composite.wgsl` 渲染像素精确对齐，支持不同画幅比例（16:9 / 9:16 / 1:1）及窗口缩放。

### 2.2 全链路拖放（Drag & Drop）`[P0]`
- **涉及模块**：`MediaBin.tsx`、`TimelineCanvas.tsx`、`App.tsx`、`src-tauri`
- **任务清单**：
  - [x] 接入 Tauri 原生文件拖放事件：从 Finder / 资源管理器拖入媒体文件直接导入素材库；拖入时间轴区域则导入并自动落轨。
  - [x] 支持从素材库拖拽素材、文字模板、转场、滤镜到时间轴指定轨道与精确时间点，拖拽过程中渲染半透明幽灵预览块与磁吸线。
- **验收标准**：从桌面拖入 5 个视频文件可一键入库；拖入转场到两段相邻视频交界处即可自动挂载。

### 2.3 时间轴高效剪辑工具箱 `[P0]`
- **涉及模块**：`ve-core`、`ve-media`、`TimelineCanvas.tsx`、`editorStore.ts`
- **任务清单**：
  - [x] **胶片缩略图条（Filmstrip）**：为视频片段按缩放层级异步采样并缓存多帧缩略图，平铺渲染在片段背景上。
  - [x] **多选与剪贴板**：支持 `Shift` 点击多选、空白区框选（Marquee Select）、多片段同步移动/删除，以及 `⌘C` / `⌘V` / `⌘D` 复制粘贴。
  - [x] **快捷剪辑指令**：全轨分割（`⇧B`）、波纹裁剪（Q/W 削头去尾并自动合拢）、播放时时间轴自动跟随滚动（Auto-Scroll）。
  - [x] **定格帧（Freeze Frame）与倒放（Reverse）**：在播放头位置抽取单帧生成静帧片段；支持片段反向播放（含倒放音频处理）。
- **验收标准**：60fps 时间轴缩放与滚动保持丝滑，多选批量操作作为单条原子 Undo 记录。

### 2.4 工程管理、自动保存与断链重连 `[P1]`
- **涉及模块**：`ve-core`、`src-tauri`、`TopBar.tsx`、`editorStore.ts`
- **任务清单**：
  - [x] 顶部栏支持双击内联修改工程名称，展示未保存星标提示（Dirty State）与关闭拦截提醒。
  - [x] 定时自动保存备份至应用数据目录，异常退出后再次启动提供“恢复上次未保存工程”弹窗。
  - [x] 最近打开工程列表（Recent Projects）与快捷入口。
  - [x] 缺失素材检测与重连弹窗（Relink Media）：当 `.veproj.json` 引用的本地文件被移动或改名时，引导用户重新定位并自动关联同目录素材。
- **验收标准**：强制结束进程后重启可 100% 恢复至最近 30 秒内的编辑进度。

---

## 阶段三：v0.4.0 — 字幕、专业音频与 GPU 视觉创作

本阶段打造面向短视频、教程与口播创作者的核心差异化能力。

### 3.1 字幕工作流与离线 AI 语音转字幕 `[P0]`
- **涉及模块**：`ve-core`、`ve-media`、新增 `ve-asr` crate（可选 Feature）、`MediaBin.tsx`、`InspectorPanel.tsx`
- **任务清单**：
  - [ ] **SRT / VTT 字幕导入导出**：一键解析 `.srt` 生成时间轴文字轨片段，支持批量修改整条文字轨的统一字体/字号/描边/底栏样式，以及导出标准 `.srt` 文件。
  - [ ] **离线 AI 自动识别字幕**：基于 `whisper.cpp`（Metal / CUDA / CPU 加速）或 ONNX SenseVoice，支持下载/管理本地模型，一键识别选中片段或整轨人声并生成精准时间轴字幕。
  - [ ] **文字入场/出场动画**：新增预设动画（淡入上浮、缩放弹入、打字机逐字显示、卡拉OK高亮逐词），在 `evaluator.rs` 与 `ve-render` 中确定性求值。
- **验收标准**：5 分钟中文口播视频在 Apple Silicon 上离线转字幕耗时 < 30 秒，且支持导出与预览完全一致的动态字幕。

### 3.2 智能剪口播（静音/气口自动检测与清理）`[P1]`
- **涉及模块**：`ve-media`、`ve-core`、`TimelineCanvas.tsx`
- **任务清单**：
  - [ ] 复用 `ve-media` 音频波形峰值分析，支持按响度阈值（dB）、最短静音时长、前后保留缓冲（Padding ms）检测静音区间。
  - [ ] 在时间轴高亮标记待剔除的静音片段，支持一键批量执行波纹删除（打包为单次可撤销操作）。
- **验收标准**：一键去除口播停顿气口后，音画严格同步且支持一键 `⌘Z` 完整复原。

### 3.3 专业音频引擎增强 `[P0]`
- **涉及模块**：`ve-audio`、`ve-media`、`ve-export`、`InspectorPanel.tsx`、`PreviewMonitor.tsx`
- **任务清单**：
  - [ ] **变速不变调（Pitch Preservation）**：引入时间拉伸算法（如 WSOLA / FFmpeg `atempo` / SoundTouch），解决倍速下人声畸变问题，并提供“保持音高”开关。
  - [ ] **实时立体声电平表（VU / Peak Meter）**：在播放器或工具栏旁提供低延迟双声道 dBFS 电平表及削波（Clip）红灯提示。
  - [ ] **响度标准化与人声处理**：支持一键响度标准化（`-14 LUFS` / `-16 LUFS`）、基础人声降噪（RNNoise / 频谱降噪）与 3 段均衡器（低/中/高音 EQ）。
  - [ ] **背景音乐自动闪避（Audio Ducking）**：检测到人声轨有声时自动压低指定 BGM 轨音量并平滑恢复。
- **验收标准**：2.0x 倍速播放口播人声清晰自然不发尖；多轨混音导出无爆音且符合目标响度标准。

### 3.4 调节层与扩展 GPU 特效库 `[P1]`
- **涉及模块**：`ve-core`、`ve-render`（WGSL Shader 管线）、`MediaBin.tsx`、`InspectorPanel.tsx`
- **任务清单**：
  - [ ] **调节层（Adjustment Layer）**：激活 `TrackKind::Effect`，支持在特效轨添加调节层片段，对其覆盖区间内的下方合成结果统一施加调色/LUT/滤镜。
  - [ ] **绿幕/色度抠像（Chroma Key）**：WGSL 色度距离抠像 + 边缘溢色抑制（Spill Suppression）+ 羽化调节。
  - [ ] **常用滤镜与画中画美化**：高斯模糊（含竖屏视频背景模糊一键适配）、暗角/辉光（Bloom）、画中画圆角与投影、多新增 8–10 种热门 GPU 转场（叠化闪白、故障风、径向模糊、翻页等）。
- **验收标准**：绿幕素材抠像边缘干净无绿边，多特效叠加在 1080p 预览下稳定 ≥ 30fps。

---

## 阶段四：v0.5.0 — 4K 高性能管线与专业导出

本阶段面向高分辨率（4K 60fps / HEVC / ProRes）长片剪辑与多样化发布需求，进一步释放 Rust + `wgpu` 架构红利。

### 4.1 入点/出点区间导出 & 封面截帧 `[P0]`
- **涉及模块**：`ve-core`、`ve-export`、`TimelineCanvas.tsx`、`ExportModal.tsx`、`PreviewMonitor.tsx`
- **任务清单**：
  - [ ] 支持快捷键 `I` / `O` 在时间轴设置入点（In）与出点（Out）区间，标尺高亮显示导出范围，`⌥X` 清除区间。
  - [ ] 导出弹窗新增“导出全部时间轴 / 仅导出入出点区间”选项（同时适用于视频导出与纯音频导出）。
  - [ ] 播放器工具栏新增“导出当前帧（PNG/JPG）”按钮，一键生成高清视频封面图。
- **验收标准**：区间导出精确到单帧，不产生多余黑帧或音画漂移。

### 4.2 专业编码格式与导出预设 `[P1]`
- **涉及模块**：`ve-export`、`ExportModal.tsx`
- **任务清单**：
  - [ ] 支持 **H.265 / HEVC**（macOS `hevc_videotoolbox` / Windows `hevc_mf` / 兜底 `libx265`）、**MOV (Apple ProRes 422 / 4444)**、**GIF 动图**（调色板优化）与 **透明通道 WebM / PNG 序列**。
  - [ ] 增加平台一键预设（抖音/小红书 1080p 竖屏、B站 4K 60fps、YouTube 高码率），实时估算输出文件大小。
  - [ ] 导出完成后支持“在访达/资源管理器中显示”与系统桌面通知。
- **验收标准**：不同操作系统下硬件编码器探测失败时平滑降级至软编并给出提示，打包产物继续通过 `pnpm verify:bundle` 零外部依赖体检。

### 4.3 4K 流畅剪辑引擎优化（代理媒体 + 帧预取）`[P1]`
- **涉及模块**：`ve-media`、`ve-render`、`src-tauri`、`PreviewMonitor.tsx`
- **任务清单**：
  - [ ] **后台异步帧预取（Look-Ahead Prefetch）**：播放期间独立解码线程提前解码后续 15–30 帧写入 LRU 缓存，消除 GOP 关键帧跳转卡顿。
  - [ ] **代理媒体工作流（Proxy Media）**：为 4K / 高码率 / H.265 素材一键后台生成轻量 720p/540p 代理文件；预览自动走代理、离线导出自动切换回无损原片。
  - [ ] **预览分辨率挡位切换**：在播放器右上角提供 `完整 / 1/2 / 1/4` 预览画质快速切换，兼顾低配机型与复杂多轨特效实时流畅度。
  - [ ] **（探索）零拷贝渲染路径**：评估将 `wgpu` 渲染结果直接绑定至原生子视图 Surface 或 WebGPU/SharedArrayBuffer 通道，降低 1080p/60fps 预览下的 CPU 回读与 IPC 拷贝开销。
- **验收标准**：4K 60fps H.265 多轨叠加文字与调色场景下，时间轴拖拽（Scrubbing）响应 < 35ms，播放不掉帧且音画同步误差 < 1 帧。

---

## 研发质量门禁与工程规范

每个版本合并前需满足以下基础检查：

1. **静态检查与单元测试**：`pnpm check`（TypeScript 类型检查 + `cargo clippy --workspace --all-targets`）与 `pnpm test:rust` 全部通过。
2. **核心模型确定性测试**：凡新增 `EditCommand` 或 `RenderPlan` 求值规则，必须在 `ve-core` 补充对应的 Undo/Redo 往返测试与序列化兼容测试（保持 `.veproj.json` 向后兼容或升级 `PROJECT_SCHEMA_VERSION` 迁移器）。
3. **跨平台零依赖打包验收**：涉及新增 FFmpeg Filter、音频库或本地 AI 运行时依赖时，同步更新 `scripts/prepare-ffmpeg-bundle.mjs` 与 `scripts/verify-bundle.mjs`，确保 macOS / Windows 发行包开箱即用。
