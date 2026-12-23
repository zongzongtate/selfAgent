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
    <div className="px-3 pt-2 space-y-2">
      {conflicts.map((c) => (
        <div
          key={c.id}
          className={`rounded-xl border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
            c.severity === 'high'
              ? 'bg-red-500/12 border-red-500/45 text-red-200'
              : 'bg-amber-500/12 border-amber-500/45 text-amber-200'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
            <div className="min-w-0">
              <div className="font-semibold flex items-center gap-2 flex-wrap">
                <span>多 Agent 工作区冲突预警</span>
                <span className="font-mono-num px-1.5 py-0.5 rounded bg-black/30 text-[11px]">
                  {c.project} {c.branch ? `· ${c.branch}` : ''}
                </span>
                <span className="text-[11px] opacity-85">
                  ({c.agents.map((a) => a.agent.toUpperCase()).join(' + ')})
                </span>
              </div>
              <div className="text-[11px] opacity-80 truncate mt-0.5">
                {c.overlappingFiles.length > 0
                  ? `重叠触碰文件：${c.overlappingFiles.slice(0, 4).join(', ')}`
                  : `同仓库并行活动中${c.gitDirtyFiles.length > 0 ? ` · 当前未提交变更 ${c.gitDirtyFiles.length} 个文件` : ''}`}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => handleViewDiff(c.cwd)}
              className="px-2.5 py-1 rounded-lg bg-black/30 hover:bg-black/50 border border-white/15 flex items-center gap-1 cursor-pointer"
            >
              <GitBranch className="w-3.5 h-3.5" />
              查看变更
            </button>
            <button
              disabled={creating === c.id}
              onClick={() => handleCreateWorktree(c)}
              className="px-2.5 py-1 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/40 text-amber-100 flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <FolderGit2 className="w-3.5 h-3.5" />
              {creating === c.id ? '创建中...' : '建独立 Worktree'}
            </button>
          </div>
        </div>
      ))}

      {diffOutput && (
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2.5 text-xs">
          <div className="flex items-center justify-between mb-1.5 text-[var(--text-secondary)]">
            <span className="font-mono-num truncate">git status & diff ({diffOutput.cwd})</span>
            <button
              onClick={() => setDiffOutput(null)}
              className="p-0.5 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <pre className="font-mono-num text-[11px] max-h-40 overflow-auto whitespace-pre-wrap text-[var(--text-primary)] bg-black/30 rounded-lg p-2">
            {diffOutput.text}
          </pre>
        </div>
      )}
    </div>
  );
};
