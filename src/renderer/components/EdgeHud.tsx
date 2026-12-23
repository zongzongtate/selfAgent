import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bell,
  CheckCircle2,
  Maximize2,
  Sparkles,
  X,
} from 'lucide-react';
import type { RadarSnapshot } from '../../shared/types';

export const EdgeHud: React.FC = () => {
  const [expanded, setExpanded] = useState(false);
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
    void window.workbench.getRadarSnapshot().then(setRadar);
    const unsub = window.workbench.onRadarUpdated(setRadar);
    return () => unsub();
  }, []);

  const expand = () => {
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

  if (!expanded) {
    return (
      <div
        onMouseEnter={expand}
        onClick={expand}
        className="w-full h-full p-1.5 select-none cursor-pointer"
      >
        <div
          className={`w-full h-full rounded-xl border backdrop-blur-md px-2.5 py-2 flex flex-col justify-between shadow-xl transition-all ${
            radar.counts.needsAttention > 0 || radar.conflicts.length > 0
              ? 'bg-[#1a1014]/92 border-red-500/70'
              : radar.counts.running > 0
                ? 'bg-[#101622]/92 border-amber-500/55'
                : 'bg-[#0e131d]/88 border-[#2a3854]/80'
          }`}
        >
          <div className="flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-400">
            <span className="flex items-center gap-1">
              <span
                className={`w-2 h-2 rounded-full ${
                  radar.counts.needsAttention > 0
                    ? 'bg-red-500 animate-pulse'
                    : radar.counts.running > 0
                      ? 'bg-emerald-400 animate-pulse'
                      : 'bg-slate-500'
                }`}
              />
              HUD
            </span>
            {radar.focus.notifyWhenAllDone && <Bell className="w-3 h-3 text-amber-400" />}
          </div>

          <div className="space-y-1 text-[11px] font-mono-num">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">AI 运行</span>
              <span className="font-bold text-emerald-400">{radar.counts.running}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">待处理</span>
              <span
                className={`font-bold ${
                  radar.counts.needsAttention > 0 ? 'text-red-400' : 'text-slate-500'
                }`}
              >
                {radar.counts.needsAttention}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">刚完成</span>
              <span className="font-bold text-amber-400">{radar.counts.completedUnseen}</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div onMouseLeave={collapse} className="w-full h-full p-1.5 select-none">
      <div className="w-full h-full rounded-xl border border-[#334566] bg-[#0e131d]/96 backdrop-blur-xl shadow-2xl flex flex-col overflow-hidden text-xs text-slate-100">
        <div className="px-3 py-2 border-b border-[#232f45] bg-[#151d2c] flex items-center justify-between">
          <div className="flex items-center gap-1.5 font-semibold">
            <Activity className="w-3.5 h-3.5 text-amber-400" />
            <span>AI 实时雷达 HUD</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              title="呼出 AGY 命令栏"
              onClick={() => void window.workbench.windowControl('toggle-command')}
              className="p-1 rounded hover:bg-white/10 text-sky-400 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
            <button
              title="打开主工作台"
              onClick={() => void window.workbench.windowControl('show-main')}
              className="p-1 rounded hover:bg-white/10 text-slate-300 cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              title="收起"
              onClick={collapse}
              className="p-1 rounded hover:bg-white/10 text-slate-400 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-2.5 space-y-2">
          {radar.conflicts.length > 0 && (
            <div className="rounded-lg bg-red-500/15 border border-red-500/40 px-2.5 py-1.5 text-[11px] text-red-200">
              ⚠ 检测到 {radar.conflicts.length} 个多 Agent 同仓库冲突
            </div>
          )}

          {radar.runs.length === 0 ? (
            <div className="h-36 flex flex-col items-center justify-center text-slate-500 text-center gap-1">
              <CheckCircle2 className="w-5 h-5 opacity-40" />
              <span>当前无运行中或未读完成对话</span>
              <span className="text-[10px]">无历史留存 · 阅后即焚</span>
            </div>
          ) : (
            radar.runs.map((r) => (
              <div
                key={r.id}
                className={`rounded-lg border px-2.5 py-1.5 ${
                  r.status === 'needs_attention'
                    ? 'bg-red-500/12 border-red-500/40'
                    : r.status === 'completed_unseen'
                      ? 'bg-emerald-500/10 border-emerald-500/35'
                      : 'bg-[#172030] border-[#293852]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {r.status === 'needs_attention' ? (
                      <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    ) : r.status === 'completed_unseen' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0" />
                    )}
                    <span className="font-semibold truncate">{r.title}</span>
                  </div>
                  {r.status === 'completed_unseen' && (
                    <button
                      onClick={() => void window.workbench.dismissRadarRun(r.id).then(setRadar)}
                      className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 cursor-pointer shrink-0"
                    >
                      已读
                    </button>
                  )}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5 flex items-center justify-between">
                  <span className="truncate">{r.phase || r.lastTool || r.status}</span>
                  <span className="font-mono-num uppercase">{r.agent}</span>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="px-2.5 py-2 border-t border-[#232f45] bg-[#121826] flex items-center justify-between gap-2">
          <button
            onClick={toggleAllDone}
            className={`flex-1 py-1 px-2 rounded-lg text-[11px] font-medium border flex items-center justify-center gap-1 cursor-pointer ${
              radar.focus.notifyWhenAllDone
                ? 'bg-amber-500/20 border-amber-500/60 text-amber-200'
                : 'bg-[#1b2436] border-[#2d3e5c] text-slate-300 hover:bg-[#233047]'
            }`}
          >
            <Bell className="w-3 h-3" />
            {radar.focus.notifyWhenAllDone ? '已开启：全跑完提醒' : '全部跑完提醒我'}
          </button>
          <button
            onClick={() => void window.workbench.windowControl('show-main')}
            className="py-1 px-2.5 rounded-lg text-[11px] bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 cursor-pointer"
          >
            主面板
          </button>
        </div>
      </div>
    </div>
  );
};
