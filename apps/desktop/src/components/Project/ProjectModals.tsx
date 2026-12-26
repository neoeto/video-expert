import { AlertTriangle, FolderSearch, History, RotateCcw, X } from "lucide-react";
import { useEditorStore } from "../../store/editorStore";

export function ProjectModals() {
  const project = useEditorStore((s) => s.project);
  const recoveryInfo = useEditorStore((s) => s.recoveryInfo);
  const relinkModalOpen = useEditorStore((s) => s.relinkModalOpen);
  const missingAssetIds = useEditorStore((s) => s.missingAssetIds);
  const restoreAutosave = useEditorStore((s) => s.restoreAutosave);
  const discardAutosave = useEditorStore((s) => s.discardAutosave);
  const closeRelinkModal = useEditorStore((s) => s.closeRelinkModal);
  const relinkAssetDialog = useEditorStore((s) => s.relinkAssetDialog);

  const missingAssets = missingAssetIds
    .map((id) => project?.assets[id])
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  return (
    <>
      {/* Crash Recovery / Unsaved Autosave Modal */}
      {recoveryInfo && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl bg-studio-panel border border-studio-border shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-studio-border flex items-center gap-2">
              <History className="w-4 h-4 text-[#00D1FF]" />
              <h2 className="text-sm font-semibold text-studio-text">
                检测到上次未保存的自动备份
              </h2>
            </div>

            <div className="p-5 flex flex-col gap-3 text-xs text-studio-muted leading-relaxed">
              <p>
                系统发现工程{" "}
                <span className="text-studio-text font-semibold">
                  「{recoveryInfo.projectName}」
                </span>{" "}
                在{" "}
                <span className="font-mono text-[#00D1FF]">
                  {new Date(recoveryInfo.savedAtMs).toLocaleString()}
                </span>{" "}
                留有自动保存快照。是否立即恢复？
              </p>
              {recoveryInfo.originalPath && (
                <div className="px-2.5 py-1.5 rounded bg-studio-elevated border border-studio-border font-mono text-[10px] text-studio-muted truncate">
                  {recoveryInfo.originalPath}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-studio-border flex items-center justify-end gap-2 bg-studio-bg/40">
              <button
                onClick={() => void discardAutosave()}
                className="px-3.5 py-1.5 rounded-lg text-xs text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
              >
                忽略并丢弃
              </button>
              <button
                onClick={() => void restoreAutosave()}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#00D1FF] text-[#081018] hover:bg-[#33DBFF] flex items-center gap-1.5 transition"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                恢复未保存工程
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Missing Media Relink Modal */}
      {relinkModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-xl bg-studio-panel border border-studio-border shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-studio-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <h2 className="text-sm font-semibold text-studio-text">
                  重新定位缺失素材 ({missingAssets.length})
                </h2>
              </div>
              <button
                onClick={closeRelinkModal}
                className="p-1 rounded text-studio-muted hover:text-studio-text"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 flex flex-col gap-3 max-h-[60vh] overflow-y-auto">
              <p className="text-xs text-studio-muted">
                以下素材文件在原路径下未找到。定位其中一个文件后，系统会自动扫描同目录并批量重连其余同名缺失素材。
              </p>

              {missingAssets.length === 0 ? (
                <div className="py-8 text-center text-xs text-emerald-400">
                  所有素材均已正常连接！
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {missingAssets.map((asset) => (
                    <div
                      key={asset.id}
                      className="p-3 rounded-lg bg-studio-elevated border border-amber-500/30 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-studio-text truncate">
                          {asset.name}
                        </div>
                        <div
                          className="text-[10px] font-mono text-studio-muted truncate mt-0.5"
                          title={asset.path}
                        >
                          原路径：{asset.path}
                        </div>
                      </div>
                      <button
                        onClick={() => void relinkAssetDialog(asset.id)}
                        className="shrink-0 px-3 py-1.5 rounded-md text-xs font-medium bg-amber-400 text-[#0B0D12] hover:bg-amber-300 flex items-center gap-1.5 transition"
                      >
                        <FolderSearch className="w-3.5 h-3.5" />
                        定位文件
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-studio-border flex justify-end bg-studio-bg/40">
              <button
                onClick={closeRelinkModal}
                className="px-4 py-1.5 rounded-lg text-xs text-studio-muted hover:text-studio-text hover:bg-studio-elevated transition"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
