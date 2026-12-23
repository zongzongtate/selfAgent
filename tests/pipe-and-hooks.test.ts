import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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

    // 2. AGY edits the same file -> triggers multi-agent conflict alert
    const r2 = await hm.runForwarderSmokeTest('agy', 'PreToolUse', {
      conversationId: 'agy-c1',
      cwd: 'd:/tools/self-tool',
      toolName: 'edit_file',
      toolInput: { Path: 'src/shared/types.ts' },
    });
    expect(r2.exitCode).toBe(0);
    expect(r2.stdout).toBe('{}');

    // 3. Codex edits same file
    const r3 = await hm.runForwarderSmokeTest('codex', 'PreToolUse', {
      session_id: 'codex-s1',
      cwd: 'D:\\tools\\self-tool',
      tool_name: 'apply_patch',
      file_path: 'src/shared/types.ts',
    });
    expect(r3.exitCode).toBe(0);

    await new Promise((res) => setTimeout(res, 140));

    expect(received.length).toBe(3);
    const snap = radar.getSnapshot();
    expect(snap.counts.running).toBe(2);
    expect(snap.conflicts.length).toBeGreaterThanOrEqual(1);
    expect(snap.conflicts[0].severity).toBe('high');

    // 4. AGY Stop with fullyIdle=false stays running
    const r4 = await hm.runForwarderSmokeTest('agy', 'Stop', {
      conversationId: 'agy-c1',
      cwd: 'd:/tools/self-tool',
      terminationReason: 'completed',
      fullyIdle: false,
    });
    expect(r4.exitCode).toBe(0);
    await new Promise((res) => setTimeout(res, 90));

    const agyRun = radar.getSnapshot().runs.find((x) => x.agent === 'agy');
    expect(agyRun?.status).toBe('running');
    expect(agyRun?.fullyIdle).toBe(false);

    // 5. Codex finishes -> completed_unseen
    await hm.runForwarderSmokeTest('codex', 'Stop', {
      session_id: 'codex-s1',
      cwd: 'D:\\tools\\self-tool',
      terminationReason: 'completed',
      fullyIdle: true,
    });
    await new Promise((res) => setTimeout(res, 90));

    const codexRun = radar.getSnapshot().runs.find((x) => x.agent === 'codex');
    expect(codexRun?.status).toBe('completed_unseen');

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
});
