import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  Cpu,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  StopCircle,
  Trash2,
  X,
} from 'lucide-react';
import type { ProcessInfo, WatchedProcessRule } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

function formatDuration(sec?: number): string {
  if (sec === undefined) return '-';
  if (sec < 60) return `${sec}秒`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}分钟`;
  const h = Math.floor(m / 60);
  return `${h}小时${m % 60}分`;
}

export const ProcessMonitorWidget: React.FC = () => {
  const {
    processes,
    watchedProcesses,
    watchedStatuses,
    processesLoading,
    settings,
    refreshProcesses,
    saveWatchedProcesses,
    sendContextToAgy,
    showToast,
  } = useWorkbenchStore();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerTab, setPickerTab] = useState<'pick' | 'manual'>('pick');
  const [pickerSearch, setPickerSearch] = useState('');

  // Manual rule fields
  const [manualLabel, setManualLabel] = useState('');
  const [manualProcessName, setManualProcessName] = useState('');
  const [manualKeyword, setManualKeyword] = useState('');
  const [manualNotify, setManualNotify] = useState(true);

  useEffect(() => {
    void refreshProcesses();
  }, [refreshProcesses]);

  const pickerCandidates = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    return processes
      .filter((p) => {
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.commandLine.toLowerCase().includes(q) ||
          String(p.pid).includes(q) ||
          p.deviceName.toLowerCase().includes(q)
        );
      })
      .slice(0, 50);
  }, [processes, pickerSearch]);

  const addFromLiveProcess = async (p: ProcessInfo, mode: 'keyword' | 'exact_pid') => {
    // Extract a clean distinguishing keyword (e.g. script name or project name) if available
    const scriptMatch = p.commandLine.match(/([^\s"'\\/]+\.(?:py|js|ts|mjs|sh|exe))/i);
    const guessedKeyword =
      p.projectGuess || (scriptMatch && scriptMatch[1].toLowerCase() !== p.name.toLowerCase() ? scriptMatch[1] : undefined);

    const rule: WatchedProcessRule = {
      id: `watch-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      label:
        mode === 'exact_pid'
          ? `${p.name} (PID ${p.pid})`
          : guessedKeyword
            ? `${guessedKeyword} (${p.name})`
            : p.name,
      matchMode: mode,
      provider: p.provider,
      deviceId: p.deviceId,
      processName: p.name,
      keyword: mode === 'keyword' ? guessedKeyword : undefined,
      exactPid: mode === 'exact_pid' ? p.pid : undefined,
      exactCreateTime: mode === 'exact_pid' ? p.createTime : undefined,
      notifyOnExit: true,
      createdAt: Date.now(),
    };

    await saveWatchedProcesses([rule, ...watchedProcesses]);
    setPickerOpen(false);
    showToast(`已添加到我的监控清单：「${rule.label}」`);
  };

  const addManualRule = async () => {
    if (!manualLabel.trim() || (!manualProcessName.trim() && !manualKeyword.trim())) {
      showToast('请填写监控名称，并至少填一个程序名或关键词');
      return;
    }
    const rule: WatchedProcessRule = {
      id: `watch-${Date.now()}`,
      label: manualLabel.trim(),
      matchMode: 'keyword',
      provider: 'all',
      processName: manualProcessName.trim() || undefined,
      keyword: manualKeyword.trim() || undefined,
      notifyOnExit: manualNotify,
      createdAt: Date.now(),
    };
    await saveWatchedProcesses([rule, ...watchedProcesses]);
    setManualLabel('');
    setManualProcessName('');
    setManualKeyword('');
    setPickerOpen(false);
    showToast(`已添加监控规则：「${rule.label}」`);
  };

  const toggleNotify = async (ruleId: string) => {
    const next = watchedProcesses.map((r) =>
      r.id === ruleId ? { ...r, notifyOnExit: !r.notifyOnExit } : r
    );
    await saveWatchedProcesses(next);
  };

  const removeRule = async (ruleId: string) => {
    await saveWatchedProcesses(watchedProcesses.filter((r) => r.id !== ruleId));
  };

  const handleStop = async (p: ProcessInfo) => {
    const res = await window.workbench.terminateProcess(p.pid, p.createTime);
    if (res.ok) {
      showToast(`已停止进程 ${p.name} (PID ${p.pid})`);
      void refreshProcesses();
    } else if (res.error && res.error !== '用户已取消') {
      showToast(`停止失败：${res.error}`);
    }
  };

  return (
    <div className="h-full flex flex-col gap-3 text-sm">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <div className="font-bold text-base flex items-center gap-2">
            <span>我添加的进程监控</span>
            <span className="text-xs font-mono-num px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
              运行中 {watchedStatuses.filter((s) => s.running).length} / 共 {watchedStatuses.length}
            </span>
          </div>
          <div className="text-xs text-[var(--text-muted)] mt-0.5">
            只展示你主动添加监控的程序，不堆砌系统里无关的杂项进程
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => void refreshProcesses()}
            className="px-3 py-2 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${processesLoading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <button
            onClick={() => {
              void refreshProcesses();
              setPickerOpen((v) => !v);
            }}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow"
          >
            <Plus className="w-4 h-4" />
            添加要监控的进程
          </button>
        </div>
      </div>

      {/* Add Watch Modal / Inline Drawer */}
      {pickerOpen && (
        <div className="rounded-2xl border border-amber-500/45 bg-[var(--bg-elevated)] p-3.5 space-y-3 shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs">
              <button
                onClick={() => setPickerTab('pick')}
                className={`px-3 py-1.5 rounded-xl font-bold cursor-pointer ${
                  pickerTab === 'pick'
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                }`}
              >
                方式 1：从正在跑的程序里直接挑（最简单）
              </button>
              <button
                onClick={() => setPickerTab('manual')}
                className={`px-3 py-1.5 rounded-xl font-bold cursor-pointer ${
                  pickerTab === 'manual'
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                }`}
              >
                方式 2：按名称/关键词手动填
              </button>
            </div>
            <button
              onClick={() => setPickerOpen(false)}
              className="p-1 rounded-lg hover:bg-white/10 text-[var(--text-muted)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {pickerTab === 'pick' ? (
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="搜一下程序名或脚本关键词（如 python / node / train / vite）..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-xs outline-none focus:border-amber-400"
                />
              </div>
              <div className="max-h-52 overflow-auto space-y-1.5 pr-1">
                {pickerCandidates.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                    没有搜到匹配的运行中程序
                  </div>
                ) : (
                  pickerCandidates.map((p) => (
                    <div
                      key={p.key}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold flex items-center gap-2">
                          <span>{p.name}</span>
                          <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                            PID {p.pid} · {p.memoryMb || 0}MB · {p.deviceName}
                          </span>
                        </div>
                        <div className="font-mono-num text-[10px] text-[var(--text-muted)] truncate mt-0.5">
                          {p.commandLine}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => void addFromLiveProcess(p, 'keyword')}
                          className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/40 text-emerald-200 font-semibold cursor-pointer"
                        >
                          + 持续监控
                        </button>
                        <button
                          onClick={() => void addFromLiveProcess(p, 'exact_pid')}
                          className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[var(--text-secondary)] cursor-pointer"
                        >
                          只盯本次
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
              <div className="space-y-1">
                <label className="text-[var(--text-secondary)] font-medium">给它起个好懂的名字 *</label>
                <input
                  value={manualLabel}
                  onChange={(e) => setManualLabel(e.target.value)}
                  placeholder="例如：微调训练脚本 / 前端服务"
                  className="w-full rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[var(--text-secondary)] font-medium">程序名（可选）</label>
                <input
                  value={manualProcessName}
                  onChange={(e) => setManualProcessName(e.target.value)}
                  placeholder="例如：python.exe 或 node"
                  className="w-full font-mono-num rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[var(--text-secondary)] font-medium">命令行关键词（可选）</label>
                <input
                  value={manualKeyword}
                  onChange={(e) => setManualKeyword(e.target.value)}
                  placeholder="例如：train.py 或 uvicorn"
                  className="w-full font-mono-num rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 outline-none"
                />
              </div>
              <div className="md:col-span-3 flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manualNotify}
                    onChange={(e) => setManualNotify(e.target.checked)}
                  />
                  <span>进程运行结束或意外停止时，弹出系统提醒我</span>
                </label>
                <button
                  onClick={() => void addManualRule()}
                  className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold cursor-pointer"
                >
                  保存并开始监控
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Watchlist Cards (ONLY user's added items!) */}
      <div className="flex-1 min-h-0 overflow-auto space-y-2.5 pr-1">
        {watchedStatuses.length === 0 ? (
          <div className="h-52 rounded-2xl border border-dashed border-[var(--border-subtle)] flex flex-col items-center justify-center text-center p-6 gap-3">
            <Cpu className="w-8 h-8 text-amber-400 opacity-60" />
            <div className="space-y-1">
              <div className="font-bold text-sm text-[var(--text-primary)]">
                你的监控清单还是空的
              </div>
              <div className="text-xs text-[var(--text-muted)] max-w-md">
                点下面按钮挑出你关心的训练任务、开发服务或后台脚本，之后这里只安静地盯着它们，跑完还能自动提醒你。
              </div>
            </div>
            <button
              onClick={() => {
                void refreshProcesses();
                setPickerOpen(true);
              }}
              className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> 添加第一个监控进程
            </button>
          </div>
        ) : (
          watchedStatuses.map(({ rule, running, matches, lastSeenAt }) => (
            <div
              key={rule.id}
              className={`rounded-2xl border p-3.5 space-y-2.5 transition-all ${
                running
                  ? 'bg-emerald-500/8 border-emerald-500/45'
                  : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 shrink-0 ${
                      running
                        ? 'bg-emerald-500/25 text-emerald-300'
                        : 'bg-white/10 text-[var(--text-muted)]'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        running ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
                      }`}
                    />
                    {running ? `运行中 (${matches.length})` : '未运行'}
                  </span>

                  <span className="font-bold text-sm truncate">{rule.label}</span>

                  <span className="text-[11px] font-mono-num text-[var(--text-muted)]">
                    {rule.matchMode === 'exact_pid'
                      ? `指定 PID ${rule.exactPid}`
                      : [rule.processName, rule.keyword].filter(Boolean).join(' + ')}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 text-xs">
                  <button
                    onClick={() => void toggleNotify(rule.id)}
                    title="开启后，进程停止时自动弹出提醒"
                    className={`px-2.5 py-1 rounded-xl border flex items-center gap-1 cursor-pointer ${
                      rule.notifyOnExit
                        ? 'bg-amber-500/20 border-amber-500/45 text-amber-200'
                        : 'bg-black/20 border-[var(--border-subtle)] text-[var(--text-muted)]'
                    }`}
                  >
                    {rule.notifyOnExit ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
                    {rule.notifyOnExit ? '结束提醒' : '静默'}
                  </button>
                  <button
                    title="移出监控清单"
                    onClick={() => void removeRule(rule.id)}
                    className="p-1.5 rounded-xl hover:bg-red-500/20 text-red-400/80 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {running ? (
                <div className="space-y-1.5">
                  {matches.map((p) => (
                    <div
                      key={p.key}
                      className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono-num text-[var(--text-primary)] flex items-center gap-2 flex-wrap">
                          <span className="font-semibold">{p.name}</span>
                          <span className="text-[var(--text-muted)]">PID {p.pid}</span>
                          <span className="text-sky-300">{p.memoryMb || 0} MB</span>
                          <span className="text-amber-300">已跑 {formatDuration(p.elapsedSec)}</span>
                          <span className="text-[var(--text-muted)]">[{p.deviceName}]</span>
                        </div>
                        <div className="font-mono-num text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                          {p.commandLine}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() =>
                            sendContextToAgy(
                              {
                                kind: 'process',
                                label: `监控进程: ${rule.label}`,
                                content: JSON.stringify(p, null, 2),
                              },
                              `帮我看看我监控的「${rule.label}」(PID ${p.pid}) 当前状态是否正常：`
                            )
                          }
                          className="px-2 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 flex items-center gap-1 cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5" /> 问 AGY
                        </button>
                        {p.provider === 'local' && (
                          <button
                            onClick={() => void handleStop(p)}
                            className="px-2 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/30 text-red-300 flex items-center gap-1 cursor-pointer"
                          >
                            <StopCircle className="w-3.5 h-3.5" /> 停止
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-[var(--text-muted)]">
                  {lastSeenAt
                    ? `最近一次检测到运行：${new Date(lastSeenAt).toLocaleTimeString()}`
                    : '当前未检测到该任务运行，启动后会自动亮绿灯'}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
