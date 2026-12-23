import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  assessSshCommandRisk,
  buildSafeSshArgs,
  parseSshConfig,
  validateSshHost,
} from '../../shared/ssh-guard';
import type { SshExecResult, SshHostProfile } from '../../shared/types';

function escapeWtArg(arg: string): string {
  return arg.replace(/;/g, '\\;');
}

function psSingleQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

export class SshService {
  private readonly sshConfigPath = path.join(os.homedir(), '.ssh', 'config');

  public importFromSshConfig(existing: SshHostProfile[]): SshHostProfile[] {
    if (!fs.existsSync(this.sshConfigPath)) return existing;
    try {
      const content = fs.readFileSync(this.sshConfigPath, 'utf8');
      const parsed = parseSshConfig(content);
      const byAlias = new Map(existing.map((h) => [h.alias.toLowerCase(), h]));
      const merged = [...existing];
      for (const p of parsed) {
        if (!byAlias.has(p.alias.toLowerCase())) {
          merged.push({ ...p, authMethod: 'ssh_config' });
        }
      }
      return merged;
    } catch {
      return existing;
    }
  }

  private verifyIdentityFileIfPresent(
    host: SshHostProfile
  ): { ok: true; host: SshHostProfile } | { ok: false; error: string } {
    const auth = host.authMethod || (host.fromSshConfig ? 'ssh_config' : host.identityFile ? 'identity_file' : 'default_key');
    if (auth !== 'identity_file') {
      return { ok: true, host: { ...host, authMethod: auth } };
    }
    if (!host.identityFile?.trim()) {
      return { ok: false, error: '当前选择了「私钥文件登录」，请先选择私钥文件' };
    }
    try {
      const expanded = host.identityFile.replace(/^~(?=[\\/])/, os.homedir());
      const real = fs.realpathSync(expanded);
      if (!fs.statSync(real).isFile()) {
        return { ok: false, error: 'SSH 私钥路径不是有效文件' };
      }
      return { ok: true, host: { ...host, authMethod: auth, identityFile: real } };
    } catch {
      return { ok: false, error: `SSH 私钥文件不存在: ${host.identityFile}` };
    }
  }

  /**
   * Quick connectivity test:
   * - For password auth: verifies TCP reachability to host:port (so it never hangs on password prompt)
   * - For key / ssh_config auth: runs `ssh -o BatchMode=yes -o ConnectTimeout=5 ... true`
   */
  public testConnection(
    host: SshHostProfile
  ): Promise<{ ok: boolean; latencyMs: number; message: string }> {
    const start = Date.now();
    const checked = validateSshHost(host);
    if (!checked.ok) {
      return Promise.resolve({ ok: false, latencyMs: 0, message: checked.error });
    }

    const auth = host.authMethod || (host.fromSshConfig ? 'ssh_config' : host.identityFile ? 'identity_file' : 'default_key');

    if (auth === 'password') {
      if (host.proxyJump) {
        return Promise.resolve({
          ok: true,
          latencyMs: 0,
          message: `已配置跳板机 ${host.proxyJump} + 密码模式，请直接点「一键连终端」登录`,
        });
      }
      const port = host.port || 22;
      const cleanHost = host.hostName.replace(/^\[(.*)\]$/, '$1');
      return new Promise((resolve) => {
        const socket = net.createConnection({ host: cleanHost, port });
        let settled = false;
        const finish = (ok: boolean, message: string) => {
          if (settled) return;
          settled = true;
          try {
            socket.destroy();
          } catch {
            // ignore
          }
          resolve({ ok, latencyMs: Date.now() - start, message });
        };
        socket.setTimeout(5000, () => finish(false, `连接 ${host.hostName}:${port} 超时`));
        socket.on('connect', () =>
          finish(true, `端口 ${host.hostName}:${port} 可达（密码模式请点「连终端」登录）`)
        );
        socket.on('error', (err) => finish(false, `无法连接 ${host.hostName}:${port}：${err.message}`));
      });
    }

    const idCheck = this.verifyIdentityFileIfPresent(host);
    if (!idCheck.ok) {
      return Promise.resolve({ ok: false, latencyMs: 0, message: idCheck.error });
    }

    const built = buildSafeSshArgs(idCheck.host, {
      batchMode: true,
      connectTimeoutSec: 5,
      remoteCommand: 'echo SELFT_OK',
    });
    if (!built.ok) {
      return Promise.resolve({ ok: false, latencyMs: 0, message: built.error });
    }

    return new Promise((resolve) => {
      execFile(
        'ssh.exe',
        built.args,
        { timeout: 7000, windowsHide: true },
        (err, stdout, stderr) => {
          const latencyMs = Date.now() - start;
          if (!err && stdout.includes('SELFT_OK')) {
            resolve({ ok: true, latencyMs, message: `免密认证成功 (${latencyMs}ms)` });
          } else {
            resolve({
              ok: false,
              latencyMs,
              message: (stderr || err?.message || '连接失败').trim().slice(0, 180),
            });
          }
        }
      );
    });
  }

