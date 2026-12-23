import { create } from 'zustand';
import { evaluateWatchlist } from '../../shared/process-watchlist';
import { redactSecrets } from '../../shared/templates';
import type {
  AgyContextAttachment,
  AgyStreamEvent,
  ClipboardSnippet,
  FocusModeState,
  GridLayoutItem,
  HookStatusReport,
  LoadedDiyWidget,
  ProcessInfo,
  ProjectSnapshot,
  QuotaSnapshot,
  RadarSnapshot,
  SshHostProfile,
  TaskItem,
  ThemeTokens,
  WatchedProcessRule,
  WatchedProcessStatus,
  WorkbenchBootstrapData,
  WorkbenchSettings,
} from '../../shared/types';

type BusHandler = (payload?: unknown) => void;
type ActionHandler = (payload?: unknown) => void | Promise<void>;

class WorkbenchBus {
  private listeners = new Map<string, Set<BusHandler>>();
  private actions = new Map<string, ActionHandler>();

  on(event: string, fn: BusHandler): () => void {
    const set = this.listeners.get(event) ?? new Set<BusHandler>();
    set.add(fn);
    this.listeners.set(event, set);
    return () => set.delete(fn);
  }

  emit(event: string, payload?: unknown): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch {
        // isolate errors
      }
    }
  }

  registerAction(id: string, fn: ActionHandler): void {
    this.actions.set(id, fn);
  }

  async runAction(id: string, payload?: unknown): Promise<void> {
    const fn = this.actions.get(id);
    if (fn) await fn(payload);
  }

  listActions(): string[] {
    return Array.from(this.actions.keys());
  }
}

export const workbenchBus = new WorkbenchBus();

export type SimpleNavTab = 'tasks' | 'radar' | 'processes' | 'ssh' | 'clipboard' | 'more';

interface AgySessionState {
  sessionKey: string;
  conversationId?: string;
  running: boolean;
  events: AgyStreamEvent[];
  lastPrompt: string;
}

let watchPrevStates = new Map<string, { running: boolean; lastSeenAt?: number }>();

interface WorkbenchStoreState {
  ready: boolean;
  userdataDir: string;
  settings: WorkbenchSettings | null;
  themes: ThemeTokens[];
  layouts: Record<string, GridLayoutItem[]>;
  activeLayoutName: string;
  activeNavTab: SimpleNavTab;

  tasks: TaskItem[];
  watchedProcesses: WatchedProcessRule[];
  watchedStatuses: WatchedProcessStatus[];
  processes: ProcessInfo[];
  processesLoading: boolean;
  sshHosts: SshHostProfile[];
  snippets: ClipboardSnippet[];
  snapshots: ProjectSnapshot[];
  diyWidgets: LoadedDiyWidget[];
  radar: RadarSnapshot;
  quota: QuotaSnapshot | null;
  quotaLoading: boolean;
  cliStatus: WorkbenchBootstrapData['cliStatus'];
  hookStatus: HookStatusReport | null;

  agyAttachments: AgyContextAttachment[];
  agyPromptDraft: string;
  agySessions: Record<string, AgySessionState>;
  settingsModalOpen: boolean;
  toastMessage: string | null;

  bootstrap: () => Promise<void>;
  applyTheme: (themeId: string) => void;
  setActiveNavTab: (tab: SimpleNavTab) => void;
  setSettingsModalOpen: (open: boolean) => void;
  showToast: (msg: string) => void;

  updateSettings: (patch: Partial<WorkbenchSettings>) => Promise<void>;
  saveThemes: (themes: ThemeTokens[]) => Promise<void>;
  saveLayout: (name: string, items: GridLayoutItem[]) => Promise<void>;
  setActiveLayoutName: (name: string) => void;

