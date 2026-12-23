export type AgentKind = 'codex' | 'agy';

export type ClientSurface = 'desktop' | 'cli' | 'ide' | 'managed';

export type RadarStatus =
  | 'running'
  | 'needs_attention'
  | 'completed_unseen'
  | 'unknown';

export type RadarConfidence = 'high' | 'low';

export type RadarSource = 'managed' | 'hook' | 'watcher' | 'heuristic';

export interface AgentRun {
  id: string;
  agent: AgentKind;
  conversationId: string;
  turnId?: string;
  source: RadarSource;
  clientSurface?: ClientSurface;
  model?: string;
  modelLabel?: string;
  reasoningEffort?: string;
  contextRemainingPercent?: number;
  title: string;
  project: string;
  cwd?: string;
  branch?: string;
  phase?: string;
  lastTool?: string;
  touchedFiles: string[];
  status: RadarStatus;
  reason?: string;
  fullyIdle?: boolean;
  confidence: RadarConfidence;
  startedAt: number;
  lastActiveAt: number;
  completedAt?: number;
  expiresAt?: number;
}

export interface IncomingRadarEvent {
  agent: AgentKind;
  source: RadarSource;
  eventType:
    | 'session_start'
    | 'turn_start'
    | 'tool_start'
    | 'tool_end'
    | 'permission_request'
    | 'turn_complete'
    | 'turn_error'
    | 'turn_cancel'
    | 'heartbeat';
  conversationId: string;
  turnId?: string;
  clientSurface?: ClientSurface;
  model?: string;
  modelLabel?: string;
  reasoningEffort?: string;
  contextRemainingPercent?: number;
  title?: string;
  cwd?: string;
  toolName?: string;
  filePath?: string;
  terminationReason?: string;
  fullyIdle?: boolean;
  confidence?: RadarConfidence;
  timestamp?: number;
}

// ---------------------------------------------------------------------------
// Account Quota Progress Bars (AGY & Codex Weekly)
// ---------------------------------------------------------------------------
export interface QuotaBucket {
  id: string;
  group: string;
  label: string;
  window: '5h' | 'weekly' | 'daily' | 'credits' | 'other';
  remainingPercent: number; // 0..100
  resetAt?: string; // ISO timestamp
  detail?: string;
}

export interface AgentQuotaReport {
  agent: AgentKind;
  available: boolean;
  source: 'agy_cli' | 'codex_rate_limits' | 'sub2api' | 'unavailable';
  providerLabel?: string;
  activeModel?: string;
  activeModelLabel?: string;
  activeReasoningEffort?: string;
  buckets: QuotaBucket[];
  note?: string;
  error?: string;
  updatedAt: number;
}

export interface Sub2ApiQuotaConfig {
  enabled: boolean;
  baseUrl: string;
  hasApiKey?: boolean;
}

export interface QuotaSnapshot {
  agy: AgentQuotaReport;
  codex: AgentQuotaReport;
  updatedAt: number;
}

export interface ConflictAlert {
  id: string;
  project: string;
  cwd: string;
  branch?: string;
  agents: Array<{
    agent: AgentKind;
    runId: string;
    title: string;
    touchedFiles: string[];
  }>;
  overlappingFiles: string[];
  gitDirtyFiles: string[];
  severity: 'high' | 'medium';
  detectedAt: number;
}

export interface FocusModeState {
  enabled: boolean;
  notifyWhenAllDone: boolean;
  completedTtlMs: number;
  soundEnabled: boolean;
  suppressedCount: number;
}

export interface RadarSnapshot {
  runs: AgentRun[];
  conflicts: ConflictAlert[];
  focus: FocusModeState;
  counts: {
    running: number;
    needsAttention: number;
    completedUnseen: number;
    total: number;
  };
}

