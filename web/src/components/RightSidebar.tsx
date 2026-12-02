import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

import { motion, useReducedMotion } from "framer-motion";
import { FileDiff, GitBranch, NotebookPen, PanelRightClose, SquareTerminal } from "lucide-react";

import type { ProjectEntry } from "../lib/api";
import { useGitDiff, useGitStatus, useTaskLogs, type GitChange, type TaskLogEntry } from "../lib/git";
import { FileIcon, FolderIcon } from "./FileIcon";
import { DiffText } from "./git/DiffText";
import { GitPanel } from "./git/GitPanel";
import { Badge, type Tone } from "./ui/badge";
import { Markdown } from "./Markdown";
import { cn, formatTime } from "../lib/utils";

const TABS = [
  { key: "changes", label: "Changes", Icon: FileDiff },
  { key: "git", label: "Git", Icon: GitBranch },
  { key: "terminal", label: "Terminal", Icon: SquareTerminal },
  { key: "notes", label: "笔记", Icon: NotebookPen },
] as const;
type TabKey = (typeof TABS)[number]["key"];

const TAB_STORAGE = "bitlink.right.tab";
const OPEN_STORAGE = "bitlink.right.open";
const WIDTH_STORAGE = "bitlink.right.width";
const NOTE_PREFIX = "bitlink.notes.";

export const RIGHT_DEFAULT_WIDTH = 380;
export const RIGHT_MIN_WIDTH = 300;
export const RIGHT_MAX_WIDTH = 560;

export function clampWidth(width: number) {
  return Math.max(RIGHT_MIN_WIDTH, Math.min(RIGHT_MAX_WIDTH, Math.round(width)));
}

function storedTab(): TabKey {
  try {
    const value = window.localStorage.getItem(TAB_STORAGE);
    if (value && TABS.some((tab) => tab.key === value)) return value as TabKey;
  } catch {
    // 隐私模式下 localStorage 会抛
  }
  return "changes";
}

function rememberTab(tab: TabKey) {
  try {
    window.localStorage.setItem(TAB_STORAGE, tab);
  } catch {
    // ignore
  }
}

function workspaceKey(projectPath: string) {
  return `bitlink.right.workspace.${projectPath}`;
}

function codeTone(change: GitChange): Tone {
  if (change.untracked) return "green";
  if (change.code.includes("D")) return "red";
  if (change.code.includes("A")) return "green";
  if (change.code.includes("R")) return "violet";
  return "amber";
}

function codeLabel(change: GitChange) {
  if (change.untracked) return "新增";
  const code = change.code.trim();
  return code || "M";
}

function splitPath(path: string) {
  const index = path.lastIndexOf("/");
  return {
    name: index >= 0 ? path.slice(index + 1) : path,
    dir: index >= 0 ? path.slice(0, index) : "",
  };
}

