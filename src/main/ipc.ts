import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { RadarEngine } from '../shared/radar-engine';
import { assessSshCommandRisk } from '../shared/ssh-guard';
import type {
  ClipboardSnippet,
  FocusModeState,
  GridLayoutItem,
  IncomingRadarEvent,
  ProjectSnapshot,
  SshHostProfile,
  TaskItem,
  TemplateContextVars,
  ThemeTokens,
  WorkbenchBootstrapData,
  WorkbenchSettings,
} from '../shared/types';
import type {
  AgyCliService,
  AgyStartOptions,
  CodexQuickRunOptions,
} from './services/agy-cli-service';
import type { ClipboardService } from './services/clipboard-service';
import type { GitConflictService } from './services/git-conflict-service';
import type { HookManager } from './services/hook-manager';
import type { NotificationService } from './services/notification-service';
import type { RadarPipeCollector } from './services/pipe-collector';
import type { ProcessMonitorService } from './services/process-service';
import type { SshService } from './services/ssh-service';
import type { WidgetService } from './services/widget-service';
import type { UserdataStore } from './storage/userdata';

export type WindowRole = 'main' | 'hud' | 'command';

export interface IpcContext {
  store: UserdataStore;
  radar: RadarEngine;
  pipeCollector: RadarPipeCollector;
  hookManager: HookManager;
  agyCli: AgyCliService;
  processService: ProcessMonitorService;
  sshService: SshService;
  gitService: GitConflictService;
  clipboardService: ClipboardService;
  notificationService: NotificationService;
  widgetService: WidgetService;
  getWindowRole: (webContentsId: number) => WindowRole | undefined;
  getMainWindow: () => BrowserWindow | null;
  broadcastRadar: () => void;
  onSettingsUpdated: (settings: WorkbenchSettings) => void;
  handleWindowControl: (action: string) => void;
  handleIncomingRadarEvent: (event: IncomingRadarEvent) => void;
}

function isSafeLocalAbsolutePath(p: string): boolean {
  if (typeof p !== 'string' || !p.trim() || /[\r\n\u0000]/.test(p)) return false;
  const trimmed = p.trim();
  // Reject UNC network shares (\\server\share) and Win32 device namespaces (\\?\, \\.\)
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return false;
  return path.isAbsolute(trimmed);
}

function escapeWtArg(arg: string): string {
  return arg.replace(/;/g, '\\;');
}

