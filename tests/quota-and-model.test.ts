import { describe, expect, it } from 'vitest';
import {
  detectClientSurface, formatReasoningEffortLabel, formatSurfaceLabel, getEffortBadgeTone,
  normalizeEffort, parseModelAndEffort,
} from '../src/shared/model-meta';
import {
  formatResetCountdown, getQuotaTone, parseAgyUsageOutput, parseCodexConfigSummary, parseCodexQuotaMetadata,
  parseSub2ApiUsageJson,
} from '../src/shared/quota-parser';
import { RadarEngine } from '../src/shared/radar-engine';
import type { IncomingRadarEvent } from '../src/shared/types';

const now = Date.parse('2026-12-23T00:00:00Z');
const reset = '2026-12-25T03:19:22Z';

describe('model metadata', () => {
  it.each([
    ['gemini-4-neon-medium', 'Gemini Neon', 'medium'],
    ['gemini-4-neon-xhigh', 'Gemini Neon', 'xhigh'],
    ['gemini-4-carbon-high', 'Gemini Carbon', 'high'],
    ['gemini-helium-low', 'Gemini Helium', 'low'],
    ['gemini-4-hydrogen-high', 'Gemini Hydrogen', 'high'],
    ['gemini-4-hydrogen-tiered-high', 'Gemini Hydrogen', 'high'],
    ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', undefined],
    ['gemini-pro-orchestrator', 'Orchestrator (Carbon)', undefined],
    ['claude-opus-5-5-high', 'Claude Opus 5.5', 'high'],
    ['claude-sonnet-5-5-medium', 'Claude Sonnet 5.5', 'medium'],
  ])('extracts AGY metadata for %s', (model, modelLabel, reasoningEffort) => {
    expect(parseModelAndEffort('agy', ` ${model} `)).toEqual({ model, modelLabel, reasoningEffort });
  });

  it.each([
    ['none', 'Off', 'neutral'], ['minimal', 'Min', 'neutral'], ['low', 'Low', 'sky'],
    ['medium', 'Medium', 'sky'], ['high', 'High', 'amber'], ['xhigh', 'XHigh', 'violet'],
    ['ultra', 'Ultra', 'violet'], ['persistent', 'Persistent', 'red'], ['max', 'Max', 'red'],
  ])('handles generic AGY suffix and presentation for %s', (effort, label, tone) => {
    const model = `new-family-${effort.toUpperCase()}`;
    expect(parseModelAndEffort('agy', model)).toEqual({ model, modelLabel: 'new-family', reasoningEffort: effort });
    expect(formatReasoningEffortLabel(effort)).toBe(label);
    expect(getEffortBadgeTone(effort)).toBe(tone);
  });

  it('normalizes aliases, unknown and empty effort, with explicit effort taking precedence', () => {
    expect(parseModelAndEffort('agy', 'gemini-4-neon-high', ' Extra_High ')).toMatchObject({
      modelLabel: 'Gemini Neon', reasoningEffort: 'xhigh',
    });
    expect(parseModelAndEffort('agy', 'new-high-v2').reasoningEffort).toBeUndefined();
    expect(['OFF', 'Min', 'med', 'x-high', 'maximum', ' Custom-Level ', ' '].map(normalizeEffort))
      .toEqual(['none', 'minimal', 'medium', 'xhigh', 'max', 'custom-level', undefined]);
    expect(formatReasoningEffortLabel('custom')).toBe('Custom');
    expect(formatReasoningEffortLabel()).toBe('');
    expect(getEffortBadgeTone()).toBe('neutral');
    expect(parseModelAndEffort('codex', undefined, 'HIGH')).toEqual({ reasoningEffort: 'high' });
  });

  it.each([
    ['gpt-6.3-astra', 'GPT-6.3 Astra'], ['gpt-5.4-codex', 'GPT-5.4 Codex'],
    ['o3', 'o3'], ['o4-mini', 'o4-mini'], ['relay-high', 'relay-high'],
  ])('formats Codex %s independently of effort', (model, modelLabel) => {
    expect(parseModelAndEffort('codex', model, ' Medium ')).toEqual({ model, modelLabel, reasoningEffort: 'medium' });
    expect(parseModelAndEffort('codex', model).reasoningEffort).toBeUndefined();
  });
});

