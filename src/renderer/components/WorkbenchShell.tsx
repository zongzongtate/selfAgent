import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Responsive, WidthProvider, type Layout } from 'react-grid-layout';
import {
  Activity,
  Blocks,
  GripHorizontal,
  LayoutGrid,
  Lock,
  Maximize2,
  Minus,
  PanelRight,
  Sliders,
  Sparkles,
  Unlock,
  X,
} from 'lucide-react';
import type { GridLayoutItem } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';
import { BUILTIN_WIDGETS, BUILTIN_WIDGET_MAP } from '../widgets/registry';
import { DiyWidgetIframeHost } from '../widgets/DiyWidgetStudio';
import { ConflictBanner } from './ConflictBanner';
import { SettingsModal } from './SettingsModal';

const ResponsiveGridLayout = WidthProvider(Responsive);

export const WorkbenchShell: React.FC = () => {
  const {
    ready,
    settings,
    layouts,
    activeLayoutName,
    radar,
    diyWidgets,
    toastMessage,
    bootstrap,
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

  const enabledIds = settings?.enabledWidgets || [];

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
      <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)] text-sm">
        正在初始化 SelfTool Personal Workbench...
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

  return (
    <div className="h-full w-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] overflow-hidden">
      {/* Custom Frameless Titlebar */}
      <header className="drag-region h-11 px-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0 select-none">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent)] flex items-center justify-center text-[var(--accent)] font-bold text-xs">
            S
          </div>
          <span className="font-bold text-sm tracking-tight">SelfTool</span>
          <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num text-[var(--text-secondary)] truncate max-w-[180px]">
            {settings.activeProject}
          </span>

          {/* Live AI status pill */}
          <div className="no-drag hidden sm:flex items-center gap-2 ml-1 px-2.5 py-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] font-mono-num">
            <Activity className="w-3.5 h-3.5 text-amber-400" />
            <span className="text-emerald-400">运行 {radar.counts.running}</span>
            <span className="text-[var(--border-strong)]">|</span>
            <span className={radar.counts.needsAttention > 0 ? 'text-red-400 font-bold' : 'text-[var(--text-muted)]'}>
              待处理 {radar.counts.needsAttention}
            </span>
            <span className="text-[var(--border-strong)]">|</span>
            <span className="text-amber-300">刚完成 {radar.counts.completedUnseen}</span>
          </div>
        </div>

        {/* Right Controls */}
        <div className="no-drag flex items-center gap-1.5 text-xs">
          <button
            onClick={() => void window.workbench.windowControl('toggle-command')}
            title="呼出全局 AGY 命令栏 (Alt+Space)"
            className="px-2.5 py-1 rounded-lg bg-amber-500/18 hover:bg-amber-500/28 border border-amber-500/45 text-amber-200 flex items-center gap-1 cursor-pointer font-medium"
          >
            <Sparkles className="w-3.5 h-3.5" />
            AGY 命令栏
          </button>

          <button
            onClick={() => setWidgetPickerOpen((v) => !v)}
            title="显隐模块卡片"
            className="px-2 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] flex items-center gap-1 cursor-pointer"
          >
            <LayoutGrid className="w-3.5 h-3.5" /> 模块
          </button>

          <button
            onClick={() => void updateSettings({ layoutLocked: !settings.layoutLocked })}
            title={settings.layoutLocked ? '点击解锁自由拖拽/缩放' : '锁定当前网格布局'}
            className={`p-1.5 rounded-lg border cursor-pointer ${
              settings.layoutLocked
                ? 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                : 'bg-sky-500/15 border-sky-500/40 text-sky-300'
            }`}
          >
            {settings.layoutLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
          </button>

          <button
            onClick={() => void window.workbench.windowControl('toggle-hud')}
            title="切换屏幕贴边 HUD"
            className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] cursor-pointer"
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => setSettingsModalOpen(true)}
            title="DIY 设置 · Hooks & CLI"
            className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] cursor-pointer"
          >
            <Sliders className="w-3.5 h-3.5" />
          </button>

          <div className="w-px h-4 bg-[var(--border-subtle)] mx-1" />

          <button
            onClick={() => void window.workbench.windowControl('minimize')}
            className="p-1.5 rounded hover:bg-white/10 text-[var(--text-secondary)] cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => void window.workbench.windowControl('maximize')}
            className="p-1.5 rounded hover:bg-white/10 text-[var(--text-secondary)] cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            title="隐藏到系统托盘（保持雷达常驻）"
            onClick={() => void window.workbench.windowControl('hide')}
            className="p-1.5 rounded hover:bg-red-500/25 hover:text-red-300 text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Module picker dropdown bar */}
      {widgetPickerOpen && (
        <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-[var(--text-secondary)] mr-1">自由组合模块：</span>
          {BUILTIN_WIDGETS.map((w) => {
            const active = enabledIds.includes(w.id);
            return (
              <button
                key={w.id}
                onClick={() => void toggleWidget(w.id)}
                className={`px-2 py-1 rounded-lg border cursor-pointer ${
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
                  className={`px-2 py-1 rounded-lg border cursor-pointer flex items-center gap-1 ${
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

      {/* Multi-Agent Conflict Alert Banner */}
      <ConflictBanner conflicts={radar.conflicts} />

      {/* DIY Modular Draggable Grid Canvas */}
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

      {/* Settings Modal */}
      <SettingsModal />

      {/* Toast */}
      {toastMessage && (
        <div className="fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--accent)] text-xs text-[var(--text-primary)] shadow-2xl">
          {toastMessage}
        </div>
      )}
    </div>
  );
};
