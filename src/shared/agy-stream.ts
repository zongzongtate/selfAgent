import type { AgyStreamEvent } from './types';

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

function str(...values: unknown[]): string | undefined {
  return values.find((v): v is string => typeof v === 'string' && v.length > 0);
}

function readText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(v => str(v, fields(v).text)).join('');
  const data = fields(value);
  return str(data.text, data.message, data.content, data.delta);
}

function statusOf(value?: string): AgyStreamEvent['status'] {
  switch (value?.trim().toUpperCase()) {
    case 'SUCCESS': case 'COMPLETED': case 'OK': return 'SUCCESS';
    case 'ERROR': case 'FAILED': case 'FAILURE': case 'PERMISSION_DENIED': return 'ERROR';
    case 'WAITING': case 'WAITING_FOR_PERMISSION': case 'PERMISSION_REQUIRED': return 'WAITING';
    case 'CANCELED': case 'CANCELLED': return 'CANCELED';
    case 'RUNNING': case 'ACTIVE': case 'IN_PROGRESS': return 'RUNNING';
    default: return undefined;
  }
}

export function parseAgyStreamLine(line: string, sessionKey: string, now = Date.now()): AgyStreamEvent | null {
  if (!line.trim()) return null;
  const base = { sessionKey, timestamp: now };
  let raw: unknown;
  try {
    raw = JSON.parse(line.trim());
  } catch {
    return { ...base, type: 'raw', text: line, raw: line };
  }
  const root = fields(raw);
  const kind = str(root.event, root.type, root.kind)?.toLowerCase() ?? '';
  const item = kind.startsWith('item.');
  const data = { ...root, ...fields(root.data), ...fields(root.payload),
    ...fields(item ? root.item : root[kind]) };
  const conversationId = str(data.conversation_id, data.conversationId, data.session_id,
    data.sessionId, data.thread_id, data.threadId);
  const tool = fields(data.tool_info ?? data.tool_call ?? data.tool);
  const toolName = str(data.tool_name, data.toolName, tool.name, data.tool, data.name,
    item ? data.type : undefined);
  const text = str(data.text_delta, data.textDelta, readText(data.delta), data.text,
    readText(data.content), readText(data.message), readText(fields(data.message).content),
    data.thought, data.response, data.output, data.aggregated_output, tool.output,
    readText(tool.error), data.command, data.result);
  const error = str(readText(data.error), data.reason);
  const status = statusOf(str(data.status, data.state, data.subtype));
  const event = { ...base, raw, conversationId, text };
  switch (kind) {
    case 'init': case 'thread.started': case 'session_start':
      return { ...event, type: 'init' };
    case 'turn.started': return { ...event, type: 'status', status: 'RUNNING' };
    case 'turn.completed': return { ...event, type: 'result', status: 'SUCCESS' };
    case 'turn.failed': case 'error':
      return { ...event, type: 'error', status: 'ERROR', text: error ?? text };
    case 'result': {
      let finalStatus = status ?? statusOf(str(data.result));
      if (finalStatus !== 'WAITING' && finalStatus !== 'CANCELED' &&
          (data.is_error === true || data.success === false || data.error)) finalStatus = 'ERROR';
      return { ...event, type: 'result', status: finalStatus ?? 'ERROR', text: error ?? text };
    }
    case 'status': return { ...event, type: 'status', status: status ?? statusOf(text) };
    case 'permission_request': return { ...event, type: 'status', status: 'WAITING' };
    case 'delta': case 'text': case 'message': case 'content_block_delta':
      return { ...event, type: 'delta' };
    case 'thought': case 'thinking': case 'reasoning':
      return { ...event, type: 'thought' };
    case 'tool_use': case 'tool_call': return { ...event, type: 'tool_call', toolName };
    case 'tool_result': return { ...event, type: 'tool_result', toolName, text: error ?? text };
    case 'step_update': case 'item.started': case 'item.updated': case 'item.completed': {
      const step = str(data.step_type, data.stepType, data.type)?.toLowerCase();
      if (step === 'thought' || step === 'thinking' || step === 'reasoning' || data.thought) {
        return { ...event, type: 'thought' };
      }
      if (step === 'agent_message' || step === 'agent_response') {
        return { ...event, type: text ? 'delta' : 'status' };
      }
      if (item || step?.startsWith('tool') || data.tool_name || data.tool_info) {
        const done = kind === 'item.completed' || step === 'tool_result' ||
          /^(done|completed|failed|error)$/i.test(str(data.state, data.status) ?? '');
        return { ...event, type: done ? 'tool_result' : 'tool_call', toolName };
      }
      return text ? { ...event, type: 'delta' } : { ...event, type: 'status', status };
    }
    default: return { ...event, type: 'raw', text: line };
  }
}

export function isAgyRunTrulySuccessful(events: AgyStreamEvent[], exitCode: number | null): {
  ok: boolean; status: 'SUCCESS' | 'ERROR' | 'WAITING' | 'CANCELED'; reason?: string;
} {
  // A zero process exit alone cannot establish that the turn finished.
  const terminal = [...events].reverse().find(event =>
    event.type === 'result' || event.type === 'error' ||
    (event.type === 'status' && event.status && event.status !== 'RUNNING'));
  if (terminal?.type === 'error' || terminal?.status === 'ERROR') {
    return { ok: false, status: 'ERROR', reason: terminal.text || '执行失败' };
  }
  if (terminal?.status === 'WAITING' || terminal?.status === 'CANCELED') {
    return { ok: false, status: terminal.status, reason: terminal.text || terminal.status };
  }
  if (exitCode !== 0) {
    return { ok: false, status: 'ERROR', reason: exitCode === null ? '进程异常终止' : `退出码 ${exitCode}` };
  }
  if (terminal?.status !== 'SUCCESS') return { ok: false, status: 'ERROR', reason: '缺少成功结束事件' };
  return { ok: true, status: 'SUCCESS' };
}