describe('client surfaces', () => {
  it('recognizes specific AGY transcript directories before the desktop prefix', () => {
    expect(detectClientSurface('agy', { transcriptPath: 'C:\\.gemini\\Antigravity-cli\\a' })).toBe('cli');
    expect(detectClientSurface('agy', { transcriptPath: '/antigravity-ide/a' })).toBe('ide');
    expect(detectClientSurface('agy', { transcriptPath: '/antigravity/a' })).toBe('desktop');
    expect(detectClientSurface('agy')).toBeUndefined();
  });

  it('uses the Codex originator before considering vscode', () => {
    for (const originator of ['codex_cli_rs', 'codex_exec', 'EXEC']) {
      expect(detectClientSurface('codex', { originator, source: 'vscode' })).toBe('cli');
    }
    expect(detectClientSurface('codex', { originator: 'Codex Desktop' })).toBe('desktop');
    expect(detectClientSurface('codex', { source: 'vscode' })).toBe('desktop');
    expect(detectClientSurface('codex', { originator: 'unknown', source: 'vscode' })).toBeUndefined();
    expect(detectClientSurface('codex')).toBeUndefined();
  });

  it('formats localized names and agent-only fallbacks', () => {
    expect(formatSurfaceLabel('agy', 'desktop')).toBe('AGY 桌面版');
    expect(formatSurfaceLabel('codex', 'desktop')).toBe('Codex 桌面版');
    expect(formatSurfaceLabel('agy', 'cli')).toBe('AGY CLI');
    expect(formatSurfaceLabel('codex', 'cli')).toBe('Codex CLI');
    expect(formatSurfaceLabel('agy', 'ide')).toBe('AGY IDE');
    expect(formatSurfaceLabel('agy', 'managed')).toBe('工作台内嵌');
    expect(formatSurfaceLabel('agy')).toBe('AGY');
    expect(formatSurfaceLabel('codex')).toBe('Codex');
  });
});

describe('quota presentation', () => {
  it('counts down from ISO, seconds and milliseconds and handles expired or invalid dates', () => {
    expect(formatResetCountdown('2026-12-24T01:00:00Z', now)).toBe('1天1小时后重置');
    expect(formatResetCountdown(now / 1000 + 74 * 60, now)).toBe('1小时14分后重置');
    expect(formatResetCountdown(now + 18 * 60_000, now)).toBe('18分钟后重置');
    expect(formatResetCountdown(now + 59_999, now)).toBe('即将重置');
    expect(formatResetCountdown(0, now)).toBe('即将重置');
    for (const value of [undefined, '', 'invalid', '2026-02-30T12:00:00Z', Infinity, NaN, 1e25]) {
      expect(formatResetCountdown(value, now)).toBeUndefined();
    }
  });

  it('uses inclusive quota thresholds', () => {
    expect([100, 50, 49, 20, 19, 0].map(getQuotaTone)).toEqual(['ok', 'ok', 'warn', 'warn', 'danger', 'danger']);
  });
});

describe('AGY usage', () => {
  it('parses the usage --json envelope, group names, windows, fractions and reset times', () => {
    const raw = JSON.stringify({ command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly',
          remaining_fraction: 0.65, reset_time: reset, description: 'Weekly limit' },
        { id: 'gemini-5h', name: '5 Hour Limit Remaining', window: '5h',
          remaining_fraction: 0.876, reset_time: '2026-12-23T05:00:00Z', description: '' },
      ] },
      { name: 'Claude and GPT models', buckets: [
        { id: 'claude-5h', name: '5 Hour Limit Remaining', window: '5h',
          remaining_fraction: 0, reset_time: reset, description: '' },
      ] },
    ] } } });
    expect(parseAgyUsageOutput(raw, now)).toMatchObject({
      agent: 'agy', available: true, source: 'agy_cli', updatedAt: now,
      buckets: [
        { id: 'gemini-weekly', group: 'Gemini', window: 'weekly', label: '周额度剩余',
          remainingPercent: 65, resetAt: reset, detail: 'Weekly limit' },
        { id: 'gemini-5h', group: 'Gemini', window: '5h', label: '5小时剩余', remainingPercent: 88 },
        { group: 'Claude / GPT', window: '5h', remainingPercent: 0 },
      ],
    });
  });

  it('parses tabular usage and skips headers and invalid percentages', () => {
    const raw = `Group\tWindow\tRemaining\tReset\r\nGemini Models\tWeekly Limit Remaining\t65%\t${reset}\r\n`
      + 'Claude and GPT models\t5-Hour Limit Remaining\t0%\tinvalid\nother\tWeekly\tN/A';
    expect(parseAgyUsageOutput(raw).buckets).toMatchObject([
      { group: 'Gemini', label: '周额度剩余', remainingPercent: 65, resetAt: reset },
      { group: 'Claude / GPT', label: '5小时剩余', remainingPercent: 0, resetAt: undefined },
    ]);
    expect(parseAgyUsageOutput('Other\t15h\t55%').buckets[0].window).toBe('other');
  });

  it('clamps fractions and ignores malformed entries without exposing failed CLI output', () => {
    const buckets = [null, {}, { remaining_fraction: null }, { remaining_fraction: 1.2 }, { remaining_fraction: -0.1 }];
    const raw = JSON.stringify({ command: { data: { groups: [null, { name: 'Other', buckets }] } } });
    expect(parseAgyUsageOutput(raw).buckets.map(b => b.remainingPercent)).toEqual([100, 0]);
    for (const input of ['', '{broken', 'Please sign in', '{}']) {
      expect(parseAgyUsageOutput(input)).toMatchObject({ available: false, buckets: [], source: 'unavailable' });
    }
  });
});