  saveTasks: (tasks: TaskItem[]) => Promise<void>;
  setTasks: (tasks: TaskItem[]) => void;
  saveWatchedProcesses: (rules: WatchedProcessRule[]) => Promise<void>;
  refreshProcesses: () => Promise<void>;
  saveSshHosts: (hosts: SshHostProfile[]) => Promise<void>;
  importSshConfig: () => Promise<void>;
  saveSnippets: (snippets: ClipboardSnippet[]) => Promise<void>;
  saveSnapshots: (snapshots: ProjectSnapshot[]) => Promise<void>;

  setRadar: (snap: RadarSnapshot) => void;
  setQuota: (snap: QuotaSnapshot) => void;
  refreshQuota: (force?: boolean) => Promise<void>;
  dismissRadarRun: (runId: string) => Promise<void>;
  dismissCompletedRuns: () => Promise<void>;
  updateFocusMode: (patch: Partial<FocusModeState>) => Promise<void>;

  refreshHookStatus: () => Promise<void>;
  installHooks: (target: 'codex' | 'agy' | 'both') => Promise<void>;
  uninstallHooks: (target: 'codex' | 'agy' | 'both') => Promise<void>;
  refreshCliStatus: () => Promise<void>;

  setDiyWidgets: (widgets: LoadedDiyWidget[]) => void;

  addAgyAttachment: (item: Omit<AgyContextAttachment, 'id' | 'redactedCount'>) => void;
  removeAgyAttachment: (id: string) => void;
  clearAgyAttachments: () => void;
  setAgyPromptDraft: (draft: string) => void;
  sendContextToAgy: (
    attachment: Omit<AgyContextAttachment, 'id' | 'redactedCount'>,
    suggestedPrompt: string
  ) => void;
  pushAgyStreamEvent: (ev: AgyStreamEvent) => void;
  startAgySession: (
    sessionKey: string,
    prompt: string,
    opts?: {
      mode?: WorkbenchSettings['agyDefaultMode'];
      conversationId?: string;
      title?: string;
    }
  ) => Promise<void>;
  clearAgySession: (sessionKey: string) => void;
}

const EMPTY_RADAR: RadarSnapshot = {
  runs: [],
  conflicts: [],
  focus: {
    enabled: false,
    notifyWhenAllDone: false,
    completedTtlMs: 300_000,
    soundEnabled: true,
    suppressedCount: 0,
  },
  counts: { running: 0, needsAttention: 0, completedUnseen: 0, total: 0 },
};

