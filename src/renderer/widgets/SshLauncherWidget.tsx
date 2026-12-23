import React, { useState } from 'react';
import {
  AlertTriangle,
  Download,
  Play,
  Plus,
  Server,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import { assessSshCommandRisk } from '../../shared/ssh-guard';
import type { SshEnvTag, SshExecResult, SshHostProfile } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

const ENV_STYLE: Record<SshEnvTag, string> = {
  DEV: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  TEST: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  PROD: 'bg-red-500/20 text-red-300 border-red-500/50',
};

export const SshLauncherWidget: React.FC = () => {
  const { sshHosts, saveSshHosts, importSshConfig, sendContextToAgy, showToast } =
    useWorkbenchStore();

  const [adding, setAdding] = useState(false);
  const [alias, setAlias] = useState('');
  const [hostName, setHostName] = useState('');
  const [user, setUser] = useState('root');
  const [port, setPort] = useState('22');
  const [env, setEnv] = useState<SshEnvTag>('DEV');
  const [customCmd, setCustomCmd] = useState('');
  const [selectedHostId, setSelectedHostId] = useState<string>('');
  const [running, setRunning] = useState(false);
  const [lastResult, setLastResult] = useState<SshExecResult | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    host: SshHostProfile;
    command: string;
    mode: 'terminal' | 'background';
    reasons: string[];
  } | null>(null);

  const handleAddHost = async () => {
    if (!alias.trim() || !hostName.trim()) return;
    const item: SshHostProfile = {
      id: `ssh-${Date.now()}`,
      alias: alias.trim(),
      hostName: hostName.trim(),
      user: user.trim() || undefined,
      port: Number(port) || 22,
      env,
      group: '自定义',
      pinned: false,
      monitorProcesses: false,
      presets: [
        { id: 'p-up', label: 'Uptime', command: 'uptime', mode: 'background' },
        { id: 'p-gpu', label: 'GPU', command: 'nvidia-smi', mode: 'background' },
        { id: 'p-df', label: '磁盘', command: 'df -h', mode: 'background' },
      ],
    };
    await saveSshHosts([item, ...sshHosts]);
    setAlias('');
    setHostName('');
    setAdding(false);
  };

  const executeCommand = async (
    host: SshHostProfile,
    command: string,
    mode: 'terminal' | 'background',
    confirmed = false
  ) => {
    const risk = assessSshCommandRisk(host, command);
    if (risk.requiresConfirm && !confirmed) {
      setPendingConfirm({ host, command, mode, reasons: risk.reasons });
      return;
    }

    setPendingConfirm(null);
    if (mode === 'terminal') {
      const res = await window.workbench.sshOpenTerminal(host.id, command);
      if (res.ok) showToast(`已在 Windows Terminal 打开 ${host.alias}`);
      else showToast(res.error || res.reasons?.join('；') || '打开终端失败');
      return;
    }

    setRunning(true);
    const res = await window.workbench.sshRunCommand(host.id, command);
    setRunning(false);
    setLastResult(res);
  };

  const activeHost = sshHosts.find((h) => h.id === selectedHostId) || sshHosts[0];

  return (
    <div className="h-full flex flex-col gap-2 text-xs">
      {/* Header actions */}
      <div className="flex items-center justify-between gap-1.5">
        <button
          onClick={() => void importSshConfig()}
          className="px-2 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] flex items-center gap-1 cursor-pointer"
        >
          <Download className="w-3 h-3 text-sky-400" /> 导入 ~/.ssh/config
        </button>
        <button
          onClick={() => setAdding((v) => !v)}
          className="px-2 py-1 rounded-lg bg-[var(--accent)] text-slate-950 font-semibold flex items-center gap-1 cursor-pointer"
        >
          <Plus className="w-3 h-3" /> 添加主机
        </button>
      </div>

      {/* Add Host Form */}
      {adding && (
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2 space-y-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <input
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder="别名 (如 prod-api)"
              className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
            />
            <input
              value={hostName}
              onChange={(e) => setHostName(e.target.value)}
              placeholder="IP 或域名"
              className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
            />
            <input
              value={user}
              onChange={(e) => setUser(e.target.value)}
              placeholder="用户名"
              className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
            />
            <div className="flex gap-1">
              <input
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder="22"
                className="w-14 font-mono-num bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-1.5 py-1 outline-none"
              />
              <select
                value={env}
                onChange={(e) => setEnv(e.target.value as SshEnvTag)}
                className="flex-1 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-1.5 py-1"
              >
                <option value="DEV">DEV 绿</option>
                <option value="TEST">TEST 黄</option>
                <option value="PROD">PROD 红</option>
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-1.5">
            <button onClick={() => setAdding(false)} className="px-2 py-0.5 rounded bg-white/5 cursor-pointer">
              取消
            </button>
            <button
              onClick={() => void handleAddHost()}
              className="px-2.5 py-0.5 rounded bg-[var(--accent)] text-slate-950 font-semibold cursor-pointer"
            >
              保存主机
            </button>
          </div>
        </div>
      )}

      {/* High-risk confirmation guard */}
      {pendingConfirm && (
        <div className="rounded-xl border border-red-500/60 bg-red-500/15 p-2.5 space-y-1.5 text-red-100">
          <div className="flex items-center gap-1.5 font-semibold text-red-300">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            SSH 危险操作二次确认 [{pendingConfirm.host.env}]
          </div>
          <div className="text-[11px]">
            目标：<span className="font-mono-num font-bold">{pendingConfirm.host.alias}</span> (
            {pendingConfirm.host.hostName})
          </div>
          <div className="font-mono-num text-[11px] bg-black/40 rounded px-2 py-1 break-all">
            {pendingConfirm.command}
          </div>
          <div className="text-[10px] text-red-200/90">
            触发原因：{pendingConfirm.reasons.join('；')}
          </div>
          <div className="flex justify-end gap-1.5 pt-1">
            <button
              onClick={() => setPendingConfirm(null)}
              className="px-2.5 py-1 rounded-lg bg-black/35 hover:bg-black/50 cursor-pointer"
            >
              取消
            </button>
            <button
              onClick={() =>
                void executeCommand(
                  pendingConfirm.host,
                  pendingConfirm.command,
                  pendingConfirm.mode,
                  true
                )
              }
              className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold cursor-pointer"
            >
              确认仍要执行
            </button>
          </div>
        </div>
      )}

      {/* Hosts list */}
      <div className="flex-1 min-h-0 overflow-auto space-y-2 pr-0.5">
        {sshHosts.map((h) => (
          <div
            key={h.id}
            onClick={() => setSelectedHostId(h.id)}
            className={`rounded-xl border p-2 space-y-1.5 cursor-pointer transition-colors ${
              activeHost?.id === h.id
                ? 'bg-[var(--bg-elevated)] border-[var(--border-strong)]'
                : 'bg-[var(--bg-elevated)]/60 border-[var(--border-subtle)]'
            }`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${ENV_STYLE[h.env]}`}>
                  {h.env}
                </span>
                <span className="font-semibold truncate">{h.alias}</span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  title="打开 Windows Terminal 交互 SSH"
                  onClick={(e) => {
                    e.stopPropagation();
                    void window.workbench.sshOpenTerminal(h.id).then((res) => {
                      if (res.ok) showToast(`正在打开 ${h.alias} 终端`);
                      else showToast(res.error || '打开终端失败');
                    });
                  }}
                  className="px-1.5 py-0.5 rounded bg-sky-500/20 hover:bg-sky-500/35 text-sky-200 flex items-center gap-1 cursor-pointer"
                >
                  <Terminal className="w-3 h-3" /> 终端
                </button>
                <button
                  title="删除主机"
                  onClick={(e) => {
                    e.stopPropagation();
                    void saveSshHosts(sshHosts.filter((x) => x.id !== h.id));
                  }}
                  className="p-0.5 text-red-400/70 hover:text-red-300 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between text-[10px] font-mono-num text-[var(--text-muted)]">
              <span className="truncate">
                {h.user ? `${h.user}@` : ''}
                {h.hostName}:{h.port || 22}
              </span>
              <label
                onClick={(e) => e.stopPropagation()}
                className="flex items-center gap-1 cursor-pointer"
                title="开启后将同步采集此主机进程到进程监控模块"
              >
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
                监控进程
              </label>
            </div>

            {/* One-click presets */}
            <div className="flex flex-wrap gap-1 pt-0.5">
              {h.presets.map((p) => (
                <button
                  key={p.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    void executeCommand(h, p.command, p.mode);
                  }}
                  className="px-2 py-0.5 rounded-md bg-black/30 hover:bg-white/10 border border-white/10 text-[10px] cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        ))}

        {sshHosts.length === 0 && (
          <div className="h-24 flex flex-col items-center justify-center text-[var(--text-muted)] gap-1">
            <Server className="w-4 h-4 opacity-50" />
            <span>暂无 SSH 主机，可添加或导入 ~/.ssh/config</span>
          </div>
        )}
      </div>

      {/* Quick custom remote command */}
      {activeHost && (
        <div className="flex items-center gap-1">
          <input
            value={customCmd}
            onChange={(e) => setCustomCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && customCmd.trim()) {
                void executeCommand(activeHost, customCmd.trim(), 'background');
              }
            }}
            placeholder={`在 ${activeHost.alias} 执行命令...`}
            className="flex-1 font-mono-num text-[11px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 outline-none"
          />
          <button
            disabled={running || !customCmd.trim()}
            onClick={() => void executeCommand(activeHost, customCmd.trim(), 'background')}
            className="px-2 py-1 rounded-lg bg-[var(--accent)] text-slate-950 font-semibold disabled:opacity-40 cursor-pointer"
          >
            <Play className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Last background output */}
      {lastResult && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 space-y-1">
          <div className="flex items-center justify-between text-[10px] font-mono-num">
            <span className={lastResult.exitCode === 0 ? 'text-emerald-400' : 'text-red-400'}>
              exit={lastResult.exitCode} · {lastResult.durationMs}ms
            </span>
            <button
              onClick={() =>
                sendContextToAgy(
                  {
                    kind: 'ssh_output',
                    label: `SSH 输出: ${lastResult.command}`,
                    content: `Command: ${lastResult.command}\nExit: ${lastResult.exitCode}\nSTDOUT:\n${lastResult.stdout}\nSTDERR:\n${lastResult.stderr}`,
                  },
                  `分析这段远程 SSH 执行结果，并给出下一步排查建议（仅预览命令不要直接执行）：`
                )
              }
              className="text-sky-400 hover:text-sky-300 flex items-center gap-0.5 cursor-pointer"
            >
              <Sparkles className="w-3 h-3" /> 问 AGY
            </button>
          </div>
          <pre className="font-mono-num text-[10px] max-h-24 overflow-auto whitespace-pre-wrap text-[var(--text-secondary)]">
            {lastResult.stdout || lastResult.stderr || '(无输出)'}
          </pre>
        </div>
      )}
    </div>
  );
};
