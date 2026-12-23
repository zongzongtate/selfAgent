import React from 'react';
import {
  Activity,
  Blocks,
  Camera,
  Clipboard,
  Cpu,
  Server,
  Sparkles,
  StickyNote,
} from 'lucide-react';
import { AgyMiniWidget } from './AgyMiniWidget';
import { AiRadarWidget } from './AiRadarWidget';
import { ClipboardWidget } from './ClipboardWidget';
import { DiyWidgetStudio } from './DiyWidgetStudio';
import { ProcessMonitorWidget } from './ProcessMonitorWidget';
import { SnapshotsWidget } from './SnapshotsWidget';
import { SshLauncherWidget } from './SshLauncherWidget';
import { TasksGanttWidget } from './TasksGanttWidget';

export interface BuiltinWidgetDef {
  id: string;
  title: string;
  subtitle: string;
  icon: React.FC<{ className?: string }>;
  component: React.FC;
  defaultSize: { w: number; h: number; minW?: number; minH?: number };
}

export const BUILTIN_WIDGETS: BuiltinWidgetDef[] = [
  {
    id: 'ai-radar',
    title: 'AI 实时对话雷达',
    subtitle: 'Codex & AGY · 无历史',
    icon: Activity,
    component: AiRadarWidget,
    defaultSize: { w: 4, h: 6, minW: 3, minH: 4 },
  },
  {
    id: 'tasks-gantt',
    title: '任务便签 & 甘特图',
    subtitle: '双视图同源联动',
    icon: StickyNote,
    component: TasksGanttWidget,
    defaultSize: { w: 8, h: 6, minW: 4, minH: 4 },
  },
  {
    id: 'process-monitor',
    title: '设备运行进程监控',
    subtitle: '本机 / SSH / LAN',
    icon: Cpu,
    component: ProcessMonitorWidget,
    defaultSize: { w: 6, h: 5, minW: 4, minH: 4 },
  },
  {
    id: 'ssh-launcher',
    title: '一键 SSH 指令',
    subtitle: '分色防呆',
    icon: Server,
    component: SshLauncherWidget,
    defaultSize: { w: 3, h: 5, minW: 3, minH: 4 },
  },
  {
    id: 'clipboard',
    title: '便携变量剪贴板',
    subtitle: '一键复制 / 模板',
    icon: Clipboard,
    component: ClipboardWidget,
    defaultSize: { w: 3, h: 5, minW: 3, minH: 4 },
  },
  {
    id: 'agy-mini',
    title: 'AGY CLI 工作台助手',
    subtitle: '流式直连',
    icon: Sparkles,
    component: AgyMiniWidget,
    defaultSize: { w: 6, h: 5, minW: 4, minH: 4 },
  },
  {
    id: 'snapshots',
    title: '项目上下文快照',
    subtitle: '不含聊天记录',
    icon: Camera,
    component: SnapshotsWidget,
    defaultSize: { w: 3, h: 5, minW: 3, minH: 4 },
  },
  {
    id: 'diy-studio',
    title: 'DIY Widget 工坊',
    subtitle: '热加载 / AI 生成',
    icon: Blocks,
    component: DiyWidgetStudio,
    defaultSize: { w: 3, h: 5, minW: 3, minH: 4 },
  },
];

export const BUILTIN_WIDGET_MAP = new Map(BUILTIN_WIDGETS.map((w) => [w.id, w]));
