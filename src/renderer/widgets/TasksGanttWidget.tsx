import React, { useEffect, useMemo, useState } from 'react';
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

const COLORS = ['#f59e0b', '#0ea5e9', '#10b981', '#8b5cf6', '#ef4444'];

const PRIORITY_BADGE: Record<TaskPriority, { label: string; cls: string }> = {
  urgent: { label: '紧急', cls: 'pill-red' },
  high: { label: '重要', cls: 'pill-amber' },
  medium: { label: '普通', cls: 'pill-sky' },
  low: { label: '轻松', cls: 'pill-neutral' },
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
          text: `AGY 已自动整理出 ${parsed.length} 条任务便签，现在可以直接打勾完成！`,
        });
        showToast(`AGY 已新增 ${parsed.length} 条便签任务`);
        if (
          useWorkbenchStore.getState().agySessions[AGY_TASK_SESSION_KEY]?.lastPrompt ===
          runPromptSnapshot
        ) {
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
    if (markingDone) showToast(`已完成「${t.title}」`);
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
    <div className="h-full flex flex-col gap-4 text-sm">
      {/* Hero AGY Auto-Task Inbox */}
      <div className="rounded-2xl border-2 border-[var(--pill-amber-border)] bg-[var(--bg-elevated)] p-4 space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 font-bold text-base text-[var(--text-primary)]">
            <Sparkles className="w-5 h-5 text-[var(--accent)]" />
            <span>丢一段话进来，AGY 自动整理成便签任务</span>
          </div>
          <button
            onClick={() => setManualOpen((v) => !v)}
            className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline underline-offset-4 cursor-pointer"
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
          placeholder="把聊天记录、会议要点或随手想法直接粘在这里，点右下角大按钮就行（Ctrl+Enter 直接发给 AGY）..."
          className="w-full rounded-xl input-field px-4 py-3 text-sm resize-none leading-relaxed"
        />

        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="text-[13px]">
            {agySession?.running ? (
              <span className="pill-amber px-3 py-1 rounded-full inline-flex items-center gap-2 font-semibold">
                <Loader2 className="w-4 h-4 animate-spin" />
                AGY 正在理解你的内容并自动生成便签和排期...
              </span>
            ) : aiStatusMsg ? (
              <span
                className={`px-3 py-1 rounded-full font-semibold inline-block ${
                  aiStatusMsg.kind === 'err' ? 'pill-red' : 'pill-emerald'
                }`}
              >
                {aiStatusMsg.text}
              </span>
            ) : (
              <span className="text-[var(--text-secondary)]">
                自动拆分标题、细节、优先级和甘特日期，生成后点左侧方框随时打勾完成
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {agySession?.running ? (
              <button
                onClick={() => void window.workbench.cancelAgentRun(AGY_TASK_SESSION_KEY)}
                className="px-4 py-2.5 rounded-xl pill-red font-bold text-sm flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-4 h-4" /> 取消整理
              </button>
            ) : (
              <button
                disabled={!rawInput.trim()}
                onClick={() => void handleSendTextToAgy()}
                className="px-5 py-2.5 rounded-xl btn-primary text-sm flex items-center gap-2 cursor-pointer disabled:opacity-45 shadow-sm"
              >
                <Sparkles className="w-4 h-4" />
                交给 AGY 自动整理便签
              </button>
            )}
          </div>
        </div>

        {manualOpen && (
          <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap gap-2 items-center">
            <input
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleManualAdd();
              }}
              placeholder="手动任务标题..."
              className="flex-1 min-w-[200px] rounded-xl input-field px-3.5 py-2 text-sm"
            />
            <input
              value={manualNote}
              onChange={(e) => setManualNote(e.target.value)}
              placeholder="备注说明（可选）"
              className="flex-1 min-w-[180px] rounded-xl input-field px-3.5 py-2 text-sm"
            />
            <button
              onClick={() => void handleManualAdd()}
              className="px-4 py-2 rounded-xl btn-secondary text-sm flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> 添加
            </button>
          </div>
        )}
      </div>

      {/* View & Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 bg-[var(--bg-canvas)] p-1 rounded-xl border border-[var(--border-subtle)]">
          <button
            onClick={() => setView('notes')}
            className={`px-3.5 py-2 rounded-lg text-sm font-bold flex items-center gap-1.5 cursor-pointer ${
              view === 'notes' ? 'btn-primary' : 'btn-ghost'
            }`}
          >
            <StickyNote className="w-4 h-4" /> 便签清单
          </button>
          <button
            onClick={() => setView('gantt')}
            className={`px-3.5 py-2 rounded-lg text-sm font-bold flex items-center gap-1.5 cursor-pointer ${
              view === 'gantt' ? 'btn-primary' : 'btn-ghost'
            }`}
          >
            <CalendarRange className="w-4 h-4" /> 甘特时间线
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            onClick={() => setStatusFilter('active')}
            className={`px-3.5 py-2 rounded-xl font-bold cursor-pointer ${
              statusFilter === 'active' ? 'pill-amber' : 'btn-secondary'
            }`}
          >
            待完成 ({pendingCount})
          </button>
          <button
            onClick={() => setStatusFilter('done')}
            className={`px-3.5 py-2 rounded-xl font-bold cursor-pointer ${
              statusFilter === 'done' ? 'pill-emerald' : 'btn-secondary'
            }`}
          >
            已完成 ({doneCount})
          </button>
          <button
            onClick={() => setStatusFilter('all')}
            className={`px-3.5 py-2 rounded-xl font-bold cursor-pointer ${
              statusFilter === 'all' ? 'pill-sky' : 'btn-secondary'
            }`}
          >
            全部 ({tasks.length})
          </button>
        </div>
      </div>

      {/* Sticky Notes List OR Gantt View */}
      {view === 'notes' ? (
        <div className="flex-1 min-h-0 overflow-auto space-y-3 pr-1">
          {visibleTasks.length === 0 ? (
            <div className="h-48 rounded-2xl border-2 border-dashed border-[var(--border-subtle)] flex flex-col items-center justify-center text-center gap-2 p-6">
              <Check className="w-8 h-8 text-[var(--ok)]" />
              <div className="font-bold text-base text-[var(--text-primary)]">
                {statusFilter === 'active' ? '太棒了，待办全都清完了！' : '这里还没有任务便签'}
              </div>
              <div className="text-sm text-[var(--text-secondary)]">
                在上方输入框随便粘一段文字，交给 AGY 就能自动生成便签
              </div>
            </div>
          ) : (
            visibleTasks.map((t) => {
              const isDone = t.status === 'done';
              const isEditing = editingId === t.id;
              const prio = PRIORITY_BADGE[t.priority];

              return (
                <div
                  key={t.id}
                  style={{ borderLeftColor: t.color, borderLeftWidth: 5 }}
                  className="rounded-2xl surface-card px-4 py-3.5 flex items-start gap-4"
                >
                  {/* Large tactile checkbox */}
                  <button
                    onClick={() => void toggleDone(t)}
                    title={isDone ? '点一下取消完成' : '点一下打勾完成'}
                    className={`mt-0.5 w-8 h-8 rounded-xl border-2 flex items-center justify-center shrink-0 cursor-pointer transition-all ${
                      isDone
                        ? 'bg-[var(--ok)] border-[var(--ok)] text-[#07140f]'
                        : 'bg-[var(--bg-input)] border-[var(--border-strong)] hover:border-[var(--ok)]'
                    }`}
                  >
                    {isDone && <Check className="w-5 h-5 stroke-[3]" />}
                  </button>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                        <span
                          className={`font-bold text-[15px] ${
                            isDone
                              ? 'line-through text-[var(--text-muted)]'
                              : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {t.title}
                        </span>
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${prio.cls}`}>
                          {prio.label}
                        </span>
                        <span className="font-mono-num text-xs font-medium text-[var(--text-secondary)] pill-neutral px-2 py-0.5 rounded-md">
                          {t.startDate.slice(5)} ~ {t.endDate.slice(5)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          title="置顶"
                          onClick={() => void updateTask(t.id, { pinned: !t.pinned })}
                          className={`p-2 rounded-lg cursor-pointer ${
                            t.pinned ? 'pill-amber' : 'btn-ghost'
                          }`}
                        >
                          <Pin className="w-4 h-4" />
                        </button>
                        <button
                          title="删除"
                          onClick={() => void deleteTask(t.id)}
                          className="p-2 rounded-lg btn-ghost hover:!text-[var(--danger)] cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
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
                        className="w-full input-field rounded-xl p-2.5 text-sm"
                      />
                    ) : (
                      <div
                        onClick={() => setEditingId(t.id)}
                        className="text-[13.5px] text-[var(--text-secondary)] whitespace-pre-wrap cursor-text leading-relaxed"
                      >
                        {t.note || '点击这里补充备注说明...'}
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
          <div className="flex items-center justify-between px-4 py-2.5 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)]">
            <span className="text-[13px] font-medium text-[var(--text-secondary)]">
              和便签完全同步，点 ← / → / + 可微调排期天数
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setGanttStartOffset((v) => v - 3)}
                className="p-1.5 rounded-lg btn-secondary cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => setGanttStartOffset(-1)}
                className="px-3 py-1.5 rounded-lg btn-secondary cursor-pointer font-bold"
              >
                回到今天
              </button>
              <button
                onClick={() => setGanttStartOffset((v) => v + 3)}
                className="p-1.5 rounded-lg btn-secondary cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto">
            <div
              className="grid border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky top-0 z-10"
              style={{ gridTemplateColumns: `230px repeat(${ganttDays.length}, minmax(48px, 1fr))` }}
            >
              <div className="px-3.5 py-2.5 font-bold text-sm text-[var(--text-primary)] border-r border-[var(--border-subtle)]">
                任务名称
              </div>
              {ganttDays.map((d) => (
                <div
                  key={d}
                  className={`py-2.5 text-center font-mono-num text-xs font-semibold border-r border-[var(--border-subtle)] ${
                    d === today ? 'pill-amber font-bold' : 'text-[var(--text-secondary)]'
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
                  className="grid border-b border-[var(--border-subtle)] items-center hover:bg-[var(--bg-elevated)]"
                  style={{
                    gridTemplateColumns: `230px repeat(${ganttDays.length}, minmax(48px, 1fr))`,
                    minHeight: 46,
                  }}
                >
                  <div className="px-3.5 py-2 border-r border-[var(--border-subtle)] flex items-center justify-between gap-2 min-w-0">
                    <span
                      className={`truncate text-[13px] font-semibold ${
                        t.status === 'done'
                          ? 'line-through text-[var(--text-muted)]'
                          : 'text-[var(--text-primary)]'
                      }`}
                      title={t.title}
                    >
                      {t.title}
                    </span>
                    <div className="flex items-center gap-1 shrink-0 font-mono-num text-xs">
                      <button
                        title="提前1天"
                        onClick={() => void shiftTaskDates(t, -1, -1)}
                        className="px-1.5 py-0.5 rounded btn-secondary cursor-pointer"
                      >
                        ←
                      </button>
                      <button
                        title="推后1天"
                        onClick={() => void shiftTaskDates(t, 1, 1)}
                        className="px-1.5 py-0.5 rounded btn-secondary cursor-pointer"
                      >
                        →
                      </button>
                      <button
                        title="加长1天"
                        onClick={() => void shiftTaskDates(t, 0, 1)}
                        className="px-1.5 py-0.5 rounded pill-amber font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div
                    className="relative h-9"
                    style={{ gridColumn: `2 / span ${ganttDays.length}` }}
                  >
                    {ganttDays.includes(today) && (
                      <div
                        className="absolute top-0 bottom-0 w-0.5 bg-[var(--accent)] pointer-events-none"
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
                          backgroundColor: t.status === 'done' ? '#10b981' : t.color,
                        }}
                        className="absolute top-1.5 h-6 rounded-lg flex items-center px-2.5 shadow-sm"
                      >
                        <span className="text-xs font-bold text-[#0b0f17] truncate">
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
