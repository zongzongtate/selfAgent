import { describe, expect, it } from 'vitest';
import { buildAgyTaskExtractPrompt, parseAgyTasksFromOutput } from '../src/shared/task-parser';
import { evaluateWatchlist, matchWatchedProcess } from '../src/shared/process-watchlist';
import { formatSshPreviewCommand, parsePastedSshCommand } from '../src/shared/ssh-command-parser';
import { buildSafeSshArgs, validateSshHost } from '../src/shared/ssh-guard';
import type { ProcessInfo, SshHostProfile, WatchedProcessRule } from '../src/shared/types';

describe('AGY task extraction', () => {
  const opts = { todayIso: '2026-12-23', project: '工作台', now: 42 };
  const parse = (source: string) => parseAgyTasksFromOutput(source, opts);

  it('describes the output contract and keeps the source material separate', () => {
    const raw = '周会\n明天跟进 "A"';
    const prompt = buildAgyTaskExtractPrompt(raw, opts);
    for (const token of [opts.todayIso, opts.project, '```json', '数组', 'title', 'note', 'priority',
      'low', 'medium', 'high', 'urgent', 'startDate', 'endDate', 'YYYY-MM-DD', JSON.stringify(raw)]) {
      expect(prompt).toContain(token);
    }
  });

  it('prefers a JSON fence and ignores model-supplied app state', () => {
    const row = { title: '  核对排期 ', note: '  截止周五 ', priority: 'HIGH', id: 'foreign',
      progress: 80, pinned: true, dependsOn: ['x'], project: 'other', status: 'done' };
    const tasks = parse('[{"title":"example"}]\n```JSON\r\n' + JSON.stringify([row]) + '\r\n```\n- 说明');
    expect(tasks).toEqual([{
      id: expect.any(String), title: '核对排期', note: '截止周五', priority: 'high', color: '#f59e0b',
      startDate: opts.todayIso, endDate: opts.todayIso, project: opts.project, status: 'todo',
      pinned: false, dependsOn: [], progress: 0, createdAt: 42, updatedAt: 42,
    }]);
    expect(tasks[0].id).not.toBe('foreign');
  });

  it('handles wrapped tasks, CLI prefixes, nested fields and quoted delimiters', () => {
    const note = '见 "]}" 和 \\[备注]';
    const rows = [{ title: '排期', note, extra: [{ ignored: true }] }];
    for (const payload of [rows, { tasks: rows }]) {
      expect(parse(`[INFO] 正在处理\n${JSON.stringify(payload)}\n[done]`)).toMatchObject([{ title: '排期', note }]);
    }
  });

  it('ignores CLI color codes and numeric progress markers before real tasks', () => {
    expect(parse('\x1b[32m[1] done\x1b[0m\n[{"title":"发布"}]')).toMatchObject([{ title: '发布' }]);
    expect(parse('[2] done\n- [ ] 发布')).toMatchObject([{ title: '发布' }]);
  });

  it('skips malformed entries, cycles colors and creates independent tasks across repeated imports', () => {
    const entries = ['urgent', 'low', 'medium', 'high', 'unknown', null].map(priority => ({ title: 'A', priority, note: 1 }));
    const source = JSON.stringify([null, 1, {}, { title: ' ' }, { title: [] }, ...entries]);
    const tasks = parse(source);
    expect(tasks.map(t => t.priority)).toEqual(['urgent', 'low', 'medium', 'high', 'medium', 'medium']);
    expect(tasks.map(t => t.color)).toEqual(['#f59e0b', '#38bdf8', '#10b981', '#a78bfa', '#f43f5e', '#f59e0b']);
    expect(tasks.every(t => t.note === '')).toBe(true);
    expect(new Set([...tasks, ...parse(source)].map(t => t.id)).size).toBe(12);
    expect(tasks[0].dependsOn).not.toBe(tasks[1].dependsOn);
  });

  it.each([
    ['2028-02-29', '2028-03-01', '2028-02-29', '2028-03-01'],
    ['2026-02-29', '2026-04-31', opts.todayIso, opts.todayIso],
    ['2026-12-26', '2026-12-24', '2026-12-26', '2026-12-26'],
    ['2026-1-2', '2026-13-01', opts.todayIso, opts.todayIso],
    ['2026-12-24', null, '2026-12-24', '2026-12-24'],
    ['2026-01-02', 'bad', '2026-01-02', opts.todayIso],
  ])('normalizes dates %s through %s', (startDate, endDate, start, end) => {
    const tasks = parse(JSON.stringify([{ title: '跟进', startDate, endDate }]));
    expect(tasks).toMatchObject([{ startDate: start, endDate: end }]);
  });

  it('falls back to checkboxes, numbered lists and bullets after malformed JSON', () => {
    const source = '```json\n[{invalid}]\n```\n说明\r\n- [ ] 开会\r\n  1. 整理\n• 发布\n* [x] 归档\n- [ ] ';
    expect(parse(source).map(t => t.title)).toEqual(['开会', '整理', '发布', '归档']);
  });

  it.each(['', ' \r\n ', '无任务', '[]', '{"tasks":null}', '```json\n[]\n```\n- 说明', '[{ "title": '])(
    'returns no tasks for %j', source => expect(parse(source)).toEqual([]),
  );
});

