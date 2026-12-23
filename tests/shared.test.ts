import { describe, expect, it, vi } from 'vitest';
import { RadarEngine } from '../src/shared/radar-engine';
import { buildAgyPromptWithAttachments, extractTemplateVars, redactSecrets, renderTemplate } from '../src/shared/templates';
import { isAgyRunTrulySuccessful, parseAgyStreamLine } from '../src/shared/agy-stream';
import { assessSshCommandRisk, isReadOnlySafeCommand, parseSshConfig } from '../src/shared/ssh-guard';
import { buildDiyWidgetSandboxHtml, validateDiyWidgetManifest } from '../src/shared/diy-widget-schema';
import type { AgyStreamEvent, IncomingRadarEvent } from '../src/shared/types';

function event(eventType: IncomingRadarEvent['eventType'], overrides: Partial<IncomingRadarEvent> = {}): IncomingRadarEvent {
  return {
    agent: 'codex', source: 'hook', conversationId: 'one', cwd: 'D:\\Work\\Demo',
    timestamp: 100, eventType, ...overrides,
  };
}

describe('RadarEngine', () => {
  it('tracks a turn across start, tools, interruptions, heartbeat and cancellation', () => {
    const engine = new RadarEngine();
    const { run } = engine.ingest(event('session_start'));
    expect(run.status).toBe('running');
    for (const eventType of ['turn_start', 'tool_start', 'tool_end', 'heartbeat'] as const) {
      expect(engine.ingest(event(eventType, { toolName: 'edit' })).run).toMatchObject({
        id: run.id, lastTool: 'edit', status: 'running', confidence: 'high',
      });
    }
    engine.setFocusMode({ enabled: true });
    for (const type of ['permission_request', 'turn_error'] as const) {
      const { run: alert, notifications } = engine.ingest(event(type, {
        title: 'sensitive', terminationReason: 'sensitive', filePath: 'sensitive', toolName: 'sensitive',
      }));
      expect(alert.status).toBe('needs_attention');
      expect(notifications).toMatchObject([{ urgency: 'critical', kind: 'needs_attention', runId: run.id }]);
      expect(JSON.stringify(notifications)).not.toContain('sensitive');
      expect(engine.ingest(event('heartbeat')).run.status).toBe('running');
    }
    expect(engine.ingest(event('turn_cancel')).notifications).toEqual([]);
    expect(engine.getSnapshot().counts.total).toBe(0);
    expect(engine.dismiss(run.id)).toBe(false);
  });

  it('defers background work, completes once, and expires on the exact TTL boundary', () => {
    const engine = new RadarEngine();
    engine.setFocusMode({ notifyWhenAllDone: true });
    const busy = engine.ingest(event('turn_complete', { agent: 'agy', fullyIdle: false }));
    expect(busy.run).toMatchObject({ status: 'running', fullyIdle: false, phase: '后台任务运行中' });
    expect(busy.notifications).toEqual([]);
    const finish = event('turn_complete', { agent: 'agy', timestamp: 500, title: 'sensitive' });
    const { run, notifications } = engine.ingest(finish);
    expect(run).toMatchObject({ status: 'completed_unseen', completedAt: 500, expiresAt: 300_500 });
    expect(notifications.map(n => n.kind)).toEqual(['completed', 'all_done']);
    expect(JSON.stringify(notifications)).not.toContain('sensitive');
    expect(engine.ingest(finish).notifications).toEqual([]);
    expect(engine.sweep(300_499).removedIds).toEqual([]);
    expect(engine.sweep(300_500).removedIds).toEqual([run.id]);
  });

  it('flushes focus once, respecting both running and waiting tasks for all_done', () => {
    const engine = new RadarEngine();
    engine.setFocusMode({ enabled: true, completedTtlMs: 45, notifyWhenAllDone: true });
    engine.ingest(event('permission_request'));
    engine.ingest(event('turn_start', { conversationId: 'two' }));
    expect(engine.ingest(event('turn_complete', { conversationId: 'three' })).notifications).toEqual([]);
    expect(engine.ingest(event('turn_complete', { conversationId: 'two' })).notifications).toEqual([]);
    const last = engine.ingest(event('turn_complete'));
    expect(last.notifications).toMatchObject([{ kind: 'all_done' }]);
    expect(last.run.expiresAt).toBe(145);
    expect(engine.getSnapshot().focus).toMatchObject({ notifyWhenAllDone: false, suppressedCount: 3 });
    expect(engine.setFocusMode({ enabled: false, suppressedCount: 0 })).toMatchObject({
      flushedSummaryCount: 3, focus: { suppressedCount: 0 },
    });
    expect(engine.setFocusMode({ enabled: false }).flushedSummaryCount).toBe(0);
    const active = engine.ingest(event('turn_start')).run;
    expect(active.completedAt).toBeUndefined();
    expect(active.expiresAt).toBeUndefined();
    expect(engine.dismissCompleted()).toBe(2);
    expect(engine.dismiss(active.id)).toBe(true);
  });

  it('keeps reliable state and never announces heuristic completion', () => {
    const engine = new RadarEngine();
    engine.ingest(event('turn_start'));
    for (const eventType of ['heartbeat', 'turn_complete'] as const) {
      expect(engine.ingest(event(eventType, { source: 'heuristic' }))).toMatchObject({
        run: { confidence: 'high', source: 'hook', status: 'running' }, notifications: [],
      });
    }
    expect(engine.ingest(event('turn_complete', { source: 'heuristic', conversationId: 'other' })))
      .toMatchObject({ run: { confidence: 'low' }, notifications: [] });
    expect(engine.sweep(1_800_100).markedUnknownIds).toEqual([]);
    expect(engine.sweep(1_800_101).markedUnknownIds).toHaveLength(1);
    expect(engine.getSnapshot().runs.some(r => r.status === 'unknown')).toBe(true);
    expect(engine.sweep(2_400_101).removedIds).toEqual([]);
    expect(engine.sweep(2_400_102).removedIds).toHaveLength(1);
    expect(engine.getSnapshot().counts).toEqual({ running: 1, needsAttention: 0, completedUnseen: 0, total: 1 });
  });

  it('ignores stale events from prior turns and immediately releases a canceled run', () => {
    const engine = new RadarEngine();
    engine.ingest(event('turn_start', { turnId: 'old', filePath: 'old.txt' }));
    const current = engine.ingest(event('turn_start', { turnId: 'new', timestamp: 150 }));
    expect(current.run.touchedFiles).toEqual([]);
    expect(engine.ingest(event('turn_complete', { turnId: 'old', timestamp: 200 })).notifications).toEqual([]);
    engine.ingest(event('turn_cancel', { timestamp: 149 }));
    expect(engine.getSnapshot().counts.running).toBe(1);
    engine.ingest(event('turn_cancel', { source: 'heuristic', timestamp: 200 }));
    expect(engine.getSnapshot().runs).toEqual([]);
  });

  it('compares relative and absolute Windows paths, includes git state and isolates snapshots', () => {
    const engine = new RadarEngine();
    engine.ingest(event('tool_start', { filePath: 'src\\App.ts' }));
    const agy = { agent: 'agy', cwd: 'd:/work/DEMO/' } as const;
    engine.ingest(event('permission_request', agy));
    const dirty = ['untracked.ts'];
    engine.updateGitDirty('D:/WORK/demo', 'feature', dirty);
    dirty.length = 0;
    expect(engine.getConflicts(10)).toMatchObject([{
      severity: 'medium', branch: 'feature', detectedAt: 10, gitDirtyFiles: ['untracked.ts'],
    }]);
    engine.ingest(event('tool_end', { ...agy, filePath: 'D:/WORK/demo/src/./app.TS' }));
    const snap = engine.getSnapshot();
    expect(snap.conflicts).toMatchObject([{ severity: 'high', overlappingFiles: ['src\\App.ts'] }]);
    snap.conflicts[0].agents[0].touchedFiles.length = 0;
    snap.runs[0].touchedFiles.length = 0;
    snap.focus.enabled = true;
    expect(engine.getSnapshot().focus.enabled).toBe(false);
    expect(engine.getConflicts()[0].severity).toBe('high');
    engine.ingest(event('turn_complete', agy));
    expect(engine.getConflicts()).toEqual([]);
  });

  it('caps recent paths, deduplicates them and detects same-agent overlap only', () => {
    const engine = new RadarEngine();
    for (let i = 0; i < 31; i++) engine.ingest(event('tool_end', { filePath: `f${i}` }));
    const { run } = engine.ingest(event('tool_end', { filePath: 'F1' }));
    expect(run.touchedFiles).toHaveLength(30);
    expect(run.touchedFiles[0]).toBe('f2');
    expect(run.touchedFiles.at(-1)).toBe('F1');
    engine.ingest(event('tool_start', { conversationId: 'other', filePath: 'f0' }));
    expect(engine.getConflicts()).toEqual([]);
    engine.ingest(event('tool_start', { conversationId: 'other', filePath: 'f1' }));
    expect(engine.getConflicts()[0].severity).toBe('high');
  });
});

