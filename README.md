# VideoExpert — 高性能跨平台视频剪辑工作室

基于 **Rust 媒体与 GPU 渲染引擎（`wgpu` + 原生 `libav*` C FFI + `cpal`）+ Tauri v2 + React 19 / High-DPI Canvas 时间轴** 构建的类剪映（CapCut）跨平台桌面非线性视频编辑软件（NLE）。

## 核心架构

- `crates/ve-core`：微秒级时间轴模型、`.veproj.json` 工程格式、原子可逆 Undo/Redo 命令栈（分割/裁剪/倍速/磁吸/一键分离音频）、关键帧插值与确定性 `RenderPlan` 求值器。
- `crates/ve-media`：基于原生 `libavformat`/`libavcodec`/`libswscale`/`libswresample` C FFI 垫片的进程内帧精确解码器、LRU 帧缓存、波形峰值提取与独立音频文件提取（`WAV` / `MP3` / `AAC` / `FLAC` + 无损 Stream Copy）。
- `crates/ve-audio`：基于 `cpal` + 无锁 `ringbuf` 的多轨实时混音器与音频主时钟（Audio-Master Clock）。
- `crates/ve-render`：基于 `wgpu`（Metal / DX12 / Vulkan）的 WGSL GPU 合成管线，支持仿射变换、GPU 实时调色、7 种混合模式、3 种羽化蒙版、6 种 GPU 转场及 `cosmic-text` + `tiny-skia` 中文花字栅格化。
- `crates/ve-export`：所见即所得（WYSIWYG）离线 GPU 渲染 + 硬件加速 MP4 编码（macOS `VideoToolbox` / Windows `MediaFoundation` / 兜底 `libx264`）与纯音频极速导出。
- `apps/desktop`：Tauri v2 原生二进制帧流传输（零 Base64）+ 剪映风格暗黑四象限工作室 UI 与 60–120fps Canvas 2D 多轨时间轴。

## 快速启动

### 前置依赖
- **macOS**：`brew install ffmpeg pkg-config`、Rust 工具链、Node.js 22+、`pnpm`
- **Windows**：安装 FFmpeg 开发库（如 `vcpkg install ffmpeg`）与 `pkg-config`、MSVC Build Tools、Rust、Node.js + `pnpm`

### 开发与构建命令

```bash
# 安装前端依赖
pnpm install

# 启动原生桌面剪辑软件（Tauri + Vite 热更新）
pnpm dev

# 运行全套 Rust 单元测试 + FFmpeg/Metal GPU 端到端集成测试
pnpm test:rust

# 类型检查与前端生产构建
pnpm build:web

# 打包零外部依赖独立发行版（自动收集/重定位 FFmpeg 并执行零依赖体检）
pnpm build

# 单独准备 FFmpeg 随包依赖 / 单独校验产物零外部依赖
pnpm prepare:ffmpeg
pnpm verify:bundle
```

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` | 播放 / 暂停 |
| `←` / `→` | 逐帧步进 |
| `B` / `⇧B` | 在播放头位置分割片段 / 全轨分割 |
| `Q` / `W` | 波纹削头 / 波纹去尾（自动合拢后续片段） |
| `M` | 在播放头位置添加时间轴标记点 |
| `⌘C` / `⌘V` / `⌘D` | 复制 / 粘贴到播放头 / 复刻选中片段 |
| `⌘S` / `⇧⌘S` | 保存工程 / 另存为 |
| `Delete` / `Backspace` | 删除选中的片段 / 关键帧 / 标记点（按住 `Shift` 对片段波纹删除） |
| `⌘Z` / `⇧⌘Z` | 撤销 / 重做 |
| `N` | 切换时间轴磁吸对齐 |
| `⌘+` / `⌘-` | 放大 / 缩小时间轴 |
