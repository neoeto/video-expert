import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  Download,
  FilePlus2,
  FolderOpen,
  HelpCircle,
  Music,
  Save,
} from "lucide-react";
import { useEditorStore } from "../../store/editorStore";
import { AppLogo } from "./AppLogo";

export function TopBar() {
  const project = useEditorStore((s) => s.project);
  const dirty = useEditorStore((s) => s.dirty);
  const missingAssetIds = useEditorStore((s) => s.missingAssetIds);
  const recentProjects = useEditorStore((s) => s.recentProjects);
  const isNative = useEditorStore((s) => s.isNative);

  const newProject = useEditorStore((s) => s.newProject);
  const openProjectDialog = useEditorStore((s) => s.openProjectDialog);
  const openProjectByPath = useEditorStore((s) => s.openProjectByPath);
  const saveProject = useEditorStore((s) => s.saveProject);
  const dispatchEdit = useEditorStore((s) => s.dispatchEdit);
  const openExportModal = useEditorStore((s) => s.openExportModal);
  const openRelinkModal = useEditorStore((s) => s.openRelinkModal);
  const openHelpModal = useEditorStore((s) => s.openHelpModal);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [recentOpen, setRecentOpen] = useState(false);
  const recentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!recentOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (recentRef.current && !recentRef.current.contains(e.target as Node)) {
        setRecentOpen(false);
      }
    };
    window.addEventListener("mousedown", onDocClick);
    return () => window.removeEventListener("mousedown", onDocClick);
  }, [recentOpen]);

  const commitRename = () => {
    setEditingName(false);
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === project?.name) return;
    void dispatchEdit({ type: "renameProject", name: trimmed });
  };

  const settings = project?.settings;
  const resBadge = settings
    ? `${settings.width}×${settings.height} · ${Math.round(settings.fps.num / Math.max(1, settings.fps.den))}fps`
    : "1920×1080 · 30fps";

  return (
    <header className="h-12 bg-studio-panel border-b border-studio-border px-4 flex items-center justify-between shrink-0 select-none">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <AppLogo className="w-7 h-7 shrink-0" />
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

          <div ref={recentRef} className="relative flex items-center">
            <button
              onClick={() => void openProjectDialog()}
              className="flex items-center gap-1.5 px-2 py-1 rounded-l text-xs text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
              title="打开 .veproj.json 工程"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              打开
            </button>
            <button
              onClick={() => setRecentOpen((v) => !v)}
              className="px-1 py-1 rounded-r text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
              title="最近打开的工程"
            >
              <ChevronDown className="w-3 h-3" />
            </button>

            {recentOpen && (
              <div className="absolute left-0 top-full mt-1.5 z-50 w-72 rounded-lg bg-studio-panel border border-studio-border shadow-2xl py-1.5">
                <div className="px-3 py-1 text-[10px] font-semibold text-studio-muted flex items-center gap-1.5 border-b border-studio-border/60">
                  <Clock className="w-3 h-3" />
                  最近打开的工程
                </div>
                {recentProjects.length === 0 ? (
                  <div className="px-3 py-4 text-[11px] text-studio-muted text-center">
                    暂无最近工程记录
                  </div>
                ) : (
                  <div className="max-h-60 overflow-y-auto py-1">
                    {recentProjects.map((entry) => (
                      <button
                        key={entry.path}
                        onClick={() => {
                          setRecentOpen(false);
                          void openProjectByPath(entry.path);
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-studio-elevated transition flex flex-col"
                      >
                        <span className="text-xs font-medium text-studio-text truncate">
                          {entry.name}
                        </span>
                        <span
                          className="text-[10px] font-mono text-studio-muted truncate"
                          title={entry.path}
                        >
                          {entry.path}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            onClick={() => void saveProject(false)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
            title="保存工程 (⌘S；⇧⌘S 另存为)"
          >
            <Save className="w-3.5 h-3.5" />
            保存
          </button>
        </div>
      </div>

      {/* Center: Inline Editable Project Name + Dirty Dot + Res Badge */}
      <div className="flex items-center gap-2">
        {editingName ? (
          <input
            autoFocus
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              if (e.key === "Escape") setEditingName(false);
            }}
            className="px-2 py-0.5 rounded bg-studio-elevated border border-[#00D1FF] text-xs font-medium text-studio-text focus:outline-none w-44 text-center"
          />
        ) : (
          <button
            onDoubleClick={() => {
              setNameDraft(project?.name ?? "未命名工程");
              setEditingName(true);
            }}
            className="text-xs font-medium text-studio-text hover:text-[#00D1FF] flex items-center gap-1.5 transition"
            title="双击修改工程名称"
          >
            <span>{project?.name ?? "未命名工程"}</span>
            {dirty && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-amber-400"
                title="有未保存更改（已开启定时自动备份）"
              />
            )}
          </button>
        )}

        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-studio-elevated text-studio-muted border border-studio-border">
          {resBadge}
        </span>

        {missingAssetIds.length > 0 && (
          <button
            onClick={openRelinkModal}
            className="text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 hover:bg-amber-500/25 flex items-center gap-1 transition"
            title="存在缺失媒体文件，点击重连"
          >
            <AlertTriangle className="w-3 h-3" />
            缺失 {missingAssetIds.length}
          </button>
        )}

        {!isNative && (
          <span className="text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
            Web UI 预览
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={openHelpModal}
          className="flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs text-studio-muted hover:text-[#00D1FF] hover:bg-studio-elevated border border-transparent hover:border-studio-border transition"
          title="使用帮助与快捷键指南 (? / F1)"
        >
          <HelpCircle className="w-3.5 h-3.5" />
          帮助
        </button>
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
