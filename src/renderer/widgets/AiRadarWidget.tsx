import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bell,
  BellRing,
  Check,
  CheckCircle2,
  EyeOff,
  Flame,
  HelpCircle,
  Plug,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { AgentRun } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

export const AiRadarWidget: React.FC = () => {
  const {
    radar,
    hookStatus,
    dismissRadarRun,
    dismissCompletedRuns,
    updateFocusMode,
    setSettingsModalOpen,
  } = useWorkbenchStore();

  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const running = radar.runs.filter((r) => r.status === 'running');
  const attention = radar.runs.filter((r) => r.status === 'needs_attention');
  const completed = radar.runs.filter((r) => r.status === 'completed_unseen');
  const unknown = radar.runs.filter((r) => r.status === 'unknown');

  const renderCard = (run: AgentRun) => {
    const remainingSec = run.expiresAt
      ? Math.max(0, Math.ceil((run.expiresAt - now) / 1000))
      : null;

    return (
      <div
        key={run.id}
        className={`rounded-xl border px-3 py-2 text-xs transition-all ${
          run.status === 'needs_attention'
            ? 'bg-red-500/12 border-red-500/45'
            : run.status === 'completed_unseen'
              ? 'bg-emerald-500/10 border-emerald-500/35'
              : run.status === 'unknown'
                ? 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] opacity-70'
                : 'bg-[var(--bg-elevated)] border-[var(--border-strong)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {run.status === 'running' && (
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
            )}
            {run.status === 'needs_attention' && (
              <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
            )}
            {run.status === 'completed_unseen' && (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            )}
            {run.status === 'unknown' && (
              <HelpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}

            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                run.agent === 'codex'
                  ? 'bg-violet-500/20 text-violet-300'
                  : 'bg-sky-500/20 text-sky-300'
              }`}
            >
              {run.agent}
            </span>

            <span className="font-semibold truncate text-[var(--text-primary)]">
              {run.title}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 font-mono-num text-[11px]">
            {run.status === 'running' && (
              <span className="text-amber-400">{formatElapsed(now - run.startedAt)}</span>
            )}
            {run.status === 'completed_unseen' && remainingSec !== null && (
              <span className="text-emerald-300/80 text-[10px]">
                {Math.floor(remainingSec / 60)}:{String(remainingSec % 60).padStart(2, '0')} 后消
              </span>
            )}
            {(run.status === 'completed_unseen' ||
              run.status === 'needs_attention' ||
              run.status === 'unknown') && (
              <button
                onClick={() => void dismissRadarRun(run.id)}
                title="标记已读并从内存移除"
                className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] flex items-center gap-0.5 cursor-pointer"
              >
                <Check className="w-3 h-3" /> 已读
              </button>
            )}
          </div>
        </div>

        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
          <span className="truncate">
            {run.project}
            {run.branch ? ` (${run.branch})` : ''}
            {' · '}
            {run.reason || run.phase || (run.lastTool ? `工具: ${run.lastTool}` : '执行中')}
            {run.fullyIdle === false ? ' · 后台任务仍运行' : ''}
          </span>
          <span className="text-[10px] opacity-65 shrink-0">
            {run.confidence === 'low' ? '疑似活跃' : run.source}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col gap-2.5 text-xs">
      {/* Control strip */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void updateFocusMode({ enabled: !radar.focus.enabled })}
            className={`px-2 py-1 rounded-lg border flex items-center gap-1 cursor-pointer transition-colors ${
              radar.focus.enabled
                ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-white'
            }`}
          >
            <EyeOff className="w-3 h-3" />
            {radar.focus.enabled
              ? `专注静默${radar.focus.suppressedCount > 0 ? ` (${radar.focus.suppressedCount})` : ''}`
              : '专注模式'}
          </button>

          <button
            onClick={() =>
              void updateFocusMode({ notifyWhenAllDone: !radar.focus.notifyWhenAllDone })
            }
            className={`px-2 py-1 rounded-lg border flex items-center gap-1 cursor-pointer transition-colors ${
              radar.focus.notifyWhenAllDone
                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-white'
            }`}
          >
            {radar.focus.notifyWhenAllDone ? (
              <BellRing className="w-3 h-3 animate-bounce" />
            ) : (
              <Bell className="w-3 h-3" />
            )}
            全部跑完叫我
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {completed.length > 0 && (
            <button
              onClick={() => void dismissCompletedRuns()}
              className="px-2 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" /> 清已完成
            </button>
          )}
          <button
            onClick={() => setSettingsModalOpen(true)}
            title="管理 Codex / AGY Hooks 通道"
            className={`px-2 py-1 rounded-lg border flex items-center gap-1 cursor-pointer ${
              hookStatus?.codexInstalled && hookStatus?.agyInstalled
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                : 'bg-amber-500/12 border-amber-500/35 text-amber-300'
            }`}
          >
            <Plug className="w-3 h-3" />
            Hooks
          </button>
        </div>
      </div>

      {/* Ephemeral runs list */}
      <div className="flex-1 min-h-0 overflow-auto space-y-2.5 pr-0.5">
        {attention.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-red-400 flex items-center gap-1">
              <Flame className="w-3 h-3" /> 需要处理 ({attention.length})
            </div>
            {attention.map(renderCard)}
          </div>
        )}

        {running.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1">
              <Activity className="w-3 h-3" /> 正在运行 ({running.length})
            </div>
            {running.map(renderCard)}
          </div>
        )}

        {completed.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" /> 刚刚完成 · 阅后/超时即焚 ({completed.length})
            </div>
            {completed.map(renderCard)}
          </div>
        )}

        {unknown.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              状态待确认 ({unknown.length})
            </div>
            {unknown.map(renderCard)}
          </div>
        )}

        {radar.runs.length === 0 && (
          <div className="h-full min-h-[150px] rounded-xl border border-dashed border-[var(--border-subtle)] flex flex-col items-center justify-center text-center p-4 text-[var(--text-muted)] gap-1.5">
            <Sparkles className="w-5 h-5 opacity-45 text-[var(--accent)]" />
            <div className="font-medium text-[var(--text-secondary)]">
              当前没有运行中的 Codex / AGY 对话
            </div>
            <div className="text-[11px] max-w-[260px]">
              严格纯内存态 · 不留历史记录。开启任意 Codex / AGY 任务后会自动出现在此处，完成后短暂保留提醒即消。
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