describe('process watchlist', () => {
  const rule: WatchedProcessRule = {
    id: 'worker', label: '任务', matchMode: 'keyword', provider: 'all', processName: 'node',
    notifyOnExit: true, createdAt: 0,
  };
  const local: ProcessInfo = {
    key: 'pc:7:t1', deviceId: 'pc', deviceName: 'PC', provider: 'local',
    pid: 7, parentPid: 1, createTime: 't1', name: 'NODE.EXE', commandLine: 'Node Worker.js', category: 'node',
  };
  const remote: ProcessInfo = { ...local, key: 'dev:7:t2', deviceId: 'dev', provider: 'ssh',
    name: 'node', commandLine: 'node index.js', createTime: 't2' };
  const all = [local, remote, { ...remote, name: 'node-helper', key: 'dev:8:t3', pid: 8 }];
  const match = (patch: Partial<WatchedProcessRule>) => matchWatchedProcess({ ...rule, ...patch }, all);

  it('matches whole executable names and ANDs keywords with provider and device filters', () => {
    expect(match({ processName: ' Node.exe ' })).toEqual([local, remote]);
    expect(match({ keyword: ' WORKER ' })).toEqual([local]);
    expect(match({ keyword: 'index', provider: 'ssh' })).toEqual([remote]);
    expect(match({ deviceId: 'dev', provider: 'local' })).toEqual([]);
    expect(match({ deviceId: 'dev' })).toEqual([remote]);
    expect(match({ processName: '', keyword: 'HELPER' })).toEqual([all[2]]);
    expect(match({ processName: ' ', keyword: '\t' })).toEqual([]);
  });

  it('checks creation time to distinguish a reused PID on the same device', () => {
    const exact = { ...rule, matchMode: 'exact_pid', exactPid: 7, deviceId: 'pc', exactCreateTime: 't1' } as const;
    const reused = { ...local, key: 'pc:7:t3', createTime: 't3' };
    expect(matchWatchedProcess(exact, [...all, reused])).toEqual([local]);
    expect(matchWatchedProcess(exact, [reused])).toEqual([]);
    for (const exactCreateTime of [undefined, '', 'unknown']) {
      expect(matchWatchedProcess({ ...exact, exactCreateTime }, [reused, remote])).toEqual([reused]);
    }
    expect(match({ matchMode: 'exact_pid' })).toEqual([]);
  });

  it('returns only watched items and drops deleted rules without mutating previous states', () => {
    const prev = new Map([['old', { running: true }]]);
    expect(evaluateWatchlist([], all, prev)).toEqual({ statuses: [], exitedRules: [], nextStates: new Map() });
    expect(prev.size).toBe(1);
  });

  it('notifies once per running-to-stopped transition after the final match exits', () => {
    const rules = [rule, { ...rule, id: 'silent', notifyOnExit: false }];
    const first = evaluateWatchlist(rules, [], new Map(), 1);
    expect(first.exitedRules).toEqual([]);
    expect(first.statuses[0].lastSeenAt).toBeUndefined();
    const active = evaluateWatchlist(rules, all, first.nextStates, 2);
    expect(active.statuses[0]).toEqual({ rule, running: true, matches: [local, remote], lastSeenAt: 2 });
    const partial = evaluateWatchlist(rules, [remote], active.nextStates, 3);
    expect(partial.exitedRules).toEqual([]);
    const stopped = evaluateWatchlist(rules, [], partial.nextStates, 4);
    expect(stopped.exitedRules).toEqual([rule]);
    expect(stopped.statuses[0]).toEqual({ rule, running: false, matches: [], lastSeenAt: 3 });
    expect(partial.nextStates.get(rule.id)).toEqual({ running: true, lastSeenAt: 3 });
    const idle = evaluateWatchlist(rules, [], stopped.nextStates, 5);
    expect(idle.exitedRules).toEqual([]);
    expect(idle.nextStates.get(rule.id)?.lastSeenAt).toBe(3);
    const restarted = evaluateWatchlist(rules, [local], idle.nextStates, 6);
    expect(evaluateWatchlist(rules, [], restarted.nextStates, 7).exitedRules).toEqual([rule]);
  });
});

