#!/usr/bin/env node
/**
 * SelfTool Radar Hook Forwarder (Antigravity 2.0 Desktop/CLI & Codex Desktop/CLI)
 *
 * DESIGN GUARANTEES:
 * 1. Fail-open & non-blocking: always writes valid protocol JSON to stdout (`{"decision":"allow"}`
 *    for AGY `Stop`, `{}` for all other events) and exits 0 within ~160ms even if SelfTool is closed.
 * 2. Strict privacy / minimal metadata forwarding: reads hook stdin JSON and optional local session
 *    metadata (`session_meta` / `turn_context` / `token_count` / `~/.codex/config.toml` model keys ONLY),
 *    extracts lightweight operational metadata (agent, clientSurface, model, reasoningEffort,
 *    contextRemainingPercent, eventType, conversationId, turnId, cwd, toolName, filePath,
 *    sanitized terminationReason, fullyIdle) and NEVER forwards prompt text, chat replies, or secrets.
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TIMEOUT_MS = 160;
const MAX_STDIN_BYTES = 65536;
const TAIL_READ_BYTES = 48 * 1024;

function parseCliArgs(argv) {
  let agent = 'agy';
  let eventName = '';
  let pipeName = '';

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--agent' && argv[i + 1]) {
      agent = argv[++i];
    } else if (a === '--event' && argv[i + 1]) {
      eventName = argv[++i];
    } else if (a === '--pipe' && argv[i + 1]) {
      pipeName = argv[++i];
    }
  }
  if (!pipeName) {
    const user = (os.userInfo().username || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
    pipeName = `\\\\.\\pipe\\self-tool-radar-${user}`;
  }
  return { agent: agent === 'codex' ? 'codex' : 'agy', eventName, pipeName };
}

const CLI = parseCliArgs(process.argv.slice(2));

function getStdoutResponse() {
  if (CLI.agent === 'agy' && String(CLI.eventName || '').toLowerCase() === 'stop') {
    return '{"decision":"allow"}\n';
  }
  return '{}\n';
}

function safeExit() {
  try {
    process.stdout.write(getStdoutResponse());
  } catch {
    // ignore
  }
  process.exit(0);
}

const hardTimer = setTimeout(safeExit, TIMEOUT_MS + 35);
hardTimer.unref();

function readStdin(maxMs) {
  return new Promise((resolve) => {
    let data = '';
    let truncated = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve({ data, truncated });
    };
    const timer = setTimeout(finish, maxMs);
    timer.unref();

    try {
      if (process.stdin.isTTY) {
        clearTimeout(timer);
        finish();
        return;
      }
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => {
        if (data.length + chunk.length > MAX_STDIN_BYTES) {
          truncated = true;
          clearTimeout(timer);
          finish();
          return;
        }
        data += chunk;
      });
      process.stdin.on('end', () => {
        clearTimeout(timer);
        finish();
      });
      process.stdin.on('error', () => {
        clearTimeout(timer);
        finish();
      });
      process.stdin.resume();
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}

function mapEventType(rawEvent, payload) {
  const name = String(
    rawEvent || payload?.hook_event_name || payload?.hookEventName || payload?.event || ''
  ).toLowerCase();

  if (name.includes('sessionend') || name === 'session_end') return 'turn_cancel';
  if (name.includes('sessionstart') || name === 'session_start') return 'session_start';
  if (
    name.includes('userpromptsubmit') ||
    name.includes('preinvocation') ||
    name === 'turn_start'
  ) {
    return 'turn_start';
  }
  if (name.includes('permissionrequest') || name === 'permission_request') {
    return 'permission_request';
  }
  if (name.includes('pretooluse') || name === 'tool_start') return 'tool_start';
  if (name.includes('posttooluse') || name === 'tool_end') return 'tool_end';
  if (name.includes('postinvocation')) return 'heartbeat';
  if (name.includes('interrupt') || name.includes('cancel')) return 'turn_cancel';
  if (name.includes('error') || name.includes('fail')) return 'turn_error';
  if (
    name.includes('stop') ||
    name.includes('turn-complete') ||
    name.includes('turn_complete')
  ) {
    const reason = String(
      payload?.terminationReason || payload?.termination_reason || ''
    ).toLowerCase();
    const errText = typeof payload?.error === 'string' ? payload.error.trim() : '';
    if (reason.includes('cancel') || reason.includes('interrupt')) return 'turn_cancel';
    if (
      errText.length > 0 ||
      reason.includes('error') ||
      reason.includes('fail') ||
      reason.includes('max_invocations') ||
      reason.includes('max_token_budget')
    ) {
      return 'turn_error';
    }
    return 'turn_complete';
  }
  return 'heartbeat';
}

function extractFilePath(payload) {
  const toolInput =
    payload?.toolCall?.args ||
    payload?.tool_input ||
    payload?.toolInput ||
    payload?.arguments ||
    {};
  const candidates = [
    payload?.filePath,
    payload?.file_path,
    toolInput?.Path,
    toolInput?.path,
    toolInput?.file_path,
    toolInput?.filePath,
    toolInput?.TargetFile,
    toolInput?.target_file,
    toolInput?.AbsolutePath,
    toolInput?.absolute_path,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0 && c.length < 400) {
      return c.trim();
    }
  }
  return undefined;
}

function sanitizeReason(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .slice(0, 40);
  return cleaned || undefined;
}

function detectAgySurface(transcriptPath) {
  const norm = String(transcriptPath || '').replace(/\\/g, '/').toLowerCase();
  if (!norm) return undefined;
  if (norm.includes('/antigravity-cli/')) return 'cli';
  if (norm.includes('/antigravity-ide/')) return 'ide';
  if (norm.includes('/antigravity/')) return 'desktop';
  return undefined;
}

function readCodexConfigDefaults() {
  try {
    const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const cfgPath = path.join(codexHome, 'config.toml');
    if (!fs.existsSync(cfgPath)) return {};
    const txt = fs.readFileSync(cfgPath, 'utf8');
    let model;
    let effort;
    for (const rawLine of txt.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('[')) break; // top-level keys only
      const mModel = line.match(/^model\s*=\s*["']([^"']+)["']/);
      if (mModel) model = mModel[1].trim();
      const mEffort = line.match(/^model_reasoning_effort\s*=\s*["']([^"']+)["']/);
      if (mEffort) effort = mEffort[1].trim().toLowerCase();
    }
    return { model, effort };
  } catch {
    return {};
  }
}

/**
 * Metadata-only reader for Codex rollout JSONL passed via `transcript_path`.
 * Reads ONLY line 1 (`session_meta.originator`) and tail `turn_context`/`token_count`
 * so we extract model, reasoning effort, client surface (Desktop vs CLI), and context window %
 * WITHOUT ever reading or transmitting chat text.
 */