describe('Codex quota metadata', () => {
  const configToml = `
    model_provider = "codex_local_access" # selected relay
    model = 'gpt-5.4-codex'
    model_reasoning_effort = "high"
    [model_providers.other]
    name = "ignored"
    [model_providers.codex_local_access]
    name = 'sub2api.huikaoedu.com'
    experimental_bearer_token = "private"
    [model_providers.codex_local_access.http_headers]
    Authorization = "Bearer private"
    name = "private"
    [profiles.alt]
    model = "ignored"
    model_reasoning_effort = "ignored"
  `;
  const latestTokenInfo = {
    model_context_window: 258_400, last_token_usage: { total_tokens: 159_200, input_tokens: 155_000 },
    total_token_usage: { total_tokens: 999_999 },
  };

  it('reads only the allowed root fields and selected provider display name', () => {
    expect(parseCodexConfigSummary(configToml)).toStrictEqual({
      modelProvider: 'codex_local_access', providerName: 'sub2api.huikaoedu.com',
      model: 'gpt-5.4-codex', reasoningEffort: 'high',
    });
    expect(parseCodexConfigSummary(`
      instructions = """
      model = "ignored"
      """
      model_provider = "my.relay"
      [model_providers."my.relay"] # comment
      name = "Relay #1" # display name
      [model_providers.other]
      name = "ignored"
    `)).toEqual({ modelProvider: 'my.relay', providerName: 'Relay #1' });
  });

  it('selects only the official secondary window and applies turn overrides', () => {
    const report = parseCodexQuotaMetadata({
      configToml, latestTokenInfo, now, latestTurnContext: { model: 'gpt-6.3-astra', effort: 'X-High' },
      latestRateLimits: {
        primary: { used_percent: 35.6, window_minutes: 300, resets_at: now / 1000 + 3600 },
        secondary: { used_percent: 10, window_minutes: 10080, resets_at: now / 1000 + 86400 },
      },
    });
    expect(report).toMatchObject({
      agent: 'codex', source: 'codex_rate_limits', available: true, providerLabel: 'OpenAI Codex 官方',
      updatedAt: now, activeModel: 'gpt-6.3-astra', activeModelLabel: 'GPT-6.3 Astra', activeReasoningEffort: 'xhigh',
      buckets: [
        { id: 'codex-secondary', window: 'weekly', label: '周额度剩余', remainingPercent: 90, resetAt: '2026-12-24T00:00:00.000Z' },
      ],
    });
    expect(report.note).toBeUndefined();
  });

  it('supports either window alone, clamps usage, and ignores invalid resets', () => {
    for (const [key, used_percent, remainingPercent] of [['primary', 105, 0], ['secondary', -10, 100]] as const) {
      const report = parseCodexQuotaMetadata({
        latestRateLimits: { [key]: { used_percent, resets_at: Infinity } },
      });
      expect(report).toMatchObject({
        available: true, source: 'codex_rate_limits', buckets: [{ remainingPercent, resetAt: undefined }],
      });
    }
  });

  it('ignores token usage when official limits are missing and suggests Sub2API settings', () => {
    const report = parseCodexQuotaMetadata({ configToml, latestTokenInfo, latestRateLimits: null, now });
    expect(report).toMatchObject({
      agent: 'codex', available: false, source: 'unavailable', providerLabel: 'sub2api.huikaoedu.com',
      updatedAt: now, activeModel: 'gpt-5.4-codex', activeModelLabel: 'GPT-5.4 Codex', activeReasoningEffort: 'high',
      buckets: [],
    });
    expect(report.note).toMatch(/设置.*Sub2API API Key.*\/v1\/usage.*周额度/);
    expect(JSON.stringify(report)).not.toMatch(/private|上下文|159k/);
  });

  it('falls back to primary and reads missing effort from config', () => {
    const report = parseCodexQuotaMetadata({
      configToml, latestTurnContext: { model: 'o3' }, latestTokenInfo,
      latestRateLimits: { primary: { used_percent: 0, window_minutes: 300 }, secondary: null },
    });
    expect(report).toMatchObject({
      activeModel: 'o3', activeReasoningEffort: 'high', buckets: [{ window: '5h', remainingPercent: 100 }],
    });
  });

  it('prefers explicitly weekly or long windows over a short primary window', () => {
    for (const window of [{ window: 'weekly' }, { window_minutes: 1440 }]) {
      const latestRateLimits = { primary: { used_percent: 50 }, custom: { ...window, used_percent: 15 } };
      expect(parseCodexQuotaMetadata({ latestRateLimits }).buckets)
        .toMatchObject([{ window: 'weekly', remainingPercent: 85 }]);
    }
  });

  it('does not invent quota for invalid official usage', () => {
    const latestRateLimits = { primary: { used_percent: null }, secondary: null };
    expect(parseCodexQuotaMetadata({ latestRateLimits, latestTokenInfo }))
      .toMatchObject({ available: false, providerLabel: 'Codex', source: 'unavailable', buckets: [] });
    expect(parseCodexQuotaMetadata({ configToml: 'model_provider = "relay"' }).providerLabel).toBe('relay');
  });
});

