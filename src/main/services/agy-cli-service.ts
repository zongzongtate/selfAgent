import { ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isAgyRunTrulySuccessful, parseAgyStreamLine } from '../../shared/agy-stream';
import type {
  AgyCliStatus,
  AgyMode,
  AgyStreamEvent,
  IncomingRadarEvent,
} from '../../shared/types';

export interface AgyStartOptions {
  sessionKey: string;
  prompt: string;
  cwd: string;
  mode?: AgyMode;
  conversationId?: string;
  title?: string;
}

export interface CodexQuickRunOptions {
  sessionKey: string;
  prompt: string;
  cwd: string;
  title?: string;
}

interface ActiveManagedSession {
  generation: number;
  agent: 'agy' | 'codex';
  sessionKey: string;
  conversationId: string;
  cwd: string;
  title: string;
  child: ChildProcessWithoutNullStreams;
  events: AgyStreamEvent[];
  terminalEventEmitted: boolean;
  cancelRequested: boolean;
  finalized: boolean;
}

const MAX_RETAINED_EVENTS = 150;
const MAX_STDOUT_BUFFER = 262_144;

function isAllowedBinaryPath(filePath: string, expectedBaseNames: string[]): boolean {
  if (!filePath || typeof filePath !== 'string') return false;
  const trimmed = filePath.trim();
  if (/[\r\n\u0000]/.test(trimmed)) return false;
  const base = path.basename(trimmed).toLowerCase();
  if (!expectedBaseNames.includes(base)) return false;
  if (trimmed === base) return true;
  try {
    const resolved = fs.realpathSync(trimmed);
    const stat = fs.statSync(resolved);
    return stat.isFile() && expectedBaseNames.includes(path.basename(resolved).toLowerCase());
  } catch {
    return false;
  }
}