/** 右栏顶部的工作区选择：项目根目录 + 该项目所有已建 worktree 的任务。 */
function WorkspaceSelect({
  project,
  target,
  onChange,
}: {
  project: ProjectEntry;
  target: string;
  onChange: (path: string) => void;
}) {
  const options = useMemo(
    () => [
      { path: project.path, label: "项目根目录" },
      ...(project.tasks ?? [])
        .filter((task) => Boolean(task.worktree_path))
        .map((task) => ({ path: task.worktree_path as string, label: task.title })),
    ],
    [project],
  );
  return (
    <select
      aria-label="选择右侧面板的工作区"
      value={target}
      onChange={(event) => onChange(event.target.value)}
      className="min-w-0 flex-1 truncate rounded-[6px] bg-transparent px-1 py-0.5 text-ui font-medium text-[color:var(--color-ink)] outline-none transition-colors hover:bg-[color:var(--color-hover)] focus-visible:bg-[color:var(--color-hover)]"
    >
      {options.map((option) => (
        <option key={option.path} value={option.path} title={option.path}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function PanelHeader({
  title,
  meta,
  onRefresh,
  refreshing,
}: {
  title: string;
  meta?: string;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <h3 className="text-ui font-medium text-[color:var(--color-ink)]">{title}</h3>
      {meta && <span className="truncate text-meta text-[color:var(--color-faint)]">{meta}</span>}
      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          aria-label="刷新"
          className="ml-auto shrink-0 rounded-[6px] px-1.5 py-0.5 text-meta text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          {refreshing ? "刷新中…" : "刷新"}
        </button>
      )}
    </div>
  );
}

function EmptyHint({ children }: { children: ReactNode }) {
  return (
    <p className="flex min-h-[112px] items-center justify-center rounded-[10px] border border-dashed border-[color:var(--color-edge)] px-4 text-center text-meta leading-5 text-[color:var(--color-muted)]">
      {children}
    </p>
  );
}

function ChangesPanel({ project, target }: { project: ProjectEntry; target: string }) {
  // Changes 只关心分支与改动，跳过提交、worktree、远端这些用不到的读操作。
  const { data, loading, error, refresh } = useGitStatus(project, target, 5000, true);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const diff = useGitDiff(project, target, openFile, openFile !== null);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <PanelHeader
        title="改动"
        meta={data ? (data.dirty ? `${data.changes.length} 个文件` : "工作区干净") : undefined}
        onRefresh={refresh}
        refreshing={loading}
      />
      {error && (
        <p className="mt-2 rounded-[10px] bg-[color:var(--color-danger-tint)] px-3 py-2 text-meta text-[color:var(--color-danger)]">
          {error}
        </p>
      )}
      {!error && loading && !data && (
        <div className="mt-3 space-y-1.5">
          {[0, 1, 2].map((item) => (
            <div key={item} className="bl-skeleton h-8" />
          ))}
        </div>
      )}
      {data && data.changes.length === 0 && <div className="mt-3"><EmptyHint>工作区没有未提交的改动。</EmptyHint></div>}
      {data && data.changes.length > 0 && (
        <div className="mt-2 overflow-hidden rounded-[10px] border border-[color:var(--color-edge)]">
          {data.changes.map((change) => {
            const open = openFile === change.path;
            const { name, dir } = splitPath(change.path);
            return (
              <div key={change.path} className="border-t border-[color:var(--color-edge)] first:border-t-0">
                <button
                  type="button"
                  onClick={() => setOpenFile(open ? null : change.path)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors hover:bg-[color:var(--color-hover)]"
                >
                  <Badge tone={codeTone(change)}>{codeLabel(change)}</Badge>
                  <FileIcon path={change.path} size={13} />
                  <span className="min-w-0 shrink-0 truncate text-ui text-[color:var(--color-ink)]" title={change.path}>
                    {name}
                  </span>
                  {dir && (
                    <span className="min-w-0 flex-1 truncate font-mono text-meta text-[color:var(--color-faint)]">
                      {dir}
                    </span>
                  )}
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    <span className="font-mono text-micro tabular-nums text-[color:var(--color-success)]">
                      +{change.additions ?? "?"}
                    </span>
                    <span className="font-mono text-micro tabular-nums text-[color:var(--color-danger)]">
                      -{change.deletions ?? "?"}
                    </span>
                  </span>
                </button>
                {open && (
                  <div className="border-t border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-2">
                    {diff.loading && (
                      <p className="text-meta text-[color:var(--color-muted)]">读取 diff…</p>
                    )}
                    {diff.error && (
                      <p className="text-meta text-[color:var(--color-danger)]">{diff.error}</p>
                    )}
                    {!diff.loading && !diff.error && (
                      diff.data?.diff?.trim() ? (
                        <DiffText diff={diff.data.diff} maxHeight={320} />
                      ) : (
                        <p className="text-meta text-[color:var(--color-muted)]">
                          没有可展示的 diff（可能是二进制或未跟踪文件）。
                        </p>
                      )
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TerminalEntry({ entry }: { entry: TaskLogEntry }) {
  return (
    <div className="flex items-start gap-2 border-t border-[color:var(--color-edge)] px-2.5 py-1.5 first:border-t-0">
      <span
        className={cn(
          "mt-1.5 size-1.5 shrink-0 rounded-full",
          entry.status === "running" ? "animate-pulse bg-[color:var(--color-accent)]" : "bg-[color:var(--color-edge-2)]",
        )}
      />
      <span className="min-w-0 flex-1 break-words font-mono text-meta leading-5 text-[color:var(--color-muted)]">
        {entry.text || entry.item_type || entry.kind}
      </span>
      {entry.exit_code !== null && entry.exit_code !== undefined && (
        <Badge tone={entry.exit_code === 0 ? "green" : "red"}>exit {entry.exit_code}</Badge>
      )}
    </div>
  );
}

function TerminalPanel({
  project,
  taskId,
}: {
  project: ProjectEntry;
  taskId: string | null;
}) {
  const [stream, setStream] = useState<"exec" | "review">("exec");
  const { data, loading, error, refresh } = useTaskLogs(project, taskId, stream);
  const listRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [data?.entries.length, stream]);

  if (!taskId) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <EmptyHint>选择带 worktree 的工作区后，这里显示执行 / 复审会话的实时输出。</EmptyHint>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 p-3 pb-2">
        <div role="group" aria-label="日志流" className="flex items-center gap-0.5 rounded-full bg-[color:var(--color-panel-2)] p-0.5">
          {(["exec", "review"] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setStream(item)}
              aria-pressed={stream === item}
              className={cn(
                "relative rounded-full px-2.5 py-0.5 text-ui transition-colors",
                stream === item
                  ? "text-[color:var(--color-ink)]"
                  : "text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]",
              )}
            >
              {stream === item && (
                <motion.span
                  layoutId="terminal-stream-pill"
                  className="absolute inset-0 rounded-full bg-[color:var(--color-panel)] shadow-sm"
                  transition={reduce ? { duration: 0 } : { duration: 0.2, ease: "easeOut" }}
                  aria-hidden="true"
                />
              )}
              <span className="relative">{item === "exec" ? "执行" : "复审"}</span>
            </button>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate text-meta text-[color:var(--color-faint)]">
          {data?.attempt_no ? `第 ${data.attempt_no} 次` : ""}
          {data?.updated_at ? ` · ${formatTime(data.updated_at)}` : ""}
        </span>
        <button
          type="button"
          onClick={refresh}
          aria-label="刷新日志"
          className="shrink-0 rounded-[6px] px-1.5 py-0.5 text-meta text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          {loading ? "刷新中…" : "刷新"}
        </button>
      </div>
      {error && (
        <p className="mx-3 rounded-[10px] bg-[color:var(--color-danger-tint)] px-3 py-2 text-meta text-[color:var(--color-danger)]">
          {error}
        </p>
      )}
      <div ref={listRef} className="mx-3 mb-3 min-h-0 flex-1 overflow-y-auto rounded-[10px] border border-[color:var(--color-edge)] bg-[color:var(--color-code-bg)]">
        {data && !data.available ? (
          <p className="px-3 py-6 text-center text-meta text-[color:var(--color-muted)]">
            本轮还没有{stream === "exec" ? "执行" : "复审"}日志。
          </p>
        ) : data && data.entries.length === 0 ? (
          <p className="px-3 py-6 text-center text-meta text-[color:var(--color-muted)]">日志还是空的。</p>
        ) : (
          (data?.entries ?? []).map((entry, index) => (
            <TerminalEntry key={`${entry.id || entry.kind}:${index}`} entry={entry} />
          ))
        )}
      </div>
    </div>
  );
}

function NotesEditor({ storageKey }: { storageKey: string }) {
  const [text, setText] = useState(() => {
    try {
      return window.localStorage.getItem(storageKey) ?? "";
    } catch {
      return "";
    }
  });
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const update = (value: string) => {
    setText(value);
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      try {
        window.localStorage.setItem(storageKey, value);
        setSavedAt(new Date().toLocaleTimeString());
      } catch {
        // 隐私模式下不保存，但编辑不中断
      }
    }, 400);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 p-3 pb-2">
        <h3 className="text-ui font-medium text-[color:var(--color-ink)]">笔记</h3>
        <span className="min-w-0 flex-1 truncate text-meta text-[color:var(--color-faint)]">
          {savedAt ? `已保存 ${savedAt}` : "按工作区保存，自动保存"}
        </span>
        <button
          type="button"
          onClick={() => setPreview((value) => !value)}
          className="shrink-0 rounded-[6px] px-1.5 py-0.5 text-meta text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          {preview ? "编辑" : "预览"}
        </button>
      </div>
      {preview ? (
        <div className="mx-3 mb-3 min-h-0 flex-1 overflow-y-auto rounded-[10px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-3 text-ui leading-relaxed text-[color:var(--color-ink)]">
          {text.trim() ? <Markdown text={text} /> : <p className="text-[color:var(--color-muted)]">还没有笔记。</p>}
        </div>
      ) : (
        <textarea
          aria-label="工作区笔记"
          value={text}
          onChange={(event) => update(event.target.value)}
          placeholder="记录这个工作区的上下文、决策与待办…（Markdown）"
          className="mx-3 mb-3 min-h-0 flex-1 resize-none rounded-[10px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-3 font-mono text-ui leading-relaxed text-[color:var(--color-ink)] outline-none transition-colors placeholder:text-[color:var(--color-faint)] focus:border-[color:var(--color-accent)]/50"
        />
      )}
    </div>
  );
}

function NotesPanel({ project, target }: { project: ProjectEntry; target: string }) {
  const storageKey = `${NOTE_PREFIX}${project.path}|${target}`;
  return <NotesEditor key={storageKey} storageKey={storageKey} />;
}

export function readRightOpen(fallback = true): boolean {
  try {
    const value = window.localStorage.getItem(OPEN_STORAGE);
    if (value === "1") return true;
    if (value === "0") return false;
  } catch {
    // ignore
  }
  return fallback;
}

export function rememberRightOpen(open: boolean) {
  try {
    window.localStorage.setItem(OPEN_STORAGE, open ? "1" : "0");
  } catch {
    // ignore
  }
}

export function readRightWidth(): number {
  try {
    const value = Number(window.localStorage.getItem(WIDTH_STORAGE));
    if (Number.isFinite(value) && value > 0) return clampWidth(value);
  } catch {
    // ignore
  }
  return RIGHT_DEFAULT_WIDTH;
}

export function rememberRightWidth(width: number) {
  try {
    window.localStorage.setItem(WIDTH_STORAGE, String(clampWidth(width)));
  } catch {
    // ignore
  }
}

/**
 * 右侧上下文栏：Changes / Git / Terminal / 笔记四个只读面板。
 *
 * 工作区选择决定所有面板看到的内容：项目根目录或某张卡的 worktree。
 * 面板本身不写仓库；笔记按「项目 + 工作区」存 localStorage。
 */
export function RightSidebar({
  project,
  activeTaskId,
  width,
  onWidthChange,
  onToggle,
  resizable = true,
}: {
  project: ProjectEntry | null;
  activeTaskId: string | null;
  width: number;
  onWidthChange: (width: number) => void;
  onToggle?: () => void;
  resizable?: boolean;
}) {
  const [tab, setTab] = useState<TabKey>(storedTab);
  const [picked, setPicked] = useState<string | null>(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    rememberTab(tab);
  }, [tab]);

  const workspaces = useMemo(() => {
    if (!project) return [];
    return [
      { path: project.path, taskId: null as string | null },
      ...(project.tasks ?? [])
        .filter((task) => Boolean(task.worktree_path))
        .map((task) => ({ path: task.worktree_path as string, taskId: task.id })),
    ];
  }, [project]);

  const defaultPath = useMemo(() => {
    if (!project) return null;
    return (
      workspaces.find((item) => item.taskId === activeTaskId)?.path ?? project.path
    );
  }, [workspaces, activeTaskId, project]);

  // 选择记忆按项目隔离；失效（任务被清理）时回落到项目根目录或当前活跃任务。
  const storedPath = useMemo(() => {
    if (!project) return null;
    try {
      return window.localStorage.getItem(workspaceKey(project.path));
    } catch {
      return null;
    }
  }, [project?.path]);

  const target =
    [picked, storedPath].find(
      (candidate): candidate is string =>
        Boolean(candidate) && workspaces.some((item) => item.path === candidate),
    ) ?? defaultPath;

  const selectTarget = (path: string) => {
    setPicked(path);
    if (!project) return;
    try {
      window.localStorage.setItem(workspaceKey(project.path), path);
    } catch {
      // ignore
    }
  };

  const taskId = workspaces.find((item) => item.path === target)?.taskId ?? null;

  const startResize = (event: ReactMouseEvent) => {
    if (!resizable) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const move = (moveEvent: MouseEvent) => {
      onWidthChange(clampWidth(startWidth + (startX - moveEvent.clientX)));
    };
    const stop = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
  };

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 flex-col border-l border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
      {resizable && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧栏宽度"
          onMouseDown={startResize}
          className="absolute inset-y-0 left-0 z-10 w-1 cursor-col-resize hover:bg-[color:var(--color-accent)]/40"
        />
      )}

      {/* 顶栏只放图标：四个入口收拢在中间，右侧留出收起按钮。 */}
      <div className="relative flex h-11 shrink-0 items-center justify-center border-b border-[color:var(--color-edge)] px-9">
        <div
          role="tablist"
          aria-label="右侧面板"
          className="flex items-center justify-center gap-0.5 rounded-full bg-[color:var(--color-panel-2)] p-0.5"
        >
          {TABS.map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={item.label}
                title={item.label}
                onClick={() => setTab(item.key)}
                className={cn(
                  "relative grid size-7 place-items-center rounded-full transition-colors",
                  active
                    ? "text-[color:var(--color-ink)]"
                    : "text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="right-tab-pill"
                    className="absolute inset-0 rounded-full bg-[color:var(--color-panel)] shadow-sm"
                    transition={reduce ? { duration: 0 } : { duration: 0.2, ease: "easeOut" }}
                    aria-hidden="true"
                  />
                )}
                <item.Icon className="relative size-4" strokeWidth={2} aria-hidden="true" />
              </button>
            );
          })}
        </div>
        {onToggle && (
          <button
            type="button"
            onClick={onToggle}
            aria-label="收起右侧面板"
            title="收起右侧面板"
            className="absolute right-1.5 grid size-7 place-items-center rounded-[6px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
          >
            <PanelRightClose className="size-3.5" strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[color:var(--color-edge)] px-2">
        {project ? (
          <>
            <FolderIcon size={14} />
            <WorkspaceSelect project={project} target={target ?? project.path} onChange={selectTarget} />
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-meta text-[color:var(--color-faint)]">没有可展示的项目</span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {!project || !target ? (
          <div className="p-3">
            <EmptyHint>先选择一个项目，右侧面板才能读取工作区。</EmptyHint>
          </div>
        ) : tab === "changes" ? (
          <ChangesPanel project={project} target={target} />
        ) : tab === "git" ? (
          <GitPanel project={project} target={target} />
        ) : tab === "terminal" ? (
          <TerminalPanel project={project} taskId={taskId} />
        ) : (
          <NotesPanel project={project} target={target} />
        )}
      </div>
    </div>
  );
}
