import type { SshEnvTag, SshHostProfile } from './types';

function environment(alias: string, host: string): SshEnvTag {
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
      id: `ssh:${alias}`, alias, hostName, env: environment(alias, hostName),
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

const SAFE_SSH_TOKEN = /^[A-Za-z0-9._:@%+[\]-]{1,253}$/;
const SAFE_SSH_USER = /^[A-Za-z0-9._-]{1,64}$/;

export function validateSshHost(
  host: Pick<SshHostProfile, 'alias' | 'hostName' | 'user' | 'port' | 'identityFile' | 'fromSshConfig'>
): { ok: true } | { ok: false; error: string } {
  const targetToken = host.fromSshConfig ? host.alias : host.hostName;
  if (!targetToken || targetToken.startsWith('-') || !SAFE_SSH_TOKEN.test(targetToken)) {
    return { ok: false, error: 'SSH 主机别名或地址包含非法字符或以 "-" 开头' };
  }
  if (!host.fromSshConfig && host.user !== undefined && host.user !== '') {
    if (host.user.startsWith('-') || !SAFE_SSH_USER.test(host.user)) {
      return { ok: false, error: 'SSH 用户名格式不合法' };
    }
  }
  if (!host.fromSshConfig && host.port !== undefined) {
    if (!Number.isInteger(host.port) || host.port < 1 || host.port > 65535) {
      return { ok: false, error: 'SSH 端口必须是 1-65535 的整数' };
    }
  }
  if (!host.fromSshConfig && host.identityFile !== undefined && host.identityFile !== '') {
    if (host.identityFile.startsWith('-') || /[\r\n\u0000;&|`]/.test(host.identityFile)) {
      return { ok: false, error: 'SSH 私钥路径不合法' };
    }
  }
  return { ok: true };
}

export function buildSafeSshArgs(
  host: Pick<SshHostProfile, 'alias' | 'hostName' | 'user' | 'port' | 'identityFile' | 'fromSshConfig'>,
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
  if (!host.fromSshConfig) {
    if (host.port && host.port !== 22) {
      args.push('-p', String(host.port));
    }
    if (host.identityFile) {
      args.push('-i', host.identityFile);
    }
  }

  const destination = host.fromSshConfig
    ? host.alias
    : host.user
      ? `${host.user}@${host.hostName}`
      : host.hostName;

  // `--` terminates OpenSSH option parsing so destination can never be parsed as `-o...`
  args.push('--', destination);
  if (opts?.remoteCommand) {
    args.push(opts.remoteCommand);
  }
  return { ok: true, args };
}
