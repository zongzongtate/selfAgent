import { parseModelAndEffort } from './model-meta';
import type { AgentQuotaReport, QuotaBucket } from './types';

function timestamp(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(text)) value = Number(text);
    else if (/^\d{4}-\d{2}-\d{2}(?:T|$)/i.test(text)) {
      const date = text.slice(0, 10);
      const day = new Date(date);
      if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(date)) return undefined;
      const ms = Date.parse(text);
      return Number.isFinite(ms) ? ms : undefined;
    }
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const ms = value < 1e12 ? value * 1000 : value;
  return Number.isFinite(new Date(ms).getTime()) ? ms : undefined;
}

function resetIso(value: unknown): string | undefined {
  const ms = timestamp(value);
  if (ms === undefined) return undefined;
  return typeof value === 'string' && value.includes('T') ? value.trim() : new Date(ms).toISOString();
}

export function formatResetCountdown(resetAt?: string | number, now = Date.now()): string | undefined {
  const ms = timestamp(resetAt);
  if (ms === undefined || !Number.isFinite(now)) return undefined;
  const minutes = Math.floor((ms - now) / 60_000);
  if (minutes < 1) return '即将重置';
  if (minutes < 60) return `${minutes}分钟后重置`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时${minutes % 60 ? `${minutes % 60}分` : ''}后重置`;
  return `${Math.floor(hours / 24)}天${hours % 24 ? `${hours % 24}小时` : ''}后重置`;
}

export function getQuotaTone(remainingPercent: number): 'ok' | 'warn' | 'danger' {
  return remainingPercent >= 50 ? 'ok' : remainingPercent >= 20 ? 'warn' : 'danger';
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function percent(value: number): number {
  return Math.round(Math.min(100, Math.max(0, value)));
}

function windowLabel(window: QuotaBucket['window'], fallback: string): string {
  if (window === '5h') return '5小时剩余';
  if (window === 'weekly') return '周额度剩余';
  return fallback;
}

function agyBucket(groupName: string, bucket: Record<string, unknown>): QuotaBucket | undefined {
  if (!finite(bucket.remaining_fraction)) return undefined;
  const group = groupName.replace(/^Gemini Models$/i, 'Gemini').replace(/^Claude and GPT models$/i, 'Claude / GPT');
  const name = text(bucket.name);
  const rawWindow = text(bucket.window) ?? name ?? '';
  const window = /(?:^|\D)5[ -]?h/i.test(rawWindow) ? '5h' : /week/i.test(rawWindow) ? 'weekly' : 'other';
  return {
    id: text(bucket.id) ?? `${group}:${rawWindow}`,
    group, window, label: windowLabel(window, name ?? (rawWindow || '剩余额度')),
    remainingPercent: percent(bucket.remaining_fraction * 100),
    resetAt: resetIso(bucket.reset_time),
    detail: text(bucket.description),
  };
}

export function parseAgyUsageOutput(rawStdout: string, now = Date.now()): AgentQuotaReport {
  const buckets: QuotaBucket[] = [];
  const raw = rawStdout.trim();
  if (raw.startsWith('{')) {
    try {
      const groups: unknown = JSON.parse(raw)?.command?.data?.groups;
      if (Array.isArray(groups)) {
        for (const group of groups) {
          const name = text(group?.name);
          if (!name || !Array.isArray(group.buckets)) continue;
          for (const entry of group.buckets) {
            const data = record(entry);
            const bucket = data && agyBucket(name, data);
            if (bucket) buckets.push(bucket);
          }
        }
      }
    } catch {
      // Do not echo CLI output or JSON parse errors into the report.
    }
  } else {
    for (const line of raw.split(/\r?\n/)) {
      const [group, name, remaining, reset_time] = line.split('\t').map(field => field.trim());
      if (!group || !name || !/^-?\d+(?:\.\d+)?%$/.test(remaining)) continue;
      const bucket = agyBucket(group, { name, remaining_fraction: Number(remaining.slice(0, -1)) / 100, reset_time });
      if (bucket) buckets.push(bucket);
    }
  }
  return {
    agent: 'agy', available: buckets.length > 0, source: buckets.length ? 'agy_cli' : 'unavailable',
    providerLabel: 'Antigravity', buckets, updatedAt: now,
    error: buckets.length ? undefined : '未获取到 AGY 额度数据',
  };
}

export function parseCodexConfigSummary(configToml: string): {
  modelProvider?: string; providerName?: string; model?: string; reasoningEffort?: string;
} {
  let modelProvider: string | undefined;
  let providerName: string | undefined;
  let model: string | undefined;
  let reasoningEffort: string | undefined;
  let topLevel = true;
  let selectedProvider = false;
  let multiline: string | undefined;
  for (const raw of configToml.split(/\r?\n/)) {
    const line = raw.trim();
    if (multiline) {
      if (line.includes(multiline)) multiline = undefined;
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const delimiter = line.match(/^[^=#]+=\s*("""|''')/)?.[1];
    if (delimiter) {
      if (line.indexOf(delimiter, line.indexOf(delimiter) + 3) < 0) multiline = delimiter;
      continue;
    }
    if (line.startsWith('[')) {
      topLevel = false;
      const section = line.match(/^\[\s*model_providers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*\]\s*(?:#.*)?$/);
      selectedProvider = !!section && (section[1] ?? section[2] ?? section[3]) === modelProvider;
      continue;
    }
    // Only decode the three root keys and the selected provider's display name.
    const match = topLevel
      ? line.match(/^(model_provider|model|model_reasoning_effort)\s*=\s*(.*)$/)
      : selectedProvider && line.match(/^(name)\s*=\s*(.*)$/);
    if (!match) continue;
    const literal = match[2].match(/^(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/);
    if (!literal) continue;
    let value: string | undefined;
    try {
      value = text(literal[2] ?? JSON.parse(`"${literal[1]}"`));
    } catch {
      continue;
    }
    switch (match[1]) {
      case 'model_provider': modelProvider = value; break;
      case 'model': model = value; break;
      case 'model_reasoning_effort': reasoningEffort = value; break;
      case 'name': providerName = value; break;
    }
  }
  return { modelProvider, providerName, model, reasoningEffort };
}

export interface CodexQuotaInput {
  configToml?: string;
  latestRateLimits?: Record<string, unknown> | null;
  latestTokenInfo?: Record<string, unknown> | null;
  latestTurnContext?: { model?: string; effort?: string } | null;
  now?: number;
}

function contextBucket(info: CodexQuotaInput['latestTokenInfo']): QuotaBucket | undefined {
  const size = info?.model_context_window;
  const usage = record(info?.last_token_usage);
  const total = usage?.total_tokens;
  const used = finite(total) && total >= 0 ? total : usage?.input_tokens;
  if (!finite(size) || size <= 0 || !finite(used) || used < 0) return undefined;
  const tokens = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
  return {
    id: 'codex-context', group: 'Codex', window: 'context', label: '上下文剩余',
    remainingPercent: percent(((size - used) / size) * 100),
    detail: `已用 ${tokens(used)} / ${tokens(size)} ctx`,
  };
}

export function parseCodexQuotaMetadata(input: CodexQuotaInput): AgentQuotaReport {
  const config = parseCodexConfigSummary(input.configToml ?? '');
  const active = parseModelAndEffort(
    'codex', text(input.latestTurnContext?.model) ?? config.model,
    text(input.latestTurnContext?.effort) ?? config.reasoningEffort,
  );
  const buckets: QuotaBucket[] = [];
  for (const key of ['primary', 'secondary'] as const) {
    const limit = record(input.latestRateLimits?.[key]);
    if (!limit || !finite(limit.used_percent)) continue;
    const minutes = limit.window_minutes ?? (key === 'primary' ? 300 : 10080);
    const window = minutes === 300 ? '5h' : minutes === 10080 ? 'weekly' : 'other';
    buckets.push({
      id: `codex-${key}`, group: 'Codex', window,
      label: windowLabel(window, finite(minutes) ? `${minutes}分钟剩余` : '剩余额度'),
      remainingPercent: percent(100 - limit.used_percent), resetAt: resetIso(limit.resets_at),
    });
  }
  const official = buckets.length > 0;
  if (!official) {
    const context = contextBucket(input.latestTokenInfo);
    if (context) buckets.push(context);
  }
  return {
    agent: 'codex', updatedAt: input.now ?? Date.now(), buckets, available: buckets.length > 0,
    source: official ? 'codex_rate_limits' : 'codex_context_fallback',
    providerLabel: official ? 'OpenAI Codex 官方' : config.providerName || config.modelProvider || 'Codex',
    activeModel: active.model, activeModelLabel: active.modelLabel, activeReasoningEffort: active.reasoningEffort,
    note: official ? undefined : '当前未收到官方 5 小时和周额度响应头。自定义中转可能不返回这些信息。上下文余量仅反映当前会话，收到官方额度后会自动切换。',
  };
}
