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

function codexBucket(limits: CodexQuotaInput['latestRateLimits']): QuotaBucket | undefined {
  if (!limits) return undefined;
  let primary: QuotaBucket | undefined;
  for (const key of ['secondary', ...Object.keys(limits).filter(key => key !== 'secondary')]) {
    const limit = record(limits[key]);
    if (!limit || !finite(limit.used_percent)) continue;
    const minutes = limit.window_minutes;
    const weekly = key === 'secondary' || limit.window === 'weekly' || (finite(minutes) && minutes >= 1440);
    if (!weekly && key !== 'primary') continue;
    const window = weekly ? 'weekly' : minutes == null || minutes === 300 ? '5h' : 'other';
    const bucket: QuotaBucket = {
      id: `codex-${key}`, group: 'Codex', window,
      label: windowLabel(window, finite(minutes) ? `${minutes}分钟剩余` : '剩余额度'),
      remainingPercent: percent(100 - limit.used_percent), resetAt: resetIso(limit.resets_at),
    };
    if (weekly) return bucket;
    primary = bucket;
  }
  return primary;
}

export function parseCodexQuotaMetadata(input: CodexQuotaInput): AgentQuotaReport {
  const config = parseCodexConfigSummary(input.configToml ?? '');
  const active = parseModelAndEffort(
    'codex', text(input.latestTurnContext?.model) ?? config.model,
    text(input.latestTurnContext?.effort) ?? config.reasoningEffort,
  );
  const official = codexBucket(input.latestRateLimits);
  return {
    agent: 'codex', updatedAt: input.now ?? Date.now(), buckets: official ? [official] : [], available: !!official,
    source: official ? 'codex_rate_limits' : 'unavailable',
    providerLabel: official ? 'OpenAI Codex 官方' : config.providerName || config.modelProvider || 'Codex',
    activeModel: active.model, activeModelLabel: active.modelLabel, activeReasoningEffort: active.reasoningEffort,
    note: official ? undefined : '未获取到官方周额度。如使用 Sub2API（如 sub2api.huikaoedu.com），请在设置中配置 Sub2API API Key，通过 /v1/usage 查询周额度。',
  };
}

const sub2ApiLabels = {
  weekly: '周额度剩余', daily: '日额度剩余', monthly: '月额度剩余', total: '剩余额度',
};

function sub2ApiBucket(
  group: string, period: keyof typeof sub2ApiLabels, raw: unknown,
): QuotaBucket | undefined {
  const data = record(raw);
  if (!data) return undefined;
  const limit = data.limit ?? data.total_quota;
  const used = data.used ?? data.used_quota;
  const remaining = finite(data.remaining) ? data.remaining
    : finite(limit) && finite(used) ? limit - used : undefined;
  let remainingPercent: number;
  let detail: string | undefined;
  if (finite(limit) && limit > 0 && finite(remaining)) {
    remainingPercent = percent(remaining / limit * 100);
    detail = `剩余 $${remaining.toFixed(2)} / $${limit.toFixed(2)}`;
  } else if (period === 'weekly' && finite(data.used_percent) && (limit == null || (finite(limit) && limit > 0))) {
    remainingPercent = percent(100 - data.used_percent);
  } else {
    return undefined;
  }
  return {
    id: `sub2api-${period}`, group, label: sub2ApiLabels[period],
    window: period === 'weekly' || period === 'daily' ? period : 'other',
    remainingPercent, resetAt: resetIso(data.reset_at ?? data.resets_at), detail,
  };
}

function sub2ApiQuota(data: Record<string, unknown>, group: string): QuotaBucket | undefined {
  const subscription = record(data.subscription);
  const quota = record(data.quota);
  const periodBucket = (period: 'weekly' | 'daily' | 'monthly') => {
    for (const source of [subscription, data]) {
      if (!source) continue;
      const bucket = sub2ApiBucket(group, period, source[period]) ?? sub2ApiBucket(group, period, {
        limit: source[`${period}_limit`] ?? source[`${period}_limit_usd`],
        used: source[`${period}_used`] ?? source[`${period}_usage_usd`],
        remaining: source[`${period}_remaining`],
        reset_at: source[`${period}_reset_at`],
      });
      if (bucket) return bucket;
    }
  };
  const weekly = periodBucket('weekly');
  if (weekly) return weekly;
  for (const limits of [quota, quota?.rate_limits, data.rate_limits]) {
    if (Array.isArray(limits)) {
      for (const entry of limits) {
        const window = record(entry)?.window;
        if (window !== '7d' && window !== 'weekly') continue;
        const bucket = sub2ApiBucket(group, 'weekly', entry);
        if (bucket) return bucket;
      }
    } else {
      const windows = record(limits);
      const bucket = sub2ApiBucket(group, 'weekly', windows?.weekly)
        ?? sub2ApiBucket(group, 'weekly', windows?.['7d']);
      if (bucket) return bucket;
    }
  }
  return periodBucket('daily') ?? periodBucket('monthly')
    ?? sub2ApiBucket(group, 'total', quota)
    ?? sub2ApiBucket(group, 'total', {
      limit: data.limit ?? data.total_quota, used: data.used ?? data.used_quota,
      remaining: data.remaining ?? data.balance, reset_at: data.reset_at ?? data.resets_at,
    });
}

export function parseSub2ApiUsageJson(rawJson: unknown, meta?: {
  providerLabel?: string; activeModel?: string; activeReasoningEffort?: string; now?: number;
}): AgentQuotaReport {
  const data = record(rawJson) ?? {};
  const subscription = record(data.subscription);
  const providerLabel = text(subscription?.plan_name) ?? text(subscription?.group_name)
    ?? text(subscription?.plan) ?? text(subscription?.group) ?? text(data.plan_name) ?? text(data.group_name)
    ?? text(data.plan) ?? text(data.group) ?? text(meta?.providerLabel) ?? 'Sub2API';
  const active = parseModelAndEffort('codex', meta?.activeModel, meta?.activeReasoningEffort);
  const bucket = sub2ApiQuota(data, providerLabel);
  return {
    agent: 'codex', source: 'sub2api', providerLabel, updatedAt: meta?.now ?? Date.now(),
    activeModel: active.model, activeModelLabel: active.modelLabel, activeReasoningEffort: active.reasoningEffort,
    available: !!bucket, buckets: bucket ? [bucket] : [],
    note: bucket ? undefined : finite(data.balance)
      ? `当前 Sub2API 账号为余额计费模式（余额 $${data.balance.toFixed(2)}），未配置周额度上限。`
      : '未获取到可用的 Sub2API 额度，请确认账号已配置周额度上限。',
  };
}
