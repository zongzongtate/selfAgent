import chokidar, { type FSWatcher } from 'chokidar';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDiyWidgetSandboxHtml,
  validateDiyWidgetManifest,
} from '../../shared/diy-widget-schema';
import type {
  DiyWidgetManifest,
  DiyWidgetPermission,
  LoadedDiyWidget,
} from '../../shared/types';

export class WidgetService {
  private watcher: FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private readonly grantsPath: string;
  private readonly backupsDir: string;

  constructor(
    private readonly widgetsDir: string,
    private readonly onReload: (widgets: LoadedDiyWidget[]) => void
  ) {
    fs.mkdirSync(widgetsDir, { recursive: true });
    const userdataRoot = path.dirname(widgetsDir);
    this.grantsPath = path.join(userdataRoot, 'widget-grants.json');
    this.backupsDir = path.join(userdataRoot, '.widget-backups');
    this.ensureDefaultGrantForSample();
  }

  private ensureDefaultGrantForSample(): void {
    const grants = this.readGrants();
    if (!grants['pomodoro-mini']) {
      grants['pomodoro-mini'] = ['notify', 'radar.read'];
      this.writeGrants(grants);
    }
  }

  private readGrants(): Record<string, DiyWidgetPermission[]> {
    try {
      if (!fs.existsSync(this.grantsPath)) return {};
      return JSON.parse(fs.readFileSync(this.grantsPath, 'utf8')) as Record<
        string,
        DiyWidgetPermission[]
      >;
    } catch {
      return {};
    }
  }

