import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseAgyUsageOutput,
  parseCodexConfigSummary,
  parseCodexQuotaMetadata,
  parseSub2ApiUsageJson,
} from '../../shared/quota-parser';
import type { AgentQuotaReport, QuotaSnapshot, Sub2ApiQuotaConfig } from '../../shared/types';

const CACHE_TTL_MS = 60_000;
const ROLLOUT_TAIL_BYTES = 64 * 1024;

export interface Sub2ApiSecretStore {
  getKey: () => string | null;
  hasKey: () => boolean;
}

function execFileAsync(
  exe: string,
  args: string[],
  timeout = 8000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(exe, args, { encoding: 'utf8', timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function normalizeSub2ApiUsageUrl(rawBaseUrl: string): string | null {
  const trimmed = (rawBaseUrl || '').trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const cleanPath = u.pathname.replace(/\/+$/, '');
    if (cleanPath.endsWith('/v1/usage')) {
      return `${u.origin}${cleanPath}`;
    }
    if (cleanPath.endsWith('/v1')) {
      return `${u.origin}${cleanPath}/usage`;
    }
    return `${u.origin}${cleanPath}/v1/usage`;
  } catch {
    return null;
  }
}

function findLatestCodexSessionFile(sessionsDir: string): string | null {
  if (!fs.existsSync(sessionsDir)) return null;
  let bestPath: string | null = null;
  let bestMtime = -1;

  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs > bestMtime) {
            bestMtime = st.mtimeMs;
            bestPath = full;
          }
        } catch {
          // ignore
        }
      }
    }
  };

  walk(sessionsDir, 0);
  return bestPath;
}

/**
 * Reads ONLY operational metadata (`turn_context` model/effort and `token_count.rate_limits`)
 * from the tail of the latest Codex session rollout JSONL. Never reads chat content.
 */
function readLatestCodexSessionMetadata(sessionsDir: string): {
  latestRateLimits: Record<string, unknown> | null;
  latestTurnContext: { model?: string; effort?: string } | null;
} {
  const latestFile = findLatestCodexSessionFile(sessionsDir);
  if (!latestFile) {
    return { latestRateLimits: null, latestTurnContext: null };
  }

  try {
    const st = fs.statSync(latestFile);
    if (!st.isFile() || st.size === 0) {
      return { latestRateLimits: null, latestTurnContext: null };
    }
    const fd = fs.openSync(latestFile, 'r');
    try {
      const len = Math.min(st.size, ROLLOUT_TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, Math.max(0, st.size - len));
      const lines = buf.toString('utf8').split(/\r?\n/);

      let latestRateLimits: Record<string, unknown> | null = null;
      let latestTurnContext: { model?: string; effort?: string } | null = null;

      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line) continue;

        if (!latestRateLimits && line.includes('"token_count"')) {
          try {
            const j = JSON.parse(line);
            if (
              j.type === 'event_msg' &&
              j.payload?.type === 'token_count' &&
              j.payload.rate_limits &&
              typeof j.payload.rate_limits === 'object'
            ) {
              latestRateLimits = j.payload.rate_limits as Record<string, unknown>;
            }
          } catch {
            // ignore boundary line
          }
        }

        if (!latestTurnContext && line.includes('"turn_context"')) {
          try {
            const j = JSON.parse(line);
            if (j.type === 'turn_context' && j.payload) {
              const model = typeof j.payload.model === 'string' ? j.payload.model : undefined;
              const effortRaw =
                j.payload.effort ||
                j.payload.reasoning_effort ||
                j.payload?.collaboration_mode?.settings?.reasoning_effort;
              const effort = typeof effortRaw === 'string' ? effortRaw : undefined;
              if (model || effort) {
                latestTurnContext = { model, effort };
              }
            }
          } catch {
            // ignore
          }
        }

        if (latestRateLimits && latestTurnContext) break;
      }

      return { latestRateLimits, latestTurnContext };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { latestRateLimits: null, latestTurnContext: null };
  }
}

export class QuotaService {
  private cached: QuotaSnapshot | null = null;
  private inFlight: Promise<QuotaSnapshot> | null = null;

  constructor(
    private readonly resolveAgyExe: () => Promise<string | null>,
    private readonly getSub2ApiConfig?: () => Sub2ApiQuotaConfig | undefined,
    private readonly sub2ApiSecrets?: Sub2ApiSecretStore,
    private readonly codexHomeOverride?: string
  ) {}

  private getCodexHome(): string {
    return this.codexHomeOverride || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  }

  private readCodexConfigToml(): string {
    try {
      const cfgPath = path.join(this.getCodexHome(), 'config.toml');
      if (fs.existsSync(cfgPath)) {
        return fs.readFileSync(cfgPath, 'utf8');
      }
    } catch {
      // ignore
    }
    return '';
  }

  public getSuggestedSub2ApiUrl(): string {
    const cfg = parseCodexConfigSummary(this.readCodexConfigToml());
    const name = (cfg.providerName || '').trim();
    if (name && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(name)) {
      return `https://${name}`;
    }
    return process.env.SUB2API_BASE_URL || '';
  }