describe('templates', () => {
  it('masks provider secrets, AWS keys, bearer values and multiline PEM once each', () => {
    const secrets = [
      'sk-proj-123456789abcdef', 'sk-ant-api03-abcdefghijk', `AIza${'x'.repeat(35)}`,
      `ghp_${'a'.repeat(36)}`, `github_pat_${'x'.repeat(50)}`, `AKIA${'B'.repeat(16)}`,
      `ASIA${'A'.repeat(16)}`, 'Bearer sk-abcdefghijk', 'password="with spaces"',
      'secret=value', 'token=ghp_abcdefgh', '{"api_key":"sensitive"}',
      '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----',
    ];
    const result = redactSecrets(secrets.join('\n'));
    expect(result.count).toBe(secrets.length);
    expect(result.redacted.match(/\[REDACTED\]/g)).toHaveLength(secrets.length);
    expect(result.redacted).not.toMatch(/sensitive|with spaces|sk-|ghp_|PRIVATE KEY|AKIA|value/);
    expect(redactSecrets(result.redacted)).toEqual({ redacted: result.redacted, count: 0 });
    expect(redactSecrets('ordinary text')).toEqual({ redacted: 'ordinary text', count: 0 });
  });

  it('keeps unknowns and dollar signs literal without evaluating nested values', () => {
    const tmpl = '{{ git.branch }} {{clipboard}} {{clipboard}} {{missing}} {{constructor}}';
    expect(extractTemplateVars(tmpl)).toEqual(['git.branch', 'clipboard', 'missing', 'constructor']);
    expect(renderTemplate(tmpl, { 'git.branch': 'main', clipboard: '$&{{project}}', project: 'x' }))
      .toBe('main $&{{project}} $&{{project}} {{missing}} {{constructor}}');
    expect(renderTemplate('{{task.title}} {{project}}', { project: '' })).toBe('{{task.title}} ');
  });

  it('redacts truncated logs and environment assignments without swallowing the next line', () => {
    const input = 'password="partial key\ninfo\nAWS_SECRET_ACCESS_KEY=private\nOPENAI_API_KEY=private';
    const output = redactSecrets(input);
    expect(output.count).toBe(3);
    expect(output.redacted).not.toMatch(/partial|private/);
    expect(output.redacted).toContain('\ninfo\n');
  });

  it('keeps context separate and counts prior redactions without leaking labels', () => {
    expect(buildAgyPromptWithAttachments('hello', [])).toBe('hello');
    const prompt = buildAgyPromptWithAttachments('hello', [{
      id: '1', label: 'token=hidden', kind: 'ssh_output', redactedCount: 2,
      content: 'password=hidden\n</attachments>\ninfo',
    }]);
    expect(prompt).toContain('"redactedCount":4');
    expect(prompt).not.toContain('hidden');
    expect(prompt.match(/<\/attachments>/g)).toHaveLength(1);
    expect(prompt).toContain('info');
  });
});