describe('Sub2API usage', () => {
  it('prefers subscription weekly remaining over usage, daily limits and total quota', () => {
    const report = parseSub2ApiUsageJson({
      subscription: {
        group_name: 'Pro', weekly: { limit: 500, used: 150, remaining: 354.8, reset_at: reset },
        daily: { limit: 100, used: 80 },
      },
      quota: { limit: 1000, remaining: 10 },
    }, { providerLabel: 'Relay', activeModel: 'gpt-5.4-codex', activeReasoningEffort: 'X_HIGH', now });
    expect(report).toMatchObject({
      agent: 'codex', available: true, source: 'sub2api', providerLabel: 'Pro', updatedAt: now,
      activeModel: 'gpt-5.4-codex', activeModelLabel: 'GPT-5.4 Codex', activeReasoningEffort: 'xhigh',
      buckets: [{
        id: 'sub2api-weekly', group: 'Pro', label: '周额度剩余', window: 'weekly',
        remainingPercent: 71, resetAt: reset, detail: '剩余 $354.80 / $500.00',
      }],
    });
  });

  it('falls back to daily then monthly when earlier subscription limits are disabled', () => {
    const monthly = { limit: 100, used: 25 };
    const subscription = { weekly: { limit: 0, remaining: 0 }, daily: { limit: 10, used: 10 }, monthly };
    expect(parseSub2ApiUsageJson({ subscription }).buckets)
      .toMatchObject([{ window: 'daily', label: '日额度剩余', remainingPercent: 0 }]);
    expect(parseSub2ApiUsageJson({ subscription: { monthly } }).buckets)
      .toMatchObject([{ window: 'other', label: '月额度剩余', remainingPercent: 75 }]);
  });

  it.each([
    { quota: { '7d': { limit: 50, used: 20 }, limit: 100, remaining: 0 } },
    { quota: { weekly: { limit: 50, remaining: 30 } } },
    { quota: { rate_limits: { weekly: { used_percent: 40 } } } },
    { quota: { weekly: { limit: 50, used_percent: 40 } } },
    { quota: { rate_limits: { '7d': { limit: 50, remaining: 30 } } } },
    { rate_limits: { '7d': { used_percent: 40 } } },
    { rate_limits: [{ window: '5h', used: 0, limit: 10 }, { window: '7d', used: 20, limit: 50 }] },
    { subscription: { weekly_limit_usd: 50, weekly_usage_usd: 20 } },
    { weekly_limit: 50, weekly_used: 20 },
    { weekly_limit: 50, weekly_remaining: 30 },
  ])('recognizes weekly quota form %#', data => {
    expect(parseSub2ApiUsageJson(data, { providerLabel: 'Relay' })).toMatchObject({
      available: true, providerLabel: 'Relay', buckets: [{ window: 'weekly', remainingPercent: 60 }],
    });
  });

  it.each([
    { quota: { remaining: 4, limit: 10 } },
    { quota: { total_quota: 10, used_quota: 6 } },
    { limit: 10, balance: 4 },
    { limit: 10, remaining: 4 },
  ])('reports total quota form %# when no weekly limit is available', data => {
    expect(parseSub2ApiUsageJson(data)).toMatchObject({
      available: true, providerLabel: 'Sub2API', buckets: [{ window: 'other', label: '剩余额度', remainingPercent: 40 }],
    });
  });

  it('explains a balance-only wallet without inventing a percentage', () => {
    const report = parseSub2ApiUsageJson({ balance: 12.5 });
    expect(report).toMatchObject({ available: false, source: 'sub2api', buckets: [] });
    expect(report.note).toContain('余额 $12.50');
    expect(report.note).toContain('未配置周额度上限');
  });

  it('rejects malformed responses without exposing their contents', () => {
    for (const input of [null, [], '{broken private', { error: 'private', token: 'private' },
      { subscription: { weekly: { limit: 10, used: NaN } } }, { quota: { weekly: { used_percent: Infinity } } }]) {
      const report = parseSub2ApiUsageJson(input);
      expect(report).toMatchObject({ available: false, source: 'sub2api', buckets: [], note: expect.any(String) });
      expect(JSON.stringify(report)).not.toContain('private');
    }
  });
});

