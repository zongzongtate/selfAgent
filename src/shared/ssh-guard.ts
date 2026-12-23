import type { SshEnvTag, SshHostProfile } from './types';

export function inferSshEnvironment(alias: string, host: string): SshEnvTag {
  const name = `${alias} ${host}`;
  if (/(?:^|[^a-z])(?:prod(?:uction)?|prd|online|master|live)(?![a-z])/i.test(name)) return 'PROD';
  if (/(?:^|[^a-z])(?:test|stage|staging|stg|qa|uat)(?![a-z])/i.test(name)) return 'TEST';
  return 'DEV';
}

function splitArgs(input: string): string[] {
  const args: string[] = [];
  let word = '';
  let quote = '';
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === '\\' && /["'#\s]/.test(input[i + 1] ?? '')) word += input[++i];
    else if (quote) {
      if (c === quote) quote = '';
      else word += c;
    } else if (c === '#') break;
    else if (c === '"' || c === "'") quote = c;
    else if (/\s/.test(c)) {
      if (word) args.push(word);
      word = '';
    } else word += c;
  }
  if (word) args.push(word);
  return args;
}

function matchesHost(patterns: string[], alias: string): boolean {
  let matched = false;
  for (const pattern of patterns) {
    const negative = pattern.startsWith('!');
    const escaped = pattern.slice(negative ? 1 : 0).replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*').replace(/\?/g, '.');
    if (!new RegExp(`^${escaped}$`, 'i').test(alias)) continue;
    if (negative) return false;
    matched = true;
  }
  return matched;
}

