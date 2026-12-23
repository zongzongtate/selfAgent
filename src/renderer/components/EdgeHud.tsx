import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bell,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clipboard,
  Copy,
  Cpu,
  GripHorizontal,
  Maximize2,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  StickyNote,
  Terminal,
  X,
} from 'lucide-react';
import {
  formatReasoningEffortLabel,
  formatSurfaceLabel,
  getEffortBadgeTone,
} from '../../shared/model-meta';
import { formatResetCountdown, getQuotaTone } from '../../shared/quota-parser';
import { extractTemplateVars } from '../../shared/templates';
import { startNativeWindowDrag } from '../bridge';
import type {
  ClipboardSnippet,
  QuotaSnapshot,
  RadarSnapshot,
  SshEnvTag,
  SshHostProfile,
  TaskItem,
  TaskPriority,
  ThemeTokens,
} from '../../shared/types';

type HudMode = 'pill' | 'mini' | 'expanded';
type HudTab = 'radar' | 'tasks' | 'ssh' | 'clipboard';

const ENV_BADGE: Record<SshEnvTag, string> = {
  DEV: 'pill-emerald',
  TEST: 'pill-amber',
  PROD: 'pill-red',
};

const PRIORITY_RANK: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const PRIORITY_BADGE: Record<TaskPriority, { label: string; cls: string }> = {
  urgent: { label: '紧急', cls: 'pill-red' },
  high: { label: '高', cls: 'pill-amber' },
  medium: { label: '中', cls: 'pill-sky' },
  low: { label: '低', cls: 'pill-neutral' },
};

function applyTheme(theme: ThemeTokens | undefined, fontScale = 'normal') {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(theme?.vars ?? {})) {
    root.style.setProperty(key, value);
  }
  root.dataset.fontScale = fontScale;
}

