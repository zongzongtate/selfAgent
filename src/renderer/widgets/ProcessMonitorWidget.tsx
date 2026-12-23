import React, { useEffect, useMemo, useState } from 'react';
import {
  Cpu,
  Link2,
  RefreshCw,
  Search,
  Sparkles,
  StopCircle,
} from 'lucide-react';
import type { ProcessCategory, ProcessInfo } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

function formatDuration(sec?: number): string {
  if (sec === undefined) return '-';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}m`;
}

const CAT_BADGE: Record<ProcessCategory, string> = {
  agent: 'bg-amber-500/20 text-amber-300',
  python: 'bg-sky-500/20 text-sky-300',
  node: 'bg-emerald-500/20 text-emerald-300',
  build: 'bg-violet-500/20 text-violet-300',
  server: 'bg-cyan-500/20 text-cyan-300',
  ssh: 'bg-pink-500/20 text-pink-300',
  docker: 'bg-blue-500/20 text-blue-300',
  other: 'bg-slate-500/20 text-slate-300',
};

export const ProcessMonitorWidget: React.FC = () => {
  const {
    processes,
    processesLoading,
    settings,
    tasks,
    refreshProcesses,
    saveTasks,
    sendContextToAgy,
    showToast,
  } = useWorkbenchStore();

  const [providerTab, setProviderTab] = useState<'all' | 'local' | 'ssh' | 'lan'>('all');
  const [category, setCategory] = useState<'all' | ProcessCategory>('all');
  const [query, setQuery] = useState('');
  const [confirmKill, setConfirmKill] = useState<ProcessInfo | null>(null);

  useEffect(() => {
    const ms = Math.max(2500, settings?.processPollIntervalMs || 4000);
    const id = setInterval(() => void refreshProcesses(), ms);
    return () => clearInterval(id);
  }, [settings?.processPollIntervalMs, refreshProcesses]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return processes.filter((p) => {
      if (providerTab !== 'all' && p.provider !== providerTab) return false;
      if (category !== 'all' && p.category !== category) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.commandLine.toLowerCase().includes(q) ||
        (p.projectGuess || '').toLowerCase().includes(q) ||
        String(p.pid).includes(q)
      );
    });
  }, [processes, providerTab, category, query]);

  const diagnoseWithAgy = (p: ProcessInfo) => {
    sendContextToAgy(
      {
        kind: 'process',
        label: `进程 ${p.name} (PID ${p.pid})`,
        content: JSON.stringify(p, null, 2),
      },
      `分析这个正在运行的进程用途、资源占用情况，判断是否存在异常或僵死风险：${p.name} (PID ${p.pid})`
    );
  };

  const linkToFirstActiveTask = async (p: ProcessInfo) => {
    const target = tasks.find((t) => t.status !== 'done');
    if (!target) {
      showToast('没有未完成任务可关联');
      return;
    }
    const next = tasks.map((t) =>
      t.id === target.id ? { ...t, linkedProcessKey: p.key, updatedAt: Date.now() } : t
    );
    await saveTasks(next);
    showToast(`已将进程 PID ${p.pid} 关联到任务「${target.title}」`);
  };

  const handleKill = async () => {
    if (!confirmKill) return;
    const res = await window.workbench.terminateProcess(confirmKill.pid, confirmKill.createTime);
    setConfirmKill(null);
    if (res.ok) {
      showToast(`已终止进程 PID ${confirmKill.pid}`);
      void refreshProcesses();
    } else {
      showToast(`终止失败: ${res.error}`);
    }
  };

  return (
    <div className="h-full flex flex-col gap-2 text-xs">
      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1">
          {(['all', 'local', 'ssh', 'lan'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setProviderTab(tab)}
              className={`px-2 py-0.5 rounded-md text-[11px] cursor-pointer ${
                providerTab === tab
                  ? 'bg-[var(--accent)] text-slate-950 font-semibold'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-white'
              }`}
            >
              {tab === 'all' ? '全部' : tab === 'local' ? '本机' : tab.toUpperCase()}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative">
            <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜进程/命令/PID"
              className="pl-6 pr-2 py-0.5 w-36 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-md text-[11px] outline-none"
            />
          </div>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as 'all' | ProcessCategory)}
            className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-md px-1.5 py-0.5 text-[11px]"
          >
            <option value="all">全部分类</option>
            <option value="agent">Agent</option>
            <option value="python">Python</option>
            <option value="node">Node</option>
            <option value="server">Server</option>
            <option value="build">Build</option>
            <option value="ssh">SSH</option>
            <option value="docker">Docker</option>
          </select>
          <button
            onClick={() => void refreshProcesses()}
            className="p-1 rounded-md bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${processesLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Kill Confirm Inline */}
      {confirmKill && (
        <div className="rounded-lg bg-red-500/15 border border-red-500/45 px-2.5 py-1.5 flex items-center justify-between gap-2 text-red-200">
          <span className="truncate">
            确认终止进程树 <b>{confirmKill.name}</b> (PID {confirmKill.pid})？
          </span>
          <div className="flex gap-1.5 shrink-0">
            <button
              onClick={() => setConfirmKill(null)}
              className="px-2 py-0.5 rounded bg-black/30 cursor-pointer"
            >
              取消
            </button>
            <button
              onClick={() => void handleKill()}
              className="px-2 py-0.5 rounded bg-red-500 text-white font-semibold cursor-pointer"
            >
              确认终止
            </button>
          </div>
        </div>
      )}

      {/* List */}
      <div className="flex-1 min-h-0 overflow-auto space-y-1.5 pr-0.5">
        {filtered.length === 0 ? (
          <div className="h-32 flex flex-col items-center justify-center text-[var(--text-muted)] gap-1">
            <Cpu className="w-5 h-5 opacity-40" />
            <span>暂无匹配的运行中任务进程</span>
          </div>
        ) : (
          filtered.slice(0, 60).map((p) => (
            <div
              key={p.key}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 hover:border-[var(--border-strong)] transition-colors"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${CAT_BADGE[p.category]}`}>
                    {p.category}
                  </span>
                  <span className="font-semibold truncate">{p.name}</span>
                  <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                    PID {p.pid}
                  </span>
                  {p.projectGuess && (
                    <span className="px-1.5 py-0.5 rounded bg-black/25 text-[10px] text-[var(--text-secondary)]">
                      {p.projectGuess}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0 font-mono-num text-[10px] text-[var(--text-secondary)]">
                  <span>{p.memoryMb !== undefined ? `${p.memoryMb} MB` : ''}</span>
                  <span>{formatDuration(p.elapsedSec)}</span>
                  <button
                    title="绑定到当前待办任务"
                    onClick={() => void linkToFirstActiveTask(p)}
                    className="p-0.5 hover:text-amber-400 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    title="交给 AGY 诊断"
                    onClick={() => diagnoseWithAgy(p)}
                    className="p-0.5 hover:text-sky-400 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                  </button>
                  {p.provider === 'local' && (
                    <button
                      title="终止进程"
                      onClick={() => setConfirmKill(p)}
                      className="p-0.5 hover:text-red-400 cursor-pointer"
                    >
                      <StopCircle className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-0.5 font-mono-num text-[10px] text-[var(--text-muted)] truncate" title={p.commandLine}>
                [{p.deviceName}] {p.commandLine}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