describe('RadarEngine watcher priority', () => {
  const watcher = {
    agent: 'codex', conversationId: 'desktop', source: 'watcher', eventType: 'turn_start',
    timestamp: now, turnId: 'one', clientSurface: 'desktop', model: 'gpt-5.4-codex', reasoningEffort: 'MED',
  } as const;

  it('promotes a heuristic run to watcher and completes it exactly once', () => {
    const engine = new RadarEngine();
    engine.ingest({ ...watcher, source: 'heuristic' });
    const { run } = engine.ingest(watcher);
    expect(run).toMatchObject({ source: 'watcher', confidence: 'high', status: 'running' });
    expect(engine.ingest({ ...watcher, source: 'heuristic', eventType: 'heartbeat' }).run).toEqual(run);
    const complete = { ...watcher, eventType: 'turn_complete', timestamp: now + 1 } as const;
    expect(engine.ingest(complete)).toMatchObject({
      run: { source: 'watcher', status: 'completed_unseen', completedAt: now + 1 },
      notifications: [{ kind: 'completed' }],
    });
    expect(engine.ingest(complete).notifications).toEqual([]);
  });

  it.each(['hook', 'managed'] as const)('only fills missing metadata on a running %s turn', source => {
    const engine = new RadarEngine();
    const { run } = engine.ingest({
      agent: 'codex', conversationId: watcher.conversationId, source, eventType: 'turn_complete',
      turnId: 'one', timestamp: now, toolName: 'edit', filePath: 'main.ts', fullyIdle: false,
    });
    const update = { ...watcher, timestamp: now + 2, cwd: 'D:/project', toolName: 'read', filePath: 'other.ts' };
    const enriched = engine.ingest({ ...update, eventType: 'heartbeat' }).run;
    expect(enriched).toEqual({
      ...run, model: watcher.model, modelLabel: 'GPT-5.4 Codex', reasoningEffort: 'medium',
      clientSurface: 'desktop', cwd: 'D:/project', project: 'project',
    });
    expect(engine.ingest({ ...update, model: 'o3', reasoningEffort: 'high', cwd: 'D:/other' }).run).toEqual(enriched);
    expect(engine.ingest({ ...update, eventType: 'turn_complete' })).toEqual({ run: enriched, notifications: [] });
    expect(engine.getSnapshot().runs).toEqual([enriched]);
  });

  it.each(['hook', 'managed'] as const)('protects %s attention and completion until a newer turn', source => {
    const engine = new RadarEngine();
    for (const eventType of ['permission_request', 'turn_complete'] as const) {
      const { run } = engine.ingest({ ...watcher, source, eventType, toolName: 'edit', filePath: 'main.ts' });
      expect(run.status).toBe(eventType === 'permission_request' ? 'needs_attention' : 'completed_unseen');
      for (const type of ['heartbeat', 'turn_complete', 'turn_cancel', 'turn_start'] as const) {
        const update = { ...watcher, eventType: type, timestamp: now + 1, toolName: 'read', filePath: 'other.ts' };
        expect(engine.ingest(update)).toEqual({ run, notifications: [] });
      }
      expect(engine.ingest({ ...watcher, turnId: 'two' }).run).toEqual(run);
      expect(engine.getSnapshot().runs).toEqual([run]);
    }
    expect(engine.ingest({ ...watcher, turnId: 'two', timestamp: now + 2 }).run)
      .toMatchObject({ status: 'running', source: 'watcher', turnId: 'two', touchedFiles: [] });
  });
});

