import type { ProcessInfo, WatchedProcessRule, WatchedProcessStatus } from './types';

type WatchStates = Map<string, { running: boolean; lastSeenAt?: number }>;

function processName(name: string): string {
  return name.trim().toLowerCase().replace(/\.exe$/, '');
}

export function matchWatchedProcess(rule: WatchedProcessRule, processes: ProcessInfo[]): ProcessInfo[] {
  const name = processName(rule.processName ?? '');
  const keyword = rule.keyword?.trim().toLowerCase();
  const created = rule.exactCreateTime?.trim();
  if (rule.matchMode === 'keyword' && !name && !keyword) return [];

  return processes.filter(process => {
    if (rule.provider !== 'all' && rule.provider !== process.provider) return false;
    if (rule.deviceId && rule.deviceId !== process.deviceId) return false;
    if (rule.matchMode === 'exact_pid') {
      return process.pid === rule.exactPid && (!created || created === 'unknown' || process.createTime === created);
    }
    if (rule.matchMode !== 'keyword' || (name && processName(process.name) !== name)) return false;
    return !keyword || process.name.toLowerCase().includes(keyword) || process.commandLine.toLowerCase().includes(keyword);
  });
}

export function evaluateWatchlist(
  rules: WatchedProcessRule[], processes: ProcessInfo[], prevStates: WatchStates, now = Date.now(),
): { statuses: WatchedProcessStatus[]; exitedRules: WatchedProcessRule[]; nextStates: WatchStates } {
  const nextStates: WatchStates = new Map();
  const exitedRules: WatchedProcessRule[] = [];
  const statuses = rules.map(rule => {
    const prev = prevStates.get(rule.id);
    const matches = matchWatchedProcess(rule, processes);
    const running = matches.length > 0;
    const lastSeenAt = running ? now : prev?.lastSeenAt;
    if (prev?.running === true && !running && rule.notifyOnExit === true) exitedRules.push(rule);
    nextStates.set(rule.id, { running, lastSeenAt });
    return { rule, running, matches, lastSeenAt };
  });
  return { statuses, exitedRules, nextStates };
}
