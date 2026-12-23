import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookStatusReport } from '../../shared/types';
import { getDefaultRadarPipeName } from './pipe-collector';

const HOOK_MARKER = 'radar-forwarder.mjs';

interface HookHandlerEntry {
  type: 'command';
  command: string;
  timeout?: number;
}

interface HookMatcherEntry {
  matcher?: string;
  hooks?: HookHandlerEntry[];
  type?: 'command';
  command?: string;
  timeout?: number;
}

interface HooksJsonDoc {
  hooks?: Record<string, HookMatcherEntry[]>;
  [key: string]: unknown;
}

function quoteWinPath(p: string): string {
  return `"${p.replace(/"/g, '\\"')}"`;
}

function resolveNodeExe(): string {
  const candidates = [
    'C:\\Program Files\\nodejs\\node.exe',
    process.execPath.toLowerCase().endsWith('node.exe') ? process.execPath : '',
    'node',
  ].filter(Boolean);
  for (const c of candidates) {
    if (c === 'node' || fs.existsSync(c)) return c;
  }
  return 'node';
}

/**
 * Returns a permanent, real filesystem path under `%LOCALAPPDATA%\SelfTool\hooks\`
 * so external `node.exe` invoked by Codex/AGY can always execute the forwarder
 * even when Electron is packaged as ASAR or Portable EXE (whose temp dir is wiped on exit).
 */
export function getStableForwarderPath(): string {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'SelfTool', 'hooks', HOOK_MARKER);
}

export class HookManager {
  public readonly codexHooksPath: string;
  public readonly codexConfigPath: string;
  public readonly agyHooksPath: string;
  public readonly pipeName: string;
  public readonly forwarderPath: string;

  constructor(
    private readonly bundledForwarderSource: string,
    pipeName: string = getDefaultRadarPipeName(),
    stableTargetOverride?: string
  ) {
    const home = os.homedir();
    this.codexHooksPath = path.join(home, '.codex', 'hooks.json');
    this.codexConfigPath = path.join(home, '.codex', 'config.toml');
    this.agyHooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
    this.pipeName = pipeName;
    this.forwarderPath = stableTargetOverride || getStableForwarderPath();
  }

  public ensureForwarderDeployed(): string {
    if (!fs.existsSync(this.bundledForwarderSource)) {
      throw new Error(`找不到内置 Hook 转发器源文件: ${this.bundledForwarderSource}`);
    }
    if (path.resolve(this.bundledForwarderSource) !== path.resolve(this.forwarderPath)) {
      fs.mkdirSync(path.dirname(this.forwarderPath), { recursive: true });
      const content = fs.readFileSync(this.bundledForwarderSource, 'utf8');
      const tmp = `${this.forwarderPath}.tmp`;
      fs.writeFileSync(tmp, content, 'utf8');
      fs.renameSync(tmp, this.forwarderPath);
    }
    return this.forwarderPath;
  }

  private buildCommand(agent: 'codex' | 'agy', eventName: string): string {
    const nodeExe = resolveNodeExe();
    return `${quoteWinPath(nodeExe)} ${quoteWinPath(this.forwarderPath)} --agent ${agent} --event ${eventName} --pipe ${quoteWinPath(this.pipeName)}`;
  }

