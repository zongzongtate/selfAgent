#!/usr/bin/env node
/**
 * SelfTool Radar Hook Forwarder (Codex & Antigravity Lifecycle Hooks)
 *
 * DESIGN GUARANTEES:
 * 1. Fail-open & non-blocking: always writes valid JSON `{}` to stdout and exits 0
 *    even if the SelfTool desktop app is closed, unreachable, or stdin is malformed.
 * 2. Minimal metadata forwarding: reads hook stdin JSON locally in memory, extracts ONLY
 *    lightweight operational metadata (agent, eventType, conversationId, turnId, cwd,
 *    toolName, filePath, sanitized terminationReason, fullyIdle) and NEVER forwards
 *    prompt text, responses, or secrets over the pipe.
 */

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TIMEOUT_MS = 140;
const MAX_STDIN_BYTES = 65536;

function safeExit() {
  try {
    process.stdout.write('{}\n');
  } catch {
    // ignore
  }
  process.exit(0);
}

const hardTimer = setTimeout(safeExit, TIMEOUT_MS + 35);
hardTimer.unref();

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
  if (name.includes('interrupt') || name.includes('cancel')) return 'turn_cancel';
  if (name.includes('error') || name.includes('fail')) return 'turn_error';
  if (
    name.includes('stop') ||
    name.includes('turn-complete') ||
    name.includes('turn_complete') ||
    name.includes('postinvocation')
  ) {
    if (name.includes('postinvocation')) return 'heartbeat';
    const reason = String(
      payload?.terminationReason || payload?.termination_reason || ''
    ).toLowerCase();
    if (reason.includes('cancel') || reason.includes('interrupt')) return 'turn_cancel';
    if (reason.includes('error') || reason.includes('fail')) return 'turn_error';
    return 'turn_complete';
  }
  return 'heartbeat';
}

function extractFilePath(payload) {
  const toolInput = payload?.tool_input || payload?.toolInput || payload?.arguments || {};
  const candidates = [
    payload?.filePath,
    payload?.file_path,
    toolInput?.Path,
    toolInput?.path,
    toolInput?.file_path,
    toolInput?.filePath,
    toolInput?.TargetFile,
    toolInput?.target_file,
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

  const cwdRaw =
    payload?.cwd ||
    payload?.workspace ||
    payload?.workspaceRoot ||
    payload?.workingDirectory ||
    process.cwd();
  const cwd = typeof cwdRaw === 'string' ? cwdRaw.slice(0, 300) : undefined;

  const toolNameRaw =
    payload?.toolName || payload?.tool_name || payload?.tool?.name || undefined;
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

  const projectName = cwd ? path.basename(cwd) : agent.toUpperCase();

  return {
    agent,
    source: 'hook',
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
    }, 85);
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
    const { agent, eventName, pipeName } = parseCliArgs(process.argv.slice(2));
    const { data, truncated } = await readStdin(40);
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
    const evt = buildMetadataEvent(agent, eventName, payload);
    if (!evt) return;
    await sendOverPipe(pipeName, JSON.stringify(evt));
  } catch {
    // Fail-open: never block the agent!
  } finally {
    clearTimeout(hardTimer);
    safeExit();
  }
}

main();
