import { safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Stores optional SSH passwords encrypted via Windows DPAPI (`electron.safeStorage`).
 * NEVER writes plaintext passwords to disk. If OS encryption is unavailable,
 * refuses to persist passwords and falls back to memory-only for the current session.
 */
export class SshCredentialService {
  private readonly vaultPath: string;
  private readonly memoryFallback = new Map<string, string>();

  constructor(userdataDir: string) {
    this.vaultPath = path.join(userdataDir, 'ssh-vault.enc.json');
  }

  public isPersistentEncryptionAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  private readVault(): Record<string, string> {
    try {
      if (!fs.existsSync(this.vaultPath)) return {};
      return JSON.parse(fs.readFileSync(this.vaultPath, 'utf8')) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private writeVault(vault: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.vaultPath), { recursive: true });
    const tmp = `${this.vaultPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(vault, null, 2), 'utf8');
    fs.renameSync(tmp, this.vaultPath);
  }

  public savePassword(hostId: string, password: string): { ok: boolean; persisted: boolean } {
    if (!hostId || !password) return { ok: false, persisted: false };
    if (this.isPersistentEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(password).toString('base64');
      const vault = this.readVault();
      vault[hostId] = encrypted;
      this.writeVault(vault);
      this.memoryFallback.delete(hostId);
      return { ok: true, persisted: true };
    }
    this.memoryFallback.set(hostId, password);
    return { ok: true, persisted: false };
  }

  public getPassword(hostId: string): string | null {
    if (this.memoryFallback.has(hostId)) {
      return this.memoryFallback.get(hostId) || null;
    }
    if (!this.isPersistentEncryptionAvailable()) return null;
    try {
      const vault = this.readVault();
      const b64 = vault[hostId];
      if (!b64) return null;
      return safeStorage.decryptString(Buffer.from(b64, 'base64'));
    } catch {
      return null;
    }
  }

  public hasPassword(hostId: string): boolean {
    if (this.memoryFallback.has(hostId)) return true;
    const vault = this.readVault();
    return Boolean(vault[hostId]);
  }

  public deletePassword(hostId: string): void {
    this.memoryFallback.delete(hostId);
    const vault = this.readVault();
    if (vault[hostId]) {
      delete vault[hostId];
      this.writeVault(vault);
    }
  }
}
