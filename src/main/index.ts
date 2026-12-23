import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  screen,
  Tray,
} from 'electron';
import path from 'node:path';
import { RadarEngine } from '../shared/radar-engine';
import type { IncomingRadarEvent, WorkbenchSettings } from '../shared/types';
import { registerIpcHandlers, type WindowRole } from './ipc';
import { AgyCliService } from './services/agy-cli-service';
import { ClipboardService } from './services/clipboard-service';
import { DesktopSessionWatcher } from './services/desktop-session-watcher';
import { GitConflictService } from './services/git-conflict-service';
import { HookManager } from './services/hook-manager';
import { NotificationService } from './services/notification-service';
import { getDefaultRadarPipeName, RadarPipeCollector } from './services/pipe-collector';
import { ProcessMonitorService } from './services/process-service';
import { QuotaService } from './services/quota-service';
import { SshCredentialService } from './services/ssh-credential-service';
import { SshService } from './services/ssh-service';
import { WidgetService } from './services/widget-service';
import { UserdataStore } from './storage/userdata';

const isDev = !app.isPackaged && process.env.SELFT_DEV === '1';
const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5178';

let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let commandWindow: BrowserWindow | null = null;
const windowRoles = new Map<number, WindowRole>();
const gitInspectCooldown = new Map<string, number>();

let tray: Tray | null = null;
let isQuitting = false;
let hudResizingProgrammatically = false;
let hudMoveSaveTimer: NodeJS.Timeout | null = null;
let hudResizeTimer: NodeJS.Timeout | null = null;

let store: UserdataStore;
let radar: RadarEngine;
let pipeCollector: RadarPipeCollector;
let hookManager: HookManager;
let agyCli: AgyCliService;
let quotaService: QuotaService;
let desktopWatcher: DesktopSessionWatcher;
let processService: ProcessMonitorService;
let sshService: SshService;
let sshCredentials: SshCredentialService;
let gitService: GitConflictService;
let clipboardService: ClipboardService;
let notificationService: NotificationService;
let widgetService: WidgetService;
let sweepTimer: NodeJS.Timeout | null = null;
let quotaTimer: NodeJS.Timeout | null = null;

function resolvePersistentPaths(): { userdataDir: string; defaultProjectDir: string } {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    return {
      userdataDir: path.join(portableDir, 'userdata'),
      defaultProjectDir: portableDir,
    };
  }
  if (app.isPackaged) {
    return {
      userdataDir: path.join(app.getPath('userData'), 'userdata'),
      defaultProjectDir: app.getPath('home'),
    };
  }
  const devRoot = path.resolve(__dirname, '..', '..');
  return {
    userdataDir: path.join(devRoot, 'userdata'),
    defaultProjectDir: devRoot,
  };
}

function getPreloadPath(): string {
  return path.join(__dirname, '..', 'preload', 'index.js');
}

function hardenWindowNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (ev, targetUrl) => {
    const allowedPrefix = isDev ? DEV_URL : 'file://';
    if (!targetUrl.startsWith(allowedPrefix)) {
      ev.preventDefault();
    }
  });
}

function loadRoute(win: BrowserWindow, hashRoute: string): void {
  if (isDev) {
    void win.loadURL(`${DEV_URL}/#/${hashRoute}`);
  } else {
    const htmlPath = path.join(__dirname, '..', '..', 'dist-renderer', 'index.html');
    void win.loadFile(htmlPath, { hash: `/${hashRoute}` });
  }
}