  /**
   * Strict reader: distinguishes ENOENT (returns empty doc) from parse/IO errors
   * (throws to refuse overwriting a user's existing hooks.json).
   */
  private readHooksFileStrict(filePath: string): { existed: boolean; doc: HooksJsonDoc } {
    if (!fs.existsSync(filePath)) return { existed: false, doc: { hooks: {} } };
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return { existed: true, doc: { hooks: {} } };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `现有配置文件 ${filePath} JSON 解析失败，为保护你的配置已拒绝覆盖：${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`现有配置文件 ${filePath} 结构非法，已拒绝覆盖`);
    }
    const doc = parsed as HooksJsonDoc;
    if (!doc.hooks || typeof doc.hooks !== 'object') {
      doc.hooks = {};
    }
    return { existed: true, doc };
  }

  private isInstalledInFile(filePath: string): boolean {
    if (!fs.existsSync(filePath)) return false;
    try {
      const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      return raw.includes(HOOK_MARKER);
    } catch {
      return false;
    }
  }

  private stripSelfToolHooks(doc: HooksJsonDoc): HooksJsonDoc {
    if (!doc.hooks) return doc;
    for (const key of Object.keys(doc.hooks)) {
      const arr = doc.hooks[key];
      if (!Array.isArray(arr)) continue;
      doc.hooks[key] = arr
        .map((entry) => {
          if (entry.command && entry.command.includes(HOOK_MARKER)) {
            return null;
          }
          if (Array.isArray(entry.hooks)) {
            const kept = entry.hooks.filter((h) => !h.command?.includes(HOOK_MARKER));
            if (kept.length === 0) return null;
            return { ...entry, hooks: kept };
          }
          return entry;
        })
        .filter((x): x is HookMatcherEntry => x !== null);

      if (doc.hooks[key].length === 0) {
        delete doc.hooks[key];
      }
    }
    return doc;
  }

  private writeHooksAtomicWithBackup(filePath: string, doc: HooksJsonDoc, existed: boolean): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (existed && fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, `${filePath}.selftool.bak`);
    }
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  /**
   * Installs Codex lifecycle hooks ONLY in `~/.codex/hooks.json`.
   * Explicitly NEVER modifies `~/.codex/config.toml` so existing `notify`
   * (e.g. codex-computer-use.exe) remains 100% untouched.
   */
  public installCodexHooks(): { ok: boolean; path: string } {
    this.ensureForwarderDeployed();
    const { existed, doc: rawDoc } = this.readHooksFileStrict(this.codexHooksPath);
    const doc = this.stripSelfToolHooks(rawDoc);
    doc.hooks = doc.hooks || {};

    const events: Array<{ name: string; matcher?: string }> = [
      { name: 'UserPromptSubmit' },
      { name: 'PreToolUse', matcher: '.*' },
      { name: 'PostToolUse', matcher: '.*' },
      { name: 'PermissionRequest', matcher: '.*' },
      { name: 'Stop' },
      { name: 'Interrupt' },
    ];

    for (const ev of events) {
      const existing = Array.isArray(doc.hooks[ev.name]) ? doc.hooks[ev.name] : [];
      const entry: HookMatcherEntry = {
        ...(ev.matcher ? { matcher: ev.matcher } : {}),
        hooks: [
          {
            type: 'command',
            command: this.buildCommand('codex', ev.name),
            timeout: 5,
          },
        ],
      };
      doc.hooks[ev.name] = [...existing, entry];
    }

    this.writeHooksAtomicWithBackup(this.codexHooksPath, doc, existed);
    return { ok: true, path: this.codexHooksPath };
  }

  public uninstallCodexHooks(): { ok: boolean } {
    if (!fs.existsSync(this.codexHooksPath)) return { ok: true };
    const { existed, doc: rawDoc } = this.readHooksFileStrict(this.codexHooksPath);
    const doc = this.stripSelfToolHooks(rawDoc);
    this.writeHooksAtomicWithBackup(this.codexHooksPath, doc, existed);
    return { ok: true };
  }

  /**
   * Installs Antigravity lifecycle hooks in `~/.gemini/config/hooks.json`.
   */
  public installAgyHooks(): { ok: boolean; path: string } {
    this.ensureForwarderDeployed();
    const { existed, doc: rawDoc } = this.readHooksFileStrict(this.agyHooksPath);
    const doc = this.stripSelfToolHooks(rawDoc);
    doc.hooks = doc.hooks || {};

    const events: Array<{ name: string; matcher?: string }> = [
      { name: 'SessionStart' },
      { name: 'PreInvocation' },
      { name: 'PreToolUse', matcher: '*' },
      { name: 'PostToolUse', matcher: '*' },
      { name: 'Stop' },
    ];

    for (const ev of events) {
      const existing = Array.isArray(doc.hooks[ev.name]) ? doc.hooks[ev.name] : [];
      const entry: HookMatcherEntry = {
        ...(ev.matcher ? { matcher: ev.matcher } : {}),
        hooks: [
          {
            type: 'command',
            command: this.buildCommand('agy', ev.name),
            timeout: 5,
          },
        ],
      };
      doc.hooks[ev.name] = [...existing, entry];
    }

    this.writeHooksAtomicWithBackup(this.agyHooksPath, doc, existed);
    return { ok: true, path: this.agyHooksPath };
  }

  public uninstallAgyHooks(): { ok: boolean } {
    if (!fs.existsSync(this.agyHooksPath)) return { ok: true };
    const { existed, doc: rawDoc } = this.readHooksFileStrict(this.agyHooksPath);
    const doc = this.stripSelfToolHooks(rawDoc);
    this.writeHooksAtomicWithBackup(this.agyHooksPath, doc, existed);
    return { ok: true };
  }

  public getStatus(collectorStats: {
    listening: boolean;
    eventsReceived: number;
    lastEventAt?: number;
  }): HookStatusReport {
    let codexNotifyPreserved = true;
    try {
      if (fs.existsSync(this.codexConfigPath)) {
        const content = fs.readFileSync(this.codexConfigPath, 'utf8');
        codexNotifyPreserved = !content.includes(HOOK_MARKER);
      }
    } catch {
      codexNotifyPreserved = true;
    }

    return {
      pipeName: this.pipeName,
      pipeListening: collectorStats.listening,
      forwarderPath: this.forwarderPath,
      codexHooksPath: this.codexHooksPath,
      codexInstalled: this.isInstalledInFile(this.codexHooksPath),
      codexNotifyPreserved,
      agyHooksPath: this.agyHooksPath,
      agyInstalled: this.isInstalledInFile(this.agyHooksPath),
      lastEventAt: collectorStats.lastEventAt,
      eventsReceived: collectorStats.eventsReceived,
    };
  }

  /**
   * P0 Live Self-Test: runs the deployed `radar-forwarder.mjs` subprocess simulating
   * Codex/AGY hook stdin payloads to verify stdout `{}` + exit 0 + Named Pipe delivery.
   */
  public runForwarderSmokeTest(
    agent: 'codex' | 'agy',
    eventName: string,
    payload: Record<string, unknown>
  ): Promise<{ exitCode: number | null; stdout: string; durationMs: number }> {
    const start = Date.now();
    try {
      this.ensureForwarderDeployed();
    } catch {
      return Promise.resolve({ exitCode: -1, stdout: '', durationMs: 0 });
    }
    return new Promise((resolve) => {
      const nodeExe = resolveNodeExe();
      const child = spawn(
        nodeExe,
        [
          this.forwarderPath,
          '--agent',
          agent,
          '--event',
          eventName,
          '--pipe',
          this.pipeName,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
      );
      let stdout = '';
      child.stdout.on('data', (d) => {
        stdout += String(d);
      });
      child.on('close', (code) => {
        resolve({ exitCode: code, stdout: stdout.trim(), durationMs: Date.now() - start });
      });
      child.on('error', () => {
        resolve({ exitCode: -1, stdout: '', durationMs: Date.now() - start });
      });
      child.stdin.end(JSON.stringify(payload));
    });
  }
}