export function registerIpcHandlers(ctx: IpcContext): void {
  const handleTrusted = <TArgs extends unknown[], TRes>(
    channel: string,
    allowedRoles: WindowRole[],
    handler: (...args: TArgs) => TRes | Promise<TRes>
  ) => {
    ipcMain.handle(channel, (ev, ...args: unknown[]) => {
      const win = BrowserWindow.fromWebContents(ev.sender);
      const role = ctx.getWindowRole(ev.sender.id);
      if (!win || !role || !allowedRoles.includes(role)) {
        throw new Error(`IPC denied for channel "${channel}"`);
      }
      // Enforce top-level mainFrame only (sandboxed DIY widget iframes have no preload,
      // and even if navigated, subframes cannot invoke privileged IPC).
      if (ev.senderFrame !== win.webContents.mainFrame) {
        throw new Error(`Subframe IPC denied for channel "${channel}"`);
      }
      return handler(...(args as TArgs));
    });
  };

  const confirmInMain = async (
    title: string,
    message: string,
    detail: string
  ): Promise<boolean> => {
    const parent = ctx.getMainWindow();
    const opts = {
      type: 'warning' as const,
      buttons: ['取消', '确认执行'],
      defaultId: 0,
      cancelId: 0,
      title,
      message,
      detail,
      noLink: true,
    };
    const res = parent
      ? await dialog.showMessageBox(parent, opts)
      : await dialog.showMessageBox(opts);
    return res.response === 1;
  };

  handleTrusted('workbench:bootstrap', ['main', 'hud', 'command'], async (): Promise<WorkbenchBootstrapData> => {
    const settings = ctx.store.getSettings();
    const layouts = ctx.store.getLayouts();
    const sshHosts = ctx.sshService.importFromSshConfig(ctx.store.getSshHosts());
    const cliStatus = await ctx.agyCli.getCliStatus();
    return {
      settings,
      themes: ctx.store.getThemes(),
      layouts,
      activeLayoutName: 'default',
      tasks: ctx.store.getTasks(),
      sshHosts,
      snippets: ctx.store.getSnippets(),
      snapshots: ctx.store.getSnapshots(),
      diyWidgets: ctx.widgetService.listWidgets(),
      radar: ctx.radar.getSnapshot(),
      cliStatus,
      hookStatus: ctx.hookManager.getStatus(ctx.pipeCollector.getStats()),
      userdataDir: ctx.store.userdataDir,
    };
  });

  handleTrusted('workbench:window-control', ['main', 'hud', 'command'], (action: string) => {
    ctx.handleWindowControl(action);
  });

  handleTrusted('workbench:open-path', ['main'], async (targetPath: string) => {
    if (!isSafeLocalAbsolutePath(targetPath)) {
      return { ok: false, error: '仅允许打开本机绝对路径（已拦截 UNC/相对路径）' };
    }
    try {
      const real = fs.realpathSync(targetPath.trim());
      if (!isSafeLocalAbsolutePath(real)) {
        return { ok: false, error: '目标真实路径不合法' };
      }
      const stat = fs.statSync(real);
      if (stat.isDirectory()) {
        const errStr = await shell.openPath(real);
        return errStr ? { ok: false, error: errStr } : { ok: true };
      }
      // For files, reveal in Explorer instead of executing them
      shell.showItemInFolder(real);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  handleTrusted('settings:save', ['main'], (patch: Partial<WorkbenchSettings>) => {
    const updated = ctx.store.saveSettings(patch);
    ctx.onSettingsUpdated(updated);
    return updated;
  });

  handleTrusted('themes:save', ['main'], (themes: ThemeTokens[]) =>
    ctx.store.saveThemes(themes)
  );

  handleTrusted('layout:save', ['main'], (name: string, items: GridLayoutItem[]) =>
    ctx.store.saveLayout(name, items)
  );

  handleTrusted('tasks:save', ['main'], (tasks: TaskItem[]) => ctx.store.saveTasks(tasks));

  handleTrusted('processes:list', ['main'], () => ctx.processService.listAll());

  handleTrusted(
    'processes:terminate',
    ['main'],
    async (pid: number, expectedCreateTime?: string) => {
      const approved = await confirmInMain(
        '确认终止本地进程树',
        `确定要强制终止本地进程 PID ${pid} 及其子进程吗？`,
        '此操作将调用 taskkill /T /F，并由主进程再次核验进程创建时间以防 PID 复用误杀。'
      );
      if (!approved) return { ok: false, error: '用户已取消' };
      return ctx.processService.terminateLocalProcess(pid, expectedCreateTime);
    }
  );

  handleTrusted('ssh:save-hosts', ['main'], (hosts: SshHostProfile[]) =>
    ctx.store.saveSshHosts(hosts)
  );

  handleTrusted('ssh:import-config', ['main'], () => {
    const merged = ctx.sshService.importFromSshConfig(ctx.store.getSshHosts());
    return ctx.store.saveSshHosts(merged);
  });

  handleTrusted(
    'ssh:open-terminal',
    ['main'],
    async (hostId: string, initialCommand?: string) => {
      const host = ctx.store.getSshHosts().find((h) => h.id === hostId);
      if (!host) return { ok: false, error: '未找到对应的已保存 SSH 主机配置' };

      let approved = false;
      if (initialCommand) {
        const risk = assessSshCommandRisk(host, initialCommand);
        if (risk.requiresConfirm) {
          approved = await confirmInMain(
            `SSH 危险操作二次确认 [${host.env}]`,
            `目标主机：${host.alias} (${host.hostName})`,
            `命令：${initialCommand}\n\n风险原因：${risk.reasons.join('；')}`
          );
          if (!approved) {
            return { ok: false, blocked: true, reasons: ['用户取消执行'] };
          }
        }
      }
      return ctx.sshService.openInteractiveTerminal(host, initialCommand, approved);
    }
  );

  handleTrusted(
    'ssh:run-command',
    ['main'],
    async (hostId: string, command: string) => {
      const host = ctx.store.getSshHosts().find((h) => h.id === hostId);
      if (!host) {
        return {
          hostId,
          command,
          exitCode: null,
          stdout: '',
          stderr: '未找到对应的已保存 SSH 主机配置',
          durationMs: 0,
          blocked: true,
          blockReason: '主机未保存',
        };
      }

      const risk = assessSshCommandRisk(host, command);
      let approved = false;
      if (risk.requiresConfirm) {
        approved = await confirmInMain(
          `SSH 后台指令确认 [${host.env}]`,
          `将在 ${host.alias} (${host.hostName}) 执行远程命令`,
          `命令：${command}\n\n风险提示：${risk.reasons.join('；')}`
        );
        if (!approved) {
          return {
            hostId,
            command,
            exitCode: null,
            stdout: '',
            stderr: '',
            durationMs: 0,
            blocked: true,
            blockReason: '用户已取消',
          };
        }
      }
      return ctx.sshService.runBackgroundCommand(host, command, approved);
    }
  );

  handleTrusted('snippets:save', ['main'], (snippets: ClipboardSnippet[]) =>
    ctx.store.saveSnippets(snippets)
  );
  handleTrusted('clipboard:read', ['main', 'command'], () => ctx.clipboardService.readText());
  handleTrusted('clipboard:write', ['main', 'command'], (text: string) =>
    ctx.clipboardService.writeText(text)
  );
  handleTrusted(
    'clipboard:resolve-template',
    ['main', 'command'],
    (template: string, overrides: Partial<TemplateContextVars>) =>
      ctx.clipboardService.resolveTemplate(template, overrides)
  );

  handleTrusted('snapshots:save', ['main'], (snapshots: ProjectSnapshot[]) =>
    ctx.store.saveSnapshots(snapshots)
  );

  handleTrusted(
    'snapshots:run-cmd',
    ['main'],
    async (snapshotId: string, commandIndex: number) => {
      const snap = ctx.store.getSnapshots().find((s) => s.id === snapshotId);
      const entry = snap?.launchCommands?.[commandIndex];
      if (!snap || !entry) {
        return { ok: false, error: '未找到对应的已保存项目快照命令' };
      }
      const targetCwd = entry.cwd || snap.projectDir;
      if (!isSafeLocalAbsolutePath(targetCwd)) {
        return { ok: false, error: `工作目录不合法: ${targetCwd}` };
      }
      let realCwd: string;
      try {
        realCwd = fs.realpathSync(targetCwd);
        if (!fs.statSync(realCwd).isDirectory()) {
          return { ok: false, error: `工作目录不是文件夹: ${targetCwd}` };
        }
      } catch {
        return { ok: false, error: `工作目录不存在: ${targetCwd}` };
      }

      const approved = await confirmInMain(
        '启动项目快照命令',
        `确认在新终端运行「${snap.name} · ${entry.label}」？`,
        `目录：${realCwd}\n命令：${entry.command}`
      );
      if (!approved) return { ok: false, error: '用户已取消' };

      const encoded = Buffer.from(entry.command, 'utf16le').toString('base64');
      return new Promise<{ ok: boolean; error?: string }>((resolve) => {
        const child = spawn(
          'wt.exe',
          [
            'new-tab',
            '-d',
            escapeWtArg(realCwd),
            'powershell.exe',
            '-NoProfile',
            '-NoExit',
            '-EncodedCommand',
            encoded,
          ],
          { detached: true, stdio: 'ignore' }
        );
        let settled = false;
        child.once('spawn', () => {
          if (settled) return;
          settled = true;
          child.unref();
          resolve({ ok: true });
        });
        child.once('error', () => {
          if (settled) return;
          const fb = spawn(
            'powershell.exe',
            ['-NoProfile', '-NoExit', '-EncodedCommand', encoded],
            { cwd: realCwd, detached: true, stdio: 'ignore' }
          );
          fb.once('spawn', () => {
            if (settled) return;
            settled = true;
            fb.unref();
            resolve({ ok: true });
          });
          fb.once('error', (err) => {
            if (settled) return;
            settled = true;
            resolve({ ok: false, error: err.message });
          });
        });
      });
    }
  );

  handleTrusted('radar:get', ['main', 'hud', 'command'], () => ctx.radar.getSnapshot());
  handleTrusted('radar:dismiss', ['main', 'hud'], (runId: string) => {
    ctx.radar.dismiss(runId);
    ctx.broadcastRadar();
    return ctx.radar.getSnapshot();
  });
  handleTrusted('radar:dismiss-completed', ['main', 'hud'], () => {
    ctx.radar.dismissCompleted();
    ctx.broadcastRadar();
    return ctx.radar.getSnapshot();
  });
  handleTrusted('radar:set-focus', ['main', 'hud'], (patch: Partial<FocusModeState>) => {
    const res = ctx.radar.setFocusMode(patch);
    if (res.flushedSummaryCount > 0) {
      ctx.notificationService.notifySimple(
        '专注模式已结束',
        `专注期间有 ${res.flushedSummaryCount} 个 AI 任务已完成，可在雷达面板查看。`,
        res.focus.soundEnabled
      );
    }
    ctx.broadcastRadar();
    return ctx.radar.getSnapshot();
  });
  handleTrusted('radar:inject-test', ['main'], (event: IncomingRadarEvent) => {
    if (app.isPackaged) {
      throw new Error('Test IPC disabled in packaged builds');
    }
    ctx.handleIncomingRadarEvent(event);
    return ctx.radar.getSnapshot();
  });

  handleTrusted('git:diff-summary', ['main'], (cwd: string) =>
    ctx.gitService.getGitDiffSummary(cwd)
  );
  handleTrusted('git:create-worktree', ['main'], (cwd: string, branchName: string) =>
    ctx.gitService.createWorktree(cwd, branchName)
  );

  handleTrusted('hooks:status', ['main'], () =>
    ctx.hookManager.getStatus(ctx.pipeCollector.getStats())
  );
  handleTrusted('hooks:install', ['main'], (target: 'codex' | 'agy' | 'both') => {
    if (target === 'codex' || target === 'both') ctx.hookManager.installCodexHooks();
    if (target === 'agy' || target === 'both') ctx.hookManager.installAgyHooks();
    return ctx.hookManager.getStatus(ctx.pipeCollector.getStats());
  });
  handleTrusted('hooks:uninstall', ['main'], (target: 'codex' | 'agy' | 'both') => {
    if (target === 'codex' || target === 'both') ctx.hookManager.uninstallCodexHooks();
    if (target === 'agy' || target === 'both') ctx.hookManager.uninstallAgyHooks();
    return ctx.hookManager.getStatus(ctx.pipeCollector.getStats());
  });
  handleTrusted('hooks:smoke-test', ['main'], (agent: 'codex' | 'agy', eventName: string) => {
    const settings = ctx.store.getSettings();
    const cwd = settings.activeProjectDir || process.cwd();
    return ctx.hookManager.runForwarderSmokeTest(agent, eventName, {
      conversationId: `p0-smoke-${agent}`,
      turnId: 'turn-1',
      cwd,
      toolName: 'edit_file',
      filePath: path.join(cwd, 'src', 'shared', 'types.ts'),
      terminationReason: 'completed',
      fullyIdle: true,
    });
  });

  handleTrusted('cli:status', ['main', 'command'], () => ctx.agyCli.getCliStatus(true));
  handleTrusted('cli:start-agy', ['main', 'command'], (opts: AgyStartOptions) =>
    ctx.agyCli.startAgyRun(opts)
  );
  handleTrusted('cli:start-codex', ['main', 'command'], (opts: CodexQuickRunOptions) =>
    ctx.agyCli.startCodexRun(opts)
  );
  handleTrusted('cli:cancel', ['main', 'command'], (sessionKey: string) =>
    ctx.agyCli.cancelRun(sessionKey)
  );

  handleTrusted('widgets:list', ['main'], () => ctx.widgetService.listWidgets());
  handleTrusted('widgets:install', ['main'], (manifest: unknown, htmlContent: string) =>
    ctx.widgetService.installWidget(manifest, htmlContent)
  );
  handleTrusted('widgets:remove', ['main'], (widgetId: string) =>
    ctx.widgetService.removeWidget(widgetId)
  );
  handleTrusted('widgets:build-gen-prompt', ['main'], (requirement: string) =>
    ctx.widgetService.buildAgyWidgetGenPrompt(requirement)
  );
  handleTrusted('notify:simple', ['main'], (title: string, body: string) => {
    ctx.notificationService.notifySimple(title, body, ctx.radar.getSnapshot().focus.soundEnabled);
  });
}
