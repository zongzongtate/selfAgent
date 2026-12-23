import type {
  AgentRun, ConflictAlert, FocusModeState, IncomingRadarEvent, RadarSnapshot,
} from './types';
import { parseModelAndEffort } from './model-meta';

export type RadarNotificationIntent = {
  kind: 'completed' | 'needs_attention' | 'all_done' | 'conflict';
  title: string;
  body: string;
  urgency: 'normal' | 'critical';
  runId?: string;
};

const active = (run: AgentRun) =>
  run.status === 'running' || run.status === 'needs_attention';
const copyRun = (run: AgentRun): AgentRun => ({ ...run, touchedFiles: [...run.touchedFiles] });
const sourceRank = { managed: 3, hook: 3, watcher: 2, heuristic: 1 };

// Keep original spelling for display. Only compare normalized keys.
function pathKey(path: string, cwd = ''): string {
  const absolute = /^(?:[a-z]:|[\\/])/i.test(path);
  const full = (cwd && !absolute ? `${cwd}/${path}` : path).replace(/\\/g, '/');
  const prefix = full.match(/^(?:[a-z]:\/|\/\/|\/)/i)?.[0] ?? '';
  const parts: string[] = [];
  for (const part of full.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else if (part !== '..' || !prefix) parts.push(part);
  }
  const key = prefix + parts.join('/');
  return prefix === '/' ? key : key.toLowerCase();
}

export class RadarEngine {
  private readonly runs = new Map<string, AgentRun>();
  private readonly unknownSince = new Map<string, number>();
  private readonly git = new Map<string, { branch?: string; dirtyFiles: string[] }>();
  private focus: FocusModeState = {
    enabled: false, notifyWhenAllDone: false, completedTtlMs: 300_000,
    soundEnabled: true, suppressedCount: 0,
  };

  ingest(event: IncomingRadarEvent): { run: AgentRun; notifications: RadarNotificationIntent[] } {
    const { agent, conversationId, eventType, source, filePath } = event;
    const id = `${agent}:${conversationId}`;
    const now = event.timestamp ?? Date.now();
    const previous = this.runs.get(id);
    const notifications: RadarNotificationIntent[] = [];
    const heuristic = source === 'heuristic';
    const confidence = heuristic ? 'low' : source === 'watcher' ? 'high' : event.confidence ?? 'high';
    const differentTurn = previous?.turnId && event.turnId && previous.turnId !== event.turnId;
    const starting = eventType === 'turn_start' || eventType === 'session_start';
    if (previous && (now < previous.lastActiveAt || (differentTurn && !starting))) {
      return { run: copyRun(previous), notifications };
    }
    if (previous && sourceRank[source] < sourceRank[previous.source]) {
      // A watcher can take over only on a new turn after the previous one stopped running.
      const newTurn = source === 'watcher' && eventType === 'turn_start' && previous.status !== 'running'
        && now > previous.lastActiveAt && (!previous.turnId || !event.turnId || differentTurn);
      if (source === 'watcher' && previous.status === 'running'
          && (eventType === 'heartbeat' || eventType === 'turn_start')) {
        const meta = parseModelAndEffort(agent, event.model, event.reasoningEffort);
        previous.model ??= meta.model;
        previous.modelLabel ??= event.modelLabel ?? meta.modelLabel;
        previous.reasoningEffort ??= meta.reasoningEffort;
        previous.clientSurface ??= event.clientSurface;
        if (!previous.cwd && event.cwd) {
          previous.cwd = event.cwd;
          previous.project = event.cwd.split(/[\\/]/).filter(Boolean).at(-1) || previous.project;
          previous.branch = this.git.get(pathKey(event.cwd))?.branch;
        }
      }
      if (!newTurn && !(heuristic && eventType === 'turn_cancel')) {
        return { run: copyRun(previous), notifications };
      }
    }
    if (previous && eventType === 'turn_cancel') {
      this.dismiss(id);
      return { run: copyRun(previous), notifications };
    }

    const keepHigh = previous?.confidence === 'high' && confidence === 'low';
    const reset = !keepHigh && (differentTurn || (starting && previous?.status !== 'running'));
    const meta = event.model !== undefined || event.reasoningEffort !== undefined
      ? parseModelAndEffort(
          agent, event.model ?? previous?.model,
          event.reasoningEffort ?? (reset ? undefined : previous?.reasoningEffort),
        )
      : undefined;
    const cwd = event.cwd ?? previous?.cwd;
    const project = cwd?.split(/[\\/]/).filter(Boolean).at(-1) || '未知项目';
    const sameProject = previous?.cwd === cwd || pathKey(previous?.cwd ?? '') === pathKey(cwd ?? '');
    const run: AgentRun = {
      id, agent, conversationId, cwd, project,
      turnId: reset ? event.turnId : event.turnId ?? previous?.turnId,
      source: keepHigh ? previous.source : source,
      clientSurface: event.clientSurface ?? previous?.clientSurface,
      model: meta?.model ?? previous?.model,
      modelLabel: event.modelLabel ?? (event.model ? meta?.modelLabel : undefined) ?? previous?.modelLabel,
      reasoningEffort: meta ? meta.reasoningEffort : previous?.reasoningEffort,
      contextRemainingPercent: event.contextRemainingPercent ?? previous?.contextRemainingPercent,
      confidence: keepHigh ? 'high' : confidence,
      title: event.title ?? previous?.title ?? project,
      branch: cwd ? this.git.get(pathKey(cwd))?.branch : undefined,
      lastTool: event.toolName ?? (reset ? undefined : previous?.lastTool),
      touchedFiles: !reset && sameProject && previous ? [...previous.touchedFiles] : [],
      status: 'running', fullyIdle: false,
      startedAt: reset ? now : previous?.startedAt ?? now, lastActiveAt: now,
    };
    if (filePath) {
      const key = pathKey(filePath, cwd);
      run.touchedFiles = run.touchedFiles.filter(file => pathKey(file, cwd) !== key).slice(-29);
      run.touchedFiles.push(filePath);
    }
    if (eventType === 'turn_cancel') return { run, notifications };
    if (!reset && previous?.status === 'completed_unseen' && eventType === 'turn_complete') {
      return { run: copyRun(previous), notifications };
    }
    this.unknownSince.delete(id);
    this.runs.set(id, run);
    this.enforceBounds();
    const title = `${agent === 'agy' ? 'AGY' : 'Codex'} · ${project}`;
    if (eventType === 'permission_request' || eventType === 'turn_error') {
      run.status = 'needs_attention';
      run.phase = eventType === 'turn_error' ? '执行出错' : '等待授权';
      run.reason = event.terminationReason ?? run.phase;
      notifications.push({ kind: 'needs_attention', title, body: run.phase, urgency: 'critical', runId: id });
    } else if (eventType === 'turn_complete') {
      if (event.fullyIdle === false) {
        run.phase = '后台任务运行中';
      } else if (!heuristic && confidence === 'high') {
        run.status = 'completed_unseen';
        run.fullyIdle = true;
        run.completedAt = now;
        run.expiresAt = now + this.focus.completedTtlMs;
        if (this.focus.enabled) this.focus.suppressedCount++;
        else notifications.push({ kind: 'completed', title, body: '已完成', urgency: 'normal', runId: id });
        if (this.focus.notifyWhenAllDone && ![...this.runs.values()].some(active)) {
          notifications.push({ kind: 'all_done', title: '全部任务', body: '已完成', urgency: 'normal' });
          this.focus.notifyWhenAllDone = false;
        }
      }
    } else if (eventType === 'heartbeat' && previous?.fullyIdle === false) {
      run.phase = previous.status === 'running' ? previous.phase : undefined;
    }
    return { run: copyRun(run), notifications };
  }

