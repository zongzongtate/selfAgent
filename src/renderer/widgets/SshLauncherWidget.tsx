import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileKey2,
  FolderOpen,
  KeyRound,
  Lock,
  Pin,
  Play,
  Plus,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Wand2,
  Wifi,
  X,
} from 'lucide-react';
import {
  formatSshPreviewCommand,
  parsePastedSshCommand,
} from '../../shared/ssh-command-parser';
import { validateSshHost } from '../../shared/ssh-guard';
import type {
  SshAuthMethod,
  SshEnvTag,
  SshExecResult,
  SshHostProfile,
} from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

const ENV_INFO: Record<SshEnvTag, { label: string; cls: string }> = {
  DEV: { label: '开发机', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  TEST: { label: '测试机', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  PROD: { label: '线上正式机', cls: 'bg-red-500/20 text-red-300 border-red-500/50' },
};

const AUTH_OPTIONS: Array<{
  id: SshAuthMethod;
  title: string;
  desc: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'identity_file', title: '私钥文件', desc: '选择 .pem / id_rsa', icon: FileKey2 },
  { id: 'password', title: '账号密码', desc: '终端输入或安全托管', icon: Lock },
  { id: 'default_key', title: '本机默认密钥', desc: '免密 ~/.ssh 密钥', icon: KeyRound },
  { id: 'ssh_config', title: 'SSH Config 别名', desc: '直接用 config 名称', icon: Server },
];

function authBadgeText(host: SshHostProfile): string {
  const m = host.authMethod || (host.fromSshConfig ? 'ssh_config' : host.identityFile ? 'identity_file' : 'default_key');
  if (m === 'identity_file') return '🔑 私钥文件';
  if (m === 'password') return host.hasSavedPassword ? '🔒 密码(已加密托管)' : '🔒 密码交互登录';
  if (m === 'ssh_config') return '📄 SSH Config';
  return '⚡ 默认免密密钥';
}

export const SshLauncherWidget: React.FC = () => {
  const { sshHosts, saveSshHosts, importSshConfig, sendContextToAgy, showToast } =
    useWorkbenchStore();

  const [formOpen, setFormOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [alias, setAlias] = useState('');
  const [hostName, setHostName] = useState('');
  const [user, setUser] = useState('root');
  const [port, setPort] = useState('22');
  const [authMethod, setAuthMethod] = useState<SshAuthMethod>('identity_file');
  const [identityFile, setIdentityFile] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [copyPasswordOnConnect, setCopyPasswordOnConnect] = useState(false);
  const [proxyJump, setProxyJump] = useState('');
  const [env, setEnv] = useState<SshEnvTag>('DEV');

  const [addingPresetFor, setAddingPresetFor] = useState<string | null>(null);
  const [presetLabel, setPresetLabel] = useState('');
  const [presetCmd, setPresetCmd] = useState('');
  const [presetMode, setPresetMode] = useState<'terminal' | 'background'>('background');

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [runningCmdHostId, setRunningCmdHostId] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<SshExecResult | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleSmartPaste = () => {
    if (!pasteText.trim()) return;
    const parsed = parsePastedSshCommand(pasteText);
    if (!parsed.ok) {
      showToast(`识别失败：${parsed.error}`);
      return;
    }
    setAlias(parsed.fields.alias);
    setHostName(parsed.fields.hostName);
    setUser(parsed.fields.user || '');
    setPort(String(parsed.fields.port));
    setAuthMethod(parsed.fields.authMethod);
    setIdentityFile(parsed.fields.identityFile || '');
    setProxyJump(parsed.fields.proxyJump || '');
    setEnv(parsed.fields.env);
    showToast('已自动填好服务器连接信息，检查一下点保存即可！');
  };

  const handlePickKey = async () => {
    const res = await window.workbench.pickSshIdentityFile();
    if (!res.canceled && res.filePath) {
      setIdentityFile(res.filePath);
    }
  };

  const handleSaveHost = async () => {
    const finalAlias = alias.trim() || hostName.trim();
    const finalHost = authMethod === 'ssh_config' ? finalAlias : hostName.trim();
    if (!finalAlias || !finalHost) {
      showToast('请填写服务器名称和 IP/域名');
      return;
    }
    if (authMethod === 'identity_file' && !identityFile.trim()) {
      showToast('选择了「私钥文件登录」，请先点按钮挑选私钥文件');
      return;
    }

    const id = `ssh-${Date.now()}`;
    const item: SshHostProfile = {
      id,
      alias: finalAlias,
      hostName: finalHost,
      user: authMethod === 'ssh_config' ? undefined : user.trim() || undefined,
      port: authMethod === 'ssh_config' ? undefined : Number(port) || 22,
      authMethod,
      identityFile: authMethod === 'identity_file' ? identityFile.trim() : undefined,
      proxyJump: proxyJump.trim() || undefined,
      copyPasswordOnConnect: authMethod === 'password' ? copyPasswordOnConnect : undefined,
      env,
      group: '我的服务器',
      pinned: true,
      fromSshConfig: authMethod === 'ssh_config',
      monitorProcesses: false,
      presets: [
        { id: 'p-gpu', label: '看 GPU', command: 'nvidia-smi', mode: authMethod === 'password' ? 'terminal' : 'background' },
        { id: 'p-df', label: '看磁盘', command: 'df -h', mode: authMethod === 'password' ? 'terminal' : 'background' },
      ],
    };

    const check = validateSshHost(item);
    if (!check.ok) {
      showToast(`配置校验未通过：${check.error}`);
      return;
    }

    await saveSshHosts([item, ...sshHosts]);

    if (authMethod === 'password' && passwordInput.trim()) {
      const savedPwd = await window.workbench.saveSshPassword(id, passwordInput);
      if (savedPwd.ok) {
        await saveSshHosts([
          { ...item, hasSavedPassword: savedPwd.persisted },
          ...sshHosts,
        ]);
        if (!savedPwd.persisted) {
          showToast('系统加密服务不可用，密码仅保存在本次运行内存中');
        }
      }
    }

    setPasteText('');
    setAlias('');
    setHostName('');
    setIdentityFile('');
    setPasswordInput('');
    setProxyJump('');
    setFormOpen(false);
    showToast(`已保存服务器「${item.alias}」，也同步到了随身浮窗 HUD！`);
  };

  const handleConnect = async (host: SshHostProfile, command?: string) => {
    const res = await window.workbench.sshOpenTerminal(host.id, command);
    if (res.ok) {
      showToast(
        res.passwordCopied
          ? `已打开 ${host.alias} 终端（密码已临时复制到剪贴板，右键粘贴即可，15秒后自动清空）`
          : `已在终端打开 ${host.alias}`
      );
    } else {
      showToast(res.error || res.reasons?.join('；') || '连接失败');
    }
  };

  const handleRunPreset = async (host: SshHostProfile, command: string, mode: 'terminal' | 'background') => {
    if (mode === 'terminal' || host.authMethod === 'password') {
      await handleConnect(host, command);
      return;
    }
    setRunningCmdHostId(host.id);
    const res = await window.workbench.sshRunCommand(host.id, command);
    setRunningCmdHostId(null);
    setLastResult(res);
  };

  const handleTest = async (host: SshHostProfile) => {
    setTestingId(host.id);
    const res = await window.workbench.testSshConnection(host.id);
    setTestingId(null);
    setTestResults((prev) => ({ ...prev, [host.id]: { ok: res.ok, msg: res.message } }));
  };

  const handleCopyCmd = async (host: SshHostProfile) => {
    const cmd = formatSshPreviewCommand(host);
    await window.workbench.clipboardWrite(cmd);
    setCopiedId(host.id);
    showToast(`已复制连接命令：${cmd}`);
    setTimeout(() => setCopiedId((c) => (c === host.id ? null : c)), 1500);
  };

  const handleAddPreset = async (hostId: string) => {
    if (!presetLabel.trim() || !presetCmd.trim()) return;
    const next = sshHosts.map((h) =>
      h.id === hostId
        ? {
            ...h,
            presets: [
              ...h.presets,
              {
                id: `p-${Date.now()}`,
                label: presetLabel.trim(),
                command: presetCmd.trim(),
                mode: h.authMethod === 'password' ? 'terminal' : presetMode,
              },
            ],
          }
        : h
    );
    await saveSshHosts(next);
    setPresetLabel('');
    setPresetCmd('');
    setAddingPresetFor(null);
    showToast('已添加一键指令');
  };

  const handleDeleteHost = async (host: SshHostProfile) => {
    if (host.hasSavedPassword) {
      await window.workbench.deleteSshPassword(host.id);
    }
    await saveSshHosts(sshHosts.filter((x) => x.id !== host.id));
  };

  return (
    <div className="h-full flex flex-col gap-3 text-sm">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <div className="font-bold text-base">一键 SSH 服务器</div>
          <div className="text-xs text-[var(--text-muted)]">
            支持私钥文件、密码安全托管、默认密钥与 ~/.ssh/config；置顶主机同步显示在随身浮窗 HUD
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <button
            onClick={() => void importSshConfig()}
            className="px-3 py-2 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-sky-400" /> 导入 ~/.ssh/config
          </button>
          <button
            onClick={() => setFormOpen((v) => !v)}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold flex items-center gap-1.5 cursor-pointer shadow"
          >
            <Plus className="w-4 h-4" /> 添加服务器
          </button>
        </div>
      </div>

      {/* Add Server Form */}
      {formOpen && (
        <div className="rounded-2xl border border-amber-500/45 bg-[var(--bg-elevated)] p-4 space-y-3 text-xs shrink-0">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sm">添加一台新服务器</span>
            <button onClick={() => setFormOpen(false)} className="p-1 rounded hover:bg-white/10 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Step 0: Smart Paste */}
          <div className="flex gap-2">
            <input
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="懒人入口：直接粘贴 ssh -p 2222 -i key.pem root@1.2.3.4 然后点右边自动识别..."
              className="flex-1 font-mono-num rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 outline-none focus:border-amber-400"
            />
            <button
              onClick={handleSmartPaste}
              className="px-3 py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/35 border border-sky-400/40 text-sky-200 font-semibold flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Wand2 className="w-3.5 h-3.5" /> 自动识别
            </button>
          </div>

          {/* Step 1: Choose Connection Auth Method */}
          <div className="space-y-1.5">
            <div className="font-semibold text-[var(--text-secondary)]">第 1 步：选择连接方式</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {AUTH_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const selected = authMethod === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAuthMethod(opt.id)}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      selected
                        ? 'bg-amber-500/20 border-amber-400 text-white'
                        : 'bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-bold">
                      <Icon className="w-4 h-4 text-amber-400" />
                      {opt.title}
                    </div>
                    <div className="text-[11px] opacity-75 mt-0.5">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 2: Connection Details */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
            <input
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder={authMethod === 'ssh_config' ? '~/.ssh/config 里的 Host 别名 *' : '名称（如 GPU训练机）*'}
              className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 outline-none"
            />
            {authMethod !== 'ssh_config' && (
              <>
                <input
                  value={hostName}
                  onChange={(e) => setHostName(e.target.value)}
                  placeholder="IP 或域名（如 192.168.1.50）*"
                  className="font-mono-num rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 outline-none"
                />
                <input
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                  placeholder="用户名（如 root / ubuntu）"
                  className="font-mono-num rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 outline-none"
                />
                <div className="flex gap-2">
                  <input
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="端口 22"
                    className="w-20 font-mono-num rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-2 outline-none"
                  />
                  <select
                    value={env}
                    onChange={(e) => setEnv(e.target.value as SshEnvTag)}
                    className="flex-1 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2 py-2"
                  >
                    <option value="DEV">🟢 开发机</option>
                    <option value="TEST">🟡 测试机</option>
                    <option value="PROD">🔴 线上机(防呆)</option>
                  </select>
                </div>
              </>
            )}
          </div>

          {/* Auth-specific inputs */}
          {authMethod === 'identity_file' && (
            <div className="flex gap-2 items-center">
              <input
                value={identityFile}
                onChange={(e) => setIdentityFile(e.target.value)}
                placeholder="私钥文件路径（例如 C:\Users\...\.ssh\id_ed25519）"
                className="flex-1 font-mono-num rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 outline-none"
              />
              <button
                type="button"
                onClick={() => void handlePickKey()}
                className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <FolderOpen className="w-4 h-4 text-amber-400" /> 浏览选择私钥
              </button>
            </div>
          )}

          {authMethod === 'password' && (
            <div className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] p-3 space-y-2">
              <div className="flex flex-wrap gap-2 items-center">
                <input
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="登录密码（可选：留空则每次连终端手动输；填写则用 Windows 系统级加密保存）"
                  className="flex-1 min-w-[240px] rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1.5 outline-none"
                />
                <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={copyPasswordOnConnect}
                    onChange={(e) => setCopyPasswordOnConnect(e.target.checked)}
                  />
                  连终端时自动复制密码（终端右键粘贴，15秒自动清空）
                </label>
              </div>
            </div>
          )}

          {/* Optional ProxyJump + Save */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <input
              value={proxyJump}
              onChange={(e) => setProxyJump(e.target.value)}
              placeholder="跳板机 ProxyJump（可选，如 user@bastion:22）"
              className="w-72 font-mono-num rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-1.5 outline-none"
            />
            <div className="flex gap-2">
              <button
                onClick={() => setFormOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void handleSaveHost()}
                className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold cursor-pointer"
              >
                保存服务器
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Server Cards Grid */}
      <div className="flex-1 min-h-0 overflow-auto grid grid-cols-1 lg:grid-cols-2 gap-3 content-start pr-1">
        {sshHosts.length === 0 ? (
          <div className="lg:col-span-2 h-48 rounded-2xl border border-dashed border-[var(--border-subtle)] flex flex-col items-center justify-center gap-2 text-[var(--text-muted)]">
            <Server className="w-7 h-7 opacity-50 text-sky-400" />
            <span className="font-semibold text-[var(--text-secondary)]">还没有配置 SSH 服务器</span>
            <button
              onClick={() => setFormOpen(true)}
              className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold text-xs cursor-pointer"
            >
              + 添加第一台服务器
            </button>
          </div>
        ) : (
          sshHosts.map((h) => {
            const envInfo = ENV_INFO[h.env];
            const testInfo = testResults[h.id];
            return (
              <div
                key={h.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 space-y-2.5 hover:border-[var(--border-strong)] transition-all"
              >
                {/* Card Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${envInfo.cls}`}>
                        {envInfo.label}
                      </span>
                      <span className="font-bold text-sm truncate">{h.alias}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-black/25 text-[var(--text-secondary)]">
                        {authBadgeText(h)}
                      </span>
                    </div>
                    <div className="font-mono-num text-xs text-[var(--text-muted)] truncate mt-1">
                      {formatSshPreviewCommand(h)}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      title="置顶（优先显示在随身浮窗 HUD）"
                      onClick={() =>
                        void saveSshHosts(
                          sshHosts.map((x) => (x.id === h.id ? { ...x, pinned: !x.pinned } : x))
                        )
                      }
                      className={`p-1.5 rounded-lg hover:bg-white/10 cursor-pointer ${
                        h.pinned ? 'text-amber-400' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      <Pin className="w-3.5 h-3.5" />
                    </button>
                    <button
                      title="删除主机"
                      onClick={() => void handleDeleteHost(h)}
                      className="p-1.5 rounded-lg hover:bg-red-500/20 text-red-400/80 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Big Action Row */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    onClick={() => void handleConnect(h)}
                    className="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold flex items-center gap-1.5 cursor-pointer shadow"
                  >
                    <Terminal className="w-4 h-4" />
                    一键连终端
                  </button>
                  <button
                    disabled={testingId === h.id}
                    onClick={() => void handleTest(h)}
                    className="px-3 py-2 rounded-xl bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                    {testingId === h.id ? '测速中...' : '测连通'}
                  </button>
                  <button
                    onClick={() => void handleCopyCmd(h)}
                    className="px-3 py-2 rounded-xl bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] flex items-center gap-1 cursor-pointer"
                  >
                    {copiedId === h.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    复制命令
                  </button>
                  <label className="ml-auto flex items-center gap-1 text-[11px] text-[var(--text-muted)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(h.monitorProcesses)}
                      onChange={(e) =>
                        void saveSshHosts(
                          sshHosts.map((x) =>
                            x.id === h.id ? { ...x, monitorProcesses: e.target.checked } : x
                          )
                        )
                      }
                    />
                    允许进程监控
                  </label>
                </div>

                {testInfo && (
                  <div
                    className={`text-xs px-2.5 py-1.5 rounded-xl border ${
                      testInfo.ok
                        ? 'bg-emerald-500/12 border-emerald-500/40 text-emerald-300'
                        : 'bg-red-500/12 border-red-500/40 text-red-300'
                    }`}
                  >
                    {testInfo.ok ? '✓ ' : '✗ '}
                    {testInfo.msg}
                  </div>
                )}

                {/* Preset 1-Click Commands */}
                <div className="pt-1 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-1.5 text-xs">
                  {h.presets.map((p) => (
                    <button
                      key={p.id}
                      disabled={runningCmdHostId === h.id}
                      onClick={() => void handleRunPreset(h, p.command, p.mode)}
                      className="px-2.5 py-1 rounded-lg bg-black/30 hover:bg-white/10 border border-white/10 flex items-center gap-1 cursor-pointer"
                    >
                      <Play className="w-3 h-3 text-amber-400" />
                      {p.label}
                    </button>
                  ))}
                  <button
                    onClick={() =>
                      setAddingPresetFor(addingPresetFor === h.id ? null : h.id)
                    }
                    className="px-2 py-1 rounded-lg border border-dashed border-[var(--border-strong)] text-[var(--text-muted)] hover:text-white cursor-pointer text-[11px]"
                  >
                    + 加快捷指令
                  </button>
                </div>

                {addingPresetFor === h.id && (
                  <div className="flex flex-wrap gap-1.5 pt-1 text-xs">
                    <input
                      value={presetLabel}
                      onChange={(e) => setPresetLabel(e.target.value)}
                      placeholder="按钮名（如 看日志）"
                      className="w-28 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2 py-1 outline-none"
                    />
                    <input
                      value={presetCmd}
                      onChange={(e) => setPresetCmd(e.target.value)}
                      placeholder="远端命令（如 tail -n 50 app.log）"
                      className="flex-1 min-w-[140px] font-mono-num rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2 py-1 outline-none"
                    />
                    <select
                      value={presetMode}
                      onChange={(e) => setPresetMode(e.target.value as 'terminal' | 'background')}
                      className="rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-1.5 py-1"
                    >
                      <option value="background">后台看结果</option>
                      <option value="terminal">开终端运行</option>
                    </select>
                    <button
                      onClick={() => void handleAddPreset(h.id)}
                      className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold cursor-pointer"
                    >
                      保存
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Last Background Output */}
      {lastResult && (
        <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 space-y-1.5 text-xs shrink-0">
          <div className="flex items-center justify-between font-mono-num">
            <span className={lastResult.exitCode === 0 ? 'text-emerald-400 font-bold' : 'text-red-400 font-bold'}>
              {lastResult.command} · exit={lastResult.exitCode} ({lastResult.durationMs}ms)
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() =>
                  sendContextToAgy(
                    {
                      kind: 'ssh_output',
                      label: `SSH 输出: ${lastResult.command}`,
                      content: `Command: ${lastResult.command}\nExit: ${lastResult.exitCode}\nSTDOUT:\n${lastResult.stdout}\nSTDERR:\n${lastResult.stderr}`,
                    },
                    '帮我分析这段远程服务器命令结果，并说明有没有异常：'
                  )
                }
                className="text-sky-400 hover:text-sky-300 flex items-center gap-1 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" /> 交给 AGY 分析
              </button>
              <button onClick={() => setLastResult(null)} className="text-[var(--text-muted)] cursor-pointer">
                关闭
              </button>
            </div>
          </div>
          <pre className="font-mono-num text-[11px] max-h-32 overflow-auto whitespace-pre-wrap text-[var(--text-secondary)]">
            {lastResult.stdout || lastResult.stderr || '(无输出)'}
          </pre>
        </div>
      )}
    </div>
  );
};