function readCodexTranscriptMeta(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !transcriptPath.trim()) return {};
  try {
    const p = transcriptPath.trim();
    if (!fs.existsSync(p)) return {};
    const stat = fs.statSync(p);
    if (!stat.isFile() || stat.size === 0) return {};

    const fd = fs.openSync(p, 'r');
    try {
      let surface;
      let model;
      let effort;
      let contextRemainingPercent;

      // 1. Read first 2KB for `session_meta`
      const headLen = Math.min(stat.size, 2048);
      const headBuf = Buffer.alloc(headLen);
      fs.readSync(fd, headBuf, 0, headLen, 0);
      const firstLine = headBuf.toString('utf8').split(/\r?\n/)[0];
      if (firstLine && firstLine.includes('"session_meta"')) {
        try {
          const meta = JSON.parse(firstLine);
          const orig = String(meta?.payload?.originator || '').toLowerCase();
          const src = String(meta?.payload?.source || '').toLowerCase();
          if (orig.includes('desktop')) surface = 'desktop';
          else if (orig.includes('cli') || orig.includes('exec')) surface = 'cli';
          else if (src === 'vscode') surface = 'desktop';
        } catch {
          // ignore
        }
      }

      // 2. Read tail chunk (up to 48KB) for latest `turn_context` & `token_count`
      const tailLen = Math.min(stat.size, TAIL_READ_BYTES);
      const tailBuf = Buffer.alloc(tailLen);
      fs.readSync(fd, tailBuf, 0, tailLen, Math.max(0, stat.size - tailLen));
      const lines = tailBuf.toString('utf8').split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line) continue;
        if (!model || !effort) {
          if (line.includes('"turn_context"')) {
            try {
              const j = JSON.parse(line);
              if (j.type === 'turn_context' && j.payload) {
                if (!model && typeof j.payload.model === 'string') {
                  model = j.payload.model.slice(0, 80);
                }
                const eff =
                  j.payload.effort ||
                  j.payload.reasoning_effort ||
                  j.payload?.collaboration_mode?.settings?.reasoning_effort;
                if (!effort && typeof eff === 'string') {
                  effort = eff.trim().toLowerCase().slice(0, 32);
                }
              }
            } catch {
              // ignore partial line at chunk start
            }
          }
        }
        if (contextRemainingPercent === undefined && line.includes('"token_count"')) {
          try {
            const j = JSON.parse(line);
            const info = j?.payload?.info;
            const win = Number(info?.model_context_window);
            const used = Number(
              info?.last_token_usage?.total_tokens ?? info?.last_token_usage?.input_tokens
            );
            if (Number.isFinite(win) && win > 0 && Number.isFinite(used) && used >= 0) {
              contextRemainingPercent = Math.max(
                0,
                Math.min(100, Math.round(((win - used) / win) * 100))
              );
            }
          } catch {
            // ignore
          }
        }
        if (model && effort && contextRemainingPercent !== undefined) break;
      }

      return { surface, model, effort, contextRemainingPercent };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return {};
  }
}

