import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";

import type { ProjectEntry, SessionRecent, Task } from "../lib/api";
import {
  WORKSPACE_GROUPS,
  buildWorkspaces,
  childSessions,
  groupWorkspaces,
  type WorkspaceBucket,
} from "../lib/workspaces";
import { formatPhase, formatRelativeTime } from "../lib/utils";
import { STATUS_META } from "./TaskCard";
import { Badge } from "./ui/badge";

// 看板从左到右：运行中 → 空闲 → 异常；分组定义与侧栏共用。
const COLUMNS = (["running", "idle", "attention"] as WorkspaceBucket[])
  .map((key) => WORKSPACE_GROUPS.find((group) => group.key === key)!);

/** 任务状态维度：与卡片上的状态徽标一一对应（7 种）。 */
const STATUS_ORDER: Task["status"][] = [
  "ready",
  "running",
  "review",
  "failed",
  "blocked",
  "done",
  "cancelled",
];

type GroupMode = "flow" | "status";
const GROUP_STORAGE_KEY = "bitlink.board.group";

function readGroupMode(): GroupMode {
  try {
    return window.localStorage.getItem(GROUP_STORAGE_KEY) === "status" ? "status" : "flow";
  } catch {
    return "flow";
  }
}

function rememberGroupMode(mode: GroupMode) {
  try {
    window.localStorage.setItem(GROUP_STORAGE_KEY, mode);
  } catch {
    /* 隐私模式忽略 */
  }
}

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z" />
    </svg>
  );
}

function dotClass(key: string): string {
  if (key === "running" || key === "review") return "bl-dot-running";
  if (key === "attention" || key === "failed" || key === "blocked") return "bl-dot-error";
  if (key === "idle" || key === "done") return "bl-dot-ready";
  return "size-2 rounded-full bg-[color:var(--color-faint)]";
}

/**
 * 对话模块的工作区看板：每个工作区是一张任务的 worktree。
 *
 * 按任务状态分到「运行中 / 空闲 / 异常」；点工作区文件夹打开该 worktree
 * 的调度会话，点子会话打开对应任务的执行记录。没有 worktree 的任务不在这里出现。
 */
