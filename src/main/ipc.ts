import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
  WatchedProcessRule,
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
import type { QuotaService } from './services/quota-service';
import type { SshCredentialService } from './services/ssh-credential-service';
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
  quotaService: QuotaService;
  processService: ProcessMonitorService;
  sshService: SshService;
  sshCredentials: SshCredentialService;
  gitService: GitConflictService;
  clipboardService: ClipboardService;
  notificationService: NotificationService;
  widgetService: WidgetService;
  getWindowRole: (webContentsId: number) => WindowRole | undefined;
  getMainWindow: () => BrowserWindow | null;
  broadcastRadar: () => void;
  broadcastQuota: () => Promise<void>;
  broadcastTasks: () => void;
  broadcastHudQuickData: () => void;
  onSettingsUpdated: (settings: WorkbenchSettings) => void;
  handleWindowControl: (action: string) => void;
  handleIncomingRadarEvent: (event: IncomingRadarEvent) => void;
}

function isSafeLocalAbsolutePath(p: string): boolean {
  if (typeof p !== 'string' || !p.trim() || /[\r\n\u0000]/.test(p)) return false;
  const trimmed = p.trim();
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
    handler: (ctxRole: WindowRole, ...args: TArgs) => TRes | Promise<TRes>
  ) => {
    ipcMain.handle(channel, (ev, ...args: unknown[]) => {
      const win = BrowserWindow.fromWebContents(ev.sender);
      const role = ctx.getWindowRole(ev.sender.id);
      if (!win || !role || !allowedRoles.includes(role)) {
        throw new Error(`IPC denied for channel "${channel}"`);
      }
      if (ev.senderFrame !== win.webContents.mainFrame) {
        throw new Error(`Subframe IPC denied for channel "${channel}"`);
      }
      return handler(role, ...(args as TArgs));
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

  const enrichSshHosts = (hosts: SshHostProfile[]): SshHostProfile[] =>
    hosts.map((h) => ({
      ...h,
      hasSavedPassword: ctx.sshCredentials.hasPassword(h.id),
    }));

  const SUB2API_VAULT_KEY = '__selftool_sub2api_api_key__';

  const enrichSettings = (raw: WorkbenchSettings): WorkbenchSettings => {
    const suggestedUrl = ctx.quotaService.getSuggestedSub2ApiUrl();
    const hasKey =
      ctx.sshCredentials.hasPassword(SUB2API_VAULT_KEY) || Boolean(process.env.SUB2API_API_KEY);
    return {
      ...raw,
      sub2api: {
        enabled: raw.sub2api?.enabled ?? true,
        baseUrl: raw.sub2api?.baseUrl || suggestedUrl,
        hasApiKey: hasKey,
      },
    };
  };

  handleTrusted(
    'workbench:bootstrap',
    ['main', 'hud', 'command'],
    async (_role): Promise<WorkbenchBootstrapData> => {
      const settings = enrichSettings(ctx.store.getSettings());
      const layouts = ctx.store.getLayouts();
      const existingHosts = ctx.store.getSshHosts();
      const mergedHosts = ctx.sshService.importFromSshConfig(existingHosts);
      // Persist newly imported ~/.ssh/config hosts immediately so test/connect lookups succeed
      if (mergedHosts.length !== existingHosts.length) {
        ctx.store.saveSshHosts(mergedHosts);
      }
      const sshHosts = enrichSshHosts(mergedHosts);
      const cliStatus = await ctx.agyCli.getCliStatus();
      return {
        settings,
        themes: ctx.store.getThemes(),
        layouts,
        activeLayoutName: 'default',
        tasks: ctx.store.getTasks(),
        watchedProcesses: ctx.store.getWatchedProcesses(),
        sshHosts,
        snippets: ctx.store.getSnippets(),
        snapshots: ctx.store.getSnapshots(),
        diyWidgets: ctx.widgetService.listWidgets(),
        radar: ctx.radar.getSnapshot(),
        quota: ctx.quotaService.getCached() ?? undefined,
        cliStatus,
        hookStatus: ctx.hookManager.getStatus(ctx.pipeCollector.getStats()),
        userdataDir: ctx.store.userdataDir,
      };
    }
  );

  handleTrusted('workbench:window-control', ['main', 'hud', 'command'], (_role, action: string) => {
    ctx.handleWindowControl(action);
  });

  handleTrusted('workbench:open-path', ['main'], async (_role, targetPath: string) => {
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
      shell.showItemInFolder(real);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  handleTrusted('settings:save', ['main'], (_role, patch: Partial<WorkbenchSettings>) => {
    const updated = enrichSettings(ctx.store.saveSettings(patch));
    ctx.onSettingsUpdated(updated);
    return updated;
  });

  handleTrusted('themes:save', ['main'], (_role, themes: ThemeTokens[]) =>
    ctx.store.saveThemes(themes)
  );

  handleTrusted('layout:save', ['main'], (_role, name: string, items: GridLayoutItem[]) =>
    ctx.store.saveLayout(name, items)
  );

  handleTrusted('tasks:save', ['main'], (_role, tasks: TaskItem[]) => {
    const saved = ctx.store.saveTasks(tasks);
    ctx.broadcastTasks();
    return saved;
  });

  handleTrusted('tasks:toggle-status', ['main', 'hud'], (_role, taskId: string) => {
    const current = ctx.store.getTasks();
    let changed = false;
    const next = current.map((t) => {
      if (t.id !== taskId) return t;
      changed = true;
      const done = t.status !== 'done';
      return {
        ...t,
        status: done ? ('done' as const) : ('todo' as const),
        progress: done ? 100 : 0,
        updatedAt: Date.now(),
      };
    });
    if (!changed) return current;
    const saved = ctx.store.saveTasks(next);
    ctx.broadcastTasks();
    return saved;
  });

  handleTrusted('watchlist:save', ['main'], (_role, rules: WatchedProcessRule[]) =>
    ctx.store.saveWatchedProcesses(rules)
  );

  handleTrusted('processes:list', ['main'], (_role) => ctx.processService.listAll());

  handleTrusted(
    'processes:terminate',
    ['main'],
    async (_role, pid: number, expectedCreateTime?: string) => {
      const approved = await confirmInMain(
        '确认停止进程',
        `确定要停止本机进程 PID ${pid} 及其子进程吗？`,
        '将核验进程启动时间以防误杀其他程序。'
      );
      if (!approved) return { ok: false, error: '用户已取消' };
      return ctx.processService.terminateLocalProcess(pid, expectedCreateTime);
    }
  );

  handleTrusted('ssh:save-hosts', ['main'], (_role, hosts: SshHostProfile[]) => {
    const saved = enrichSshHosts(ctx.store.saveSshHosts(hosts));
    ctx.broadcastHudQuickData();
    return saved;
  });

  handleTrusted('ssh:import-config', ['main'], (_role) => {
    const merged = ctx.sshService.importFromSshConfig(ctx.store.getSshHosts());
    const saved = enrichSshHosts(ctx.store.saveSshHosts(merged));
    ctx.broadcastHudQuickData();
    return saved;
  });

  handleTrusted('ssh:pick-identity-file', ['main'], async (_role) => {
    const sshDir = path.join(os.homedir(), '.ssh');
    const parent = ctx.getMainWindow();
    const opts = {
      title: '选择 SSH 私钥文件',
      defaultPath: fs.existsSync(sshDir) ? sshDir : os.homedir(),
      properties: ['openFile' as const],
    };
    const res = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) {
      return { canceled: true };
    }
    return { canceled: false, filePath: res.filePaths[0] };
  });

  handleTrusted(
    'ssh:save-password',
    ['main'],
    (_role, hostId: string, password: string) => {
      const result = ctx.sshCredentials.savePassword(hostId, password);
      const hosts = ctx.store.getSshHosts().map((h) =>
        h.id === hostId ? { ...h, hasSavedPassword: result.ok } : h
      );
      ctx.store.saveSshHosts(hosts);
      ctx.broadcastHudQuickData();
      return result;
    }
  );

  handleTrusted('ssh:delete-password', ['main'], (_role, hostId: string) => {
    ctx.sshCredentials.deletePassword(hostId);
    const hosts = ctx.store.getSshHosts().map((h) =>
      h.id === hostId ? { ...h, hasSavedPassword: false } : h
    );
    ctx.store.saveSshHosts(hosts);
    ctx.broadcastHudQuickData();
    return { ok: true };
  });

  handleTrusted('ssh:test-connection', ['main'], async (_role, hostId: string) => {
    const host = ctx.store.getSshHosts().find((h) => h.id === hostId);
    if (!host) return { ok: false, latencyMs: 0, message: '未找到该主机配置' };
    return ctx.sshService.testConnection(host);
  });

  handleTrusted(
    'ssh:open-terminal',
    ['main', 'hud'],
    async (role, hostId: string, initialCommand?: string) => {
      const host = ctx.store.getSshHosts().find((h) => h.id === hostId);
      if (!host) return { ok: false, error: '未找到对应的已保存 SSH 主机配置' };

      // HUD may only invoke saved preset commands (never arbitrary ad-hoc commands)
      let resolvedCommand = initialCommand;
      if (role === 'hud' && initialCommand) {
        const matchedPreset = host.presets.find(
          (p) => p.id === initialCommand || p.command === initialCommand
        );
        if (!matchedPreset) {
          return { ok: false, blocked: true, reasons: ['浮窗仅允许执行已保存的预设快捷指令'] };
        }
        resolvedCommand = matchedPreset.command;
      }

      let approved = false;
      if (resolvedCommand) {
        const risk = assessSshCommandRisk(host, resolvedCommand);
        if (risk.requiresConfirm) {
          approved = await confirmInMain(
            `SSH 危险操作二次确认 [${host.env}]`,
            `目标主机：${host.alias} (${host.hostName})`,
            `命令：${resolvedCommand}\n\n风险原因：${risk.reasons.join('；')}`
          );
          if (!approved) {
            return { ok: false, blocked: true, reasons: ['用户取消执行'] };
          }
        }
      }

      const res = await ctx.sshService.openInteractiveTerminal(host, resolvedCommand, approved);

      // Copy DPAPI password ONLY when user explicitly opted in (`copyPasswordOnConnect === true`)
      // AND ONLY AFTER the terminal spawned successfully.
      let passwordCopied = false;
      if (
        res.ok &&
        host.authMethod === 'password' &&
        host.copyPasswordOnConnect === true &&
        ctx.sshCredentials.hasPassword(host.id)
      ) {
        const pwd = ctx.sshCredentials.getPassword(host.id);
        if (pwd) {
          ctx.clipboardService.writeText(pwd);
          passwordCopied = true;
          setTimeout(() => {
            if (ctx.clipboardService.readText() === pwd) {
              ctx.clipboardService.writeText('');
            }
          }, 15_000);
        }
      }

      return { ...res, passwordCopied };
    }
  );

  handleTrusted(
    'ssh:run-command',
    ['main'],
    async (_role, hostId: string, command: string) => {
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

  handleTrusted('snippets:save', ['main'], (_role, snippets: ClipboardSnippet[]) => {
    const saved = ctx.store.saveSnippets(snippets);
    ctx.broadcastHudQuickData();
    return saved;
  });

  // HUD intentionally does NOT get `clipboard:read` (least privilege)
  handleTrusted('clipboard:read', ['main', 'command'], (_role) =>
    ctx.clipboardService.readText()
  );
  handleTrusted('clipboard:write', ['main', 'command', 'hud'], (_role, text: string) =>
    ctx.clipboardService.writeText(text)
  );
  handleTrusted(
    'clipboard:resolve-template',
    ['main', 'command', 'hud'],
    (_role, template: string, overrides: Partial<TemplateContextVars>) =>
      ctx.clipboardService.resolveTemplate(template, overrides)
  );

  handleTrusted('snapshots:save', ['main'], (_role, snapshots: ProjectSnapshot[]) =>
    ctx.store.saveSnapshots(snapshots)
  );

  handleTrusted(
    'snapshots:run-cmd',
    ['main'],
    async (_role, snapshotId: string, commandIndex: number) => {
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

  handleTrusted('radar:get', ['main', 'hud', 'command'], (_role) => ctx.radar.getSnapshot());
  handleTrusted('quota:get', ['main', 'hud', 'command'], (_role) =>
    ctx.quotaService.getSnapshot(false)
  );
  handleTrusted('quota:refresh', ['main', 'hud', 'command'], async (_role) => {
    const snap = await ctx.quotaService.getSnapshot(true);
    await ctx.broadcastQuota();
    return snap;
  });
  handleTrusted(
    'quota:save-sub2api-key',
    ['main'],
    async (_role, apiKey: string, baseUrl?: string) => {
      const cleaned = (apiKey || '').trim();
      if (!cleaned) return { ok: false, persisted: false };
      if (baseUrl !== undefined) {
        const cur = ctx.store.getSettings();
        ctx.store.saveSettings({
          sub2api: {
            enabled: cur.sub2api?.enabled ?? true,
            baseUrl: baseUrl.trim(),
          },
        });
      }
      const res = ctx.sshCredentials.savePassword(SUB2API_VAULT_KEY, cleaned);
      await ctx.broadcastQuota();
      return res;
    }
  );
  handleTrusted('quota:delete-sub2api-key', ['main'], async (_role) => {
    ctx.sshCredentials.deletePassword(SUB2API_VAULT_KEY);
    await ctx.broadcastQuota();
    return { ok: true };
  });
  handleTrusted(
    'quota:test-sub2api',
    ['main'],
    async (_role, baseUrl: string, apiKeyInput?: string) => {
      const key =
        (apiKeyInput || '').trim() ||
        ctx.sshCredentials.getPassword(SUB2API_VAULT_KEY) ||
        process.env.SUB2API_API_KEY ||
        '';
      if (!key) {
        return { ok: false, message: '请先输入 Sub2API API Key (sk-...)' };
      }
      const res = await ctx.quotaService.querySub2ApiUsage(baseUrl, key);
      if (res.ok && res.report.buckets.length > 0) {
        const first = res.report.buckets[0];
        return {
          ok: true,
          message: `连接成功！${first.group} · ${first.label} ${first.remainingPercent}%${first.detail ? ` (${first.detail})` : ''}`,
        };
      }
      return {
        ok: res.ok,
        message: res.report.error || res.report.note || '连接成功但未返回周额度窗口',
      };
    }
  );
  handleTrusted('radar:dismiss', ['main', 'hud'], (_role, runId: string) => {
    ctx.radar.dismiss(runId);
    ctx.broadcastRadar();
    return ctx.radar.getSnapshot();
  });
  handleTrusted('radar:dismiss-completed', ['main', 'hud'], (_role) => {
    ctx.radar.dismissCompleted();
    ctx.broadcastRadar();
    return ctx.radar.getSnapshot();
  });
  handleTrusted('radar:set-focus', ['main', 'hud'], (_role, patch: Partial<FocusModeState>) => {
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
  handleTrusted('radar:inject-test', ['main'], (_role, event: IncomingRadarEvent) => {
    if (app.isPackaged) {
      throw new Error('Test IPC disabled in packaged builds');
    }
    ctx.handleIncomingRadarEvent(event);
    return ctx.radar.getSnapshot();
  });

  handleTrusted('git:diff-summary', ['main'], (_role, cwd: string) =>
    ctx.gitService.getGitDiffSummary(cwd)
  );
  handleTrusted('git:create-worktree', ['main'], (_role, cwd: string, branchName: string) =>
    ctx.gitService.createWorktree(cwd, branchName)
  );

  handleTrusted('hooks:status', ['main'], (_role) =>
    ctx.hookManager.getStatus(ctx.pipeCollector.getStats())
  );
  handleTrusted('hooks:install', ['main'], (_role, target: 'codex' | 'agy' | 'both') => {
    if (target === 'codex' || target === 'both') ctx.hookManager.installCodexHooks();
    if (target === 'agy' || target === 'both') ctx.hookManager.installAgyHooks();
    return ctx.hookManager.getStatus(ctx.pipeCollector.getStats());
  });
  handleTrusted('hooks:uninstall', ['main'], (_role, target: 'codex' | 'agy' | 'both') => {
    if (target === 'codex' || target === 'both') ctx.hookManager.uninstallCodexHooks();
    if (target === 'agy' || target === 'both') ctx.hookManager.uninstallAgyHooks();
    return ctx.hookManager.getStatus(ctx.pipeCollector.getStats());
  });
  handleTrusted('hooks:smoke-test', ['main'], (_role, agent: 'codex' | 'agy', eventName: string) => {
    const settings = ctx.store.getSettings();
    const cwd = settings.activeProjectDir || process.cwd();
    if (agent === 'agy') {
      return ctx.hookManager.runForwarderSmokeTest('agy', eventName, {
        conversationId: 'p0-smoke-agy',
        cwd,
        workspacePaths: [cwd],
        modelName: 'gemini-4-neon-high',
        transcriptPath: path.join(os.homedir(), '.gemini', 'antigravity', 'brain', 'p0-smoke-agy', 'transcript.jsonl'),
        hookEventName: eventName,
        toolCall: {
          id: 'tool-smoke-1',
          name: 'edit_file',
          args: { Path: path.join(cwd, 'src', 'shared', 'types.ts') },
        },
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
      });
    }
    return ctx.hookManager.runForwarderSmokeTest('codex', eventName, {
      session_id: 'p0-smoke-codex',
      turn_id: 'turn-1',
      cwd,
      model: 'gpt-6.3-astra',
      reasoning_effort: 'high',
      hook_event_name: eventName,
      tool_name: 'apply_patch',
      tool_input: { file_path: path.join(cwd, 'src', 'shared', 'types.ts') },
      terminationReason: 'completed',
      fullyIdle: true,
    });
  });

  handleTrusted('cli:status', ['main', 'command'], (_role) => ctx.agyCli.getCliStatus(true));
  handleTrusted('cli:start-agy', ['main', 'command'], (_role, opts: AgyStartOptions) =>
    ctx.agyCli.startAgyRun(opts)
  );
  handleTrusted('cli:start-codex', ['main', 'command'], (_role, opts: CodexQuickRunOptions) =>
    ctx.agyCli.startCodexRun(opts)
  );
  handleTrusted('cli:cancel', ['main', 'command'], (_role, sessionKey: string) =>
    ctx.agyCli.cancelRun(sessionKey)
  );

  handleTrusted('widgets:list', ['main'], (_role) => ctx.widgetService.listWidgets());
  handleTrusted('widgets:install', ['main'], (_role, manifest: unknown, htmlContent: string) =>
    ctx.widgetService.installWidget(manifest, htmlContent)
  );
  handleTrusted('widgets:remove', ['main'], (_role, widgetId: string) =>
    ctx.widgetService.removeWidget(widgetId)
  );
  handleTrusted('widgets:build-gen-prompt', ['main'], (_role, requirement: string) =>
    ctx.widgetService.buildAgyWidgetGenPrompt(requirement)
  );
  handleTrusted('notify:simple', ['main', 'hud'], (_role, title: string, body: string) => {
    ctx.notificationService.notifySimple(title, body, ctx.radar.getSnapshot().focus.soundEnabled);
  });
}
