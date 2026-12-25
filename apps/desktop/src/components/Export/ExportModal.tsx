import { useEffect, useState } from "react";
import { Download, Film, Music, X } from "lucide-react";
import { api, isTauriRuntime } from "../../api/bridge";
import { useEditorStore } from "../../store/editorStore";
import type { AudioExportFormat, ExportProgress } from "../../types/editor";

const VIDEO_RES_PRESETS = [
  { label: "1080p 横屏 (1920×1080)", w: 1920, h: 1080 },
  { label: "720p 横屏 (1280×720)", w: 1280, h: 720 },
  { label: "4K 超清 (3840×2160)", w: 3840, h: 2160 },
  { label: "1080p 竖屏 (1080×1920)", w: 1080, h: 1920 },
];

export function ExportModal() {
  const modal = useEditorStore((s) => s.exportModal);
  const project = useEditorStore((s) => s.project);
  const closeExportModal = useEditorStore((s) => s.closeExportModal);
  const showToast = useEditorStore((s) => s.showToast);

  const [mode, setMode] = useState<"video" | "audio">(modal.mode);
  const [resIdx, setResIdx] = useState(0);
  const [fps, setFps] = useState(30);
  const [videoBitrate, setVideoBitrate] = useState(12000);
  const [preferHw, setPreferHw] = useState(true);

  const [audioFormat, setAudioFormat] = useState<AudioExportFormat>("wav");
  const [audioBitrate, setAudioBitrate] = useState(256);
  const [audioSampleRate, setAudioSampleRate] = useState(48000);
  const [audioScope, setAudioScope] = useState<"timeline" | "asset">(
    modal.assetId ? "asset" : "timeline"
  );
  const [streamCopy, setStreamCopy] = useState(false);

  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);

  useEffect(() => {
    if (modal.open) {
      setMode(modal.mode);
      setAudioScope(modal.assetId ? "asset" : "timeline");
      setProgress(null);
      setJobId(null);
    }
  }, [modal]);

  if (!modal.open) return null;

  const isRunning = Boolean(jobId && progress && !progress.done);
  const targetAsset = modal.assetId ? project?.assets[modal.assetId] : null;

  const handleStartExport = async () => {
    if (!isTauriRuntime()) {
      showToast("请在桌面端 Tauri 运行时中执行导出", "info");
      return;
    }

    const baseName = (project?.name || "video_export").replace(/\s+/g, "_");
    if (mode === "video") {
      const outPath = await api.pickExportPath(`${baseName}.mp4`, "MP4 视频", "mp4");
      if (!outPath) return;
      const preset = VIDEO_RES_PRESETS[resIdx];
      try {
        const id = await api.startVideoExport(
          {
            outputPath: outPath,
            width: preset.w,
            height: preset.h,
            fpsNum: fps,
            fpsDen: 1,
            videoBitrateKbps: videoBitrate,
            audioBitrateKbps: 192,
            preferHardwareEncoder: preferHw,
          },
          (p) => {
            setProgress(p);
            if (p.done) {
              setJobId(null);
              if (p.error) {
                showToast(`导出失败: ${p.error}`, "error");
              } else {
                showToast("视频导出成功！", "success");
              }
            }
          }
        );
        setJobId(id);
      } catch (e) {
        showToast(`启动导出失败: ${String(e)}`, "error");
      }
    } else {
      const ext = audioFormat === "aac" ? "m4a" : audioFormat;
      const outPath = await api.pickExportPath(
        `${baseName}_audio.${ext}`,
        `${audioFormat.toUpperCase()} 音频`,
        ext
      );
      if (!outPath) return;
      try {
        const id = await api.startAudioExport(
          {
            outputPath: outPath,
            format: audioFormat,
            bitrateKbps: audioBitrate,
            sampleRate: audioSampleRate,
            assetId: audioScope === "asset" ? modal.assetId : null,
            startUs: audioScope === "asset" ? modal.startUs : null,
            durationUs: audioScope === "asset" ? modal.durationUs : null,
            streamCopyIfPossible: streamCopy,
          },
          (p) => {
            setProgress(p);
            if (p.done) {
              setJobId(null);
              if (p.error) {
                showToast(`音频导出失败: ${p.error}`, "error");
              } else {
                showToast("音频提取导出成功！", "success");
              }
            }
          }
        );
        setJobId(id);
      } catch (e) {
        showToast(`启动音频导出失败: ${String(e)}`, "error");
      }
    }
  };

  const handleCancel = async () => {
    if (jobId) {
      await api.cancelExport(jobId);
      setJobId(null);
      showToast("已取消导出任务", "info");
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-xl bg-studio-panel border border-studio-border shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-studio-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            {mode === "video" ? (
              <Film className="w-4 h-4 text-[#00D1FF]" />
            ) : (
              <Music className="w-4 h-4 text-emerald-400" />
            )}
            <h2 className="text-sm font-semibold text-studio-text">
              {mode === "video" ? "导出成片视频 (GPU 硬编)" : "提取并导出独立音频"}
            </h2>
          </div>
          <button
            disabled={isRunning}
            onClick={closeExportModal}
            className="p-1 rounded text-studio-muted hover:text-studio-text disabled:opacity-30"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="px-5 pt-4 flex gap-2">
          <button
            disabled={isRunning}
            onClick={() => setMode("video")}
            className={`flex-1 py-2 rounded-lg text-xs font-medium border flex items-center justify-center gap-1.5 transition ${
              mode === "video"
                ? "border-[#00D1FF] bg-[#00D1FF]/15 text-[#00D1FF]"
                : "border-studio-border bg-studio-elevated text-studio-muted"
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            导出 MP4 视频
          </button>
          <button
            disabled={isRunning}
            onClick={() => setMode("audio")}
            className={`flex-1 py-2 rounded-lg text-xs font-medium border flex items-center justify-center gap-1.5 transition ${
              mode === "audio"
                ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                : "border-studio-border bg-studio-elevated text-studio-muted"
            }`}
          >
            <Music className="w-3.5 h-3.5" />
            提取导出纯音频
          </button>
        </div>

        {/* Settings Form */}
        <div className="p-5 flex flex-col gap-4 text-xs">
          {mode === "video" ? (
            <>
              <div className="flex flex-col gap-1.5">
                <label className="text-studio-muted">输出分辨率</label>
                <select
                  value={resIdx}
                  onChange={(e) => setResIdx(Number(e.target.value))}
                  className="px-3 py-2 rounded-lg bg-studio-elevated border border-studio-border text-studio-text"
                >
                  {VIDEO_RES_PRESETS.map((p, idx) => (
                    <option key={p.label} value={idx}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-studio-muted">帧率 (FPS)</label>
                  <select
                    value={fps}
                    onChange={(e) => setFps(Number(e.target.value))}
                    className="px-3 py-2 rounded-lg bg-studio-elevated border border-studio-border text-studio-text"
                  >
                    <option value={24}>24 fps (电影)</option>
                    <option value={30}>30 fps (标准)</option>
                    <option value={60}>60 fps (丝滑高帧)</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-studio-muted">视频码率</label>
                  <select
                    value={videoBitrate}
                    onChange={(e) => setVideoBitrate(Number(e.target.value))}
                    className="px-3 py-2 rounded-lg bg-studio-elevated border border-studio-border text-studio-text"
                  >
                    <option value={6000}>6 Mbps (轻量)</option>
                    <option value={12000}>12 Mbps (推荐高清)</option>
                    <option value={25000}>25 Mbps (高画质)</option>
                    <option value={45000}>45 Mbps (4K 母带)</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-studio-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={preferHw}
                  onChange={(e) => setPreferHw(e.target.checked)}
                />
                启用系统硬件加速编码（macOS VideoToolbox / Windows MediaFoundation）
              </label>
            </>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <label className="text-studio-muted">提取来源</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setAudioScope("timeline")}
                    className={`py-2 px-3 rounded-lg border text-left transition ${
                      audioScope === "timeline"
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-studio-border bg-studio-elevated text-studio-muted"
                    }`}
                  >
                    整条时间轴混音
                  </button>
                  <button
                    disabled={!modal.assetId}
                    onClick={() => setAudioScope("asset")}
                    className={`py-2 px-3 rounded-lg border text-left disabled:opacity-35 transition ${
                      audioScope === "asset"
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-studio-border bg-studio-elevated text-studio-muted"
                    }`}
                  >
                    {targetAsset ? `素材: ${targetAsset.name}` : "当前素材 / 片段"}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(["wav", "mp3", "aac", "flac"] as AudioExportFormat[]).map((fmt) => (
                  <button
                    key={fmt}
                    onClick={() => setAudioFormat(fmt)}
                    className={`py-2 rounded-lg font-mono uppercase border transition ${
                      audioFormat === fmt
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-studio-border bg-studio-elevated text-studio-muted"
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-studio-muted">采样率</label>
                  <select
                    value={audioSampleRate}
                    onChange={(e) => setAudioSampleRate(Number(e.target.value))}
                    className="px-3 py-2 rounded-lg bg-studio-elevated border border-studio-border text-studio-text"
                  >
                    <option value={44100}>44.1 kHz</option>
                    <option value={48000}>48 kHz (专业视频标准)</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-studio-muted">音频码率 (MP3/AAC)</label>
                  <select
                    value={audioBitrate}
                    onChange={(e) => setAudioBitrate(Number(e.target.value))}
                    className="px-3 py-2 rounded-lg bg-studio-elevated border border-studio-border text-studio-text"
                  >
                    <option value={128}>128 kbps</option>
                    <option value={192}>192 kbps</option>
                    <option value={256}>256 kbps (高音质)</option>
                    <option value={320}>320 kbps (极高)</option>
                  </select>
                </div>
              </div>

              {audioScope === "asset" && audioFormat === "aac" && (
                <label className="flex items-center gap-2 text-studio-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={streamCopy}
                    onChange={(e) => setStreamCopy(e.target.checked)}
                  />
                  优先使用无损 Stream Copy 直接提取（零重编码极速）
                </label>
              )}
            </>
          )}

          {/* Progress Bar */}
          {progress && (
            <div className="p-3 rounded-lg bg-studio-elevated border border-studio-border flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className={progress.error ? "text-rose-400" : "text-studio-text"}>
                  {progress.error ?? progress.stage}
                </span>
                <span className="font-mono text-[#00D1FF]">
                  {progress.percent.toFixed(1)}%
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-studio-bg overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    progress.error
                      ? "bg-rose-500"
                      : mode === "audio"
                        ? "bg-emerald-400"
                        : "bg-[#00D1FF]"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }}
                />
              </div>
              {progress.fps > 0 && !progress.done && (
                <div className="text-[10px] font-mono text-studio-muted flex justify-between">
                  <span>
                    帧 {progress.currentFrame} / {progress.totalFrames}
                  </span>
                  <span>
                    {progress.fps.toFixed(1)} fps · ETA {progress.etaSeconds.toFixed(1)}s
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-studio-border flex items-center justify-end gap-2 bg-studio-bg/40">
          {isRunning ? (
            <button
              onClick={() => void handleCancel()}
              className="px-4 py-2 rounded-lg text-xs font-medium bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition"
            >
              取消导出
            </button>
          ) : (
            <>
              <button
                onClick={closeExportModal}
                className="px-4 py-2 rounded-lg text-xs text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
              >
                关闭
              </button>
              <button
                onClick={() => void handleStartExport()}
                className={`px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition ${
                  mode === "audio"
                    ? "bg-emerald-500 text-[#05180D] hover:bg-emerald-400"
                    : "bg-[#00D1FF] text-[#081018] hover:bg-[#33DBFF]"
                }`}
              >
                <Download className="w-3.5 h-3.5" />
                {mode === "audio" ? "选择位置并提取音频" : "选择位置并开始导出"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
