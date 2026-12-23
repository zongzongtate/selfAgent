import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildSafeSshArgs } from '../../shared/ssh-guard';
import type {
  LanHubConfig,
  ProcessCategory,
  ProcessInfo,
  SshHostProfile,
} from '../../shared/types';

export interface ProcessProvider {
  readonly id: string;
  list(): Promise<ProcessInfo[]>;
}

function classifyProcess(name: string, cmd: string): ProcessCategory {
  const n = name.toLowerCase();
  const c = cmd.toLowerCase();

  if (
    n.includes('codex') ||
    n.includes('antigravity') ||
    n.includes('agy') ||
    n.includes('language_server')
  ) {
    return 'agent';
  }
  if (n.includes('ssh')) return 'ssh';
  if (n.includes('docker') || c.includes('docker ')) return 'docker';
  if (
    c.includes('vite') ||
    c.includes('next dev') ||
    c.includes('uvicorn') ||
    c.includes('gunicorn') ||
    c.includes('flask') ||
    c.includes('webpack') ||
    c.includes('dev-server')
  ) {
    return 'server';
  }
  if (
    c.includes('tsc') ||
    c.includes('esbuild') ||
    c.includes('cargo ') ||
    c.includes('pytest') ||
    c.includes('vitest') ||
    c.includes('npm run build') ||
    c.includes('electron-builder')
  ) {
    return 'build';
  }
  if (n.startsWith('python') || n === 'py.exe') return 'python';
  if (n.startsWith('node') || n === 'bun.exe' || n === 'deno.exe') return 'node';
  return 'other';
}

