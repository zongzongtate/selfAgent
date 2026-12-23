import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ClipboardSnippet,
  GridLayoutItem,
  ProjectSnapshot,
  SshHostProfile,
  TaskItem,
  ThemeTokens,
  WatchedProcessRule,
  WorkbenchSettings,
} from '../../shared/types';
import { WorkbenchDatabase } from './db';

function todayIso(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const DEFAULT_THEMES: ThemeTokens[] = [
  {
    id: 'obsidian-amber',
    name: 'Obsidian Amber (默认工业暗色)',
    vars: {
      '--bg-canvas': '#0b0e14',
      '--bg-surface': '#121722',
      '--bg-elevated': '#182030',
      '--bg-hover': '#202b40',
      '--border-subtle': '#232f45',
      '--border-strong': '#334566',
      '--text-primary': '#eef2f8',
      '--text-secondary': '#9fb0c9',
      '--text-muted': '#677894',
      '--accent': '#f59e0b',
      '--accent-soft': 'rgba(245, 158, 11, 0.22)',
      '--ok': '#10b981',
      '--warn': '#f59e0b',
      '--danger': '#ef4444',
      '--info': '#38bdf8',
    },
  },
  {
    id: 'slate-cyan',
    name: 'Slate Cyan (冷色调终端)',
    vars: {
      '--bg-canvas': '#090d12',
      '--bg-surface': '#10161f',
      '--bg-elevated': '#16202e',
      '--bg-hover': '#1d2b3e',
      '--border-subtle': '#1f3044',
      '--border-strong': '#2f4966',
      '--text-primary': '#e8f1f8',
      '--text-secondary': '#94adc4',
      '--text-muted': '#5c758c',
      '--accent': '#22d3ee',
      '--accent-soft': 'rgba(34, 211, 238, 0.2)',
      '--ok': '#34d399',
      '--warn': '#fbbf24',
      '--danger': '#f87171',
      '--info': '#60a5fa',
    },
  },
  {
    id: 'paper-ink',
    name: 'Paper Ink (高对比浅色)',
    vars: {
      '--bg-canvas': '#f3f5f8',
      '--bg-surface': '#ffffff',
      '--bg-elevated': '#f8fafc',
      '--bg-hover': '#edf2f7',
      '--border-subtle': '#dce3ec',
      '--border-strong': '#b8c5d6',
      '--text-primary': '#0f172a',
      '--text-secondary': '#475569',
      '--text-muted': '#64748b',
      '--accent': '#0284c7',
      '--accent-soft': 'rgba(2, 132, 199, 0.16)',
      '--ok': '#059669',
      '--warn': '#d97706',
      '--danger': '#dc2626',
      '--info': '#2563eb',
    },
  },
];

export const DEFAULT_LAYOUT: GridLayoutItem[] = [
  { i: 'ai-radar', x: 0, y: 0, w: 4, h: 6, minW: 3, minH: 4 },
  { i: 'tasks-gantt', x: 4, y: 0, w: 8, h: 6, minW: 4, minH: 4 },
  { i: 'process-monitor', x: 0, y: 6, w: 6, h: 5, minW: 4, minH: 4 },
  { i: 'ssh-launcher', x: 6, y: 6, w: 3, h: 5, minW: 3, minH: 4 },
  { i: 'clipboard', x: 9, y: 6, w: 3, h: 5, minW: 3, minH: 4 },
  { i: 'agy-mini', x: 0, y: 11, w: 6, h: 5, minW: 4, minH: 4 },
  { i: 'snapshots', x: 6, y: 11, w: 3, h: 5, minW: 3, minH: 4 },
  { i: 'diy-studio', x: 9, y: 11, w: 3, h: 5, minW: 3, minH: 4 },
];

export const DEFAULT_TASKS: TaskItem[] = [
  {
    id: 'task-welcome-1',
    title: '体验 AI 实时雷达与 AGY 命令栏',
    note: '按 Alt+Space 呼出全局 AGY 命令栏；运行任意 Codex/AGY 对话观察顶部雷达实时状态，完成后阅后即消。',
    status: 'in_progress',
    priority: 'high',
    color: '#f59e0b',
    project: 'self-tool',
    pinned: true,
    startDate: todayIso(0),
    endDate: todayIso(2),
    progress: 45,
    dependsOn: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  },
  {
    id: 'task-welcome-2',
    title: '配置我的常用 SSH 服务器与快捷命令',
    note: '支持自动导入 ~/.ssh/config，给 PROD 主机打红标开启高危二次确认防呆。',
    status: 'todo',
    priority: 'medium',
    color: '#38bdf8',
    project: 'self-tool',
    pinned: false,
    startDate: todayIso(1),
    endDate: todayIso(4),
    progress: 10,
    dependsOn: ['task-welcome-1'],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  },
  {
    id: 'task-welcome-3',
    title: '用 AGY DIY Studio 生成第一个个人小组件',
    note: '例如：显存/磁盘快捷面板、每日倒计时或自定义业务看板，一键热加载到画布。',
    status: 'todo',
    priority: 'low',
    color: '#10b981',
    project: 'self-tool',
    pinned: false,
    startDate: todayIso(3),
    endDate: todayIso(6),
    progress: 0,
    dependsOn: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  },
];

export const DEFAULT_SNIPPETS: ClipboardSnippet[] = [
  {
    id: 'snip-debug-agy',
    title: '排错分析模板（带上下文变量）',
    content:
      '请分析 {{project}}（分支：{{git.branch}}，环境：{{environment}}）中的以下报错：\n\n```\n{{clipboard}}\n```\n\n请先定位根本原因，再给出最小改动修复方案。',
    category: 'AI Prompt',
    tags: ['debug', 'agy', 'template'],
    pinned: true,
    isTemplate: true,
    sendToAgyDefault: true,
    updatedAt: Date.now(),
  },
  {
    id: 'snip-worktree',
    title: '创建独立 Git Worktree（避免双 Agent 冲突）',
    content: 'git worktree add ../{{project}}-wt-{{date}} -b feat/wt-{{date}}',
    category: 'Git',
    tags: ['git', 'worktree'],
    pinned: true,
    isTemplate: true,
    updatedAt: Date.now(),
  },
  {
    id: 'snip-gpu-watch',
    title: '远端 GPU & 显存快速巡检',
    content: 'nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv',
    category: 'SSH',
    tags: ['gpu', 'linux'],
    pinned: false,
    isTemplate: false,
    updatedAt: Date.now(),
  },
];

export const DEFAULT_SSH_HOSTS: SshHostProfile[] = [
  {
    id: 'ssh-sample-dev',
    alias: 'dev-box',
    hostName: '192.168.1.100',
    user: 'ubuntu',
    port: 22,
    authMethod: 'default_key',
    env: 'DEV',
    group: '示例主机',
    pinned: true,
    fromSshConfig: false,
    monitorProcesses: false,
    presets: [
      { id: 'p-gpu', label: '查看 GPU', command: 'nvidia-smi', mode: 'background' },
      { id: 'p-ps', label: '查看进程 Top', command: 'ps aux --sort=-%cpu | head -n 15', mode: 'background' },
      { id: 'p-df', label: '磁盘空间', command: 'df -h', mode: 'background' },
    ],
  },
];

export class UserdataStore {
  public readonly userdataDir: string;
  public readonly widgetsDir: string;
  public readonly themesDir: string;
  public readonly layoutsDir: string;
  private readonly settingsPath: string;
  private readonly db: WorkbenchDatabase;

  constructor(userdataDir: string, defaultProjectDir?: string) {
    this.userdataDir = userdataDir;
    this.widgetsDir = path.join(this.userdataDir, 'widgets');
    this.themesDir = path.join(this.userdataDir, 'themes');
    this.layoutsDir = path.join(this.userdataDir, 'layouts');
    this.settingsPath = path.join(this.userdataDir, 'settings.json');

    fs.mkdirSync(this.widgetsDir, { recursive: true });
    fs.mkdirSync(this.themesDir, { recursive: true });
    fs.mkdirSync(this.layoutsDir, { recursive: true });

    this.db = new WorkbenchDatabase(this.userdataDir);
    this.ensureDefaultConfigs(defaultProjectDir || path.dirname(this.userdataDir));
  }

  public getDbMode(): 'sqlite' | 'json' {
    return this.db.getMode();
  }

  private ensureDefaultConfigs(projectRoot: string): void {
    if (!fs.existsSync(this.settingsPath)) {
      const defaults: WorkbenchSettings = {
        uiMode: 'simple',
        activeProject: 'self-tool',
        activeProjectDir: projectRoot,
        themeId: 'obsidian-amber',
        hudEnabled: true,
        hudEdge: 'right',
        hudAutoHide: false,
        shortcuts: {
          toggleMain: 'CommandOrControl+Shift+W',
          toggleCommandBar: 'Alt+Space',
          toggleHud: 'CommandOrControl+Shift+H',
        },
        agyCliPath: path.join(
          process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
          'agy',
          'bin',
          'agy.exe'
        ),
        agyDefaultMode: 'default',
        codexCliPath: this.detectDefaultCodexPath(),
        processPollIntervalMs: 4000,
        lanHub: {
          enabled: false,
          endpointUrl: '',
        },
        enabledWidgets: DEFAULT_LAYOUT.map((x) => x.i),
        layoutLocked: false,
      };
      this.writeJsonAtomic(this.settingsPath, defaults);
    }

    const themesFile = path.join(this.themesDir, 'themes.json');
    if (!fs.existsSync(themesFile)) {
      this.writeJsonAtomic(themesFile, DEFAULT_THEMES);
    }

    const layoutFile = path.join(this.layoutsDir, 'default.json');
    if (!fs.existsSync(layoutFile)) {
      this.writeJsonAtomic(layoutFile, DEFAULT_LAYOUT);
    }

    // Seed an example DIY custom widget so the user sees how easy userdata/widgets/ is
    const sampleDir = path.join(this.widgetsDir, 'pomodoro-mini');
    if (!fs.existsSync(sampleDir)) {
      fs.mkdirSync(sampleDir, { recursive: true });
      this.writeJsonAtomic(path.join(sampleDir, 'manifest.json'), {
        id: 'pomodoro-mini',
        name: '极简番茄计时器 (DIY示例)',
        description: '位于 userdata/widgets/pomodoro-mini 的自定义本地组件示例，支持热重载。',
        version: '1.0.0',
        apiVersion: 1,
        entry: 'index.html',
        defaultSize: { w: 3, h: 4 },
        permissions: ['notify', 'radar.read'],
        author: 'DIY Template',
      });
      fs.writeFileSync(
        path.join(sampleDir, 'index.html'),
        `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; }
  body { background: #121722; color: #eef2f8; padding: 14px; display: flex; flex-direction: column; gap: 10px; height: 100vh; justify-content: center; align-items: center; }
  .time { font-size: 38px; font-weight: 700; letter-spacing: 2px; font-variant-numeric: tabular-nums; color: #f59e0b; }
  .sub { font-size: 12px; color: #9fb0c9; }
  .row { display: flex; gap: 8px; }
  button { background: #1f2a3d; color: #eef2f8; border: 1px solid #334566; border-radius: 8px; padding: 6px 12px; cursor: pointer; font-size: 12px; }
  button:hover { background: #2b3a54; }
  button.primary { background: #f59e0b; color: #0b0e14; border-color: #f59e0b; font-weight: 600; }
</style>
</head>
<body>
  <div class="time" id="clock">25:00</div>
  <div class="sub" id="status">本地 DIY 示例组件 · 可在 userdata/widgets 中自由修改</div>
  <div class="row">
    <button class="primary" id="toggle">开始专注</button>
    <button id="reset">重置</button>
  </div>
  <script>
    let sec = 25 * 60;
    let timer = null;
    const clock = document.getElementById('clock');
    const toggle = document.getElementById('toggle');
    const reset = document.getElementById('reset');
    function render() {
      const m = String(Math.floor(sec / 60)).padStart(2, '0');
      const s = String(sec % 60).padStart(2, '0');
      clock.textContent = m + ':' + s;
    }
    toggle.onclick = () => {
      if (timer) {
        clearInterval(timer); timer = null; toggle.textContent = '继续专注';
      } else {
        toggle.textContent = '暂停';
        timer = setInterval(() => {
          sec = Math.max(0, sec - 1);
          render();
          if (sec === 0) {
            clearInterval(timer); timer = null; toggle.textContent = '开始专注';
            window.SelfToolWidgetSDK?.notify({ title: '番茄专注结束', body: '可以检查一下 AI 实时雷达的完成项了' });
          }
        }, 1000);
      }
    };
    reset.onclick = () => {
      if (timer) { clearInterval(timer); timer = null; }
      sec = 25 * 60; toggle.textContent = '开始专注'; render();
    };
    render();
  </script>
</body>
</html>`,
        'utf8'
      );
    }
  }

  private detectDefaultCodexPath(): string {
    const base = path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
      'OpenAI',
      'Codex',
      'bin'
    );
    try {
      if (fs.existsSync(base)) {
        const subdirs = fs.readdirSync(base, { withFileTypes: true });
        for (const d of subdirs) {
          if (d.isDirectory()) {
            const candidate = path.join(base, d.name, 'codex.exe');
            if (fs.existsSync(candidate)) return candidate;
          }
        }
      }
    } catch {
      // ignore
    }
    return 'codex';
  }

  public getSettings(): WorkbenchSettings {
    try {
      return JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as WorkbenchSettings;
    } catch {
      this.ensureDefaultConfigs(path.dirname(this.userdataDir));
      return JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as WorkbenchSettings;
    }
  }

  public saveSettings(patch: Partial<WorkbenchSettings>): WorkbenchSettings {
    const current = this.getSettings();
    const merged: WorkbenchSettings = {
      ...current,
      ...patch,
      shortcuts: { ...current.shortcuts, ...(patch.shortcuts || {}) },
      lanHub: { ...current.lanHub, ...(patch.lanHub || {}) },
    };
    this.writeJsonAtomic(this.settingsPath, merged);
    return merged;
  }

  public getThemes(): ThemeTokens[] {
    const file = path.join(this.themesDir, 'themes.json');
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as ThemeTokens[];
    } catch {
      return DEFAULT_THEMES;
    }
  }

  public saveThemes(themes: ThemeTokens[]): ThemeTokens[] {
    this.writeJsonAtomic(path.join(this.themesDir, 'themes.json'), themes);
    return themes;
  }

  public getLayouts(): Record<string, GridLayoutItem[]> {
    const result: Record<string, GridLayoutItem[]> = {};
    try {
      const files = fs.readdirSync(this.layoutsDir).filter((f) => f.endsWith('.json'));
      for (const f of files) {
        const name = f.replace(/\.json$/i, '');
        result[name] = JSON.parse(
          fs.readFileSync(path.join(this.layoutsDir, f), 'utf8')
        ) as GridLayoutItem[];
      }
    } catch {
      // ignore
    }
    if (!result.default) {
      result.default = DEFAULT_LAYOUT;
    }
    return result;
  }

  public saveLayout(name: string, items: GridLayoutItem[]): Record<string, GridLayoutItem[]> {
    const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'default';
    this.writeJsonAtomic(path.join(this.layoutsDir, `${safeName}.json`), items);
    return this.getLayouts();
  }

  public getTasks(): TaskItem[] {
    return this.db.loadCollection('tasks', DEFAULT_TASKS);
  }
  public saveTasks(tasks: TaskItem[]): TaskItem[] {
    this.db.saveCollection('tasks', tasks);
    return tasks;
  }

  public getWatchedProcesses(): WatchedProcessRule[] {
    return this.db.loadCollection('watchedProcesses', []);
  }
  public saveWatchedProcesses(rules: WatchedProcessRule[]): WatchedProcessRule[] {
    this.db.saveCollection('watchedProcesses', rules);
    return rules;
  }

  public getSshHosts(): SshHostProfile[] {
    return this.db.loadCollection('sshHosts', DEFAULT_SSH_HOSTS);
  }
  public saveSshHosts(hosts: SshHostProfile[]): SshHostProfile[] {
    this.db.saveCollection('sshHosts', hosts);
    return hosts;
  }

  public getSnippets(): ClipboardSnippet[] {
    return this.db.loadCollection('snippets', DEFAULT_SNIPPETS);
  }
  public saveSnippets(snippets: ClipboardSnippet[]): ClipboardSnippet[] {
    this.db.saveCollection('snippets', snippets);
    return snippets;
  }

  public getSnapshots(): ProjectSnapshot[] {
    return this.db.loadCollection('snapshots', []);
  }
  public saveSnapshots(snapshots: ProjectSnapshot[]): ProjectSnapshot[] {
    this.db.saveCollection('snapshots', snapshots);
    return snapshots;
  }

  public writeJsonAtomic(filePath: string, data: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  public close(): void {
    this.db.close();
  }
}
