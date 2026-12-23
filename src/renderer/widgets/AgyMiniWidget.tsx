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
import { AgyEventRow } from '../components/AgyCommandBar';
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
    <div className="h-full flex flex-col gap-2.5 overflow-auto text-sm text-[var(--text-primary)]">
      {/* Engine & Mode row */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex flex-wrap items-center gap-1">
          <button
            onClick={() => setEngine('agy')}
            aria-pressed={engine === 'agy'}
            title={cliStatus.installed ? 'AGY CLI 已就绪' : '未检测到 AGY CLI'}
            className={`px-2 py-1.5 rounded-lg text-sm font-semibold cursor-pointer ${
              engine === 'agy' ? 'pill-sky' : 'btn-ghost'
            }`}
          >
            AGY CLI {cliStatus.installed ? '●' : '○'}
          </button>
          <button
            onClick={() => setEngine('codex')}
            aria-pressed={engine === 'codex'}
            title={cliStatus.codexInstalled ? 'Codex CLI 已就绪' : '未检测到 Codex CLI'}
            className={`px-2 py-1.5 rounded-lg text-sm font-semibold cursor-pointer ${
              engine === 'codex' ? 'pill-violet' : 'btn-ghost'
            }`}
          >
            Codex (无痕) {cliStatus.codexInstalled ? '●' : '○'}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {engine === 'agy' && (
            <select
              aria-label="AGY 运行模式"
              value={mode}
              onChange={(e) => setMode(e.target.value as AgyMode)}
              className="input-field min-w-0 rounded-lg text-sm px-2.5 py-1.5"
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
            className="btn-ghost p-2 rounded-lg cursor-pointer"
          >
            <RotateCcw className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Attached context pills */}
      {agyAttachments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 max-h-24 overflow-auto shrink-0">
          {agyAttachments.map((a) => (
            <span
              key={a.id}
              className="max-w-full pl-2 pr-1 py-0.5 rounded-md pill-sky text-xs flex items-center gap-1"
            >
              <span className="truncate" title={a.label}>{a.label}</span>
              <button title={`移除${a.label}`} onClick={() => removeAgyAttachment(a.id)} className="btn-ghost rounded p-1 cursor-pointer">
                <X className="size-3.5" />
              </button>
            </span>
          ))}
          {totalRedacted > 0 && (
            <span className="text-xs text-[var(--pill-emerald-text)] flex items-center gap-0.5">
              <ShieldAlert className="size-3.5" /> 已脱敏 {totalRedacted} 处
            </span>
          )}
        </div>
      )}

      {/* Output area */}
      <div className="flex-1 min-h-24 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 space-y-2 select-text">
        {!session || session.events.length === 0 ? (
          <div className="min-h-full flex flex-col items-center justify-center text-[var(--text-secondary)] text-center gap-1">
            <Sparkles className="w-4 h-4 text-[var(--pill-amber-text)]" />
            <span>从便签 / 进程 / SSH / 剪贴板点 ✨ 可一键带入上下文</span>
            <span className="text-xs text-[var(--text-muted)]">也可按 {settings?.shortcuts.toggleCommandBar || 'Alt+Space'} 在桌面任意处呼出全局命令栏</span>
          </div>
        ) : (
          session.events.map((ev, i) => <AgyEventRow key={i} event={ev} />)
        )}
        {session?.running && (
          <div className="flex items-center gap-1.5 text-[var(--pill-amber-text)]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{engine.toUpperCase()} 执行中...</span>
          </div>
        )}
      </div>

      {/* Prompt input */}
      <div className="flex items-stretch gap-1.5">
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
          className="input-field min-w-0 rounded-lg text-sm flex-1 px-2.5 py-1.5"
        />
        {session?.running ? (
          <button
            onClick={() => void window.workbench.cancelAgentRun(activeKey)}
            title="停止执行"
            className="px-2.5 py-1.5 rounded-lg pill-red cursor-pointer"
          >
            <Square className="w-3.5 h-3.5" />
          </button>
        ) : (
          <button
            onClick={() => void handleRun()}
            title="运行指令"
            className="px-2.5 py-1.5 rounded-lg btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
