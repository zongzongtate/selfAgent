import React, { useMemo, useState } from 'react';
import {
  CalendarRange,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Pin,
  Plus,
  Sparkles,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type { TaskItem, TaskPriority, TaskStatus } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

function addDays(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + delta);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function diffDays(a: string, b: string): number {
  const [ya, ma, da] = a.split('-').map(Number);
  const [yb, mb, db] = b.split('-').map(Number);
  const ta = new Date(ya, (ma || 1) - 1, da || 1).getTime();
  const tb = new Date(yb, (mb || 1) - 1, db || 1).getTime();
  return Math.round((tb - ta) / 86_400_000);
}

function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

const COLORS = ['#f59e0b', '#38bdf8', '#10b981', '#a78bfa', '#f43f5e'];

const PRIORITY_LABEL: Record<TaskPriority, string> = {
  low: '低',
  medium: '中',
  high: '高',
  urgent: '紧急',
};

const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: '待办',
  in_progress: '进行中',
  blocked: '阻塞',
  done: '已完成',
};

export const TasksGanttWidget: React.FC = () => {
  const { tasks, settings, processes, saveTasks, sendContextToAgy } = useWorkbenchStore();
  const [view, setView] = useState<'notes' | 'gantt'>('notes');
  const [filterProjectOnly, setFilterProjectOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newNote, setNewNote] = useState('');
  const [newStart, setNewStart] = useState(todayStr());
  const [newEnd, setNewEnd] = useState(addDays(todayStr(), 2));
  const [newPriority, setNewPriority] = useState<TaskPriority>('medium');
  const [ganttStartOffset, setGanttStartOffset] = useState(-1);
  const [editingId, setEditingId] = useState<string | null>(null);

  const activeProject = settings?.activeProject || 'self-tool';

  const visibleTasks = useMemo(() => {
    const list = filterProjectOnly
      ? tasks.filter((t) => t.project === activeProject)
      : tasks;
    return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }, [tasks, filterProjectOnly, activeProject]);

  const ganttDays = useMemo(() => {
    const base = addDays(todayStr(), ganttStartOffset);
    return Array.from({ length: 14 }, (_, i) => addDays(base, i));
  }, [ganttStartOffset]);

  const handleAdd = async () => {
    if (!newTitle.trim()) return;
    const end = diffDays(newStart, newEnd) < 0 ? newStart : newEnd;
    const item: TaskItem = {
      id: `task-${Date.now()}`,
      title: newTitle.trim(),
      note: newNote.trim(),
      status: 'todo',
      priority: newPriority,
      color: COLORS[tasks.length % COLORS.length],
      project: activeProject,
      pinned: false,
      startDate: newStart,
      endDate: end,
      progress: 0,
      dependsOn: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await saveTasks([item, ...tasks]);
    setNewTitle('');
    setNewNote('');
    setAdding(false);
  };

  const updateTask = async (id: string, patch: Partial<TaskItem>) => {
    const next = tasks.map((t) =>
      t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t
    );
    await saveTasks(next);
  };

  const shiftTaskDates = async (task: TaskItem, deltaStart: number, deltaEnd: number) => {
    const nextStart = addDays(task.startDate, deltaStart);
    const nextEnd = addDays(task.endDate, deltaEnd);
    if (diffDays(nextStart, nextEnd) < 0) return;
    await updateTask(task.id, { startDate: nextStart, endDate: nextEnd });
  };

  const deleteTask = async (id: string) => {
    await saveTasks(tasks.filter((t) => t.id !== id));
  };

  const askAgyOnTask = (t: TaskItem) => {
    sendContextToAgy(
      {
        kind: 'task',
        label: `任务: ${t.title}`,
        content: JSON.stringify(
          {
            title: t.title,
            note: t.note,
            project: t.project,
            status: t.status,
            priority: t.priority,
            startDate: t.startDate,
            endDate: t.endDate,
            progress: t.progress,
          },
          null,
          2
        ),
      },
      `帮我把这个任务拆成可执行的子步骤，并评估排期是否合理：${t.title}`
    );
  };

  const today = todayStr();

  return (
    <div className="h-full flex flex-col gap-2 text-xs">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 bg-[var(--bg-canvas)] p-0.5 rounded-lg border border-[var(--border-subtle)]">
          <button
            onClick={() => setView('notes')}
            className={`px-2.5 py-1 rounded-md flex items-center gap-1 cursor-pointer ${
              view === 'notes'
                ? 'bg-[var(--accent)] text-slate-950 font-semibold'
                : 'text-[var(--text-secondary)] hover:text-white'
            }`}
          >
            <StickyNote className="w-3.5 h-3.5" /> 便签视图
          </button>
          <button
            onClick={() => setView('gantt')}
            className={`px-2.5 py-1 rounded-md flex items-center gap-1 cursor-pointer ${
              view === 'gantt'
                ? 'bg-[var(--accent)] text-slate-950 font-semibold'
                : 'text-[var(--text-secondary)] hover:text-white'
            }`}
          >
            <CalendarRange className="w-3.5 h-3.5" /> 甘特图视图
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <label className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)] cursor-pointer">
            <input
              type="checkbox"
              checked={filterProjectOnly}
              onChange={(e) => setFilterProjectOnly(e.target.checked)}
            />
            仅看 {activeProject}
          </label>
          <button
            onClick={() => setAdding((v) => !v)}
            className="px-2.5 py-1 rounded-lg bg-[var(--accent)] hover:opacity-90 text-slate-950 font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> 新建任务
          </button>
        </div>
      </div>

      {/* Quick add form */}
      {adding && (
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2.5 space-y-2">
          <div className="flex gap-2">
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="任务标题..."
              className="flex-1 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-[var(--accent)]"
            />
            <select
              value={newPriority}
              onChange={(e) => setNewPriority(e.target.value as TaskPriority)}
              className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2 py-1"
            >
              <option value="low">低优先级</option>
              <option value="medium">中优先级</option>
              <option value="high">高优先级</option>
              <option value="urgent">紧急</option>
            </select>
          </div>
          <textarea
            rows={2}
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
            placeholder="便签备注..."
            className="w-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none resize-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono-num text-[11px]">
              <span>起</span>
              <input
                type="date"
                value={newStart}
                onChange={(e) => setNewStart(e.target.value)}
                className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-1.5 py-0.5"
              />
              <span>止</span>
              <input
                type="date"
                value={newEnd}
                onChange={(e) => setNewEnd(e.target.value)}
                className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-1.5 py-0.5"
              />
            </div>
            <div className="flex gap-1.5">
              <button
                onClick={() => setAdding(false)}
                className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void handleAdd()}
                className="px-3 py-1 rounded-lg bg-[var(--accent)] text-slate-950 font-semibold cursor-pointer"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      {view === 'notes' ? (
        <div className="flex-1 min-h-0 overflow-auto grid grid-cols-1 md:grid-cols-2 gap-2.5 pr-0.5 content-start">
          {visibleTasks.map((t) => {
            const linkedProc = t.linkedProcessKey
              ? processes.find((p) => p.key === t.linkedProcessKey)
              : undefined;
            const isEditing = editingId === t.id;

            return (
              <div
                key={t.id}
                style={{ borderLeftColor: t.color, borderLeftWidth: 3 }}
                className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5 flex flex-col gap-1.5 ${
                  t.status === 'done' ? 'opacity-65' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <button
                      onClick={() =>
                        void updateTask(t.id, {
                          status: t.status === 'done' ? 'todo' : 'done',
                          progress: t.status === 'done' ? 0 : 100,
                        })
                      }
                      className="text-[var(--text-secondary)] hover:text-emerald-400 cursor-pointer shrink-0"
                    >
                      <CheckSquare
                        className={`w-4 h-4 ${t.status === 'done' ? 'text-emerald-400' : ''}`}
                      />
                    </button>
                    <span
                      onDoubleClick={() => setEditingId(isEditing ? null : t.id)}
                      className={`font-semibold truncate cursor-pointer ${
                        t.status === 'done' ? 'line-through' : ''
                      }`}
                    >
                      {t.title}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      title="置顶"
                      onClick={() => void updateTask(t.id, { pinned: !t.pinned })}
                      className={`p-1 rounded hover:bg-white/10 cursor-pointer ${
                        t.pinned ? 'text-amber-400' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      <Pin className="w-3 h-3" />
                    </button>
                    <button
                      title="交给 AGY 拆解排期"
                      onClick={() => askAgyOnTask(t)}
                      className="p-1 rounded hover:bg-white/10 text-sky-400 cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                    </button>
                    <button
                      title="删除"
                      onClick={() => void deleteTask(t.id)}
                      className="p-1 rounded hover:bg-white/10 text-red-400/80 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <textarea
                    rows={2}
                    value={t.note}
                    onChange={(e) => void updateTask(t.id, { note: e.target.value })}
                    onBlur={() => setEditingId(null)}
                    autoFocus
                    className="w-full bg-[var(--bg-canvas)] border border-[var(--border-strong)] rounded p-1.5 text-[11px] outline-none"
                  />
                ) : (
                  <div
                    onClick={() => setEditingId(t.id)}
                    className="text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap line-clamp-3 cursor-text"
                  >
                    {t.note || '点击添加便签内容...'}
                  </div>
                )}

                {linkedProc && (
                  <div className="text-[10px] font-mono-num px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 truncate">
                    ● 关联运行中进程: {linkedProc.name} (PID {linkedProc.pid})
                  </div>
                )}

                <div className="pt-1 mt-auto border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                  <div className="flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-black/25 text-[var(--text-secondary)]">
                      {STATUS_LABEL[t.status]}
                    </span>
                    <span>{PRIORITY_LABEL[t.priority]}</span>
                    <span className="font-mono-num">
                      {t.startDate.slice(5)} ~ {t.endDate.slice(5)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={t.progress}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        void updateTask(t.id, {
                          progress: val,
                          status: val === 100 ? 'done' : val > 0 ? 'in_progress' : 'todo',
                        });
                      }}
                      className="w-14 accent-amber-400 cursor-pointer"
                    />
                    <span className="font-mono-num w-7 text-right">{t.progress}%</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Interactive Gantt View (same Task source of truth) */
        <div className="flex-1 min-h-0 flex flex-col border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-canvas)]">
          <div className="flex items-center justify-between px-2.5 py-1.5 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)]">
            <span className="text-[11px] text-[var(--text-secondary)]">
              同源甘特时间线（点击左右箭头/延展按钮直接同步便签日期）
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setGanttStartOffset((v) => v - 3)}
                className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setGanttStartOffset(-1)}
                className="px-2 py-0.5 rounded bg-[var(--bg-hover)] text-[11px] cursor-pointer"
              >
                今天
              </button>
              <button
                onClick={() => setGanttStartOffset((v) => v + 3)}
                className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto">
            {/* Day header */}
            <div
              className="grid border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky top-0 z-10"
              style={{ gridTemplateColumns: `170px repeat(${ganttDays.length}, minmax(36px, 1fr))` }}
            >
              <div className="px-2 py-1.5 font-semibold text-[11px] border-r border-[var(--border-subtle)]">
                任务 / 排期微调
              </div>
              {ganttDays.map((d) => (
                <div
                  key={d}
                  className={`py-1.5 text-center font-mono-num text-[10px] border-r border-[var(--border-subtle)] ${
                    d === today ? 'bg-amber-500/20 text-amber-300 font-bold' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {d.slice(5)}
                </div>
              ))}
            </div>

            {/* Rows */}
            {visibleTasks.map((t) => {
              const firstDay = ganttDays[0];
              const startIdx = diffDays(firstDay, t.startDate);
              const span = Math.max(1, diffDays(t.startDate, t.endDate) + 1);
              const clippedStart = Math.max(0, startIdx);
              const clippedEnd = Math.min(ganttDays.length, startIdx + span);
              const visibleSpan = Math.max(0, clippedEnd - clippedStart);

              return (
                <div
                  key={t.id}
                  className="grid border-b border-[var(--border-subtle)]/70 items-center hover:bg-[var(--bg-elevated)]/40"
                  style={{
                    gridTemplateColumns: `170px repeat(${ganttDays.length}, minmax(36px, 1fr))`,
                    minHeight: 34,
                  }}
                >
                  <div className="px-2 py-1 border-r border-[var(--border-subtle)] flex items-center justify-between gap-1 min-w-0">
                    <span className="truncate text-[11px] font-medium" title={t.title}>
                      {t.title}
                    </span>
                    <div className="flex items-center gap-0.5 shrink-0 font-mono-num text-[10px]">
                      <button
                        title="整体前移1天"
                        onClick={() => void shiftTaskDates(t, -1, -1)}
                        className="px-1 rounded hover:bg-white/10 cursor-pointer"
                      >
                        ←
                      </button>
                      <button
                        title="整体后移1天"
                        onClick={() => void shiftTaskDates(t, 1, 1)}
                        className="px-1 rounded hover:bg-white/10 cursor-pointer"
                      >
                        →
                      </button>
                      <button
                        title="延长1天"
                        onClick={() => void shiftTaskDates(t, 0, 1)}
                        className="px-1 rounded hover:bg-white/10 text-amber-400 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div
                    className="relative h-7"
                    style={{ gridColumn: `2 / span ${ganttDays.length}` }}
                  >
                    {/* Today marker */}
                    {ganttDays.includes(today) && (
                      <div
                        className="absolute top-0 bottom-0 w-px bg-amber-400/50 pointer-events-none"
                        style={{
                          left: `${((ganttDays.indexOf(today) + 0.5) / ganttDays.length) * 100}%`,
                        }}
                      />
                    )}

                    {visibleSpan > 0 && (
                      <div
                        title={`${t.title} (${t.startDate} ~ ${t.endDate}, ${t.progress}%)`}
                        style={{
                          left: `${(clippedStart / ganttDays.length) * 100}%`,
                          width: `${(visibleSpan / ganttDays.length) * 100}%`,
                          backgroundColor: `${t.color}33`,
                          borderColor: t.color,
                        }}
                        className="absolute top-1 h-5 rounded-md border overflow-hidden flex items-center px-1.5"
                      >
                        <div
                          style={{ width: `${t.progress}%`, backgroundColor: `${t.color}88` }}
                          className="absolute inset-y-0 left-0 pointer-events-none"
                        />
                        <span className="relative z-10 text-[10px] font-mono-num font-semibold text-white truncate">
                          {t.progress}%
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
