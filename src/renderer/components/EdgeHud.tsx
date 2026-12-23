import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bell,
  Check,
  CheckCircle2,
  Clipboard,
  Copy,
  GripHorizontal,
  Maximize2,
  Search,
  Server,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { extractTemplateVars } from '../../shared/templates';
import type {
  ClipboardSnippet,
  RadarSnapshot,
  SshEnvTag,
  SshHostProfile,
} from '../../shared/types';

type HudTab = 'radar' | 'ssh' | 'clipboard';

const ENV_BADGE: Record<SshEnvTag, string> = {
  DEV: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  TEST: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  PROD: 'bg-red-500/20 text-red-300 border-red-500/50',
};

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
      setRadar(data.radar);
      setSshHosts(data.sshHosts);
      setSnippets(data.snippets);
      setActiveProject(data.settings.activeProject);
      setActiveProjectDir(data.settings.activeProjectDir);
    });
    const unsubRadar = window.workbench.onRadarUpdated(setRadar);
    const unsubData = window.workbench.onHudDataUpdated((payload) => {
      setSshHosts(payload.sshHosts);
      setSnippets(payload.snippets);
    });
    return () => {
      unsubRadar();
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

  // -------------------------------------------------------------------------
  // Collapsed Draggable Mini Card
  // -------------------------------------------------------------------------
  if (!expanded) {
    return (
      <div className="w-full h-full p-1.5 select-none">
        <div
          className={`w-full h-full rounded-2xl border backdrop-blur-xl flex flex-col justify-between shadow-2xl overflow-hidden transition-colors ${
            radar.counts.needsAttention > 0 || radar.conflicts.length > 0
              ? 'bg-[#1d1015]/95 border-red-500/70'
              : radar.counts.running > 0
                ? 'bg-[#101724]/95 border-amber-500/60'
                : 'bg-[#0e141f]/92 border-[#2d3e5e]/90'
          }`}
        >
          {/* Draggable top grip */}
          <div
            title="按住这里可自由拖动悬浮窗"
            className="drag-region px-2.5 py-1.5 bg-white/5 border-b border-white/10 flex items-center justify-between text-[10px] text-slate-300 cursor-move"
          >
            <span className="flex items-center gap-1 font-semibold">
              <GripHorizontal className="w-3.5 h-3.5 text-amber-400" />
              随身窗
            </span>
            <span
              className={`w-2 h-2 rounded-full ${
                radar.counts.needsAttention > 0
                  ? 'bg-red-500 animate-pulse'
                  : radar.counts.running > 0
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-slate-500'
              }`}
            />
          </div>

          {/* Clickable live numbers */}
          <div
            onClick={() => openExpanded('radar')}
            className="no-drag px-2.5 py-1 space-y-0.5 text-[11px] font-mono-num cursor-pointer hover:bg-white/5"
          >
            <div className="flex items-center justify-between">
              <span className="text-slate-400">AI 运行</span>
              <span className="font-bold text-emerald-400">{radar.counts.running}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">待确认</span>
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

          {/* 3 Instant Shortcut Buttons: Radar / SSH / Clipboard */}
          <div className="no-drag grid grid-cols-3 border-t border-white/10 bg-black/25 text-[10px]">
            <button
              onClick={() => openExpanded('radar')}
              title="展开 AI 实时雷达"
              className="py-1.5 flex flex-col items-center justify-center gap-0.5 text-amber-300 hover:bg-white/10 cursor-pointer"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>雷达</span>
            </button>
            <button
              onClick={() => openExpanded('ssh')}
              title="快捷连 SSH"
              className="py-1.5 flex flex-col items-center justify-center gap-0.5 text-sky-300 hover:bg-white/10 border-x border-white/10 cursor-pointer"
            >
              <Server className="w-3.5 h-3.5" />
              <span>SSH</span>
            </button>
            <button
              onClick={() => openExpanded('clipboard')}
              title="一键复制常用剪贴板"
              className="py-1.5 flex flex-col items-center justify-center gap-0.5 text-emerald-300 hover:bg-white/10 cursor-pointer"
            >
              <Clipboard className="w-3.5 h-3.5" />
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
      <div className="w-full h-full rounded-2xl border border-[#3a4f75] bg-[#0e141f]/97 backdrop-blur-xl shadow-2xl flex flex-col overflow-hidden text-xs text-slate-100">
        {/* Draggable Top Header */}
        <div className="drag-region px-3 py-2 border-b border-[#25334d] bg-[#151e2e] flex items-center justify-between cursor-move">
          <div className="flex items-center gap-1.5 font-semibold text-sm">
            <GripHorizontal className="w-4 h-4 text-amber-400" />
            <span>随身工具浮窗</span>
          </div>
          <div className="no-drag flex items-center gap-1">
            <button
              title="呼出 AGY 命令栏"
              onClick={() => void window.workbench.windowControl('toggle-command')}
              className="p-1.5 rounded-lg hover:bg-white/10 text-sky-400 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
            <button
              title="打开主工作台"
              onClick={() => void window.workbench.windowControl('show-main')}
              className="p-1.5 rounded-lg hover:bg-white/10 text-slate-200 cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              title="收起成小浮标"
              onClick={collapse}
              className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Big Friendly 3-Tab Switcher */}
        <div className="no-drag grid grid-cols-3 gap-1 p-2 bg-[#111826] border-b border-[#232f45]">
          <button
            onClick={() => setTab('radar')}
            className={`py-1.5 px-2 rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              tab === 'radar'
                ? 'bg-amber-500 text-slate-950'
                : 'bg-[#1a2335] text-slate-300 hover:bg-[#222f46]'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            雷达 ({radar.counts.total})
          </button>
          <button
            onClick={() => setTab('ssh')}
            className={`py-1.5 px-2 rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              tab === 'ssh'
                ? 'bg-sky-400 text-slate-950'
                : 'bg-[#1a2335] text-slate-300 hover:bg-[#222f46]'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            SSH ({sshHosts.length})
          </button>
          <button
            onClick={() => setTab('clipboard')}
            className={`py-1.5 px-2 rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              tab === 'clipboard'
                ? 'bg-emerald-400 text-slate-950'
                : 'bg-[#1a2335] text-slate-300 hover:bg-[#222f46]'
            }`}
          >
            <Clipboard className="w-3.5 h-3.5" />
            剪贴板 ({snippets.length})
          </button>
        </div>

        {hudNotice && (
          <div className="px-3 py-1.5 bg-emerald-500/20 border-b border-emerald-500/40 text-emerald-200 text-[11px] font-medium">
            ✓ {hudNotice}
          </div>
        )}

        {/* Tab Body */}
        <div className="no-drag flex-1 min-h-0 overflow-auto p-2.5 space-y-2">
          {tab === 'radar' && (
            <>
              {radar.conflicts.length > 0 && (
                <div className="rounded-xl bg-red-500/15 border border-red-500/45 px-2.5 py-2 text-[11px] text-red-200">
                  ⚠ 有 {radar.conflicts.length} 个项目正在被两个 AI 同时修改，请注意！
                </div>
              )}

              {radar.runs.length === 0 ? (
                <div className="h-44 flex flex-col items-center justify-center text-slate-400 text-center gap-1.5">
                  <CheckCircle2 className="w-6 h-6 opacity-45 text-emerald-400" />
                  <span className="font-medium">当前没有 AI 在运行</span>
                  <span className="text-[11px] text-slate-500">
                    只显示正在跑和刚完成的任务，不留历史
                  </span>
                </div>
              ) : (
                radar.runs.map((r) => (
                  <div
                    key={r.id}
                    className={`rounded-xl border px-3 py-2 ${
                      r.status === 'needs_attention'
                        ? 'bg-red-500/14 border-red-500/45'
                        : r.status === 'completed_unseen'
                          ? 'bg-emerald-500/12 border-emerald-500/40'
                          : 'bg-[#172133] border-[#2b3c59]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {r.status === 'needs_attention' ? (
                          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                        ) : r.status === 'completed_unseen' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        ) : (
                          <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
                        )}
                        <span className="font-semibold truncate">{r.title}</span>
                      </div>
                      {r.status === 'completed_unseen' && (
                        <button
                          onClick={() => void window.workbench.dismissRadarRun(r.id).then(setRadar)}
                          className="text-[11px] px-2 py-0.5 rounded-lg bg-emerald-500 text-slate-950 font-semibold cursor-pointer shrink-0"
                        >
                          知道了
                        </button>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 flex items-center justify-between">
                      <span className="truncate">{r.phase || r.lastTool || r.status}</span>
                      <span className="font-mono-num uppercase text-[10px]">{r.agent}</span>
                    </div>
                  </div>
                ))
              )}
            </>
          )}

          {tab === 'ssh' && (
            <>
              {sortedHosts.length === 0 ? (
                <div className="h-44 flex flex-col items-center justify-center text-slate-400 gap-2 text-center">
                  <Server className="w-6 h-6 opacity-45 text-sky-400" />
                  <span>还没有添加 SSH 服务器</span>
                  <button
                    onClick={() => void window.workbench.windowControl('show-main')}
                    className="px-3 py-1.5 rounded-xl bg-sky-400 text-slate-950 font-semibold cursor-pointer"
                  >
                    去主面板添加
                  </button>
                </div>
              ) : (
                sortedHosts.map((h) => (
                  <div
                    key={h.id}
                    className="rounded-xl border border-[#2a3b58] bg-[#162031] p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${ENV_BADGE[h.env]}`}
                          >
                            {h.env === 'PROD' ? '线上' : h.env === 'TEST' ? '测试' : '开发'}
                          </span>
                          <span className="font-semibold truncate">{h.alias}</span>
                        </div>
                        <div className="text-[10px] font-mono-num text-slate-400 truncate mt-0.5">
                          {h.user ? `${h.user}@` : ''}
                          {h.hostName}:{h.port || 22}
                        </div>
                      </div>
                      <button
                        onClick={() => void handleSshConnect(h)}
                        className="px-2.5 py-1.5 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold flex items-center gap-1 cursor-pointer shrink-0"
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
                            className="px-2 py-1 rounded-lg bg-black/30 hover:bg-white/10 border border-white/10 text-[11px] cursor-pointer"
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
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={clipSearch}
                  onChange={(e) => setClipSearch(e.target.value)}
                  placeholder="快速搜一下要复制的内容..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-[#162031] border border-[#2b3c59] text-xs outline-none focus:border-emerald-400"
                />
              </div>

              {filteredSnippets.length === 0 ? (
                <div className="h-36 flex flex-col items-center justify-center text-slate-400 gap-1">
                  <Clipboard className="w-5 h-5 opacity-45" />
                  <span>没有找到匹配的片段</span>
                </div>
              ) : (
                filteredSnippets.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => void handleQuickCopy(s)}
                    className={`w-full text-left rounded-xl border p-2.5 transition-all cursor-pointer flex items-center justify-between gap-2 ${
                      copiedId === s.id
                        ? 'bg-emerald-500/20 border-emerald-400'
                        : 'bg-[#162031] border-[#2a3b58] hover:border-emerald-400/60 hover:bg-[#1c283d]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-100 truncate">{s.title}</div>
                      <div className="font-mono-num text-[10px] text-slate-400 truncate mt-0.5">
                        {s.content}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-1 rounded-lg text-[11px] font-bold shrink-0 flex items-center gap-1 ${
                        copiedId === s.id
                          ? 'bg-emerald-400 text-slate-950'
                          : 'bg-emerald-500/18 text-emerald-200'
                      }`}
                    >
                      {copiedId === s.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedId === s.id ? '已复制' : '复制'}
                    </span>
                  </button>
                ))
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="no-drag px-2.5 py-2 border-t border-[#232f45] bg-[#111826] flex items-center justify-between gap-2">
          <button
            onClick={toggleAllDone}
            className={`flex-1 py-1.5 px-2.5 rounded-xl text-[11px] font-semibold border flex items-center justify-center gap-1 cursor-pointer ${
              radar.focus.notifyWhenAllDone
                ? 'bg-amber-500/20 border-amber-500/60 text-amber-200'
                : 'bg-[#1a2335] border-[#2d3e5c] text-slate-300 hover:bg-[#222f46]'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            {radar.focus.notifyWhenAllDone ? '已开启：全跑完叫我' : '全部 AI 跑完叫我'}
          </button>
          <button
            onClick={() => void window.workbench.windowControl('show-main')}
            className="py-1.5 px-3 rounded-xl text-[11px] bg-amber-500 text-slate-950 font-bold hover:bg-amber-400 cursor-pointer"
          >
            打开主面板
          </button>
        </div>
      </div>
    </div>
  );
};
