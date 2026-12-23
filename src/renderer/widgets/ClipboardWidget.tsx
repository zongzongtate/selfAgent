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
    showToast('已保存并同步到随身浮窗！');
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
    <div className="h-full flex flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜一下你要复制的常用命令或文本..."
            className="w-full pl-10 pr-3.5 py-2.5 input-field rounded-xl text-sm"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void handleCaptureClipboard()}
            className="px-3.5 py-2.5 rounded-xl btn-secondary text-sm cursor-pointer"
          >
            收藏当前剪贴板
          </button>
          <button
            onClick={() => setAdding((v) => !v)}
            className="px-4 py-2.5 rounded-xl btn-primary text-sm flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <Plus className="w-4 h-4" /> 新增片段
          </button>
        </div>
      </div>

      {adding && (
        <div className="rounded-2xl border-2 border-[var(--pill-amber-border)] bg-[var(--bg-elevated)] p-4 space-y-3 text-sm shrink-0">
          <div className="flex gap-2">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="名称（如：排错模板 / 常用命令）"
              className="flex-1 input-field rounded-xl px-3.5 py-2.5 text-sm"
            />
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="分类"
              className="w-32 input-field rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>
          <textarea
            rows={3}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="粘贴要一键复制的内容..."
            className="w-full font-mono-num text-sm input-field rounded-xl p-3 resize-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                点一下插入动态变量：
              </span>
              {QUICK_VARS.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  onClick={() => setContent((c) => c + v.token)}
                  className="px-2.5 py-1 rounded-lg pill-sky font-mono-num text-xs font-semibold cursor-pointer"
                >
                  +{v.label}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setAdding(false)}
                className="px-4 py-2 rounded-xl btn-secondary text-sm cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void handleAdd()}
                className="px-5 py-2 rounded-xl btn-primary text-sm cursor-pointer"
              >
                保存片段
              </button>
            </div>
          </div>
        </div>
      )}

      {preview && (
        <div className="rounded-2xl border-2 border-[var(--pill-sky-border)] bg-[var(--bg-elevated)] p-3.5 space-y-2 text-xs shrink-0">
          <div className="flex items-center justify-between font-bold text-sm text-[var(--text-primary)]">
            <span>变量填充预览：{preview.title}</span>
            <button onClick={() => setPreview(null)} className="px-2.5 py-1 rounded-lg btn-secondary cursor-pointer text-xs">
              关闭
            </button>
          </div>
          <pre className="font-mono-num text-xs max-h-32 overflow-auto whitespace-pre-wrap text-[var(--text-primary)] bg-[var(--bg-canvas)] rounded-xl p-3 border border-[var(--border-subtle)]">
            {preview.text}
          </pre>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-auto grid grid-cols-1 md:grid-cols-2 gap-3.5 content-start pr-1">
        {filtered.map((s) => {
          const vars = extractTemplateVars(s.content);
          const isCopied = copiedId === s.id;
          return (
            <div
              key={s.id}
              className={`rounded-2xl border-2 p-4 flex flex-col gap-3 transition-all ${
                isCopied
                  ? 'bg-[var(--bg-elevated)] border-[var(--ok)]'
                  : 'surface-card'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-2.5 py-0.5 rounded-full pill-neutral text-xs font-semibold shrink-0">
                    {s.category}
                  </span>
                  <span className="font-bold text-[15px] text-[var(--text-primary)] truncate">
                    {s.title}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    title="置顶（优先显示在随身浮窗）"
                    onClick={() =>
                      void saveSnippets(
                        snippets.map((x) => (x.id === s.id ? { ...x, pinned: !x.pinned } : x))
                      )
                    }
                    className={`p-1.5 rounded-lg cursor-pointer ${
                      s.pinned ? 'pill-amber' : 'btn-ghost'
                    }`}
                  >
                    <Pin className="w-4 h-4" />
                  </button>
                  <button
                    title="删除"
                    onClick={() => void saveSnippets(snippets.filter((x) => x.id !== s.id))}
                    className="p-1.5 rounded-lg btn-ghost hover:!text-[var(--danger)] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div
                onClick={() =>
                  void resolveSnippet(s).then((text) => setPreview({ title: s.title, text }))
                }
                className="font-mono-num text-[13px] text-[var(--text-primary)] line-clamp-2 cursor-pointer bg-[var(--bg-surface)] rounded-xl p-3 border border-[var(--border-subtle)] leading-relaxed"
              >
                {s.content}
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                <div className="flex flex-wrap gap-1.5">
                  {vars.map((v) => (
                    <span
                      key={v}
                      className="font-mono-num text-xs px-2 py-0.5 rounded-md pill-sky font-semibold"
                    >
                      {`{{${v}}}`}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => void handleSendToAgy(s)}
                    className="px-3 py-2 rounded-xl pill-sky font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> 发给 AGY
                  </button>
                  <button
                    onClick={() => void handleCopy(s)}
                    className={`px-4 py-2 rounded-xl font-bold text-sm flex items-center gap-1.5 cursor-pointer ${
                      isCopied ? 'pill-emerald' : 'btn-primary'
                    }`}
                  >
                    {isCopied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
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
