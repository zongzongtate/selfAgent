import React, { useState } from 'react';
import {
  CheckCircle2,
  FolderOpen,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Terminal,
  X,
} from 'lucide-react';
import { useWorkbenchStore } from '../store/workbenchStore';

export const SettingsModal: React.FC = () => {
  const {
    settingsModalOpen,
    setSettingsModalOpen,
    settings,
    themes,
    userdataDir,
    cliStatus,
    hookStatus,
    updateSettings,
    installHooks,
    uninstallHooks,
    refreshHookStatus,
    refreshCliStatus,
    showToast,
  } = useWorkbenchStore();

  const [smokeLog, setSmokeLog] = useState<string>('');
  const [testing, setTesting] = useState(false);

  if (!settingsModalOpen || !settings) return null;

  const runP0Smoke = async () => {
    setTesting(true);
    const r1 = await window.workbench.runHookSmokeTest('codex', 'UserPromptSubmit');
    const r2 = await window.workbench.runHookSmokeTest('agy', 'PreToolUse');
    const r3 = await window.workbench.runHookSmokeTest('codex', 'Stop');
    await refreshHookStatus();
    setSmokeLog(
      [
        `[Codex UserPromptSubmit] exit=${r1.exitCode} stdout=${r1.stdout} (${r1.durationMs}ms)`,
        `[AGY PreToolUse] exit=${r2.exitCode} stdout=${r2.stdout} (${r2.durationMs}ms)`,
        `[Codex Stop] exit=${r3.exitCode} stdout=${r3.stdout} (${r3.durationMs}ms)`,
      ].join('\n')
    );
    setTesting(false);
    showToast('P0 Hook 转发链路自检完成，请看 AI 雷达实时状态！');
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[86vh] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl flex flex-col overflow-hidden text-xs">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Sliders className="w-4 h-4 text-[var(--accent)]" />
            <span>DIY 工作台设置 · Hooks 与 CLI 联调</span>
          </div>
          <button
            onClick={() => setSettingsModalOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-4 space-y-5">
          {/* Section 1: CLI Status */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm flex items-center gap-1.5">
                <Terminal className="w-4 h-4 text-sky-400" />
                AGY CLI & Codex CLI 状态
              </h3>
              <button
                onClick={() => void refreshCliStatus()}
                className="px-2 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" /> 重新检测
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">AGY CLI</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      cliStatus.installed
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {cliStatus.installed ? `已就绪 ${cliStatus.version || ''}` : '未检测到'}
                  </span>
                </div>
                <input
                  value={settings.agyCliPath}
                  onChange={(e) => void updateSettings({ agyCliPath: e.target.value })}
                  className="w-full font-mono-num text-[11px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5"
                />
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">Codex CLI</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      cliStatus.codexInstalled
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {cliStatus.codexInstalled ? `已就绪 ${cliStatus.codexVersion || ''}` : '未检测到'}
                  </span>
                </div>
                <input
                  value={settings.codexCliPath}
                  onChange={(e) => void updateSettings({ codexCliPath: e.target.value })}
                  className="w-full font-mono-num text-[11px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5"
                />
              </div>
            </div>
          </section>

          {/* Section 2: Hooks P0 */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm flex items-center gap-1.5">
                <Plug className="w-4 h-4 text-amber-400" />
                Codex & AGY 官方 Hooks 实时雷达通道
              </h3>
              <button
                disabled={testing}
                onClick={runP0Smoke}
                className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 cursor-pointer disabled:opacity-50"
              >
                {testing ? '自检中...' : '运行 P0 链路自检'}
              </button>
            </div>

            {hookStatus && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 space-y-2">
                <div className="grid grid-cols-2 gap-2 font-mono-num text-[11px]">
                  <div>Named Pipe：{hookStatus.pipeListening ? '🟢 监听中' : '🔴 未监听'}</div>
                  <div>累计收到事件：{hookStatus.eventsReceived}</div>
                  <div>Codex Hooks：{hookStatus.codexInstalled ? '🟢 已接入' : '⚪ 未接入'}</div>
                  <div>AGY Hooks：{hookStatus.agyInstalled ? '🟢 已接入' : '⚪ 未接入'}</div>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-emerald-300">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>
                    原有 Codex config.toml notify 保护状态：
                    {hookStatus.codexNotifyPreserved ? '完好未改动' : '请检查'}；Hook 断连自动 150ms 内返回 {'{}'} 不阻塞代理。
                  </span>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    onClick={() => void installHooks('both')}
                    className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/30 cursor-pointer"
                  >
                    一键接入 Codex + AGY Hooks
                  </button>
                  <button
                    onClick={() => void uninstallHooks('both')}
                    className="px-2.5 py-1 rounded-lg bg-red-500/15 border border-red-500/35 text-red-200 hover:bg-red-500/25 cursor-pointer"
                  >
                    一键卸载 SelfTool Hooks
                  </button>
                </div>
                {smokeLog && (
                  <pre className="font-mono-num text-[11px] bg-black/35 rounded-lg p-2 text-emerald-300 whitespace-pre-wrap">
                    {smokeLog}
                  </pre>
                )}
              </div>
            )}
          </section>

          {/* Section 3: DIY Theme, HUD, Hotkeys, LAN Hub */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 space-y-2">
              <div className="font-semibold">主题与贴边 HUD</div>
              <div className="space-y-1.5">
                <label className="block text-[11px] text-[var(--text-secondary)]">主题预设</label>
                <select
                  value={settings.themeId}
                  onChange={(e) => void updateSettings({ themeId: e.target.value })}
                  className="w-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5"
                >
                  {themes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center justify-between pt-1">
                <span>启用贴边迷你 HUD</span>
                <input
                  type="checkbox"
                  checked={settings.hudEnabled}
                  onChange={(e) => void updateSettings({ hudEnabled: e.target.checked })}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>HUD 停靠边缘</span>
                <select
                  value={settings.hudEdge}
                  onChange={(e) =>
                    void updateSettings({ hudEdge: e.target.value as 'left' | 'right' })
                  }
                  className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-0.5"
                >
                  <option value="right">屏幕右侧</option>
                  <option value="left">屏幕左侧</option>
                </select>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 space-y-2">
              <div className="font-semibold">全局快捷键 & 局域网设备扩展</div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <label className="text-[var(--text-secondary)]">AGY 命令栏</label>
                <input
                  value={settings.shortcuts.toggleCommandBar}
                  onChange={(e) =>
                    void updateSettings({
                      shortcuts: { ...settings.shortcuts, toggleCommandBar: e.target.value },
                    })
                  }
                  className="font-mono-num bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-0.5"
                />
                <label className="text-[var(--text-secondary)]">主工作台呼出</label>
                <input
                  value={settings.shortcuts.toggleMain}
                  onChange={(e) =>
                    void updateSettings({
                      shortcuts: { ...settings.shortcuts, toggleMain: e.target.value },
                    })
                  }
                  className="font-mono-num bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-0.5"
                />
              </div>

              <div className="pt-1 border-t border-[var(--border-subtle)] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px]">接入局域网设备节点 HTTP API</span>
                  <input
                    type="checkbox"
                    checked={settings.lanHub.enabled}
                    onChange={(e) =>
                      void updateSettings({
                        lanHub: { ...settings.lanHub, enabled: e.target.checked },
                      })
                    }
                  />
                </div>
                <input
                  placeholder="http://192.168.x.x:port/api/devices"
                  value={settings.lanHub.endpointUrl}
                  onChange={(e) =>
                    void updateSettings({
                      lanHub: { ...settings.lanHub, endpointUrl: e.target.value },
                    })
                  }
                  className="w-full font-mono-num text-[11px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1"
                />
              </div>
            </div>
          </section>

          {/* Section 4: userdata DIY folder */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 flex items-center justify-between">
            <div>
              <div className="font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                DIY 个人数据与扩展目录（userdata）
              </div>
              <div className="font-mono-num text-[11px] text-[var(--text-secondary)] mt-0.5">
                {userdataDir}
              </div>
            </div>
            <button
              onClick={() => void window.workbench.openPathInExplorer(userdataDir)}
              className="px-3 py-1.5 rounded-lg bg-[var(--bg-hover)] border border-[var(--border-strong)] flex items-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
              打开目录
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
