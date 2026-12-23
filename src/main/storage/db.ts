import fs from 'node:fs';
import path from 'node:path';
import type {
  ClipboardSnippet,
  ProjectSnapshot,
  SshHostProfile,
  TaskItem,
  WatchedProcessRule,
} from '../../shared/types';

/**
 * Storage wrapper that prefers Node 22 built-in `node:sqlite` (zero native C++ build)
 * and transparently falls back to atomic JSON files if `node:sqlite` is unavailable
 * in the running Electron runtime.
 *
 * STRICT PRIVACY GUARANTEE:
 * AI Radar live sessions and AI chat transcripts are NEVER stored here.
 */

interface SqliteDbLike {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): Record<string, unknown> | undefined;
    all(...args: unknown[]): Array<Record<string, unknown>>;
  };
  close?: () => void;
}

export interface PersistedCollections {
  tasks: TaskItem[];
  watchedProcesses: WatchedProcessRule[];
  sshHosts: SshHostProfile[];
  snippets: ClipboardSnippet[];
  snapshots: ProjectSnapshot[];
}

export class WorkbenchDatabase {
  private db: SqliteDbLike | null = null;
  private readonly fallbackJsonPath: string;
  private mode: 'sqlite' | 'json' = 'json';

  constructor(private readonly userdataDir: string) {
    fs.mkdirSync(userdataDir, { recursive: true });
    this.fallbackJsonPath = path.join(userdataDir, 'workbench-data.json');
    this.initSqlite(path.join(userdataDir, 'workbench.db'));
  }

  public getMode(): 'sqlite' | 'json' {
    return this.mode;
  }

  private initSqlite(dbPath: string): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const sqlite = require('node:sqlite') as {
        DatabaseSync?: new (location: string) => SqliteDbLike;
      };
      if (!sqlite?.DatabaseSync) {
        return;
      }
      const instance = new sqlite.DatabaseSync(dbPath);
      instance.exec(`
        CREATE TABLE IF NOT EXISTS kv_collections (
          key TEXT PRIMARY KEY,
          json_value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      this.db = instance;
      this.mode = 'sqlite';
    } catch {
      this.db = null;
      this.mode = 'json';
    }
  }

  public loadCollection<K extends keyof PersistedCollections>(
    key: K,
    defaults: PersistedCollections[K]
  ): PersistedCollections[K] {
    if (this.db) {
      try {
        const row = this.db
          .prepare('SELECT json_value FROM kv_collections WHERE key = ?')
          .get(key);
        if (row && typeof row.json_value === 'string') {
          return JSON.parse(row.json_value) as PersistedCollections[K];
        }
        this.saveCollection(key, defaults);
        return defaults;
      } catch {
        return defaults;
      }
    }

    const all = this.readFallbackJson();
    if (all[key] !== undefined) {
      return all[key] as PersistedCollections[K];
    }
    all[key] = defaults;
    this.writeFallbackJson(all);
    return defaults;
  }

  public saveCollection<K extends keyof PersistedCollections>(
    key: K,
    value: PersistedCollections[K]
  ): void {
    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO kv_collections (key, json_value, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET json_value = excluded.json_value, updated_at = excluded.updated_at`
        )
        .run(key, JSON.stringify(value), Date.now());
      return;
    }

    const all = this.readFallbackJson();
    all[key] = value;
    this.writeFallbackJson(all);
  }

  private readFallbackJson(): Partial<PersistedCollections> {
    try {
      if (!fs.existsSync(this.fallbackJsonPath)) return {};
      return JSON.parse(
        fs.readFileSync(this.fallbackJsonPath, 'utf8')
      ) as Partial<PersistedCollections>;
    } catch {
      return {};
    }
  }

  private writeFallbackJson(data: Partial<PersistedCollections>): void {
    const tmp = `${this.fallbackJsonPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.fallbackJsonPath);
  }

  public close(): void {
    try {
      this.db?.close?.();
    } catch {
      // ignore
    }
  }
}
