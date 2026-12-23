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

const QUICK_VARS = [
  { label: '当前剪贴板', token: '{{clipboard}}' },
  { label: '当前项目', token: '{{project}}' },
  { label: 'Git分支', token: '{{git.branch}}' },
  { label: '今天日期', token: '{{date}}' },
  { label: 'SSH主机', token: '{{ssh.host}}' },
];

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
  const [category, setCategory] = useState('常用文本');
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
    setTimeout(() => setCopiedId((cur) => (cur === s.id ? null : cur)), 1500);
    showToast(`已复制「${s.title}」✓`);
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

  const handleAdd = async () => {
    if (!title.trim() || !content.trim()) return;
    const vars = extractTemplateVars(content);
    const item: ClipboardSnippet = {
      id: `snip-${Date.now()}`,
      title: title.trim(),
      content,
      category: category.trim() || '常用文本',
      tags: vars.length > 0 ? ['template'] : [],
      pinned: true,
      isTemplate: vars.length > 0,
      updatedAt: Date.now(),
    };
    await saveSnippets([item, ...snippets]);
    setTitle('');
    setContent('');
    setAdding(false);
    showToast('已保存并同步到随身浮窗 HUD！');
  };

  const handleCaptureClipboard = async () => {
    const text = await window.workbench.clipboardRead();
    if (!text.trim()) {
      showToast('剪贴板现在是空的');
      return;
    }
    setAdding(true);
    setTitle(`剪贴板收藏 ${new Date().toLocaleTimeString().slice(0, 5)}`);
    setContent(text);
  };

  return (
    <div className="h-full flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜一下你要复制的常用命令或文本..."
            className="w-full pl-9 pr-3 py-2 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-xl text-xs outline-none focus:border-amber-400"
          />
        </div>
        <div className="flex items-center gap-2 text-xs">
          <button
            onClick={() => void handleCaptureClipboard()}
            className="px-3 py-2 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] cursor-pointer font-medium"
          >
            收藏当前剪贴板
          </button>
          <button
            onClick={() => setAdding((v) => !v)}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold flex items-center gap-1 cursor-pointer shadow"
          >
            <Plus className="w-4 h-4" /> 新增片段
          </button>
        </div>
      </div>

      {adding && (
        <div className="rounded-2xl border border-amber-500/45 bg-[var(--bg-elevated)] p-3.5 space-y-2.5 text-xs shrink-0">
          <div className="flex gap-2">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="名称（如：排错模板 / 常用命令）"
              className="flex-1 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 outline-none"
            />
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="分类"
              className="w-28 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 outline-none"
            />
          </div>
          <textarea
            rows={3}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="粘贴要一键复制的内容..."
            className="w-full font-mono-num text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-xl p-2.5 outline-none resize-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-[var(--text-muted)]">点一下插入动态变量：</span>
              {QUICK_VARS.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  onClick={() => setContent((c) => c + v.token)}
                  className="px-2 py-0.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 font-mono-num text-[11px] cursor-pointer"
                >
                  +{v.label}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <button onClick={() => setAdding(false)} className="px-3 py-1.5 rounded-xl bg-white/5 cursor-pointer">
                取消
              </button>
              <button
                onClick={() => void handleAdd()}
                className="px-4 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-bold cursor-pointer"
              >
                保存片段
              </button>
            </div>
          </div>
        </div>
      )}

      {preview && (
        <div className="rounded-xl border border-sky-500/40 bg-sky-500/10 p-3 space-y-1 text-xs shrink-0">
          <div className="flex items-center justify-between text-sky-300 font-semibold">
            <span>变量填充预览：{preview.title}</span>
            <button onClick={() => setPreview(null)} className="cursor-pointer">关闭</button>
          </div>
          <pre className="font-mono-num text-[11px] max-h-28 overflow-auto whitespace-pre-wrap text-[var(--text-primary)]">
            {preview.text}
          </pre>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-auto grid grid-cols-1 md:grid-cols-2 gap-2.5 content-start pr-1">
        {filtered.map((s) => {
          const vars = extractTemplateVars(s.content);
          const isCopied = copiedId === s.id;
          return (
            <div
              key={s.id}
              className={`rounded-2xl border p-3.5 flex flex-col gap-2 transition-all ${
                isCopied
                  ? 'bg-emerald-500/12 border-emerald-400'
                  : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-2 py-0.5 rounded-full bg-black/30 text-[11px] text-[var(--text-secondary)] shrink-0">
                    {s.category}
                  </span>
                  <span className="font-bold text-sm truncate">{s.title}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    title="置顶（优先显示在随身浮窗 HUD）"
                    onClick={() =>
                      void saveSnippets(
                        snippets.map((x) => (x.id === s.id ? { ...x, pinned: !x.pinned } : x))
                      )
                    }
                    className={`p-1 rounded-lg hover:bg-white/10 cursor-pointer ${
                      s.pinned ? 'text-amber-400' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    <Pin className="w-3.5 h-3.5" />
                  </button>
                  <button
                    title="删除"
                    onClick={() => void saveSnippets(snippets.filter((x) => x.id !== s.id))}
                    className="p-1 rounded-lg hover:bg-red-500/20 text-red-400/75 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div
                onClick={() => void resolveSnippet(s).then((text) => setPreview({ title: s.title, text }))}
                className="font-mono-num text-xs text-[var(--text-secondary)] line-clamp-2 cursor-pointer bg-[var(--bg-canvas)] rounded-xl p-2.5 border border-[var(--border-subtle)]"
              >
                {s.content}
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                <div className="flex flex-wrap gap-1">
                  {vars.map((v) => (
                    <span
                      key={v}
                      className="font-mono-num text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300"
                    >
                      {`{{${v}}}`}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => void handleSendToAgy(s)}
                    className="px-2.5 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> 发给 AGY
                  </button>
                  <button
                    onClick={() => void handleCopy(s)}
                    className={`px-3.5 py-1.5 rounded-xl font-bold flex items-center gap-1 cursor-pointer ${
                      isCopied
                        ? 'bg-emerald-400 text-slate-950'
                        : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                    }`}
                  >
                    {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {isCopied ? '已复制 ✓' : '点我复制'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
