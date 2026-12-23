import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  FolderOpen,
  Palette,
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
    refreshQuota,
    showToast,
  } = useWorkbenchStore();

  const [smokeLog, setSmokeLog] = useState<string>('');
  const [testing, setTesting] = useState(false);
  const [sub2BaseUrl, setSub2BaseUrl] = useState<string>('');
  const [sub2KeyInput, setSub2KeyInput] = useState<string>('');
  const [sub2TestMsg, setSub2TestMsg] = useState<string>('');
  const [sub2Busy, setSub2Busy] = useState(false);

  if (!settingsModalOpen || !settings) return null;

  const currentSub2Url = sub2BaseUrl || settings.sub2api?.baseUrl || '';

  const handleSaveSub2Api = async () => {
    setSub2Busy(true);
    try {
      await updateSettings({
        sub2api: {
          enabled: true,
          baseUrl: currentSub2Url.trim(),
          hasApiKey: settings.sub2api?.hasApiKey,
        },
      });
      if (sub2KeyInput.trim()) {
        const res = await window.workbench.saveSub2ApiKey(sub2KeyInput.trim(), currentSub2Url.trim());
        setSub2KeyInput('');
        await updateSettings({
          sub2api: {
            enabled: true,
            baseUrl: currentSub2Url.trim(),
            hasApiKey: res.ok,
          },
        });
        showToast(res.persisted ? 'Sub2API Key 已 DPAPI 加密保存并刷新周额度' : 'Sub2API Key 已保存（内存态）');
      } else {
        showToast('Sub2API 地址已保存');
      }
      await refreshQuota(true);
    } finally {
      setSub2Busy(false);
    }
  };

  const handleTestSub2Api = async () => {
    setSub2Busy(true);
    setSub2TestMsg('');
    try {
      const res = await window.workbench.testSub2ApiQuota(currentSub2Url.trim(), sub2KeyInput.trim() || undefined);
      setSub2TestMsg(res.message);
    } finally {
      setSub2Busy(false);
    }
  };

  const handleClearSub2ApiKey = async () => {
    setSub2Busy(true);
    try {
      await window.workbench.deleteSub2ApiKey();
      await updateSettings({
        sub2api: {
          enabled: true,
          baseUrl: currentSub2Url.trim(),
          hasApiKey: false,
        },
      });
      setSub2TestMsg('');
      await refreshQuota(true);
      showToast('已清除保存的 Sub2API Key');
    } finally {
      setSub2Busy(false);
    }
  };

  const runP0Smoke = async () => {
    setTesting(true);
    const r1 = await window.workbench.runHookSmokeTest('codex', 'UserPromptSubmit');
    const r2 = await window.workbench.runHookSmokeTest('agy', 'PostToolUse');
    const r3 = await window.workbench.runHookSmokeTest('agy', 'Stop');
    const r4 = await window.workbench.runHookSmokeTest('codex', 'Stop');
    await refreshHookStatus();
    setSmokeLog(
      [
        `[Codex Desktop UserPromptSubmit] exit=${r1.exitCode} stdout=${r1.stdout} (${r1.durationMs}ms)`,
        `[AGY Desktop PostToolUse] exit=${r2.exitCode} stdout=${r2.stdout} (${r2.durationMs}ms)`,
        `[AGY Desktop Stop] exit=${r3.exitCode} stdout=${r3.stdout} (${r3.durationMs}ms)`,
        `[Codex Desktop Stop] exit=${r4.exitCode} stdout=${r4.stdout} (${r4.durationMs}ms)`,
      ].join('\n')
    );
    setTesting(false);
    showToast('AGY 桌面版 + Codex 桌面版 Hook 自检完成，请看 AI 雷达模型/思考强度标注！');
  };

  return (
    <div className="fixed inset-0 z-50 bg-[var(--bg-canvas)]/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="surface-panel w-full max-w-3xl max-h-[90vh] rounded-2xl flex flex-col overflow-hidden text-sm text-[var(--text-primary)]">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div id="settings-title" className="flex items-center gap-2 font-bold text-base">
            <Sliders className="w-4 h-4 text-[var(--accent)]" />
            <span>工作台设置</span>
          </div>
          <button
            onClick={() => setSettingsModalOpen(false)}
            title="关闭设置"
            className="btn-ghost p-1.5 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-auto p-5 space-y-5">
          <section className="space-y-3 border-b border-[var(--border-subtle)] pb-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold flex items-center gap-2">
                <Palette className="size-4 text-[var(--accent)]" />
                主题与字号
              </h3>
              <div role="group" aria-label="字号" className="flex items-center gap-1.5">
                <span className="text-[var(--text-secondary)] mr-1">字号</span>
                {(['normal', 'large'] as const).map((fontScale) => {
                  const selected = (settings.fontScale ?? 'normal') === fontScale;
                  return (
                    <button
                      key={fontScale}
                      aria-pressed={selected}
                      onClick={() => void updateSettings({ fontScale })}
                      className={`flex items-center gap-1.5 h-9 rounded-lg px-3 text-sm cursor-pointer ${
                        selected ? 'btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95' : 'btn-secondary'
                      }`}
                    >
                      <span aria-hidden="true" className={fontScale === 'large' ? 'text-base font-bold' : 'text-sm'}>Aa</span>
                      {fontScale === 'large' ? '舒适大字' : '标准'}
                    </button>
                  );
                })}
              </div>
            </div>
            <div role="group" aria-label="主题预设" className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {themes.map((theme) => {
                const selected = theme.id === settings.themeId;
                return (
                  <button
                    key={theme.id}
                    title={theme.name}
                    aria-pressed={selected}
                    onClick={() => void updateSettings({ themeId: theme.id })}
                    className={`min-w-0 rounded-lg border-2 p-2 text-left cursor-pointer transition-colors ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      style={theme.vars as React.CSSProperties}
                      className="flex items-center gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5"
                    >
                      <span className="rounded bg-[var(--bg-surface)] px-2 py-1 font-bold text-base text-[var(--text-primary)]">Aa</span>
                      <span className="flex-1 space-y-1.5">
                        <span className="block h-1.5 w-4/5 rounded-full bg-[var(--text-primary)]" />
                        <span className="block h-1.5 w-3/5 rounded-full bg-[var(--text-muted)]" />
                      </span>
                      <span className="size-6 rounded-md bg-[var(--accent)]" />
                    </span>
                    <span className="flex items-center justify-between gap-1 px-1 pt-2 font-semibold [overflow-wrap:anywhere]">
                      {theme.name.split(' (')[0]}
                      {selected && <Check className="size-4 shrink-0" strokeWidth={3} />}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Section 1: CLI Status */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold text-base flex items-center gap-1.5">
                <Terminal className="w-4 h-4 text-[var(--pill-sky-text)]" />
                AGY CLI & Codex CLI 状态
              </h3>
              <button
                onClick={() => void refreshCliStatus()}
                className="px-2 py-1 rounded-lg btn-secondary flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="size-3.5" /> 重新检测
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="surface-card rounded-lg p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">AGY CLI</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                      cliStatus.installed
                        ? 'pill-emerald'
                        : 'pill-amber'
                    }`}
                  >
                    {cliStatus.installed ? `已就绪 ${cliStatus.version || ''}` : '未检测到'}
                  </span>
                </div>
                <input
                  aria-label="AGY CLI 路径"
                  value={settings.agyCliPath}
                  onChange={(e) => void updateSettings({ agyCliPath: e.target.value })}
                  className="input-field min-w-0 rounded-lg text-sm w-full font-mono-num px-2.5 py-1.5"
                />
              </div>

              <div className="surface-card rounded-lg p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">Codex CLI</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                      cliStatus.codexInstalled
                        ? 'pill-emerald'
                        : 'pill-amber'
                    }`}
                  >
                    {cliStatus.codexInstalled ? `已就绪 ${cliStatus.codexVersion || ''}` : '未检测到'}
                  </span>
                </div>
                <input
                  aria-label="Codex CLI 路径"
                  value={settings.codexCliPath}
                  onChange={(e) => void updateSettings({ codexCliPath: e.target.value })}
                  className="input-field min-w-0 rounded-lg text-sm w-full font-mono-num px-2.5 py-1.5"
                />
              </div>
            </div>

            {/* Sub2API Weekly Quota Config */}
            <div className="surface-card rounded-lg p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">Codex / Sub2API 周额度接口（GET /v1/usage）</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                    settings.sub2api?.hasApiKey ? 'pill-emerald' : 'pill-neutral'
                  }`}
                >
                  {settings.sub2api?.hasApiKey ? 'API Key 已加密保存' : '未配置 API Key'}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <input
                  aria-label="Sub2API 网关地址"
                  placeholder="https://sub2api.huikaoedu.com"
                  value={currentSub2Url}
                  onChange={(e) => setSub2BaseUrl(e.target.value)}
                  className="input-field min-w-0 rounded-lg text-sm font-mono-num px-2.5 py-1.5"
                />
                <input
                  type="password"
                  aria-label="Sub2API API Key"
                  placeholder={
                    settings.sub2api?.hasApiKey
                      ? '已加密保存（输入新 sk-... 可覆盖）'
                      : '粘贴 Sub2API Key (sk-...)'
                  }
                  value={sub2KeyInput}
                  onChange={(e) => setSub2KeyInput(e.target.value)}
                  className="input-field min-w-0 rounded-lg text-sm font-mono-num px-2.5 py-1.5"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  disabled={sub2Busy}
                  onClick={() => void handleSaveSub2Api()}
                  className="px-3 py-1.5 rounded-lg btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  保存并拉取周额度
                </button>
                <button
                  disabled={sub2Busy}
                  onClick={() => void handleTestSub2Api()}
                  className="px-3 py-1.5 rounded-lg btn-secondary text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  测试 /v1/usage
                </button>
                {settings.sub2api?.hasApiKey && (
                  <button
                    disabled={sub2Busy}
                    onClick={() => void handleClearSub2ApiKey()}
                    className="px-2.5 py-1.5 rounded-lg pill-red text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    清除 Key
                  </button>
                )}
              </div>
              {sub2TestMsg && (
                <div className="text-xs font-mono-num text-[var(--text-secondary)] bg-[var(--bg-canvas)] rounded-lg px-2.5 py-1.5">
                  {sub2TestMsg}
                </div>
              )}
            </div>
          </section>

          {/* Section 2: Hooks P0 */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold text-base flex items-center gap-1.5">
                <Plug className="w-4 h-4 text-[var(--pill-amber-text)]" />
                Codex & AGY 官方 Hooks 实时雷达通道
              </h3>
              <button
                disabled={testing}
                onClick={runP0Smoke}
                className="px-2.5 py-1 rounded-lg btn-primary [--accent:var(--accent-hover)] enabled:hover:brightness-95 cursor-pointer disabled:cursor-wait"
              >
                {testing ? '测试中...' : '一键测试监听连通'}
              </button>
            </div>

            {hookStatus && (
              <div className="surface-card rounded-lg p-3 space-y-2">
                <div className="grid sm:grid-cols-2 gap-y-2 gap-x-6 text-[var(--text-secondary)]">
                  <div className="flex items-center justify-between">
                    Named Pipe
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${hookStatus.pipeListening ? 'pill-emerald' : 'pill-red'}`}>
                      {hookStatus.pipeListening ? '监听中' : '未监听'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    累计收到事件 <span className="font-mono-num font-bold">{hookStatus.eventsReceived}</span>
                  </div>
                  {(['codex', 'agy'] as const).map((agent) => {
                    const connected = agent === 'codex' ? hookStatus.codexInstalled : hookStatus.agyInstalled;
                    return (
                      <div key={agent} className="flex items-center justify-between">
                        {agent === 'codex' ? 'Codex' : 'AGY'} Hooks
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${connected ? 'pill-emerald' : 'pill-neutral'}`}>
                          {connected ? '已接入' : '未接入'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className={`flex items-start gap-2 rounded-lg p-2.5 text-xs leading-relaxed ${hookStatus.codexNotifyPreserved ? 'pill-emerald' : 'pill-amber'}`}>
                  <ShieldCheck className="size-4 mt-0.5 shrink-0" />
                  <div className="space-y-1">
                    <div>
                      <strong>AGY 桌面版 (2.0)</strong>：写入 <code className="font-mono-num">~/.gemini/config/hooks.json</code>（独立命名 Hook <code className="font-mono-num">selftool-radar</code>，不挂 <code className="font-mono-num">PreToolUse</code>，不打断权限确认），自动识别模型、思考强度与桌面版来源。
                    </div>
                    <div>
                      <strong>Codex 桌面版</strong>：写入 <code className="font-mono-num">~/.codex/hooks.json</code>，原有 <code className="font-mono-num">config.toml</code> notify {hookStatus.codexNotifyPreserved ? '完好未改动' : '请检查'}；首次接入时若 Codex 桌面版弹出 Hook 信任确认请点击「信任」。断连 160ms 内安全放行。
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    onClick={() => void installHooks('both')}
                    className="px-2.5 py-1.5 rounded-lg btn-secondary cursor-pointer"
                  >
                    一键接入 Codex + AGY Hooks
                  </button>
                  <button
                    onClick={() => void uninstallHooks('both')}
                    className="px-2.5 py-1.5 rounded-lg pill-red font-semibold hover:underline cursor-pointer"
                  >
                    一键卸载 SelfTool Hooks
                  </button>
                </div>
                {smokeLog && (
                  <pre className="font-mono-num text-sm bg-[var(--bg-canvas)] rounded-lg p-3 text-[var(--text-primary)] whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {smokeLog}
                  </pre>
                )}
              </div>
            )}
          </section>

          {/* HUD, hotkeys and LAN hub */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="surface-card rounded-lg p-3 space-y-2">
              <h3 className="font-bold text-base">贴边 HUD</h3>
              <div className="flex items-center justify-between pt-1">
                <span>启用贴边迷你 HUD</span>
                <input
                  type="checkbox"
                  aria-label="启用贴边迷你 HUD"
                  className="size-4 accent-[var(--accent)] cursor-pointer"
                  checked={settings.hudEnabled}
                  onChange={(e) => void updateSettings({ hudEnabled: e.target.checked })}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>HUD 停靠边缘</span>
                <select
                  aria-label="HUD 停靠边缘"
                  value={settings.hudEdge}
                  onChange={(e) =>
                    void updateSettings({ hudEdge: e.target.value as 'left' | 'right' })
                  }
                  className="input-field min-w-0 rounded-lg text-sm px-2.5 py-1.5"
                >
                  <option value="right">屏幕右侧</option>
                  <option value="left">屏幕左侧</option>
                </select>
              </div>
            </div>

            <div className="surface-card rounded-lg p-3 space-y-2">
              <h3 className="font-bold text-base">全局快捷键与局域网设备</h3>
              <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
                <label htmlFor="command-shortcut" className="text-[var(--text-secondary)]">AGY 命令栏</label>
                <input
                  id="command-shortcut"
                  value={settings.shortcuts.toggleCommandBar}
                  onChange={(e) =>
                    void updateSettings({
                      shortcuts: { ...settings.shortcuts, toggleCommandBar: e.target.value },
                    })
                  }
                  className="input-field min-w-0 rounded-lg text-sm font-mono-num px-2.5 py-1.5"
                />
                <label htmlFor="main-shortcut" className="text-[var(--text-secondary)]">主工作台呼出</label>
                <input
                  id="main-shortcut"
                  value={settings.shortcuts.toggleMain}
                  onChange={(e) =>
                    void updateSettings({
                      shortcuts: { ...settings.shortcuts, toggleMain: e.target.value },
                    })
                  }
                  className="input-field min-w-0 rounded-lg text-sm font-mono-num px-2.5 py-1.5"
                />
              </div>

              <div className="pt-1 border-t border-[var(--border-subtle)] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span>接入局域网设备节点 HTTP API</span>
                  <input
                    type="checkbox"
                    aria-label="接入局域网设备节点 HTTP API"
                    className="size-4 accent-[var(--accent)] cursor-pointer"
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
                  aria-label="局域网设备 API 地址"
                  value={settings.lanHub.endpointUrl}
                  onChange={(e) =>
                    void updateSettings({
                      lanHub: { ...settings.lanHub, endpointUrl: e.target.value },
                    })
                  }
                  className="input-field w-full font-mono-num text-sm rounded-lg px-2.5 py-1.5"
                />
              </div>
            </div>
          </section>

          {/* Section 4: userdata DIY folder */}
          <div className="surface-card rounded-lg p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-base font-bold flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--pill-emerald-text)]" />
                DIY 个人数据与扩展目录（userdata）
              </div>
              <div className="font-mono-num text-sm text-[var(--text-secondary)] mt-1 [overflow-wrap:anywhere] select-text">
                {userdataDir}
              </div>
            </div>
            <button
              onClick={() => void window.workbench.openPathInExplorer(userdataDir)}
              className="btn-secondary px-3 py-1.5 rounded-lg flex items-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[var(--pill-amber-text)]" />
              打开目录
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
