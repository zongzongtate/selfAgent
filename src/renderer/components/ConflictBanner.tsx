import React, { useState } from 'react';
import { AlertTriangle, GitBranch, FolderGit2, X } from 'lucide-react';
import type { ConflictAlert } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

export const ConflictBanner: React.FC<{ conflicts: ConflictAlert[] }> = ({ conflicts }) => {
  const showToast = useWorkbenchStore((s) => s.showToast);
  const [diffOutput, setDiffOutput] = useState<{ cwd: string; text: string } | null>(null);
  const [creating, setCreating] = useState<string | null>(null);

  if (conflicts.length === 0) return null;

  const handleViewDiff = async (cwd: string) => {
    const text = await window.workbench.getGitDiffSummary(cwd);
    setDiffOutput({ cwd, text });
  };

  const handleCreateWorktree = async (c: ConflictAlert) => {
    setCreating(c.id);
    const branch = `agent-wt-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`;
    const res = await window.workbench.createGitWorktree(c.cwd, branch);
    setCreating(null);
    if (res.ok) {
      showToast(`已创建独立 Worktree: ${res.path}`);
    } else {
      showToast(`创建 Worktree 失败: ${res.error}`);
    }
  };

  return (
    <div className="px-3 pt-2 space-y-2 max-h-[45vh] overflow-auto text-sm text-[var(--text-primary)]">
      {conflicts.map((c) => (
        <div
          key={c.id}
          className={`rounded-lg px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
            c.severity === 'high'
              ? 'pill-red'
              : 'pill-amber'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-[1_1_24rem] [overflow-wrap:anywhere]">
            <AlertTriangle className="size-5 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold flex items-center gap-2 flex-wrap">
                <span className="text-base font-bold">多 Agent 工作区冲突预警</span>
                <span className="font-mono-num px-1.5 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-primary)]">
                  {c.project} {c.branch ? `· ${c.branch}` : ''}
                </span>
                <span className="text-xs">
                  ({c.agents.map((a) => a.agent.toUpperCase()).join(' + ')})
                </span>
              </div>
              <div className="mt-1 select-text">
                {c.overlappingFiles.length > 0
                  ? `重叠触碰文件：${c.overlappingFiles.slice(0, 4).join(', ')}`
                  : `同仓库并行活动中${c.gitDirtyFiles.length > 0 ? ` · 当前未提交变更 ${c.gitDirtyFiles.length} 个文件` : ''}`}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => handleViewDiff(c.cwd)}
              className="btn-secondary px-2.5 py-1.5 rounded-lg flex items-center gap-1 cursor-pointer"
            >
              <GitBranch className="w-3.5 h-3.5" />
              查看变更
            </button>
            <button
              disabled={creating === c.id}
              onClick={() => handleCreateWorktree(c)}
              className="btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 px-2.5 py-1.5 rounded-lg flex items-center gap-1 cursor-pointer disabled:cursor-wait"
            >
              <FolderGit2 className="w-3.5 h-3.5" />
              {creating === c.id ? '创建中...' : '建独立 Worktree'}
            </button>
          </div>
        </div>
      ))}

      {diffOutput && (
        <div className="surface-card rounded-lg p-2.5">
          <div className="flex items-center justify-between mb-1.5 text-[var(--text-secondary)]">
            <span title={diffOutput.cwd} className="font-mono-num truncate">git status & diff ({diffOutput.cwd})</span>
            <button
              onClick={() => setDiffOutput(null)}
              title="关闭变更预览"
              className="btn-ghost p-1.5 rounded-lg cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <pre className="font-mono-num text-sm max-h-40 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] select-text leading-relaxed text-[var(--text-primary)] bg-[var(--bg-canvas)] rounded-lg p-2">
            {diffOutput.text}
          </pre>
        </div>
      )}
    </div>
  );
};