// ---------------------------------------------------------------------------
// Tasks & Gantt
// ---------------------------------------------------------------------------
export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'done';
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface TaskItem {
  id: string;
  title: string;
  note: string;
  status: TaskStatus;
  priority: TaskPriority;
  color: string;
  project: string;
  pinned: boolean;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  progress: number; // 0-100
  dependsOn: string[];
  linkedProcessKey?: string;
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Processes (Local Windows + Remote SSH + Extensible LAN Hub)
// ---------------------------------------------------------------------------
export type ProcessCategory =
  | 'agent'
  | 'python'
  | 'node'
  | 'build'
  | 'server'
  | 'ssh'
  | 'docker'
  | 'other';

export interface ProcessInfo {
  key: string; // `${deviceId}:${pid}:${createTime}`
  deviceId: string;
  deviceName: string;
  provider: 'local' | 'ssh' | 'lan';
  pid: number;
  parentPid: number;
  createTime: string;
  name: string;
  commandLine: string;
  category: ProcessCategory;
  projectGuess?: string;
  cpuPercent?: number;
  memoryMb?: number;
  elapsedSec?: number;
}

export type WatchMatchMode = 'keyword' | 'exact_pid';

export interface WatchedProcessRule {
  id: string;
  label: string;
  matchMode: WatchMatchMode;
  provider: 'all' | 'local' | 'ssh' | 'lan';
  deviceId?: string;
  processName?: string; // e.g. "python.exe" or "node.exe"
  keyword?: string; // matches name or commandLine (case-insensitive)
  exactPid?: number;
  exactCreateTime?: string;
  notifyOnExit: boolean;
  createdAt: number;
}

export interface WatchedProcessStatus {
  rule: WatchedProcessRule;
  running: boolean;
  matches: ProcessInfo[];
  lastSeenAt?: number;
}

export interface LanHubConfig {
  enabled: boolean;
  endpointUrl: string;
  apiKey?: string;
}

// ---------------------------------------------------------------------------
// SSH Launcher
// ---------------------------------------------------------------------------
export type SshEnvTag = 'DEV' | 'TEST' | 'PROD';

export type SshAuthMethod = 'default_key' | 'identity_file' | 'password' | 'ssh_config';

export interface SshCommandPreset {
  id: string;
  label: string;
  command: string;
  mode: 'terminal' | 'background';
  dangerous?: boolean;
}

export interface SshHostProfile {
  id: string;
  alias: string;
  hostName: string;
  user?: string;
  port?: number;
  authMethod?: SshAuthMethod;
  identityFile?: string;
  proxyJump?: string;
  hasSavedPassword?: boolean;
  copyPasswordOnConnect?: boolean;
  env: SshEnvTag;
  group: string;
  pinned: boolean;
  fromSshConfig?: boolean;
  monitorProcesses?: boolean;
  presets: SshCommandPreset[];
}

export interface SshExecResult {
  hostId: string;
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  blocked?: boolean;
  blockReason?: string;
}

// ---------------------------------------------------------------------------
// Portable Smart Clipboard
// ---------------------------------------------------------------------------
export interface ClipboardSnippet {
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string[];
  pinned: boolean;
  isTemplate: boolean;
  sendToAgyDefault?: boolean;
  updatedAt: number;
}

export interface TemplateContextVars {
  clipboard: string;
  project: string;
  cwd: string;
  'git.branch': string;
  environment: string;
  date: string;
  time: string;
  'ssh.host': string;
  'task.title': string;
  selection: string;
}

// ---------------------------------------------------------------------------
// Project Context Snapshots (STRICTLY excludes AI chat history & radar runs)
// ---------------------------------------------------------------------------
export interface ProjectSnapshot {
  id: string;
  name: string;
  projectDir: string;
  gitBranch?: string;
  activeProjectFilter: string;
  pinnedSshIds: string[];
  pinnedSnippetIds: string[];
  launchCommands: Array<{ label: string; command: string; cwd?: string }>;
  layoutPresetName: string;
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// AGY CLI Streaming
// ---------------------------------------------------------------------------
export type AgyMode = 'default' | 'plan' | 'accept-edits' | 'auto';

export interface AgyContextAttachment {
  id: string;
  kind: 'task' | 'process' | 'ssh_output' | 'snippet' | 'project' | 'widget';
  label: string;
  content: string;
  redactedCount?: number;
}

export interface AgyStreamEvent {
  sessionKey: string;
  conversationId?: string;
  type:
    | 'init'
    | 'delta'
    | 'thought'
    | 'tool_call'
    | 'tool_result'
    | 'status'
    | 'result'
    | 'error'
    | 'raw';
  text?: string;
  toolName?: string;
  status?: 'SUCCESS' | 'ERROR' | 'WAITING' | 'CANCELED' | 'RUNNING';
  raw?: unknown;
  timestamp: number;
}

export interface AgyCliStatus {
  installed: boolean;
  path?: string;
  version?: string;
  codexInstalled: boolean;
  codexPath?: string;
  codexVersion?: string;
}

// ---------------------------------------------------------------------------
// Hooks P0 Verification & Management
// ---------------------------------------------------------------------------
export interface HookStatusReport {
  pipeName: string;
  pipeListening: boolean;
  forwarderPath: string;
  codexHooksPath: string;
  codexInstalled: boolean;
  codexNotifyPreserved: boolean;
  agyHooksPath: string;
  agyInstalled: boolean;
  lastEventAt?: number;
  eventsReceived: number;
}

// ---------------------------------------------------------------------------
// DIY Widget Platform
// ---------------------------------------------------------------------------
export type DiyWidgetPermission =
  | 'clipboard.read'
  | 'clipboard.write'
  | 'tasks.read'
  | 'processes.read'
  | 'radar.read'
  | 'ssh.read'
  | 'agy.ask'
  | 'notify';

export interface DiyWidgetManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  apiVersion: 1;
  entry: string; // e.g. "index.html"
  defaultSize: { w: number; h: number };
  permissions: DiyWidgetPermission[];
  author?: string;
  generatedByAgy?: boolean;
}

export interface LoadedDiyWidget {
  manifest: DiyWidgetManifest;
  dirPath: string;
  htmlContent: string;
  valid: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// Workbench Layout, Theme, Shortcuts, Settings
// ---------------------------------------------------------------------------
export interface GridLayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
}

export interface ThemeTokens {
  id: string;
  name: string;
  vars: Record<string, string>;
}

export interface WorkbenchSettings {
  uiMode?: 'simple' | 'grid';
  fontScale?: 'normal' | 'large';
  activeProject: string;
  activeProjectDir: string;
  themeId: string;
  hudEnabled: boolean;
  hudEdge: 'right' | 'left';
  hudAutoHide: boolean;
  hudPosition?: { x: number; y: number };
  shortcuts: {
    toggleMain: string;
    toggleCommandBar: string;
    toggleHud: string;
  };
  agyCliPath: string;
  agyDefaultMode: AgyMode;
  codexCliPath: string;
  processPollIntervalMs: number;
  lanHub: LanHubConfig;
  sub2api?: Sub2ApiQuotaConfig;
  enabledWidgets: string[];
  layoutLocked: boolean;
}

export interface WorkbenchBootstrapData {
  settings: WorkbenchSettings;
  themes: ThemeTokens[];
  layouts: Record<string, GridLayoutItem[]>;
  activeLayoutName: string;
  tasks: TaskItem[];
  watchedProcesses: WatchedProcessRule[];
  sshHosts: SshHostProfile[];
  snippets: ClipboardSnippet[];
  snapshots: ProjectSnapshot[];
  diyWidgets: LoadedDiyWidget[];
  radar: RadarSnapshot;
  quota?: QuotaSnapshot;
  cliStatus: AgyCliStatus;
  hookStatus: HookStatusReport;
  userdataDir: string;
}