const host: SshHostProfile = {
  id: 'h1', alias: 'work', hostName: 'dev.example', user: 'me', env: 'DEV', group: '', pinned: false, presets: [],
};

describe('SSH paste and preview', () => {
  it('quotes an identity path that would otherwise be PowerShell splatting syntax', () => {
    expect(formatSshPreviewCommand({ ...host, identityFile: '@args' })).toContain('-i "@args"');
  });

  it('parses the complete connection and round-trips the preview', () => {
    const result = parsePastedSshCommand('ssh -p 2222 -i ~/.ssh/id_ed25519 -J jump@bastion root@10.0.0.8');
    expect(result).toEqual({ ok: true, fields: {
      alias: '10.0.0.8', hostName: '10.0.0.8', port: 2222, user: 'root', env: 'DEV',
      authMethod: 'identity_file', identityFile: '~/.ssh/id_ed25519', proxyJump: 'jump@bastion',
    } });
    if (result.ok) {
      const preview = formatSshPreviewCommand({ ...host, ...result.fields });
      expect(preview).toBe('ssh -p 2222 -i ~/.ssh/id_ed25519 -J jump@bastion -- root@10.0.0.8');
      expect(parsePastedSshCommand(preview)).toEqual(result);
    }
  });

  it('preserves Windows paths, quoted values, compact options and environment tags', () => {
    const key = String.raw`C:\Users\me\.ssh\my key.pem`;
    const result = parsePastedSshCommand(`SSH.EXE -l admin -p2200 -i "${key}" -Jjump:23 prod-2.site`);
    expect(result).toMatchObject({ ok: true, fields: {
      identityFile: key, user: 'admin', port: 2200, proxyJump: 'jump:23', env: 'PROD', hostName: 'prod-2.site',
    } });
    if (result.ok) {
      const preview = formatSshPreviewCommand({ ...host, ...result.fields });
      expect(preview).toContain(`-i "${key}"`);
      expect(parsePastedSshCommand(preview)).toEqual(result);
    }
  });

  it.each([
    ['qa.example.com', 'qa.example.com', 'TEST'],
    ['ssh me@[2001:db8::1]', '2001:db8::1', 'DEV'],
    ['-lme ::1', '::1', 'DEV'],
    ['me@10.0.0.1', '10.0.0.1', 'DEV'],
  ])('accepts %s with default credentials', (command, hostName, env) => {
    expect(parsePastedSshCommand(command)).toMatchObject({
      ok: true, fields: { hostName, env, port: 22, authMethod: 'default_key' },
    });
  });

  it.each([
    '', 'ssh', 'ssh -i', 'ssh -i "" server', 'ssh -i "broken server', 'ssh -p 0 server',
    'ssh -p 65536 server', 'ssh -p 1e2 server', 'ssh -p 22 -p 21 server', 'ssh -l a b@server',
    'ssh -oProxyCommand=calc server', 'ssh -o ProxyCommand=calc server', 'ssh -F config server',
    'ssh -- -oProxyCommand=calc', 'ssh user@-host', 'ssh @host', 'ssh a@b@host', 'ssh host;id',
    'ssh host whoami', 'ssh host\nssh other', 'ssh host:2222', 'ssh [abc]', 'ssh :::',
    'ssh 999.0.0.1', 'ssh -J user@-bad host', 'ssh -i "$(calc)" host',
  ])('rejects unsupported or unsafe input %j', input => {
    expect(parsePastedSshCommand(input)).toEqual({ ok: false, error: expect.any(String) });
  });
});

