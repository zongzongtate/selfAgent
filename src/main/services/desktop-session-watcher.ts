import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClientSurface, IncomingRadarEvent } from '../../shared/types';

const SCAN_WINDOW_MS = 10 * 60 * 1000; // Only inspect files modified within last 10 minutes
const AGY_TAIL_BYTES = 64 * 1024;
const CODEX_TAIL_BYTES = 64 * 1024;

interface TrackedRunState {
  agent: 'agy' | 'codex';
  conversationId: string;
  clientSurface?: ClientSurface;
  model?: string;
  reasoningEffort?: string;
  cwd?: string;
  title?: string;
  lastMtimeMs: number;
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
      // If we read from middle of file, drop the first possibly-partial line
      const tailLines = st.size > maxBytes ? split.slice(1) : split;
      return { headLine, tailLines: tailLines.filter(Boolean) };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Inspects ONLY structural step metadata (`type`, `status`, `model`, tool call name)
 * from Antigravity's documented `transcript.jsonl`. Never reads or forwards chat text.
 */
export function inspectAgyTranscriptTail(filePath: string): ParsedAgyTail | null {
  const chunk = readTailLines(filePath, AGY_TAIL_BYTES);
  if (!chunk || chunk.tailLines.length === 0) return null;

  let model: string | undefined;
  let lastTool: string | undefined;
  let lastValid: {
    type: string;
    status: string;
    hasToolCalls: boolean;
  } | null = null;

  for (let i = chunk.tailLines.length - 1; i >= 0; i--) {
    const line = chunk.tailLines[i];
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

/**
 * Inspects ONLY structural session/turn metadata (`session_meta`, `turn_context`,
 * `task_started`, `task_complete`, `turn_aborted`) from Codex Desktop/CLI rollout files.
 */
export function inspectCodexRolloutTail(filePath: string): ParsedCodexTail | null {
  const chunk = readTailLines(filePath, CODEX_TAIL_BYTES);
  if (!chunk) return null;

  let conversationId: string | undefined;
  let cwd: string | undefined;
  let clientSurface: ClientSurface | undefined;

  if (chunk.headLine && chunk.headLine.includes('"session_meta"')) {
    try {
      const meta = JSON.parse(chunk.headLine);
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

  for (let i = chunk.tailLines.length - 1; i >= 0; i--) {
    const line = chunk.tailLines[i];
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
 * Live active-session detector for Antigravity Desktop and Codex Desktop.
 * Complements lifecycle Hooks so conversations already running BEFORE SelfTool launched
 * (or running before the user installs/trusts hooks) still appear within ~2.5s.
 * Strictly zero-history: never emits runs that were already idle before observation.
 */
export class DesktopSessionWatcher {
  private timer: NodeJS.Timeout | null = null;
  private readonly tracked = new Map<string, TrackedRunState>();
  private readonly geminiDir: string;
  private readonly codexSessionsDir: string;

  constructor(
    private readonly onRadarEvent: (event: IncomingRadarEvent) => void,
    opts?: { geminiDir?: string; codexSessionsDir?: string }
  ) {
    const home = os.homedir();
    this.geminiDir = opts?.geminiDir || path.join(home, '.gemini');
    this.codexSessionsDir =
      opts?.codexSessionsDir ||
      path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
  }

  public start(intervalMs = 2500): void {
    if (this.timer) return;
    this.scanOnce();
    this.timer = setInterval(() => this.scanOnce(), intervalMs);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.tracked.clear();
  }

  public scanOnce(now = Date.now()): void {
    this.scanAgySurface(path.join(this.geminiDir, 'antigravity', 'brain'), 'desktop', now);
    this.scanAgySurface(path.join(this.geminiDir, 'antigravity-cli', 'brain'), 'cli', now);
    this.scanAgySurface(path.join(this.geminiDir, 'antigravity-ide', 'brain'), 'ide', now);
    this.scanCodexSessions(now);
  }

  private scanAgySurface(brainDir: string, surface: ClientSurface, now: number): void {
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
      if (prev && st.mtimeMs === prev.lastMtimeMs) {
        // Still running with same mtime; if silent > 10m stop tracking
        if (prev.running && ageMs > SCAN_WINDOW_MS) {
          prev.running = false;
          this.tracked.delete(key);
        }
        continue;
      }

      const parsed = inspectAgyTranscriptTail(transcript);
      if (!parsed) continue;

      const shortId = convId.slice(0, 8);
      const title = `AGY 对话 #${shortId}`;

      if (parsed.running && ageMs <= SCAN_WINDOW_MS) {
        const next: TrackedRunState = {
          agent: 'agy',
          conversationId: convId,
          clientSurface: surface,
          model: parsed.model || prev?.model,
          title,
          lastMtimeMs: st.mtimeMs,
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
  }

  private scanCodexSessions(now: number): void {
    if (!fs.existsSync(this.codexSessionsDir)) return;
    const recentFiles: Array<{ filePath: string; mtimeMs: number }> = [];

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
              recentFiles.push({ filePath: full, mtimeMs: st.mtimeMs });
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

      const key = `codex:${parsed.conversationId}`;
      const prev = this.tracked.get(key);
      if (prev && prev.lastMtimeMs === item.mtimeMs) continue;

      const projectName = parsed.cwd ? path.basename(parsed.cwd) : parsed.conversationId.slice(0, 8);
      const title = `Codex · ${projectName}`;

      if (parsed.running) {
        const next: TrackedRunState = {
          agent: 'codex',
          conversationId: parsed.conversationId,
          clientSurface: parsed.clientSurface || prev?.clientSurface,
          model: parsed.model || prev?.model,
          reasoningEffort: parsed.reasoningEffort || prev?.reasoningEffort,
          cwd: parsed.cwd || prev?.cwd,
          title,
          lastMtimeMs: item.mtimeMs,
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
      }
    }
  }
}
