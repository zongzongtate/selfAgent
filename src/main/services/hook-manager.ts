import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookStatusReport } from '../../shared/types';
import { getDefaultRadarPipeName } from './pipe-collector';

const HOOK_MARKER = 'radar-forwarder.mjs';
const AGY_NAMED_HOOK_KEY = 'selftool-radar';

interface HookHandlerEntry {
  type: 'command';
  command: string;
  timeout?: number;
}

interface HookMatcherGroup {
  matcher?: string;
  hooks: HookHandlerEntry[];
}

interface CodexHooksFile {
  description?: string;
  hooks?: Record<string, HookMatcherGroup[]>;
}

interface AgyNamedHookSpec {
  enabled?: boolean;
  SessionStart?: HookHandlerEntry[];
  PreInvocation?: HookHandlerEntry[];
  PostToolUse?: HookMatcherGroup[];
  PostInvocation?: HookHandlerEntry[];
  Stop?: HookHandlerEntry[];
  [key: string]: unknown;
}

type JsonObject = Record<string, unknown>;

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
 * so external `node.exe` invoked by Codex Desktop/CLI and Antigravity 2.0 Desktop/CLI
 * can always execute the forwarder even when Electron is packaged as ASAR or Portable EXE.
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
    stableTargetOverride?: string,
    pathsOverride?: {
      codexHooksPath?: string;
      codexConfigPath?: string;
      agyHooksPath?: string;
    }
  ) {
    const home = os.homedir();
    this.codexHooksPath = pathsOverride?.codexHooksPath || path.join(home, '.codex', 'hooks.json');
    this.codexConfigPath = pathsOverride?.codexConfigPath || path.join(home, '.codex', 'config.toml');
    this.agyHooksPath =
      pathsOverride?.agyHooksPath || path.join(home, '.gemini', 'config', 'hooks.json');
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
   * Strict JSON object reader: distinguishes ENOENT (returns `{}`) from parse/IO errors
   * (throws to refuse overwriting a user's existing hooks.json).
   */
  private readJsonObjectStrict(filePath: string): { existed: boolean; doc: JsonObject } {
    if (!fs.existsSync(filePath)) return { existed: false, doc: {} };
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return { existed: true, doc: {} };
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
    return { existed: true, doc: parsed as JsonObject };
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

  private stripSelfToolFromHooksMap(
    hooksMap: Record<string, unknown>
  ): Record<string, HookMatcherGroup[]> {
    const cleaned: Record<string, HookMatcherGroup[]> = {};
    for (const [key, value] of Object.entries(hooksMap)) {
      if (!Array.isArray(value)) continue;
      const keptGroups: HookMatcherGroup[] = [];
      for (const rawGroup of value) {
        if (!rawGroup || typeof rawGroup !== 'object') continue;
        const entry = rawGroup as {
          matcher?: string;
          hooks?: HookHandlerEntry[];
          command?: string;
        };
        if (entry.command && entry.command.includes(HOOK_MARKER)) {
          continue;
        }
        if (Array.isArray(entry.hooks)) {
          const keptHandlers = entry.hooks.filter((h) => !h?.command?.includes(HOOK_MARKER));
          if (keptHandlers.length > 0) {
            keptGroups.push({
              ...(entry.matcher !== undefined ? { matcher: entry.matcher } : {}),
              hooks: keptHandlers,
            });
          }
          continue;
        }
        keptGroups.push(rawGroup as HookMatcherGroup);
      }
      if (keptGroups.length > 0) {
        cleaned[key] = keptGroups;
      }
    }
    return cleaned;
  }

  private writeHooksAtomicWithBackup(filePath: string, doc: unknown, existed: boolean): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (existed && fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, `${filePath}.selftool.bak`);
    }
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  /**
   * Installs Codex Desktop & CLI lifecycle hooks in `~/.codex/hooks.json`
   * matching `codex-rs` `HooksFile` (`#[serde(deny_unknown_fields)]`: `{ description?, hooks }`).
   * - Omits `PreToolUse` so passive monitoring never slows down or gates tool calls.
   * - Caps `Interrupt` & `SessionEnd` timeout at 3s (Codex clamps >3s with warnings).
   * - Explicitly NEVER modifies `~/.codex/config.toml` so existing `notify` remains untouched.
   */
  public installCodexHooks(): { ok: boolean; path: string } {
    this.ensureForwarderDeployed();
    const { existed, doc: rawDoc } = this.readJsonObjectStrict(this.codexHooksPath);
    const existingHooksMap =
      rawDoc.hooks && typeof rawDoc.hooks === 'object' && !Array.isArray(rawDoc.hooks)
        ? (rawDoc.hooks as Record<string, unknown>)
        : {};
    const hooks = this.stripSelfToolFromHooksMap(existingHooksMap);

    const events: Array<{ name: string; matcher?: string; timeout: number }> = [
      { name: 'SessionStart', timeout: 5 },
      { name: 'UserPromptSubmit', timeout: 5 },
      { name: 'PostToolUse', matcher: '.*', timeout: 5 },
      { name: 'PermissionRequest', matcher: '.*', timeout: 5 },
      { name: 'Stop', timeout: 5 },
      { name: 'Interrupt', timeout: 3 },
      { name: 'SessionEnd', timeout: 3 },
    ];

    for (const ev of events) {
      const existing = Array.isArray(hooks[ev.name]) ? hooks[ev.name] : [];
      const entry: HookMatcherGroup = {
        ...(ev.matcher ? { matcher: ev.matcher } : {}),
        hooks: [
          {
            type: 'command',
            command: this.buildCommand('codex', ev.name),
            timeout: ev.timeout,
          },
        ],
      };
      hooks[ev.name] = [...existing, entry];
    }

    const out: CodexHooksFile = {
      ...(typeof rawDoc.description === 'string' ? { description: rawDoc.description } : {}),
      hooks,
    };
    this.writeHooksAtomicWithBackup(this.codexHooksPath, out, existed);
    return { ok: true, path: this.codexHooksPath };
  }

  public uninstallCodexHooks(): { ok: boolean } {
    if (!fs.existsSync(this.codexHooksPath)) return { ok: true };
    const { existed, doc: rawDoc } = this.readJsonObjectStrict(this.codexHooksPath);
    const existingHooksMap =
      rawDoc.hooks && typeof rawDoc.hooks === 'object' && !Array.isArray(rawDoc.hooks)
        ? (rawDoc.hooks as Record<string, unknown>)
        : {};
    const hooks = this.stripSelfToolFromHooksMap(existingHooksMap);
    const out: CodexHooksFile = {
      ...(typeof rawDoc.description === 'string' ? { description: rawDoc.description } : {}),
      hooks,
    };
    this.writeHooksAtomicWithBackup(this.codexHooksPath, out, existed);
    return { ok: true };
  }

  private stripLegacyAgyHooks(doc: JsonObject): JsonObject {
    const next: JsonObject = { ...doc };
    delete next[AGY_NAMED_HOOK_KEY];

    // Also clean up any legacy SelfTool entries written under an old `doc.hooks` wrapper
    if (next.hooks && typeof next.hooks === 'object' && !Array.isArray(next.hooks)) {
      const cleaned = this.stripSelfToolFromHooksMap(next.hooks as Record<string, unknown>);
      if (Object.keys(cleaned).length === 0) {
        delete next.hooks;
      } else {
        next.hooks = cleaned;
      }
    }
    return next;
  }

  /**
   * Installs Antigravity 2.0 Desktop / CLI / IDE global hooks in `~/.gemini/config/hooks.json`
   * matching the official Antigravity named-hook spec:
   * - Top-level named key `"selftool-radar"` (never touches other user named hooks).
   * - Flat handler arrays for `SessionStart`, `PreInvocation`, `PostInvocation`, `Stop`.
   * - Grouped `{ matcher: "*", hooks: [...] }` ONLY for `PostToolUse`.
   * - Intentionally omits `PreToolUse` so passive radar NEVER interferes with permission prompts.
   */
  public installAgyHooks(): { ok: boolean; path: string } {
    this.ensureForwarderDeployed();
    const { existed, doc: rawDoc } = this.readJsonObjectStrict(this.agyHooksPath);
    const doc = this.stripLegacyAgyHooks(rawDoc);

    const spec: AgyNamedHookSpec = {
      enabled: true,
      SessionStart: [
        {
          type: 'command',
          command: this.buildCommand('agy', 'SessionStart'),
          timeout: 5,
        },
      ],
      PreInvocation: [
        {
          type: 'command',
          command: this.buildCommand('agy', 'PreInvocation'),
          timeout: 5,
        },
      ],
      PostToolUse: [
        {
          matcher: '*',
          hooks: [
            {
              type: 'command',
              command: this.buildCommand('agy', 'PostToolUse'),
              timeout: 5,
            },
          ],
        },
      ],
      PostInvocation: [
        {
          type: 'command',
          command: this.buildCommand('agy', 'PostInvocation'),
          timeout: 5,
        },
      ],
      Stop: [
        {
          type: 'command',
          command: this.buildCommand('agy', 'Stop'),
          timeout: 5,
        },
      ],
    };

    doc[AGY_NAMED_HOOK_KEY] = spec;
    this.writeHooksAtomicWithBackup(this.agyHooksPath, doc, existed);
    return { ok: true, path: this.agyHooksPath };
  }

  public uninstallAgyHooks(): { ok: boolean } {
    if (!fs.existsSync(this.agyHooksPath)) return { ok: true };
    const { existed, doc: rawDoc } = this.readJsonObjectStrict(this.agyHooksPath);
    const doc = this.stripLegacyAgyHooks(rawDoc);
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
   * Codex Desktop / Antigravity 2.0 Desktop hook stdin payloads to verify stdout + exit 0 + Named Pipe delivery.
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