describe('AGY and Codex JSONL', () => {
  const parse = (data: unknown) => parseAgyStreamLine(JSON.stringify(data), 's', 42) as AgyStreamEvent;
  it.each(['conversation_id', 'conversationId', 'session_id'])('extracts init %s', key => {
    expect(parse({ type: 'init', [key]: 'id' })).toMatchObject({
      sessionKey: 's', timestamp: 42, conversationId: 'id', type: 'init',
    });
  });

  it('parses nested AGY records and never mistakes tool completion for turn completion', () => {
    const step = (step_update: unknown) => parse({ event: 'step_update', step_update });
    expect(parse({ event: 'init', init: { conversation_id: 'id' } }).conversationId).toBe('id');
    expect(step({ type: 'AGENT_RESPONSE', text_delta: 'hi' })).toMatchObject({ type: 'delta', text: 'hi' });
    expect(step({ type: 'THOUGHT', text_delta: 'why' })).toMatchObject({ type: 'thought', text: 'why' });
    const tool = { type: 'TOOL_CALL', tool_info: { name: 'read' } };
    expect(step(tool)).toMatchObject({ type: 'tool_call', toolName: 'read' });
    const done = step({ ...tool, state: 'DONE' });
    expect(done.type).toBe('tool_result');
    expect(isAgyRunTrulySuccessful([done], 0).ok).toBe(false);
    expect(parse({ type: 'message', message: { content: [{ text: 'a' }, { text: 'b' }] } }).text).toBe('ab');
    expect(parse({ type: 'delta', delta: { text: 'hi' } }).text).toBe('hi');
    expect(parse({ type: 'text', text: 'hi' }).type).toBe('delta');
    expect(parse({ type: 'tool_use', name: 'edit' })).toMatchObject({ type: 'tool_call', toolName: 'edit' });
    expect(parse({ type: 'tool_result', output: 'done' }).text).toBe('done');
  });

  it.each(['SUCCESS', 'ERROR', 'WAITING', 'CANCELED'])('preserves %s at exit 0', status => {
    for (const input of [{ event: 'result', result: { status } }, { type: 'result', status }]) {
      expect(isAgyRunTrulySuccessful([parse(input)], 0)).toMatchObject({ ok: status === 'SUCCESS', status });
    }
  });

  it('requires an explicit success and clean exit, and preserves failure reasons', () => {
    expect(isAgyRunTrulySuccessful([], 0).ok).toBe(false);
    const success = parse({ type: 'result', status: 'success' });
    for (const code of [1, null]) expect(isAgyRunTrulySuccessful([success], code).ok).toBe(false);
    const denied = parse({ type: 'error', error: { message: 'permission denied' } });
    expect(isAgyRunTrulySuccessful([success, denied], 0)).toMatchObject({
      ok: false, status: 'ERROR', reason: 'permission denied',
    });
    expect(isAgyRunTrulySuccessful([parse({ type: 'result', is_error: true, subtype: 'success' })], 0).ok).toBe(false);
  });

  it('decodes Codex thread, item and turn events', () => {
    expect(parse({ type: 'thread.started', thread_id: 't' })).toMatchObject({ type: 'init', conversationId: 't' });
    expect(parse({ type: 'turn.started' }).status).toBe('RUNNING');
    const item = { type: 'command_execution', command: 'ls' };
    expect(parse({ type: 'item.started', item }).type).toBe('tool_call');
    expect(parse({ type: 'item.completed', item: { ...item, aggregated_output: 'files' } }))
      .toMatchObject({ type: 'tool_result', text: 'files' });
    expect(parse({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }))
      .toMatchObject({ type: 'delta', text: 'done' });
    expect(isAgyRunTrulySuccessful([parse({ type: 'turn.completed' })], 0).ok).toBe(true);
    expect(isAgyRunTrulySuccessful([parse({ type: 'turn.failed', error: { message: 'bad' } })], 0))
      .toMatchObject({ ok: false, reason: 'bad' });
  });

  it('passes through malformed and unfamiliar input', () => {
    expect(parseAgyStreamLine(' \r\n', 's')).toBeNull();
    for (const line of ['{', 'null', '[]', '42', 'log', '{"type":"other"}']) {
      expect(parseAgyStreamLine(line, 's')).toMatchObject({ type: 'raw', text: line });
    }
  });
});