export function parseSshConfig(configText: string): SshHostProfile[] {
  const aliases = new Map<string, string>();
  const blocks: Array<{ patterns: string[]; options: Map<string, string> }> = [];
  let block = { patterns: ['*'], options: new Map<string, string>() };
  blocks.push(block);
  for (const line of configText.split(/\r?\n/)) {
    const match = /^\s*(\w+)(?:\s*=\s*|\s+)(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const args = splitArgs(match[2]);
    if (key === 'host' || key === 'match') {
      // Match criteria can depend on the local machine. Never evaluate exec.
      block = { patterns: key === 'host' ? args : [], options: new Map() };
      blocks.push(block);
      for (const alias of block.patterns) {
        if (!/[!*?]/.test(alias) && !aliases.has(alias.toLowerCase())) aliases.set(alias.toLowerCase(), alias);
      }
    } else if (args.length && !block.options.has(key)) {
      block.options.set(key, args.join(' '));
    }
  }
  return [...aliases.values()].map(alias => {
    const options = new Map<string, string>();
    for (const { patterns, options: values } of blocks) {
      if (!matchesHost(patterns, alias)) continue;
      for (const [key, value] of values) {
        if (!options.has(key)) options.set(key, value);
      }
    }
    const hostName = (options.get('hostname') ?? alias).replace(/%h/g, () => alias);
    const port = Number(options.get('port'));
    return {
      id: `ssh:${alias}`, alias, hostName, env: inferSshEnvironment(alias, hostName),
      user: options.get('user'), identityFile: options.get('identityfile'),
      port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined,
      group: 'SSH Config', pinned: false, presets: [], fromSshConfig: true,
    };
  });
}

const readOnly = new Set([
  'ps', 'df', 'free', 'uptime', 'tail', 'head', 'ls', 'cat', 'pwd', 'whoami',
  'uname', 'id', 'du', 'wc', 'stat', 'lsblk', 'lscpu',
]);

export function isReadOnlySafeCommand(command: string): boolean {
  // Only literal arguments. No shell expansion, newlines, redirection or chaining.
  if (!/^[\w .,:/@%+=\t-]+$/u.test(command) || /[\r\n]/.test(command)) return false;
  const [name, ...args] = command.trim().split(/\s+/);
  if (name === 'nvidia-smi') {
    return args.every(arg => /^(?:-L|-q|-x|--list-gpus|--query|--query-(?:gpu|compute-apps)=[\w.,-]+|--format=csv(?:,noheader|,nounits)*|-i|\d+(?:,\d+)*)$/.test(arg));
  }
  if (name === 'hostname' || name === 'date') return args.length === 0;
  return readOnly.has(name);
}

const dangers: Array<[RegExp, string]> = [
  [/\b(?:rm|rmdir|unlink|shred|mkfs(?:\.\w+)?|dd|wipefs|fdisk|parted|truncate)\b/i, '删除文件或改写存储'],
  [/\b(?:shutdown|reboot|poweroff|halt)\b/i, '关闭或重启系统'],
  [/\bsystemctl\b[^;&|\n]*\b(?:restart|stop|disable|mask|isolate|reboot|poweroff)\b/i, '中断系统服务'],
  [/\bdocker(?:-compose)?\b[^;&|\n]*\b(?:rm|stop|down|kill|prune|restart)\b/i, '中断或删除容器'],
  [/\b(?:kill|pkill|killall)\s+(?:-s\s+)?-?(?:9|KILL|SIGKILL)\b/i, '强制终止进程'],
  [/\b(?:drop\s+(?:table|database|schema)|delete\s+from|truncate)\b/i, '删除数据库内容'],
  [/\b(?:chmod|chown|chgrp)\s+[^;&|\n]*(?:-[a-z]*R|--recursive)/i, '递归修改文件权限'],
  [/(?:>\s*\/|\btee\b[^;&|\n]*\s\/|\|\s*(?:sudo\s+)?(?:cp|mv|install)\b[^;&|\n]*\s\/)/i, '写入绝对路径'],
];

export function assessSshCommandRisk(
  host: Pick<SshHostProfile, 'alias' | 'hostName' | 'env'>, command: string,
): { level: 'safe' | 'warn' | 'danger'; requiresConfirm: boolean; reasons: string[] } {
  if (isReadOnlySafeCommand(command)) return { level: 'safe', requiresConfirm: false, reasons: [] };
  const normalized = command.replace(/\\\r?\n/g, '').replace(/['"\\]/g, '');
  const reasons = dangers.filter(([pattern]) => pattern.test(normalized)).map(([, reason]) => reason);
  if (reasons.length) return { level: 'danger', requiresConfirm: true, reasons };
  const production = host.env === 'PROD';
  return {
    level: 'warn', requiresConfirm: production,
    reasons: [production ? '生产环境执行非白名单命令需要确认' : '未识别为纯只读命令'],
  };
}

type Connection = Pick<SshHostProfile,
  'alias' | 'hostName' | 'user' | 'port' | 'identityFile' | 'fromSshConfig' | 'authMethod' | 'proxyJump'>;

function authMethod(host: Connection) {
  // Profiles saved before authMethod was introduced used these two fields.
  return host.authMethod ?? (host.fromSshConfig ? 'ssh_config' : host.identityFile ? 'identity_file' : 'default_key');
}

const SAFE_SSH_USER = /^(?!-)[A-Za-z0-9._-]{1,64}$/;

export function normalizeSshHostName(address: string): string {
  return address.includes(':') ? address.replace(/^\[(.*)\]$/, '$1') : address;
}

function validAddress(address: string): boolean {
  if (typeof address !== 'string' || !address || address.length > 253) return false;
  if (address.includes(':')) {
    const ip = normalizeSshHostName(address);
    if (!/^[a-fA-F0-9:.]+$/.test(ip)) return false;
    try {
      // The URL parser validates compressed IPv6 and IPv4-mapped addresses in both runtimes.
      new URL(`http://[${ip}]/`);
      return true;
    } catch {
      return false;
    }
  }
  if (/^\d+(?:\.\d+){3}$/.test(address)) {
    return address.split('.').every(part => part.length <= 3 && Number(part) <= 255);
  }
  return address.replace(/\.$/, '').split('.').every(label => /^(?!-)[\w-]{1,63}(?<!-)$/.test(label));
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function validJump(hop: string): boolean {
  const match = /^(?:([^@]+)@)?(\[[^\]]+\]|[^:@]+)(?::(\d{1,5}))?$/.exec(hop);
  return !!match && (!match[1] || SAFE_SSH_USER.test(match[1])) && validAddress(match[2])
    && (!match[3] || validPort(Number(match[3])));
}

export function validateSshHost(
  host: Connection
): { ok: true } | { ok: false; error: string } {
  const method = authMethod(host);
  if (!['ssh_config', 'password', 'identity_file', 'default_key'].includes(method)) {
    return { ok: false, error: 'SSH 认证方式不合法' };
  }
  const config = method === 'ssh_config';
  if (!validAddress(config ? host.alias : host.hostName)) {
    return { ok: false, error: 'SSH 主机别名或地址包含非法字符或以 "-" 开头' };
  }
  if (!config && host.user && !SAFE_SSH_USER.test(host.user)) {
    return { ok: false, error: 'SSH 用户名格式不合法' };
  }
  if (!config && host.port !== undefined && !validPort(host.port)) {
    return { ok: false, error: 'SSH 端口必须是 1-65535 的整数' };
  }
  if (method === 'identity_file') {
    const path = host.identityFile;
    if (typeof path !== 'string' || !path || path !== path.trim() || path.startsWith('-') || /[\\/]$/.test(path)
      || !/^[\p{L}\p{M}\p{N} ._:/\\~@#+(),=-]+$/u.test(path)) {
      return { ok: false, error: 'SSH 私钥路径不合法' };
    }
  }
  if (host.proxyJump && (typeof host.proxyJump !== 'string' || !host.proxyJump.split(',').every(validJump))) {
    return { ok: false, error: 'SSH 跳板机格式应为 [用户@]主机[:端口]，IPv6 需使用方括号' };
  }
  return { ok: true };
}

export function buildSafeSshArgs(
  host: Connection,
  opts?: { batchMode?: boolean; connectTimeoutSec?: number; forceTty?: boolean; remoteCommand?: string }
): { ok: true; args: string[] } | { ok: false; error: string } {
  const checked = validateSshHost(host);
  if (!checked.ok) return checked;

  const args: string[] = [];
  if (opts?.batchMode) {
    args.push('-o', 'BatchMode=yes');
  }
  if (opts?.connectTimeoutSec) {
    args.push('-o', `ConnectTimeout=${Math.max(1, Math.min(30, Math.floor(opts.connectTimeoutSec)))}`);
  }
  if (opts?.forceTty) {
    args.push('-t');
  }
  const method = authMethod(host);
  if (method !== 'ssh_config') {
    if (host.port && host.port !== 22) {
      args.push('-p', String(host.port));
    }
    if (method === 'identity_file' && host.identityFile) {
      args.push('-i', host.identityFile);
    }
    if (method === 'password' && !opts?.batchMode) {
      args.push('-o', 'PreferredAuthentications=password,keyboard-interactive');
    }
  }
  if (host.proxyJump) args.push('-J', host.proxyJump);

  const destination = method === 'ssh_config'
    ? host.alias
    : (host.user ? `${host.user}@` : '') + normalizeSshHostName(host.hostName);

  // `--` terminates OpenSSH option parsing so destination can never be parsed as `-o...`
  args.push('--', destination);
  if (opts?.remoteCommand) {
    args.push(opts.remoteCommand);
  }
  return { ok: true, args };
}