  public openInteractiveTerminal(
    host: SshHostProfile,
    initialCommand?: string,
    confirmed = false
  ): Promise<{ ok: boolean; blocked?: boolean; reasons?: string[]; error?: string }> {
    if (initialCommand) {
      const risk = assessSshCommandRisk(host, initialCommand);
      if (risk.requiresConfirm && !confirmed) {
        return Promise.resolve({ ok: false, blocked: true, reasons: risk.reasons });
      }
    }

    const idCheck = this.verifyIdentityFileIfPresent(host);
    if (!idCheck.ok) return Promise.resolve({ ok: false, error: idCheck.error });

    const built = buildSafeSshArgs(idCheck.host, {
      forceTty: Boolean(initialCommand),
      remoteCommand: initialCommand,
    });
    if (!built.ok) return Promise.resolve({ ok: false, error: built.error });

    const safeTitle = `[${host.env}] ${host.alias.replace(/[;\r\n]/g, '')}`;
    const wtArgs = [
      'new-tab',
      '--title',
      safeTitle,
      'ssh.exe',
      ...built.args.map(escapeWtArg),
    ];

    return new Promise((resolve) => {
      const child = spawn('wt.exe', wtArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      let settled = false;
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve({ ok: true });
      });
      child.once('error', () => {
        if (settled) return;
        const psCmd = `& ssh.exe ${built.args.map(psSingleQuote).join(' ')}`;
        const encoded = Buffer.from(psCmd, 'utf16le').toString('base64');
        const fb = spawn(
          'powershell.exe',
          ['-NoProfile', '-NoExit', '-EncodedCommand', encoded],
          { detached: true, stdio: 'ignore', windowsHide: false }
        );
        fb.once('spawn', () => {
          if (settled) return;
          settled = true;
          fb.unref();
          resolve({ ok: true });
        });
        fb.once('error', (err) => {
          if (settled) return;
          settled = true;
          resolve({ ok: false, error: err.message });
        });
      });
    });
  }

  public runBackgroundCommand(
    host: SshHostProfile,
    command: string,
    confirmed = false
  ): Promise<SshExecResult> {
    const auth = host.authMethod || (host.fromSshConfig ? 'ssh_config' : host.identityFile ? 'identity_file' : 'default_key');
    if (auth === 'password') {
      return Promise.resolve({
        hostId: host.id,
        command,
        exitCode: null,
        stdout: '',
        stderr: '密码登录主机无法静默后台执行，请点击「连终端」在交互终端中运行。',
        durationMs: 0,
        blocked: true,
        blockReason: '密码登录需交互终端',
      });
    }

    const risk = assessSshCommandRisk(host, command);
    if (risk.requiresConfirm && !confirmed) {
      return Promise.resolve({
        hostId: host.id,
        command,
        exitCode: null,
        stdout: '',
        stderr: '',
        durationMs: 0,
        blocked: true,
        blockReason: risk.reasons.join('；'),
      });
    }

    const idCheck = this.verifyIdentityFileIfPresent(host);
    if (!idCheck.ok) {
      return Promise.resolve({
        hostId: host.id,
        command,
        exitCode: null,
        stdout: '',
        stderr: idCheck.error,
        durationMs: 0,
        blocked: true,
        blockReason: idCheck.error,
      });
    }

    const built = buildSafeSshArgs(idCheck.host, {
      batchMode: true,
      connectTimeoutSec: 8,
      remoteCommand: command,
    });
    if (!built.ok) {
      return Promise.resolve({
        hostId: host.id,
        command,
        exitCode: null,
        stdout: '',
        stderr: built.error,
        durationMs: 0,
        blocked: true,
        blockReason: built.error,
      });
    }

    const start = Date.now();
    return new Promise((resolve) => {
      execFile(
        'ssh.exe',
        built.args,
        { timeout: 25_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          const exitCode =
            err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
              ? Number((err as NodeJS.ErrnoException & { code?: unknown }).code)
              : err
                ? 1
                : 0;
          resolve({
            hostId: host.id,
            command,
            exitCode,
            stdout: stdout.trim(),
            stderr: (stderr || (err ? err.message : '')).trim(),
            durationMs: Date.now() - start,
          });
        }
      );
    });
  }
}