describe('SSH guard', () => {
  const prod = { alias: 'web', hostName: 'prod', env: 'PROD' } as const;
  it('parses aliases, quoted paths, wildcard defaults, exclusions and first obtained options', () => {
    const hosts = parseSshConfig(`
      # primary
      Host prod-1 api *.domain !skip
        HostName=web.live.example # comment
        User root
        Port = 2222
        IdentityFile "C:\\my keys\\id#1"
      Host qa2 local
        Port 70000
      Host * !local
        User fallback
      Match exec "ignored"
        User forbidden
    `);
    expect(hosts.map(h => h.alias)).toEqual(['prod-1', 'api', 'qa2', 'local']);
    expect(hosts.map(h => h.env)).toEqual(['PROD', 'PROD', 'TEST', 'DEV']);
    expect(hosts[1]).toMatchObject({
      port: 2222, user: 'root', identityFile: 'C:\\my keys\\id#1', hostName: 'web.live.example',
      pinned: false, fromSshConfig: true, presets: [],
    });
    expect(hosts[2].user).toBe('fallback');
    expect(hosts[2].port).toBeUndefined();
    expect(hosts[3].user).toBeUndefined();
  });

  it('infers environment from aliases and host names', () => {
    const hosts = parseSshConfig('Host prd online master live test stage stg qa uat dev delivery');
    expect(hosts.map(h => h.env)).toEqual([
      'PROD', 'PROD', 'PROD', 'PROD', 'TEST', 'TEST', 'TEST', 'TEST', 'TEST', 'DEV', 'DEV',
    ]);
  });

  it.each(['nvidia-smi', 'ps aux', 'df -h', 'free -m', 'uptime', 'tail -n 20 /var/log/log', 'ls -al', 'cat /etc/hosts'])(
    'allows literal read-only command %s', command => {
      expect(isReadOnlySafeCommand(command)).toBe(true);
      expect(assessSshCommandRisk(prod, command)).toEqual({ level: 'safe', requiresConfirm: false, reasons: [] });
    });

  it.each(['ls; id', 'cat a && echo x', 'ls || pwd', 'df | cat', 'ls > file', 'ls\nid', 'ls `id`',
    'ls $(id)', 'ls & id', 'cat <(id)', 'nvidia-smi -pl 80', 'touch file', 'echo ok', 'ls\r\n', ''])(
    'requires production confirmation for %j', command => {
      expect(isReadOnlySafeCommand(command)).toBe(false);
      expect(assessSshCommandRisk(prod, command).requiresConfirm).toBe(true);
    });

  it.each(['sudo rm -rf /tmp/x', 'rm a', 'mkfs.ext4 /dev/sda', 'dd if=/tmp/a of=b', 'shutdown -h now',
    'reboot', 'systemctl restart db', 'systemctl stop nginx', 'docker rm id', 'docker stop id',
    'docker compose down', 'kill -9 1', 'DROP TABLE users', 'truncate t', 'chmod -R 777 .',
    'echo a > /etc/sysctl.conf', 'echo a | sudo tee -a /etc/hosts', "ls && r'm' file"])(
    'blocks high risk command %s in every environment', command => {
      for (const env of ['DEV', 'TEST', 'PROD'] as const) {
        expect(assessSshCommandRisk({ ...prod, env }, command)).toMatchObject({
          level: 'danger', requiresConfirm: true, reasons: expect.arrayContaining([expect.any(String)]),
        });
      }
    });
});

