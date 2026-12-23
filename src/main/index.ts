import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  powerMonitor,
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
      spellcheck: false,
      backgroundThrottling: true,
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

type HudMode = 'pill' | 'mini' | 'expanded';

const HUD_SIZES: Record<HudMode, { width: number; height: number }> = {
  pill: { width: 96, height: 34 },
  mini: { width: 176, height: 158 },
  expanded: { width: 396, height: 472 },
};

let hudMode: HudMode = 'pill';
let hudPillAnchor: { x: number; y: number } | null = null;
let hudHoverWatchTimer: NodeJS.Timeout | null = null;
let hudCollapseShrinkTimer: NodeJS.Timeout | null = null;
let hudLastUserMoveAt = 0;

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

function stopHudHoverWatch(): void {
  if (hudHoverWatchTimer) {
    clearInterval(hudHoverWatchTimer);
    hudHoverWatchTimer = null;
  }
}

function cancelHudCollapseShrink(): void {
  if (hudCollapseShrinkTimer) {
    clearTimeout(hudCollapseShrinkTimer);
    hudCollapseShrinkTimer = null;
  }
}

function isCursorInsideWindow(win: BrowserWindow, pad = 16): boolean {
  if (win.isDestroyed()) return false;
  const pt = screen.getCursorScreenPoint();
  const b = win.getBounds();
  return (
    pt.x >= b.x - pad &&
    pt.x <= b.x + b.width + pad &&
    pt.y >= b.y - pad &&
    pt.y <= b.y + b.height + pad
  );
}

/**
 * Reliable Windows hover-leave watcher for `mini` mode:
 * - Verifies actual cursor bounds via `screen.getCursorScreenPoint()` (immune to HTCAPTION mouseleave).
 * - Automatically pauses for 550ms after any user `move` event so fast dragging NEVER collapses mid-drag.
 */
function startHudHoverLeaveWatch(win: BrowserWindow): void {
  stopHudHoverWatch();
  if (hudMode !== 'mini' || win.isDestroyed()) return;
  let outsideTicks = 0;
  hudHoverWatchTimer = setInterval(() => {
    if (isQuitting || win.isDestroyed() || hudMode !== 'mini') {
      stopHudHoverWatch();
      return;
    }
    if (Date.now() - hudLastUserMoveAt < 550 || isCursorInsideWindow(win, 16)) {
      outsideTicks = 0;
      return;
    }
    outsideTicks += 1;
    if (outsideTicks >= 2) {
      stopHudHoverWatch();
      resizeHudToMode(win, store.getSettings(), 'pill');
    }
  }, 150);
}

function syncAnchorFromCurrentBounds(win: BrowserWindow): void {
  const b = win.getBounds();
  const pillSize = HUD_SIZES.pill;
  if (hudMode === 'pill') {
    hudPillAnchor = { x: b.x, y: b.y };
  } else {
    const displayNow = screen.getDisplayMatching(b) || screen.getPrimaryDisplay();
    const isOnRightHalf = b.x + b.width / 2 > displayNow.workArea.x + displayNow.workArea.width / 2;
    hudPillAnchor = clampToWorkArea(
      isOnRightHalf ? b.x + b.width - pillSize.width : b.x,
      b.y,
      pillSize.width,
      pillSize.height
    );
  }
}

function resizeHudToMode(
  win: BrowserWindow,
  settings: WorkbenchSettings,
  targetMode: HudMode
): void {
  if (win.isDestroyed()) return;
  stopHudHoverWatch();
  cancelHudCollapseShrink();
  const cur = win.getBounds();
  const pillSize = HUD_SIZES.pill;
  const target = HUD_SIZES[targetMode];

  if (hudMode === 'pill') {
    hudPillAnchor = { x: cur.x, y: cur.y };
  }
  const anchor = hudPillAnchor || settings.hudPosition || { x: cur.x, y: cur.y };

  if (targetMode === 'pill') {
    const clamped = clampToWorkArea(anchor.x, anchor.y, pillSize.width, pillSize.height);
    hudPillAnchor = clamped;
    hudMode = 'pill';
    // Paint pill FIRST so shrinking the HWND never clips the old mini header bar
    if (!win.webContents.isDestroyed()) {
      win.webContents.send('push:hud-mode', 'pill');
    }
    hudCollapseShrinkTimer = setTimeout(() => {
      hudCollapseShrinkTimer = null;
      if (isQuitting || win.isDestroyed() || hudMode !== 'pill') return;
      hudResizingProgrammatically = true;
      win.setBounds(
        { x: clamped.x, y: clamped.y, width: pillSize.width, height: pillSize.height },
        false
      );
      if (hudResizeTimer) clearTimeout(hudResizeTimer);
      hudResizeTimer = setTimeout(() => {
        hudResizingProgrammatically = false;
      }, 140);
    }, 32);
    return;
  }

  const display =
    screen.getDisplayMatching({
      x: anchor.x,
      y: anchor.y,
      width: pillSize.width,
      height: pillSize.height,
    }) || screen.getPrimaryDisplay();
  const { x: waX, width: waW } = display.workArea;
  const isOnRightHalf = anchor.x + pillSize.width / 2 > waX + waW / 2;
  const desiredX = isOnRightHalf ? anchor.x + pillSize.width - target.width : anchor.x;
  const clamped = clampToWorkArea(desiredX, anchor.y, target.width, target.height);

  hudMode = targetMode;
  hudResizingProgrammatically = true;
  win.setBounds({ x: clamped.x, y: clamped.y, width: target.width, height: target.height }, false);
  if (!win.webContents.isDestroyed()) {
    win.webContents.send('push:hud-mode', targetMode);
  }
  if (hudResizeTimer) clearTimeout(hudResizeTimer);
  hudResizeTimer = setTimeout(() => {
    hudResizingProgrammatically = false;
  }, 140);

  if (targetMode === 'mini') {
    startHudHoverLeaveWatch(win);
  }
}

