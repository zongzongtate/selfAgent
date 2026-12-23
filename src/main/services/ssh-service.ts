import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assessSshCommandRisk,
  buildSafeSshArgs,
  parseSshConfig,
} from '../../shared/ssh-guard';
import type { SshExecResult, SshHostProfile } from '../../shared/types';

function escapeWtArg(arg: string): string {
  // Windows Terminal treats bare `;` as a subcommand separator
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
          merged.push(p);
        }
      }
      return merged;
    } catch {
      return existing;
    }
  }

  private verifyIdentityFileIfPresent(host: SshHostProfile): { ok: true; host: SshHostProfile } | { ok: false; error: string } {
    if (host.fromSshConfig || !host.identityFile) return { ok: true, host };
    try {
      const real = fs.realpathSync(host.identityFile);
      if (!fs.statSync(real).isFile()) {
        return { ok: false, error: 'SSH 私钥路径不是有效文件' };
      }
      return { ok: true, host: { ...host, identityFile: real } };
    } catch {
      return { ok: false, error: `SSH 私钥文件不存在: ${host.identityFile}` };
    }
  }

  /**
   * Opens an interactive SSH session in Windows Terminal (or falls back cleanly to
   * PowerShell `-EncodedCommand` without `cmd.exe /c start` double-parsing).
   */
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
        // Clean fallback using PowerShell -EncodedCommand (zero cmd.exe shell interpolation)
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

  /**
   * Executes a remote command in the background via native OpenSSH (`ssh.exe`),
   * enforcing host validation, option boundary (`--`), and DEV/TEST/PROD risk guards.
   */
  public runBackgroundCommand(
    host: SshHostProfile,
    command: string,
    confirmed = false
  ): Promise<SshExecResult> {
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
