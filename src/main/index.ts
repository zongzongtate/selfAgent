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
import { GitConflictService } from './services/git-conflict-service';
import { HookManager } from './services/hook-manager';
import { NotificationService } from './services/notification-service';
import { getDefaultRadarPipeName, RadarPipeCollector } from './services/pipe-collector';
import { ProcessMonitorService } from './services/process-service';
import { SshService } from './services/ssh-service';
import { WidgetService } from './services/widget-service';
import { UserdataStore } from './storage/userdata';

// Only load Vite dev server when explicitly launched in dev mode (`SELFT_DEV=1`)
// and NEVER when packaged, so `npm start` always loads `dist-renderer/index.html`.
const isDev = !app.isPackaged && process.env.SELFT_DEV === '1';
const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5178';

let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let commandWindow: BrowserWindow | null = null;
const windowRoles = new Map<number, WindowRole>();
const gitInspectCooldown = new Map<string, number>();

let tray: Tray | null = null;
let isQuitting = false;

let store: UserdataStore;
let radar: RadarEngine;
let pipeCollector: RadarPipeCollector;
let hookManager: HookManager;
let agyCli: AgyCliService;
let processService: ProcessMonitorService;
let sshService: SshService;
let gitService: GitConflictService;
let clipboardService: ClipboardService;
let notificationService: NotificationService;
let widgetService: WidgetService;
let sweepTimer: NodeJS.Timeout | null = null;

/**
 * Resolves a persistent `userdata` directory that survives Portable EXE exit
 * (`PORTABLE_EXECUTABLE_DIR` is the real folder containing the portable EXE,
 * whereas `process.execPath` lives inside a temp dir wiped on exit!).
 */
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
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    backgroundColor: '#0b0e14',
    title: 'SelfTool — Personal DIY Workbench',
    show: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  windowRoles.set(win.webContents.id, 'main');
  hardenWindowNavigation(win);
  loadRoute(win, 'main');
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => windowRoles.delete(win.webContents.id));
  win.on('close', (ev) => {
    if (!isQuitting) {
      ev.preventDefault();
      win.hide();
    }
  });
  return win;
}

function positionHudWindow(win: BrowserWindow, edge: 'left' | 'right', expanded: boolean): void {
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  const w = expanded ? 330 : 124;
  const h = expanded ? 340 : 108;
  const targetX = edge === 'left' ? x + 8 : x + width - w - 8;
  const targetY = y + Math.round(height * 0.22);
  win.setBounds({ x: targetX, y: targetY, width: w, height: h }, true);
}

function createHudWindow(settings: WorkbenchSettings): BrowserWindow {
  const win = new BrowserWindow({
    width: 124,
    height: 108,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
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

  windowRoles.set(win.webContents.id, 'hud');
  hardenWindowNavigation(win);
  win.setAlwaysOnTop(true, 'screen-saver');
  positionHudWindow(win, settings.hudEdge, false);
  loadRoute(win, 'hud');
  win.on('closed', () => windowRoles.delete(win.webContents.id));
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
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    show: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  windowRoles.set(win.webContents.id, 'command');
  hardenWindowNavigation(win);
  loadRoute(win, 'command');
  win.on('closed', () => windowRoles.delete(win.webContents.id));
  win.on('blur', () => {
    if (win.isVisible()) win.hide();
  });
  return win;
}

function broadcastToAll(channel: string, payload: unknown): void {
  for (const win of [mainWindow, hudWindow, commandWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function updateTrayTooltip(): void {
  if (!tray) return;
  const snap = radar.getSnapshot();
  tray.setToolTip(
    `SelfTool Workbench · AI运行 ${snap.counts.running} · 待处理 ${snap.counts.needsAttention} · 刚完成 ${snap.counts.completedUnseen}`
  );
}

function broadcastRadar(): void {
  const snap = radar.getSnapshot();
  broadcastToAll('push:radar-updated', snap);
  updateTrayTooltip();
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
      mainWindow?.show();
      mainWindow?.focus();
    });
  }
  broadcastRadar();
}

function registerShortcuts(settings: WorkbenchSettings): void {
  globalShortcut.unregisterAll();
  const safeRegister = (accel: string, fn: () => void) => {
    if (!accel) return;
    try {
      globalShortcut.register(accel, fn);
    } catch {
      // Ignore hotkey conflicts cleanly
    }
  };

  safeRegister(settings.shortcuts.toggleMain, () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  safeRegister(settings.shortcuts.toggleCommandBar, () => {
    if (!commandWindow) return;
    if (commandWindow.isVisible()) {
      commandWindow.hide();
    } else {
      commandWindow.show();
      commandWindow.focus();
    }
  });

  safeRegister(settings.shortcuts.toggleHud, () => {
    if (!hudWindow) return;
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
          mainWindow?.show();
          mainWindow?.focus();
        },
      },
      {
        label: '呼出 AGY 命令栏 (Alt+Space)',
        click: () => {
          commandWindow?.show();
          commandWindow?.focus();
        },
      },
      {
        label: '切换贴边 HUD',
        click: () => {
          if (!hudWindow) return;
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
    mainWindow?.show();
    mainWindow?.focus();
  });
}

function handleWindowControl(action: string): void {
  const settings = store.getSettings();
  switch (action) {
    case 'minimize':
      mainWindow?.minimize();
      break;
    case 'maximize':
      if (mainWindow?.isMaximized()) mainWindow.unmaximize();
      else mainWindow?.maximize();
      break;
    case 'hide':
    case 'close':
      mainWindow?.hide();
      break;
    case 'show-main':
      mainWindow?.show();
      mainWindow?.focus();
      break;
    case 'toggle-command':
      if (commandWindow?.isVisible()) commandWindow.hide();
      else {
        commandWindow?.show();
        commandWindow?.focus();
      }
      break;
    case 'toggle-hud':
      if (hudWindow?.isVisible()) hudWindow.hide();
      else hudWindow?.showInactive();
      break;
    case 'hud-expand':
      if (hudWindow) positionHudWindow(hudWindow, settings.hudEdge, true);
      break;
    case 'hud-collapse':
      if (hudWindow) positionHudWindow(hudWindow, settings.hudEdge, false);
      break;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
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
      // Non-fatal on startup; surfaced if user installs hooks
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
      processService,
      sshService,
      gitService,
      clipboardService,
      notificationService,
      widgetService,
      getWindowRole: (id) => windowRoles.get(id),
      getMainWindow: () => mainWindow,
      broadcastRadar,
      onSettingsUpdated: (updated) => {
        registerShortcuts(updated);
        if (hudWindow) {
          if (updated.hudEnabled) {
            positionHudWindow(hudWindow, updated.hudEdge, false);
            hudWindow.showInactive();
          } else {
            hudWindow.hide();
          }
        }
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

    sweepTimer = setInterval(() => {
      const { removedIds, markedUnknownIds } = radar.sweep(Date.now());
      if (removedIds.length > 0 || markedUnknownIds.length > 0) {
        broadcastRadar();
      }
    }, 10_000);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    if (sweepTimer) clearInterval(sweepTimer);
    agyCli?.dispose();
    widgetService?.stopWatching();
    void pipeCollector?.stop();
    store?.close();
  });
}
