import React, { useEffect, useRef, useState } from 'react';
import {
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { buildAgyPromptWithAttachments } from '../../shared/templates';
import type { AgyMode } from '../../shared/types';
import { useWorkbenchStore, workbenchBus } from '../store/workbenchStore';

const AGY_SESSION_KEY = 'docked-agy-mini:agy';
const CODEX_SESSION_KEY = 'docked-agy-mini:codex';

export const AgyMiniWidget: React.FC = () => {
  const {
    settings,
    cliStatus,
    agyAttachments,
    agyPromptDraft,
    agySessions,
    setAgyPromptDraft,
    removeAgyAttachment,
    clearAgyAttachments,
    startAgySession,
    clearAgySession,
  } = useWorkbenchStore();

  const [mode, setMode] = useState<AgyMode>(settings?.agyDefaultMode || 'default');
  const [engine, setEngine] = useState<'agy' | 'codex'>('agy');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const activeKey = engine === 'codex' ? CODEX_SESSION_KEY : AGY_SESSION_KEY;
  const session = agySessions[activeKey];

  useEffect(() => {
    return workbenchBus.on('agy:focus-mini', () => {
      inputRef.current?.focus();
    });
  }, []);

  const handleRun = async () => {
    const text = agyPromptDraft.trim();
    if (!text) return;
    const promptWithCtx = buildAgyPromptWithAttachments(text, agyAttachments);

    if (engine === 'codex') {
      await window.workbench.startCodexRun({
        sessionKey: CODEX_SESSION_KEY,
        prompt: promptWithCtx,
        cwd: settings?.activeProjectDir || '.',
        title: `Codex 快捷 · ${settings?.activeProject || 'self-tool'}`,
      });
    } else {
      await startAgySession(AGY_SESSION_KEY, promptWithCtx, {
        mode,
        title: `AGY 助手 · ${settings?.activeProject || 'self-tool'}`,
      });
    }
    setAgyPromptDraft('');
  };

  const totalRedacted = agyAttachments.reduce((sum, a) => sum + (a.redactedCount || 0), 0);

  return (
    <div className="h-full flex flex-col gap-2 text-xs">
      {/* Engine & Mode row */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1">
          <button
            onClick={() => setEngine('agy')}
            className={`px-2 py-0.5 rounded-md text-[11px] cursor-pointer ${
              engine === 'agy'
                ? 'bg-sky-500/25 text-sky-200 border border-sky-500/50 font-semibold'
                : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
            }`}
          >
            AGY CLI {cliStatus.installed ? '●' : '○'}
          </button>
          <button
            onClick={() => setEngine('codex')}
            className={`px-2 py-0.5 rounded-md text-[11px] cursor-pointer ${
              engine === 'codex'
                ? 'bg-violet-500/25 text-violet-200 border border-violet-500/50 font-semibold'
                : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
            }`}
          >
            Codex (无痕) {cliStatus.codexInstalled ? '●' : '○'}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {engine === 'agy' && (
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as AgyMode)}
              className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-1.5 py-0.5 text-[11px]"
            >
              <option value="default">Default</option>
              <option value="plan">Plan</option>
              <option value="accept-edits">Accept Edits</option>
              <option value="auto">Auto</option>
            </select>
          )}
          <button
            title="重置当前临时会话"
            onClick={() => {
              clearAgySession(activeKey);
              clearAgyAttachments();
            }}
            className="p-1 rounded bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Attached context pills */}
      {agyAttachments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {agyAttachments.map((a) => (
            <span
              key={a.id}
              className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/35 text-sky-200 text-[10px] flex items-center gap-1"
            >
              {a.label}
              <button onClick={() => removeAgyAttachment(a.id)} className="cursor-pointer">
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          ))}
          {totalRedacted > 0 && (
            <span className="text-[10px] text-emerald-400 flex items-center gap-0.5">
              <ShieldAlert className="w-3 h-3" /> 已脱敏 {totalRedacted} 处
            </span>
          )}
        </div>
      )}

      {/* Output area */}
      <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 space-y-1.5 font-mono-num text-[11px] select-text">
        {!session || session.events.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-[var(--text-muted)] text-center gap-1">
            <Sparkles className="w-4 h-4 text-amber-400 opacity-60" />
            <span>从便签 / 进程 / SSH / 剪贴板点 ✨ 可一键带入上下文</span>
            <span className="text-[10px]">也可按 Alt+Space 在桌面任意处呼出全局命令栏</span>
          </div>
        ) : (
          session.events.map((ev, i) => (
            <div
              key={i}
              className={`rounded-lg px-2 py-1 border ${
                ev.type === 'error' || ev.status === 'ERROR'
                  ? 'bg-red-500/10 border-red-500/35 text-red-200'
                  : ev.type === 'tool_call'
                    ? 'bg-sky-500/10 border-sky-500/30 text-sky-200'
                    : ev.type === 'result'
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-primary)]'
              }`}
            >
              <div className="text-[9px] uppercase opacity-65">
                {ev.type}
                {ev.toolName ? ` · ${ev.toolName}` : ''}
                {ev.status ? ` [${ev.status}]` : ''}
              </div>
              {ev.text && <div className="whitespace-pre-wrap break-words">{ev.text}</div>}
            </div>
          ))
        )}
        {session?.running && (
          <div className="flex items-center gap-1.5 text-amber-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{engine.toUpperCase()} 执行中...</span>
          </div>
        )}
      </div>

      {/* Prompt input */}
      <div className="flex items-center gap-1.5">
        <input
          ref={inputRef}
          value={agyPromptDraft}
          onChange={(e) => setAgyPromptDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleRun();
            }
          }}
          placeholder={`向 ${engine.toUpperCase()} 下达指令（自动注入选中上下文）...`}
          className="flex-1 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] focus:border-[var(--accent)] rounded-lg px-2.5 py-1.5 outline-none"
        />
        {session?.running ? (
          <button
            onClick={() => void window.workbench.cancelAgentRun(activeKey)}
            className="px-2.5 py-1.5 rounded-lg bg-red-500/20 border border-red-500/40 text-red-200 cursor-pointer"
          >
            <Square className="w-3.5 h-3.5" />
          </button>
        ) : (
          <button
            onClick={() => void handleRun()}
            className="px-2.5 py-1.5 rounded-lg bg-[var(--accent)] text-slate-950 font-semibold cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