function createTrayIcon(): Electron.NativeImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect x="2" y="2" width="28" height="28" rx="7" fill="#0b0e14" stroke="#f59e0b" stroke-width="2.5"/>
    <path d="M16 7 L24 16 L16 25 L8 16 Z" fill="#f59e0b"/>
  </svg>`;
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  );
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 940,
    minHeight: 620,
    frame: false,
    backgroundColor: '#0b0e14',
    title: 'SelfTool — 个人工作台',
    show: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const wcId = win.webContents.id;
  windowRoles.set(wcId, 'main');
  hardenWindowNavigation(win);
  loadRoute(win, 'main');
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    windowRoles.delete(wcId);
    if (mainWindow === win) mainWindow = null;
  });
  win.on('close', (ev) => {
    if (!isQuitting) {
      ev.preventDefault();
      if (!win.isDestroyed()) win.hide();
    }
  });
  return win;
}

const HUD_COLLAPSED = { width: 176, height: 158 };
const HUD_EXPANDED = { width: 396, height: 472 };
let hudIsExpanded = false;
let hudCollapsedAnchor: { x: number; y: number } | null = null;

function clampToWorkArea(
  x: number,
  y: number,
  width: number,
  height: number
): { x: number; y: number } {
  const display =
    screen.getDisplayMatching({ x: Math.round(x), y: Math.round(y), width, height }) ||
    screen.getPrimaryDisplay();
  const { x: waX, y: waY, width: waW, height: waH } = display.workArea;
  return {
    x: Math.round(Math.max(waX + 4, Math.min(x, waX + waW - width - 4))),
    y: Math.round(Math.max(waY + 4, Math.min(y, waY + waH - height - 4))),
  };
}

function resizeHudKeepingPosition(
  win: BrowserWindow,
  settings: WorkbenchSettings,
  expanded: boolean
): void {
  if (win.isDestroyed()) return;
  const cur = win.getBounds();
  const target = expanded ? HUD_EXPANDED : HUD_COLLAPSED;

  if (expanded) {
    if (!hudIsExpanded) {
      hudCollapsedAnchor = { x: cur.x, y: cur.y };
    }
    const anchor = hudCollapsedAnchor || settings.hudPosition || { x: cur.x, y: cur.y };
    const display =
      screen.getDisplayMatching({
        x: anchor.x,
        y: anchor.y,
        width: HUD_COLLAPSED.width,
        height: HUD_COLLAPSED.height,
      }) || screen.getPrimaryDisplay();
    const { x: waX, width: waW } = display.workArea;
    const isOnRightHalf = anchor.x + HUD_COLLAPSED.width / 2 > waX + waW / 2;
    const desiredX = isOnRightHalf ? anchor.x + HUD_COLLAPSED.width - target.width : anchor.x;
    const clamped = clampToWorkArea(desiredX, anchor.y, target.width, target.height);

    hudIsExpanded = true;
    hudResizingProgrammatically = true;
    win.setBounds({ x: clamped.x, y: clamped.y, width: target.width, height: target.height }, false);
    if (hudResizeTimer) clearTimeout(hudResizeTimer);
    hudResizeTimer = setTimeout(() => {
      hudResizingProgrammatically = false;
    }, 120);
  } else {
    const anchor = hudCollapsedAnchor || settings.hudPosition || { x: cur.x, y: cur.y };
    const clamped = clampToWorkArea(anchor.x, anchor.y, target.width, target.height);
    hudCollapsedAnchor = clamped;
    hudIsExpanded = false;
    hudResizingProgrammatically = true;
    win.setBounds({ x: clamped.x, y: clamped.y, width: target.width, height: target.height }, false);
    if (hudResizeTimer) clearTimeout(hudResizeTimer);
    hudResizeTimer = setTimeout(() => {
      hudResizingProgrammatically = false;
    }, 120);
  }
}

function createHudWindow(settings: WorkbenchSettings): BrowserWindow {
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  const rawX =
    settings.hudPosition?.x ??
    (settings.hudEdge === 'left' ? x + 10 : x + width - HUD_COLLAPSED.width - 10);
  const rawY = settings.hudPosition?.y ?? y + Math.round(height * 0.18);
  const clampedInit = clampToWorkArea(rawX, rawY, HUD_COLLAPSED.width, HUD_COLLAPSED.height);
  hudCollapsedAnchor = clampedInit;
  hudIsExpanded = false;

  const win = new BrowserWindow({
    width: HUD_COLLAPSED.width,
    height: HUD_COLLAPSED.height,
    x: clampedInit.x,
    y: clampedInit.y,
    title: '',
    frame: false,
    transparent: true,
    thickFrame: false,
    roundedCorners: false,
    backgroundColor: '#00000000',
    autoHideMenuBar: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: true,
    focusable: true,
    hasShadow: false,
    show: settings.hudEnabled,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const wcId = win.webContents.id;
  windowRoles.set(wcId, 'hud');
  win.removeMenu();
  win.setMenuBarVisibility(false);
  hardenWindowNavigation(win);
  win.setAlwaysOnTop(true, 'screen-saver');
  loadRoute(win, 'hud');

  // Synchronously track user's dragged position; persist debounced to disk
  win.on('moved', () => {
    if (isQuitting || hudResizingProgrammatically || win.isDestroyed()) return;
    const b = win.getBounds();
    if (!hudIsExpanded) {
      hudCollapsedAnchor = { x: b.x, y: b.y };
    } else {
      const displayNow = screen.getDisplayMatching(b) || screen.getPrimaryDisplay();
      const isOnRightHalf = b.x + b.width / 2 > displayNow.workArea.x + displayNow.workArea.width / 2;
      hudCollapsedAnchor = clampToWorkArea(
        isOnRightHalf ? b.x + b.width - HUD_COLLAPSED.width : b.x,
        b.y,
        HUD_COLLAPSED.width,
        HUD_COLLAPSED.height
      );
    }
    if (hudMoveSaveTimer) clearTimeout(hudMoveSaveTimer);
    hudMoveSaveTimer = setTimeout(() => {
      if (isQuitting || win.isDestroyed() || !hudCollapsedAnchor) return;
      store.saveSettings({ hudPosition: hudCollapsedAnchor });
    }, 250);
  });

  win.on('closed', () => {
    windowRoles.delete(wcId);
    if (hudWindow === win) hudWindow = null;
  });
  return win;
}

function createCommandWindow(): BrowserWindow {
  const display = screen.getPrimaryDisplay();
  const { x, y, width } = display.workArea;
  const w = 720;
  const h = 480;

  const win = new BrowserWindow({
    width: w,
    height: h,
    x: x + Math.round((width - w) / 2),
    y: y + 96,
    title: '',
    frame: false,
    transparent: true,
    thickFrame: false,
    roundedCorners: false,
    backgroundColor: '#00000000',
    autoHideMenuBar: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const wcId = win.webContents.id;
  windowRoles.set(wcId, 'command');
  win.removeMenu();
  win.setMenuBarVisibility(false);
  hardenWindowNavigation(win);
  loadRoute(win, 'command');
  win.on('closed', () => {
    windowRoles.delete(wcId);
    if (commandWindow === win) commandWindow = null;
  });
  win.on('blur', () => {
    if (!isQuitting && !win.isDestroyed() && win.isVisible()) win.hide();
  });
  return win;
}

function broadcastToAll(channel: string, payload: unknown): void {
  if (isQuitting) return;
  for (const win of [mainWindow, hudWindow, commandWindow]) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function broadcastHudQuickData(): void {
  if (isQuitting || !hudWindow || hudWindow.isDestroyed() || hudWindow.webContents.isDestroyed()) {
    return;
  }
  const sshHosts = store.getSshHosts().map((h) => ({
    ...h,
    hasSavedPassword: sshCredentials.hasPassword(h.id),
  }));
  const snippets = store.getSnippets();
  const tasks = store.getTasks();
  hudWindow.webContents.send('push:hud-data-updated', { sshHosts, snippets, tasks });
}

function broadcastTasks(): void {
  const tasks = store.getTasks();
  broadcastToAll('push:tasks-updated', tasks);
  broadcastHudQuickData();
}

function updateTrayTooltip(): void {
  if (isQuitting || !tray || tray.isDestroyed()) return;
  const snap = radar.getSnapshot();
  tray.setToolTip(
    `SelfTool 工作台 · AI运行 ${snap.counts.running} · 待处理 ${snap.counts.needsAttention} · 刚完成 ${snap.counts.completedUnseen}`
  );
}

function broadcastRadar(): void {
  const snap = radar.getSnapshot();
  broadcastToAll('push:radar-updated', snap);
  updateTrayTooltip();
}

async function broadcastQuota(forceRefresh = false): Promise<void> {
  if (isQuitting || !quotaService) return;
  try {
    const snap = await quotaService.getSnapshot(forceRefresh);
    broadcastToAll('push:quota-updated', snap);
  } catch {
    // non-fatal
  }
}

function handleIncomingRadarEvent(event: IncomingRadarEvent): void {
  const { run, notifications } = radar.ingest(event);
  if (run.cwd) {
    const norm = run.cwd.toLowerCase();
    const last = gitInspectCooldown.get(norm) || 0;
    const now = Date.now();
    if (now - last > 2000) {
      gitInspectCooldown.set(norm, now);
      void gitService.inspectWorkspace(run.cwd).then((git) => {
        if (git.isRepo) {
          radar.updateGitDirty(run.cwd!, git.branch, git.dirtyFiles);
          broadcastRadar();
        }
      });
    }
  }
  const soundEnabled = radar.getSnapshot().focus.soundEnabled;
  for (const intent of notifications) {
    notificationService.notify(intent, soundEnabled, () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  }
  broadcastRadar();
  if (event.eventType === 'turn_complete') {
    void broadcastQuota(true);
  }
}

function registerShortcuts(settings: WorkbenchSettings): void {
  globalShortcut.unregisterAll();
  const safeRegister = (accel: string, fn: () => void) => {
    if (!accel) return;
    try {
      globalShortcut.register(accel, fn);
    } catch {
      // ignore conflicts
    }
  };

  safeRegister(settings.shortcuts.toggleMain, () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  safeRegister(settings.shortcuts.toggleCommandBar, () => {
    if (!commandWindow || commandWindow.isDestroyed()) return;
    if (commandWindow.isVisible()) {
      commandWindow.hide();
    } else {
      commandWindow.show();
      commandWindow.focus();
    }
  });

  safeRegister(settings.shortcuts.toggleHud, () => {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    if (hudWindow.isVisible()) {
      hudWindow.hide();
    } else {
      hudWindow.showInactive();
    }
  });
}

function setupTray(): void {
  tray = new Tray(createTrayIcon());
  updateTrayTooltip();
  const buildMenu = () =>
    Menu.buildFromTemplate([
      {
        label: '打开主工作台',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      {
        label: '呼出 AGY 命令栏 (Alt+Space)',
        click: () => {
          if (commandWindow && !commandWindow.isDestroyed()) {
            commandWindow.show();
            commandWindow.focus();
          }
        },
      },
      {
        label: '显示/隐藏悬浮 HUD',
        click: () => {
          if (!hudWindow || hudWindow.isDestroyed()) return;
          if (hudWindow.isVisible()) hudWindow.hide();
          else hudWindow.showInactive();
        },
      },
      { type: 'separator' },
      {
        label: '所有 AI 跑完后提醒我',
        click: () => {
          radar.setFocusMode({ notifyWhenAllDone: true });
          broadcastRadar();
        },
      },
      { type: 'separator' },
      {
        label: '完全退出 SelfTool',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);

  tray.setContextMenu(buildMenu());
  tray.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function handleWindowControl(action: string): void {
  if (isQuitting) return;
  const settings = store.getSettings();
  const main = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const cmd = commandWindow && !commandWindow.isDestroyed() ? commandWindow : null;
  const hud = hudWindow && !hudWindow.isDestroyed() ? hudWindow : null;
  switch (action) {
    case 'minimize':
      main?.minimize();
      break;
    case 'maximize':
      if (main?.isMaximized()) main.unmaximize();
      else main?.maximize();
      break;
    case 'hide':
    case 'close':
      main?.hide();
      break;
    case 'show-main':
      main?.show();
      main?.focus();
      break;
    case 'toggle-command':
      if (cmd?.isVisible()) cmd.hide();
      else {
        cmd?.show();
        cmd?.focus();
      }
      break;
    case 'toggle-hud':
      if (hud?.isVisible()) hud.hide();
      else hud?.showInactive();
      break;
    case 'hud-expand':
      if (hud) resizeHudKeepingPosition(hud, settings, true);
      break;
    case 'hud-collapse':
      if (hud) resizeHudKeepingPosition(hud, settings, false);
      break;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(async () => {
    const { userdataDir, defaultProjectDir } = resolvePersistentPaths();
    store = new UserdataStore(userdataDir, defaultProjectDir);
    radar = new RadarEngine();
    gitService = new GitConflictService();
    clipboardService = new ClipboardService(gitService);
    notificationService = new NotificationService();
    sshService = new SshService();
    sshCredentials = new SshCredentialService(userdataDir);
    processService = new ProcessMonitorService(
      () => store.getSshHosts(),
      () => store.getSettings().lanHub
    );

    const pipeName = getDefaultRadarPipeName();
    pipeCollector = new RadarPipeCollector(pipeName, handleIncomingRadarEvent);
    await pipeCollector.start();

    const bundledForwarder = path.join(__dirname, 'hooks', 'radar-forwarder.mjs');
    hookManager = new HookManager(bundledForwarder, pipeName);
    try {
      hookManager.ensureForwarderDeployed();
    } catch {
      // non-fatal
    }

    agyCli = new AgyCliService(
      () => {
        const s = store.getSettings();
        return { agyPath: s.agyCliPath, codexPath: s.codexCliPath };
      },
      (ev) => broadcastToAll('push:agy-stream', ev),
      handleIncomingRadarEvent,
      (agent, oldId, newId) => {
        if (radar.rekeyRun(agent, oldId, newId)) {
          broadcastRadar();
        }
      }
    );

    const SUB2API_VAULT_KEY = '__selftool_sub2api_api_key__';
    quotaService = new QuotaService(
      () => agyCli.resolveAgyExecutable(),
      () => store.getSettings().sub2api,
      {
        getKey: () => sshCredentials.getPassword(SUB2API_VAULT_KEY),
        hasKey: () => sshCredentials.hasPassword(SUB2API_VAULT_KEY),
      }
    );

    desktopWatcher = new DesktopSessionWatcher(handleIncomingRadarEvent);
    desktopWatcher.start(2500);

    widgetService = new WidgetService(store.widgetsDir, (widgets) => {
      broadcastToAll('push:diy-widgets-reloaded', widgets);
    });
    widgetService.startWatching();

    registerIpcHandlers({
      store,
      radar,
      pipeCollector,
      hookManager,
      agyCli,
      quotaService,
      processService,
      sshService,
      sshCredentials,
      gitService,
      clipboardService,
      notificationService,
      widgetService,
      getWindowRole: (id) => windowRoles.get(id),
      getMainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      broadcastRadar,
      broadcastQuota: () => broadcastQuota(true),
      broadcastTasks,
      broadcastHudQuickData,
      onSettingsUpdated: (updated) => {
        registerShortcuts(updated);
        const themes = store.getThemes();
        const activeTheme = themes.find((t) => t.id === updated.themeId) || themes[0];
        if (activeTheme) {
          broadcastToAll('push:theme-updated', {
            theme: activeTheme,
            fontScale: updated.fontScale || 'normal',
          });
        }
        if (hudWindow && !hudWindow.isDestroyed()) {
          if (updated.hudEnabled) {
            hudWindow.showInactive();
          } else {
            hudWindow.hide();
          }
        }
        void broadcastQuota(true);
      },
      handleWindowControl,
      handleIncomingRadarEvent,
    });

    const settings = store.getSettings();
    mainWindow = createMainWindow();
    hudWindow = createHudWindow(settings);
    commandWindow = createCommandWindow();
    setupTray();
    registerShortcuts(settings);

    // Kick off non-blocking initial quota fetch and periodic refresh (every 2 min)
    void broadcastQuota(true);
    quotaTimer = setInterval(() => {
      void broadcastQuota(true);
    }, 120_000);

    sweepTimer = setInterval(() => {
      if (isQuitting) return;
      const { removedIds, markedUnknownIds } = radar.sweep(Date.now());
      if (removedIds.length > 0 || markedUnknownIds.length > 0) {
        broadcastRadar();
      }
    }, 10_000);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    if (quotaTimer) {
      clearInterval(quotaTimer);
      quotaTimer = null;
    }
    if (hudMoveSaveTimer) {
      clearTimeout(hudMoveSaveTimer);
      hudMoveSaveTimer = null;
    }
    if (hudResizeTimer) {
      clearTimeout(hudResizeTimer);
      hudResizeTimer = null;
    }
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
    desktopWatcher?.stop();
    agyCli?.dispose();
    widgetService?.stopWatching();
    void pipeCollector?.stop();
    store?.close();
  });
}
