import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bell,
  Brain,
  Check,
  CheckCircle2,
  Clipboard,
  Copy,
  Cpu,
  GripHorizontal,
  Maximize2,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import {
  formatReasoningEffortLabel,
  formatSurfaceLabel,
  getEffortBadgeTone,
} from '../../shared/model-meta';
import { getQuotaTone } from '../../shared/quota-parser';
import { extractTemplateVars } from '../../shared/templates';
import type {
  ClipboardSnippet,
  QuotaSnapshot,
  RadarSnapshot,
  SshEnvTag,
  SshHostProfile,
  ThemeTokens,
} from '../../shared/types';

type HudTab = 'radar' | 'ssh' | 'clipboard';

const ENV_BADGE: Record<SshEnvTag, string> = {
  DEV: 'pill-emerald',
  TEST: 'pill-amber',
  PROD: 'pill-red',
};

function applyTheme(theme: ThemeTokens | undefined, fontScale = 'normal') {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(theme?.vars ?? {})) {
    root.style.setProperty(key, value);
  }
  root.dataset.fontScale = fontScale;
}

export const EdgeHud: React.FC = () => {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<HudTab>('radar');
  const [sshHosts, setSshHosts] = useState<SshHostProfile[]>([]);
  const [snippets, setSnippets] = useState<ClipboardSnippet[]>([]);
  const [activeProject, setActiveProject] = useState('self-tool');
  const [activeProjectDir, setActiveProjectDir] = useState('.');
  const [clipSearch, setClipSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [hudNotice, setHudNotice] = useState<string | null>(null);
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);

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
    void window.workbench.bootstrap().then((data) => {
      const theme = data.themes.find((t) => t.id === data.settings.themeId) ?? data.themes[0];
      applyTheme(theme, data.settings.fontScale);
      setRadar(data.radar);
      if (data.quota) {
        setQuota(data.quota);
      } else {
        void window.workbench.getQuotaSnapshot().then(setQuota).catch(() => {});
      }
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
    const unsubData = window.workbench.onHudDataUpdated((payload) => {
      setSshHosts(payload.sshHosts);
      setSnippets(payload.snippets);
    });
    return () => {
      unsubTheme();
      unsubRadar();
      unsubQuota();
      unsubData();
    };
  }, []);

  const flashNotice = (msg: string) => {
    setHudNotice(msg);
    setTimeout(() => setHudNotice((cur) => (cur === msg ? null : cur)), 2200);
  };

  const openExpanded = (targetTab: HudTab) => {
    setTab(targetTab);
    if (!expanded) {
      setExpanded(true);
      void window.workbench.windowControl('hud-expand');
    }
  };

  const collapse = () => {
    if (expanded) {
      setExpanded(false);
      void window.workbench.windowControl('hud-collapse');
    }
  };

  const toggleAllDone = async () => {
    const snap = await window.workbench.setFocusMode({
      notifyWhenAllDone: !radar.focus.notifyWhenAllDone,
    });
    setRadar(snap);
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

  // -------------------------------------------------------------------------
  // Collapsed Draggable Mini Card
  // -------------------------------------------------------------------------
  if (!expanded) {
    return (
      <div className="w-full h-full p-[4px] select-none">
        <div className="h-full rounded-2xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl flex flex-col overflow-hidden text-sm text-[var(--text-primary)]">
          {/* Draggable top grip */}
          <div
            title="按住这里可自由拖动悬浮窗"
            className="drag-region h-[30px] shrink-0 px-2.5 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-center justify-between cursor-move"
          >
            <span className="flex items-center gap-1 font-bold text-base">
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
              <span
                className={`w-2 h-2 rounded-full ${
                  radar.counts.needsAttention > 0 || radar.conflicts.length > 0
                    ? 'bg-[var(--danger)] motion-safe:animate-pulse'
                    : radar.counts.running > 0
                      ? 'bg-[var(--ok)] motion-safe:animate-pulse'
                      : 'bg-[var(--text-muted)]'
                }`}
              />
            </span>
          </div>

          {/* Clickable live numbers */}
          <button
            onClick={() => openExpanded('radar')}
            className="no-drag btn-ghost flex-1 px-2.5 grid grid-rows-3 items-center leading-tight tabular-nums cursor-pointer"
          >
            <span className="flex items-center justify-between">
              <span>AI 运行</span>
              <span className="font-bold text-[var(--pill-emerald-text)]">{radar.counts.running}</span>
            </span>
            <span className="flex items-center justify-between">
              <span>待确认</span>
              <span
                className={`font-bold ${
                  radar.counts.needsAttention > 0 ? 'text-[var(--pill-red-text)]' : 'text-[var(--text-primary)]'
                }`}
              >
                {radar.counts.needsAttention}
              </span>
            </span>
            <span className="flex items-center justify-between">
              <span>刚完成</span>
              <span className="font-bold text-[var(--pill-amber-text)]">{radar.counts.completedUnseen}</span>
            </span>
          </button>

          {/* 3 Instant Shortcut Buttons: Radar / SSH / Clipboard */}
          <div className="no-drag grid grid-cols-3 h-[42px] shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] leading-tight font-semibold">
            <button
              onClick={() => openExpanded('radar')}
              title="展开 AI 实时雷达"
              className="btn-ghost flex flex-col items-center justify-center cursor-pointer"
            >
              <Activity className="size-3.5 text-[var(--warn)]" />
              <span>雷达</span>
            </button>
            <button
              onClick={() => openExpanded('ssh')}
              title="快捷连 SSH"
              className="btn-ghost flex flex-col items-center justify-center cursor-pointer"
            >
              <Server className="size-3.5 text-[var(--info)]" />
              <span>SSH</span>
            </button>
            <button
              onClick={() => openExpanded('clipboard')}
              title="一键复制常用剪贴板"
              className="btn-ghost flex flex-col items-center justify-center cursor-pointer"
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
  // Expanded Draggable 3-in-1 Drawer (Radar + SSH + Clipboard)
  // -------------------------------------------------------------------------
  return (
    <div className="w-full h-full p-1.5 select-none">
      <div className="w-full h-full rounded-2xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl flex flex-col overflow-hidden text-sm text-[var(--text-primary)]">
        {/* Draggable Top Header */}
        <div className="drag-region px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between cursor-move">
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
              title="收起成小浮标"
              onClick={collapse}
              className="btn-ghost p-1.5 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Big Friendly 3-Tab Switcher */}
        <div className="no-drag grid grid-cols-[1fr_1fr_1.2fr] gap-1 p-2 bg-[var(--bg-canvas)] border-b border-[var(--border-subtle)]">
          <button
            onClick={() => setTab('radar')}
            aria-pressed={tab === 'radar'}
            className={`py-1.5 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
              tab === 'radar' ? 'btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95' : 'btn-secondary'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            雷达 <span className="tabular-nums">{radar.counts.total}</span>
          </button>
          <button
            onClick={() => setTab('ssh')}
            aria-pressed={tab === 'ssh'}
            className={`py-1.5 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
              tab === 'ssh' ? 'btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95' : 'btn-secondary'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            SSH <span className="tabular-nums">{sshHosts.length}</span>
          </button>
          <button
            onClick={() => setTab('clipboard')}
            aria-pressed={tab === 'clipboard'}
            className={`py-1.5 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
              tab === 'clipboard' ? 'btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95' : 'btn-secondary'
            }`}
          >
            <Clipboard className="w-3.5 h-3.5" />
            剪贴板 <span className="tabular-nums">{snippets.length}</span>
          </button>
        </div>

        {hudNotice && (
          <div role="status" className="px-3 py-1.5 pill-sky max-h-20 overflow-auto [overflow-wrap:anywhere] font-medium">
            {hudNotice}
          </div>
        )}

        {/* Tab Body */}
        <div className="no-drag flex-1 min-h-0 overflow-auto p-2.5 space-y-2">
          {tab === 'radar' && (
            <>
              {/* Compact Quota Progress Strip inside HUD */}
              {quota && (
                <div className="surface-card rounded-lg p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--text-primary)]">额度剩余</span>
                    <button
                      disabled={quotaLoading}
                      onClick={() => void handleRefreshQuota()}
                      title="刷新 AGY / Codex 额度"
                      className="btn-ghost p-1 rounded cursor-pointer"
                    >
                      <RefreshCw className={`size-3.5 ${quotaLoading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                  {[...quota.agy.buckets.slice(0, 2), ...quota.codex.buckets.slice(0, 1)].map((b) => {
                    const pct = Math.max(0, Math.min(100, Math.round(b.remainingPercent)));
                    const tone = getQuotaTone(pct);
                    const fill =
                      tone === 'danger'
                        ? 'bg-[var(--danger)]'
                        : tone === 'warn'
                          ? 'bg-[var(--warn)]'
                          : 'bg-[var(--ok)]';
                    return (
                      <div key={b.id} className="space-y-1">
                        <div className="flex items-center justify-between text-xs gap-1">
                          <span className="truncate text-[var(--text-secondary)]">
                            {b.group} · {b.label}
                          </span>
                          <span className="font-mono-num font-bold shrink-0">{pct}%</span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden">
                          <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {radar.conflicts.length > 0 && (
                <div className="rounded-lg pill-red px-2.5 py-2 font-semibold">
                  ⚠ 有 {radar.conflicts.length} 个项目正在被两个 AI 同时修改，请注意！
                </div>
              )}

              {radar.runs.length === 0 ? (
                <div className="h-36 flex flex-col items-center justify-center text-[var(--text-secondary)] text-center gap-1.5">
                  <CheckCircle2 className="w-6 h-6 text-[var(--pill-emerald-text)]" />
                  <span className="font-medium">当前没有 AI 在运行</span>
                  <span className="text-xs text-[var(--text-muted)]">
                    只显示正在跑和刚完成的任务，不留历史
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
                            <span className="size-2.5 rounded-full bg-[var(--warn)] motion-safe:animate-pulse shrink-0" />
                          )}
                          <span title={r.title} className="text-base font-bold truncate">
                            {r.title}
                          </span>
                        </div>
                        {r.status === 'completed_unseen' && (
                          <button
                            onClick={() => void window.workbench.dismissRadarRun(r.id).then(setRadar)}
                            className="text-sm px-2 py-0.5 rounded-lg btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 cursor-pointer shrink-0"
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
                            <span className={`px-1.5 py-0.5 rounded font-semibold flex items-center gap-1 ${effortCls}`}>
                              <Brain className="size-3" />
                              {effortText}
                            </span>
                          )}
                        </div>
                      )}

                      <div className="text-[var(--text-secondary)] flex items-center justify-between gap-2">
                        <span className="[overflow-wrap:anywhere]">{r.phase || r.lastTool || r.status}</span>
                        <span className="text-xs font-semibold shrink-0">
                          {formatSurfaceLabel(r.agent, r.clientSurface)}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </>
          )}

          {tab === 'ssh' && (
            <>
              {sortedHosts.length === 0 ? (
                <div className="h-44 flex flex-col items-center justify-center text-[var(--text-secondary)] gap-2 text-center">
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
                  <div
                    key={h.id}
                    className="surface-card rounded-lg p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 rounded shrink-0 text-xs font-bold ${ENV_BADGE[h.env]}`}
                          >
                            {h.env === 'PROD' ? '线上' : h.env === 'TEST' ? '测试' : '开发'}
                          </span>
                          <span title={h.alias} className="text-base font-bold truncate">{h.alias}</span>
                        </div>
                        <div className="font-mono-num text-[var(--text-secondary)] [overflow-wrap:anywhere] mt-0.5">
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
                            className="btn-secondary px-2 py-1 rounded-lg [overflow-wrap:anywhere] cursor-pointer"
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
                <div className="h-36 flex flex-col items-center justify-center text-[var(--text-secondary)] gap-1">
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
                      <div title={s.title} className="text-base font-bold text-[var(--text-primary)] truncate">{s.title}</div>
                      <div className="font-mono-num text-[var(--text-secondary)] truncate mt-0.5">
                        {s.content}
                      </div>
                    </div>
                    <span
                      className="px-2 py-1 rounded-lg font-semibold shrink-0 flex items-center gap-1"
                    >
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
        <div className="no-drag px-2.5 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <button
            onClick={toggleAllDone}
            aria-pressed={radar.focus.notifyWhenAllDone}
            className={`flex-1 py-1.5 px-1 rounded-lg font-semibold flex items-center justify-center gap-1 cursor-pointer ${
              radar.focus.notifyWhenAllDone ? 'pill-amber' : 'btn-secondary'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            {radar.focus.notifyWhenAllDone ? '已开启：全跑完叫我' : '全部 AI 跑完叫我'}
          </button>
          <button
            onClick={() => void window.workbench.windowControl('show-main')}
            className="py-1.5 px-2 shrink-0 rounded-lg btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 cursor-pointer"
          >
            打开主面板
          </button>
        </div>
      </div>
    </div>
  );
};
