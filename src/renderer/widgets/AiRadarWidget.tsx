import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bell,
  BellRing,
  Brain,
  Check,
  CheckCircle2,
  Cpu,
  EyeOff,
  Flame,
  Gauge,
  HelpCircle,
  Plug,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  formatReasoningEffortLabel,
  formatSurfaceLabel,
  getEffortBadgeTone,
} from '../../shared/model-meta';
import { formatResetCountdown, getQuotaTone } from '../../shared/quota-parser';
import type { AgentRun, QuotaBucket } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

function effortPillClass(effort?: string): string {
  const tone = getEffortBadgeTone(effort);
  if (tone === 'red') return 'pill-red';
  if (tone === 'violet') return 'pill-violet';
  if (tone === 'amber') return 'pill-amber';
  if (tone === 'sky') return 'pill-sky';
  return 'pill-neutral';
}

function barFillStyle(percent: number): string {
  const tone = getQuotaTone(percent);
  if (tone === 'danger') return 'bg-[var(--danger)]';
  if (tone === 'warn') return 'bg-[var(--warn)]';
  return 'bg-[var(--ok)]';
}

function percentTextClass(percent: number): string {
  const tone = getQuotaTone(percent);
  if (tone === 'danger') return 'text-[var(--pill-red-text)]';
  if (tone === 'warn') return 'text-[var(--pill-amber-text)]';
  return 'text-[var(--pill-emerald-text)]';
}

const QuotaBarRow: React.FC<{ bucket: QuotaBucket; now: number }> = ({ bucket, now }) => {
  const pct = Math.max(0, Math.min(100, Math.round(bucket.remainingPercent)));
  const resetText = formatResetCountdown(bucket.resetAt, now);

  const showInlineDetail = bucket.window === 'credits' || (bucket.window === 'weekly' && Boolean(bucket.detail?.includes('$')));

  return (
    <div className="space-y-1" title={bucket.detail || undefined}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-[var(--text-primary)] truncate">
          {bucket.group} · {bucket.label}
        </span>
        <span className={`font-mono-num font-bold shrink-0 ${percentTextClass(pct)}`}>
          剩余 {pct}%
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${bucket.group} ${bucket.label} 剩余额度`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-2.5 w-full rounded-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] overflow-hidden"
      >
        <div
          className={`h-full rounded-full transition-all duration-300 ${barFillStyle(pct)}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {(resetText || (showInlineDetail && bucket.detail)) && (
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <span className="truncate">{showInlineDetail ? bucket.detail : ''}</span>
          {resetText && <span className="shrink-0 font-mono-num">{resetText}</span>}
        </div>
      )}
    </div>
  );
};