  private writeGrants(grants: Record<string, DiyWidgetPermission[]>): void {
    fs.mkdirSync(path.dirname(this.grantsPath), { recursive: true });
    const tmp = `${this.grantsPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(grants, null, 2), 'utf8');
    fs.renameSync(tmp, this.grantsPath);
  }

  public approveWidgetPermissions(
    widgetId: string,
    permissions: DiyWidgetPermission[]
  ): void {
    const grants = this.readGrants();
    grants[widgetId] = [...new Set(permissions)];
    this.writeGrants(grants);
    this.onReload(this.listWidgets());
  }

  public startWatching(): void {
    if (this.watcher) return;
    this.watcher = chokidar.watch(this.widgetsDir, {
      depth: 2,
      ignoreInitial: true,
    });
    const trigger = () => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.onReload(this.listWidgets());
      }, 220);
    };
    this.watcher.on('add', trigger);
    this.watcher.on('change', trigger);
    this.watcher.on('unlink', trigger);
  }

  public stopWatching(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.watcher) {
      void this.watcher.close();
      this.watcher = null;
    }
  }

  public listWidgets(): LoadedDiyWidget[] {
    if (!fs.existsSync(this.widgetsDir)) return [];
    const results: LoadedDiyWidget[] = [];
    const grants = this.readGrants();

    for (const entry of fs.readdirSync(this.widgetsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dirPath = path.join(this.widgetsDir, entry.name);
      const manifestPath = path.join(dirPath, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;

      try {
        const rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const checked = validateDiyWidgetManifest(rawManifest);
        if (!checked.valid) {
          results.push({
            manifest: {
              id: entry.name,
              name: entry.name,
              description: 'Manifest 校验失败',
              version: '0.0.0',
              apiVersion: 1,
              entry: 'index.html',
              defaultSize: { w: 4, h: 4 },
              permissions: [],
            },
            dirPath,
            htmlContent: '',
            valid: false,
            error: checked.errors.join('；'),
          });
          continue;
        }

        const manifest = checked.manifest;
        const entryFullPath = path.resolve(dirPath, manifest.entry);
        const rel = path.relative(dirPath, entryFullPath);
        if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(entryFullPath)) {
          results.push({
            manifest,
            dirPath,
            htmlContent: '',
            valid: false,
            error: `入口文件不存在或不安全: ${manifest.entry}`,
          });
          continue;
        }

        // Defeat Windows junctions / symlinks escaping widget directory
        const realDir = fs.realpathSync(dirPath);
        const realEntry = fs.realpathSync(entryFullPath);
        const realRel = path.relative(realDir, realEntry);
        if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
          results.push({
            manifest,
            dirPath,
            htmlContent: '',
            valid: false,
            error: '检测到符号链接/目录联接逃逸，已拒绝加载',
          });
          continue;
        }

        // Enforce explicit approved permission grants (hot-reload edits cannot silently escalate)
        const approved = new Set(grants[manifest.id] || []);
        const effectivePermissions = manifest.permissions.filter((p) => approved.has(p));
        const effectiveManifest: DiyWidgetManifest = {
          ...manifest,
          permissions: effectivePermissions,
        };

        const rawHtml = fs.readFileSync(realEntry, 'utf8');
        const sandboxedHtml = buildDiyWidgetSandboxHtml(
          rawHtml,
          effectiveManifest.id,
          effectivePermissions
        );

        results.push({
          manifest: effectiveManifest,
          dirPath: realDir,
          htmlContent: sandboxedHtml,
          valid: true,
        });
      } catch (err) {
        results.push({
          manifest: {
            id: entry.name,
            name: entry.name,
            description: '加载异常',
            version: '0.0.0',
            apiVersion: 1,
            entry: 'index.html',
            defaultSize: { w: 4, h: 4 },
            permissions: [],
          },
          dirPath,
          htmlContent: '',
          valid: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return results;
  }

  public installWidget(
    manifestInput: unknown,
    htmlContent: string
  ): { ok: boolean; widget?: LoadedDiyWidget; errors?: string[] } {
    const checked = validateDiyWidgetManifest(manifestInput);
    if (!checked.valid) {
      return { ok: false, errors: checked.errors };
    }
    const manifest: DiyWidgetManifest = checked.manifest;
    const targetDir = path.join(this.widgetsDir, manifest.id);
    // Keep backups OUTSIDE `widgetsDir` so chokidar & listWidgets never scan backup copies
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const backupDir = path.join(this.backupsDir, `${manifest.id}-${Date.now()}`);

    try {
      if (fs.existsSync(targetDir)) {
        fs.cpSync(targetDir, backupDir, { recursive: true });
      }
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(
        path.join(targetDir, 'manifest.json'),
        JSON.stringify(manifest, null, 2),
        'utf8'
      );
      const entryPath = path.resolve(targetDir, manifest.entry);
      fs.mkdirSync(path.dirname(entryPath), { recursive: true });
      fs.writeFileSync(entryPath, htmlContent, 'utf8');

      // Record explicit user-approved permissions on install
      const grants = this.readGrants();
      grants[manifest.id] = [...manifest.permissions];
      this.writeGrants(grants);

      const reloaded = this.listWidgets();
      const loaded = reloaded.find((w) => w.manifest.id === manifest.id);
      if (!loaded || !loaded.valid) {
        fs.rmSync(targetDir, { recursive: true, force: true });
        if (fs.existsSync(backupDir)) {
          fs.renameSync(backupDir, targetDir);
        }
        return { ok: false, errors: [loaded?.error || '安装后校验失败，已自动回滚'] };
      }
      if (fs.existsSync(backupDir)) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
      this.onReload(reloaded);
      return { ok: true, widget: loaded };
    } catch (err) {
      if (fs.existsSync(backupDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
        fs.renameSync(backupDir, targetDir);
      }
      return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
    }
  }

  public removeWidget(widgetId: string): { ok: boolean } {
    if (!/^[a-z0-9-_]{2,48}$/.test(widgetId)) return { ok: false };
    const targetDir = path.join(this.widgetsDir, widgetId);
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    const grants = this.readGrants();
    delete grants[widgetId];
    this.writeGrants(grants);
    this.onReload(this.listWidgets());
    return { ok: true };
  }

  public buildAgyWidgetGenPrompt(userRequirement: string): string {
    return [
      '请为 SelfTool Personal Desktop Workbench 生成一个独立 DIY Widget。',
      '严格只输出一个 JSON 代码块（不要任何额外解释），格式如下：',
      '```json',
      '{',
      '  "manifest": {',
      '    "id": "kebab-case-id",',
      '    "name": "中文展示名",',
      '    "description": "一句话说明",',
      '    "version": "1.0.0",',
      '    "apiVersion": 1,',
      '    "entry": "index.html",',
      '    "defaultSize": { "w": 4, "h": 4 },',
      '    "permissions": ["notify"],',
      '    "generatedByAgy": true',
      '  },',
      '  "html": "<!DOCTYPE html>...完整的自包含单文件 HTML+CSS+JS..."',
      '}',
      '```',
      '要求：',
      '1. permissions 只能从以下白名单挑选：clipboard.read, tasks.read, processes.read, radar.read, ssh.read, agy.ask, notify。',
      '2. html 必须是完全自包含的暗色工业风 UI（背景 #121722，文字 #eef2f8，强调色 #f59e0b），不得引用任何外部 CDN 脚本或字体。',
      '3. 可使用宿主注入的 window.SelfToolWidgetSDK（方法：notify({ title, body })、askAgy(prompt)、request("tasks.read" | "processes.read" | "radar.read" | "ssh.read" | "clipboard.read") 返回 Promise）。',
      `用户需求：${userRequirement}`,
    ].join('\n');
  }
}
