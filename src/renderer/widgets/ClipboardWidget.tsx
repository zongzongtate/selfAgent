import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Pin,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { extractTemplateVars } from '../../shared/templates';
import type { ClipboardSnippet } from '../../shared/types';
import { useWorkbenchStore } from '../store/workbenchStore';

export const ClipboardWidget: React.FC = () => {
  const {
    snippets,
    settings,
    tasks,
    sshHosts,
    saveSnippets,
    sendContextToAgy,
    showToast,
  } = useWorkbenchStore();

  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('常用指令');
  const [content, setContent] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ title: string; text: string } | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...snippets]
      .filter((s) => {
        if (!q) return true;
        return (
          s.title.toLowerCase().includes(q) ||
          s.content.toLowerCase().includes(q) ||
          s.category.toLowerCase().includes(q) ||
          s.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }, [snippets, query]);

  const resolveSnippet = async (s: ClipboardSnippet): Promise<string> => {
    const vars = extractTemplateVars(s.content);
    if (vars.length === 0) return s.content;
    const activeTask = tasks.find((t) => t.status === 'in_progress') || tasks[0];
    const activeHost = sshHosts[0];
    const res = await window.workbench.resolveTemplate(s.content, {
      project: settings?.activeProject || 'self-tool',
      cwd: settings?.activeProjectDir || '.',
      environment: activeHost?.env || 'DEV',
      'ssh.host': activeHost?.alias || '',
      'task.title': activeTask?.title || '',
    });
    return res.rendered;
  };

  const handleCopy = async (s: ClipboardSnippet) => {
    const finalText = await resolveSnippet(s);
    await window.workbench.clipboardWrite(finalText);
    setCopiedId(s.id);
    setTimeout(() => setCopiedId((cur) => (cur === s.id ? null : cur)), 1400);
    showToast(`已复制「${s.title}」`);
  };

  const handleSendToAgy = async (s: ClipboardSnippet) => {
    const finalText = await resolveSnippet(s);
    sendContextToAgy(
      {
        kind: 'snippet',
        label: `模板: ${s.title}`,
        content: finalText,
      },
      finalText
    );
  };

  const handlePreview = async (s: ClipboardSnippet) => {
    const finalText = await resolveSnippet(s);
    setPreview({ title: s.title, text: finalText });
  };

  const handleAdd = async () => {
    if (!title.trim() || !content.trim()) return;
    const vars = extractTemplateVars(content);
    const item: ClipboardSnippet = {
      id: `snip-${Date.now()}`,
      title: title.trim(),
      content,
      category: category.trim() || '默认',
      tags: vars.length > 0 ? ['template'] : [],
      pinned: false,
      isTemplate: vars.length > 0,
      updatedAt: Date.now(),
    };
    await saveSnippets([item, ...snippets]);
    setTitle('');
    setContent('');
    setAdding(false);
  };

  const handleCaptureClipboard = async () => {
    const text = await window.workbench.clipboardRead();
    if (!text.trim()) {
      showToast('系统剪贴板当前为空');
      return;
    }
    setAdding(true);
    setTitle(`剪贴板收藏 ${new Date().toLocaleTimeString().slice(0, 5)}`);
    setContent(text);
  };

  return (
    <div className="h-full flex flex-col gap-2 text-xs">
      {/* Search + Add */}
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜片段/模板..."
            className="w-full pl-6 pr-2 py-1 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg text-[11px] outline-none"
          />
        </div>
        <button
          title="收藏当前系统剪贴板"
          onClick={() => void handleCaptureClipboard()}
          className="px-2 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] cursor-pointer text-[11px]"
        >
          采剪贴板
        </button>
        <button
          onClick={() => setAdding((v) => !v)}
          className="p-1.5 rounded-lg bg-[var(--accent)] text-slate-950 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {adding && (
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2 space-y-1.5">
          <div className="flex gap-1.5">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="标题..."
              className="flex-1 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
            />
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="分类"
              className="w-20 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded px-2 py-1 outline-none"
            />
          </div>
          <textarea
            rows={3}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="内容... 支持变量 {{clipboard}} {{project}} {{git.branch}} {{date}} {{ssh.host}} {{task.title}}"
            className="w-full font-mono-num text-[11px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded p-1.5 outline-none resize-none"
          />
          <div className="flex justify-end gap-1.5">
            <button onClick={() => setAdding(false)} className="px-2 py-0.5 rounded bg-white/5 cursor-pointer">
              取消
            </button>
            <button
              onClick={() => void handleAdd()}
              className="px-2.5 py-0.5 rounded bg-[var(--accent)] text-slate-950 font-semibold cursor-pointer"
            >
              保存
            </button>
          </div>
        </div>
      )}

      {preview && (
        <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 p-2 space-y-1">
          <div className="flex items-center justify-between text-[10px] text-sky-300">
            <span>变量展开预览：{preview.title}</span>
            <button onClick={() => setPreview(null)} className="cursor-pointer">关闭</button>
          </div>
          <pre className="font-mono-num text-[10px] max-h-24 overflow-auto whitespace-pre-wrap text-[var(--text-primary)]">
            {preview.text}
          </pre>
        </div>
      )}

      {/* Snippet cards */}
      <div className="flex-1 min-h-0 overflow-auto space-y-1.5 pr-0.5">
        {filtered.map((s) => {
          const vars = extractTemplateVars(s.content);
          return (
            <div
              key={s.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2 space-y-1 hover:border-[var(--border-strong)]"
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="px-1.5 py-0.5 rounded bg-black/30 text-[9px] text-[var(--text-secondary)] shrink-0">
                    {s.category}
                  </span>
                  <span className="font-semibold truncate">{s.title}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    title="一键复制（自动填充模板变量）"
                    onClick={() => void handleCopy(s)}
                    className="px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 flex items-center gap-0.5 cursor-pointer"
                  >
                    {copiedId === s.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    复制
                  </button>
                  <button
                    title="带变量展开直接发给 AGY"
                    onClick={() => void handleSendToAgy(s)}
                    className="p-1 rounded hover:bg-white/10 text-sky-400 cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                  </button>
                  <button
                    title="置顶"
                    onClick={() =>
                      void saveSnippets(
                        snippets.map((x) => (x.id === s.id ? { ...x, pinned: !x.pinned } : x))
                      )
                    }
                    className={`p-0.5 cursor-pointer ${s.pinned ? 'text-amber-400' : 'text-[var(--text-muted)]'}`}
                  >
                    <Pin className="w-3 h-3" />
                  </button>
                  <button
                    title="删除"
                    onClick={() => void saveSnippets(snippets.filter((x) => x.id !== s.id))}
                    className="p-0.5 text-red-400/70 hover:text-red-300 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div
                onClick={() => void handlePreview(s)}
                className="font-mono-num text-[10px] text-[var(--text-muted)] line-clamp-2 cursor-pointer hover:text-[var(--text-secondary)]"
              >
                {s.content}
              </div>

              {vars.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {vars.map((v) => (
                    <span
                      key={v}
                      className="font-mono-num text-[9px] px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-300"
                    >
                      {`{{${v}}}`}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