  /**
   * Atomically migrates a temporary managed run key (e.g. `agy:agy-managed-foo`)
   * to the real conversation ID reported by CLI `init`, merging touched files
   * and timestamps with any existing hook run so no ghost `running` card remains.
   */
  rekeyRun(agent: AgentRun['agent'], oldConversationId: string, newConversationId: string): boolean {
    if (!oldConversationId || !newConversationId || oldConversationId === newConversationId) {
      return false;
    }
    const oldId = `${agent}:${oldConversationId}`;
    const newId = `${agent}:${newConversationId}`;
    const oldRun = this.runs.get(oldId);
    if (!oldRun) return false;

    const existingTarget = this.runs.get(newId);
    const mergedFiles: string[] = [];
    const seen = new Set<string>();
    const cwd = existingTarget?.cwd ?? oldRun.cwd;
    for (const f of [...(existingTarget?.touchedFiles ?? []), ...oldRun.touchedFiles]) {
      const k = pathKey(f, cwd);
      if (!seen.has(k)) {
        seen.add(k);
        mergedFiles.push(f);
      }
    }

    const merged: AgentRun = existingTarget
      ? {
          ...existingTarget,
          id: newId,
          conversationId: newConversationId,
          startedAt: Math.min(existingTarget.startedAt, oldRun.startedAt),
          lastActiveAt: Math.max(existingTarget.lastActiveAt, oldRun.lastActiveAt),
          touchedFiles: mergedFiles.slice(-30),
          title: existingTarget.title || oldRun.title,
          cwd: existingTarget.cwd ?? oldRun.cwd,
          branch: existingTarget.branch ?? oldRun.branch,
          lastTool: existingTarget.lastTool ?? oldRun.lastTool,
          clientSurface: existingTarget.clientSurface ?? oldRun.clientSurface,
          model: existingTarget.model ?? oldRun.model,
          modelLabel: existingTarget.modelLabel ?? oldRun.modelLabel,
          reasoningEffort: existingTarget.reasoningEffort ?? oldRun.reasoningEffort,
          contextRemainingPercent: existingTarget.contextRemainingPercent ?? oldRun.contextRemainingPercent,
          source: oldRun.source === 'managed' || sourceRank[oldRun.source] > sourceRank[existingTarget.source]
            ? oldRun.source : existingTarget.source,
          confidence:
            existingTarget.confidence === 'high' || oldRun.confidence === 'high'
              ? 'high'
              : 'low',
        }
      : {
          ...oldRun,
          id: newId,
          conversationId: newConversationId,
          touchedFiles: mergedFiles.slice(-30),
        };

    this.runs.delete(oldId);
    this.unknownSince.delete(oldId);
    this.runs.set(newId, merged);
    return true;
  }