  private resolveSub2ApiCredentials(): { usageUrl: string; apiKey: string; label: string } | null {
    const userCfg = this.getSub2ApiConfig?.();
    if (userCfg && userCfg.enabled === false) return null;

    const apiKey = (
      this.sub2ApiSecrets?.getKey() ||
      process.env.SUB2API_API_KEY ||
      ''
    ).trim();
    if (!apiKey) return null;

    const rawUrl = (userCfg?.baseUrl || this.getSuggestedSub2ApiUrl() || '').trim();
    const usageUrl = normalizeSub2ApiUsageUrl(rawUrl);
    if (!usageUrl) return null;

    let label = 'Sub2API';
    try {
      label = new URL(usageUrl).host;
    } catch {
      // keep default
    }
    return { usageUrl, apiKey, label };
  }

  public async querySub2ApiUsage(
    rawBaseUrl: string,
    apiKey: string,
    meta?: { providerLabel?: string; activeModel?: string; activeReasoningEffort?: string }
  ): Promise<{ ok: boolean; report: AgentQuotaReport; httpStatus?: number }> {
    const now = Date.now();
    const usageUrl = normalizeSub2ApiUsageUrl(rawBaseUrl);
    if (!usageUrl) {
      return {
        ok: false,
        report: {
          agent: 'codex',
          available: false,
          source: 'sub2api',
          providerLabel: meta?.providerLabel || 'Sub2API',
          buckets: [],
          error: 'Sub2API 地址格式不合法，请输入如 https://sub2api.huikaoedu.com',
          updatedAt: now,
        },
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(usageUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (!res.ok) {
        return {
          ok: false,
          httpStatus: res.status,
          report: {
            agent: 'codex',
            available: false,
            source: 'sub2api',
            providerLabel: meta?.providerLabel || new URL(usageUrl).host,
            buckets: [],
            error:
              res.status === 401 || res.status === 403
                ? `Sub2API 鉴权失败 (HTTP ${res.status})，请检查 API Key (sk-...)`
                : `Sub2API 额度接口返回 HTTP ${res.status}`,
            updatedAt: now,
          },
        };
      }

      const json = (await res.json()) as unknown;
      const report = parseSub2ApiUsageJson(json, {
        providerLabel: meta?.providerLabel || new URL(usageUrl).host,
        activeModel: meta?.activeModel,
        activeReasoningEffort: meta?.activeReasoningEffort,
        now,
      });
      return { ok: true, httpStatus: res.status, report };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        report: {
          agent: 'codex',
          available: false,
          source: 'sub2api',
          providerLabel: meta?.providerLabel || 'Sub2API',
          buckets: [],
          error: isAbort ? '请求 Sub2API /v1/usage 超时 (8s)' : '无法连接到 Sub2API 网关',
          updatedAt: now,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchAgyQuota(): Promise<AgentQuotaReport> {
    const now = Date.now();
    const exe = await this.resolveAgyExe();
    if (!exe) {
      return {
        agent: 'agy',
        available: false,
        source: 'unavailable',
        buckets: [],
        error: '未检测到 agy.exe，无法获取 AGY 账号剩余额度',
        updatedAt: now,
      };
    }

    const res = await execFileAsync(exe, ['usage', '--json'], 9000);
    if (!res.ok && !res.stdout.trim()) {
      return {
        agent: 'agy',
        available: false,
        source: 'unavailable',
        buckets: [],
        error: (res.stderr || 'agy usage 查询失败').trim().slice(0, 160),
        updatedAt: now,
      };
    }

    return parseAgyUsageOutput(res.stdout, now);
  }

  private async fetchCodexQuota(): Promise<AgentQuotaReport> {
    const now = Date.now();
    const configToml = this.readCodexConfigToml();
    const configSummary = parseCodexConfigSummary(configToml);
    const meta = readLatestCodexSessionMetadata(path.join(this.getCodexHome(), 'sessions'));
    const activeModel = meta.latestTurnContext?.model || configSummary.model;
    const activeReasoningEffort =
      meta.latestTurnContext?.effort || configSummary.reasoningEffort;

    // 1. Sub2API `/v1/usage` (weekly subscription/quota limit) when user configured API key
    const sub2 = this.resolveSub2ApiCredentials();
    if (sub2) {
      const queried = await this.querySub2ApiUsage(sub2.usageUrl, sub2.apiKey, {
        providerLabel: sub2.label,
        activeModel,
        activeReasoningEffort,
      });
      return queried.report;
    }

    // 2. Official OpenAI Codex rollout `rate_limits` (weekly) — NO context fallback
    return parseCodexQuotaMetadata({
      configToml,
      latestRateLimits: meta.latestRateLimits,
      latestTurnContext: meta.latestTurnContext,
      now,
    });
  }

  public getCached(): QuotaSnapshot | null {
    return this.cached;
  }

  public async getSnapshot(forceRefresh = false): Promise<QuotaSnapshot> {
    const now = Date.now();
    if (!forceRefresh && this.cached && now - this.cached.updatedAt < CACHE_TTL_MS) {
      return this.cached;
    }
    if (this.inFlight) return this.inFlight;

    this.inFlight = (async () => {
      const [agy, codex] = await Promise.all([
        this.fetchAgyQuota(),
        this.fetchCodexQuota(),
      ]);
      const snap: QuotaSnapshot = { agy, codex, updatedAt: Date.now() };
      this.cached = snap;
      this.inFlight = null;
      return snap;
    })();

    return this.inFlight;
  }
}
