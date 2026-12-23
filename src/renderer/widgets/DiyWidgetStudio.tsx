import React, { useEffect, useRef, useState } from 'react';
import {
  Blocks,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  buildDiyWidgetSandboxHtml,
  validateDiyWidgetManifest,
} from '../../shared/diy-widget-schema';
import type { DiyWidgetManifest, LoadedDiyWidget } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

const GEN_SESSION_KEY = 'diy-widget-generator';

/**
 * Sandboxed iframe host for a custom DIY widget loaded from `userdata/widgets/<id>/`.
 * Independently verifies `ev.source === iframe.contentWindow` and declared permissions
 * before responding to `self-tool:widget-request` SDK calls.
 */
export const DiyWidgetIframeHost: React.FC<{ widget: LoadedDiyWidget }> = ({ widget }) => {
  const { tasks, processes, radar, sshHosts, sendContextToAgy } = useWorkbenchStore();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    const onMessage = async (ev: MessageEvent) => {
      const targetWin = iframeRef.current?.contentWindow;
      if (!targetWin || ev.source !== targetWin) return;
      const msg = ev.data;
      if (
        !msg ||
        msg.type !== 'self-tool:widget-request' ||
        msg.widgetId !== widget.manifest.id ||
        typeof msg.requestId !== 'string'
      ) {
        return;
      }

      const perms = new Set(widget.manifest.permissions);
      const reply = (result: unknown, error?: string) => {
        targetWin.postMessage(
          {
            type: 'self-tool:widget-response',
            widgetId: widget.manifest.id,
            requestId: msg.requestId,
            result,
            error,
          },
          '*'
        );
      };

      switch (msg.action) {
        case 'notify': {
          if (!perms.has('notify')) return reply(null, '缺少 notify 权限');
          const p = msg.payload;
          const title =
            typeof p === 'object' && p && 'title' in p
              ? String((p as { title?: unknown }).title || widget.manifest.name)
              : widget.manifest.name;
          const body =
            typeof p === 'object' && p && 'body' in p
              ? String((p as { body?: unknown }).body || '')
              : String(p || '');
          await window.workbench.notifySimple(title, body);
          return reply({ ok: true });
        }
        case 'agy.ask': {
          if (!perms.has('agy.ask')) return reply(null, '缺少 agy.ask 权限');
          const prompt = String(msg.payload || '');
          sendContextToAgy(
            {
              kind: 'widget',
              label: `自定义组件: ${widget.manifest.name}`,
              content: prompt,
            },
            prompt
          );
          return reply({ ok: true });
        }
        case 'tasks.read':
          if (!perms.has('tasks.read')) return reply(null, '缺少 tasks.read 权限');
          return reply(
            tasks.map(({ id, title, status, priority, startDate, endDate, progress, project }) => ({
              id,
              title,
              status,
              priority,
              startDate,
              endDate,
              progress,
              project,
            }))
          );
        case 'processes.read':
          if (!perms.has('processes.read')) return reply(null, '缺少 processes.read 权限');
          return reply(
            processes.map(({ key, deviceName, provider, pid, name, category, memoryMb, elapsedSec }) => ({
              key,
              deviceName,
              provider,
              pid,
              name,
              category,
              memoryMb,
              elapsedSec,
            }))
          );
        case 'radar.read':
          if (!perms.has('radar.read')) return reply(null, '缺少 radar.read 权限');
          return reply({
            counts: radar.counts,
            focus: { enabled: radar.focus.enabled, notifyWhenAllDone: radar.focus.notifyWhenAllDone },
            runs: radar.runs.map(({ id, agent, project, status, startedAt, completedAt }) => ({
              id,
              agent,
              project,
              status,
              startedAt,
              completedAt,
            })),
          });
        case 'ssh.read':
          if (!perms.has('ssh.read')) return reply(null, '缺少 ssh.read 权限');
          return reply(
            sshHosts.map(({ id, alias, env, group, pinned }) => ({ id, alias, env, group, pinned }))
          );
        case 'clipboard.read':
          if (!perms.has('clipboard.read')) return reply(null, '缺少 clipboard.read 权限');
          return reply(await window.workbench.clipboardRead());
        default:
          return reply(null, `不支持或未授权的操作: ${String(msg.action)}`);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [widget, tasks, processes, radar, sshHosts, sendContextToAgy]);

  if (!widget.valid) {
    return (
      <div className="p-3 text-xs text-red-300 bg-red-500/10 rounded-lg border border-red-500/35">
        组件校验失败：{widget.error}
      </div>
    );
  }

  return (
    <iframe
      ref={iframeRef}
      title={widget.manifest.name}
      sandbox="allow-scripts"
      srcDoc={widget.htmlContent}
      className="w-full h-full border-0 rounded-lg bg-[#121722]"
    />
  );
};

function tryExtractWidgetPayload(
  rawText: string
): { manifest: DiyWidgetManifest; html: string } | null {
  const fenceMatch = rawText.match(/```json\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1] : rawText;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as {
      manifest?: unknown;
      html?: unknown;
    };
    if (!parsed || typeof parsed.html !== 'string') return null;
    const checked = validateDiyWidgetManifest(parsed.manifest);
    if (!checked.valid) return null;
    return { manifest: checked.manifest, html: parsed.html };
  } catch {
    return null;
  }
}

export const DiyWidgetStudio: React.FC = () => {
  const {
    diyWidgets,
    userdataDir,
    settings,
    agySessions,
    updateSettings,
    startAgySession,
    showToast,
  } = useWorkbenchStore();

  const [requirement, setRequirement] = useState('');
  const [previewPayload, setPreviewPayload] = useState<{
    manifest: DiyWidgetManifest;
    html: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const genSession = agySessions[GEN_SESSION_KEY];

  useEffect(() => {
    if (!genSession || genSession.running) return;
    const combined = genSession.events
      .map((e) => e.text || '')
      .filter(Boolean)
      .join('\n');
    if (!combined.trim()) return;
    const extracted = tryExtractWidgetPayload(combined);
    if (extracted) {
      setPreviewPayload(extracted);
      setErrorMsg(null);
    }
  }, [genSession]);

  const handleGenerate = async () => {
    if (!requirement.trim()) return;
    setErrorMsg(null);
    setPreviewPayload(null);
    const prompt = await window.workbench.buildAgyWidgetGenPrompt(requirement.trim());
    await startAgySession(GEN_SESSION_KEY, prompt, {
      mode: 'default',
      title: 'AGY DIY Widget 生成器',
    });
  };

  const handleInstallPreview = async () => {
    if (!previewPayload) return;
    const res = await window.workbench.installDiyWidget(
      previewPayload.manifest,
      previewPayload.html
    );
    if (!res.ok) {
      setErrorMsg(res.errors?.join('；') || '安装失败');
      return;
    }
    const widgetGridId = `diy:${previewPayload.manifest.id}`;
    if (settings && !settings.enabledWidgets.includes(widgetGridId)) {
      await updateSettings({
        enabledWidgets: [...settings.enabledWidgets, widgetGridId],
      });
    }
    setPreviewPayload(null);
    setRequirement('');
    showToast(`已热加载自定义组件「${previewPayload.manifest.name}」到画布！`);
  };

  const toggleWidgetOnGrid = async (widgetId: string) => {
    if (!settings) return;
    const gridId = `diy:${widgetId}`;
    const enabled = settings.enabledWidgets.includes(gridId)
      ? settings.enabledWidgets.filter((x) => x !== gridId)
      : [...settings.enabledWidgets, gridId];
    await updateSettings({ enabledWidgets: enabled });
  };

  return (
    <div className="h-full flex flex-col gap-2 text-xs">
      {/* AGY Generator Box */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2 space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="font-semibold flex items-center gap-1 text-amber-300">
            <Sparkles className="w-3.5 h-3.5" /> AGY 现场生成 DIY 组件
          </span>
          <button
            onClick={() => void window.workbench.openPathInExplorer(`${userdataDir}\\widgets`)}
            className="text-[10px] text-[var(--text-secondary)] hover:text-white flex items-center gap-0.5 cursor-pointer"
          >
            <FolderOpen className="w-3 h-3" /> widgets 目录
          </button>
        </div>

        <div className="flex gap-1.5">
          <input
            value={requirement}
            onChange={(e) => setRequirement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleGenerate();
            }}
            placeholder="例：做一个今日喝水+下班倒计时卡片..."
            className="flex-1 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-[11px] outline-none"
          />
          <button
            disabled={genSession?.running || !requirement.trim()}
            onClick={() => void handleGenerate()}
            className="px-2.5 py-1 rounded-lg bg-[var(--accent)] text-slate-950 font-semibold flex items-center gap-1 disabled:opacity-40 cursor-pointer shrink-0"
          >
            {genSession?.running ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Plus className="w-3 h-3" />
            )}
            生成
          </button>
        </div>

        {errorMsg && <div className="text-[11px] text-red-400">{errorMsg}</div>}

        {previewPayload && (
          <div className="rounded-lg border border-emerald-500/45 bg-emerald-500/10 p-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-emerald-200">
                预览就绪：{previewPayload.manifest.name}
              </span>
              <button
                onClick={() => void handleInstallPreview()}
                className="px-2 py-0.5 rounded bg-emerald-500 text-slate-950 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <CheckCircle2 className="w-3 h-3" /> 确认权限并热加载
              </button>
            </div>
            <div className="text-[10px] text-emerald-200/80">
              声明权限：{previewPayload.manifest.permissions.join(', ') || '无'}
            </div>
            <iframe
              title="preview"
              sandbox="allow-scripts"
              srcDoc={buildDiyWidgetSandboxHtml(previewPayload.html, 'preview', [])}
              className="w-full h-28 rounded border border-white/10 bg-[#121722]"
            />
          </div>
        )}
      </div>

      {/* Installed DIY widgets list */}
      <div className="flex-1 min-h-0 overflow-auto space-y-1.5 pr-0.5">
        {diyWidgets.length === 0 ? (
          <div className="h-20 flex flex-col items-center justify-center text-[var(--text-muted)] gap-1">
            <Blocks className="w-4 h-4 opacity-45" />
            <span>userdata/widgets 暂无自定义组件</span>
          </div>
        ) : (
          diyWidgets.map((w) => {
            const onGrid = settings?.enabledWidgets.includes(`diy:${w.manifest.id}`);
            return (
              <div
                key={w.manifest.id}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-semibold truncate flex items-center gap-1.5">
                    <span>{w.manifest.name}</span>
                    {!w.valid && (
                      <span className="text-[9px] px-1 rounded bg-red-500/20 text-red-300">
                        校验失败
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">
                    {w.valid ? w.manifest.description : w.error}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    disabled={!w.valid}
                    onClick={() => void toggleWidgetOnGrid(w.manifest.id)}
                    className={`px-2 py-0.5 rounded text-[10px] cursor-pointer disabled:opacity-40 ${
                      onGrid
                        ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                        : 'bg-white/10 hover:bg-white/15'
                    }`}
                  >
                    {onGrid ? '已在画布' : '放到画布'}
                  </button>
                  <button
                    title="移除组件"
                    onClick={() => void window.workbench.removeDiyWidget(w.manifest.id)}
                    className="p-1 text-red-400/70 hover:text-red-300 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