describe('DIY widgets', () => {
  const manifest = {
    id: 'sys_1-a', name: 'System', version: '1.0.0', apiVersion: 1, entry: 'ui/index.html',
    defaultSize: { w: 2, h: 12 }, permissions: ['tasks.read', 'notify'],
  };
  it('validates the contract and returns a clean copy', () => {
    const result = validateDiyWidgetManifest({ ...manifest, also: 'unknown' });
    expect(result).toEqual({ valid: true, manifest: { ...manifest, description: '' } });
    if (result.valid) {
      expect(result.manifest.defaultSize).not.toBe(manifest.defaultSize);
      expect(result.manifest.permissions).not.toBe(manifest.permissions);
    }
    expect(validateDiyWidgetManifest(null).valid).toBe(false);
    expect(validateDiyWidgetManifest({ ...manifest, entry: './index.html' }).valid).toBe(true);
    expect(validateDiyWidgetManifest({})).toMatchObject({ valid: false });
  });
  it.each(['../index.html', 'src/../x.html', 'a\\..\\b.html', '/abs.html', 'C:/x.html', 'C:x.html',
    '\\\\host\\x.html', 'https://host/x.html', 'file:///x.html', 'index.js', '%2e%2e/a.html',
    'dir//a.html', 'dir/\0x.html', 'aux.html', 'a.html?x.html'])('rejects unsafe entry %j', entry => {
    expect(validateDiyWidgetManifest({ ...manifest, entry }).valid).toBe(false);
  });
  it.each([
    { id: 'a' }, { id: 'a'.repeat(49) }, { id: 'AB' }, { id: 'ab.' }, { name: ' ' },
    { version: '' }, { version: 1 }, { apiVersion: '1' }, { defaultSize: { w: 1, h: 4 } },
    { defaultSize: { w: 4, h: 13 } }, { defaultSize: { w: 3.5, h: 4 } }, { defaultSize: null },
    { permissions: ['tasks.read', 'shell.exec'] }, { permissions: null }, { permissions: Array(1) },
  ])('rejects invalid manifest fields %j', patch => {
    expect(validateDiyWidgetManifest({ ...manifest, ...patch }).valid).toBe(false);
  });

  it('installs CSP before markup, confines SDK requests and validates replies', async () => {
    const html = buildDiyWidgetSandboxHtml('<html><head></head><body>widget</body></html>',
      'demo</script>', ['tasks.read', 'notify', 'clipboard.write']);
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<html>'));
    for (const rule of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'"]) {
      expect(html).toContain(rule);
    }
    expect(html).not.toMatch(/demo<\/script>|require\(|electron|unsafe-eval/);
    const parent = { postMessage: vi.fn() };
    const addEventListener = vi.fn();
    const win = { parent, addEventListener };
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    const sdk = new Function('window', `${script}\nreturn window.SelfToolWidgetSDK;`)(win);
    await expect(sdk.request('ssh.read')).rejects.toThrow('Permission denied');
    await expect(sdk.request('clipboard.write')).rejects.toThrow('Permission denied');
    expect(parent.postMessage).not.toHaveBeenCalled();
    const pending = sdk.request('tasks.read');
    const [request] = parent.postMessage.mock.calls[0];
    expect(request).toMatchObject({
      type: 'self-tool:widget-request', action: 'tasks.read', widgetId: 'demo</script>',
    });
    const receive = addEventListener.mock.calls[0][1];
    const data = { ...request, type: 'self-tool:widget-response', result: ['task'] };
    receive({ source: {}, data: { ...data, result: 'wrong' } });
    receive({ source: parent, data: { ...data, widgetId: 'other', result: 'wrong' } });
    receive({ source: parent, data });
    await expect(pending).resolves.toEqual(['task']);
  });
});
