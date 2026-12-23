import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAgyUsageOutput, parseCodexQuotaMetadata } from '../../shared/quota-parser';
import type { AgentQuotaReport, QuotaSnapshot } from '../../shared/types';

const CACHE_TTL_MS = 60_000;
const ROLLOUT_TAIL_BYTES = 64 * 1024;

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
    // Sort reverse-alphabetically so newest YYYY/MM/DD dirs are checked first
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
 * Reads ONLY operational metadata (`turn_context` model/effort and `token_count`
 * `rate_limits`/`info`) from the tail of the latest Codex session rollout JSONL.
 * Never reads or returns prompt/response message content.
 */
function readLatestCodexSessionMetadata(sessionsDir: string): {
  latestRateLimits: Record<string, unknown> | null;
  latestTokenInfo: Record<string, unknown> | null;
  latestTurnContext: { model?: string; effort?: string } | null;
} {
  const latestFile = findLatestCodexSessionFile(sessionsDir);
  if (!latestFile) {
    return { latestRateLimits: null, latestTokenInfo: null, latestTurnContext: null };
  }

  try {
    const st = fs.statSync(latestFile);
    if (!st.isFile() || st.size === 0) {
      return { latestRateLimits: null, latestTokenInfo: null, latestTurnContext: null };
    }
    const fd = fs.openSync(latestFile, 'r');
    try {
      const len = Math.min(st.size, ROLLOUT_TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, Math.max(0, st.size - len));
      const lines = buf.toString('utf8').split(/\r?\n/);

      let latestRateLimits: Record<string, unknown> | null = null;
      let latestTokenInfo: Record<string, unknown> | null = null;
      let latestTurnContext: { model?: string; effort?: string } | null = null;

      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line) continue;

        if ((!latestRateLimits || !latestTokenInfo) && line.includes('"token_count"')) {
          try {
            const j = JSON.parse(line);
            if (j.type === 'event_msg' && j.payload?.type === 'token_count') {
              if (!latestRateLimits && j.payload.rate_limits && typeof j.payload.rate_limits === 'object') {
                latestRateLimits = j.payload.rate_limits as Record<string, unknown>;
              }
              if (!latestTokenInfo && j.payload.info && typeof j.payload.info === 'object') {
                latestTokenInfo = j.payload.info as Record<string, unknown>;
              }
            }
          } catch {
            // ignore truncated boundary line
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

        if (latestRateLimits && latestTokenInfo && latestTurnContext) break;
      }

      return { latestRateLimits, latestTokenInfo, latestTurnContext };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { latestRateLimits: null, latestTokenInfo: null, latestTurnContext: null };
  }
}

export class QuotaService {
  private cached: QuotaSnapshot | null = null;
  private inFlight: Promise<QuotaSnapshot> | null = null;

  constructor(
    private readonly resolveAgyExe: () => Promise<string | null>,
    private readonly codexHomeOverride?: string
  ) {}

  private getCodexHome(): string {
    return this.codexHomeOverride || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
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

  private fetchCodexQuota(): AgentQuotaReport {
    const now = Date.now();
    const codexHome = this.getCodexHome();
    let configToml = '';
    try {
      const cfgPath = path.join(codexHome, 'config.toml');
      if (fs.existsSync(cfgPath)) {
        configToml = fs.readFileSync(cfgPath, 'utf8');
      }
    } catch {
      // ignore
    }

    const meta = readLatestCodexSessionMetadata(path.join(codexHome, 'sessions'));
    return parseCodexQuotaMetadata({
      configToml,
      latestRateLimits: meta.latestRateLimits,
      latestTokenInfo: meta.latestTokenInfo,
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
        Promise.resolve(this.fetchCodexQuota()),
      ]);
      const snap: QuotaSnapshot = { agy, codex, updatedAt: Date.now() };
      this.cached = snap;
      this.inFlight = null;
      return snap;
    })();

    return this.inFlight;
  }
}
