import React, { useState } from 'react';
import { Camera, FolderOpen, Play, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { ProjectSnapshot } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

export const SnapshotsWidget: React.FC = () => {
  const {
    snapshots,
    settings,
    activeLayoutName,
    sshHosts,
    snippets,
    saveSnapshots,
    updateSettings,
    setActiveLayoutName,
    showToast,
  } = useWorkbenchStore();

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [dir, setDir] = useState(settings?.activeProjectDir || '');
  const [cmdLabel, setCmdLabel] = useState('启动开发服务');
  const [cmdText, setCmdText] = useState('npm run dev');

  const captureCurrent = async () => {
    const snapName = name.trim() || settings?.activeProject || '工作现场';
    const targetDir = dir.trim() || settings?.activeProjectDir || '.';
    const snap: ProjectSnapshot = {
      id: `snap-${Date.now()}`,
      name: snapName,
      projectDir: targetDir,
      activeProjectFilter: snapName,
      pinnedSshIds: sshHosts.filter((h) => h.pinned).map((h) => h.id),
      pinnedSnippetIds: snippets.filter((s) => s.pinned).map((s) => s.id),
      launchCommands: cmdText.trim()
        ? [{ label: cmdLabel.trim() || '启动命令', command: cmdText.trim(), cwd: targetDir }]
        : [],
      layoutPresetName: activeLayoutName,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await saveSnapshots([snap, ...snapshots]);
    setName('');
    setCreating(false);
    showToast(`已保存项目上下文快照「${snapName}」（不含 AI 对话记录）`);
  };

  const restoreSnapshot = async (snap: ProjectSnapshot) => {
    await updateSettings({
      activeProject: snap.activeProjectFilter,
      activeProjectDir: snap.projectDir,
    });
    setActiveLayoutName(snap.layoutPresetName || 'default');
    showToast(`已切换工作上下文至「${snap.name}」`);
  };

  const runCmd = async (snapshotId: string, commandIndex: number, label: string) => {
    const res = await window.workbench.runSnapshotCommand(snapshotId, commandIndex);
    if (res.ok) showToast(`已在新终端启动: ${label}`);
    else showToast(`启动失败: ${res.error}`);
  };

  return (
    <div className="h-full flex flex-col gap-2.5 overflow-auto text-sm text-[var(--text-primary)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-[var(--text-secondary)]">
          只保存项目现场，排除 AI 聊天历史
        </span>
        <button
          onClick={() => {
            setDir(settings?.activeProjectDir || '');
            setCreating((v) => !v);
          }}
          aria-expanded={creating}
          className="px-2.5 py-1.5 rounded-lg btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 flex items-center gap-1 cursor-pointer"
        >
          <Plus className="size-3.5" /> 存快照
        </button>
      </div>

      {creating && (
        <div className="shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 grid gap-2 text-[var(--text-secondary)]">
          <label className="grid gap-1 text-xs font-semibold">
            快照名
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="快照名 / 项目名 (如 paper2ppt)"
              className="input-field min-w-0 rounded-lg text-sm font-normal w-full px-2.5 py-1.5"
            />
          </label>
          <label className="grid gap-1 text-xs font-semibold">
            项目目录
            <input
              value={dir}
              onChange={(e) => setDir(e.target.value)}
              placeholder="项目目录路径 (如 D:\project\...)"
              className="input-field min-w-0 rounded-lg text-sm font-normal w-full font-mono-num px-2.5 py-1.5"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <label className="grid min-w-0 flex-[1_1_8rem] gap-1 text-xs font-semibold">
              快捷命令名
              <input
                value={cmdLabel}
                onChange={(e) => setCmdLabel(e.target.value)}
                placeholder="快捷命令名"
                className="input-field min-w-0 w-full rounded-lg text-sm font-normal px-2.5 py-1.5"
              />
            </label>
            <label className="grid min-w-0 flex-[2_1_9rem] gap-1 text-xs font-semibold">
              启动命令
              <input
                value={cmdText}
                onChange={(e) => setCmdText(e.target.value)}
                placeholder="如 npm run dev"
                className="input-field min-w-0 w-full rounded-lg text-sm font-normal font-mono-num px-2.5 py-1.5"
              />
            </label>
          </div>
          <div className="flex justify-end gap-1.5">
            <button onClick={() => setCreating(false)} className="px-3 py-1.5 rounded-lg btn-ghost cursor-pointer">
              取消
            </button>
            <button
              onClick={() => void captureCurrent()}
              className="px-3 py-1.5 rounded-lg btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 cursor-pointer"
            >
              保存现场
            </button>
          </div>
        </div>
      )}

      <div className="space-y-2 pr-0.5">
        {snapshots.length === 0 ? (
          <div className="min-h-28 flex flex-col items-center justify-center text-[var(--text-secondary)] text-center gap-1">
            <Camera className="w-5 h-5" />
            <span>暂无项目上下文快照</span>
            <span className="text-xs">可一键固化目录、布局、启动命令，随时切换</span>
          </div>
        ) : (
          snapshots.map((snap) => (
            <div
              key={snap.id}
              className="surface-card rounded-lg p-2.5 space-y-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-base font-bold [overflow-wrap:anywhere]">{snap.name}</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => void restoreSnapshot(snap)}
                    className="px-2 py-1 rounded-lg btn-secondary flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="size-3.5" /> 切换
                  </button>
                  <button
                    title="打开目录"
                    onClick={() => void window.workbench.openPathInExplorer(snap.projectDir)}
                    className="btn-ghost p-1.5 rounded-lg cursor-pointer"
                  >
                    <FolderOpen className="size-3.5" />
                  </button>
                  <button
                    title="删除快照"
                    onClick={() => void saveSnapshots(snapshots.filter((x) => x.id !== snap.id))}
                    className="btn-ghost p-1.5 rounded-lg cursor-pointer"
                  >
                    <Trash2 className="size-4 text-[var(--danger)]" />
                  </button>
                </div>
              </div>
              <div className="font-mono-num text-[var(--text-secondary)] [overflow-wrap:anywhere] select-text">
                {snap.projectDir}
              </div>
              {snap.launchCommands.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {snap.launchCommands.map((c, idx) => (
                    <button
                      key={idx}
                      onClick={() => void runCmd(snap.id, idx, c.label)}
                      className="btn-secondary px-2 py-1 rounded-lg text-sm flex items-center gap-1 [overflow-wrap:anywhere] cursor-pointer"
                    >
                      <Play className="size-3.5 text-[var(--pill-emerald-text)]" />
                      {c.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
