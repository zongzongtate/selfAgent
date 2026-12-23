import type { AgyContextAttachment, TemplateContextVars } from './types';

const placeholder = /\{\{\s*([a-zA-Z_][\w.-]*)\s*\}\}/g;
const contextKeys: Record<keyof TemplateContextVars, true> = {
  clipboard: true, project: true, cwd: true, 'git.branch': true, environment: true,
  date: true, time: true, 'ssh.host': true, 'task.title': true, selection: true,
};

export function extractTemplateVars(template: string): string[] {
  return [...new Set(Array.from(template.matchAll(placeholder), match => match[1]))];
}

export function renderTemplate(template: string, vars: Partial<TemplateContextVars>): string {
  return template.replace(placeholder, (original, key: string) => {
    if (!Object.hasOwn(contextKeys, key) || !Object.hasOwn(vars, key)) return original;
    const value = vars[key as keyof TemplateContextVars];
    return typeof value === 'string' ? value : original;
  });
}

const privateKey = /-----BEGIN ((?:[A-Z0-9-]+ )*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g;
const assignment = /(\b(?:[\w-]+[_-])?(?:password|passwd|secret(?:_access_key)?|token|api[_-]?key|access_key_id)\b["']?[ \t]*[:=][ \t]*)("(?:\\.|[^"\\\r\n])*(?:"|$)|'(?:\\.|[^'\\\r\n])*(?:'|$)|(?:Bearer[ \t]+)?[^\s,;'"&}\]]+)/gim;
const bearer = /(\bBearer[ \t]+)[a-z0-9._~+/-]+=*/gi;
const token = /\b(?:sk-(?:ant-|proj-|svcacct-)?[a-zA-Z0-9_-]{8,}|AIza[\w-]{12,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16})/g;

export function redactSecrets(text: string): { redacted: string; count: number } {
  let count = 0;
  const mask = () => {
    count++;
    return '[REDACTED]';
  };
  const redacted = text.replace(privateKey, mask)
    .replace(assignment, (whole, key: string, value: string) => {
      if (value.startsWith('[REDACTED') || /^["'](?:\[REDACTED\])?["']$/.test(value)) return whole;
      const quote = /^["']/.test(value) ? value[0] : '';
      return key + quote + mask() + quote;
    })
    .replace(bearer, (_, prefix: string) => prefix + mask())
    .replace(token, mask);
  return { redacted, count };
}

export function buildAgyPromptWithAttachments(userPrompt: string, attachments: AgyContextAttachment[]): string {
  if (!attachments.length) return userPrompt;
  const blocks = attachments.map(({ kind, label, content, redactedCount = 0 }) => {
    const name = redactSecrets(label);
    const body = redactSecrets(content);
    const count = redactedCount + name.count + body.count;
    return JSON.stringify({ kind, label: name.redacted, redactedCount: count, content: body.redacted })
      .replace(/</g, '\\u003c');
  });
  return `${userPrompt}\n\n<attachments format="jsonl">\n${blocks.join('\n')}\n</attachments>`;
}
