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
  DEV: { label: '开发机', cls: 'pill-emerald' },
  TEST: { label: '测试机', cls: 'pill-amber' },
  PROD: { label: '线上正式机', cls: 'pill-red' },
};

const AUTH_OPTIONS: Array<{
  id: SshAuthMethod;
  title: string;
  desc: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'identity_file', title: '私钥文件', desc: '选择 .pem / id_rsa', icon: FileKey2 },
  { id: 'password', title: '账号密码', desc: '终端输入或加密保存', icon: Lock },
  { id: 'default_key', title: '本机默认密钥', desc: '免密 ~/.ssh 密钥', icon: KeyRound },
  { id: 'ssh_config', title: 'SSH Config 别名', desc: '直接用 config 名称', icon: Server },
];

function authBadgeText(host: SshHostProfile): string {
  const m =
    host.authMethod ||
    (host.fromSshConfig ? 'ssh_config' : host.identityFile ? 'identity_file' : 'default_key');
  if (m === 'identity_file') return '私钥文件登录';
  if (m === 'password') return host.hasSavedPassword ? '密码登录 (已加密)' : '密码交互登录';
  if (m === 'ssh_config') return 'SSH Config 别名';
  return '本机默认免密密钥';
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
        {
          id: 'p-gpu',
          label: '看 GPU',
          command: 'nvidia-smi',
          mode: authMethod === 'password' ? 'terminal' : 'background',
        },
        {
          id: 'p-df',
          label: '看磁盘',
          command: 'df -h',
          mode: authMethod === 'password' ? 'terminal' : 'background',
        },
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
        await saveSshHosts([{ ...item, hasSavedPassword: savedPwd.persisted }, ...sshHosts]);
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
    showToast(`已保存服务器「${item.alias}」，也同步到了随身浮窗！`);
  };

  const handleConnect = async (host: SshHostProfile, command?: string) => {
    const res = await window.workbench.sshOpenTerminal(host.id, command);
    if (res.ok) {
      showToast(
        res.passwordCopied
          ? `已打开 ${host.alias} 终端（密码已临时复制，右键粘贴即可，15秒自动清空）`
          : `已在终端打开 ${host.alias}`
      );
    } else {
      showToast(res.error || res.reasons?.join('；') || '连接失败');
    }
  };

  const handleRunPreset = async (
    host: SshHostProfile,
    command: string,
    mode: 'terminal' | 'background'
  ) => {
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
    <div className="h-full flex flex-col gap-4 text-sm">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <div className="font-bold text-lg text-[var(--text-primary)]">一键 SSH 服务器</div>
          <div className="text-[13px] text-[var(--text-secondary)] mt-0.5">
            支持私钥文件、账号密码、默认密钥与 ~/.ssh/config；置顶主机同步出现在随身浮窗
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void importSshConfig()}
            className="px-3.5 py-2 rounded-xl btn-secondary text-sm flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4 text-[var(--info)]" /> 导入 ~/.ssh/config
          </button>
          <button
            onClick={() => setFormOpen((v) => !v)}
            className="px-4 py-2 rounded-xl btn-primary text-sm flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <Plus className="w-4 h-4" /> 添加服务器
          </button>
        </div>
      </div>

      {/* Add Server Form */}
      {formOpen && (
        <div className="rounded-2xl border-2 border-[var(--pill-amber-border)] bg-[var(--bg-elevated)] p-4 space-y-3.5 text-sm shrink-0">
          <div className="flex items-center justify-between">
            <span className="font-bold text-base text-[var(--text-primary)]">添加一台新服务器</span>
            <button onClick={() => setFormOpen(false)} className="p-1.5 rounded-lg btn-ghost cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Step 0: Smart Paste */}
          <div className="flex gap-2">
            <input
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="懒人入口：直接粘贴 ssh -p 2222 -i key.pem root@1.2.3.4 然后点右边自动识别..."
              className="flex-1 font-mono-num rounded-xl input-field px-3.5 py-2.5 text-sm"
            />
            <button
              onClick={handleSmartPaste}
              className="px-4 py-2.5 rounded-xl pill-sky font-bold text-sm flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Wand2 className="w-4 h-4" /> 自动识别
            </button>
          </div>

          {/* Step 1: Choose Auth Method */}
          <div className="space-y-2">
            <div className="font-bold text-xs text-[var(--text-secondary)]">第 1 步：选择连接方式</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
              {AUTH_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const selected = authMethod === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAuthMethod(opt.id)}
                    className={`p-3 rounded-xl border-2 text-left transition-all cursor-pointer ${
                      selected
                        ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]'
                        : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-sm text-[var(--text-primary)]">
                      <Icon className="w-4 h-4 text-[var(--accent)]" />
                      {opt.title}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] mt-1">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 2: Details */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
            <input
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder={authMethod === 'ssh_config' ? '~/.ssh/config 里的 Host 别名 *' : '服务器名称（如 GPU训练机）*'}
              className="rounded-xl input-field px-3.5 py-2.5 text-sm"
            />
            {authMethod !== 'ssh_config' && (
              <>
                <input
                  value={hostName}
                  onChange={(e) => setHostName(e.target.value)}
                  placeholder="IP 或域名（如 192.168.1.50）*"
                  className="font-mono-num rounded-xl input-field px-3.5 py-2.5 text-sm"
                />
                <input
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                  placeholder="用户名（如 root / ubuntu）"
                  className="font-mono-num rounded-xl input-field px-3.5 py-2.5 text-sm"
                />
                <div className="flex gap-2">
                  <input
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="22"
                    className="w-20 font-mono-num rounded-xl input-field px-3 py-2.5 text-sm"
                  />
                  <select
                    value={env}
                    onChange={(e) => setEnv(e.target.value as SshEnvTag)}
                    className="flex-1 rounded-xl input-field px-2.5 py-2.5 text-sm"
                  >
                    <option value="DEV">开发机</option>
                    <option value="TEST">测试机</option>
                    <option value="PROD">线上正式机</option>
                  </select>
                </div>
              </>
            )}
          </div>

          {authMethod === 'identity_file' && (
            <div className="flex gap-2 items-center">
              <input
                value={identityFile}
                onChange={(e) => setIdentityFile(e.target.value)}
                placeholder="私钥文件路径（例如 C:\Users\...\.ssh\id_ed25519）"
                className="flex-1 font-mono-num rounded-xl input-field px-3.5 py-2.5 text-sm"
              />
              <button
                type="button"
                onClick={() => void handlePickKey()}
                className="px-4 py-2.5 rounded-xl btn-secondary text-sm flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <FolderOpen className="w-4 h-4 text-[var(--accent)]" /> 浏览选择私钥
              </button>
            </div>
          )}

          {authMethod === 'password' && (
            <div className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 space-y-2">
              <input
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="登录密码（可选：留空则每次连终端手输；填写将用 Windows 系统加密保管）"
                className="w-full rounded-xl input-field px-3.5 py-2 text-sm"
              />
              <label className="flex items-center gap-2 cursor-pointer text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={copyPasswordOnConnect}
                  onChange={(e) => setCopyPasswordOnConnect(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)]"
                />
                <span>终端成功打开后自动复制密码到剪贴板方便右键粘贴（15秒后自动清空）</span>
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <input
              value={proxyJump}
              onChange={(e) => setProxyJump(e.target.value)}
              placeholder="跳板机 ProxyJump（可选，如 user@bastion:22）"
              className="w-80 font-mono-num rounded-xl input-field px-3.5 py-2 text-sm"
            />
            <div className="flex gap-2">
              <button
                onClick={() => setFormOpen(false)}
                className="px-4 py-2 rounded-xl btn-secondary text-sm cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void handleSaveHost()}
                className="px-5 py-2 rounded-xl btn-primary text-sm cursor-pointer"
              >
                保存服务器
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Server Cards Grid */}
      <div className="flex-1 min-h-0 overflow-auto grid grid-cols-1 lg:grid-cols-2 gap-3.5 content-start pr-1">
        {sshHosts.length === 0 ? (
          <div className="lg:col-span-2 h-52 rounded-2xl border-2 border-dashed border-[var(--border-subtle)] flex flex-col items-center justify-center gap-3">
            <Server className="w-8 h-8 text-[var(--info)]" />
            <span className="font-bold text-base text-[var(--text-primary)]">
              还没有配置 SSH 服务器
            </span>
            <button
              onClick={() => setFormOpen(true)}
              className="px-5 py-2.5 rounded-xl btn-primary text-sm cursor-pointer"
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
                className="rounded-2xl surface-card p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${envInfo.cls}`}>
                        {envInfo.label}
                      </span>
                      <span className="font-bold text-base text-[var(--text-primary)] truncate">
                        {h.alias}
                      </span>
                      <span className="text-xs px-2.5 py-0.5 rounded-full pill-neutral font-medium">
                        {authBadgeText(h)}
                      </span>
                    </div>
                    <div className="font-mono-num text-xs text-[var(--text-secondary)] truncate mt-1.5 bg-[var(--bg-surface)] px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)]">
                      {formatSshPreviewCommand(h)}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      title="置顶（优先显示在随身浮窗）"
                      onClick={() =>
                        void saveSshHosts(
                          sshHosts.map((x) => (x.id === h.id ? { ...x, pinned: !x.pinned } : x))
                        )
                      }
                      className={`p-2 rounded-lg cursor-pointer ${
                        h.pinned ? 'pill-amber' : 'btn-ghost'
                      }`}
                    >
                      <Pin className="w-4 h-4" />
                    </button>
                    <button
                      title="删除主机"
                      onClick={() => void handleDeleteHost(h)}
                      className="p-2 rounded-lg btn-ghost hover:!text-[var(--danger)] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Primary Actions */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    onClick={() => void handleConnect(h)}
                    className="px-4 py-2 rounded-xl btn-primary text-sm flex items-center gap-1.5 cursor-pointer shadow-sm"
                  >
                    <Terminal className="w-4 h-4" />
                    一键连终端
                  </button>
                  <button
                    disabled={testingId === h.id}
                    onClick={() => void handleTest(h)}
                    className="px-3.5 py-2 rounded-xl btn-secondary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Wifi className="w-3.5 h-3.5 text-[var(--ok)]" />
                    {testingId === h.id ? '测速中...' : '测连通'}
                  </button>
                  <button
                    onClick={() => void handleCopyCmd(h)}
                    className="px-3.5 py-2 rounded-xl btn-secondary text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedId === h.id ? (
                      <Check className="w-3.5 h-3.5 text-[var(--ok)]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    复制命令
                  </button>
                  <label className="ml-auto flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] cursor-pointer">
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
                      className="w-4 h-4 accent-[var(--accent)]"
                    />
                    允许进程监控
                  </label>
                </div>

                {testInfo && (
                  <div
                    className={`text-xs font-semibold px-3 py-2 rounded-xl ${
                      testInfo.ok ? 'pill-emerald' : 'pill-red'
                    }`}
                  >
                    {testInfo.ok ? '✓ ' : '✗ '}
                    {testInfo.msg}
                  </div>
                )}

                {/* Preset 1-Click Commands */}
                <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2 text-xs">
                  {h.presets.map((p) => (
                    <button
                      key={p.id}
                      disabled={runningCmdHostId === h.id}
                      onClick={() => void handleRunPreset(h, p.command, p.mode)}
                      className="px-3 py-1.5 rounded-xl btn-secondary flex items-center gap-1.5 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 text-[var(--accent)]" />
                      {p.label}
                    </button>
                  ))}
                  <button
                    onClick={() => setAddingPresetFor(addingPresetFor === h.id ? null : h.id)}
                    className="px-3 py-1.5 rounded-xl border border-dashed border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer font-medium"
                  >
                    + 加快捷指令
                  </button>
                </div>

                {addingPresetFor === h.id && (
                  <div className="flex flex-wrap gap-2 pt-1 text-xs">
                    <input
                      value={presetLabel}
                      onChange={(e) => setPresetLabel(e.target.value)}
                      placeholder="按钮名（如 看日志）"
                      className="w-32 rounded-xl input-field px-3 py-1.5"
                    />
                    <input
                      value={presetCmd}
                      onChange={(e) => setPresetCmd(e.target.value)}
                      placeholder="远端命令（如 tail -n 50 app.log）"
                      className="flex-1 min-w-[150px] font-mono-num rounded-xl input-field px-3 py-1.5"
                    />
                    <select
                      value={presetMode}
                      onChange={(e) => setPresetMode(e.target.value as 'terminal' | 'background')}
                      className="rounded-xl input-field px-2.5 py-1.5"
                    >
                      <option value="background">后台看结果</option>
                      <option value="terminal">开终端运行</option>
                    </select>
                    <button
                      onClick={() => void handleAddPreset(h.id)}
                      className="px-3.5 py-1.5 rounded-xl btn-primary cursor-pointer"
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
        <div className="rounded-2xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 space-y-2 text-xs shrink-0">
          <div className="flex items-center justify-between font-mono-num">
            <span
              className={`font-bold text-sm ${
                lastResult.exitCode === 0 ? 'text-[var(--ok)]' : 'text-[var(--danger)]'
              }`}
            >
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
                className="px-3 py-1 rounded-lg pill-sky font-bold flex items-center gap-1 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" /> 交给 AGY 分析
              </button>
              <button
                onClick={() => setLastResult(null)}
                className="px-2.5 py-1 rounded-lg btn-secondary cursor-pointer"
              >
                关闭
              </button>
            </div>
          </div>
          <pre className="font-mono-num text-xs max-h-36 overflow-auto whitespace-pre-wrap text-[var(--text-primary)] bg-[var(--bg-canvas)] rounded-xl p-3 border border-[var(--border-subtle)]">
            {lastResult.stdout || lastResult.stderr || '(无输出)'}
          </pre>
        </div>
      )}
    </div>
  );
};
