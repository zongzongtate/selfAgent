import { describe, expect, it } from 'vitest';
import {
  detectClientSurface, formatReasoningEffortLabel, formatSurfaceLabel, getEffortBadgeTone,
  normalizeEffort, parseModelAndEffort,
} from '../src/shared/model-meta';
import {
  formatResetCountdown, getQuotaTone, parseAgyUsageOutput, parseCodexConfigSummary, parseCodexQuotaMetadata,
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

  it('uses official primary and secondary windows ahead of context, with turn overrides', () => {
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
        { window: '5h', label: '5小时剩余', remainingPercent: 64, resetAt: '2026-12-23T01:00:00.000Z' },
        { window: 'weekly', label: '周额度剩余', remainingPercent: 90, resetAt: '2026-12-24T00:00:00.000Z' },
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

  it('reports only last-turn context for sub2api and switches when official data arrives', () => {
    const input = { configToml, latestTokenInfo, latestRateLimits: { primary: null, secondary: null }, now };
    const fallback = parseCodexQuotaMetadata(input);
    expect(fallback).toMatchObject({
      agent: 'codex', available: true, source: 'codex_context_fallback', providerLabel: 'sub2api.huikaoedu.com',
      updatedAt: now, activeModel: 'gpt-5.4-codex', activeModelLabel: 'GPT-5.4 Codex', activeReasoningEffort: 'high',
      buckets: [{ window: 'context', remainingPercent: 38, detail: '已用 159k / 258k ctx' }],
    });
    expect(fallback.note).toMatch(/5 小时.*周额度.*自动切换/);
    expect(JSON.stringify(fallback)).not.toContain('private');
    expect(parseCodexQuotaMetadata({
      ...input, latestRateLimits: { primary: { used_percent: 0, window_minutes: 300 } },
    }).buckets).toMatchObject([{ window: '5h', remainingPercent: 100 }]);
  });

  it('accepts input tokens, preserves zero, and falls back to config per field', () => {
    const report = parseCodexQuotaMetadata({
      configToml, latestTurnContext: { model: 'o3' },
      latestTokenInfo: { model_context_window: 1000, last_token_usage: { input_tokens: 1500 } },
    });
    expect(report).toMatchObject({ activeModel: 'o3', activeReasoningEffort: 'high', buckets: [{ remainingPercent: 0 }] });
    expect(parseCodexQuotaMetadata({
      latestTokenInfo: { model_context_window: 1000, last_token_usage: { total_tokens: 0, input_tokens: 500 } },
    }).buckets[0].remainingPercent).toBe(100);
  });

  it('does not invent remaining quota for missing or invalid usage', () => {
    for (const info of [null, {}, { model_context_window: 0, last_token_usage: { total_tokens: 1 } },
      { model_context_window: 100, last_token_usage: { total_tokens: -1 } }]) {
      const report = parseCodexQuotaMetadata({ latestRateLimits: { primary: { used_percent: null } }, latestTokenInfo: info });
      expect(report).toMatchObject({ available: false, providerLabel: 'Codex', source: 'codex_context_fallback', buckets: [] });
    }
    expect(parseCodexQuotaMetadata({ configToml: 'model_provider = "relay"' }).providerLabel).toBe('relay');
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