function buildMetadataEvent(agent, cliEventName, payload) {
  const rawConv =
    payload?.conversationId ||
    payload?.conversation_id ||
    payload?.sessionId ||
    payload?.session_id ||
    payload?.thread_id ||
    payload?.threadId ||
    process.env.ANTIGRAVITY_CONVERSATION_ID;

  // Avoid emitting bogus fallback sessions if no conversation ID can be determined
  if (!rawConv) return null;
  const conversationId = String(rawConv).slice(0, 128);

  const turnId =
    payload?.turnId || payload?.turn_id
      ? String(payload.turnId || payload.turn_id).slice(0, 64)
      : undefined;

  const firstWorkspace =
    Array.isArray(payload?.workspacePaths) && typeof payload.workspacePaths[0] === 'string'
      ? payload.workspacePaths[0]
      : Array.isArray(payload?.workspace_roots) && typeof payload.workspace_roots[0] === 'string'
        ? payload.workspace_roots[0]
        : undefined;

  const cwdRaw =
    payload?.cwd ||
    payload?.workspace_cwd ||
    firstWorkspace ||
    payload?.workspace ||
    payload?.workspaceRoot ||
    payload?.workingDirectory ||
    process.cwd();
  const cwd = typeof cwdRaw === 'string' ? cwdRaw.slice(0, 300) : undefined;

  const toolNameRaw =
    payload?.toolCall?.name ||
    payload?.toolName ||
    payload?.tool_name ||
    payload?.tool?.name ||
    undefined;
  const toolName = typeof toolNameRaw === 'string' ? toolNameRaw.slice(0, 80) : undefined;

  const terminationReason = sanitizeReason(
    payload?.terminationReason || payload?.termination_reason
  );

  const fullyIdle =
    typeof payload?.fullyIdle === 'boolean'
      ? payload.fullyIdle
      : typeof payload?.fully_idle === 'boolean'
        ? payload.fully_idle
        : undefined;

  // Model, thinking intensity, and client surface (Desktop vs CLI vs IDE)
  let model =
    typeof payload?.modelName === 'string' && payload.modelName.trim()
      ? payload.modelName.trim().slice(0, 80)
      : typeof payload?.model === 'string' && payload.model.trim()
        ? payload.model.trim().slice(0, 80)
        : undefined;

  let reasoningEffort =
    typeof payload?.reasoningEffort === 'string' && payload.reasoningEffort.trim()
      ? payload.reasoningEffort.trim().toLowerCase().slice(0, 32)
      : typeof payload?.reasoning_effort === 'string' && payload.reasoning_effort.trim()
        ? payload.reasoning_effort.trim().toLowerCase().slice(0, 32)
        : typeof payload?.effort === 'string' && payload.effort.trim()
          ? payload.effort.trim().toLowerCase().slice(0, 32)
          : undefined;

  let clientSurface;
  let contextRemainingPercent;

  if (agent === 'agy') {
    clientSurface = detectAgySurface(payload?.transcriptPath || payload?.transcript_path);
  } else {
    const transcriptMeta = readCodexTranscriptMeta(
      payload?.transcript_path || payload?.transcriptPath
    );
    clientSurface = transcriptMeta.surface;
    if (!model && transcriptMeta.model) model = transcriptMeta.model;
    if (!reasoningEffort && transcriptMeta.effort) reasoningEffort = transcriptMeta.effort;
    contextRemainingPercent = transcriptMeta.contextRemainingPercent;

    if (!model || !reasoningEffort) {
      const defaults = readCodexConfigDefaults();
      if (!model && defaults.model) model = defaults.model;
      if (!reasoningEffort && defaults.effort) reasoningEffort = defaults.effort;
    }
  }

  const projectName = cwd ? path.basename(cwd) : agent.toUpperCase();

  return {
    agent,
    source: 'hook',
    clientSurface,
    model,
    reasoningEffort,
    contextRemainingPercent,
    eventType: mapEventType(cliEventName, payload),
    conversationId,
    turnId,
    title: `${agent === 'codex' ? 'Codex' : 'AGY'} · ${projectName}`,
    cwd,
    toolName,
    filePath: extractFilePath(payload),
    terminationReason,
    fullyIdle,
    confidence: 'high',
    timestamp: Date.now(),
  };
}

function sendOverPipe(pipeName, line) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      finish();
    }, 90);
    timer.unref();

    const socket = net.createConnection(pipeName);
    socket.on('connect', () => {
      socket.end(line + '\n', () => {
        clearTimeout(timer);
        finish();
      });
    });
    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });
  });
}

async function main() {
  try {
    const { data, truncated } = await readStdin(45);
    if (truncated) return;

    let payload = {};
    if (data && data.trim()) {
      try {
        payload = JSON.parse(data);
      } catch {
        // Drop malformed JSON instead of fabricating a fallback session
        return;
      }
    }
    const evt = buildMetadataEvent(CLI.agent, CLI.eventName, payload);
    if (!evt) return;
    await sendOverPipe(CLI.pipeName, JSON.stringify(evt));
  } catch {
    // Fail-open: never block the agent!
  } finally {
    clearTimeout(hardTimer);
    safeExit();
  }
}

main();