export const useWorkbenchStore = create<WorkbenchStoreState>((set, get) => ({
  ready: false,
  userdataDir: '',
  settings: null,
  themes: [],
  layouts: {},
  activeLayoutName: 'default',
  activeNavTab: 'tasks',

  tasks: [],
  watchedProcesses: [],
  watchedStatuses: [],
  processes: [],
  processesLoading: false,
  sshHosts: [],
  snippets: [],
  snapshots: [],
  diyWidgets: [],
  radar: EMPTY_RADAR,
  quota: null,
  quotaLoading: false,
  cliStatus: { installed: false, codexInstalled: false },
  hookStatus: null,

  agyAttachments: [],
  agyPromptDraft: '',
  agySessions: {},
  settingsModalOpen: false,
  toastMessage: null,

  applyTheme: (themeId) => {
    const theme = get().themes.find((t) => t.id === themeId) || get().themes[0];
    if (!theme) return;
    const root = document.documentElement;
    for (const [k, v] of Object.entries(theme.vars)) {
      root.style.setProperty(k, v);
    }
    const fontScale = get().settings?.fontScale || 'normal';
    root.setAttribute('data-font-scale', fontScale);
  },

  setActiveNavTab: (tab) => set({ activeNavTab: tab }),
  setSettingsModalOpen: (open) => set({ settingsModalOpen: open }),

  showToast: (msg) => {
    set({ toastMessage: msg });
    setTimeout(() => {
      if (get().toastMessage === msg) {
        set({ toastMessage: null });
      }
    }, 2800);
  },

  bootstrap: async () => {
    const data = await window.workbench.bootstrap();
    const evaluated = evaluateWatchlist(data.watchedProcesses || [], [], watchPrevStates);
    watchPrevStates = evaluated.nextStates;
    set({
      ready: true,
      userdataDir: data.userdataDir,
      settings: { uiMode: 'simple', fontScale: 'normal', ...data.settings },
      themes: data.themes,
      layouts: data.layouts,
      activeLayoutName: data.activeLayoutName,
      tasks: data.tasks,
      watchedProcesses: data.watchedProcesses || [],
      watchedStatuses: evaluated.statuses,
      sshHosts: data.sshHosts,
      snippets: data.snippets,
      snapshots: data.snapshots,
      diyWidgets: data.diyWidgets,
      radar: data.radar,
      quota: data.quota ?? null,
      cliStatus: data.cliStatus,
      hookStatus: data.hookStatus,
    });
    get().applyTheme(data.settings.themeId);
    void get().refreshProcesses();
    if (!data.quota) {
      void get().refreshQuota(false);
    }
  },

  updateSettings: async (patch) => {
    const updated = await window.workbench.saveSettings(patch);
    set({ settings: updated });
    if (patch.themeId || patch.fontScale) {
      get().applyTheme(updated.themeId);
    }
  },

  saveThemes: async (themes) => {
    const saved = await window.workbench.saveThemes(themes);
    set({ themes: saved });
    const curTheme = get().settings?.themeId;
    if (curTheme) get().applyTheme(curTheme);
  },

  saveLayout: async (name, items) => {
    const layouts = await window.workbench.saveLayout(name, items);
    set({ layouts, activeLayoutName: name });
  },

  setActiveLayoutName: (name) => set({ activeLayoutName: name }),

  saveTasks: async (tasks) => {
    set({ tasks });
    await window.workbench.saveTasks(tasks);
  },

  setTasks: (tasks) => set({ tasks }),

  saveWatchedProcesses: async (rules) => {
    const saved = await window.workbench.saveWatchedProcesses(rules);
    const evaluated = evaluateWatchlist(saved, get().processes, watchPrevStates);
    watchPrevStates = evaluated.nextStates;
    set({ watchedProcesses: saved, watchedStatuses: evaluated.statuses });
  },

  refreshProcesses: async () => {
    if (get().processesLoading) return;
    set({ processesLoading: true });
    try {
      const processes = await window.workbench.listProcesses();
      const evaluated = evaluateWatchlist(get().watchedProcesses, processes, watchPrevStates);
      watchPrevStates = evaluated.nextStates;
      for (const exited of evaluated.exitedRules) {
        void window.workbench.notifySimple(
          '监控的进程已结束',
          `「${exited.label}」刚刚停止运行`
        );
      }
      set({ processes, watchedStatuses: evaluated.statuses, processesLoading: false });
    } catch {
      set({ processesLoading: false });
    }
  },

  saveSshHosts: async (hosts) => {
    const saved = await window.workbench.saveSshHosts(hosts);
    set({ sshHosts: saved });
  },

  importSshConfig: async () => {
    const hosts = await window.workbench.importSshConfig();
    set({ sshHosts: hosts });
    get().showToast(`已导入 ~/.ssh/config（共 ${hosts.length} 台主机）`);
  },

  saveSnippets: async (snippets) => {
    set({ snippets });
    await window.workbench.saveSnippets(snippets);
  },

  saveSnapshots: async (snapshots) => {
    set({ snapshots });
    await window.workbench.saveSnapshots(snapshots);
  },

  setRadar: (snap) => set({ radar: snap }),
  setQuota: (snap) => set({ quota: snap }),

  refreshQuota: async (force = true) => {
    if (get().quotaLoading) return;
    set({ quotaLoading: true });
    try {
      const snap = force
        ? await window.workbench.refreshQuotaSnapshot()
        : await window.workbench.getQuotaSnapshot();
      set({ quota: snap, quotaLoading: false });
    } catch {
      set({ quotaLoading: false });
    }
  },

  dismissRadarRun: async (runId) => {
    const snap = await window.workbench.dismissRadarRun(runId);
    set({ radar: snap });
  },

  dismissCompletedRuns: async () => {
    const snap = await window.workbench.dismissCompletedRuns();
    set({ radar: snap });
  },

  updateFocusMode: async (patch) => {
    const snap = await window.workbench.setFocusMode(patch);
    set({ radar: snap });
  },

  refreshHookStatus: async () => {
    const hookStatus = await window.workbench.getHookStatus();
    set({ hookStatus });
  },

  installHooks: async (target) => {
    const hookStatus = await window.workbench.installHooks(target);
    set({ hookStatus });
    get().showToast(`已开启 ${target.toUpperCase()} 对话自动监听`);
  },

  uninstallHooks: async (target) => {
    const hookStatus = await window.workbench.uninstallHooks(target);
    set({ hookStatus });
    get().showToast(`已关闭 ${target.toUpperCase()} 对话自动监听`);
  },

  refreshCliStatus: async () => {
    const cliStatus = await window.workbench.getCliStatus();
    set({ cliStatus });
  },

  setDiyWidgets: (widgets) => set({ diyWidgets: widgets }),

  addAgyAttachment: (item) => {
    const cleaned = redactSecrets(item.content);
    const att: AgyContextAttachment = {
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: item.kind,
      label: item.label,
      content: cleaned.redacted,
      redactedCount: cleaned.count,
    };
    set((s) => ({ agyAttachments: [...s.agyAttachments.slice(-5), att] }));
  },

  removeAgyAttachment: (id) =>
    set((s) => ({ agyAttachments: s.agyAttachments.filter((a) => a.id !== id) })),

  clearAgyAttachments: () => set({ agyAttachments: [] }),

  setAgyPromptDraft: (draft) => set({ agyPromptDraft: draft }),

  sendContextToAgy: (attachment, suggestedPrompt) => {
    get().addAgyAttachment(attachment);
    set({ agyPromptDraft: suggestedPrompt });
    if ((get().settings?.uiMode || 'simple') === 'simple') {
      set({ activeNavTab: 'more' });
    }
    workbenchBus.emit('agy:focus-mini');
    get().showToast(`已发送「${attachment.label}」给 AGY 助手`);
  },

  pushAgyStreamEvent: (ev) => {
    set((s) => {
      const existing: AgySessionState = s.agySessions[ev.sessionKey] || {
        sessionKey: ev.sessionKey,
        running: true,
        events: [],
        lastPrompt: '',
      };
      const done = ev.type === 'result' || ev.type === 'error';
      const updated: AgySessionState = {
        ...existing,
        conversationId: ev.conversationId || existing.conversationId,
        running: done ? false : true,
        events: [...existing.events.slice(-120), ev],
      };
      return {
        agySessions: {
          ...s.agySessions,
          [ev.sessionKey]: updated,
        },
      };
    });
  },

  startAgySession: async (sessionKey, prompt, opts) => {
    const settings = get().settings;
    const prev = get().agySessions[sessionKey];
    set((s) => ({
      agySessions: {
        ...s.agySessions,
        [sessionKey]: {
          sessionKey,
          conversationId: opts?.conversationId || prev?.conversationId,
          running: true,
          events: [],
          lastPrompt: prompt,
        },
      },
    }));

    const res = await window.workbench.startAgyRun({
      sessionKey,
      prompt,
      cwd: settings?.activeProjectDir || '.',
      mode: opts?.mode || settings?.agyDefaultMode || 'default',
      conversationId: opts?.conversationId || prev?.conversationId,
      title: opts?.title,
    });

    if (!res.ok) {
      set((s) => {
        const cur = s.agySessions[sessionKey];
        if (!cur) return {};
        return {
          agySessions: {
            ...s.agySessions,
            [sessionKey]: { ...cur, running: false },
          },
        };
      });
      get().showToast(res.error || 'AGY 启动失败');
    }
  },

  clearAgySession: (sessionKey) =>
    set((s) => {
      const next = { ...s.agySessions };
      delete next[sessionKey];
      return { agySessions: next };
    }),
}));
