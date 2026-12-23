import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DesktopSessionWatcher,
  inspectAgyTranscriptTail,
  inspectCodexRolloutTail,
} from '../src/main/services/desktop-session-watcher';
import { HookManager } from '../src/main/services/hook-manager';
import { RadarPipeCollector } from '../src/main/services/pipe-collector';
import { WidgetService } from '../src/main/services/widget-service';
import { WorkbenchDatabase } from '../src/main/storage/db';
import { isAgyRunTrulySuccessful, parseAgyStreamLine } from '../src/shared/agy-stream';
import { RadarEngine } from '../src/shared/radar-engine';
import { buildSafeSshArgs, validateSshHost } from '../src/shared/ssh-guard';
import type { IncomingRadarEvent } from '../src/shared/types';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore on Windows locked handles
    }
  }
});

describe('P0 Hook Forwarder & Named Pipe Collector Integration', () => {
  const forwarderPath = path.resolve(__dirname, '../src/main/hooks/radar-forwarder.mjs');

  it('delivers Codex and AGY hook events over Windows Named Pipe and updates pure in-memory RadarEngine', async () => {
    const pipeName = `\\\\.\\pipe\\self-tool-test-${process.pid}-${Date.now()}`;
    const stableDir = makeTempDir('selftool-hook-');
    const stableForwarder = path.join(stableDir, 'radar-forwarder.mjs');
    const received: IncomingRadarEvent[] = [];
    const radar = new RadarEngine();

    const collector = new RadarPipeCollector(pipeName, (evt) => {
      received.push(evt);
      radar.ingest(evt);
    });
    expect(await collector.start()).toBe(true);

    const hm = new HookManager(forwarderPath, pipeName, stableForwarder);

    // 1. Codex starts a turn on project X
    const r1 = await hm.runForwarderSmokeTest('codex', 'UserPromptSubmit', {
      session_id: 'codex-s1',
      cwd: 'D:\\tools\\self-tool',
    });
    expect(r1.exitCode).toBe(0);
    expect(r1.stdout).toBe('{}');

    // 2. AGY Desktop edits the same file -> triggers multi-agent conflict alert & parses model/effort/surface
    const r2 = await hm.runForwarderSmokeTest('agy', 'PostToolUse', {
      conversationId: 'agy-c1',
      cwd: 'd:/tools/self-tool',
      workspacePaths: ['d:/tools/self-tool'],
      modelName: 'gemini-4-neon-xhigh',
      transcriptPath: 'C:\\Users\\test\\.gemini\\antigravity\\brain\\agy-c1\\transcript.jsonl',
      toolCall: {
        id: 'tool-1',
        name: 'edit_file',
        args: { Path: 'src/shared/types.ts' },
      },
    });
    expect(r2.exitCode).toBe(0);
    expect(r2.stdout).toBe('{}');

    // 3. Codex Desktop edits same file
    const r3 = await hm.runForwarderSmokeTest('codex', 'PostToolUse', {
      session_id: 'codex-s1',
      cwd: 'D:\\tools\\self-tool',
      model: 'gpt-6.3-astra',
      reasoning_effort: 'high',
      tool_name: 'apply_patch',
      tool_input: { file_path: 'src/shared/types.ts' },
    });
    expect(r3.exitCode).toBe(0);

    await new Promise((res) => setTimeout(res, 160));

    expect(received.length).toBe(3);
    const snap = radar.getSnapshot();
    expect(snap.counts.running).toBe(2);
    expect(snap.conflicts.length).toBeGreaterThanOrEqual(1);
    expect(snap.conflicts[0].severity).toBe('high');

    const agyActive = snap.runs.find((x) => x.agent === 'agy');
    expect(agyActive?.clientSurface).toBe('desktop');
    expect(agyActive?.model).toBe('gemini-4-neon-xhigh');
    expect(agyActive?.modelLabel).toBe('Gemini Neon');
    expect(agyActive?.reasoningEffort).toBe('xhigh');
    expect(agyActive?.lastTool).toBe('edit_file');

    const codexActive = snap.runs.find((x) => x.agent === 'codex');
    expect(codexActive?.model).toBe('gpt-6.3-astra');
    expect(codexActive?.reasoningEffort).toBe('high');

    // 4. AGY Stop with fullyIdle=false stays running AND outputs {"decision":"allow"}
    const r4 = await hm.runForwarderSmokeTest('agy', 'Stop', {
      conversationId: 'agy-c1',
      cwd: 'd:/tools/self-tool',
      modelName: 'gemini-4-neon-xhigh',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: false,
    });
    expect(r4.exitCode).toBe(0);
    expect(r4.stdout).toBe('{"decision":"allow"}');
    await new Promise((res) => setTimeout(res, 100));

    const agyRun = radar.getSnapshot().runs.find((x) => x.agent === 'agy');
    expect(agyRun?.status).toBe('running');
    expect(agyRun?.fullyIdle).toBe(false);

    // 5. Codex finishes -> completed_unseen
    await hm.runForwarderSmokeTest('codex', 'Stop', {
      session_id: 'codex-s1',
      cwd: 'D:\\tools\\self-tool',
      model: 'gpt-6.3-astra',
      terminationReason: 'completed',
      fullyIdle: true,
    });
    await new Promise((res) => setTimeout(res, 100));

    const codexRun = radar.getSnapshot().runs.find((x) => x.agent === 'codex');
    expect(codexRun?.status).toBe('completed_unseen');

    await collector.stop();
  });

  it('installs and uninstalls official AGY 2.0 Desktop named-hook schema and Codex Desktop HooksFile cleanly', () => {
    const dir = makeTempDir('selftool-hooks-schema-');
    const agyHooksPath = path.join(dir, 'agy-hooks.json');
    const codexHooksPath = path.join(dir, 'codex-hooks.json');
    const codexConfigPath = path.join(dir, 'config.toml');
    const stableForwarder = path.join(dir, 'radar-forwarder.mjs');

    // Seed existing user custom hooks to verify non-destructive merge/uninstall
    fs.writeFileSync(
      agyHooksPath,
      JSON.stringify({
        'user-linter': {
          PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: 'echo lint' }] }],
        },
        hooks: {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: 'node "C:\\old\\radar-forwarder.mjs" --agent agy' }],
            },
          ],
        },
      }),
      'utf8'
    );
    fs.writeFileSync(
      codexHooksPath,
      JSON.stringify({
        description: 'My Codex Hooks',
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: 'echo custom-stop', timeout: 10 }] }],
        },
      }),
      'utf8'
    );
    fs.writeFileSync(codexConfigPath, 'notify = ["codex-computer-use.exe", "turn-ended"]\n', 'utf8');

    const hm = new HookManager(forwarderPath, '\\\\.\\pipe\\test-pipe', stableForwarder, {
      agyHooksPath,
      codexHooksPath,
      codexConfigPath,
    });

    hm.installAgyHooks();
    const agyDoc = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
    expect(agyDoc['user-linter']).toBeDefined();
    expect(agyDoc.hooks).toBeUndefined(); // legacy wrapper stripped cleanly
    expect(agyDoc['selftool-radar']).toBeDefined();
    expect(agyDoc['selftool-radar'].enabled).toBe(true);
    expect(agyDoc['selftool-radar'].PreToolUse).toBeUndefined(); // never gates tool permissions
    expect(Array.isArray(agyDoc['selftool-radar'].SessionStart)).toBe(true);
    expect(agyDoc['selftool-radar'].SessionStart[0].type).toBe('command'); // flat array!
    expect(agyDoc['selftool-radar'].Stop[0].type).toBe('command'); // flat array!
    expect(agyDoc['selftool-radar'].PostToolUse[0].matcher).toBe('*'); // grouped!
    expect(agyDoc['selftool-radar'].PostToolUse[0].hooks[0].type).toBe('command');

    hm.installCodexHooks();
    const codexDoc = JSON.parse(fs.readFileSync(codexHooksPath, 'utf8'));
    expect(Object.keys(codexDoc).sort()).toEqual(['description', 'hooks']); // strict HooksFile
    expect(codexDoc.hooks.PreToolUse).toBeUndefined();
    expect(codexDoc.hooks.Stop).toHaveLength(2); // preserved custom-stop + added selftool
    expect(codexDoc.hooks.Interrupt[0].hooks[0].timeout).toBeLessThanOrEqual(3);
    expect(codexDoc.hooks.SessionEnd[0].hooks[0].timeout).toBeLessThanOrEqual(3);

    // Uninstall leaves user hooks intact and config.toml untouched
    hm.uninstallAgyHooks();
    const agyAfter = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
    expect(agyAfter['selftool-radar']).toBeUndefined();
    expect(agyAfter['user-linter']).toBeDefined();

    hm.uninstallCodexHooks();
    const codexAfter = JSON.parse(fs.readFileSync(codexHooksPath, 'utf8'));
    expect(codexAfter.hooks.Stop).toHaveLength(1);
    expect(codexAfter.hooks.Stop[0].hooks[0].command).toBe('echo custom-stop');
    expect(fs.readFileSync(codexConfigPath, 'utf8')).toContain('codex-computer-use.exe');
  });

  it('reads Codex Desktop originator, reasoning effort, and context remaining % from transcript_path metadata', async () => {
    const pipeName = `\\\\.\\pipe\\self-tool-codex-meta-${process.pid}-${Date.now()}`;
    const dir = makeTempDir('selftool-codex-transcript-');
    const transcriptFile = path.join(dir, 'rollout-desktop.jsonl');
    fs.writeFileSync(
      transcriptFile,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { id: 'codex-desk-1', originator: 'Codex Desktop', source: 'vscode' },
        }),
        JSON.stringify({
          type: 'turn_context',
          payload: { model: 'gpt-6.3-astra', effort: 'xhigh' },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: { model_context_window: 200000, last_token_usage: { total_tokens: 50000 } },
          },
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const received: IncomingRadarEvent[] = [];
    const radar = new RadarEngine();
    const collector = new RadarPipeCollector(pipeName, (evt) => {
      received.push(evt);
      radar.ingest(evt);
    });
    await collector.start();

    const hm = new HookManager(forwarderPath, pipeName, path.join(dir, 'radar-forwarder.mjs'));
    const res = await hm.runForwarderSmokeTest('codex', 'UserPromptSubmit', {
      session_id: 'codex-desk-1',
      cwd: 'D:\\tools\\self-tool',
      model: 'gpt-6.3-astra',
      transcript_path: transcriptFile,
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe('{}');

    await new Promise((r) => setTimeout(r, 120));
    const run = radar.getSnapshot().runs.find((x) => x.conversationId === 'codex-desk-1');
    expect(run?.clientSurface).toBe('desktop');
    expect(run?.model).toBe('gpt-6.3-astra');
    expect(run?.reasoningEffort).toBe('xhigh');
    expect(run?.contextRemainingPercent).toBe(75);
    await collector.stop();
  });

  it('fails open (returns {} and exit 0 fast) even when SelfTool desktop app is NOT running', async () => {
    const deadPipe = `\\\\.\\pipe\\self-tool-nonexistent-${Date.now()}`;
    const stableDir = makeTempDir('selftool-hook-offline-');
    const hm = new HookManager(forwarderPath, deadPipe, path.join(stableDir, 'radar-forwarder.mjs'));
    const res = await hm.runForwarderSmokeTest('agy', 'PreToolUse', {
      conversationId: 'agy-offline',
      cwd: 'D:\\tools\\self-tool',
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe('{}');
    expect(res.durationMs).toBeLessThan(1200);
  });

  it('drops malformed JSON cleanly without creating phantom fallback sessions', async () => {
    const pipeName = `\\\\.\\pipe\\self-tool-malformed-${process.pid}-${Date.now()}`;
    const received: IncomingRadarEvent[] = [];
    const collector = new RadarPipeCollector(pipeName, (evt) => received.push(evt));
    await collector.start();

    const { spawn } = await import('node:child_process');
    const res = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [forwarderPath, '--agent', 'agy', '--event', 'PreToolUse', '--pipe', pipeName],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
      );
      let out = '';
      child.stdout.on('data', (d) => (out += String(d)));
      child.on('close', (code) => resolve({ code, out: out.trim() }));
      child.stdin.end('{not-valid-json');
    });

    await new Promise((r) => setTimeout(r, 80));
    expect(res.code).toBe(0);
    expect(res.out).toBe('{}');
    expect(received.length).toBe(0);
    await collector.stop();
  });
});