function execFileAsync(
  exe: string,
  args: string[],
  timeout = 4000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(exe, args, { encoding: 'utf8', timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

export class AgyCliService {
  private readonly sessions = new Map<string, ActiveManagedSession>();
  private generationSeq = 0;
  private cachedStatus: { at: number; value: AgyCliStatus } | null = null;
  private statusInFlight: Promise<AgyCliStatus> | null = null;

  constructor(
    private readonly getPaths: () => { agyPath: string; codexPath: string },
    private readonly onStreamEvent: (ev: AgyStreamEvent) => void,
    private readonly onRadarEvent: (ev: IncomingRadarEvent) => void,
    private readonly onRadarRekey?: (
      agent: 'agy' | 'codex',
      oldConversationId: string,
      newConversationId: string
    ) => void
  ) {}

  public async resolveAgyExecutable(): Promise<string | null> {
    const configured = this.getPaths().agyPath;
    const allowed = ['agy.exe', 'agy'];
    const candidates = [
      configured && isAllowedBinaryPath(configured, allowed) ? configured : '',
      path.join(
        process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
        'agy',
        'bin',
        'agy.exe'
      ),
    ].filter(Boolean);

    for (const c of candidates) {
      if (fs.existsSync(c) && isAllowedBinaryPath(c, allowed)) {
        return fs.realpathSync(c);
      }
    }

    const found = await execFileAsync('where.exe', ['agy.exe'], 2500);
    if (found.ok && found.stdout.trim()) {
      const first = found.stdout.trim().split(/\r?\n/)[0].trim();
      if (isAllowedBinaryPath(first, allowed)) return fs.realpathSync(first);
    }
    return null;
  }

  public async resolveCodexExecutable(): Promise<string | null> {
    const configured = this.getPaths().codexPath;
    const allowed = ['codex.exe', 'codex'];
    if (configured && configured !== 'codex' && isAllowedBinaryPath(configured, allowed)) {
      return fs.realpathSync(configured);
    }
    const base = path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
      'OpenAI',
      'Codex',
      'bin'
    );
    try {
      if (fs.existsSync(base)) {
        for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            const p = path.join(base, entry.name, 'codex.exe');
            if (fs.existsSync(p) && isAllowedBinaryPath(p, allowed)) {
              return fs.realpathSync(p);
            }
          }
        }
      }
    } catch {
      // ignore
    }
    const found = await execFileAsync('where.exe', ['codex.exe'], 2500);
    if (found.ok && found.stdout.trim()) {
      const first = found.stdout.trim().split(/\r?\n/)[0].trim();
      if (isAllowedBinaryPath(first, allowed)) return fs.realpathSync(first);
    }
    return null;
  }

  public async getCliStatus(forceRefresh = false): Promise<AgyCliStatus> {
    const now = Date.now();
    if (!forceRefresh && this.cachedStatus && now - this.cachedStatus.at < 15_000) {
      return this.cachedStatus.value;
    }
    if (this.statusInFlight) return this.statusInFlight;

    this.statusInFlight = (async () => {
      const [agyPath, codexPath] = await Promise.all([
        this.resolveAgyExecutable(),
        this.resolveCodexExecutable(),
      ]);

      const [agyVer, codexVer] = await Promise.all([
        agyPath ? execFileAsync(agyPath, ['--version'], 3500) : Promise.resolve(null),
        codexPath ? execFileAsync(codexPath, ['--version'], 3500) : Promise.resolve(null),
      ]);

      const value: AgyCliStatus = {
        installed: Boolean(agyPath),
        path: agyPath || undefined,
        version: agyVer?.ok ? (agyVer.stdout || agyVer.stderr).trim().split(/\r?\n/)[0] : undefined,
        codexInstalled: Boolean(codexPath),
        codexPath: codexPath || undefined,
        codexVersion: codexVer?.ok
          ? (codexVer.stdout || codexVer.stderr).trim().split(/\r?\n/)[0]
          : undefined,
      };
      this.cachedStatus = { at: Date.now(), value };
      this.statusInFlight = null;
      return value;
    })();

    return this.statusInFlight;
  }

  private validateCwd(cwd: string): string | null {
    if (!cwd || typeof cwd !== 'string') return null;
    try {
      const real = fs.realpathSync(cwd);
      return fs.statSync(real).isDirectory() ? real : null;
    } catch {
      return null;
    }
  }

  /**
   * Runs AGY CLI passing prompt strictly via stdin (`--input-format stream-json`)
   * so user prompts NEVER appear in Windows process command lines or Event 4688 logs.
   */
  public async startAgyRun(opts: AgyStartOptions): Promise<{ ok: boolean; error?: string }> {
    const exe = await this.resolveAgyExecutable();
    if (!exe) {
      const msg =
        '未检测到合法的 agy CLI，请先运行 irm https://antigravity.google/cli/install.ps1 | iex 安装。';
      this.onStreamEvent({
        sessionKey: opts.sessionKey,
        type: 'error',
        status: 'ERROR',
        text: msg,
        timestamp: Date.now(),
      });
      return { ok: false, error: msg };
    }

    const cwd = this.validateCwd(opts.cwd);
    if (!cwd) {
      return { ok: false, error: `工作目录不存在或不是合法文件夹: ${opts.cwd}` };
    }

    // Cancel any previous in-flight session on this exact sessionKey cleanly
    if (this.sessions.has(opts.sessionKey)) {
      this.cancelRun(opts.sessionKey);
    }

    const args: string[] = [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
    ];
    if (opts.mode && opts.mode !== 'default') {
      args.push('--mode', opts.mode);
    }
    if (opts.conversationId) {
      args.push('--conversation', opts.conversationId);
    }

    const generation = ++this.generationSeq;
    const convId = opts.conversationId || `agy-managed-${opts.sessionKey}-${generation}`;
    const title = opts.title || `AGY · ${path.basename(cwd)}`;

    const child = spawn(exe, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env },
    });

    const session: ActiveManagedSession = {
      generation,
      agent: 'agy',
      sessionKey: opts.sessionKey,
      conversationId: convId,
      cwd,
      title,
      child,
      events: [],
      terminalEventEmitted: false,
      cancelRequested: false,
      finalized: false,
    };
    this.sessions.set(opts.sessionKey, session);

    this.onRadarEvent({
      agent: 'agy',
      source: 'managed',
      clientSurface: 'managed',
      eventType: 'turn_start',
      conversationId: session.conversationId,
      title: session.title,
      cwd,
      confidence: 'high',
    });

    this.wireChildStreams(session);
    child.stdin.end(
      JSON.stringify({ event: 'user', message: { content: opts.prompt } }) + '\n'
    );
    return { ok: true };
  }

  /**
   * Runs a managed Codex CLI task (`codex exec --json --ephemeral`) with prompt via stdin.
   */
  public async startCodexRun(opts: CodexQuickRunOptions): Promise<{ ok: boolean; error?: string }> {
    const exe = await this.resolveCodexExecutable();
    if (!exe) {
      return { ok: false, error: '未检测到合法的 codex.exe 可执行文件' };
    }

    const cwd = this.validateCwd(opts.cwd);
    if (!cwd) {
      return { ok: false, error: `工作目录不存在或不是合法文件夹: ${opts.cwd}` };
    }

    if (this.sessions.has(opts.sessionKey)) {
      this.cancelRun(opts.sessionKey);
    }

    // Always enforce --ephemeral for managed utility runs
    const args = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '-C', cwd, '-'];
    const child = spawn(exe, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        PATH: `C:\\Program Files\\nodejs;${process.env.PATH || ''}`,
      },
    });

    const generation = ++this.generationSeq;
    const convId = `codex-managed-${opts.sessionKey}-${generation}`;
    const title = opts.title || `Codex · ${path.basename(cwd)}`;

    const session: ActiveManagedSession = {
      generation,
      agent: 'codex',
      sessionKey: opts.sessionKey,
      conversationId: convId,
      cwd,
      title,
      child,
      events: [],
      terminalEventEmitted: false,
      cancelRequested: false,
      finalized: false,
    };
    this.sessions.set(opts.sessionKey, session);

    this.onRadarEvent({
      agent: 'codex',
      source: 'managed',
      clientSurface: 'managed',
      eventType: 'turn_start',
      conversationId: convId,
      title,
      cwd,
      confidence: 'high',
    });

    this.wireChildStreams(session);
    child.stdin.end(opts.prompt);
    return { ok: true };
  }

  private consumeLine(session: ActiveManagedSession, line: string): void {
    if (session.cancelRequested || session.finalized) return;
    const parsed = parseAgyStreamLine(line, session.sessionKey);
    if (!parsed) return;

    // Atomically migrate temporary managed conversationId -> real conversationId on init
    if (parsed.conversationId && parsed.conversationId !== session.conversationId) {
      const oldId = session.conversationId;
      session.conversationId = parsed.conversationId;
      this.onRadarRekey?.(session.agent, oldId, parsed.conversationId);
    }

    if (session.events.length >= MAX_RETAINED_EVENTS) {
      session.events.shift();
    }
    session.events.push(parsed);

    if (parsed.type === 'result' || parsed.type === 'error') {
      session.terminalEventEmitted = true;
    }
    this.onStreamEvent(parsed);

    if (parsed.type === 'init' && parsed.raw && typeof parsed.raw === 'object') {
      const root = parsed.raw as Record<string, unknown>;
      const initObj = (root.init && typeof root.init === 'object' ? root.init : root) as Record<
        string,
        unknown
      >;
      const model =
        typeof initObj.model === 'string'
          ? initObj.model
          : typeof initObj.model_name === 'string'
            ? initObj.model_name
            : typeof initObj.modelName === 'string'
              ? initObj.modelName
              : undefined;
      const effort =
        typeof initObj.effort === 'string'
          ? initObj.effort
          : typeof initObj.reasoning_effort === 'string'
            ? initObj.reasoning_effort
            : undefined;
      if (model || effort) {
        this.onRadarEvent({
          agent: session.agent,
          source: 'managed',
          clientSurface: 'managed',
          model,
          reasoningEffort: effort,
          eventType: 'heartbeat',
          conversationId: session.conversationId,
          title: session.title,
          cwd: session.cwd,
          confidence: 'high',
        });
      }
    }

    if (parsed.type === 'tool_call') {
      this.onRadarEvent({
        agent: session.agent,
        source: 'managed',
        eventType: 'tool_start',
        conversationId: session.conversationId,
        title: session.title,
        cwd: session.cwd,
        toolName: parsed.toolName,
        confidence: 'high',
      });
    } else if (parsed.status === 'WAITING') {
      this.onRadarEvent({
        agent: session.agent,
        source: 'managed',
        eventType: 'permission_request',
        conversationId: session.conversationId,
        title: session.title,
        cwd: session.cwd,
        confidence: 'high',
      });
    }
  }

  private finalizeSession(
    session: ActiveManagedSession,
    code: number | null,
    spawnError?: Error,
    stderrTail?: string
  ): void {
    if (session.finalized) return;
    session.finalized = true;

    // Only delete if this exact session generation still owns the slot
    if (this.sessions.get(session.sessionKey) === session) {
      this.sessions.delete(session.sessionKey);
    }

    // Never resurrect a cancelled run when `close` fires asynchronously
    if (session.cancelRequested) return;

    if (spawnError) {
      if (!session.terminalEventEmitted) {
        this.onStreamEvent({
          sessionKey: session.sessionKey,
          conversationId: session.conversationId,
          type: 'error',
          status: 'ERROR',
          text: spawnError.message,
          timestamp: Date.now(),
        });
      }
      this.onRadarEvent({
        agent: session.agent,
        source: 'managed',
        eventType: 'turn_error',
        conversationId: session.conversationId,
        title: session.title,
        cwd: session.cwd,
        terminationReason: 'spawn_error',
        confidence: 'high',
      });
      return;
    }

    const verdict = isAgyRunTrulySuccessful(session.events, code);
    if (!session.terminalEventEmitted) {
      this.onStreamEvent({
        sessionKey: session.sessionKey,
        conversationId: session.conversationId,
        type: verdict.status === 'ERROR' ? 'error' : 'result',
        status: verdict.status,
        text: verdict.status === 'ERROR' ? verdict.reason || stderrTail : verdict.reason,
        timestamp: Date.now(),
      });
    }

    const radarEventType =
      verdict.status === 'SUCCESS'
        ? 'turn_complete'
        : verdict.status === 'WAITING'
          ? 'permission_request'
          : verdict.status === 'CANCELED'
            ? 'turn_cancel'
            : 'turn_error';

    // Radar receives short enum reason only (no raw CLI error body leakage)
    this.onRadarEvent({
      agent: session.agent,
      source: 'managed',
      eventType: radarEventType,
      conversationId: session.conversationId,
      title: session.title,
      cwd: session.cwd,
      terminationReason: verdict.status.toLowerCase(),
      fullyIdle: true,
      confidence: 'high',
    });
  }

  private wireChildStreams(session: ActiveManagedSession): void {
    let stdoutBuf = '';
    let stderrText = '';

    session.child.stdout.setEncoding('utf8');
    session.child.stdout.on('data', (chunk: string) => {
      if (session.cancelRequested || session.finalized) return;
      stdoutBuf += chunk;
      if (stdoutBuf.length > MAX_STDOUT_BUFFER) {
        stdoutBuf = stdoutBuf.slice(-MAX_STDOUT_BUFFER);
      }
      let idx: number;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (line) this.consumeLine(session, line);
      }
    });

    session.child.stderr.setEncoding('utf8');
    session.child.stderr.on('data', (chunk: string) => {
      stderrText += chunk;
      if (stderrText.length > 4000) stderrText = stderrText.slice(-4000);
    });

    session.child.on('close', (code) => {
      if (!session.cancelRequested && stdoutBuf.trim()) {
        this.consumeLine(session, stdoutBuf.trim());
      }
      this.finalizeSession(session, code, undefined, stderrText.trim().slice(-500));
    });

    session.child.on('error', (err) => {
      this.finalizeSession(session, null, err);
    });
  }

  public cancelRun(sessionKey: string): boolean {
    const s = this.sessions.get(sessionKey);
    if (!s) return false;
    s.cancelRequested = true;
    s.finalized = true;
    this.sessions.delete(sessionKey);
    try {
      s.child.kill();
    } catch {
      // ignore
    }
    this.onStreamEvent({
      sessionKey: s.sessionKey,
      conversationId: s.conversationId,
      type: 'result',
      status: 'CANCELED',
      text: '已取消',
      timestamp: Date.now(),
    });
    this.onRadarEvent({
      agent: s.agent,
      source: 'managed',
      eventType: 'turn_cancel',
      conversationId: s.conversationId,
      title: s.title,
      cwd: s.cwd,
      confidence: 'high',
    });
    return true;
  }

  public dispose(): void {
    for (const key of [...this.sessions.keys()]) {
      this.cancelRun(key);
    }
  }
}
