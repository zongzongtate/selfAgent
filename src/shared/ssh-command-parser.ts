import { buildSafeSshArgs, inferSshEnvironment, normalizeSshHostName, validateSshHost } from './ssh-guard';
import type { SshAuthMethod, SshEnvTag, SshHostProfile } from './types';

type ParsedFields = {
  alias: string;
  hostName: string;
  user?: string;
  port: number;
  authMethod: SshAuthMethod;
  identityFile?: string;
  proxyJump?: string;
  env: SshEnvTag;
};

// Parse quotes literally without evaluating shell syntax or consuming Windows path separators.
function tokenize(command: string): string[] | undefined {
  const args: string[] = [];
  let word = '';
  let quote = '';
  let started = false;
  for (const c of command) {
    if (!quote && /\s/.test(c)) {
      if (started) args.push(word);
      word = '';
      started = false;
      continue;
    }
    started = true;
    if (c === quote) quote = '';
    else if (!quote && (c === '"' || c === "'")) quote = c;
    else word += c;
  }
  if (quote) return undefined;
  if (started) args.push(word);
  return args;
}

export function parsePastedSshCommand(input: string):
  { ok: true; fields: ParsedFields } | { ok: false; error: string } {
  const command = input.trim();
  if (!command || /[\r\n\0]/.test(command)) return { ok: false, error: '请粘贴一行 SSH 连接命令' };
  const args = tokenize(command);
  if (!args) return { ok: false, error: 'SSH 命令引号未闭合' };

  let i = /^ssh(?:\.exe)?$/i.test(args[0]) ? 1 : 0;
  const options = new Map<string, string>();
  while (args[i]?.startsWith('-')) {
    const token = args[i++];
    if (token === '--') break;
    const flag = token.slice(0, 2);
    if (!['-p', '-l', '-i', '-J'].includes(flag) || options.has(flag)) {
      return { ok: false, error: '只支持 -p、-l、-i、-J，各选项只能出现一次' };
    }
    const value = token.slice(2) || args[i++];
    if (!value || value.startsWith('-')) return { ok: false, error: `${flag} 缺少合法参数` };
    options.set(flag, value);
  }
  if (i !== args.length - 1 || !args[i]) {
    return { ok: false, error: '请指定一个 SSH 目标，不可附加远程命令' };
  }

  const destination = args[i];
  const at = destination.indexOf('@');
  const user = at < 0 ? options.get('-l') : destination.slice(0, at);
  if (at === 0 || (options.has('-l') && user !== options.get('-l'))) {
    return { ok: false, error: 'SSH 用户名为空或与 -l 冲突' };
  }
  const hostName = destination.slice(at + 1);
  const port = options.get('-p') ?? '22';
  if (!/^\d{1,5}$/.test(port)) return { ok: false, error: 'SSH 端口必须为十进制整数' };
  const identityFile = options.get('-i');
  const fields: ParsedFields = {
    alias: hostName, hostName, user, port: Number(port), identityFile, proxyJump: options.get('-J'),
    authMethod: identityFile ? 'identity_file' : 'default_key', env: inferSshEnvironment(hostName, hostName),
  };
  const checked = validateSshHost(fields);
  if (!checked.ok) return checked;
  fields.alias = fields.hostName = normalizeSshHostName(hostName);
  return { ok: true, fields };
}

export function formatSshPreviewCommand(host: SshHostProfile): string {
  const result = buildSafeSshArgs(host);
  if (!result.ok) return '';
  // Only validated arguments reach the clipboard. Quote paths with spaces,
  // backslashes or shell punctuation, and keep the native option terminator.
  return ['ssh', ...result.args.map(arg => /^(?!@)[\w./~:@=-]+$/.test(arg) ? arg : `"${arg}"`)].join(' ');
}