function createHudWindow(settings: WorkbenchSettings): BrowserWindow {
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  const pillSize = HUD_SIZES.pill;
  const rawX =
    settings.hudPosition?.x ??
    (settings.hudEdge === 'left' ? x + 10 : x + width - pillSize.width - 10);
  const rawY = settings.hudPosition?.y ?? y + Math.round(height * 0.18);
  const clampedInit = clampToWorkArea(rawX, rawY, pillSize.width, pillSize.height);
  hudPillAnchor = clampedInit;
  hudMode = 'pill';

  const win = new BrowserWindow({
    width: pillSize.width,
    height: pillSize.height,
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
      spellcheck: false,
      // HUD has zero timers; keeping throttling off prevents stale frames during pill/mini resize
      backgroundThrottling: false,
    },
  });

  const wcId = win.webContents.id;
  windowRoles.set(wcId, 'hud');
  win.removeMenu();
  win.setMenuBarVisibility(false);
  win.on('page-title-updated', (ev) => {
    ev.preventDefault();
    if (!win.isDestroyed()) win.setTitle('');
  });
  hardenWindowNavigation(win);
  win.setAlwaysOnTop(true, 'screen-saver');
  loadRoute(win, 'hud');

  // Continuously track position DURING drag (`move`) so hover-watch never collapses mid-drag
  const handleUserMove = (persist: boolean) => {
    if (isQuitting || hudResizingProgrammatically || win.isDestroyed()) return;
    hudLastUserMoveAt = Date.now();
    syncAnchorFromCurrentBounds(win);
    if (!persist) return;
    if (hudMoveSaveTimer) clearTimeout(hudMoveSaveTimer);
    hudMoveSaveTimer = setTimeout(() => {
      if (isQuitting || win.isDestroyed() || !hudPillAnchor) return;
      store.saveSettings({ hudPosition: hudPillAnchor });
    }, 250);
  };

  win.on('move', () => handleUserMove(false));
  win.on('moved', () => handleUserMove(true));

  win.on('closed', () => {
    stopHudHoverWatch();
    cancelHudCollapseShrink();
    cancelHudCollapseShrink();
    windowRoles.delete(wcId);
    if (hudWindow === win) hudWindow = null;
  });
  return win;
}

function getOrCreateCommandWindow(): BrowserWindow {
  if (commandWindow && !commandWindow.isDestroyed()) {
    return commandWindow;
  }
  commandWindow = createCommandWindow();
  return commandWindow;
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
      spellcheck: false,
      backgroundThrottling: true,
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
    if (commandWindow && !commandWindow.isDestroyed() && commandWindow.isVisible()) {
      commandWindow.hide();
    } else {
      const cmd = getOrCreateCommandWindow();
      cmd.show();
      cmd.focus();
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
          const cmd = getOrCreateCommandWindow();
          cmd.show();
          cmd.focus();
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
    case 'toggle-command': {
      if (cmd?.isVisible()) cmd.hide();
      else {
        const target = getOrCreateCommandWindow();
        target.show();
        target.focus();
      }
      break;
    }
    case 'toggle-hud':
      if (hud?.isVisible()) hud.hide();
      else hud?.showInactive();
      break;
    case 'hud-pill':
    case 'hud-collapse':
      if (hud) resizeHudToMode(hud, settings, 'pill');
      break;
    case 'hud-mini':
      if (hud) resizeHudToMode(hud, settings, 'mini');
      break;
    case 'hud-hover-leave':
      if (hud && hudMode === 'mini') startHudHoverLeaveWatch(hud);
      break;
    case 'hud-expand':
      if (hud) resizeHudToMode(hud, settings, 'expanded');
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

    desktopWatcher = new DesktopSessionWatcher(handleIncomingRadarEvent, {
      getSystemIdleSeconds: () => {
        try {
          return powerMonitor.getSystemIdleTime();
        } catch {
          return 0;
        }
      },
    });
    desktopWatcher.start();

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
    // Performance: commandWindow is lazy-created on first Alt+Space (saves ~50MB idle RAM)
    setupTray();
    registerShortcuts(settings);

    // Kick off non-blocking initial quota fetch; periodic refresh pauses when user is idle (>5 min)
    void broadcastQuota(true);
    quotaTimer = setInterval(() => {
      if (isQuitting) return;
      try {
        if (powerMonitor.getSystemIdleTime() > 300) return;
      } catch {
        // ignore
      }
      void broadcastQuota(true);
    }, 300_000);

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
    stopHudHoverWatch();
    cancelHudCollapseShrink();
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
