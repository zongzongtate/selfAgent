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
    <div className="h-full flex flex-col gap-2 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-[var(--text-secondary)]">
          只保存项目现场，排除 AI 聊天历史
        </span>
        <button
          onClick={() => {
            setDir(settings?.activeProjectDir || '');
            setCreating((v) => !v);
          }}
          className="px-2 py-1 rounded-lg bg-[var(--accent)] text-slate-950 font-semibold flex items-center gap-1 cursor-pointer"
        >
          <Plus className="w-3 h-3" /> 存快照
        </button>
      </div>

      {creating && (
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2 space-y-1.5">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="快照名 / 项目名 (如 paper2ppt)"
            className="w-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
          />
          <input
            value={dir}
            onChange={(e) => setDir(e.target.value)}
            placeholder="项目目录路径 (如 D:\project\...)"
            className="w-full font-mono-num text-[11px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
          />
          <div className="flex gap-1">
            <input
              value={cmdLabel}
              onChange={(e) => setCmdLabel(e.target.value)}
              placeholder="快捷命令名"
              className="w-24 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
            />
            <input
              value={cmdText}
              onChange={(e) => setCmdText(e.target.value)}
              placeholder="如 npm run dev"
              className="flex-1 font-mono-num text-[11px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
            />
          </div>
          <div className="flex justify-end gap-1.5">
            <button onClick={() => setCreating(false)} className="px-2 py-0.5 rounded bg-white/5 cursor-pointer">
              取消
            </button>
            <button
              onClick={() => void captureCurrent()}
              className="px-2.5 py-0.5 rounded bg-[var(--accent)] text-slate-950 font-semibold cursor-pointer"
            >
              保存现场
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-auto space-y-2 pr-0.5">
        {snapshots.length === 0 ? (
          <div className="h-28 flex flex-col items-center justify-center text-[var(--text-muted)] text-center gap-1">
            <Camera className="w-5 h-5 opacity-45" />
            <span>暂无项目上下文快照</span>
            <span className="text-[10px]">可一键固化目录、布局、启动命令，随时切换</span>
          </div>
        ) : (
          snapshots.map((snap) => (
            <div
              key={snap.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold truncate">{snap.name}</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => void restoreSnapshot(snap)}
                    className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> 切换
                  </button>
                  <button
                    title="打开目录"
                    onClick={() => void window.workbench.openPathInExplorer(snap.projectDir)}
                    className="p-1 rounded hover:bg-white/10 text-amber-400 cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => void saveSnapshots(snapshots.filter((x) => x.id !== snap.id))}
                    className="p-1 text-red-400/70 hover:text-red-300 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <div className="font-mono-num text-[10px] text-[var(--text-muted)] truncate">
                {snap.projectDir}
              </div>
              {snap.launchCommands.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {snap.launchCommands.map((c, idx) => (
                    <button
                      key={idx}
                      onClick={() => void runCmd(snap.id, idx, c.label)}
                      className="px-2 py-0.5 rounded bg-black/30 hover:bg-white/10 border border-white/10 text-[10px] flex items-center gap-1 cursor-pointer"
                    >
                      <Play className="w-2.5 h-2.5 text-emerald-400" />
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