export const EdgeHud: React.FC = () => {
  const [mode, setMode] = useState<HudMode>('pill');
  const [tab, setTab] = useState<HudTab>('radar');
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [showDoneTasks, setShowDoneTasks] = useState(false);
  const [sshHosts, setSshHosts] = useState<SshHostProfile[]>([]);
  const [snippets, setSnippets] = useState<ClipboardSnippet[]>([]);
  const [activeProject, setActiveProject] = useState('self-tool');
  const [activeProjectDir, setActiveProjectDir] = useState('.');
  const [clipSearch, setClipSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [hudNotice, setHudNotice] = useState<string | null>(null);
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);

  const leaveTimerRef = useRef<number | null>(null);
  const draggingRef = useRef(false);

  const [radar, setRadar] = useState<RadarSnapshot>({
    runs: [],
    conflicts: [],
    focus: {
      enabled: false,
      notifyWhenAllDone: false,
      completedTtlMs: 300_000,
      soundEnabled: true,
      suppressedCount: 0,
    },
    counts: { running: 0, needsAttention: 0, completedUnseen: 0, total: 0 },
  });

  useEffect(() => {
    document.title = '';
    const onMouseUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener('mouseup', onMouseUp);

    void window.workbench.bootstrap().then((data) => {
      const theme = data.themes.find((t) => t.id === data.settings.themeId) ?? data.themes[0];
      applyTheme(theme, data.settings.fontScale);
      setRadar(data.radar);
      if (data.quota) {
        setQuota(data.quota);
      } else {
        void window.workbench.getQuotaSnapshot().then(setQuota).catch(() => {});
      }
      setTasks(data.tasks || []);
      setSshHosts(data.sshHosts);
      setSnippets(data.snippets);
      setActiveProject(data.settings.activeProject);
      setActiveProjectDir(data.settings.activeProjectDir);
    });
    const unsubTheme = window.workbench.onThemeUpdated(({ theme, fontScale }) =>
      applyTheme(theme, fontScale)
    );
    const unsubRadar = window.workbench.onRadarUpdated(setRadar);
    const unsubQuota = window.workbench.onQuotaUpdated(setQuota);
    const unsubTasks = window.workbench.onTasksUpdated(setTasks);
    const unsubHudMode = window.workbench.onHudModeChanged(setMode);
    const unsubData = window.workbench.onHudDataUpdated((payload) => {
      setSshHosts(payload.sshHosts);
      setSnippets(payload.snippets);
      if (payload.tasks) setTasks(payload.tasks);
    });
    return () => {
      window.removeEventListener('mouseup', onMouseUp);
      if (leaveTimerRef.current) window.clearTimeout(leaveTimerRef.current);
      unsubTheme();
      unsubRadar();
      unsubQuota();
      unsubTasks();
      unsubHudMode();
      unsubData();
    };
  }, []);

  const clearLeaveTimer = () => {
    if (leaveTimerRef.current) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const enterMini = () => {
    clearLeaveTimer();
    if (mode !== 'pill') return;
    setMode('mini');
    void window.workbench.windowControl('hud-mini');
  };

  const notifyHoverLeave = () => {
    if (mode !== 'mini') return;
    void window.workbench.windowControl('hud-hover-leave');
  };

  const openExpanded = (targetTab: HudTab) => {
    clearLeaveTimer();
    setTab(targetTab);
    if (mode !== 'expanded') {
      setMode('expanded');
      void window.workbench.windowControl('hud-expand');
    }
  };

  const collapseToPill = () => {
    clearLeaveTimer();
    setMode('pill');
    void window.workbench.windowControl('hud-pill');
  };

  const flashNotice = (msg: string) => {
    setHudNotice(msg);
    setTimeout(() => setHudNotice((cur) => (cur === msg ? null : cur)), 2200);
  };

  const toggleAllDone = async () => {
    const snap = await window.workbench.setFocusMode({
      notifyWhenAllDone: !radar.focus.notifyWhenAllDone,
    });
    setRadar(snap);
  };

  const handleToggleTask = async (task: TaskItem) => {
    const updated = await window.workbench.toggleTaskStatus(task.id);
    setTasks(updated);
    flashNotice(task.status === 'done' ? `已恢复「${task.title}」` : `已完成「${task.title}」`);
  };

  const handleSshConnect = async (host: SshHostProfile, command?: string) => {
    const res = await window.workbench.sshOpenTerminal(host.id, command);
    if (res.ok) {
      flashNotice(
        res.passwordCopied
          ? `已打开 ${host.alias}（密码已复制到剪贴板，终端右键粘贴）`
          : `已打开 ${host.alias} 终端`
      );
    } else {
      flashNotice(res.error || res.reasons?.join('；') || '连接失败');
    }
  };

  const handleQuickCopy = async (s: ClipboardSnippet) => {
    let text = s.content;
    if (extractTemplateVars(s.content).length > 0) {
      const resolved = await window.workbench.resolveTemplate(s.content, {
        project: activeProject,
        cwd: activeProjectDir,
        'ssh.host': sshHosts[0]?.alias || '',
      });
      text = resolved.rendered;
    }
    await window.workbench.clipboardWrite(text);
    setCopiedId(s.id);
    flashNotice(`已复制「${s.title}」`);
    setTimeout(() => setCopiedId((cur) => (cur === s.id ? null : cur)), 1500);
  };

  const activeTasks = useMemo(
    () =>
      [...tasks]
        .filter((t) => t.status !== 'done')
        .sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
            a.endDate.localeCompare(b.endDate)
        ),
    [tasks]
  );

  const doneTasks = useMemo(
    () => [...tasks].filter((t) => t.status === 'done').sort((a, b) => b.updatedAt - a.updatedAt),
    [tasks]
  );

  const sortedHosts = useMemo(
    () => [...sshHosts].sort((a, b) => Number(b.pinned) - Number(a.pinned)),
    [sshHosts]
  );

  const filteredSnippets = useMemo(() => {
    const q = clipSearch.trim().toLowerCase();
    return [...snippets]
      .filter(
        (s) =>
          !q ||
          s.title.toLowerCase().includes(q) ||
          s.content.toLowerCase().includes(q) ||
          s.category.toLowerCase().includes(q)
      )
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [snippets, clipSearch]);

  const minAgyQuotaPct = useMemo(() => {
    const buckets = quota?.agy.buckets || [];
    if (buckets.length === 0) return null;
    return Math.min(...buckets.map((b) => Math.round(b.remainingPercent)));
  }, [quota]);

  const handleRefreshQuota = async () => {
    if (quotaLoading) return;
    setQuotaLoading(true);
    try {
      const next = await window.workbench.refreshQuotaSnapshot();
      setQuota(next);
    } finally {
      setQuotaLoading(false);
    }
  };

  const quotaPreviewBuckets = useMemo(() => {
    if (!quota) return [];
    const agyList = quota.agy.buckets.slice(0, 2);
    const codexList = quota.codex.buckets.slice(0, 1);
    return [...agyList, ...codexList];
  }, [quota]);

  const statusDotClass =
    radar.counts.needsAttention > 0 || radar.conflicts.length > 0
      ? 'bg-[var(--danger)] motion-safe:animate-pulse'
      : radar.counts.running > 0
        ? 'bg-[var(--ok)] motion-safe:animate-pulse'
        : 'bg-[var(--text-muted)]';

  // -------------------------------------------------------------------------
  // MODE 1: Idle Ultra-Compact Floating Pill (96x34 — no-drag so mouseenter fires 100% on Windows!)
  // -------------------------------------------------------------------------
  if (mode === 'pill') {
    return (
      <div
        onMouseEnter={enterMini}
        onClick={enterMini}
        title="移入鼠标展开随身窗"
        className="w-full h-full select-none no-drag cursor-pointer"
      >
        <div className="w-full h-full rounded-full border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 flex items-center justify-between gap-1.5 text-xs font-mono-num font-bold text-[var(--text-primary)] overflow-hidden">
          <span className="flex items-center gap-1 min-w-0 truncate">
            {radar.counts.needsAttention > 0 ? (
              <span className="text-[var(--pill-red-text)]">!{radar.counts.needsAttention}</span>
            ) : radar.counts.running > 0 ? (
              <span className="text-[var(--pill-emerald-text)]">{radar.counts.running}</span>
            ) : null}
            {minAgyQuotaPct !== null ? (
              <span className="text-[var(--text-primary)]">{minAgyQuotaPct}%</span>
            ) : (
              <span className="text-[var(--text-secondary)]">HUD</span>
            )}
          </span>
          <span className={`size-2.5 rounded-full shrink-0 ${statusDotClass}`} />
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // MODE 2: Hovered Compact Summary Card (176x158 — main process checks real cursor bounds!)
  // -------------------------------------------------------------------------
  if (mode === 'mini') {
    return (
      <div
        onMouseLeave={notifyHoverLeave}
        className="w-full h-full select-none"
      >
        <div className="h-full rounded-2xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] flex flex-col overflow-hidden text-sm text-[var(--text-primary)]">
          {/* Draggable top grip */}
          <div
            onMouseDown={(e) => {
              if (e.button === 0) {
                draggingRef.current = true;
                clearLeaveTimer();
                startNativeWindowDrag();
              }
            }}
            title="按住这里可自由拖动悬浮窗"
            className="drag-region h-[32px] shrink-0 px-2.5 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-center justify-between cursor-move"
          >
            <span className="flex items-center gap-1 font-bold text-sm">
              <GripHorizontal className="size-4 text-[var(--accent)]" />
              随身窗
            </span>
            <span className="flex items-center gap-1.5">
              {minAgyQuotaPct !== null && (
                <span
                  title="AGY 最低剩余额度"
                  className="font-mono-num text-xs font-bold text-[var(--text-secondary)]"
                >
                  {minAgyQuotaPct}%
                </span>
              )}
              <span className={`w-2 h-2 rounded-full ${statusDotClass}`} />
            </span>
          </div>

          {/* Clickable live summary */}
          <div className="no-drag flex-1 px-2.5 py-1 flex flex-col justify-evenly leading-tight tabular-nums text-xs">
            <button
              onClick={() => openExpanded('radar')}
              className="btn-ghost rounded px-1 py-0.5 flex items-center justify-between cursor-pointer"
            >
              <span>AI 运行</span>
              <span className="font-bold text-[var(--pill-emerald-text)]">{radar.counts.running}</span>
            </button>
            <button
              onClick={() => openExpanded('tasks')}
              className="btn-ghost rounded px-1 py-0.5 flex items-center justify-between cursor-pointer"
            >
              <span>当前任务</span>
              <span className="font-bold text-[var(--pill-amber-text)]">{activeTasks.length}</span>
            </button>
            <button
              onClick={() => openExpanded('radar')}
              className="btn-ghost rounded px-1 py-0.5 flex items-center justify-between cursor-pointer"
            >
              <span>待确认/完成</span>
              <span
                className={`font-bold ${
                  radar.counts.needsAttention > 0
                    ? 'text-[var(--pill-red-text)]'
                    : 'text-[var(--text-primary)]'
                }`}
              >
                {radar.counts.needsAttention}/{radar.counts.completedUnseen}
              </span>
            </button>
          </div>

          {/* 4 Instant Shortcut Buttons: Radar / Tasks / SSH / Clipboard */}
          <div className="no-drag grid grid-cols-4 h-[44px] shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] leading-tight text-xs font-semibold">
            <button
              onClick={() => openExpanded('radar')}
              title="展开 AI 实时雷达"
              className="btn-ghost flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            >
              <Activity className="size-3.5 text-[var(--warn)]" />
              <span>雷达</span>
            </button>
            <button
              onClick={() => openExpanded('tasks')}
              title="查看并勾选当前任务"
              className="btn-ghost flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            >
              <StickyNote className="size-3.5 text-[var(--accent)]" />
              <span>任务</span>
            </button>
            <button
              onClick={() => openExpanded('ssh')}
              title="快捷连 SSH"
              className="btn-ghost flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            >
              <Server className="size-3.5 text-[var(--info)]" />
              <span>SSH</span>
            </button>
            <button
              onClick={() => openExpanded('clipboard')}
              title="一键复制常用剪贴板"
              className="btn-ghost flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            >
              <Clipboard className="size-3.5 text-[var(--ok)]" />
              <span>复制</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // MODE 3: Pinned Full 4-in-1 Drawer (396x472 — stays open until X is clicked)
  // -------------------------------------------------------------------------
  return (
    <div className="w-full h-full select-none">
      <div className="w-full h-full rounded-2xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] flex flex-col overflow-hidden text-sm text-[var(--text-primary)]">
        {/* Draggable Top Header */}
        <div
          onMouseDown={(e) => {
            if (e.button === 0 && !(e.target as HTMLElement).closest('.no-drag')) {
              draggingRef.current = true;
              startNativeWindowDrag();
            }
          }}
          className="drag-region px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between cursor-move shrink-0"
        >
          <div className="flex items-center gap-1.5 font-bold text-base">
            <GripHorizontal className="w-4 h-4 text-[var(--pill-amber-text)]" />
            <span>随身工具浮窗</span>
          </div>
          <div className="no-drag flex items-center gap-1">
            <button
              title="呼出 AGY 命令栏"
              onClick={() => void window.workbench.windowControl('toggle-command')}
              className="btn-ghost p-1.5 rounded-lg cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
            <button
              title="打开主工作台"
              onClick={() => void window.workbench.windowControl('show-main')}
              className="btn-ghost p-1.5 rounded-lg cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              title="收起成小胶囊"
              onClick={collapseToPill}
              className="btn-ghost p-1.5 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Friendly 4-Tab Switcher */}
        <div className="no-drag grid grid-cols-4 gap-1 p-2 bg-[var(--bg-canvas)] border-b border-[var(--border-subtle)] text-xs font-semibold shrink-0">
          <button
            onClick={() => setTab('radar')}
            aria-pressed={tab === 'radar'}
            className={`py-1.5 px-1 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
              tab === 'radar'
                ? 'btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95'
                : 'btn-secondary'
            }`}
          >
            <Activity className="size-3.5 shrink-0" />
            <span>雷达</span>
            <span className="tabular-nums">{radar.counts.total}</span>
          </button>
          <button
            onClick={() => setTab('tasks')}
            aria-pressed={tab === 'tasks'}
            className={`py-1.5 px-1 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
              tab === 'tasks'
                ? 'btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95'
                : 'btn-secondary'
            }`}
          >
            <StickyNote className="size-3.5 shrink-0" />
            <span>任务</span>
            <span className="tabular-nums">{activeTasks.length}</span>
          </button>
          <button
            onClick={() => setTab('ssh')}
            aria-pressed={tab === 'ssh'}
            className={`py-1.5 px-1 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
              tab === 'ssh'
                ? 'btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95'
                : 'btn-secondary'
            }`}
          >
            <Server className="size-3.5 shrink-0" />
            <span>SSH</span>
            <span className="tabular-nums">{sshHosts.length}</span>
          </button>
          <button
            onClick={() => setTab('clipboard')}
            aria-pressed={tab === 'clipboard'}
            className={`py-1.5 px-1 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
              tab === 'clipboard'
                ? 'btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95'
                : 'btn-secondary'
            }`}
          >
            <Clipboard className="size-3.5 shrink-0" />
            <span>复制</span>
            <span className="tabular-nums">{snippets.length}</span>
          </button>
        </div>

        {hudNotice && (
          <div
            role="status"
            className="px-3 py-1.5 pill-sky max-h-20 overflow-auto [overflow-wrap:anywhere] font-medium text-xs shrink-0"
          >
            {hudNotice}
          </div>
        )}

        {/* Tab Body */}
        <div className="no-drag flex-1 min-h-0 overflow-auto p-2.5 space-y-2.5">
          {tab === 'radar' && (
            <>
              {/* Compact Quota Progress Strip inside HUD (AGY + Codex Weekly ONLY) */}
              {quota && (
                <div className="surface-card rounded-lg p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--text-primary)]">额度剩余</span>
                    <button
                      disabled={quotaLoading}
                      onClick={() => void handleRefreshQuota()}
                      title="刷新 AGY / Codex 周额度"
                      className="btn-ghost p-1 rounded cursor-pointer"
                    >
                      <RefreshCw className={`size-3.5 ${quotaLoading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                  {quotaPreviewBuckets.map((b) => {
                    const pct = Math.max(0, Math.min(100, Math.round(b.remainingPercent)));
                    const tone = getQuotaTone(pct);
                    const fill =
                      tone === 'danger'
                        ? 'bg-[var(--danger)]'
                        : tone === 'warn'
                          ? 'bg-[var(--warn)]'
                          : 'bg-[var(--ok)]';
                    const resetHint = formatResetCountdown(b.resetAt);
                    return (
                      <div key={b.id} className="space-y-1">
                        <div className="flex items-center justify-between text-xs gap-1">
                          <span className="truncate text-[var(--text-secondary)]">
                            {b.group} · {b.label}
                          </span>
                          <span className="font-mono-num font-bold shrink-0">
                            {pct}%{resetHint ? ` · ${resetHint.replace('后重置', '')}` : ''}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden">
                          <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                  {quota.codex.buckets.length === 0 && (
                    <div className="text-xs text-[var(--text-muted)] flex items-center justify-between gap-2 pt-0.5">
                      <span className="truncate">
                        Codex 周额度未配置 Key（{quota.codex.providerLabel || 'Sub2API'}）
                      </span>
                      <button
                        onClick={() => void window.workbench.windowControl('show-main')}
                        className="text-[var(--accent)] font-semibold hover:underline shrink-0 cursor-pointer"
                      >
                        去设置
                      </button>
                    </div>
                  )}
                </div>
              )}

              {radar.conflicts.length > 0 && (
                <div className="rounded-lg pill-red px-2.5 py-2 font-semibold text-xs">
                  ⚠ 有 {radar.conflicts.length} 个项目正在被两个 AI 同时修改，请注意！
                </div>
              )}

              {radar.runs.length === 0 ? (
                <div className="py-6 flex flex-col items-center justify-center text-[var(--text-secondary)] text-center gap-1.5">
                  <CheckCircle2 className="w-6 h-6 text-[var(--pill-emerald-text)]" />
                  <span className="font-medium">当前没有 AI 在运行</span>
                  <span className="text-xs text-[var(--text-muted)]">
                    自动追踪 AGY / Codex 桌面版活跃对话，不留历史
                  </span>
                </div>
              ) : (
                radar.runs.map((r) => {
                  const modelText = r.modelLabel || r.model;
                  const effortText = formatReasoningEffortLabel(r.reasoningEffort);
                  const effortTone = getEffortBadgeTone(r.reasoningEffort);
                  const effortCls =
                    effortTone === 'red'
                      ? 'pill-red'
                      : effortTone === 'violet'
                        ? 'pill-violet'
                        : effortTone === 'amber'
                          ? 'pill-amber'
                          : effortTone === 'sky'
                            ? 'pill-sky'
                            : 'pill-neutral';

                  return (
                    <div
                      key={r.id}
                      className={`rounded-lg px-3 py-2 space-y-1.5 ${
                        r.status === 'needs_attention'
                          ? 'pill-red'
                          : r.status === 'completed_unseen'
                            ? 'pill-emerald'
                            : 'surface-card'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {r.status === 'needs_attention' ? (
                            <AlertCircle className="w-4 h-4 text-[var(--pill-red-text)] shrink-0" />
                          ) : r.status === 'completed_unseen' ? (
                            <CheckCircle2 className="w-4 h-4 text-[var(--pill-emerald-text)] shrink-0" />
                          ) : (
                            <span className="size-2.5 rounded-full bg-[var(--ok)] motion-safe:animate-pulse shrink-0" />
                          )}
                          <span title={r.title} className="text-sm font-bold truncate">
                            {r.title}
                          </span>
                        </div>
                        {r.status === 'completed_unseen' && (
                          <button
                            onClick={() => void window.workbench.dismissRadarRun(r.id).then(setRadar)}
                            className="text-xs px-2 py-0.5 rounded-lg btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 cursor-pointer shrink-0"
                          >
                            知道了
                          </button>
                        )}
                      </div>

                      {(modelText || effortText) && (
                        <div className="flex flex-wrap items-center gap-1 text-xs">
                          {modelText && (
                            <span className="pill-neutral px-1.5 py-0.5 rounded font-semibold flex items-center gap-1">
                              <Cpu className="size-3" />
                              {modelText}
                            </span>
                          )}
                          {effortText && (
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold flex items-center gap-1 ${effortCls}`}
                            >
                              <Brain className="size-3" />
                              {effortText}
                            </span>
                          )}
                        </div>
                      )}

                      <div className="text-xs text-[var(--text-secondary)] flex items-center justify-between gap-2">
                        <span className="[overflow-wrap:anywhere]">
                          {r.phase || r.lastTool || (r.status === 'running' ? '运行中' : '已完成')}
                        </span>
                        <span className="font-semibold shrink-0">
                          {formatSurfaceLabel(r.agent, r.clientSurface)}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </>
          )}

          {tab === 'tasks' && (
            <>
              {activeTasks.length === 0 ? (
                <div className="py-8 flex flex-col items-center justify-center text-[var(--text-secondary)] gap-2 text-center">
                  <CheckCircle2 className="w-6 h-6 text-[var(--pill-emerald-text)]" />
                  <span className="font-medium">当前没有待办任务</span>
                  <button
                    onClick={() => void window.workbench.windowControl('show-main')}
                    className="px-3 py-1.5 rounded-xl btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 text-xs cursor-pointer"
                  >
                    去主面板添加任务
                  </button>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {activeTasks.map((task) => {
                    const prio = PRIORITY_BADGE[task.priority] || PRIORITY_BADGE.medium;
                    return (
                      <div
                        key={task.id}
                        className="surface-card rounded-lg p-2.5 flex items-start gap-2.5"
                      >
                        <button
                          onClick={() => void handleToggleTask(task)}
                          title="点击勾选完成"
                          className="mt-0.5 text-[var(--text-secondary)] hover:text-[var(--ok)] cursor-pointer shrink-0"
                        >
                          <Circle className="size-5" />
                        </button>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              title={task.title}
                              className="text-sm font-bold text-[var(--text-primary)] [overflow-wrap:anywhere]"
                            >
                              {task.title}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-xs font-bold shrink-0 ${prio.cls}`}
                            >
                              {prio.label}
                            </span>
                          </div>
                          {task.note && (
                            <div className="text-xs text-[var(--text-secondary)] line-clamp-2">
                              {task.note}
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)] font-mono-num">
                            <span className="truncate">{task.project || '默认'}</span>
                            <span className="shrink-0">截止 {task.endDate}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {doneTasks.length > 0 && (
                <div className="pt-1 border-t border-[var(--border-subtle)] space-y-1.5">
                  <button
                    onClick={() => setShowDoneTasks((v) => !v)}
                    className="w-full flex items-center justify-between px-1 py-1 text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <span className="flex items-center gap-1">
                      {showDoneTasks ? (
                        <ChevronDown className="size-3.5" />
                      ) : (
                        <ChevronRight className="size-3.5" />
                      )}
                      已完成 ({doneTasks.length})
                    </span>
                  </button>
                  {showDoneTasks &&
                    doneTasks.slice(0, 8).map((task) => (
                      <div
                        key={task.id}
                        className="rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-2 flex items-center gap-2 opacity-80"
                      >
                        <button
                          onClick={() => void handleToggleTask(task)}
                          title="取消勾选恢复待办"
                          className="text-[var(--ok)] cursor-pointer shrink-0"
                        >
                          <CheckCircle2 className="size-4" />
                        </button>
                        <span className="text-xs line-through text-[var(--text-secondary)] truncate">
                          {task.title}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </>
          )}

          {tab === 'ssh' && (
            <>
              {sortedHosts.length === 0 ? (
                <div className="py-8 flex flex-col items-center justify-center text-[var(--text-secondary)] gap-2 text-center">
                  <Server className="w-6 h-6 text-[var(--pill-sky-text)]" />
                  <span>还没有添加 SSH 服务器</span>
                  <button
                    onClick={() => void window.workbench.windowControl('show-main')}
                    className="px-3 py-1.5 rounded-xl btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 cursor-pointer"
                  >
                    去主面板添加
                  </button>
                </div>
              ) : (
                sortedHosts.map((h) => (
                  <div key={h.id} className="surface-card rounded-lg p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 rounded shrink-0 text-xs font-bold ${ENV_BADGE[h.env]}`}
                          >
                            {h.env === 'PROD' ? '线上' : h.env === 'TEST' ? '测试' : '开发'}
                          </span>
                          <span title={h.alias} className="text-base font-bold truncate">
                            {h.alias}
                          </span>
                        </div>
                        <div className="font-mono-num text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere] mt-0.5">
                          {h.user ? `${h.user}@` : ''}
                          {h.hostName}:{h.port || 22}
                        </div>
                      </div>
                      <button
                        onClick={() => void handleSshConnect(h)}
                        className="px-2.5 py-1.5 rounded-xl btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 font-bold flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <Terminal className="w-3.5 h-3.5" />
                        连终端
                      </button>
                    </div>
                    {h.presets.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {h.presets.slice(0, 3).map((p) => (
                          <button
                            key={p.id}
                            onClick={() => void handleSshConnect(h, p.id)}
                            className="btn-secondary px-2 py-1 rounded-lg text-xs [overflow-wrap:anywhere] cursor-pointer"
                          >
                            ⚡ {p.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </>
          )}

          {tab === 'clipboard' && (
            <>
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  value={clipSearch}
                  onChange={(e) => setClipSearch(e.target.value)}
                  placeholder="快速搜一下要复制的内容..."
                  className="input-field min-w-0 rounded-lg text-sm w-full pl-8 pr-3 py-1.5"
                />
              </div>

              {filteredSnippets.length === 0 ? (
                <div className="py-8 flex flex-col items-center justify-center text-[var(--text-secondary)] gap-1">
                  <Clipboard className="w-5 h-5" />
                  <span>没有找到匹配的片段</span>
                </div>
              ) : (
                filteredSnippets.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => void handleQuickCopy(s)}
                    className={`w-full text-left rounded-lg p-2.5 cursor-pointer flex items-center justify-between gap-2 ${
                      copiedId === s.id ? 'pill-emerald' : 'surface-card'
                    }`}
                  >
                    <div className="min-w-0">
                      <div title={s.title} className="text-sm font-bold text-[var(--text-primary)] truncate">
                        {s.title}
                      </div>
                      <div className="font-mono-num text-xs text-[var(--text-secondary)] truncate mt-0.5">
                        {s.content}
                      </div>
                    </div>
                    <span className="px-2 py-1 rounded-lg text-xs font-semibold shrink-0 flex items-center gap-1">
                      {copiedId === s.id ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      {copiedId === s.id ? '已复制' : '复制'}
                    </span>
                  </button>
                ))
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="no-drag px-2.5 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 shrink-0">
          <button
            onClick={toggleAllDone}
            aria-pressed={radar.focus.notifyWhenAllDone}
            className={`flex-1 py-1.5 px-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer ${
              radar.focus.notifyWhenAllDone ? 'pill-amber' : 'btn-secondary'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            {radar.focus.notifyWhenAllDone ? '已开启：全跑完叫我' : '全部 AI 跑完叫我'}
          </button>
          <button
            onClick={() => void window.workbench.windowControl('show-main')}
            className="py-1.5 px-2.5 shrink-0 rounded-lg text-xs btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 cursor-pointer"
          >
            打开主面板
          </button>
        </div>
      </div>
    </div>
  );
};
