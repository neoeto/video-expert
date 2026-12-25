import {
  Download,
  FilePlus2,
  FolderOpen,
  Music,
  Save,
  Sparkles,
} from "lucide-react";
import { useEditorStore } from "../../store/editorStore";

export function TopBar() {
  const project = useEditorStore((s) => s.project);
  const isNative = useEditorStore((s) => s.isNative);
  const newProject = useEditorStore((s) => s.newProject);
  const openProjectDialog = useEditorStore((s) => s.openProjectDialog);
  const saveProjectDialog = useEditorStore((s) => s.saveProjectDialog);
  const openExportModal = useEditorStore((s) => s.openExportModal);

  const settings = project?.settings;
  const resBadge = settings
    ? `${settings.width}×${settings.height} · ${Math.round(settings.fps.num / Math.max(1, settings.fps.den))}fps`
    : "1920×1080 · 30fps";

  return (
    <header className="h-12 bg-studio-panel border-b border-studio-border px-4 flex items-center justify-between shrink-0">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#00D1FF] to-[#2563EB] flex items-center justify-center shadow-lg shadow-cyan-500/20">
            <Sparkles className="w-4 h-4 text-white" />
          </div>
          <span className="font-semibold tracking-tight text-sm text-studio-text">
            VideoExpert
          </span>
        </div>

        <div className="h-4 w-px bg-studio-border mx-1" />

        <div className="flex items-center gap-1">
          <button
            onClick={() => void newProject()}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
            title="新建工程"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            新建
          </button>
          <button
            onClick={() => void openProjectDialog()}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
            title="打开 .veproj.json 工程"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            打开
          </button>
          <button
            onClick={() => void saveProjectDialog()}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
            title="保存工程"
          >
            <Save className="w-3.5 h-3.5" />
            保存
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-studio-text">
          {project?.name ?? "未命名工程"}
        </span>
        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-studio-elevated text-studio-muted border border-studio-border">
          {resBadge}
        </span>
        {!isNative && (
          <span className="text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
            Web UI 预览
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={() => openExportModal("audio")}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/25 transition"
        >
          <Music className="w-3.5 h-3.5" />
          提取/导出音频
        </button>
        <button
          onClick={() => openExportModal("video")}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[#00D1FF] text-[#081018] hover:bg-[#33DBFF] shadow-md shadow-cyan-500/20 transition"
        >
          <Download className="w-3.5 h-3.5" />
          导出视频
        </button>
      </div>
    </header>
  );
}
