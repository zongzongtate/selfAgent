import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { WorkbenchApi } from '../preload/index';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function subscribeTauri<T>(eventName: string, cb: (payload: T) => void): () => void {
  let disposed = false;
  let unlistenFn: (() => void) | null = null;
  void listen<T>(eventName, (ev) => {
    if (!disposed) cb(ev.payload);
  }).then((fn) => {
    if (disposed) {
      fn();
    } else {
      unlistenFn = fn;
    }
  });
  return () => {
    disposed = true;
    if (unlistenFn) {
      unlistenFn();
      unlistenFn = null;
    }
  };
}

/**
 * Dual-runtime bridge:
 * - In Electron, preload has already exposed `window.workbench` via `contextBridge`.
 * - In Tauri v2 (Rust + WebView2), installs a 100% compatible `window.workbench`
 *   backed by Tauri `invoke()` and `listen()` so all React components run unchanged.
 */
export function ensureWorkbenchBridge(): void {
  if (typeof window === 'undefined') return;
  if (window.workbench) return;
  if (!isTauriRuntime()) return;
  document.documentElement.dataset.runtime = 'tauri';

  const api: WorkbenchApi = {
    bootstrap: () => invoke('workbench_bootstrap'),
    windowControl: (action) => invoke('workbench_window_control', { action }),
    openPathInExplorer: (targetPath) => invoke('workbench_open_path', { targetPath }),

    saveSettings: (patch) => invoke('settings_save', { patch }),
    saveThemes: (themes) => invoke('themes_save', { themes }),
    saveLayout: (name, items) => invoke('layout_save', { name, items }),

    saveTasks: (tasks) => invoke('tasks_save', { tasks }),
    toggleTaskStatus: (taskId) => invoke('tasks_toggle_status', { taskId }),
    saveWatchedProcesses: (rules) => invoke('watchlist_save', { rules }),

    listProcesses: () => invoke('processes_list'),
    terminateProcess: (pid, expectedCreateTime) =>
      invoke('processes_terminate', { pid, expectedCreateTime }),

    saveSshHosts: (hosts) => invoke('ssh_save_hosts', { hosts }),
    importSshConfig: () => invoke('ssh_import_config'),
    pickSshIdentityFile: () => invoke('ssh_pick_identity_file'),
    saveSshPassword: (hostId, password) => invoke('ssh_save_password', { hostId, password }),
    deleteSshPassword: (hostId) => invoke('ssh_delete_password', { hostId }),
    testSshConnection: (hostId) => invoke('ssh_test_connection', { hostId }),
    sshOpenTerminal: (hostId, initialCommand) =>
      invoke('ssh_open_terminal', { hostId, initialCommand }),
    sshRunCommand: (hostId, command) => invoke('ssh_run_command', { hostId, command }),

    saveSnippets: (snippets) => invoke('snippets_save', { snippets }),
    clipboardRead: () => invoke('clipboard_read'),
    clipboardWrite: (text) => invoke('clipboard_write', { text }),
    resolveTemplate: (template, overrides) =>
      invoke('clipboard_resolve_template', { template, overrides }),

    saveSnapshots: (snapshots) => invoke('snapshots_save', { snapshots }),
    runSnapshotCommand: (snapshotId, commandIndex) =>
      invoke('snapshots_run_cmd', { snapshotId, commandIndex }),

    getRadarSnapshot: () => invoke('radar_get'),
    getQuotaSnapshot: () => invoke('quota_get'),
    refreshQuotaSnapshot: () => invoke('quota_refresh'),
    saveSub2ApiKey: (apiKey, baseUrl) => invoke('quota_save_sub2api_key', { apiKey, baseUrl }),
    deleteSub2ApiKey: () => invoke('quota_delete_sub2api_key'),
    testSub2ApiQuota: (baseUrl, apiKeyInput) =>
      invoke('quota_test_sub2api', { baseUrl, apiKeyInput }),
    dismissRadarRun: (runId) => invoke('radar_dismiss', { runId }),
    dismissCompletedRuns: () => invoke('radar_dismiss_completed'),
    setFocusMode: (patch) => invoke('radar_set_focus', { patch }),
    injectTestRadarEvent: (event) => invoke('radar_inject_test', { event }),

    getGitDiffSummary: (cwd) => invoke('git_diff_summary', { cwd }),
    createGitWorktree: (cwd, branchName) => invoke('git_create_worktree', { cwd, branchName }),

    getHookStatus: () => invoke('hooks_status'),
    installHooks: (target) => invoke('hooks_install', { target }),
    uninstallHooks: (target) => invoke('hooks_uninstall', { target }),
    runHookSmokeTest: (agent, eventName) => invoke('hooks_smoke_test', { agent, eventName }),

    getCliStatus: () => invoke('cli_status'),
    startAgyRun: (opts) => invoke('cli_start_agy', { opts }),
    startCodexRun: (opts) => invoke('cli_start_codex', { opts }),
    cancelAgentRun: (sessionKey) => invoke('cli_cancel', { sessionKey }),

    listDiyWidgets: () => invoke('widgets_list'),
    installDiyWidget: (manifest, htmlContent) =>
      invoke('widgets_install', { manifest, htmlContent }),
    removeDiyWidget: (widgetId) => invoke('widgets_remove', { widgetId }),
    buildAgyWidgetGenPrompt: (requirement) =>
      invoke('widgets_build_gen_prompt', { requirement }),
    notifySimple: (title, body) => invoke('notify_simple', { title, body }),

    onRadarUpdated: (cb) => subscribeTauri('push:radar-updated', cb),
    onQuotaUpdated: (cb) => subscribeTauri('push:quota-updated', cb),
    onAgyStream: (cb) => subscribeTauri('push:agy-stream', cb),
    onDiyWidgetsReloaded: (cb) => subscribeTauri('push:diy-widgets-reloaded', cb),
    onHudDataUpdated: (cb) => subscribeTauri('push:hud-data-updated', cb),
    onTasksUpdated: (cb) => subscribeTauri('push:tasks-updated', cb),
    onHudModeChanged: (cb) => subscribeTauri('push:hud-mode', cb),
    onThemeUpdated: (cb) => subscribeTauri('push:theme-updated', cb),
  };

  window.workbench = api;
}

/**
 * Starts native Win32 dragging cleanly when running in Tauri v2.
 * In Electron, CSS `-webkit-app-region: drag` handles dragging.
 */
export function startNativeWindowDrag(): void {
  if (!isTauriRuntime()) return;
  void getCurrentWindow().startDragging().catch(() => {});
}