export const AiRadarWidget: React.FC = () => {
  const {
    radar,
    quota,
    quotaLoading,
    hookStatus,
    refreshQuota,
    dismissRadarRun,
    dismissCompletedRuns,
    updateFocusMode,
    setSettingsModalOpen,
  } = useWorkbenchStore();

  const [now, setNow] = useState(Date.now());
  const hasLiveTickTargets = radar.runs.some(
    (r) => r.status === 'running' || r.status === 'completed_unseen'
  );

  // Performance: zero timers / zero re-renders when idle or when main window is hidden in tray
  useEffect(() => {
    if (!hasLiveTickTargets) return;
    let id: number | null = null;
    const start = () => {
      if (id !== null || document.hidden) return;
      setNow(Date.now());
      id = window.setInterval(() => setNow(Date.now()), 1000);
    };
    const stop = () => {
      if (id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };
    const onVis = () => {
      if (document.hidden) stop();
      else start();
    };
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [hasLiveTickTargets]);

  const running = radar.runs.filter((r) => r.status === 'running');
  const attention = radar.runs.filter((r) => r.status === 'needs_attention');
  const completed = radar.runs.filter((r) => r.status === 'completed_unseen');
  const unknown = radar.runs.filter((r) => r.status === 'unknown');

  const renderCard = (run: AgentRun) => {
    const remainingSec = run.expiresAt
      ? Math.max(0, Math.ceil((run.expiresAt - now) / 1000))
      : null;
    const surfaceLabel = formatSurfaceLabel(run.agent, run.clientSurface);
    const modelText = run.modelLabel || run.model;
    const effortText = formatReasoningEffortLabel(run.reasoningEffort);

    return (
      <div key={run.id} className="surface-card rounded-xl px-3.5 py-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-[1_1_12rem]">
            {run.status === 'running' && (
              <span className="size-2.5 rounded-full bg-[var(--ok)] motion-safe:animate-pulse shrink-0" />
            )}
            {run.status === 'needs_attention' && (
              <AlertCircle className="w-4 h-4 text-[var(--pill-red-text)] shrink-0" />
            )}
            {run.status === 'completed_unseen' && (
              <CheckCircle2 className="w-4 h-4 text-[var(--pill-emerald-text)] shrink-0" />
            )}
            {run.status === 'unknown' && (
              <HelpCircle className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
            )}

            <span
              className={`px-2 py-0.5 rounded-md text-xs font-bold shrink-0 ${
                run.agent === 'codex' ? 'pill-violet' : 'pill-sky'
              }`}
            >
              {surfaceLabel}
            </span>

            <span
              title={run.title}
              className="text-base font-bold [overflow-wrap:anywhere] text-[var(--text-primary)]"
            >
              {run.title}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
            {run.status === 'running' && (
              <span className="pill-amber rounded-md px-2 py-0.5 text-xs font-semibold">
                {formatElapsed(now - run.startedAt)}
              </span>
            )}
            {run.status === 'completed_unseen' && remainingSec !== null && (
              <span className="pill-emerald rounded-md px-2 py-0.5 text-xs font-semibold">
                {Math.floor(remainingSec / 60)}:{String(remainingSec % 60).padStart(2, '0')} 后移除
              </span>
            )}
            {(run.status === 'completed_unseen' ||
              run.status === 'needs_attention' ||
              run.status === 'unknown') && (
              <button
                onClick={() => void dismissRadarRun(run.id)}
                title="标记已读并从内存移除"
                className="px-2 py-1 rounded-lg btn-secondary text-sm flex items-center gap-1 cursor-pointer"
              >
                <Check className="size-3.5" /> 已读
              </button>
            )}
          </div>
        </div>

        {/* Model + Thinking Effort Badges */}
        {(modelText || effortText) && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {modelText && (
              <span
                title={run.model || modelText}
                className="pill-neutral px-2 py-0.5 rounded-md font-semibold flex items-center gap-1"
              >
                <Cpu className="size-3.5 shrink-0" />
                模型: {modelText}
              </span>
            )}
            {effortText && (
              <span
                className={`px-2 py-0.5 rounded-md font-semibold flex items-center gap-1 ${effortPillClass(run.reasoningEffort)}`}
              >
                <Brain className="size-3.5 shrink-0" />
                思考强度: {effortText}
              </span>
            )}
          </div>
        )}

        <div className="flex items-start justify-between gap-2 text-[var(--text-secondary)]">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {run.project}
            {run.branch ? ` (${run.branch})` : ''}
            {' · '}
            {run.reason || run.phase || (run.lastTool ? `工具: ${run.lastTool}` : '执行中')}
            {run.fullyIdle === false ? ' · 后台任务仍运行' : ''}
          </span>
          <span className="text-xs shrink-0 text-[var(--text-muted)] leading-5">
            {run.confidence === 'low' ? '疑似活跃' : run.source}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col gap-3 overflow-auto text-sm text-[var(--text-primary)]">
      {/* Control strip */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => void updateFocusMode({ enabled: !radar.focus.enabled })}
            aria-pressed={radar.focus.enabled}
            className={`px-2.5 py-1.5 rounded-lg flex items-center gap-1 font-semibold cursor-pointer ${
              radar.focus.enabled ? 'pill-amber' : 'btn-secondary'
            }`}
          >
            <EyeOff className="size-3.5" />
            {radar.focus.enabled
              ? `专注静默${radar.focus.suppressedCount > 0 ? ` (${radar.focus.suppressedCount})` : ''}`
              : '专注模式'}
          </button>

          <button
            onClick={() =>
              void updateFocusMode({ notifyWhenAllDone: !radar.focus.notifyWhenAllDone })
            }
            aria-pressed={radar.focus.notifyWhenAllDone}
            className={`px-2.5 py-1.5 rounded-lg flex items-center gap-1 font-semibold cursor-pointer ${
              radar.focus.notifyWhenAllDone ? 'pill-emerald' : 'btn-secondary'
            }`}
          >
            {radar.focus.notifyWhenAllDone ? (
              <BellRing className="size-3.5" />
            ) : (
              <Bell className="size-3.5" />
            )}
            全部跑完叫我
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {completed.length > 0 && (
            <button
              onClick={() => void dismissCompletedRuns()}
              className="px-2.5 py-1.5 rounded-lg btn-secondary flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="size-3.5" /> 清已完成
            </button>
          )}
          <button
            onClick={() => setSettingsModalOpen(true)}
            title="管理 AGY 桌面版 / Codex 桌面版 Hooks 通道"
            className={`px-2.5 py-1.5 rounded-lg font-semibold flex items-center gap-1 cursor-pointer ${
              hookStatus?.codexInstalled && hookStatus?.agyInstalled
                ? 'pill-emerald'
                : 'pill-amber'
            }`}
          >
            <Plug className="size-3.5" />
            Hooks
          </button>
        </div>
      </div>

      {/* Live Quota Progress Bars (AGY & Codex) */}
      <section className="surface-card rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-base">
            <Gauge className="size-4 text-[var(--accent)]" />
            <span>账号额度剩余量</span>
            {quota && (
              <span className="text-xs font-normal text-[var(--text-muted)] font-mono-num">
                更新于 {new Date(quota.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}
              </span>
            )}
          </div>
          <button
            disabled={quotaLoading}
            onClick={() => void refreshQuota(true)}
            className="px-2.5 py-1 rounded-lg btn-secondary text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`size-3.5 ${quotaLoading ? 'animate-spin' : ''}`} />
            {quotaLoading ? '刷新中...' : '刷新额度'}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {/* AGY Quota Column */}
          <div className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="pill-sky px-2 py-0.5 rounded-md text-xs font-bold">
                Antigravity (AGY)
              </span>
              <span className="text-xs text-[var(--text-muted)]">官方 agy usage</span>
            </div>

            {quota?.agy.buckets && quota.agy.buckets.length > 0 ? (
              <div className="space-y-2.5">
                {quota.agy.buckets.map((bucket) => (
                  <QuotaBarRow key={bucket.id} bucket={bucket} now={now} />
                ))}
              </div>
            ) : (
              <div className="text-xs text-[var(--text-secondary)] py-2">
                {quotaLoading
                  ? '正在查询 AGY 账号实时剩余额度...'
                  : quota?.agy.error || '暂未获取到 AGY 额度，请点右上角刷新'}
              </div>
            )}
          </div>

          {/* Codex Quota Column */}
          <div className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="pill-violet px-2 py-0.5 rounded-md text-xs font-bold">Codex</span>
                {quota?.codex.providerLabel && (
                  <span className="text-xs text-[var(--text-secondary)] font-medium truncate max-w-[180px]">
                    {quota.codex.providerLabel}
                  </span>
                )}
              </div>
              {quota?.codex.activeModelLabel && (
                <span className="pill-neutral px-2 py-0.5 rounded-md text-xs font-semibold">
                  {quota.codex.activeModelLabel}
                  {quota.codex.activeReasoningEffort
                    ? ` · ${formatReasoningEffortLabel(quota.codex.activeReasoningEffort)}`
                    : ''}
                </span>
              )}
            </div>

            {quota?.codex.buckets && quota.codex.buckets.length > 0 ? (
              <div className="space-y-2.5">
                {quota.codex.buckets.map((bucket) => (
                  <QuotaBarRow key={bucket.id} bucket={bucket} now={now} />
                ))}
              </div>
            ) : (
              <div className="space-y-2 py-1">
                <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {quotaLoading
                    ? '正在查询 Codex 周额度...'
                    : quota?.codex.error ||
                      quota?.codex.note ||
                      '暂未获取到 Codex 周额度'}
                </div>
                {!quotaLoading && (
                  <button
                    onClick={() => setSettingsModalOpen(true)}
                    className="px-2.5 py-1 rounded-lg btn-secondary text-xs font-semibold cursor-pointer"
                  >
                    配置 Sub2API Key 获取周额度
                  </button>
                )}
              </div>
            )}

            {quota?.codex.buckets && quota.codex.buckets.length > 0 && quota?.codex.note && (
              <div className="text-xs text-[var(--text-muted)] leading-relaxed border-t border-[var(--border-subtle)] pt-2">
                {quota.codex.note}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Ephemeral runs list */}
      <div className="flex-1 min-h-24 overflow-auto space-y-3 pr-0.5">
        {attention.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-base font-bold text-[var(--pill-red-text)] flex items-center gap-1.5">
              <Flame className="size-3.5" /> 需要处理 ({attention.length})
            </div>
            {attention.map(renderCard)}
          </div>
        )}

        {running.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-base font-bold text-[var(--pill-emerald-text)] flex items-center gap-1.5">
              <Activity className="size-3.5" /> 正在运行 ({running.length})
            </div>
            {running.map(renderCard)}
          </div>
        )}

        {completed.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-base font-bold text-[var(--pill-amber-text)] flex flex-wrap items-center gap-1.5">
              <CheckCircle2 className="size-3.5" /> 刚刚完成 ({completed.length})
              <span className="text-xs font-medium text-[var(--text-muted)]">已读或超时后移除</span>
            </div>
            {completed.map(renderCard)}
          </div>
        )}

        {unknown.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-base font-bold text-[var(--text-secondary)]">
              状态待确认 ({unknown.length})
            </div>
            {unknown.map(renderCard)}
          </div>
        )}

        {radar.runs.length === 0 && (
          <div className="min-h-36 flex flex-col items-center justify-center text-center p-4 text-[var(--text-muted)] gap-1.5">
            <Sparkles className="w-5 h-5 text-[var(--accent)]" />
            <div className="font-medium text-[var(--text-secondary)]">
              当前没有运行中的 AGY 桌面版 / Codex 桌面版对话
            </div>
            <div className="text-xs max-w-[320px]">
              严格纯内存态 · 不留历史记录。开启任意对话后会自动标注模型与思考强度，完成后短暂保留提醒即消。
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
