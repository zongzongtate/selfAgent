import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Responsive, WidthProvider, type Layout } from 'react-grid-layout';
import {
  Activity,
  Blocks,
  Clipboard,
  Cpu,
  GripHorizontal,
  LayoutGrid,
  Lock,
  Maximize2,
  Minus,
  PanelRight,
  Server,
  Sliders,
  Sparkles,
  StickyNote,
  Unlock,
  X,
} from 'lucide-react';
import type { GridLayoutItem } from '../../shared/types';
import { type SimpleNavTab, useWorkbenchStore } from '../store/workbenchStore';
import { AgyMiniWidget } from '../widgets/AgyMiniWidget';
import { AiRadarWidget } from '../widgets/AiRadarWidget';
import { ClipboardWidget } from '../widgets/ClipboardWidget';
import { DiyWidgetIframeHost, DiyWidgetStudio } from '../widgets/DiyWidgetStudio';
import { ProcessMonitorWidget } from '../widgets/ProcessMonitorWidget';
import { BUILTIN_WIDGETS, BUILTIN_WIDGET_MAP } from '../widgets/registry';
import { SnapshotsWidget } from '../widgets/SnapshotsWidget';
import { SshLauncherWidget } from '../widgets/SshLauncherWidget';
import { TasksGanttWidget } from '../widgets/TasksGanttWidget';
import { ConflictBanner } from './ConflictBanner';
import { SettingsModal } from './SettingsModal';

const ResponsiveGridLayout = WidthProvider(Responsive);

