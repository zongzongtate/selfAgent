import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClientSurface, IncomingRadarEvent } from '../../shared/types';

const SCAN_WINDOW_MS = 10 * 60 * 1000; // Only inspect files modified within last 10 minutes
const AGY_TAIL_BYTES = 64 * 1024;
const CODEX_TAIL_BYTES = 64 * 1024;

const INTERVAL_ACTIVE_MS = 3000;
const INTERVAL_IDLE_MS = 7500;
const INTERVAL_AWAY_MS = 20000;

interface TrackedRunState {
  agent: 'agy' | 'codex';
  conversationId: string;
  filePath?: string;
  clientSurface?: ClientSurface;
  model?: string;
  reasoningEffort?: string;
  cwd?: string;
  title?: string;
  lastMtimeMs: number;
  lastSize: number;
  running: boolean;
}

interface ParsedAgyTail {
  running: boolean;
  completed: boolean;
  model?: string;
  lastTool?: string;
  phase?: string;
}

interface ParsedCodexTail {
  conversationId?: string;
  cwd?: string;
  clientSurface?: ClientSurface;
  model?: string;
  reasoningEffort?: string;
  running: boolean;
  completed: boolean;
  canceled: boolean;
}

function readTailLines(filePath: string, maxBytes: number): { headLine: string; tailLines: string[] } | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return null;
    const fd = fs.openSync(filePath, 'r');
    try {
      const headLen = Math.min(st.size, 2048);
      const headBuf = Buffer.alloc(headLen);
      fs.readSync(fd, headBuf, 0, headLen, 0);
      const headLine = headBuf.toString('utf8').split(/\r?\n/)[0] || '';

      const tailLen = Math.min(st.size, maxBytes);
      const tailBuf = Buffer.alloc(tailLen);
      fs.readSync(fd, tailBuf, 0, tailLen, Math.max(0, st.size - tailLen));
      const rawTail = tailBuf.toString('utf8');
      const split = rawTail.split(/\r?\n/);
      const tailLines = st.size > maxBytes ? split.slice(1) : split;
      return { headLine, tailLines: tailLines.filter(Boolean) };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

async function readTailLinesAsync(
  filePath: string,
  maxBytes: number,
  knownSize?: number
): Promise<{ headLine: string; tailLines: string[] } | null> {
  try {
    const size = knownSize ?? (await fs.promises.stat(filePath)).size;
    if (size === 0) return null;
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const headLen = Math.min(size, 2048);
      const headBuf = Buffer.allocUnsafe(headLen);
      await fh.read(headBuf, 0, headLen, 0);
      const headLine = headBuf.toString('utf8').split(/\r?\n/)[0] || '';

      const tailLen = Math.min(size, maxBytes);
      const tailBuf = Buffer.allocUnsafe(tailLen);
      await fh.read(tailBuf, 0, tailLen, Math.max(0, size - tailLen));
      const split = tailBuf.toString('utf8').split(/\r?\n/);
      const tailLines = size > maxBytes ? split.slice(1) : split;
      return { headLine, tailLines: tailLines.filter(Boolean) };
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

function parseAgyLines(tailLines: string[]): ParsedAgyTail | null {
  if (tailLines.length === 0) return null;

  let model: string | undefined;
  let lastTool: string | undefined;
  let lastValid: {
    type: string;
    status: string;
    hasToolCalls: boolean;
  } | null = null;

  for (let i = tailLines.length - 1; i >= 0; i--) {
    const line = tailLines[i];
    try {
      const j = JSON.parse(line) as Record<string, unknown>;
      if (!j || typeof j !== 'object') continue;

      if (!model && typeof j.model === 'string' && j.model.trim()) {
        model = j.model.trim().slice(0, 80);
      }

      const toolCalls = Array.isArray(j.tool_calls) ? j.tool_calls : [];
      if (!lastTool && toolCalls.length > 0) {
        const lastTc = toolCalls[toolCalls.length - 1] as Record<string, unknown>;
        if (typeof lastTc?.name === 'string' && lastTc.name.trim()) {
          lastTool = lastTc.name.trim().slice(0, 80);
        }
      }

      if (!lastValid && typeof j.type === 'string') {
        lastValid = {
          type: j.type.toUpperCase(),
          status: typeof j.status === 'string' ? j.status.toUpperCase() : '',
          hasToolCalls: toolCalls.length > 0,
        };
      }

      if (lastValid && model) break;
    } catch {
      // ignore truncated line
    }
  }

  if (!lastValid) return null;

  const isTerminalPlanner =
    lastValid.type === 'PLANNER_RESPONSE' &&
    lastValid.status === 'DONE' &&
    !lastValid.hasToolCalls;

  const isRunning =
    !isTerminalPlanner &&
    (lastValid.type === 'USER_INPUT' ||
      lastValid.type === 'GENERIC' ||
      lastValid.hasToolCalls ||
      (lastValid.status !== '' && lastValid.status !== 'DONE'));

  let phase: string | undefined;
  if (lastValid.type === 'USER_INPUT') phase = '思考中';
  else if (lastValid.hasToolCalls) phase = lastTool ? `执行工具: ${lastTool}` : '调用工具中';
  else if (lastValid.type === 'GENERIC') phase = '处理工具结果';

  return {
    running: isRunning,
    completed: isTerminalPlanner,
    model,
    lastTool,
    phase,
  };
}

function parseCodexLines(headLine: string, tailLines: string[]): ParsedCodexTail | null {
  let conversationId: string | undefined;
  let cwd: string | undefined;
  let clientSurface: ClientSurface | undefined;

  if (headLine && headLine.includes('"session_meta"')) {
    try {
      const meta = JSON.parse(headLine);
      const p = meta?.payload;
      if (typeof p?.id === 'string') conversationId = p.id.slice(0, 128);
      if (typeof p?.cwd === 'string') cwd = p.cwd.slice(0, 300);
      const orig = String(p?.originator || '').toLowerCase();
      const src = String(p?.source || '').toLowerCase();
      if (orig.includes('desktop')) clientSurface = 'desktop';
      else if (orig.includes('cli') || orig.includes('exec')) clientSurface = 'cli';
      else if (src === 'vscode') clientSurface = 'desktop';
    } catch {
      // ignore
    }
  }

  let model: string | undefined;
  let reasoningEffort: string | undefined;
  let latestLifecycle: 'started' | 'complete' | 'aborted' | null = null;

  for (let i = tailLines.length - 1; i >= 0; i--) {
    const line = tailLines[i];
    if (!latestLifecycle && line.includes('"event_msg"')) {
      try {
        const j = JSON.parse(line);
        const t = j?.payload?.type;
        if (t === 'task_started') latestLifecycle = 'started';
        else if (t === 'task_complete') latestLifecycle = 'complete';
        else if (t === 'turn_aborted') latestLifecycle = 'aborted';
      } catch {
        // ignore
      }
    }
    if ((!model || !reasoningEffort) && line.includes('"turn_context"')) {
      try {
        const j = JSON.parse(line);
        if (j?.type === 'turn_context' && j.payload) {
          if (!model && typeof j.payload.model === 'string') {
            model = j.payload.model.slice(0, 80);
          }
          const eff =
            j.payload.effort ||
            j.payload.reasoning_effort ||
            j.payload?.collaboration_mode?.settings?.reasoning_effort;
          if (!reasoningEffort && typeof eff === 'string') {
            reasoningEffort = eff.trim().toLowerCase().slice(0, 32);
          }
          if (!cwd && typeof j.payload.cwd === 'string') {
            cwd = j.payload.cwd.slice(0, 300);
          }
        }
      } catch {
        // ignore
      }
    }
    if (latestLifecycle && model && reasoningEffort) break;
  }

  if (!conversationId) return null;

  return {
    conversationId,
    cwd,
    clientSurface,
    model,
    reasoningEffort,
    running: latestLifecycle === 'started',
    completed: latestLifecycle === 'complete',
    canceled: latestLifecycle === 'aborted',
  };
}

/**
 * Inspects ONLY structural step metadata (`type`, `status`, `model`, tool call name)
 * from Antigravity's documented `transcript.jsonl`. Never reads or forwards chat text.
 */
export function inspectAgyTranscriptTail(filePath: string): ParsedAgyTail | null {
  const chunk = readTailLines(filePath, AGY_TAIL_BYTES);
  if (!chunk) return null;
  return parseAgyLines(chunk.tailLines);
}

/**
 * Inspects ONLY structural session/turn metadata (`session_meta`, `turn_context`,
 * `task_started`, `task_complete`, `turn_aborted`) from Codex Desktop/CLI rollout files.
 */
export function inspectCodexRolloutTail(filePath: string): ParsedCodexTail | null {
  const chunk = readTailLines(filePath, CODEX_TAIL_BYTES);
  if (!chunk) return null;
  return parseCodexLines(chunk.headLine, chunk.tailLines);
}

function getRecentCodexDayDirs(baseDir: string, now: number): string[] {
  const dirs: string[] = [];
  for (const offsetDays of [0, -1]) {
    const d = new Date(now + offsetDays * 86_400_000);
    const y = String(d.getFullYear());
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    dirs.push(path.join(baseDir, y, m, day));
  }
  return dirs;
}

/**
 * High-efficiency live active-session detector for Antigravity Desktop and Codex Desktop.
 * - Async non-blocking I/O on runtime loop (never blocks Electron main thread).
 * - Date-pruned Codex scanning (today + yesterday only) & file mtime+size skip cache.
 * - Adaptive backoff: 3s while active -> 7.5s idle -> 20s when user is away (>5 min).
 * - Strictly zero-history & zero-content.
 */
export class DesktopSessionWatcher {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private scanning = false;
  private readonly tracked = new Map<string, TrackedRunState>();
  private readonly seenUnchanged = new Map<string, { mtimeMs: number; size: number }>();
  private codexFileIndex: { at: number; files: string[] } = { at: 0, files: [] };
  private readonly geminiDir: string;
  private readonly codexSessionsDir: string;
  private readonly getSystemIdleSeconds?: () => number;

  constructor(
    private readonly onRadarEvent: (event: IncomingRadarEvent) => void,
    opts?: {
      geminiDir?: string;
      codexSessionsDir?: string;
      getSystemIdleSeconds?: () => number;
    }
  ) {
    const home = os.homedir();
    this.geminiDir = opts?.geminiDir || path.join(home, '.gemini');
    this.codexSessionsDir =
      opts?.codexSessionsDir ||
      path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
    this.getSystemIdleSeconds = opts?.getSystemIdleSeconds;
  }

  public start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.runCycle();
  }

  public stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.tracked.clear();
    this.seenUnchanged.clear();
    this.codexFileIndex = { at: 0, files: [] };
  }

  private nextDelayMs(): number {
    const idleSec = this.getSystemIdleSeconds?.() ?? 0;
    if (idleSec > 300) return INTERVAL_AWAY_MS;
    for (const s of this.tracked.values()) {
      if (s.running) return INTERVAL_ACTIVE_MS;
    }
    return INTERVAL_IDLE_MS;
  }

  private async runCycle(): Promise<void> {
    if (this.stopped) return;
    if (!this.scanning) {
      this.scanning = true;
      try {
        await this.scanOnceAsync(Date.now());
      } catch {
        // non-fatal
      } finally {
        this.scanning = false;
      }
    }
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.runCycle();
    }, this.nextDelayMs());
  }

  /** Synchronous single-pass scan (kept for deterministic unit tests). */
  public scanOnce(now = Date.now()): void {
    this.scanAgySurfaceSync(path.join(this.geminiDir, 'antigravity', 'brain'), 'desktop', now);
    this.scanAgySurfaceSync(path.join(this.geminiDir, 'antigravity-cli', 'brain'), 'cli', now);
    this.scanAgySurfaceSync(path.join(this.geminiDir, 'antigravity-ide', 'brain'), 'ide', now);
    this.scanCodexSessionsSync(now);
  }

  /** Non-blocking async scan used by the runtime adaptive loop. */
  public async scanOnceAsync(now = Date.now()): Promise<void> {
    await Promise.all([
      this.scanAgySurfaceAsync(path.join(this.geminiDir, 'antigravity', 'brain'), 'desktop', now),
      this.scanAgySurfaceAsync(path.join(this.geminiDir, 'antigravity-cli', 'brain'), 'cli', now),
      this.scanAgySurfaceAsync(path.join(this.geminiDir, 'antigravity-ide', 'brain'), 'ide', now),
      this.scanCodexSessionsAsync(now),
    ]);
    // Keep cache bounded
    if (this.seenUnchanged.size > 400) {
      this.seenUnchanged.clear();
    }
  }

  private applyAgyParsed(
    convId: string,
    surface: ClientSurface,
    st: { mtimeMs: number; size: number },
    parsed: ParsedAgyTail,
    now: number
  ): void {
    const key = `agy:${convId}`;
    const prev = this.tracked.get(key);
    const ageMs = now - st.mtimeMs;
    const title = `AGY 对话 #${convId.slice(0, 8)}`;

    if (parsed.running && ageMs <= SCAN_WINDOW_MS) {
      const next: TrackedRunState = {
        agent: 'agy',
        conversationId: convId,
        clientSurface: surface,
        model: parsed.model || prev?.model,
        title,
        lastMtimeMs: st.mtimeMs,
        lastSize: st.size,
        running: true,
      };
      this.tracked.set(key, next);
      this.onRadarEvent({
        agent: 'agy',
        source: 'watcher',
        clientSurface: surface,
        model: next.model,
        eventType: prev?.running ? 'heartbeat' : 'turn_start',
        conversationId: convId,
        title,
        toolName: parsed.lastTool,
        confidence: 'high',
        timestamp: now,
      });
    } else if (prev?.running && parsed.completed) {
      this.tracked.delete(key);
      this.onRadarEvent({
        agent: 'agy',
        source: 'watcher',
        clientSurface: surface,
        model: parsed.model || prev.model,
        eventType: 'turn_complete',
        conversationId: convId,
        title,
        fullyIdle: true,
        confidence: 'high',
        timestamp: now,
      });
    }
  }

  private applyCodexParsed(
    filePath: string,
    st: { mtimeMs: number; size: number },
    parsed: ParsedCodexTail,
    now: number
  ): void {
    if (!parsed.conversationId) return;
    const key = `codex:${parsed.conversationId}`;
    const prev = this.tracked.get(key);
    const projectName = parsed.cwd ? path.basename(parsed.cwd) : parsed.conversationId.slice(0, 8);
    const title = `Codex · ${projectName}`;

    if (parsed.running && now - st.mtimeMs <= SCAN_WINDOW_MS) {
      const next: TrackedRunState = {
        agent: 'codex',
        conversationId: parsed.conversationId,
        filePath,
        clientSurface: parsed.clientSurface || prev?.clientSurface,
        model: parsed.model || prev?.model,
        reasoningEffort: parsed.reasoningEffort || prev?.reasoningEffort,
        cwd: parsed.cwd || prev?.cwd,
        title,
        lastMtimeMs: st.mtimeMs,
        lastSize: st.size,
        running: true,
      };
      this.tracked.set(key, next);
      this.onRadarEvent({
        agent: 'codex',
        source: 'watcher',
        clientSurface: next.clientSurface,
        model: next.model,
        reasoningEffort: next.reasoningEffort,
        eventType: prev?.running ? 'heartbeat' : 'turn_start',
        conversationId: parsed.conversationId,
        title,
        cwd: next.cwd,
        confidence: 'high',
        timestamp: now,
      });
    } else if (prev?.running && parsed.completed) {
      this.tracked.delete(key);
      this.onRadarEvent({
        agent: 'codex',
        source: 'watcher',
        clientSurface: parsed.clientSurface || prev.clientSurface,
        model: parsed.model || prev.model,
        reasoningEffort: parsed.reasoningEffort || prev.reasoningEffort,
        eventType: 'turn_complete',
        conversationId: parsed.conversationId,
        title,
        cwd: parsed.cwd || prev.cwd,
        fullyIdle: true,
        confidence: 'high',
        timestamp: now,
      });
    } else if (prev?.running && parsed.canceled) {
      this.tracked.delete(key);
      this.onRadarEvent({
        agent: 'codex',
        source: 'watcher',
        clientSurface: parsed.clientSurface || prev.clientSurface,
        model: parsed.model || prev.model,
        reasoningEffort: parsed.reasoningEffort || prev.reasoningEffort,
        eventType: 'turn_cancel',
        conversationId: parsed.conversationId,
        title,
        cwd: parsed.cwd || prev.cwd,
        confidence: 'high',
        timestamp: now,
      });
    } else if (prev?.running && now - st.mtimeMs > SCAN_WINDOW_MS) {
      this.tracked.delete(key);
    }
  }

  private async scanAgySurfaceAsync(
    brainDir: string,
    surface: ClientSurface,
    now: number
  ): Promise<void> {
    let dirs: fs.Dirent[];
    try {
      dirs = await fs.promises.readdir(brainDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const convId = d.name;
      const key = `agy:${convId}`;
      const transcript = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(transcript);
      } catch {
        continue;
      }

      const prev = this.tracked.get(key);
      const ageMs = now - st.mtimeMs;
      if (!prev && ageMs > SCAN_WINDOW_MS) continue;
      if (prev && st.mtimeMs === prev.lastMtimeMs && st.size === prev.lastSize) {
        if (prev.running && ageMs > SCAN_WINDOW_MS) {
          this.tracked.delete(key);
        }
        continue;
      }
      const cached = this.seenUnchanged.get(transcript);
      if (!prev && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        continue;
      }

      const chunk = await readTailLinesAsync(transcript, AGY_TAIL_BYTES, st.size);
      if (!chunk) continue;
      const parsed = parseAgyLines(chunk.tailLines);
      if (!parsed) continue;
      // Only cache mtime+size AFTER a successful read & parse so transient Windows lock errors retry
      this.seenUnchanged.set(transcript, { mtimeMs: st.mtimeMs, size: st.size });
      this.applyAgyParsed(convId, surface, st, parsed, now);
    }
  }

  private async collectCodexRolloutFilesAsync(now: number): Promise<string[]> {
    // Refresh full index asynchronously at most once every 30s (catches resumed older threads),
    // and always merge today & yesterday directories immediately for brand-new sessions.
    if (now - this.codexFileIndex.at > 30_000) {
      const discovered: string[] = [];
      const walk = async (dir: string, depth: number) => {
        if (depth > 4) return;
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            await walk(full, depth + 1);
          } else if (e.isFile() && e.name.endsWith('.jsonl')) {
            discovered.push(full);
          }
        }
      };
      await walk(this.codexSessionsDir, 0);
      this.codexFileIndex = { at: now, files: discovered };
    }

    const fileSet = new Set<string>(this.codexFileIndex.files);
    for (const s of this.tracked.values()) {
      if (s.agent === 'codex' && s.filePath) fileSet.add(s.filePath);
    }
    for (const dir of getRecentCodexDayDirs(this.codexSessionsDir, now)) {
      try {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const e of entries) {
          if (e.isFile() && e.name.endsWith('.jsonl')) {
            fileSet.add(path.join(dir, e.name));
          }
        }
      } catch {
        // ignore missing day dir
      }
    }
    return [...fileSet];
  }

  private async scanCodexSessionsAsync(now: number): Promise<void> {
    const files = await this.collectCodexRolloutFilesAsync(now);
    const trackedByPath = new Map<string, TrackedRunState>();
    for (const s of this.tracked.values()) {
      if (s.agent === 'codex' && s.filePath) trackedByPath.set(s.filePath, s);
    }

    for (const full of files) {
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(full);
      } catch {
        const lost = trackedByPath.get(full);
        if (lost) this.tracked.delete(`codex:${lost.conversationId}`);
        continue;
      }

      const prev = trackedByPath.get(full);
      if (!prev && now - st.mtimeMs > SCAN_WINDOW_MS) continue;
      if (prev && st.mtimeMs === prev.lastMtimeMs && st.size === prev.lastSize) {
        if (prev.running && now - st.mtimeMs > SCAN_WINDOW_MS) {
          this.tracked.delete(`codex:${prev.conversationId}`);
        }
        continue;
      }
      const cached = this.seenUnchanged.get(full);
      if (!prev && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) continue;

      const chunk = await readTailLinesAsync(full, CODEX_TAIL_BYTES, st.size);
      if (!chunk) continue; // Do NOT cache on transient Windows EBUSY/lock failure
      const parsed = parseCodexLines(chunk.headLine, chunk.tailLines);
      if (!parsed) continue;
      this.seenUnchanged.set(full, { mtimeMs: st.mtimeMs, size: st.size });
      this.applyCodexParsed(full, st, parsed, now);
    }
  }

  private scanAgySurfaceSync(brainDir: string, surface: ClientSurface, now: number): void {
    if (!fs.existsSync(brainDir)) return;
    let dirs: fs.Dirent[];
    try {
      dirs = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const convId = d.name;
      const key = `agy:${convId}`;
      const transcript = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      let st: fs.Stats;
      try {
        st = fs.statSync(transcript);
      } catch {
        continue;
      }

      const prev = this.tracked.get(key);
      const ageMs = now - st.mtimeMs;
      if (!prev && ageMs > SCAN_WINDOW_MS) continue;
      if (prev && st.mtimeMs === prev.lastMtimeMs && st.size === prev.lastSize) {
        if (prev.running && ageMs > SCAN_WINDOW_MS) {
          this.tracked.delete(key);
        }
        continue;
      }

      const parsed = inspectAgyTranscriptTail(transcript);
      if (!parsed) continue;
      this.applyAgyParsed(convId, surface, st, parsed, now);
    }
  }

  private scanCodexSessionsSync(now: number): void {
    if (!fs.existsSync(this.codexSessionsDir)) return;
    const recentFiles: Array<{ filePath: string; st: fs.Stats }> = [];

    const walk = (dir: string, depth: number) => {
      if (depth > 4) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full, depth + 1);
        } else if (e.isFile() && e.name.endsWith('.jsonl')) {
          try {
            const st = fs.statSync(full);
            if (now - st.mtimeMs <= SCAN_WINDOW_MS) {
              recentFiles.push({ filePath: full, st });
            }
          } catch {
            // ignore
          }
        }
      }
    };

    walk(this.codexSessionsDir, 0);

    for (const item of recentFiles) {
      const parsed = inspectCodexRolloutTail(item.filePath);
      if (!parsed?.conversationId) continue;
      const prev = this.tracked.get(`codex:${parsed.conversationId}`);
      if (prev && prev.lastMtimeMs === item.st.mtimeMs && prev.lastSize === item.st.size) continue;
      this.applyCodexParsed(item.filePath, item.st, parsed, now);
    }
  }
}