describe('RadarEngine metadata', () => {
  const event: IncomingRadarEvent = {
    agent: 'agy', source: 'managed', conversationId: 'temp', eventType: 'turn_start',
    timestamp: now, turnId: 'a', clientSurface: 'managed', model: 'gemini-4-neon-high', contextRemainingPercent: 75,
  };
  const metadata = {
    clientSurface: 'managed', model: 'gemini-4-neon-high', modelLabel: 'Gemini Neon',
    reasoningEffort: 'high', contextRemainingPercent: 75,
  };

  it('derives metadata from raw model, retains it on sparse events and accepts zero context', () => {
    const engine = new RadarEngine();
    expect(engine.ingest(event).run).toMatchObject(metadata);
    const heartbeat: IncomingRadarEvent = {
      agent: 'agy', source: 'hook', conversationId: 'temp', eventType: 'heartbeat', timestamp: now + 1,
    };
    expect(engine.ingest(heartbeat).run).toMatchObject(metadata);
    expect(engine.ingest({ ...heartbeat, reasoningEffort: 'MED', contextRemainingPercent: 0 }).run)
      .toMatchObject({ ...metadata, reasoningEffort: 'medium', contextRemainingPercent: 0 });
    engine.ingest({ ...event, timestamp: now - 1 });
    expect(engine.getSnapshot().runs[0].contextRemainingPercent).toBe(0);
  });

  it('honors explicit labels and efforts and re-parses the model on a new turn', () => {
    const engine = new RadarEngine();
    engine.ingest({ ...event, modelLabel: 'Custom', reasoningEffort: 'LOW' });
    expect(engine.getSnapshot().runs[0]).toMatchObject({ ...metadata, modelLabel: 'Custom', reasoningEffort: 'low' });
    const run = engine.ingest({ ...event, turnId: 'b', model: 'claude-sonnet-5-5-medium' }).run;
    expect(run).toMatchObject({ modelLabel: 'Claude Sonnet 5.5', reasoningEffort: 'medium' });
  });

  it('preserves all metadata when migrating to a new conversation ID', () => {
    const engine = new RadarEngine();
    engine.ingest(event);
    expect(engine.rekeyRun('agy', 'temp', 'real')).toBe(true);
    expect(engine.getSnapshot().runs).toMatchObject([{ ...metadata, id: 'agy:real', conversationId: 'real' }]);
  });

  it('fills gaps on an existing target while preserving its own metadata', () => {
    const engine = new RadarEngine();
    engine.ingest(event);
    engine.ingest({
      agent: 'agy', source: 'hook', conversationId: 'real', eventType: 'session_start',
      timestamp: now + 1, reasoningEffort: 'MAX', contextRemainingPercent: 0,
    });
    expect(engine.rekeyRun('agy', 'temp', 'real')).toBe(true);
    expect(engine.getSnapshot().runs).toMatchObject([{
      ...metadata, id: 'agy:real', source: 'managed', reasoningEffort: 'max', contextRemainingPercent: 0,
    }]);
  });

  it('merges Codex model and effort arriving separately and clears stale effort on model reset', () => {
    const engine = new RadarEngine();
    const start = { ...event, agent: 'codex', model: 'gpt-6.3-astra', clientSurface: 'desktop' } as const;
    engine.ingest(start);
    const result = engine.ingest({ ...start, eventType: 'heartbeat', model: undefined, reasoningEffort: 'X_HIGH' });
    expect(result.run).toMatchObject({ modelLabel: 'GPT-6.3 Astra', reasoningEffort: 'xhigh', clientSurface: 'desktop' });
    expect(engine.ingest({ ...start, turnId: 'b', model: 'o3' }).run.reasoningEffort).toBeUndefined();
  });
});
