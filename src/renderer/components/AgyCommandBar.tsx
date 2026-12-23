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
import type { AgyContextAttachment, AgyMode, AgyStreamEvent, ThemeTokens } from '../../shared/types';

const SESSION_KEY = 'global-command-bar';

function applyTheme(theme: ThemeTokens | undefined, fontScale = 'normal') {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(theme?.vars ?? {})) {
    root.style.setProperty(key, value);
  }
  root.dataset.fontScale = fontScale;
}

export const AgyEventRow: React.FC<{ event: AgyStreamEvent }> = ({ event }) => {
  const badge = event.type === 'error' || event.status === 'ERROR'
    ? 'pill-red'
    : event.type === 'tool_call'
      ? 'pill-sky'
      : event.type === 'result'
        ? 'pill-emerald'
        : 'pill-neutral';
  return (
    <div className="surface-card rounded-lg px-2.5 py-2 font-mono-num text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-semibold">
        <span className={`${badge} rounded px-1.5 py-0.5 uppercase`}>
          {event.type}{event.toolName ? ` · ${event.toolName}` : ''}
        </span>
        {event.status && <span className="text-[var(--text-secondary)]">{event.status}</span>}
      </div>
      {event.text && (
        <div className="mt-1 whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">
          {event.text}
        </div>
      )}
    </div>
  );
};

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
      const theme = data.themes.find((t) => t.id === data.settings.themeId) ?? data.themes[0];
      applyTheme(theme, data.settings.fontScale);
      setCwd(data.settings.activeProjectDir);
      setProject(data.settings.activeProject);
      setMode(data.settings.agyDefaultMode);
      setCliInstalled(data.cliStatus.installed);
    });

    const unsubTheme = window.workbench.onThemeUpdated(({ theme, fontScale }) =>
      applyTheme(theme, fontScale)
    );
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
      unsubTheme();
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
      <div className="w-full h-full rounded-2xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl flex flex-col overflow-auto text-sm text-[var(--text-primary)]">
        {/* Header */}
        <div className="drag-region px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--pill-amber-text)]" />
            <span className="text-base font-bold shrink-0">AGY 全局命令栏</span>
            <span title={project} className="pill-neutral font-mono-num truncate text-xs px-2 py-0.5 rounded">
              {project}
            </span>
            {conversationId && (
              <span className="shrink-0 text-xs px-1.5 py-0.5 rounded pill-sky">
                会话续接中
              </span>
            )}
          </div>
          <div className="no-drag shrink-0 flex items-center gap-2">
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
            <button
              onClick={() => void window.workbench.windowControl('toggle-command')}
              title="隐藏命令栏"
              className="btn-ghost p-1.5 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Input bar */}
        <div className="p-3 border-b border-[var(--border-subtle)] space-y-2">
          {!cliInstalled && (
            <div className="px-2.5 py-1.5 rounded-lg pill-amber">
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
              className="input-field min-w-0 rounded-lg text-sm flex-1 px-2.5 py-2.5"
            />
            {running ? (
              <button
                onClick={cancel}
                className="px-3.5 py-2.5 rounded-xl pill-red flex items-center gap-1.5 text-sm font-semibold cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                停止
              </button>
            ) : (
              <button
                onClick={() => void runPrompt()}
                className="px-3.5 py-2.5 rounded-xl btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 flex items-center gap-1.5 text-sm font-semibold cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                运行
              </button>
            )}
          </div>

          {/* Attachments + Quick chips */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                onClick={attachClipboard}
                className="px-2 py-1 rounded-lg btn-secondary flex items-center gap-1 cursor-pointer"
              >
                <Clipboard className="size-3.5 text-[var(--pill-amber-text)]" />
                附加剪贴板
              </button>
              {attachments.map((a) => (
                <span
                  key={a.id}
                  className="pl-2 pr-1 py-0.5 rounded-lg pill-sky text-xs flex items-center gap-1"
                >
                  {a.label}
                  <button
                    onClick={() => setAttachments((p) => p.filter((x) => x.id !== a.id))}
                    title={`移除${a.label}`}
                    className="btn-ghost rounded p-1 cursor-pointer"
                  >
                    <X className="size-3.5" />
                  </button>
                </span>
              ))}
              {totalRedacted > 0 && (
                <span className="pill-emerald rounded-lg px-2 py-1 text-xs flex items-center gap-1">
                  <ShieldAlert className="size-3.5" />
                  已自动脱敏 {totalRedacted} 处敏感信息
                </span>
              )}
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={() => void runPrompt('分析附加内容中的报错根因，并给出最小修复方案。')}
                className="px-2 py-0.5 rounded btn-ghost cursor-pointer"
              >
                诊断报错
              </button>
              <button
                onClick={() => {
                  setConversationId(undefined);
                  setEvents([]);
                }}
                className="px-2 py-0.5 rounded btn-ghost cursor-pointer"
              >
                新会话
              </button>
            </div>
          </div>
        </div>

        {/* Structured Stream Output */}
        <div className="flex-1 min-h-24 overflow-auto p-3 space-y-2 bg-[var(--bg-canvas)] select-text">
          {events.length === 0 && !running && (
            <div className="min-h-full flex flex-col items-center justify-center text-center text-[var(--text-secondary)] gap-1.5">
              <Terminal className="w-5 h-5" />
              <span>通过 --output-format stream-json 结构化直连 AGY CLI</span>
              <span className="text-xs text-[var(--text-muted)]">
                会话状态实时同步至 AI 雷达 · 本工具不持久保存聊天正文
              </span>
            </div>
          )}
          {running && (
            <div className="flex items-center gap-2 text-[var(--pill-amber-text)]">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>AGY 正在执行中...</span>
            </div>
          )}
          {events.map((ev, idx) => <AgyEventRow key={idx} event={ev} />)}
        </div>
      </div>
    </div>
  );
};
