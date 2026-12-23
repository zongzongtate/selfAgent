import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Pin,
  Plus,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
} from 'lucide-react';
import {
  buildAgyTaskExtractPrompt,
  parseAgyTasksFromOutput,
} from '../../shared/task-parser';
import type { TaskItem, TaskPriority } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

const AGY_TASK_SESSION_KEY = 'tasks-agy-extractor';
const processedTaskRuns = new Set<string>();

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

const PRIORITY_BADGE: Record<TaskPriority, { label: string; cls: string }> = {
  urgent: { label: '紧急', cls: 'bg-red-500/20 text-red-300 border-red-500/40' },
  high: { label: '重要', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  medium: { label: '普通', cls: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
  low: { label: '轻松', cls: 'bg-slate-500/20 text-slate-300 border-slate-500/40' },
};

export const TasksGanttWidget: React.FC = () => {
  const {
    tasks,
    settings,
    agySessions,
    saveTasks,
    startAgySession,
    clearAgySession,
    showToast,
  } = useWorkbenchStore();

  const [view, setView] = useState<'notes' | 'gantt'>('notes');
  const [statusFilter, setStatusFilter] = useState<'active' | 'all' | 'done'>('active');
  const [rawInput, setRawInput] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [ganttStartOffset, setGanttStartOffset] = useState(-1);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [aiStatusMsg, setAiStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const activeProject = settings?.activeProject || 'self-tool';
  const agySession = agySessions[AGY_TASK_SESSION_KEY];

  // Auto-consume AGY's extracted tasks once per completed run (immune to unmount/remount races)
  useEffect(() => {
    if (!agySession || agySession.running || agySession.events.length === 0) return;

    const terminal = [...agySession.events]
      .reverse()
      .find((e) => e.type === 'result' || e.type === 'error');
    if (!terminal) return;

    const signature = `${terminal.timestamp}:${agySession.lastPrompt.length}:${agySession.events.length}`;
    if (processedTaskRuns.has(signature)) return;
    processedTaskRuns.add(signature);
    if (processedTaskRuns.size > 40) {
      const first = processedTaskRuns.values().next().value;
      if (first) processedTaskRuns.delete(first);
    }

    if (terminal.status === 'CANCELED') {
      setAiStatusMsg({ kind: 'err', text: '已取消本次整理' });
      return;
    }
    if (terminal.status === 'WAITING') {
      setAiStatusMsg({ kind: 'err', text: 'AGY 正在等待权限确认，暂未生成便签' });
      return;
    }
    if (terminal.type === 'error' || terminal.status !== 'SUCCESS') {
      setAiStatusMsg({
        kind: 'err',
        text: `AGY 处理失败：${terminal.text || '请检查 AGY CLI 状态'}`,
      });
      return;
    }

    const combined =
      terminal.text ||
      agySession.events
        .filter((e) => e.type === 'delta' || e.type === 'raw')
        .map((e) => e.text || '')
        .join('');

    const parsed = parseAgyTasksFromOutput(combined, {
      todayIso: todayStr(),
      project: activeProject,
    });

    if (parsed.length === 0) {
      setAiStatusMsg({
        kind: 'err',
        text: 'AGY 没能从这段文字里识别出具体任务，可以补充一点细节再试一次。',
      });
      return;
    }

    const runPromptSnapshot = agySession.lastPrompt;
    void saveTasks([...parsed, ...tasks])
      .then(() => {
        setRawInput('');
        setAiStatusMsg({
          kind: 'ok',
          text: `✅ AGY 已自动整理出 ${parsed.length} 条任务便签，随时勾选完成！`,
        });
        showToast(`AGY 已新增 ${parsed.length} 条便签任务`);
        if (useWorkbenchStore.getState().agySessions[AGY_TASK_SESSION_KEY]?.lastPrompt === runPromptSnapshot) {
          clearAgySession(AGY_TASK_SESSION_KEY);
        }
      })
      .catch((err) => {
        setAiStatusMsg({
          kind: 'err',
          text: `保存便签失败：${err instanceof Error ? err.message : String(err)}`,
        });
      });
  }, [agySession, activeProject, tasks, saveTasks, showToast, clearAgySession]);

  const handleSendTextToAgy = async () => {
    const text = rawInput.trim();
    if (!text || agySession?.running) return;
    setAiStatusMsg(null);
    const prompt = buildAgyTaskExtractPrompt(text, {
      todayIso: todayStr(),
      project: activeProject,
    });
    await startAgySession(AGY_TASK_SESSION_KEY, prompt, {
      mode: 'default',
      title: 'AGY 自动整理便签',
    });
  };

  const handleManualAdd = async () => {
    if (!manualTitle.trim()) return;
    const today = todayStr();
    const item: TaskItem = {
      id: `task-${Date.now()}`,
      title: manualTitle.trim(),
      note: manualNote.trim(),
      status: 'todo',
      priority: 'medium',
      color: COLORS[tasks.length % COLORS.length],
      project: activeProject,
      pinned: false,
      startDate: today,
      endDate: addDays(today, 1),
      progress: 0,
      dependsOn: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await saveTasks([item, ...tasks]);
    setManualTitle('');
    setManualNote('');
    setManualOpen(false);
    showToast('已添加 1 条便签');
  };

  const updateTask = async (id: string, patch: Partial<TaskItem>) => {
    const next = tasks.map((t) =>
      t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t
    );
    await saveTasks(next);
  };

  const toggleDone = async (t: TaskItem) => {
    const markingDone = t.status !== 'done';
    await updateTask(t.id, {
      status: markingDone ? 'done' : 'todo',
      progress: markingDone ? 100 : 0,
    });
    if (markingDone) showToast(`已完成「${t.title}」🎉`);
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

  const pendingCount = tasks.filter((t) => t.status !== 'done').length;
  const doneCount = tasks.filter((t) => t.status === 'done').length;

  const visibleTasks = useMemo(() => {
    const filtered = tasks.filter((t) => {
      if (statusFilter === 'active') return t.status !== 'done';
      if (statusFilter === 'done') return t.status === 'done';
      return true;
    });
    return [...filtered].sort(
      (a, b) =>
        Number(a.status === 'done') - Number(b.status === 'done') ||
        Number(b.pinned) - Number(a.pinned) ||
        b.updatedAt - a.updatedAt
    );
  }, [tasks, statusFilter]);

  const ganttDays = useMemo(() => {
    const base = addDays(todayStr(), ganttStartOffset);
    return Array.from({ length: 14 }, (_, i) => addDays(base, i));
  }, [ganttStartOffset]);

  const today = todayStr();

  return (
    <div className="h-full flex flex-col gap-3 text-sm">
      {/* =================================================================
          STEP 1 HERO: Drop ANY raw text -> AGY turns it into checkable tasks!
         ================================================================= */}
      <div className="rounded-2xl border border-amber-500/35 bg-gradient-to-br from-amber-500/10 via-[var(--bg-elevated)] to-[var(--bg-elevated)] p-3.5 space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 font-bold text-sm">
            <Sparkles className="w-4 h-4 text-amber-400" />
            <span>丢一段话进来，AGY 自动整理成便签任务</span>
          </div>
          <button
            onClick={() => setManualOpen((v) => !v)}
            className="text-xs text-[var(--text-secondary)] hover:text-white underline underline-offset-4 cursor-pointer"
          >
            {manualOpen ? '收起手动录入' : '想手动快速写一条？'}
          </button>
        </div>

        <textarea
          rows={2}
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void handleSendTextToAgy();
            }
          }}
          placeholder="把聊天记录、会议要点或随手想法直接粘在这里，点右边大按钮就行（Ctrl+Enter 直接发给 AGY）..."
          className="w-full rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] focus:border-amber-400 px-3.5 py-2.5 text-sm outline-none resize-none placeholder:text-[var(--text-muted)]"
        />

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-xs text-[var(--text-secondary)]">
            {agySession?.running ? (
              <span className="text-amber-300 flex items-center gap-1.5 font-medium">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                AGY 正在理解你的内容并自动生成便签和排期...
              </span>
            ) : aiStatusMsg ? (
              <span
                className={`font-medium ${
                  aiStatusMsg.kind === 'err' ? 'text-red-300' : 'text-emerald-300'
                }`}
              >
                {aiStatusMsg.text}
              </span>
            ) : (
              <span>自动拆分标题、细节、优先级和甘特日期，生成后直接打勾完成</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {agySession?.running ? (
              <button
                onClick={() => void window.workbench.cancelAgentRun(AGY_TASK_SESSION_KEY)}
                className="px-4 py-2 rounded-xl bg-red-500/20 border border-red-500/50 text-red-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" /> 取消
              </button>
            ) : (
              <button
                disabled={!rawInput.trim()}
                onClick={() => void handleSendTextToAgy()}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-40 shadow"
              >
                <Sparkles className="w-4 h-4" />
                交给 AGY 自动整理便签
              </button>
            )}
          </div>
        </div>

        {manualOpen && (
          <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap gap-2 items-center">
            <input
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleManualAdd();
              }}
              placeholder="手动任务标题..."
              className="flex-1 min-w-[180px] rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs outline-none"
            />
            <input
              value={manualNote}
              onChange={(e) => setManualNote(e.target.value)}
              placeholder="备注（可选）"
              className="flex-1 min-w-[160px] rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs outline-none"
            />
            <button
              onClick={() => void handleManualAdd()}
              className="px-3.5 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 font-semibold text-xs flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> 添加
            </button>
          </div>
        )}
      </div>

      {/* View & Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <div className="flex items-center gap-1 bg-[var(--bg-canvas)] p-1 rounded-xl border border-[var(--border-subtle)]">
          <button
            onClick={() => setView('notes')}
            className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer ${
              view === 'notes'
                ? 'bg-[var(--accent)] text-slate-950'
                : 'text-[var(--text-secondary)] hover:text-white'
            }`}
          >
            <StickyNote className="w-3.5 h-3.5" /> 便签清单
          </button>
          <button
            onClick={() => setView('gantt')}
            className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer ${
              view === 'gantt'
                ? 'bg-[var(--accent)] text-slate-950'
                : 'text-[var(--text-secondary)] hover:text-white'
            }`}
          >
            <CalendarRange className="w-3.5 h-3.5" /> 甘特时间线
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setStatusFilter('active')}
            className={`px-3 py-1.5 rounded-xl border cursor-pointer font-medium ${
              statusFilter === 'active'
                ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            待完成 ({pendingCount})
          </button>
          <button
            onClick={() => setStatusFilter('done')}
            className={`px-3 py-1.5 rounded-xl border cursor-pointer font-medium ${
              statusFilter === 'done'
                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            已完成 ({doneCount})
          </button>
          <button
            onClick={() => setStatusFilter('all')}
            className={`px-3 py-1.5 rounded-xl border cursor-pointer font-medium ${
              statusFilter === 'all'
                ? 'bg-white/15 border-white/30 text-white'
                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            全部 ({tasks.length})
          </button>
        </div>
      </div>

      {/* =================================================================
          Big Checkable Sticky Notes OR Gantt View
         ================================================================= */}
      {view === 'notes' ? (
        <div className="flex-1 min-h-0 overflow-auto space-y-2.5 pr-1">
          {visibleTasks.length === 0 ? (
            <div className="h-44 rounded-2xl border border-dashed border-[var(--border-subtle)] flex flex-col items-center justify-center text-center text-[var(--text-muted)] gap-1.5">
              <Check className="w-7 h-7 text-emerald-400 opacity-60" />
              <div className="font-semibold text-[var(--text-secondary)]">
                {statusFilter === 'active' ? '太棒了，待办全都清完了！' : '这里还没有任务便签'}
              </div>
              <div className="text-xs">在上方输入框随便粘一段文字，交给 AGY 就能自动生成</div>
            </div>
          ) : (
            visibleTasks.map((t) => {
              const isDone = t.status === 'done';
              const isEditing = editingId === t.id;
              const prio = PRIORITY_BADGE[t.priority];

              return (
                <div
                  key={t.id}
                  style={{ borderLeftColor: t.color, borderLeftWidth: 4 }}
                  className={`rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-3 flex items-start gap-3.5 transition-all hover:border-[var(--border-strong)] ${
                    isDone ? 'opacity-65' : ''
                  }`}
                >
                  {/* HUGE Kid-Friendly Checkbox */}
                  <button
                    onClick={() => void toggleDone(t)}
                    title={isDone ? '点一下取消完成' : '点一下打勾完成'}
                    className={`mt-0.5 w-7 h-7 rounded-xl border-2 flex items-center justify-center shrink-0 cursor-pointer transition-all ${
                      isDone
                        ? 'bg-emerald-500 border-emerald-400 text-slate-950 scale-105'
                        : 'bg-[var(--bg-canvas)] border-[var(--border-strong)] hover:border-emerald-400'
                    }`}
                  >
                    {isDone && <Check className="w-4 h-4 stroke-[3]" />}
                  </button>

                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        <span
                          className={`font-bold text-sm ${
                            isDone ? 'line-through text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {t.title}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold ${prio.cls}`}>
                          {prio.label}
                        </span>
                        <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                          {t.startDate.slice(5)} ~ {t.endDate.slice(5)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          title="置顶"
                          onClick={() => void updateTask(t.id, { pinned: !t.pinned })}
                          className={`p-1.5 rounded-lg hover:bg-white/10 cursor-pointer ${
                            t.pinned ? 'text-amber-400' : 'text-[var(--text-muted)]'
                          }`}
                        >
                          <Pin className="w-3.5 h-3.5" />
                        </button>
                        <button
                          title="删除"
                          onClick={() => void deleteTask(t.id)}
                          className="p-1.5 rounded-lg hover:bg-red-500/20 text-red-400/80 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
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
                        className="w-full bg-[var(--bg-canvas)] border border-[var(--border-strong)] rounded-lg p-2 text-xs outline-none"
                      />
                    ) : (
                      <div
                        onClick={() => setEditingId(t.id)}
                        className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap cursor-text leading-relaxed"
                      >
                        {t.note || '点击补充备注...'}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col border border-[var(--border-subtle)] rounded-2xl overflow-hidden bg-[var(--bg-canvas)] text-xs">
          <div className="flex items-center justify-between px-3 py-2 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)]">
            <span className="text-[var(--text-secondary)]">
              和便签自动同步，点 ← / → / + 可微调排期
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setGanttStartOffset((v) => v - 3)}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => setGanttStartOffset(-1)}
                className="px-2.5 py-1 rounded-lg bg-[var(--bg-hover)] cursor-pointer font-semibold"
              >
                回到今天
              </button>
              <button
                onClick={() => setGanttStartOffset((v) => v + 3)}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto">
            <div
              className="grid border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky top-0 z-10"
              style={{ gridTemplateColumns: `210px repeat(${ganttDays.length}, minmax(40px, 1fr))` }}
            >
              <div className="px-3 py-2 font-semibold border-r border-[var(--border-subtle)]">
                任务名称
              </div>
              {ganttDays.map((d) => (
                <div
                  key={d}
                  className={`py-2 text-center font-mono-num text-[11px] border-r border-[var(--border-subtle)] ${
                    d === today ? 'bg-amber-500/20 text-amber-300 font-bold' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {d.slice(5)}
                </div>
              ))}
            </div>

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
                    gridTemplateColumns: `210px repeat(${ganttDays.length}, minmax(40px, 1fr))`,
                    minHeight: 40,
                  }}
                >
                  <div className="px-3 py-1.5 border-r border-[var(--border-subtle)] flex items-center justify-between gap-1 min-w-0">
                    <span
                      className={`truncate font-medium ${t.status === 'done' ? 'line-through opacity-60' : ''}`}
                      title={t.title}
                    >
                      {t.title}
                    </span>
                    <div className="flex items-center gap-0.5 shrink-0 font-mono-num">
                      <button
                        title="整体提前1天"
                        onClick={() => void shiftTaskDates(t, -1, -1)}
                        className="px-1.5 py-0.5 rounded hover:bg-white/10 cursor-pointer"
                      >
                        ←
                      </button>
                      <button
                        title="整体推后1天"
                        onClick={() => void shiftTaskDates(t, 1, 1)}
                        className="px-1.5 py-0.5 rounded hover:bg-white/10 cursor-pointer"
                      >
                        →
                      </button>
                      <button
                        title="多加1天"
                        onClick={() => void shiftTaskDates(t, 0, 1)}
                        className="px-1.5 py-0.5 rounded hover:bg-white/10 text-amber-400 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div
                    className="relative h-8"
                    style={{ gridColumn: `2 / span ${ganttDays.length}` }}
                  >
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
                        title={`${t.title} (${t.startDate} ~ ${t.endDate})`}
                        style={{
                          left: `${(clippedStart / ganttDays.length) * 100}%`,
                          width: `${(visibleSpan / ganttDays.length) * 100}%`,
                          backgroundColor: t.status === 'done' ? '#10b98144' : `${t.color}38`,
                          borderColor: t.status === 'done' ? '#10b981' : t.color,
                        }}
                        className="absolute top-1.5 h-5 rounded-lg border flex items-center px-2"
                      >
                        <span className="text-[10px] font-semibold text-white truncate">
                          {t.status === 'done' ? '✓ 已完成' : t.title}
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
