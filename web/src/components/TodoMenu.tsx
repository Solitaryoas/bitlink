import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { createTodo, todoAction, useTodos, type ProjectEntry, type Todo } from "../lib/api";
import { cn } from "../lib/utils";

const POS_KEY = "bitlink.todo.window";
const PIN_KEY = "bitlink.todo.pinned";
const WINDOW_WIDTH = 340;

interface WindowPos {
  x: number;
  y: number;
}

function defaultPos(): WindowPos {
  if (typeof window === "undefined") return { x: 24, y: 56 };
  return { x: Math.max(8, window.innerWidth - WINDOW_WIDTH - 16), y: 56 };
}

function clampPos(pos: WindowPos): WindowPos {
  if (typeof window === "undefined") return pos;
  const maxX = Math.max(8, window.innerWidth - WINDOW_WIDTH - 8);
  const maxY = Math.max(8, window.innerHeight - 80);
  return {
    x: Math.min(Math.max(8, pos.x), maxX),
    y: Math.min(Math.max(8, pos.y), maxY),
  };
}

function loadPos(): WindowPos {
  try {
    const raw = window.localStorage.getItem(POS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WindowPos>;
      if (typeof parsed.x === "number" && typeof parsed.y === "number") {
        return { x: parsed.x, y: parsed.y };
      }
    }
  } catch {
    /* 隐私模式忽略 */
  }
  return defaultPos();
}

function savePos(pos: WindowPos) {
  try {
    window.localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    /* ignore */
  }
}

function loadPinned(): boolean {
  try {
    return window.localStorage.getItem(PIN_KEY) === "1";
  } catch {
    return false;
  }
}

function savePinned(pinned: boolean) {
  try {
    window.localStorage.setItem(PIN_KEY, pinned ? "1" : "0");
  } catch {
    /* ignore */
  }
}

/**
 * 待办悬浮窗：拖动标题栏移动、双击复位、📌 固定后不随点击外部关闭。
 *
 * 每条待办有自己的 AI 会话；整个模块只有一个「待办管理会话」，由标题栏的
 * 星标按钮打开（App 用固定 conversationId 保证唯一）。
 */
