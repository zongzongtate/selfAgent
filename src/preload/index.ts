import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgyMode,
  AgyStreamEvent,
  ClipboardSnippet,
  FocusModeState,
  GridLayoutItem,
  HookStatusReport,
  IncomingRadarEvent,
  LoadedDiyWidget,
  ProcessInfo,
  ProjectSnapshot,
  QuotaSnapshot,
  RadarSnapshot,
  SshExecResult,
  SshHostProfile,
  TaskItem,
  TemplateContextVars,
  ThemeTokens,
  WatchedProcessRule,
  WorkbenchBootstrapData,
  WorkbenchSettings,
} from '../shared/types';

export interface WorkbenchApi {
  bootstrap: () => Promise<WorkbenchBootstrapData>;
  windowControl: (
    action:
      | 'minimize'
      | 'maximize'
      | 'close'
      | 'hide'
      | 'show-main'
      | 'toggle-command'
      | 'toggle-hud'
      | 'hud-pill'
      | 'hud-mini'
      | 'hud-hover-leave'
      | 'hud-expand'
      | 'hud-collapse'
  ) => Promise<void>;
  openPathInExplorer: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;

  saveSettings: (patch: Partial<WorkbenchSettings>) => Promise<WorkbenchSettings>;
  saveThemes: (themes: ThemeTokens[]) => Promise<ThemeTokens[]>;
  saveLayout: (name: string, items: GridLayoutItem[]) => Promise<Record<string, GridLayoutItem[]>>;

  saveTasks: (tasks: TaskItem[]) => Promise<TaskItem[]>;
  toggleTaskStatus: (taskId: string) => Promise<TaskItem[]>;
  saveWatchedProcesses: (rules: WatchedProcessRule[]) => Promise<WatchedProcessRule[]>;

  listProcesses: () => Promise<ProcessInfo[]>;
  terminateProcess: (
    pid: number,
    expectedCreateTime?: string
  ) => Promise<{ ok: boolean; error?: string }>;

  saveSshHosts: (hosts: SshHostProfile[]) => Promise<SshHostProfile[]>;
  importSshConfig: () => Promise<SshHostProfile[]>;
  pickSshIdentityFile: () => Promise<{ canceled: boolean; filePath?: string }>;
  saveSshPassword: (
    hostId: string,
    password: string
  ) => Promise<{ ok: boolean; persisted: boolean }>;
  deleteSshPassword: (hostId: string) => Promise<{ ok: boolean }>;
  testSshConnection: (
    hostId: string
  ) => Promise<{ ok: boolean; latencyMs: number; message: string }>;
  sshOpenTerminal: (
    hostId: string,
    initialCommand?: string
  ) => Promise<{
    ok: boolean;
    blocked?: boolean;
    reasons?: string[];
    error?: string;
    passwordCopied?: boolean;
  }>;
  sshRunCommand: (hostId: string, command: string) => Promise<SshExecResult>;

  saveSnippets: (snippets: ClipboardSnippet[]) => Promise<ClipboardSnippet[]>;
  clipboardRead: () => Promise<string>;
  clipboardWrite: (text: string) => Promise<void>;
  resolveTemplate: (
    template: string,
    overrides: Partial<TemplateContextVars>
  ) => Promise<{ rendered: string; vars: TemplateContextVars }>;

  saveSnapshots: (snapshots: ProjectSnapshot[]) => Promise<ProjectSnapshot[]>;
  runSnapshotCommand: (
    snapshotId: string,
    commandIndex: number
  ) => Promise<{ ok: boolean; error?: string }>;

  getRadarSnapshot: () => Promise<RadarSnapshot>;
  getQuotaSnapshot: () => Promise<QuotaSnapshot>;
  refreshQuotaSnapshot: () => Promise<QuotaSnapshot>;
  saveSub2ApiKey: (
    apiKey: string,
    baseUrl?: string
  ) => Promise<{ ok: boolean; persisted: boolean }>;
  deleteSub2ApiKey: () => Promise<{ ok: boolean }>;
  testSub2ApiQuota: (
    baseUrl: string,
    apiKeyInput?: string
  ) => Promise<{ ok: boolean; message: string }>;
  dismissRadarRun: (runId: string) => Promise<RadarSnapshot>;
  dismissCompletedRuns: () => Promise<RadarSnapshot>;
  setFocusMode: (patch: Partial<FocusModeState>) => Promise<RadarSnapshot>;
  injectTestRadarEvent: (event: IncomingRadarEvent) => Promise<RadarSnapshot>;