function guessProjectFromCmd(cmd: string): string | undefined {
  const match = cmd.match(
    /[A-Za-z]:\\(?:[^\s"']+\\)*([^\s"'\\]+)\\(?:src|app|main|server|index|manage|train|scripts)/i
  );
  if (match?.[1]) return match[1];
  const unixMatch = cmd.match(/\/(?:home|opt|srv|workspace|projects?)\/([^/\s]+)/i);
  if (unixMatch?.[1]) return unixMatch[1];
  return undefined;
}

const INTERESTING_NAMES = new Set([
  'node.exe',
  'python.exe',
  'python3.exe',
  'python3.12.exe',
  'py.exe',
  'codex.exe',
  'agy.exe',
  'antigravity.exe',
  'language_server.exe',
  'ssh.exe',
  'git.exe',
  'docker.exe',
  'pwsh.exe',
  'powershell.exe',
  'cargo.exe',
  'go.exe',
  'java.exe',
  'electron.exe',
  'uvicorn.exe',
]);

const PROTECTED_SYSTEM_NAMES = new Set([
  'system',
  'registry',
  'smss.exe',
  'csrss.exe',
  'wininit.exe',
  'services.exe',
  'lsass.exe',
  'svchost.exe',
  'explorer.exe',
  'dwm.exe',
]);

export class LocalWindowsProvider implements ProcessProvider {
  public readonly id = 'local-windows';
  private readonly hostName = os.hostname();

  public list(): Promise<ProcessInfo[]> {
    // Explicit UTF-8 output encoding prevents GB2312/CP936 garbling on zh-CN Windows,
    // normalizes CreationDate to Unix ms, and falls back to Get-Process if CIM is denied.
    const psScript = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'SilentlyContinue'
$items = @()
try {
  $cim = Get-CimInstance Win32_Process -ErrorAction Stop
  foreach ($p in $cim) {
    $ms = if ($p.CreationDate) { [int64]([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } else { 0 }
    $items += [PSCustomObject]@{
      ProcessId = [int]$p.ProcessId
      ParentProcessId = [int]$p.ParentProcessId
      Name = [string]$p.Name
      CommandLine = [string]$p.CommandLine
      CreatedMs = $ms
      WorkingSetSize = [int64]$p.WorkingSetSize
    }
  }
} catch {
  $procs = Get-Process
  foreach ($p in $procs) {
    $ms = 0
    try { if ($p.StartTime) { $ms = [int64]([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() } } catch {}
    $items += [PSCustomObject]@{
      ProcessId = [int]$p.Id
      ParentProcessId = 0
      Name = ([string]$p.ProcessName + '.exe')
      CommandLine = [string]$p.Path
      CreatedMs = $ms
      WorkingSetSize = [int64]$p.WorkingSet64
    }
  }
}
$items | ConvertTo-Json -Compress
`;
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 6500, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout.trim()) {
            resolve([]);
            return;
          }
          try {
            const raw = JSON.parse(stdout);
            const arr: Array<Record<string, unknown>> = Array.isArray(raw) ? raw : [raw];
            const now = Date.now();
            const results: ProcessInfo[] = [];

            for (const p of arr) {
              const name = String(p.Name || '');
              const lower = name.toLowerCase();
              const rawCmd = String(p.CommandLine || '');
              if (!INTERESTING_NAMES.has(lower) && !rawCmd.toLowerCase().includes('train')) {
                continue;
              }
              if (rawCmd.includes('Get-CimInstance Win32_Process')) continue;

              const pid = Number(p.ProcessId || 0);
              const parentPid = Number(p.ParentProcessId || 0);
              const createdMs = Number(p.CreatedMs || 0);
              const createTime = createdMs > 0 ? String(createdMs) : 'unknown';
              const memBytes = Number(p.WorkingSetSize || 0);
              const category = classifyProcess(name, rawCmd);

              // Redact command-line arguments of agent CLIs so prompts never leak via process list
              const safeCmd =
                category === 'agent' ? `${name} [agent args redacted]` : rawCmd || name;

              results.push({
                key: `local:${pid}:${createTime}`,
                deviceId: 'local',
                deviceName: `${this.hostName} (本机)`,
                provider: 'local',
                pid,
                parentPid,
                createTime,
                name,
                commandLine: safeCmd,
                category,
                projectGuess: category === 'agent' ? undefined : guessProjectFromCmd(rawCmd),
                memoryMb: Math.round(memBytes / (1024 * 1024)),
                elapsedSec:
                  createdMs > 0 ? Math.max(0, Math.floor((now - createdMs) / 1000)) : undefined,
              });
            }

            results.sort((a, b) => (b.memoryMb || 0) - (a.memoryMb || 0));
            resolve(results);
          } catch {
            resolve([]);
          }
        }
      );
    });
  }
}

export class RemoteSshProcessProvider implements ProcessProvider {
  public readonly id = 'remote-ssh';

  constructor(private readonly getHosts: () => SshHostProfile[]) {}

  public async list(): Promise<ProcessInfo[]> {
    const hosts = this.getHosts().filter((h) => h.monitorProcesses);
    if (hosts.length === 0) return [];
    const all = await Promise.all(hosts.map((h) => this.fetchHost(h)));
    return all.flat();
  }

  private fetchHost(host: SshHostProfile): Promise<ProcessInfo[]> {
    const built = buildSafeSshArgs(host, {
      batchMode: true,
      connectTimeoutSec: 4,
      remoteCommand: 'ps -eo pid,ppid,lstart,pcpu,rss,comm,args --sort=-pcpu | head -n 22',
    });
    if (!built.ok) return Promise.resolve([]);

    return new Promise((resolve) => {
      execFile(
        'ssh.exe',
        built.args,
        { timeout: 6000, maxBuffer: 1024 * 1024, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout.trim()) {
            resolve([]);
            return;
          }
          const lines = stdout.trim().split(/\r?\n/).slice(1);
          const list: ProcessInfo[] = [];
          for (const line of lines) {
            const m = line
              .trim()
              .match(
                /^(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/
              );
            if (!m) continue;
            const [, pidStr, ppidStr, lstart, cpuStr, rssStr, comm, cmdArgs] = m;
            const pid = Number(pidStr);
            const createTime = lstart.trim();
            list.push({
              key: `ssh:${host.id}:${pid}:${createTime}`,
              deviceId: host.id,
              deviceName: `${host.alias} (${host.env})`,
              provider: 'ssh',
              pid,
              parentPid: Number(ppidStr),
              createTime,
              name: comm,
              commandLine: cmdArgs || comm,
              category: classifyProcess(comm, cmdArgs),
              projectGuess: guessProjectFromCmd(cmdArgs),
              cpuPercent: Number(cpuStr),
              memoryMb: Math.round(Number(rssStr) / 1024),
            });
          }
          resolve(list);
        }
      );
    });
  }
}

export class LanHubProcessProvider implements ProcessProvider {
  public readonly id = 'lan-hub';

  constructor(private readonly getConfig: () => LanHubConfig) {}

  public async list(): Promise<ProcessInfo[]> {
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.endpointUrl.trim()) return [];
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cfg.endpointUrl.trim());
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return [];
    } catch {
      return [];
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(parsedUrl.toString(), {
        headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : undefined,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return [];
      const data = (await res.json()) as {
        devices?: Array<{
          id?: string;
          name?: string;
          ip?: string;
          running_tasks?: Array<{ id?: string; name?: string; command?: string; pid?: number }>;
        }>;
      };
      const results: ProcessInfo[] = [];
      for (const dev of data.devices || []) {
        const devId = String(dev.id || dev.ip || dev.name || 'lan-node');
        const devName = `${dev.name || devId} [LAN]`;
        for (const t of dev.running_tasks || []) {
          const pid = Number(t.pid || 0);
          const createTime = String(t.id || 'lan');
          const cmd = String(t.command || t.name || 'LAN Task');
          results.push({
            key: `lan:${devId}:${pid}:${createTime}`,
            deviceId: devId,
            deviceName: devName,
            provider: 'lan',
            pid,
            parentPid: 0,
            createTime,
            name: String(t.name || path.basename(cmd)),
            commandLine: cmd,
            category: classifyProcess(String(t.name || ''), cmd),
          });
        }
      }
      return results;
    } catch {
      return [];
    }
  }
}

export class ProcessMonitorService {
  private readonly localProvider = new LocalWindowsProvider();
  private readonly providers: ProcessProvider[];

  constructor(getHosts: () => SshHostProfile[], getLanConfig: () => LanHubConfig) {
    this.providers = [
      this.localProvider,
      new RemoteSshProcessProvider(getHosts),
      new LanHubProcessProvider(getLanConfig),
    ];
  }

  public async listAll(): Promise<ProcessInfo[]> {
    const chunks = await Promise.all(this.providers.map((p) => p.list()));
    return chunks.flat();
  }

  /**
   * Verifies `pid + expectedCreateTime` against live local processes and protects
   * SelfTool's own process tree & system processes before invoking `taskkill`.
   */
  public async terminateLocalProcess(
    pid: number,
    expectedCreateTime?: string
  ): Promise<{ ok: boolean; error?: string }> {
    if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid || pid === process.ppid) {
      return { ok: false, error: '拒绝终止受保护的系统或工作台自身进程' };
    }

    const live = await this.localProvider.list();
    const target = live.find((p) => p.pid === pid);
    if (!target) {
      return { ok: false, error: `进程 PID ${pid} 已不存在或不在可管理开发进程范围内` };
    }
    if (PROTECTED_SYSTEM_NAMES.has(target.name.toLowerCase())) {
      return { ok: false, error: `拒绝终止受保护系统进程 ${target.name}` };
    }
    if (
      expectedCreateTime &&
      expectedCreateTime !== 'unknown' &&
      target.createTime !== 'unknown' &&
      target.createTime !== expectedCreateTime
    ) {
      return { ok: false, error: `PID ${pid} 已被新进程复用，已中止终止操作` };
    }

    // Protect entire SelfTool Electron process tree (descendants of main process)
    const byPid = new Map(live.map((p) => [p.pid, p]));
    let cursor: ProcessInfo | undefined = target;
    let hops = 0;
    while (cursor && hops < 12) {
      if (cursor.parentPid === process.pid || cursor.pid === process.pid) {
        return { ok: false, error: '拒绝终止 SelfTool 自身子进程树' };
      }
      cursor = byPid.get(cursor.parentPid);
      hops += 1;
    }

    return new Promise((resolve) => {
      execFile(
        'taskkill.exe',
        ['/PID', String(pid), '/T', '/F'],
        { timeout: 5000, windowsHide: true },
        (err, _stdout, stderr) => {
          if (err) {
            resolve({ ok: false, error: stderr.trim() || err.message });
          } else {
            resolve({ ok: true });
          }
        }
      );
    });
  }
}
