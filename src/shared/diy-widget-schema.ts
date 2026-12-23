import type { DiyWidgetManifest, DiyWidgetPermission } from './types';

const allowed = new Set<DiyWidgetPermission>([
  'clipboard.read', 'clipboard.write', 'tasks.read', 'processes.read',
  'radar.read', 'ssh.read', 'agy.ask', 'notify',
]);

function isPermission(value: unknown): value is DiyWidgetPermission {
  return typeof value === 'string' && allowed.has(value as DiyWidgetPermission);
}

function isSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 12;
}

function safeEntry(entry: string): boolean {
  if (!entry.endsWith('.html') || entry.includes('..') ||
      /[\\:%?#<>"|*\u0000-\u001f]/.test(entry)) return false;
  return entry.replace(/^\.\//, '').split('/').every(part => part.length && part.trim() === part &&
    !part.endsWith('.') && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

export function validateDiyWidgetManifest(input: unknown):
  { valid: true; manifest: DiyWidgetManifest } | { valid: false; errors: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, errors: ['manifest 必须为对象'] };
  }
  const { id, name, version, apiVersion, entry, defaultSize, permissions, description = '',
    author, generatedByAgy } = input as Record<string, unknown>;
  const errors: string[] = [];
  if (typeof id !== 'string' || !/^[a-z0-9_-]{2,48}$/.test(id)) errors.push('id 格式无效');
  if (typeof name !== 'string' || !name.trim()) errors.push('name 不能为空');
  if (typeof version !== 'string' || !version.trim()) errors.push('version 不能为空');
  if (apiVersion !== 1) errors.push('apiVersion 必须为 1');
  if (typeof entry !== 'string' || !safeEntry(entry)) errors.push('entry 必须是安全的相对 .html 路径');
  if (typeof description !== 'string') errors.push('description 必须是字符串');
  if (author !== undefined && typeof author !== 'string') errors.push('author 必须是字符串');
  if (generatedByAgy !== undefined && typeof generatedByAgy !== 'boolean') errors.push('generatedByAgy 必须是布尔值');
  const { w, h } = (defaultSize ?? {}) as Record<string, unknown>;
  if (!isSize(w) || !isSize(h)) errors.push('defaultSize.w 和 h 必须为 2 至 12 的整数');
  if (!Array.isArray(permissions) || !Array.from(permissions).every(isPermission)) {
    errors.push('permissions 必须是授权范围内的权限数组');
  }
  if (errors.length) return { valid: false, errors };
  return {
    valid: true,
    manifest: {
      id, name, version, apiVersion, entry, description, defaultSize: { w, h },
      permissions: [...new Set(permissions as DiyWidgetPermission[])],
      ...(author === undefined ? {} : { author }),
      ...(generatedByAgy === undefined ? {} : { generatedByAgy }),
    } as DiyWidgetManifest,
  };
}

const csp = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  'img-src data:', 'font-src data:', "connect-src 'none'", "object-src 'none'",
  "frame-src 'none'", "worker-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');

// Host must use iframe sandbox="allow-scripts" and verify event.source and grants
// independently. Widget code can send messages without going through this SDK.
export function buildDiyWidgetSandboxHtml(
  rawHtml: string, widgetId: string, permissions: DiyWidgetPermission[],
): string {
  const config = JSON.stringify({ widgetId, permissions: permissions.filter(isPermission) })
    .replace(/</g, '\\u003c');
  const bootstrap = `<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<script>
(() => {
  'use strict';
  const { widgetId, permissions } = ${config};
  const pending = new Map();
  let seq = 0;
  for (const key of ['open', 'alert', 'confirm', 'prompt']) {
    Object.defineProperty(window, key, { value: () => null, configurable: false, writable: false });
  }
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || data?.type !== 'self-tool:widget-response' ||
        data.widgetId !== widgetId) return;
    const request = pending.get(data.requestId);
    if (!request) return;
    pending.delete(data.requestId);
    clearTimeout(request.timer);
    if (data.error) request.reject(new Error(String(data.error)));
    else request.resolve(data.result);
  });
  function request(action, payload) {
    return new Promise((resolve, reject) => {
      if (!permissions.includes(action) || action === 'clipboard.write') {
        reject(new Error('Permission denied'));
        return;
      }
      const requestId = widgetId + ':' + (++seq);
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('Widget request timed out'));
      }, 30000);
      pending.set(requestId, { resolve, reject, timer });
      try {
        window.parent.postMessage({ type: 'self-tool:widget-request', widgetId, requestId, action, payload }, '*');
      } catch (error) {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(error);
      }
    });
  }
  Object.defineProperty(window, 'SelfToolWidgetSDK', { value: Object.freeze({
    request, notify: message => request('notify', message), askAgy: prompt => request('agy.ask', prompt)
  }) });
})();
</script>`;
  // Prefix before any untrusted tokens, including malformed head tags or comments.
  return `<!doctype html><meta charset="utf-8">${bootstrap}\n${rawHtml.replace(/^\s*<!doctype\s+html\s*>/i, '')}`;
}
