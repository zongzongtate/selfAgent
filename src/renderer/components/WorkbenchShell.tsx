import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Responsive, WidthProvider, type Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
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
  Moon,
  PanelRight,
  Server,
  Sliders,
  Sparkles,
  StickyNote,
  Sun,
  Type,
  Unlock,
  X,
} from 'lucide-react';
import type { GridLayoutItem } from '../../shared/types';
import { startNativeWindowDrag } from '../bridge';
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
    quota,
    diyWidgets,
    toastMessage,
    bootstrap,
    refreshProcesses,
    setActiveNavTab,
    setRadar,
    setQuota,
    setTasks,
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
    const unsubQuota = window.workbench.onQuotaUpdated(setQuota);
    const unsubTasks = window.workbench.onTasksUpdated(setTasks);
    const unsubAgy = window.workbench.onAgyStream(pushAgyStreamEvent);
    const unsubDiy = window.workbench.onDiyWidgetsReloaded(setDiyWidgets);
    return () => {
      unsubRadar();
      unsubQuota();
      unsubTasks();
      unsubAgy();
      unsubDiy();
    };
  }, [bootstrap, setRadar, setQuota, setTasks, pushAgyStreamEvent, setDiyWidgets]);

  useEffect(() => {
    if (!ready || watchedProcesses.length === 0) return;
    const ms = Math.max(3000, settings?.processPollIntervalMs || 4000);
    const hasExitAlert = watchedProcesses.some((w) => w.notifyOnExit);
    const tick = () => {
      if (document.hidden && !hasExitAlert) return;
      void refreshProcesses();
    };
    const id = window.setInterval(tick, ms);
    const onVisible = () => {
      if (!document.hidden) void refreshProcesses();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready, watchedProcesses, settings?.processPollIntervalMs, refreshProcesses]);

  const enabledIds = settings?.enabledWidgets || [];
  const uiMode = settings?.uiMode || 'simple';
  const fontScale = settings?.fontScale || 'normal';
  const isLightTheme = settings?.themeId === 'paper-ink';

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
      <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)] text-base font-medium">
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
    badgeTone?: 'amber' | 'emerald' | 'red' | 'neutral';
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
      badgeTone: runningWatchCount > 0 ? 'emerald' : 'neutral',
    },
    {
      id: 'ssh',
      label: '一键 SSH',
      desc: '点一下连上服务器',
      icon: Server,
      badge: sshHosts.length > 0 ? sshHosts.length : undefined,
      badgeTone: 'neutral',
    },
    {
      id: 'clipboard',
      label: '便携剪贴板',
      desc: '常用文本一点即复制',
      icon: Clipboard,
      badge: snippets.length > 0 ? snippets.length : undefined,
      badgeTone: 'neutral',
    },
    {
      id: 'more',
      label: 'AGY & DIY 工坊',
      desc: '随时问 AI · 造小组件',
      icon: Blocks,
    },
  ];

  const badgeClass = (tone?: 'amber' | 'emerald' | 'red' | 'neutral') => {
    if (tone === 'red') return 'pill-red';
    if (tone === 'emerald') return 'pill-emerald';
    if (tone === 'amber') return 'pill-amber';
    return 'pill-neutral';
  };

  return (
    <div className="h-full w-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] overflow-hidden">
      {/* Crisp High-Contrast Top Titlebar */}
      <header
        onMouseDown={(e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest('.no-drag,button,input,select')) {
            startNativeWindowDrag();
          }
        }}
        className="drag-region h-14 px-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0 select-none"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] flex items-center justify-center font-black text-base shadow-sm shrink-0">
            S
          </div>
          <span className="font-bold text-[15px] tracking-tight text-[var(--text-primary)]">
            SelfTool 个人工作台
          </span>

          {/* Live AI status + quota pill */}
          <button
            onClick={() => {
              if (uiMode === 'simple') setActiveNavTab('radar');
            }}
            className="no-drag hidden lg:flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-mono-num font-semibold cursor-pointer"
          >
            <Activity className="w-4 h-4 text-[var(--accent)]" />
            <span className="text-[var(--ok)]">AI运行 {radar.counts.running}</span>
            <span className="text-[var(--border-strong)]">|</span>
            <span className={radar.counts.needsAttention > 0 ? 'text-[var(--danger)] font-bold' : 'text-[var(--text-secondary)]'}>
              待确认 {radar.counts.needsAttention}
            </span>
            <span className="text-[var(--border-strong)]">|</span>
            <span className="text-[var(--accent)]">刚完成 {radar.counts.completedUnseen}</span>
            {quota && quota.agy.buckets.length > 0 && (() => {
              const minPct = Math.min(...quota.agy.buckets.map((b) => Math.round(b.remainingPercent)));
              const fill =
                minPct < 20 ? 'bg-[var(--danger)]' : minPct < 50 ? 'bg-[var(--warn)]' : 'bg-[var(--ok)]';
              return (
                <>
                  <span className="text-[var(--border-strong)]">|</span>
                  <span className="flex items-center gap-1.5" title="点击查看 AGY / Codex 额度进度条">
                    <span className="text-[var(--text-secondary)]">AGY余量</span>
                    <span className="w-12 h-2 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] overflow-hidden inline-block">
                      <span className={`block h-full rounded-full ${fill}`} style={{ width: `${minPct}%` }} />
                    </span>
                    <span className="text-[var(--text-primary)]">{minPct}%</span>
                  </span>
                </>
              );
            })()}
          </button>
        </div>

        {/* Right Friendly Controls */}
        <div className="no-drag flex items-center gap-2 text-xs">
          {/* 1-click Font Size toggle */}
          <button
            onClick={() =>
              void updateSettings({ fontScale: fontScale === 'large' ? 'normal' : 'large' })
            }
            title="切换标准字号 / 舒适大字"
            className={`px-2.5 py-1.5 rounded-xl font-semibold flex items-center gap-1.5 cursor-pointer ${
              fontScale === 'large' ? 'pill-amber' : 'btn-secondary'
            }`}
          >
            <Type className="w-3.5 h-3.5" />
            {fontScale === 'large' ? '大字模式' : '放大字号'}
          </button>

          {/* 1-click Dark / Light high-contrast toggle */}
          <button
            onClick={() =>
              void updateSettings({
                themeId: isLightTheme ? 'obsidian-amber' : 'paper-ink',
              })
            }
            title={isLightTheme ? '切换到暗夜高对比深色' : '切换到晨光清晰白浅色'}
            className="px-2.5 py-1.5 rounded-xl btn-secondary flex items-center gap-1.5 cursor-pointer"
          >
            {isLightTheme ? (
              <>
                <Moon className="w-3.5 h-3.5 text-[var(--info)]" /> 深色
              </>
            ) : (
              <>
                <Sun className="w-3.5 h-3.5 text-[var(--accent)]" /> 浅色
              </>
            )}
          </button>

          <button
            onClick={() =>
              void updateSettings({ uiMode: uiMode === 'simple' ? 'grid' : 'simple' })
            }
            title="在「极简大视图」和「DIY 拼图墙」之间切换"
            className={`px-3 py-1.5 rounded-xl font-semibold flex items-center gap-1.5 cursor-pointer ${
              uiMode === 'grid' ? 'pill-sky' : 'btn-secondary'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            {uiMode === 'simple' ? 'DIY 拼图墙' : '极简视图'}
          </button>

          <button
            onClick={() => void window.workbench.windowControl('toggle-command')}
            title="随时呼出全局 AGY 命令栏 (Alt+Space)"
            className="px-3.5 py-1.5 rounded-xl btn-primary flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <Sparkles className="w-4 h-4" />
            问 AGY
          </button>

          {uiMode === 'grid' && (
            <>
              <button
                onClick={() => setWidgetPickerOpen((v) => !v)}
                className="px-2.5 py-1.5 rounded-xl btn-secondary cursor-pointer"
              >
                选模块
              </button>
              <button
                onClick={() => void updateSettings({ layoutLocked: !settings.layoutLocked })}
                title={settings.layoutLocked ? '点击解锁拖拽' : '锁定位置'}
                className={`p-2 rounded-xl cursor-pointer ${
                  settings.layoutLocked ? 'btn-secondary' : 'pill-sky'
                }`}
              >
                {settings.layoutLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              </button>
            </>
          )}

          <button
            onClick={() => void window.workbench.windowControl('toggle-hud')}
            title="显示/隐藏可拖动随身浮窗"
            className="px-2.5 py-1.5 rounded-xl btn-secondary flex items-center gap-1.5 cursor-pointer"
          >
            <PanelRight className="w-3.5 h-3.5 text-[var(--accent)]" />
            浮窗
          </button>

          <button
            onClick={() => setSettingsModalOpen(true)}
            title="设置、Hooks 监听与主题"
            className="p-2 rounded-xl btn-secondary cursor-pointer"
          >
            <Sliders className="w-4 h-4" />
          </button>

          <div className="w-px h-5 bg-[var(--border-subtle)] mx-0.5" />

          <button
            onClick={() => void window.workbench.windowControl('minimize')}
            className="p-1.5 rounded-lg btn-ghost cursor-pointer"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            onClick={() => void window.workbench.windowControl('maximize')}
            className="p-1.5 rounded-lg btn-ghost cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            title="隐藏到托盘（浮窗和提醒继续运行）"
            onClick={() => void window.workbench.windowControl('hide')}
            className="p-1.5 rounded-lg btn-ghost hover:!bg-red-500/20 hover:!text-[var(--danger)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      <ConflictBanner conflicts={radar.conflicts} />

      {/* ===================================================================
          MODE A: Kid-Friendly High-Contrast Simple Mode (DEFAULT)
         =================================================================== */}
      {uiMode === 'simple' ? (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <aside className="w-64 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 flex flex-col gap-2 overflow-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeNavTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveNavTab(item.id)}
                  className={`w-full text-left px-3.5 py-3 rounded-2xl border-2 transition-all cursor-pointer flex items-center gap-3 ${
                    active
                      ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)] shadow-sm'
                      : 'bg-transparent border-transparent hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  }`}
                >
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--accent)]'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-bold text-sm truncate text-[var(--text-primary)]">
                        {item.label}
                      </span>
                      {item.badge !== undefined && (
                        <span
                          className={`px-2 py-0.5 rounded-full font-mono-num text-xs font-bold shrink-0 ${badgeClass(item.badgeTone)}`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] truncate mt-0.5">
                      {item.desc}
                    </div>
                  </div>
                </button>
              );
            })}

            <div className="mt-auto pt-3.5 border-t border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] px-2 space-y-1.5 leading-relaxed">
              <div>
                快捷键 <span className="font-mono-num font-bold text-[var(--text-primary)]">Alt+Space</span> 随时问 AGY
              </div>
              <div className="text-[var(--text-muted)]">
                随身浮窗可拖动 · 含 SSH 和一键复制
              </div>
            </div>
          </aside>

          <main className="flex-1 min-h-0 overflow-auto p-5">
            <div className="max-w-6xl mx-auto h-full flex flex-col">
              {activeNavTab === 'tasks' && (
                <div className="flex-1 min-h-0 rounded-2xl surface-panel p-5 flex flex-col">
                  <TasksGanttWidget />
                </div>
              )}

              {activeNavTab === 'radar' && (
                <div className="flex-1 min-h-0 rounded-2xl surface-panel p-5 flex flex-col">
                  <AiRadarWidget />
                </div>
              )}

              {activeNavTab === 'processes' && (
                <div className="flex-1 min-h-0 rounded-2xl surface-panel p-5 flex flex-col">
                  <ProcessMonitorWidget />
                </div>
              )}

              {activeNavTab === 'ssh' && (
                <div className="flex-1 min-h-0 rounded-2xl surface-panel p-5 flex flex-col">
                  <SshLauncherWidget />
                </div>
              )}

              {activeNavTab === 'clipboard' && (
                <div className="flex-1 min-h-0 rounded-2xl surface-panel p-5 flex flex-col">
                  <ClipboardWidget />
                </div>
              )}

              {activeNavTab === 'more' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pb-6">
                  <div className="rounded-2xl surface-panel p-5 h-[460px] flex flex-col">
                    <div className="font-bold text-base mb-3 flex items-center gap-2 text-[var(--text-primary)]">
                      <Sparkles className="w-5 h-5 text-[var(--accent)]" />
                      AGY / Codex 快捷助手
                    </div>
                    <div className="flex-1 min-h-0">
                      <AgyMiniWidget />
                    </div>
                  </div>
                  <div className="rounded-2xl surface-panel p-5 h-[460px] flex flex-col">
                    <div className="font-bold text-base mb-3 flex items-center gap-2 text-[var(--text-primary)]">
                      <Blocks className="w-5 h-5 text-[var(--ok)]" />
                      DIY 小组件工坊（AI 现场生成 + 热加载）
                    </div>
                    <div className="flex-1 min-h-0">
                      <DiyWidgetStudio />
                    </div>
                  </div>
                  <div className="rounded-2xl surface-panel p-5 h-[360px] flex flex-col lg:col-span-2">
                    <div className="font-bold text-base mb-3 text-[var(--text-primary)]">
                      项目工作现场快照（不含聊天记录）
                    </div>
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
            <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-[var(--text-secondary)] mr-1">自由组合模块：</span>
              {BUILTIN_WIDGETS.map((w) => {
                const active = enabledIds.includes(w.id);
                return (
                  <button
                    key={w.id}
                    onClick={() => void toggleWidget(w.id)}
                    className={`px-3 py-1.5 rounded-xl font-semibold cursor-pointer ${
                      active ? 'pill-amber' : 'btn-secondary'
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
                      className={`px-3 py-1.5 rounded-xl font-semibold cursor-pointer flex items-center gap-1.5 ${
                        active ? 'pill-emerald' : 'btn-secondary'
                      }`}
                    >
                      <Blocks className="w-3.5 h-3.5" /> {d.manifest.name}
                    </button>
                  );
                })}
            </div>
          )}

          <main className="flex-1 min-h-0 overflow-auto p-3">
            <ResponsiveGridLayout
              className="layout"
              layouts={{ lg: currentLayout, md: currentLayout, sm: currentLayout }}
              breakpoints={{ lg: 1100, md: 820, sm: 480 }}
              cols={{ lg: 12, md: 12, sm: 6 }}
              rowHeight={56}
              margin={[12, 12]}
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
                          <GripHorizontal className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          <Icon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <span className="font-bold text-sm truncate text-[var(--text-primary)]">
                            {builtin.title}
                          </span>
                          <span className="text-xs text-[var(--text-muted)] hidden md:inline truncate">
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
                          <GripHorizontal className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          <Blocks className="w-4 h-4 text-[var(--ok)] shrink-0" />
                          <span className="font-bold text-sm truncate text-[var(--text-primary)]">
                            {diy.manifest.name}
                          </span>
                          <span className="text-xs px-2 py-0.5 rounded-full pill-emerald font-semibold">
                            DIY
                          </span>
                        </div>
                        <button
                          onClick={() => void toggleWidget(id)}
                          className="p-1 btn-ghost rounded-lg cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="widget-body p-2">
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
        <div className="fixed bottom-5 right-5 z-50 px-4 py-3 rounded-2xl bg-[var(--bg-surface)] border-2 border-[var(--accent)] text-sm font-semibold text-[var(--text-primary)] shadow-2xl">
          {toastMessage}
        </div>
      )}
    </div>
  );
};