export function WorkspaceBoard({
  projects,
  activeTaskId,
  recent,
  onOpenWorkspace,
  onOpenTask,
}: {
  projects: ProjectEntry[];
  activeTaskId: string | null;
  recent: SessionRecent[];
  onOpenWorkspace: (project: ProjectEntry, task: Task) => void;
  onOpenTask: (project: ProjectEntry, taskId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<GroupMode>(readGroupMode);
  const reduce = useReducedMotion();
  const workspaces = useMemo(() => buildWorkspaces(projects), [projects]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return workspaces;
    return workspaces.filter((item) =>
      `${item.task.title} ${item.path} ${item.project.name} ${item.project.path}`
        .toLowerCase()
        .includes(needle),
    );
  }, [workspaces, query]);

  const grouped = useMemo(() => groupWorkspaces(filtered), [filtered]);

  // 两种维度共用同一套列渲染：流程（3 组）或任务状态（7 种）。
  const columns = useMemo(() => {
    if (mode === "flow") {
      return COLUMNS.map((column) => ({
        key: column.key as string,
        label: column.label,
        hint: column.hint,
        dot: column.dot,
        items: grouped[column.key],
      }));
    }
    return STATUS_ORDER.map((status) => ({
      key: status,
      label: STATUS_META[status].label,
      hint: "",
      dot: STATUS_META[status].dot,
      items: filtered.filter((item) => item.task.status === status),
    }));
  }, [mode, grouped, filtered]);

  const changeMode = (next: GroupMode) => {
    setMode(next);
    rememberGroupMode(next);
  };

  return (
    <div className="bl-no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-[color:var(--color-ink)]">工作区</h1>
          <p className="mt-0.5 text-ui text-[color:var(--color-muted)]">
            每个工作区是一张任务的 worktree；点文件夹打开该 worktree 的调度会话，点子会话打开任务执行记录。
          </p>
        </div>
        <input
          aria-label="搜索工作区"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索任务、worktree 或项目…"
          className="ml-auto h-7 w-[220px] max-w-full rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 text-ui text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)] focus:border-[color:var(--color-accent)]/50"
        />
        <div
          role="group"
          aria-label="看板分组方式"
          className="flex items-center gap-0.5 rounded-[8px] border border-[color:var(--color-edge)] p-0.5"
        >
          {([
            ["flow", "流程", "按流程状态：运行中 / 空闲 / 异常"],
            ["status", "任务", "按任务状态：待派发 / 执行中 / 复审中 / 失败 / 卡住 / 已完成 / 已取消"],
          ] as const).map(([key, label, hint]) => (
            <button
              key={key}
              type="button"
              onClick={() => changeMode(key)}
              aria-pressed={mode === key}
              title={hint}
              className={[
                "rounded-[6px] px-2 py-[3px] text-meta transition-colors",
                mode === key
                  ? "bg-[color:var(--color-hover)] font-medium text-[color:var(--color-ink)]"
                  : "text-[color:var(--color-faint)] hover:text-[color:var(--color-muted)]",
              ].join(" ")}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-meta tabular-nums text-[color:var(--color-faint)]">
          {filtered.length} 个
        </span>
      </div>

      {workspaces.length === 0 ? (
        <div className="mt-3 grid flex-1 place-items-center rounded-[12px] border border-dashed border-[color:var(--color-edge)] px-4 py-10 text-center">
          <div>
            <p className="text-ui font-medium text-[color:var(--color-ink)]">还没有任务 worktree</p>
            <p className="mt-1 text-ui text-[color:var(--color-muted)]">
              任务进入准备阶段、创建 worktree 后，这里会出现对应工作区。
            </p>
          </div>
        </div>
      ) : (
        <div
          className={
            mode === "flow"
              ? "mt-3 grid gap-3 md:min-h-0 md:flex-1 md:grid-cols-3"
              : "mt-3 flex min-h-0 flex-1 gap-3 overflow-x-auto pb-1"
          }
        >
          {columns.map((column) => {
            const items = column.items;
            return (
              <section
                key={column.key}
                data-testid={`ws-col-${column.key}`}
                className={[
                  "flex min-w-0 flex-col rounded-[12px] bg-[color:var(--color-panel-2)] p-2 md:min-h-0",
                  mode === "status" ? "w-[240px] shrink-0" : "",
                ].join(" ")}
              >
                <header className="flex items-start gap-2 px-1 py-0.5">
                  <span className={`mt-1.5 shrink-0 ${dotClass(column.key)}`} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-ui font-medium text-[color:var(--color-ink)]">
                        {column.label}
                      </span>
                      <Badge tone="neutral" size="sm">{items.length}</Badge>
                    </div>
                    {column.hint && (
                      <p className="text-meta text-[color:var(--color-faint)]">{column.hint}</p>
                    )}
                  </div>
                </header>

                <div className="mt-1.5 space-y-2 px-0.5 pb-1 md:min-h-0 md:flex-1 md:overflow-y-auto">
                  {items.length === 0 ? (
                    <p className="rounded-[8px] border border-dashed border-[color:var(--color-edge)] px-2 py-5 text-center text-ui text-[color:var(--color-faint)]">
                      {query ? "没有匹配的工作区" : "这一组暂时为空"}
                    </p>
                  ) : (
                    items.map(({ project, task, path }) => {
                      const sessions = childSessions(project.path, task.id, recent);
                      const active = task.id === activeTaskId;
                      const meta = STATUS_META[task.status];
                      const commit = task.commit_sha ? task.commit_sha.slice(0, 8) : "";
                      return (
                        <motion.article
                          key={`${project.path}:${task.id}`}
                          initial={reduce ? false : { opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                          className={[
                            "bl-card min-w-0 overflow-hidden",
                            active ? "ring-1 ring-[color:var(--color-accent)]/40" : "",
                          ].join(" ")}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenWorkspace(project, task)}
                            className="w-full min-w-0 rounded-t-[12px] px-2.5 py-2 text-left transition-colors hover:bg-[color:var(--color-hover)]"
                          >
                            <div className="flex items-start gap-2">
                              <span className="mt-0.5 shrink-0 text-[color:var(--color-muted)]">
                                <FolderIcon />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="line-clamp-2 text-title font-medium leading-5 text-[color:var(--color-ink)]">
                                  {task.title}
                                </div>
                                <div className="mt-0.5 truncate text-meta text-[color:var(--color-faint)]" title={path}>
                                  {path}
                                </div>
                              </div>
                              <span className="shrink-0 text-meta text-[color:var(--color-faint)]">
                                打开会话 →
                              </span>
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-1">
                              <Badge tone={meta.tone}>{meta.label}</Badge>
                              <Badge tone="neutral">{task.attempt_count}/{task.max_attempts} 次</Badge>
                              {task.priority ? <Badge tone="violet">P{task.priority}</Badge> : null}
                              <span className="truncate text-meta text-[color:var(--color-faint)]" title={project.name}>
                                {project.name}
                              </span>
                              {task.branch && (
                                <span className="truncate text-meta text-[color:var(--color-faint)]" title={task.branch}>
                                  {task.branch}
                                </span>
                              )}
                              {commit && <span className="text-meta text-[color:var(--color-faint)]">@{commit}</span>}
                            </div>
                          </button>

                          <div className="border-t border-[color:var(--color-edge)] px-2.5 py-2">
                            <div className="flex items-center justify-between text-meta text-[color:var(--color-faint)]">
                              <span>子会话</span>
                              <span className="tabular-nums">{sessions.length}</span>
                            </div>
                            {sessions.length === 0 ? (
                              <p className="mt-1 text-meta text-[color:var(--color-faint)]">
                                还没有子会话
                              </p>
                            ) : (
                              <ul className="mt-1 min-w-0 space-y-0.5">
                                {sessions.slice(0, 4).map((session) => (
                                  <li key={session.id} className="min-w-0">
                                    <button
                                      type="button"
                                      onClick={() => onOpenTask(project, task.id)}
                                      className="w-full min-w-0 rounded-[8px] px-1.5 py-1 text-left transition-colors hover:bg-[color:var(--color-hover)]"
                                    >
                                      <div className="flex items-center gap-1.5">
                                        <span className={`size-1.5 shrink-0 rounded-full ${dotClass(session.status)}`} />
                                        <span className="min-w-0 flex-1 truncate text-ui text-[color:var(--color-ink)]">
                                          {formatPhase(session.phase)}
                                        </span>
                                        <Badge tone={session.kind === "review" ? "violet" : "neutral"}>
                                          {session.kind === "review" ? "复审" : "执行"}
                                        </Badge>
                                      </div>
                                      <div className="mt-0.5 flex items-center gap-2 pl-3 text-meta text-[color:var(--color-faint)]">
                                        <span>{STATUS_META[session.status].label}</span>
                                        <span>第 {session.attemptNo} 次</span>
                                        {session.at && <span>{formatRelativeTime(session.at)}</span>}
                                        <code className="truncate">{session.id.slice(0, 8)}</code>
                                      </div>
                                    </button>
                                  </li>
                                ))}
                                {sessions.length > 4 && (
                                  <li className="px-1.5 pt-0.5 text-meta text-[color:var(--color-faint)]">
                                    还有 {sessions.length - 4} 个会话
                                  </li>
                                )}
                              </ul>
                            )}
                          </div>
                        </motion.article>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