export function TodoMenu({
  project,
  onOpenChat,
  onOpenManager,
}: {
  project: ProjectEntry | null;
  onOpenChat: (todo: Todo) => void;
  onOpenManager: () => void;
}) {
  const { todos, error, reload } = useTodos(project);
  // 固定状态下刷新页面也保持打开。
  const [open, setOpen] = useState(() => loadPinned());
  const [pos, setPos] = useState<WindowPos>(() => clampPos(loadPos()));
  const [pinned, setPinned] = useState(() => loadPinned());
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const windowRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  const openCount = todos.filter((todo) => !todo.done).length;

  // 未固定时点空白关闭；固定后只认关闭按钮。
  useEffect(() => {
    if (!open || pinned) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, pinned]);

  // 视口变化时把窗口夹回可见区域。
  useEffect(() => {
    const onResize = () => setPos((current) => clampPos(current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const togglePin = () => {
    const next = !pinned;
    setPinned(next);
    savePinned(next);
    if (!next) savePos(pos);
  };

  const resetPos = () => {
    const next = clampPos(defaultPos());
    setPos(next);
    savePos(next);
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    const rect = windowRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPos(clampPos({ x: event.clientX - drag.dx, y: event.clientY - drag.dy }));
  };

  const endDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    const rect = windowRef.current?.getBoundingClientRect();
    if (rect) {
      const next = { x: rect.left, y: rect.top };
      setPos(next);
      savePos(next);
    }
  };

  const add = async () => {
    const title = draft.trim();
    if (!title || !project || busy) return;
    setBusy(true);
    setNotice("");
    try {
      await createTodo(project.data_dir, title);
      setDraft("");
      await reload();
      window.dispatchEvent(new Event("bitlink:todos"));
    } catch (exc) {
      setNotice(exc instanceof Error ? exc.message : "添加失败");
    } finally {
      setBusy(false);
    }
  };

  const act = async (todo: Todo, action: "toggle" | "delete") => {
    if (!project || busy) return;
    setBusy(true);
    setNotice("");
    try {
      await todoAction(project.data_dir, todo.id, action);
      await reload();
      window.dispatchEvent(new Event("bitlink:todos"));
    } catch (exc) {
      setNotice(exc instanceof Error ? exc.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const handoff = (todo: Todo) => {
    onOpenChat(todo);
    if (!pinned) setOpen(false);
  };

  return (
    <div ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={openCount > 0 ? `待办，${openCount} 条未完成` : "待办"}
        aria-expanded={open}
        title="待办"
        className={cn(
          "relative inline-flex h-7 shrink-0 items-center gap-1 rounded-[6px] px-1.5 text-[12px] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
          open
            ? "bg-[color:var(--color-hover)] text-[color:var(--color-ink)]"
            : "text-[color:var(--color-muted)]",
        )}
      >
        <span className="relative flex shrink-0 items-center">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M4 6h10M4 12h10M4 18h7" />
            <path d="m17 6 2 2 3-4" opacity="0.9" />
          </svg>
          {openCount > 0 && (
            <span
              aria-hidden
              className="absolute -right-1.5 -top-1.5 min-w-[14px] rounded-full bg-[color:var(--color-accent)] px-1 text-center text-[9px] font-medium leading-[14px] text-[color:var(--color-accent-ink)]"
            >
              {openCount > 99 ? "99+" : openCount}
            </span>
          )}
        </span>
        <span className="hidden md:inline">待办</span>
      </button>

      {open && (
        <div
          ref={windowRef}
          role="dialog"
          aria-label="待办"
          style={{ left: pos.x, top: pos.y }}
          className="bl-fade-in fixed z-50 flex w-[340px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] shadow-[0_16px_40px_rgba(20,20,19,0.22)]"
        >
          {/* 拖动条：按住移动，双击回到默认位置 */}
          <div
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={resetPos}
            title="拖动移动，双击复位"
            className="flex h-10 shrink-0 cursor-grab select-none items-center gap-2 border-b border-[color:var(--color-edge)] px-3 active:cursor-grabbing"
          >
            <span className="text-[12px] font-medium text-[color:var(--color-ink)]">待办</span>
            <span className="text-[11px] tabular-nums text-[color:var(--color-faint)]">
              {openCount} 条未完成 · 共 {todos.length} 条
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => {
                  onOpenManager();
                  if (!pinned) setOpen(false);
                }}
                aria-label="打开待办管理会话"
                title="AI 管家（待办模块唯一的管理会话）"
                className="grid size-6 place-items-center rounded-[4px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M12 3.5 13.7 8.3 18.5 10 13.7 11.7 12 16.5 10.3 11.7 5.5 10 10.3 8.3z" />
                  <path d="M18.5 15.5 19.2 17.3 21 18 19.2 18.7 18.5 20.5 17.8 18.7 16 18 17.8 17.3z" />
                </svg>
              </button>
              <button
                type="button"
                onClick={togglePin}
                aria-label={pinned ? "取消固定待办窗口" : "固定待办窗口"}
                aria-pressed={pinned}
                title={pinned ? "已固定：点外部不关闭" : "固定窗口"}
                className={cn(
                  "grid size-6 place-items-center rounded-[4px] transition-colors hover:bg-[color:var(--color-hover)]",
                  pinned
                    ? "text-[color:var(--color-accent)]"
                    : "text-[color:var(--color-faint)] hover:text-[color:var(--color-ink)]",
                )}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M9 4h6l-1 5 3 3v2H7v-2l3-3z" />
                  <path d="M12 14v6" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="关闭待办窗口"
                className="grid size-6 place-items-center rounded-[4px] text-[16px] leading-none text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
              >
                ×
              </button>
            </div>
          </div>

          <div className="border-b border-[color:var(--color-edge)] px-3 py-2">
            <input
              ref={inputRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void add();
                }
              }}
              placeholder={project ? "添加一条现实中的待办，回车保存" : "先选择项目"}
              disabled={!project || busy}
              aria-label="新增待办"
              className="h-7 w-full rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 text-[12px] text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)] focus:border-[color:var(--color-accent)]/50 disabled:opacity-60"
            />
            {(notice || error) && (
              <p className="mt-1 text-[11px] text-rose-500">{notice || error}</p>
            )}
          </div>

          <div className="max-h-[320px] min-h-[120px] overflow-y-auto px-2 py-1.5">
            {todos.length === 0 ? (
              <p className="px-2 py-6 text-center text-[12px] text-[color:var(--color-faint)]">
                还没有待办。想到什么先记下来，之后可以交给 AI 去做。
              </p>
            ) : (
              <ul className="space-y-0.5">
                {todos.map((todo) => (
                  <li
                    key={todo.id}
                    className="group flex items-center gap-2 rounded-[6px] px-1.5 py-1.5 transition-colors hover:bg-[color:var(--color-hover)]"
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={todo.done}
                      aria-label={todo.done ? `标记未完成：${todo.title}` : `标记完成：${todo.title}`}
                      onClick={() => void act(todo, "toggle")}
                      className={cn(
                        "grid size-4 shrink-0 place-items-center rounded-[4px] border transition-colors",
                        todo.done
                          ? "border-[color:var(--color-accent)] bg-[color:var(--color-accent)] text-[color:var(--color-accent-ink)]"
                          : "border-[color:var(--color-edge-2)] text-transparent hover:border-[color:var(--color-accent)]",
                      )}
                    >
                      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="m5 12 4 4 10-10" />
                      </svg>
                    </button>
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-[12px]",
                        todo.done
                          ? "text-[color:var(--color-faint)] line-through"
                          : "text-[color:var(--color-ink)]",
                      )}
                      title={todo.title}
                    >
                      {todo.title}
                    </span>
                    <button
                      type="button"
                      onClick={() => handoff(todo)}
                      aria-label={`把「${todo.title}」交给 AI`}
                      title="交给 AI（独立会话）"
                      className="grid size-5 shrink-0 place-items-center rounded-[4px] text-[color:var(--color-faint)] opacity-0 transition-opacity hover:bg-[color:var(--color-panel)] hover:text-[color:var(--color-ink)] focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.4 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => void act(todo, "delete")}
                      aria-label={`删除待办：${todo.title}`}
                      title="删除"
                      className="grid size-5 shrink-0 place-items-center rounded-[4px] text-[color:var(--color-faint)] opacity-0 transition-opacity hover:bg-[color:var(--color-panel)] hover:text-rose-500 focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                        <path d="M6 6l12 12M18 6 6 18" />
                      </svg>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="border-t border-[color:var(--color-edge)] px-3 py-1.5">
            <p className="text-[11px] text-[color:var(--color-faint)]">
              拖动标题移动 · 双击复位 · 星标开 AI 管家 · 每条待办可单独开 AI 会话
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