describe('SSH connection guard', () => {
  it('uses only the alias for config hosts and lets explicit auth override legacy fields', () => {
    const imported = { ...host, port: 2222, identityFile: 'old', fromSshConfig: true };
    expect(buildSafeSshArgs(imported)).toEqual({ ok: true, args: ['--', 'work'] });
    expect(buildSafeSshArgs({ ...host, authMethod: 'ssh_config', port: 2222, identityFile: 'old' }))
      .toEqual({ ok: true, args: ['--', 'work'] });
    expect(buildSafeSshArgs({ ...imported, authMethod: 'default_key' }))
      .toEqual({ ok: true, args: ['-p', '2222', '--', 'me@dev.example'] });
    expect(validateSshHost({ ...host, authMethod: 'ssh_config', alias: '-bad' }).ok).toBe(false);
  });

  it('keeps password authentication interactive and never puts a saved password or stale key in args', () => {
    const profile = { ...host, authMethod: 'password', hasSavedPassword: true, identityFile: 'old' } as const;
    const preference = 'PreferredAuthentications=password,keyboard-interactive';
    expect(buildSafeSshArgs(profile, { forceTty: true })).toEqual({
      ok: true, args: ['-t', '-o', preference, '--', 'me@dev.example'],
    });
    expect(formatSshPreviewCommand(profile)).toContain(preference);
    expect(buildSafeSshArgs(profile, { batchMode: true, connectTimeoutSec: 90, remoteCommand: 'uptime' }))
      .toEqual({ ok: true, args: ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=30', '--', 'me@dev.example', 'uptime'] });
  });

  it('honors a legacy private key and passes a multi-hop route as one argument', () => {
    const proxyJump = 'jump@bastion:2222,ops@[2001:db8::5]:22';
    const profile = { ...host, identityFile: '~/.ssh/我的 key', proxyJump };
    expect(buildSafeSshArgs(profile)).toEqual({
      ok: true, args: ['-i', profile.identityFile, '-J', proxyJump, '--', 'me@dev.example'],
    });
    expect(buildSafeSshArgs({ ...profile, authMethod: 'ssh_config' }))
      .toEqual({ ok: true, args: ['-J', proxyJump, '--', 'work'] });
  });

  it.each([undefined, '', '   ', '-bad', 'key;calc', 'key\nother', 'key"file', '`calc`', '$(calc)', '%PATH%'])(
    'requires a safe identity path for identity_file (%j)', identityFile => {
      const profile = { ...host, authMethod: 'identity_file', identityFile } as const;
      expect(validateSshHost(profile).ok).toBe(false);
      expect(buildSafeSshArgs(profile).ok).toBe(false);
      expect(formatSshPreviewCommand(profile)).toBe('');
    },
  );

  it.each(['-bad', 'bad host', 'bad;host', 'bad\nhost', 'bad|host', 'user@@host', 'bad@-host',
    'host:0', 'host:65536', 'host:bad', 'host,', 'host,-bad', '[:::]:22', '$(calc)'])(
    'rejects an invalid jump before building a command (%j)', proxyJump => {
      const profile = { ...host, proxyJump };
      expect(validateSshHost(profile).ok).toBe(false);
      expect(buildSafeSshArgs(profile).ok).toBe(false);
      expect(formatSshPreviewCommand(profile)).toBe('');
    },
  );
});