  private enforceBounds(maxRuns = 200): void {
    if (this.runs.size <= maxRuns) return;
    const sorted = [...this.runs.values()].sort((a, b) => {
      const rank = (s: AgentRun['status']) =>
        s === 'completed_unseen' ? 0 : s === 'unknown' ? 1 : 2;
      return rank(a.status) - rank(b.status) || a.lastActiveAt - b.lastActiveAt;
    });
    for (const candidate of sorted) {
      if (this.runs.size <= maxRuns) break;
      this.dismiss(candidate.id);
    }
  }

  dismiss(runId: string): boolean {
    const run = this.runs.get(runId);
    if (!run) return false;
    this.runs.delete(runId);
    this.unknownSince.delete(runId);
    if (run.cwd) {
      const key = pathKey(run.cwd);
      if (![...this.runs.values()].some(other => other.cwd && pathKey(other.cwd) === key)) {
        this.git.delete(key);
      }
    }
    return true;
  }

  dismissCompleted(): number {
    let count = 0;
    for (const run of this.runs.values()) {
      if (run.status === 'completed_unseen' && this.dismiss(run.id)) count++;
    }
    return count;
  }

  sweep(now = Date.now()): { removedIds: string[]; markedUnknownIds: string[] } {
    const removedIds: string[] = [];
    const markedUnknownIds: string[] = [];
    for (const run of this.runs.values()) {
      if ((run.status === 'completed_unseen' && (run.expiresAt ?? Infinity) <= now) ||
          (run.status === 'unknown' && now - (this.unknownSince.get(run.id) ?? run.lastActiveAt) > 600_000)) {
        this.dismiss(run.id);
        removedIds.push(run.id);
      } else if (
        active(run) &&
        ((run.source === 'heuristic' && now - run.lastActiveAt > 1_800_000) ||
          now - run.lastActiveAt > 43_200_000)
      ) {
        run.status = 'unknown';
        this.unknownSince.set(run.id, now);
        markedUnknownIds.push(run.id);
      }
    }
    return { removedIds, markedUnknownIds };
  }

  updateGitDirty(cwd: string, branch: string | undefined, dirtyFiles: string[]): void {
    const key = pathKey(cwd);
    this.git.set(key, { branch, dirtyFiles: [...dirtyFiles] });
    for (const run of this.runs.values()) {
      if (run.cwd && pathKey(run.cwd) === key) run.branch = branch;
    }
  }

  getConflicts(now = Date.now()): ConflictAlert[] {
    const groups = new Map<string, AgentRun[]>();
    for (const run of this.runs.values()) {
      if (!active(run) || !run.cwd) continue;
      const key = pathKey(run.cwd);
      const group = groups.get(key) ?? [];
      group.push(run);
      groups.set(key, group);
    }
    const alerts: ConflictAlert[] = [];
    for (const [key, group] of groups) {
      if (group.length < 2) continue;
      const first = group[0];
      const files = new Map<string, string>();
      const overlap = new Set<string>();
      for (const run of group) {
        for (const file of run.touchedFiles) {
          const name = pathKey(file, run.cwd);
          const seen = files.get(name);
          if (seen) overlap.add(seen);
          else files.set(name, file);
        }
      }
      if (!overlap.size && group.every(run => run.agent === first.agent)) continue;
      const git = this.git.get(key);
      alerts.push({
        id: `conflict:${key}`, cwd: first.cwd ?? key, project: first.project, branch: git?.branch,
        severity: overlap.size ? 'high' : 'medium', detectedAt: now,
        overlappingFiles: [...overlap], gitDirtyFiles: [...(git?.dirtyFiles ?? [])],
        agents: group.map(({ agent, id, title, touchedFiles }) =>
          ({ agent, runId: id, title, touchedFiles: [...touchedFiles] })),
      });
    }
    return alerts;
  }

  setFocusMode(patch: Partial<FocusModeState>): { focus: FocusModeState; flushedSummaryCount: number } {
    const leaving = this.focus.enabled && patch.enabled === false;
    const flushedSummaryCount = leaving ? this.focus.suppressedCount : 0;
    this.focus = { ...this.focus, ...patch };
    if (leaving) this.focus.suppressedCount = 0;
    return { focus: { ...this.focus }, flushedSummaryCount };
  }

  getSnapshot(now = Date.now()): RadarSnapshot {
    const runs = [...this.runs.values()].map(copyRun).sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    const counts = { running: 0, needsAttention: 0, completedUnseen: 0, total: runs.length };
    for (const run of runs) {
      if (run.status === 'running') counts.running++;
      if (run.status === 'needs_attention') counts.needsAttention++;
      if (run.status === 'completed_unseen') counts.completedUnseen++;
    }
    return { runs, counts, conflicts: this.getConflicts(now), focus: { ...this.focus } };
  }
}