export const WorkbenchShell: React.FC = () => {
  const {
    ready,
    settings,
    layouts,
    activeLayoutName,
    activeNavTab,
    tasks,
    watchedProcesses,
    watchedStatuses,
    sshHosts,
    snippets,
    radar,
    diyWidgets,
    toastMessage,
    bootstrap,
    refreshProcesses,
    setActiveNavTab,
    setRadar,
    pushAgyStreamEvent,
    setDiyWidgets,
    updateSettings,
    saveLayout,
    setSettingsModalOpen,
  } = useWorkbenchStore();

  const [widgetPickerOpen, setWidgetPickerOpen] = useState(false);
  const layoutTimerRef = useRef<number | null>(null);
  const lastSavedLayoutJsonRef = useRef<string>('');

  useEffect(() => {
    return () => {
      if (layoutTimerRef.current) window.clearTimeout(layoutTimerRef.current);
    };
  }, []);

  useEffect(() => {
    void bootstrap();
    const unsubRadar = window.workbench.onRadarUpdated(setRadar);
    const unsubAgy = window.workbench.onAgyStream(pushAgyStreamEvent);
    const unsubDiy = window.workbench.onDiyWidgetsReloaded(setDiyWidgets);
    return () => {
      unsubRadar();
      unsubAgy();
      unsubDiy();
    };
  }, [bootstrap, setRadar, pushAgyStreamEvent, setDiyWidgets]);

  // Keep watching user's added process rules continuously even when viewing other tabs
  useEffect(() => {
    if (!ready || watchedProcesses.length === 0) return;
    const ms = Math.max(3000, settings?.processPollIntervalMs || 4000);
    const id = window.setInterval(() => void refreshProcesses(), ms);
    return () => window.clearInterval(id);
  }, [ready, watchedProcesses.length, settings?.processPollIntervalMs, refreshProcesses]);

  const enabledIds = settings?.enabledWidgets || [];
  const uiMode = settings?.uiMode || 'simple';

  const currentLayout: Layout[] = useMemo(() => {
    const saved = layouts[activeLayoutName] || layouts.default || [];
    const byId = new Map(saved.map((item) => [item.i, item]));

    return enabledIds.map((id, idx) => {
      const existing = byId.get(id);
      if (existing) return existing;
      const builtin = BUILTIN_WIDGET_MAP.get(id);
      if (builtin) {
        return {
          i: id,
          x: (idx * 4) % 12,
          y: Infinity,
          w: builtin.defaultSize.w,
          h: builtin.defaultSize.h,
          minW: builtin.defaultSize.minW || 3,
          minH: builtin.defaultSize.minH || 3,
        };
      }
      const diy = diyWidgets.find((w) => `diy:${w.manifest.id}` === id);
      return {
        i: id,
        x: (idx * 4) % 12,
        y: Infinity,
        w: diy?.manifest.defaultSize.w || 4,
        h: diy?.manifest.defaultSize.h || 4,
        minW: 2,
        minH: 3,
      };
    });
  }, [layouts, activeLayoutName, enabledIds, diyWidgets]);

  if (!ready || !settings) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)] text-base">
        正在打开你的个人工作台...
      </div>
    );
  }

  const handleLayoutChange = (next: Layout[]) => {
    const clean: GridLayoutItem[] = next.map(({ i, x, y, w, h, minW, minH }) => ({
      i,
      x,
      y,
      w,
      h,
      minW,
      minH,
    }));
    const serialized = JSON.stringify(clean);
    if (serialized === lastSavedLayoutJsonRef.current) return;
    lastSavedLayoutJsonRef.current = serialized;
    if (layoutTimerRef.current) window.clearTimeout(layoutTimerRef.current);
    layoutTimerRef.current = window.setTimeout(() => {
      void saveLayout(activeLayoutName, clean);
    }, 300);
  };

  const toggleWidget = async (id: string) => {
    const next = enabledIds.includes(id)
      ? enabledIds.filter((x) => x !== id)
      : [...enabledIds, id];
    await updateSettings({ enabledWidgets: next });
  };

  const pendingTaskCount = tasks.filter((t) => t.status !== 'done').length;
  const runningWatchCount = watchedStatuses.filter((w) => w.running).length;

  const navItems: Array<{
    id: SimpleNavTab;
    label: string;
    desc: string;
    icon: React.FC<{ className?: string }>;
    badge?: string | number;
    badgeTone?: 'amber' | 'emerald' | 'red' | 'slate';
  }> = [
    {
      id: 'tasks',
      label: '任务便签',
      desc: '丢段话自动整理 · 勾选完成',
      icon: StickyNote,
      badge: pendingTaskCount > 0 ? pendingTaskCount : undefined,
      badgeTone: 'amber',
    },
    {
      id: 'radar',
      label: 'AI 实时雷达',
      desc: '谁在干活 · 阅后即消',
      icon: Activity,
      badge: radar.counts.total > 0 ? radar.counts.total : undefined,
      badgeTone: radar.counts.needsAttention > 0 ? 'red' : 'emerald',
    },
    {
      id: 'processes',
      label: '我的进程监控',
      desc: '只盯我添加的任务',
      icon: Cpu,
      badge: watchedStatuses.length > 0 ? `${runningWatchCount}/${watchedStatuses.length}` : undefined,
      badgeTone: runningWatchCount > 0 ? 'emerald' : 'slate',
    },
    {
      id: 'ssh',
      label: '一键 SSH',
      desc: '点一下连上服务器',
      icon: Server,
      badge: sshHosts.length > 0 ? sshHosts.length : undefined,
      badgeTone: 'slate',
    },
    {
      id: 'clipboard',
      label: '便携剪贴板',
      desc: '常用文本一点即复制',
      icon: Clipboard,
      badge: snippets.length > 0 ? snippets.length : undefined,
      badgeTone: 'slate',
    },
    {
      id: 'more',
      label: 'AGY & DIY 工坊',
      desc: '随时问 AI · 造小组件',
      icon: Blocks,
    },
  ];

  const badgeClass = (tone?: 'amber' | 'emerald' | 'red' | 'slate') => {
    if (tone === 'red') return 'bg-red-500 text-white';
    if (tone === 'emerald') return 'bg-emerald-500/25 text-emerald-300';
    if (tone === 'amber') return 'bg-amber-500/25 text-amber-200';
    return 'bg-white/10 text-[var(--text-secondary)]';
  };

  return (
    <div className="h-full w-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] overflow-hidden">
      {/* Clean Friendly Titlebar */}
      <header className="drag-region h-12 px-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0 select-none">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-7 h-7 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center font-black text-sm shadow">
            S
          </div>
          <span className="font-bold text-sm tracking-tight">SelfTool 个人工作台</span>

          {/* Live AI status pill */}
          <button
            onClick={() => {
              if (uiMode === 'simple') setActiveNavTab('radar');
            }}
            className="no-drag hidden md:flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-xs font-mono-num cursor-pointer"
          >
            <Activity className="w-3.5 h-3.5 text-amber-400" />
            <span className="text-emerald-400">AI运行 {radar.counts.running}</span>
            <span className="text-[var(--border-strong)]">·</span>
            <span className={radar.counts.needsAttention > 0 ? 'text-red-400 font-bold' : 'text-[var(--text-muted)]'}>
              待确认 {radar.counts.needsAttention}
            </span>
            <span className="text-[var(--border-strong)]">·</span>
            <span className="text-amber-300">刚完成 {radar.counts.completedUnseen}</span>
          </button>
        </div>

        {/* Right Friendly Controls */}
        <div className="no-drag flex items-center gap-2 text-xs">
          <button
            onClick={() =>
              void updateSettings({ uiMode: uiMode === 'simple' ? 'grid' : 'simple' })
            }
            title="在「极简大视图」和「DIY 自由拼图画布」之间一键切换"
            className={`px-3 py-1.5 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
              uiMode === 'grid'
                ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            {uiMode === 'simple' ? '切到 DIY 拼图墙' : '切回极简大视图'}
          </button>

          <button
            onClick={() => void window.workbench.windowControl('toggle-command')}
            title="随时呼出全局 AGY 命令栏 (Alt+Space)"
            className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            问 AGY
          </button>

          {uiMode === 'grid' && (
            <>
              <button
                onClick={() => setWidgetPickerOpen((v) => !v)}
                className="px-2.5 py-1.5 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] cursor-pointer"
              >
                选模块
              </button>
              <button
                onClick={() => void updateSettings({ layoutLocked: !settings.layoutLocked })}
                title={settings.layoutLocked ? '点击解锁拖拽' : '锁定位置'}
                className={`p-1.5 rounded-xl border cursor-pointer ${
                  settings.layoutLocked
                    ? 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                    : 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                }`}
              >
                {settings.layoutLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              </button>
            </>
          )}

          <button
            onClick={() => void window.workbench.windowControl('toggle-hud')}
            title="显示/隐藏可拖动随身浮窗 (HUD)"
            className="px-2.5 py-1.5 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] flex items-center gap-1 cursor-pointer"
          >
            <PanelRight className="w-3.5 h-3.5 text-amber-400" />
            浮窗
          </button>

          <button
            onClick={() => setSettingsModalOpen(true)}
            title="设置、Hooks 监听与主题"
            className="p-1.5 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] cursor-pointer"
          >
            <Sliders className="w-4 h-4" />
          </button>

          <div className="w-px h-4 bg-[var(--border-subtle)] mx-0.5" />

          <button
            onClick={() => void window.workbench.windowControl('minimize')}
            className="p-1.5 rounded-lg hover:bg-white/10 text-[var(--text-secondary)] cursor-pointer"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            onClick={() => void window.workbench.windowControl('maximize')}
            className="p-1.5 rounded-lg hover:bg-white/10 text-[var(--text-secondary)] cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            title="隐藏到托盘（浮窗和提醒继续运行）"
            onClick={() => void window.workbench.windowControl('hide')}
            className="p-1.5 rounded-lg hover:bg-red-500/25 hover:text-red-300 text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Multi-Agent Conflict Alert Banner */}
      <ConflictBanner conflicts={radar.conflicts} />

      {/* ===================================================================
          MODE A: Kid-Friendly Simple Spacious Mode (DEFAULT)
         =================================================================== */}
      {uiMode === 'simple' ? (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Big Friendly Sidebar */}
          <aside className="w-56 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-1.5 overflow-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeNavTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveNavTab(item.id)}
                  className={`w-full text-left px-3 py-3 rounded-2xl border transition-all cursor-pointer flex items-center gap-3 ${
                    active
                      ? 'bg-amber-500/15 border-amber-500/55 text-white shadow-sm'
                      : 'bg-transparent border-transparent hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  }`}
                >
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      active
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-[var(--bg-elevated)] text-[var(--accent)]'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-[13px] truncate">{item.label}</span>
                      {item.badge !== undefined && (
                        <span
                          className={`px-1.5 py-0.5 rounded-full font-mono-num text-[10px] font-bold shrink-0 ${badgeClass(item.badgeTone)}`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                      {item.desc}
                    </div>
                  </div>
                </button>
              );
            })}

            <div className="mt-auto pt-3 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] px-2 space-y-1">
              <div>💡 随时按 <span className="font-mono-num text-[var(--text-secondary)]">Alt+Space</span> 呼出 AGY</div>
              <div>💡 随身浮窗支持拖动 + SSH + 剪贴板</div>
            </div>
          </aside>

          {/* Spacious Single-Focus Stage */}
          <main className="flex-1 min-h-0 overflow-auto p-5">
            <div className="max-w-6xl mx-auto h-full flex flex-col">
              {activeNavTab === 'tasks' && (
                <div className="flex-1 min-h-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-col">
                  <TasksGanttWidget />
                </div>
              )}

              {activeNavTab === 'radar' && (
                <div className="flex-1 min-h-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-col">
                  <AiRadarWidget />
                </div>
              )}

              {activeNavTab === 'processes' && (
                <div className="flex-1 min-h-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-col">
                  <ProcessMonitorWidget />
                </div>
              )}

              {activeNavTab === 'ssh' && (
                <div className="flex-1 min-h-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-col">
                  <SshLauncherWidget />
                </div>
              )}

              {activeNavTab === 'clipboard' && (
                <div className="flex-1 min-h-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-col">
                  <ClipboardWidget />
                </div>
              )}

              {activeNavTab === 'more' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pb-6">
                  <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 h-[420px] flex flex-col">
                    <div className="font-bold text-sm mb-3 flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-amber-400" />
                      AGY / Codex 快捷助手
                    </div>
                    <div className="flex-1 min-h-0">
                      <AgyMiniWidget />
                    </div>
                  </div>
                  <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 h-[420px] flex flex-col">
                    <div className="font-bold text-sm mb-3 flex items-center gap-2">
                      <Blocks className="w-4 h-4 text-emerald-400" />
                      DIY 小组件工坊（AI 现场生成 + 热加载）
                    </div>
                    <div className="flex-1 min-h-0">
                      <DiyWidgetStudio />
                    </div>
                  </div>
                  <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 h-[340px] flex flex-col lg:col-span-2">
                    <div className="font-bold text-sm mb-3">项目工作现场快照（不含聊天记录）</div>
                    <div className="flex-1 min-h-0">
                      <SnapshotsWidget />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </main>
        </div>
      ) : (
        /* ===================================================================
           MODE B: Full DIY Draggable Grid Wall
           =================================================================== */
        <>
          {widgetPickerOpen && (
            <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[var(--text-secondary)] mr-1">自由组合模块：</span>
              {BUILTIN_WIDGETS.map((w) => {
                const active = enabledIds.includes(w.id);
                return (
                  <button
                    key={w.id}
                    onClick={() => void toggleWidget(w.id)}
                    className={`px-2.5 py-1 rounded-lg border cursor-pointer ${
                      active
                        ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                        : 'bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                    }`}
                  >
                    {w.title}
                  </button>
                );
              })}
              {diyWidgets
                .filter((d) => d.valid)
                .map((d) => {
                  const id = `diy:${d.manifest.id}`;
                  const active = enabledIds.includes(id);
                  return (
                    <button
                      key={id}
                      onClick={() => void toggleWidget(id)}
                      className={`px-2.5 py-1 rounded-lg border cursor-pointer flex items-center gap-1 ${
                        active
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
                          : 'bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                      }`}
                    >
                      <Blocks className="w-3 h-3" /> {d.manifest.name}
                    </button>
                  );
                })}
            </div>
          )}

          <main className="flex-1 min-h-0 overflow-auto p-2.5">
            <ResponsiveGridLayout
              className="layout"
              layouts={{ lg: currentLayout, md: currentLayout, sm: currentLayout }}
              breakpoints={{ lg: 1100, md: 820, sm: 480 }}
              cols={{ lg: 12, md: 12, sm: 6 }}
              rowHeight={54}
              margin={[10, 10]}
              isDraggable={!settings.layoutLocked}
              isResizable={!settings.layoutLocked}
              draggableHandle=".widget-drag-handle"
              onLayoutChange={(next) => handleLayoutChange(next)}
            >
              {enabledIds.map((id) => {
                const builtin = BUILTIN_WIDGET_MAP.get(id);
                if (builtin) {
                  const Icon = builtin.icon;
                  const Comp = builtin.component;
                  return (
                    <div key={id} className="widget-card">
                      <div className="widget-header">
                        <div className="widget-drag-handle flex items-center gap-2 cursor-move min-w-0">
                          <GripHorizontal className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          <Icon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                          <span className="font-semibold text-xs truncate">{builtin.title}</span>
                          <span className="text-[10px] text-[var(--text-muted)] hidden md:inline truncate">
                            {builtin.subtitle}
                          </span>
                        </div>
                      </div>
                      <div className="widget-body">
                        <Comp />
                      </div>
                    </div>
                  );
                }

                if (id.startsWith('diy:')) {
                  const diyId = id.slice(4);
                  const diy = diyWidgets.find((w) => w.manifest.id === diyId);
                  if (!diy) return <div key={id} />;
                  return (
                    <div key={id} className="widget-card">
                      <div className="widget-header">
                        <div className="widget-drag-handle flex items-center gap-2 cursor-move min-w-0">
                          <GripHorizontal className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          <Blocks className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span className="font-semibold text-xs truncate">{diy.manifest.name}</span>
                          <span className="text-[10px] px-1.5 rounded bg-emerald-500/15 text-emerald-300">
                            DIY
                          </span>
                        </div>
                        <button
                          onClick={() => void toggleWidget(id)}
                          className="p-0.5 text-[var(--text-muted)] hover:text-white cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="widget-body p-1.5">
                        <DiyWidgetIframeHost widget={diy} />
                      </div>
                    </div>
                  );
                }

                return <div key={id} />;
              })}
            </ResponsiveGridLayout>
          </main>
        </>
      )}

      <SettingsModal />

      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--accent)] text-sm font-medium text-[var(--text-primary)] shadow-2xl">
          {toastMessage}
        </div>
      )}
    </div>
  );
};