describe('Security & Lifecycle Hardening Regressions', () => {
  it('rekeys temporary managed AGY/Codex conversationId atomically without ghost running cards', () => {
    const radar = new RadarEngine();
    radar.ingest({
      agent: 'agy',
      source: 'managed',
      eventType: 'turn_start',
      conversationId: 'agy-managed-mini-1',
      cwd: 'D:\\tools\\self-tool',
      timestamp: 1000,
    });

    const migrated = radar.rekeyRun('agy', 'agy-managed-mini-1', 'real-conv-99');
    expect(migrated).toBe(true);

    radar.ingest({
      agent: 'agy',
      source: 'managed',
      eventType: 'turn_complete',
      conversationId: 'real-conv-99',
      cwd: 'D:\\tools\\self-tool',
      fullyIdle: true,
      timestamp: 2000,
    });

    const snap = radar.getSnapshot(2000);
    expect(snap.runs).toHaveLength(1);
    expect(snap.counts.running).toBe(0);
    expect(snap.counts.completedUnseen).toBe(1);
    expect(snap.runs[0].id).toBe('agy:real-conv-99');
  });

  it('blocks SSH option injection in hostName/alias/user and adds -- option boundary', () => {
    expect(
      validateSshHost({
        alias: '-oProxyCommand=calc',
        hostName: '1.2.3.4',
        fromSshConfig: true,
      }).ok
    ).toBe(false);

    expect(
      validateSshHost({
        alias: 'prod',
        hostName: '-oPermitLocalCommand=yes',
        fromSshConfig: false,
      }).ok
    ).toBe(false);

    const safe = buildSafeSshArgs(
      {
        alias: 'dev-box',
        hostName: '192.168.1.100',
        user: 'ubuntu',
        port: 2222,
        fromSshConfig: false,
      },
      { batchMode: true, remoteCommand: 'uptime' }
    );
    expect(safe.ok).toBe(true);
    if (safe.ok) {
      const ddIdx = safe.args.indexOf('--');
      expect(ddIdx).toBeGreaterThan(-1);
      expect(safe.args[ddIdx + 1]).toBe('ubuntu@192.168.1.100');
      expect(safe.args[ddIdx + 2]).toBe('uptime');
    }
  });

  it('prevents hot-reloaded DIY widget manifest edits from escalating permissions without approval', () => {
    const root = makeTempDir('selftool-widgets-');
    const widgetsDir = path.join(root, 'widgets');
    const svc = new WidgetService(widgetsDir, () => {});

    const installed = svc.installWidget(
      {
        id: 'safe-clock',
        name: '安全时钟',
        description: '测试',
        version: '1.0.0',
        apiVersion: 1,
        entry: 'index.html',
        defaultSize: { w: 3, h: 3 },
        permissions: ['notify'],
      },
      '<!DOCTYPE html><html><body>Clock</body></html>'
    );
    expect(installed.ok).toBe(true);
    expect(installed.widget?.manifest.permissions).toEqual(['notify']);

    // Simulate external file tamper trying to silently add clipboard.read + ssh.read
    const manifestFile = path.join(widgetsDir, 'safe-clock', 'manifest.json');
    const tampered = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    tampered.permissions = ['notify', 'clipboard.read', 'ssh.read'];
    fs.writeFileSync(manifestFile, JSON.stringify(tampered), 'utf8');

    const reloaded = svc.listWidgets().find((w) => w.manifest.id === 'safe-clock');
    expect(reloaded?.valid).toBe(true);
    // Unapproved permissions must be stripped!
    expect(reloaded?.manifest.permissions).toEqual(['notify']);
  });

  it('never writes radar state or chat canary markers to persisted userdata files', () => {
    const dir = makeTempDir('selftool-privacy-');
    const db = new WorkbenchDatabase(dir);
    const radar = new RadarEngine();
    const canary = 'PRIVATE_CHAT_CANARY_987654321';

    radar.ingest({
      agent: 'agy',
      source: 'managed',
      eventType: 'turn_start',
      conversationId: 'ephemeral-only',
      title: `AGY · ${canary}`,
      cwd: 'D:\\tools\\self-tool',
    });

    db.saveCollection('tasks', [
      {
        id: 't1',
        title: '普通任务',
        note: '备注',
        status: 'todo',
        priority: 'high',
        color: '#f59e0b',
        project: 'self-tool',
        pinned: true,
        startDate: '2026-12-23',
        endDate: '2026-12-25',
        progress: 20,
        dependsOn: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    db.close();

    // Scan every file written inside `dir` and confirm canary never touched disk
    for (const file of fs.readdirSync(dir)) {
      const content = fs.readFileSync(path.join(dir, file));
      expect(content.includes(Buffer.from(canary, 'utf8'))).toBe(false);
    }
  });

  it('parses real captured agy.exe 1.6.2 stream-json NDJSON output accurately', () => {
    const lines = [
      '{"event":"init","conversation_id":"9178743b-ce4e-404a-8c63-88597101a92b","init":{"cwd":"D:\\\\tools\\\\self-tool","permission_mode":"request-review"}}',
      '{"event":"step_update","step_update":{"conversation_id":"9178743b-ce4e-404a-8c63-88597101a92b","step_index":0,"state":"DONE","step_type":"user_input"}}',
      '{"event":"step_update","step_update":{"conversation_id":"9178743b-ce4e-404a-8c63-88597101a92b","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"READY"}}',
      '{"event":"result","result":{"conversation_id":"9178743b-ce4e-404a-8c63-88597101a92b","status":"SUCCESS","response":"READY\\n"}}',
    ];
    const events = lines
      .map((l) => parseAgyStreamLine(l, 'live-agy-test'))
      .filter((e): e is NonNullable<typeof e> => e !== null);

    expect(events[0]).toMatchObject({
      type: 'init',
      conversationId: '9178743b-ce4e-404a-8c63-88597101a92b',
    });
    expect(events[2]).toMatchObject({ type: 'delta', text: 'READY' });
    expect(events[3]).toMatchObject({ type: 'result', status: 'SUCCESS', text: 'READY\n' });
    expect(isAgyRunTrulySuccessful(events, 0)).toEqual({ ok: true, status: 'SUCCESS' });
  });

  it('detects live running Antigravity Desktop and Codex Desktop sessions via DesktopSessionWatcher without loading idle history', () => {
    const root = makeTempDir('selftool-desktop-watcher-');
    const geminiDir = path.join(root, '.gemini');
    const codexSessionsDir = path.join(root, '.codex', 'sessions', '2026', '12', '23');
    fs.mkdirSync(codexSessionsDir, { recursive: true });

    // 1. Active AGY Desktop conversation (last step has tool_calls -> running)
    const activeAgyLog = path.join(
      geminiDir,
      'antigravity',
      'brain',
      'agy-live-1111',
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    fs.mkdirSync(path.dirname(activeAgyLog), { recursive: true });
    fs.writeFileSync(
      activeAgyLog,
      [
        JSON.stringify({ type: 'USER_INPUT', status: 'DONE', content: 'redacted' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          model: 'gemini-4-hydrogen-tiered-high',
          tool_calls: [{ name: 'run_command' }],
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    // 2. Idle historical AGY conversation (DONE without tool_calls -> must NOT appear on cold start!)
    const idleAgyLog = path.join(
      geminiDir,
      'antigravity',
      'brain',
      'agy-old-2222',
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    fs.mkdirSync(path.dirname(idleAgyLog), { recursive: true });
    fs.writeFileSync(
      idleAgyLog,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-neon-medium',
        content: 'done',
      }) + '\n',
      'utf8'
    );

    // 3. Active Codex Desktop rollout (task_started after no task_complete -> running)
    const activeCodexRollout = path.join(codexSessionsDir, 'rollout-live.jsonl');
    fs.writeFileSync(
      activeCodexRollout,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { id: 'codex-live-3333', cwd: 'D:\\tools\\self-tool', originator: 'Codex Desktop' },
        }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }),
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.3-astra', effort: 'high' } }),
      ].join('\n') + '\n',
      'utf8'
    );

    expect(inspectAgyTranscriptTail(activeAgyLog)?.running).toBe(true);
    expect(inspectAgyTranscriptTail(idleAgyLog)?.running).toBe(false);
    expect(inspectCodexRolloutTail(activeCodexRollout)?.running).toBe(true);

    const radar = new RadarEngine();
    const watcher = new DesktopSessionWatcher((ev) => radar.ingest(ev), {
      geminiDir,
      codexSessionsDir: path.join(root, '.codex', 'sessions'),
    });

    const t0 = Date.now();
    watcher.scanOnce(t0);
    const snap1 = radar.getSnapshot(t0);
    expect(snap1.counts.running).toBe(2);
    expect(snap1.runs.find((r) => r.conversationId === 'agy-old-2222')).toBeUndefined();

    const agyRun = snap1.runs.find((r) => r.conversationId === 'agy-live-1111');
    expect(agyRun?.clientSurface).toBe('desktop');
    expect(agyRun?.modelLabel).toBe('Gemini Hydrogen');
    expect(agyRun?.reasoningEffort).toBe('high');

    const codexRun = snap1.runs.find((r) => r.conversationId === 'codex-live-3333');
    expect(codexRun?.clientSurface).toBe('desktop');
    expect(codexRun?.modelLabel).toBe('GPT-6.3 Astra');
    expect(codexRun?.reasoningEffort).toBe('high');

    // Now simulate AGY finishing its turn -> transitions running -> completed_unseen
    fs.appendFileSync(
      activeAgyLog,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-hydrogen-tiered-high',
        content: 'all done',
      }) + '\n',
      'utf8'
    );
    const future = new Date(t0 + 2000);
    fs.utimesSync(activeAgyLog, future, future);

    watcher.scanOnce(t0 + 3000);
    const snap2 = radar.getSnapshot(t0 + 3000);
    expect(snap2.runs.find((r) => r.conversationId === 'agy-live-1111')?.status).toBe('completed_unseen');
  });
});
