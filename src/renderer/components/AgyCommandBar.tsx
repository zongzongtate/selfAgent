import React, { useEffect, useRef, useState } from 'react';
import {
  Clipboard,
  Loader2,
  Play,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { buildAgyPromptWithAttachments, redactSecrets } from '../../shared/templates';
import type { AgyContextAttachment, AgyMode, AgyStreamEvent } from '../../shared/types';

const SESSION_KEY = 'global-command-bar';

export const AgyCommandBar: React.FC = () => {
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<AgyMode>('default');
  const [cwd, setCwd] = useState('.');
  const [project, setProject] = useState('self-tool');
  const [attachments, setAttachments] = useState<AgyContextAttachment[]>([]);
  const [events, setEvents] = useState<AgyStreamEvent[]>([]);
  const [running, setRunning] = useState(false);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [cliInstalled, setCliInstalled] = useState(true);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void window.workbench.bootstrap().then((data) => {
      setCwd(data.settings.activeProjectDir);
      setProject(data.settings.activeProject);
      setMode(data.settings.agyDefaultMode);
      setCliInstalled(data.cliStatus.installed);
    });

    const unsubStream = window.workbench.onAgyStream((ev) => {
      if (ev.sessionKey !== SESSION_KEY) return;
      if (ev.conversationId) setConversationId(ev.conversationId);
      setEvents((prev) => [...prev.slice(-80), ev]);
      if (ev.type === 'result' || ev.type === 'error') {
        setRunning(false);
      }
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void window.workbench.windowControl('toggle-command');
      }
    };
    window.addEventListener('keydown', onKey);
    inputRef.current?.focus();

    return () => {
      unsubStream();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const attachClipboard = async () => {
    const raw = await window.workbench.clipboardRead();
    if (!raw.trim()) return;
    const cleaned = redactSecrets(raw);
    setAttachments((prev) => [
      ...prev.slice(-4),
      {
        id: `clip-${Date.now()}`,
        kind: 'snippet',
        label: '当前剪贴板',
        content: cleaned.redacted.slice(0, 4000),
        redactedCount: cleaned.count,
      },
    ]);
  };

  const runPrompt = async (customPrompt?: string) => {
    const text = (customPrompt ?? prompt).trim();
    if (!text) return;
    setRunning(true);
    setEvents([]);
    const finalPrompt = buildAgyPromptWithAttachments(text, attachments);
    const res = await window.workbench.startAgyRun({
      sessionKey: SESSION_KEY,
      prompt: finalPrompt,
      cwd,
      mode,
      conversationId,
      title: `AGY 命令栏 · ${project}`,
    });
    if (!res.ok) {
      setRunning(false);
    }
  };

  const cancel = async () => {
    await window.workbench.cancelAgentRun(SESSION_KEY);
    setRunning(false);
  };

  const totalRedacted = attachments.reduce((sum, a) => sum + (a.redactedCount || 0), 0);

  return (
    <div className="w-full h-full p-2 select-none">
      <div className="w-full h-full rounded-2xl border border-[#364a6e] bg-[#0e131d]/98 shadow-2xl flex flex-col overflow-hidden text-slate-100">
        {/* Header */}
        <div className="drag-region px-4 py-2.5 border-b border-[#232f45] bg-[#141c2b] flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-400" />
            <span className="font-semibold tracking-wide">AGY 全局命令栏</span>
            <span className="font-mono-num text-[11px] px-2 py-0.5 rounded bg-black/30 text-slate-300">
              {project}
            </span>
            {conversationId && (
              <span className="font-mono-num text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300">
                会话续接中
              </span>
            )}
          </div>
          <div className="no-drag flex items-center gap-2">
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as AgyMode)}
              className="bg-[#0e1420] border border-[#2d3d5c] rounded-lg px-2 py-0.5 text-[11px] text-slate-200 outline-none"
            >
              <option value="default">Default</option>
              <option value="plan">Plan</option>
              <option value="accept-edits">Accept Edits</option>
              <option value="auto">Auto</option>
            </select>
            <button
              onClick={() => void window.workbench.windowControl('toggle-command')}
              className="p-1 rounded hover:bg-white/10 text-slate-400 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Input bar */}
        <div className="p-3 border-b border-[#232f45] space-y-2">
          {!cliInstalled && (
            <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-200">
              未检测到 `agy` CLI，请在主工作台设置中检查路径或执行官方安装脚本。
            </div>
          )}
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void runPrompt();
                }
              }}
              placeholder="输入指令直连 AGY CLI（回车执行，Esc 隐藏）..."
              className="flex-1 bg-[#141c2b] border border-[#2d3d5c] focus:border-amber-400 rounded-xl px-3.5 py-2.5 text-sm outline-none text-white placeholder:text-slate-500"
            />
            {running ? (
              <button
                onClick={cancel}
                className="px-3.5 py-2.5 rounded-xl bg-red-500/20 border border-red-500/50 text-red-200 hover:bg-red-500/30 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                停止
              </button>
            ) : (
              <button
                onClick={() => void runPrompt()}
                className="px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                运行
              </button>
            )}
          </div>

          {/* Attachments + Quick chips */}
          <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                onClick={attachClipboard}
                className="px-2 py-1 rounded-lg bg-[#182234] hover:bg-[#22304a] border border-[#2d3d5c] text-slate-300 flex items-center gap-1 cursor-pointer"
              >
                <Clipboard className="w-3 h-3 text-amber-400" />
                附加剪贴板
              </button>
              {attachments.map((a) => (
                <span
                  key={a.id}
                  className="px-2 py-1 rounded-lg bg-sky-500/15 border border-sky-500/40 text-sky-200 flex items-center gap-1"
                >
                  {a.label}
                  <button
                    onClick={() => setAttachments((p) => p.filter((x) => x.id !== a.id))}
                    className="hover:text-white cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              {totalRedacted > 0 && (
                <span className="text-emerald-400 flex items-center gap-1">
                  <ShieldAlert className="w-3 h-3" />
                  已自动脱敏 {totalRedacted} 处敏感信息
                </span>
              )}
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={() => void runPrompt('分析附加内容中的报错根因，并给出最小修复方案。')}
                className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-slate-300 cursor-pointer"
              >
                诊断报错
              </button>
              <button
                onClick={() => {
                  setConversationId(undefined);
                  setEvents([]);
                }}
                className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-slate-400 cursor-pointer"
              >
                新会话
              </button>
            </div>
          </div>
        </div>

        {/* Structured Stream Output */}
        <div className="flex-1 overflow-auto p-3 space-y-2 text-xs font-mono-num bg-[#0b0f17] select-text">
          {events.length === 0 && !running && (
            <div className="h-full flex flex-col items-center justify-center text-slate-500 gap-1.5">
              <Terminal className="w-5 h-5 opacity-50" />
              <span>通过 --output-format stream-json 结构化直连 AGY CLI</span>
              <span className="text-[11px] opacity-75">
                会话状态实时同步至 AI 雷达 · 本工具不持久保存聊天正文
              </span>
            </div>
          )}
          {running && (
            <div className="flex items-center gap-2 text-amber-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>AGY 正在执行中...</span>
            </div>
          )}
          {events.map((ev, idx) => (
            <div
              key={idx}
              className={`rounded-lg px-2.5 py-1.5 border ${
                ev.type === 'error' || ev.status === 'ERROR'
                  ? 'bg-red-500/12 border-red-500/40 text-red-200'
                  : ev.type === 'tool_call'
                    ? 'bg-sky-500/10 border-sky-500/30 text-sky-200'
                    : ev.type === 'result'
                      ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                      : 'bg-[#121927] border-[#222e45] text-slate-200'
              }`}
            >
              <div className="flex items-center justify-between text-[10px] opacity-70 mb-0.5">
                <span className="uppercase">{ev.type}{ev.toolName ? ` · ${ev.toolName}` : ''}</span>
                {ev.status && <span>{ev.status}</span>}
              </div>
              {ev.text && <div className="whitespace-pre-wrap break-words leading-relaxed">{ev.text}</div>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