  getGitDiffSummary: (cwd: string) => Promise<string>;
  createGitWorktree: (
    cwd: string,
    branchName: string
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;

  getHookStatus: () => Promise<HookStatusReport>;
  installHooks: (target: 'codex' | 'agy' | 'both') => Promise<HookStatusReport>;
  uninstallHooks: (target: 'codex' | 'agy' | 'both') => Promise<HookStatusReport>;
  runHookSmokeTest: (
    agent: 'codex' | 'agy',
    eventName: string
  ) => Promise<{ exitCode: number | null; stdout: string; durationMs: number }>;

  getCliStatus: () => Promise<WorkbenchBootstrapData['cliStatus']>;
  startAgyRun: (opts: {
    sessionKey: string;
    prompt: string;
    cwd: string;
    mode?: AgyMode;
    conversationId?: string;
    title?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  startCodexRun: (opts: {
    sessionKey: string;
    prompt: string;
    cwd: string;
    title?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  cancelAgentRun: (sessionKey: string) => Promise<boolean>;

  listDiyWidgets: () => Promise<LoadedDiyWidget[]>;
  installDiyWidget: (
    manifest: unknown,
    htmlContent: string
  ) => Promise<{ ok: boolean; widget?: LoadedDiyWidget; errors?: string[] }>;
  removeDiyWidget: (widgetId: string) => Promise<{ ok: boolean }>;
  buildAgyWidgetGenPrompt: (requirement: string) => Promise<string>;
  notifySimple: (title: string, body: string) => Promise<void>;

  onRadarUpdated: (cb: (snapshot: RadarSnapshot) => void) => () => void;
  onQuotaUpdated: (cb: (snapshot: QuotaSnapshot) => void) => () => void;
  onAgyStream: (cb: (event: AgyStreamEvent) => void) => () => void;
  onDiyWidgetsReloaded: (cb: (widgets: LoadedDiyWidget[]) => void) => () => void;
  onHudDataUpdated: (
    cb: (data: {
      sshHosts: SshHostProfile[];
      snippets: ClipboardSnippet[];
      tasks?: TaskItem[];
    }) => void
  ) => () => void;
  onTasksUpdated: (cb: (tasks: TaskItem[]) => void) => () => void;
  onHudModeChanged: (cb: (mode: 'pill' | 'mini' | 'expanded') => void) => () => void;
  onThemeUpdated: (
    cb: (data: { theme: ThemeTokens; fontScale: 'normal' | 'large' }) => void
  ) => () => void;
}

function subscribe<T>(channel: string, cb: (data: T) => void): () => void {
  const listener = (_ev: Electron.IpcRendererEvent, data: T) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: WorkbenchApi = {
  bootstrap: () => ipcRenderer.invoke('workbench:bootstrap'),
  windowControl: (action) => ipcRenderer.invoke('workbench:window-control', action),
  openPathInExplorer: (targetPath) => ipcRenderer.invoke('workbench:open-path', targetPath),

  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  saveThemes: (themes) => ipcRenderer.invoke('themes:save', themes),
  saveLayout: (name, items) => ipcRenderer.invoke('layout:save', name, items),

  saveTasks: (tasks) => ipcRenderer.invoke('tasks:save', tasks),
  toggleTaskStatus: (taskId) => ipcRenderer.invoke('tasks:toggle-status', taskId),
  saveWatchedProcesses: (rules) => ipcRenderer.invoke('watchlist:save', rules),

  listProcesses: () => ipcRenderer.invoke('processes:list'),
  terminateProcess: (pid, expectedCreateTime) =>
    ipcRenderer.invoke('processes:terminate', pid, expectedCreateTime),

  saveSshHosts: (hosts) => ipcRenderer.invoke('ssh:save-hosts', hosts),
  importSshConfig: () => ipcRenderer.invoke('ssh:import-config'),
  pickSshIdentityFile: () => ipcRenderer.invoke('ssh:pick-identity-file'),
  saveSshPassword: (hostId, password) => ipcRenderer.invoke('ssh:save-password', hostId, password),
  deleteSshPassword: (hostId) => ipcRenderer.invoke('ssh:delete-password', hostId),
  testSshConnection: (hostId) => ipcRenderer.invoke('ssh:test-connection', hostId),
  sshOpenTerminal: (hostId, initialCommand) =>
    ipcRenderer.invoke('ssh:open-terminal', hostId, initialCommand),
  sshRunCommand: (hostId, command) => ipcRenderer.invoke('ssh:run-command', hostId, command),

  saveSnippets: (snippets) => ipcRenderer.invoke('snippets:save', snippets),
  clipboardRead: () => ipcRenderer.invoke('clipboard:read'),
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard:write', text),
  resolveTemplate: (template, overrides) =>
    ipcRenderer.invoke('clipboard:resolve-template', template, overrides),

  saveSnapshots: (snapshots) => ipcRenderer.invoke('snapshots:save', snapshots),
  runSnapshotCommand: (snapshotId, commandIndex) =>
    ipcRenderer.invoke('snapshots:run-cmd', snapshotId, commandIndex),

  getRadarSnapshot: () => ipcRenderer.invoke('radar:get'),
  getQuotaSnapshot: () => ipcRenderer.invoke('quota:get'),
  refreshQuotaSnapshot: () => ipcRenderer.invoke('quota:refresh'),
  saveSub2ApiKey: (apiKey, baseUrl) =>
    ipcRenderer.invoke('quota:save-sub2api-key', apiKey, baseUrl),
  deleteSub2ApiKey: () => ipcRenderer.invoke('quota:delete-sub2api-key'),
  testSub2ApiQuota: (baseUrl, apiKeyInput) =>
    ipcRenderer.invoke('quota:test-sub2api', baseUrl, apiKeyInput),
  dismissRadarRun: (runId) => ipcRenderer.invoke('radar:dismiss', runId),
  dismissCompletedRuns: () => ipcRenderer.invoke('radar:dismiss-completed'),
  setFocusMode: (patch) => ipcRenderer.invoke('radar:set-focus', patch),
  injectTestRadarEvent: (event) => ipcRenderer.invoke('radar:inject-test', event),

  getGitDiffSummary: (cwd) => ipcRenderer.invoke('git:diff-summary', cwd),
  createGitWorktree: (cwd, branchName) => ipcRenderer.invoke('git:create-worktree', cwd, branchName),

  getHookStatus: () => ipcRenderer.invoke('hooks:status'),
  installHooks: (target) => ipcRenderer.invoke('hooks:install', target),
  uninstallHooks: (target) => ipcRenderer.invoke('hooks:uninstall', target),
  runHookSmokeTest: (agent, eventName) => ipcRenderer.invoke('hooks:smoke-test', agent, eventName),

  getCliStatus: () => ipcRenderer.invoke('cli:status'),
  startAgyRun: (opts) => ipcRenderer.invoke('cli:start-agy', opts),
  startCodexRun: (opts) => ipcRenderer.invoke('cli:start-codex', opts),
  cancelAgentRun: (sessionKey) => ipcRenderer.invoke('cli:cancel', sessionKey),

  listDiyWidgets: () => ipcRenderer.invoke('widgets:list'),
  installDiyWidget: (manifest, htmlContent) =>
    ipcRenderer.invoke('widgets:install', manifest, htmlContent),
  removeDiyWidget: (widgetId) => ipcRenderer.invoke('widgets:remove', widgetId),
  buildAgyWidgetGenPrompt: (req) => ipcRenderer.invoke('widgets:build-gen-prompt', req),
  notifySimple: (title, body) => ipcRenderer.invoke('notify:simple', title, body),

  onRadarUpdated: (cb) => subscribe('push:radar-updated', cb),
  onQuotaUpdated: (cb) => subscribe('push:quota-updated', cb),
  onAgyStream: (cb) => subscribe('push:agy-stream', cb),
  onDiyWidgetsReloaded: (cb) => subscribe('push:diy-widgets-reloaded', cb),
  onHudDataUpdated: (cb) => subscribe('push:hud-data-updated', cb),
  onTasksUpdated: (cb) => subscribe('push:tasks-updated', cb),
  onHudModeChanged: (cb) => subscribe('push:hud-mode', cb),
  onThemeUpdated: (cb) => subscribe('push:theme-updated', cb),
};

contextBridge.exposeInMainWorld('workbench', api);
