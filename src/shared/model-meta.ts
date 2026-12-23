import type { AgentKind, ClientSurface } from './types';

export interface ParsedModelMeta {
  model?: string;
  modelLabel?: string;
  reasoningEffort?: string;
}

export function normalizeEffort(raw?: string): string | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  switch (value.replace(/[-_\s]/g, '')) {
    case 'off': case 'disabled': return 'none';
    case 'min': return 'minimal';
    case 'med': return 'medium';
    case 'xhigh': case 'extrahigh': return 'xhigh';
    case 'maximum': return 'max';
    default: return value;
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function agyLabel(base: string): string {
  const id = base.toLowerCase();
  if (id === 'gemini-pro-orchestrator-neon') return 'Orchestrator (Neon)';
  if (id === 'gemini-pro-orchestrator') return 'Orchestrator (Carbon)';
  const gemini = id.match(/^gemini-(?:4-)?(neon|carbon|helium|hydrogen)(?:-tiered)?$/);
  if (gemini) return `Gemini ${capitalize(gemini[1])}`;
  const claude = id.match(/^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/);
  if (claude) return `Claude ${capitalize(claude[1])} ${claude[2]}.${claude[3]}`;
  return base;
}

function codexLabel(model: string): string {
  const gpt = model.match(/^gpt-(\d+(?:\.\d+)*)(?:-(.+))?$/i);
  if (!gpt) return model;
  const suffix = gpt[2]?.split('-').map(capitalize).join(' ');
  return `GPT-${gpt[1]}${suffix ? ` ${suffix}` : ''}`;
}

export function parseModelAndEffort(agent: AgentKind, rawModel?: string, rawEffort?: string): ParsedModelMeta {
  const model = rawModel?.trim() || undefined;
  const reasoningEffort = normalizeEffort(rawEffort);
  if (!model) return { reasoningEffort };
  if (agent === 'codex') return { model, modelLabel: codexLabel(model), reasoningEffort };

  const suffix = model.match(/-(none|minimal|low|medium|high|xhigh|ultra|persistent|max)$/i);
  return {
    model,
    modelLabel: agyLabel(suffix ? model.slice(0, suffix.index) : model),
    reasoningEffort: reasoningEffort ?? normalizeEffort(suffix?.[1]),
  };
}

export function formatReasoningEffortLabel(effort?: string): string {
  const value = normalizeEffort(effort);
  switch (value) {
    case 'none': return 'Off';
    case 'minimal': return 'Min';
    case 'xhigh': return 'XHigh';
    default: return capitalize(value ?? '');
  }
}

export function getEffortBadgeTone(effort?: string): 'neutral' | 'sky' | 'amber' | 'violet' | 'red' {
  switch (normalizeEffort(effort)) {
    case 'low': case 'medium': return 'sky';
    case 'high': return 'amber';
    case 'xhigh': case 'ultra': return 'violet';
    case 'persistent': case 'max': return 'red';
    default: return 'neutral';
  }
}

export function detectClientSurface(
  agent: AgentKind,
  hint?: { transcriptPath?: string; originator?: string; source?: string },
): ClientSurface | undefined {
  if (agent === 'agy') {
    const path = hint?.transcriptPath?.toLowerCase() ?? '';
    if (path.includes('antigravity-cli')) return 'cli';
    if (path.includes('antigravity-ide')) return 'ide';
    if (path.includes('antigravity')) return 'desktop';
  } else {
    const originator = hint?.originator?.trim();
    if (!originator) return hint?.source === 'vscode' ? 'desktop' : undefined;
    if (/desktop/i.test(originator)) return 'desktop';
    if (/cli|codex_exec|exec/i.test(originator)) return 'cli';
  }
  return undefined;
}

export function formatSurfaceLabel(agent: AgentKind, surface?: ClientSurface): string {
  const name = agent === 'codex' ? 'Codex' : 'AGY';
  switch (surface) {
    case 'desktop': return `${name} 桌面版`;
    case 'cli': return `${name} CLI`;
    case 'ide': return agent === 'agy' ? 'AGY IDE' : name;
    case 'managed': return '工作台内嵌';
    default: return name;
  }
}
