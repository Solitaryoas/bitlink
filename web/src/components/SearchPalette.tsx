import { useEffect, useMemo, useRef, useState } from "react";

import type { ProjectEntry, Task } from "../lib/api";

/**
 * Ctrl/Cmd+K 命令面板（最小实现）。
 *
 * 只做「模糊过滤当前项目任务标题 → 选中打开详情」，不执行任何命令。
 * 跨项目过滤会让人以为能跳转别的项目的卡，但打开详情走的是当前 project 的
 * data_dir，跨项目打开会读到错的库——所以只列当前项目。
 */
export function SearchPalette({
  open,
  projects,
  onClose,
  onOpenTask,
}: {
  open: boolean;
  projects: ProjectEntry[];
  onClose: () => void;
  onOpenTask: (task: Task) => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setCursor(0);
    // 等挂载后再聚焦；关闭时把焦点还给触发搜索的控件。
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      previousFocus?.focus();
    };
  }, [open]);

  const allTasks = useMemo(() => {
    const items: { task: Task; project: ProjectEntry }[] = [];
    for (const project of projects) {
      for (const task of project.tasks) items.push({ task, project });
    }
    return items;
  }, [projects]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = q
      ? allTasks.filter(({ task }) => task.title.toLowerCase().includes(q))
      : allTasks;
    return matched.slice(0, 30);
  }, [allTasks, query]);

  useEffect(() => {
    // 结果变化时把游标夹回合法范围
    setCursor((current) => Math.min(current, Math.max(0, results.length - 1)));
  }, [results.length]);

  if (!open) return null;

  const choose = (index: number) => {
    const hit = results[index];
    if (!hit) return;
    onOpenTask(hit.task);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[12vh] backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="搜索任务"
        className="w-[calc(100%-24px)] max-w-[560px] overflow-hidden rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] shadow-[0_12px_40px_rgba(20,20,19,0.20)]"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
            return;
          }
          if (event.key !== "Tab") return;
          const focusable = Array.from(
            dialogRef.current?.querySelectorAll<HTMLElement>("input, button:not([disabled])") ?? [],
          );
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div className="flex items-center gap-2 border-b border-[color:var(--color-edge)] px-3.5 py-3">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-[color:var(--color-faint)]">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                choose(cursor);
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setCursor((current) => Math.min(current + 1, results.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setCursor((current) => Math.max(current - 1, 0));
              }
            }}
            placeholder="搜索任务标题…"
            className="w-full bg-transparent text-[14px] text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)]"
          />
          <kbd className="rounded border border-[color:var(--color-edge)] px-1.5 py-0.5 text-[11px] text-[color:var(--color-faint)]">
            Esc
          </kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto py-1">
          {results.length === 0 ? (
            <li className="px-4 py-6 text-center text-[12px] text-[color:var(--color-muted)]">
              没有匹配的任务
            </li>
          ) : (
            results.map(({ task, project }, index) => (
              <li key={`${project.path}:${task.id}`}>
                <button
                  type="button"
                  onMouseEnter={() => setCursor(index)}
                  onClick={() => choose(index)}
                  className={[
                    "flex w-full items-center gap-2 px-3.5 py-2 text-left text-[13px] transition-colors",
                    index === cursor
                      ? "bg-[color:var(--color-accent)]/12 text-[color:var(--color-ink)]"
                      : "text-[color:var(--color-muted)]",
                  ].join(" ")}
                >
                  <span className="min-w-0 flex-1 truncate">{task.title}</span>
                  <span className="shrink-0 text-[11px] text-[color:var(--color-faint)]">
                    {project.name}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
