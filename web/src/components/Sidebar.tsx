import { useEffect, useMemo, useState } from "react";

import type { ProjectEntry, Task } from "../lib/api";
import { cn } from "../lib/utils";
import { STATUS_META } from "./TaskCard";
import { Badge } from "./ui/badge";

/** 卡片排序：先看状态，再按最近更新倒序，异常与运行中排在前面。 */
const STATUS_RANK: Record<Task["status"], number> = {
  running: 0,
  review: 1,
  failed: 2,
  blocked: 3,
  ready: 4,
  done: 5,
  cancelled: 6,
};

/** 文件夹下方任务卡的分组：需要注意 / 运行中 / 已完成，其余状态兜底。 */
const TASK_GROUPS: { key: string; label: string; match: (status: Task["status"]) => boolean }[] = [
  { key: "attention", label: "需要注意", match: (status) => status === "failed" || status === "blocked" },
  { key: "running", label: "运行中", match: (status) => status === "running" || status === "review" },
  { key: "done", label: "已完成", match: (status) => status === "done" },
  { key: "other", label: "其他", match: (status) => status === "ready" || status === "cancelled" },
];

/** 文件夹图标层叠顺序：异常最外层，其次是运行中、复审中，最后是已完成等。 */
const STACK_PRIORITY: Record<Task["status"], number> = {
  failed: 0,
  blocked: 1,
  running: 2,
  review: 3,
  done: 4,
  ready: 5,
  cancelled: 6,
};

function sortTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((left, right) => {
    const byStatus = STATUS_RANK[left.status] - STATUS_RANK[right.status];
    if (byStatus !== 0) return byStatus;
    return (right.updated_at ?? "").localeCompare(left.updated_at ?? "");
  });
}

/**
 * 侧栏（268px）：以项目仓库为文件夹，文件夹下面是任务卡片。
 *
 * 默认先列已经建了 worktree 的任务；同一项目里还没建 worktree 的卡收在
 * 「其他任务」里，点开才显示。任务卡片本身打开详情，右侧文件夹按钮打开
 * 该 worktree 的调度会话。
 */
export function Sidebar({
  projects,
  activePath,
  activeTaskId,
  onSelectProject,
  onOpenWorkspace,
  onOpenTask,
  onAddHint,
  onAddWorkspace,
  onAddTask,
}: {
  projects: ProjectEntry[];
  activePath?: string | null;
  activeTaskId: string | null;
  onSelectProject?: (path: string) => void;
  onOpenWorkspace: (project: ProjectEntry, task: Task) => void;
  onOpenTask: (project: ProjectEntry, taskId: string) => void;
  onAddHint: () => void;
  /** 有值时顶栏加号直接打开「添加工作区」弹窗，不再只提示命令。 */
  onAddWorkspace?: () => void;
  onAddTask?: (project: ProjectEntry) => void;
}) {
  const [query, setQuery] = useState("");
  // 项目文件夹默认展开；用户收起后记住选择。
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  // 「其他任务」（没有 worktree 的卡）默认收起；搜索时强制展开。
  const [showOthers, setShowOthers] = useState<Record<string, boolean>>({});
  const [menuPath, setMenuPath] = useState<string | null>(null);

  // 文件夹菜单：点空白或 Esc 收起。
  useEffect(() => {
    if (!menuPath) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-folder-menu]")) return;
      setMenuPath(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuPath(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuPath]);

  const toggleProject = (path: string) => {
    setCollapsedProjects((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const needle = query.trim().toLowerCase();
  const searching = needle.length > 0;

  const visibleProjects = useMemo(() => {
    if (!searching) return projects;
    return projects.filter((project) => {
      const team = `${project.name} ${project.path}`.toLowerCase();
      if (team.includes(needle)) return true;
      return project.tasks.some((task) => taskText(project, task).includes(needle));
    });
  }, [projects, needle, searching]);

  const allCollapsed =
    visibleProjects.length > 0 && visibleProjects.every((project) => collapsedProjects[project.path]);

  const toggleAll = () => {
    if (allCollapsed) {
      setCollapsedProjects({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const project of visibleProjects) next[project.path] = true;
    setCollapsedProjects(next);
  };

  return (
    <aside className="flex h-full w-[268px] shrink-0 flex-col bg-[color:var(--color-panel-2)]">
      <div className="flex items-center justify-between px-4 pb-1 pt-4">
        <span className="text-lg font-semibold tracking-tight text-[color:var(--color-ink)]">BitLink</span>
        <button
          type="button"
          onClick={() => (onAddWorkspace ?? onAddHint)()}
          title="添加工作区"
          aria-label="添加工作区"
          className="grid size-7 place-items-center rounded-full text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>

      <div className="flex items-center justify-between px-4 pb-1.5 pt-2">
        <span className="text-meta font-medium text-[color:var(--color-faint)]">工作区</span>
        <button
          type="button"
          onClick={toggleAll}
          aria-label={allCollapsed ? "展开全部工作区" : "收起全部工作区"}
          title={allCollapsed ? "展开全部" : "收起全部"}
          className="grid size-6 place-items-center rounded-[6px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m12 3 9 5-9 5-9-5 9-5Z" />
            <path d="m3 13 9 5 9-5" />
          </svg>
        </button>
      </div>

      <div className="px-3 pb-2">
        <input
          aria-label="搜索工作区"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索任务或项目…"
          className="h-7 w-full rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 text-ui text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)] focus:border-[color:var(--color-accent)]/50"
        />
      </div>

      <div className="bl-no-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {projects.length === 0 ? (
          <div className="mx-1 mt-1 rounded-[8px] border border-dashed border-[color:var(--color-edge)] px-3 py-4 text-center">
            <p className="text-ui font-medium text-[color:var(--color-ink)]">还没有项目</p>
            <p className="mt-1 text-meta leading-5 text-[color:var(--color-muted)]">
              在目标仓库运行 bitlink init 后，项目会出现在这里。
            </p>
          </div>
        ) : visibleProjects.length === 0 ? (
          <p className="px-2 py-3 text-center text-meta text-[color:var(--color-faint)]">没有匹配的任务</p>
        ) : (
          <div className="space-y-1.5">
            {visibleProjects.map((project) => {
              const isCollapsed = !searching && Boolean(collapsedProjects[project.path]);
              const tasks = project.tasks.filter((task) =>
                searching ? projectHit(project, needle) || taskText(project, task).includes(needle) : true,
              );
              const worktreeTasks = sortTasks(tasks.filter((task) => task.worktree_path));
              const otherTasks = sortTasks(tasks.filter((task) => !task.worktree_path));
              const othersOpen = searching || Boolean(showOthers[project.path]);
              return (
                <section key={project.path} data-testid={`ws-project-${project.path}`}>
                  <div className="relative">
                    <div
                      className={cn(
                        "group/folder relative flex items-center gap-2 rounded-[8px] px-2 py-2 transition-colors hover:bg-[color:var(--color-hover)]",
                        project.path === activePath && "bg-[color:var(--color-hover)]",
                      )}
                    >
                      {project.path === activePath && (
                        <span
                          aria-hidden
                          className="absolute left-0 top-1/2 h-4 w-1 -translate-y-1/2 rounded-full bg-[color:var(--color-accent)]"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          // 顶栏不再放项目切换：点文件夹选中该项目，再点当前项目才收起/展开。
                          if (project.path !== activePath) {
                            onSelectProject?.(project.path);
                            setCollapsedProjects((prev) => ({ ...prev, [project.path]: false }));
                          } else {
                            toggleProject(project.path);
                          }
                        }}
                        aria-expanded={!isCollapsed}
                        title={project.path}
                        className="flex min-w-0 shrink items-center gap-2 text-left"
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden
                          className="shrink-0 text-[color:var(--color-muted)] opacity-80"
                        >
                          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                        </svg>
                        <span className="min-w-0 truncate text-ui font-medium text-[color:var(--color-ink)]">
                          {project.name}
                        </span>
                      </button>

                      {/* 弹性留白：悬浮时收窄，状态图标随之滑到标题旁边 */}
                      <span
                        aria-hidden
                        className="min-w-0 flex-1 transition-[flex-grow] duration-200 ease-out group-hover/folder:grow-0 group-focus-within/folder:grow-0"
                      />
                      <span className="flex shrink-0 items-center gap-1.5">
                        <FolderStatusIcons tasks={worktreeTasks} size={18} />
                        <Badge
                          tone="neutral"
                          className="max-w-[48px] overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-200 ease-out group-hover/folder:max-w-0 group-hover/folder:opacity-0 group-focus-within/folder:max-w-0 group-focus-within/folder:opacity-0"
                        >
                          {worktreeTasks.length}/{project.tasks.length}
                        </Badge>
                      </span>

                      {/* 悬浮时撑开的中间留白：把操作按钮顶到行最右侧 */}
                      <span
                        aria-hidden
                        className="min-w-0 grow-0 transition-[flex-grow] duration-200 ease-out group-hover/folder:grow group-focus-within/folder:grow"
                      />

                      {/* 操作按钮：宽度从 0 展开，和状态图标左移同步衔接 */}
                      <span className="flex w-0 shrink-0 items-center gap-0.5 overflow-hidden opacity-0 transition-[width,opacity] duration-200 ease-out group-hover/folder:w-16 group-hover/folder:opacity-100 group-focus-within/folder:w-16 group-focus-within/folder:opacity-100">
                        <button
                          type="button"
                          onClick={() =>
                            setMenuPath((prev) => (prev === project.path ? null : project.path))
                          }
                          aria-label={`${project.name} 菜单`}
                          aria-expanded={menuPath === project.path}
                          aria-haspopup="menu"
                          title="更多操作"
                          className="grid size-5 place-items-center rounded-[4px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-panel)] hover:text-[color:var(--color-ink)]"
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                            <circle cx="5" cy="12" r="1.6" />
                            <circle cx="12" cy="12" r="1.6" />
                            <circle cx="19" cy="12" r="1.6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          onClick={() => onAddTask?.(project)}
                          aria-label={`在 ${project.name} 新建任务`}
                          title="新建任务"
                          className="grid size-5 place-items-center rounded-[4px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-panel)] hover:text-[color:var(--color-ink)]"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                            <circle cx="12" cy="12" r="8.5" />
                            <path d="M12 8.5v7M8.5 12h7" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleProject(project.path)}
                          aria-label={isCollapsed ? `展开 ${project.name}` : `收起 ${project.name}`}
                          title={isCollapsed ? "展开" : "收起"}
                          className="grid size-5 place-items-center rounded-[4px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-panel)] hover:text-[color:var(--color-ink)]"
                        >
                          <svg
                            width="10"
                            height="10"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden
                            className={cn("transition-transform", !isCollapsed && "rotate-90")}
                          >
                            <path d="m9 6 6 6-6 6" />
                          </svg>
                        </button>
                      </span>
                    </div>

                    {menuPath === project.path && (
                      <div
                        role="menu"
                        aria-label={`${project.name} 的项目菜单`}
                        data-folder-menu
                        className="bl-popover bl-fade-in absolute right-1 top-[calc(100%-4px)] z-30 w-[132px] py-1"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onAddTask?.(project);
                            setMenuPath(null);
                          }}
                          className="flex w-full items-center px-2.5 py-1.5 text-left text-ui text-[color:var(--color-ink)] transition-colors hover:bg-[color:var(--color-hover)]"
                        >
                          新建任务
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            toggleProject(project.path);
                            setMenuPath(null);
                          }}
                          className="flex w-full items-center px-2.5 py-1.5 text-left text-ui text-[color:var(--color-ink)] transition-colors hover:bg-[color:var(--color-hover)]"
                        >
                          {isCollapsed ? "展开文件夹" : "收起文件夹"}
                        </button>
                      </div>
                    )}
                  </div>

                  {!isCollapsed && (
                    <div className="bl-row bl-row-in">
                      <div className="bl-row-inner">
                        <div className="mt-0.5 ml-3 space-y-1 border-l border-[color:var(--color-edge)] pl-2.5">
                      {worktreeTasks.length === 0 ? (
                        <p className="px-2 py-1 text-meta text-[color:var(--color-faint)]">
                          {project.tasks.length === 0 ? "还没有任务卡" : "还没有工作区（未建 worktree）"}
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {TASK_GROUPS.map((group) => {
                            const items = worktreeTasks.filter((task) => group.match(task.status));
                            if (items.length === 0) return null;
                            return (
                              <section key={group.key} data-testid={`task-group-${group.key}`}>
                                <div className="flex items-center gap-1.5 px-1.5 pb-0.5">
                                  <span className="text-meta font-medium text-[color:var(--color-muted)]">
                                    {group.label}
                                  </span>
                                  <Badge tone="neutral" size="sm">{items.length}</Badge>
                                </div>
                                <ul className="space-y-1">
                                  {items.map((task) => (
                                    <TaskCardItem
                                      key={task.id}
                                      project={project}
                                      task={task}
                                      active={task.id === activeTaskId}
                                      onOpenTask={onOpenTask}
                                      onOpenWorkspace={onOpenWorkspace}
                                    />
                                  ))}
                                </ul>
                              </section>
                            );
                          })}
                        </div>
                      )}

                      {otherTasks.length > 0 && (
                        <div>
                          <button
                            type="button"
                            onClick={() =>
                              setShowOthers((prev) => ({ ...prev, [project.path]: !prev[project.path] }))
                            }
                            aria-expanded={othersOpen}
                            className="flex w-full items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-left text-meta text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-muted)]"
                          >
                            <svg
                              width="10"
                              height="10"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden
                              className={cn("transition-transform", othersOpen && "rotate-90")}
                            >
                              <path d="m9 6 6 6-6 6" />
                            </svg>
                            <span className="min-w-0 flex-1 truncate">其他任务</span>
                            <Badge tone="neutral" size="sm">{otherTasks.length}</Badge>
                          </button>
                          {othersOpen && (
                            <ul className="mt-1 space-y-1">
                              {otherTasks.map((task) => (
                                <TaskCardItem
                                  key={task.id}
                                  project={project}
                                  task={task}
                                  active={task.id === activeTaskId}
                                  onOpenTask={onOpenTask}
                                  onOpenWorkspace={onOpenWorkspace}
                                />
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                        </div>
                      </div>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      <div className="border-t border-[color:var(--color-edge)] px-4 py-3">
        <p className="text-meta leading-5 text-[color:var(--color-faint)]">
          文件夹是项目；点任务卡看详情，有 worktree 的卡可打开调度会话。
        </p>
      </div>
    </aside>
  );
}

function projectHit(project: ProjectEntry, needle: string): boolean {
  return `${project.name} ${project.path}`.toLowerCase().includes(needle);
}

function taskText(project: ProjectEntry, task: Task): string {
  return `${project.name} ${task.title} ${task.branch ?? ""} ${task.worktree_path ?? ""}`.toLowerCase();
}

function TaskCardItem({
  project,
  task,
  active,
  onOpenTask,
  onOpenWorkspace,
}: {
  project: ProjectEntry;
  task: Task;
  active: boolean;
  onOpenTask: (project: ProjectEntry, taskId: string) => void;
  onOpenWorkspace: (project: ProjectEntry, task: Task) => void;
}) {
  const meta = STATUS_META[task.status];
  return (
    <li>
      <div
        className={cn(
          "group relative flex items-center gap-2 rounded-[10px] border px-2 py-2 transition-colors",
          active
            ? "border-[color:var(--color-accent)]/50 bg-[color:var(--color-hover)]"
            : "border-[color:var(--color-edge)] bg-[color:var(--color-panel)] hover:bg-[color:var(--color-hover)]",
        )}
      >
        {active && (
          <span
            aria-hidden
            className="absolute left-0 top-1/2 h-4 w-1 -translate-y-1/2 rounded-full bg-[color:var(--color-accent)]"
          />
        )}
        {/* 左侧任务图标 */}
        <span className="shrink-0 text-[color:var(--color-muted)]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="4" y="4" width="16" height="16" rx="2.5" />
            <path d="M8 9h8M8 13h5" />
          </svg>
        </span>
        <button
          type="button"
          onClick={() => onOpenTask(project, task.id)}
          aria-label={`打开任务 ${task.title}`}
          title={task.title}
          className="min-w-0 flex-1 text-left"
        >
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-ui font-medium text-[color:var(--color-ink)]">
              {task.title}
            </span>
            {active && <span className="size-1.5 shrink-0 rounded-full bg-[color:var(--color-accent)]" aria-label="当前工作区" />}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
            {task.worktree_path ? (
              task.branch ? (
                <span className="min-w-0 truncate font-mono text-meta text-[color:var(--color-faint)]" title={task.branch}>
                  {task.branch}
                </span>
              ) : (
                <span className="truncate text-meta text-[color:var(--color-faint)]">worktree</span>
              )
            ) : (
              <span className="truncate text-meta text-[color:var(--color-faint)]">未建工作区</span>
            )}
          </span>
        </button>
        {task.worktree_path && (
          <button
            type="button"
            onClick={() => onOpenWorkspace(project, task)}
            aria-label={`打开 ${task.title} 的工作区会话`}
            title="打开工作区会话"
            className="grid size-6 shrink-0 place-items-center rounded-[4px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-panel)] hover:text-[color:var(--color-ink)]"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
          </button>
        )}
        {/* 最右侧：运行 / 流程状态图标 */}
        <span
          role="img"
          aria-label={`状态：${meta.label}`}
          title={meta.label}
          className="shrink-0"
        >
          <StatusIcon status={task.status} />
        </span>
      </div>
    </li>
  );
}

const STATUS_COLOR: Record<Task["status"], string> = {
  running: "text-[color:var(--color-accent)]",
  review: "text-[color:var(--color-info)]",
  failed: "text-[color:var(--color-danger)]",
  blocked: "text-[color:var(--color-warning)]",
  done: "text-[color:var(--color-success)]",
  ready: "text-[color:var(--color-faint)]",
  cancelled: "text-[color:var(--color-faint)]",
};

/**
 * 文件夹状态图标：按任务数量层叠显示（最多 3 个，异常优先，其余 +N）。
 * 已完成、待派发等状态也参与层叠，避免多个任务只剩一个图标。
 */
function FolderStatusIcons({ tasks, size = 18 }: { tasks: Task[]; size?: number }) {
  const sorted = [...tasks].sort(
    (left, right) => STACK_PRIORITY[left.status] - STACK_PRIORITY[right.status],
  );
  const shown = sorted.slice(0, 3);
  const more = sorted.length - shown.length;
  // 同一状态合并成一个标签，多于 1 个时带数量
  const counts = new Map<Task["status"], number>();
  for (const task of sorted) counts.set(task.status, (counts.get(task.status) ?? 0) + 1);
  const parts = [...counts.entries()].map(([status, count]) =>
    count > 1 ? `${STATUS_META[status].label} ${count}` : STATUS_META[status].label,
  );
  const label = parts.length === 0 ? "空闲" : parts.join("、");

  return (
    <span
      role="img"
      aria-label={`文件夹状态：${label}`}
      title={`文件夹状态：${label}`}
      className="flex shrink-0 items-center"
    >
      {shown.length === 0 ? (
        <StatusIcon status="ready" size={size} />
      ) : (
        shown.map((task, index) => (
          <span
            key={task.id}
            className={cn(
              "flex rounded-full bg-[color:var(--color-panel-2)] shadow-[0_0_0_2px_var(--color-panel-2)]",
              index > 0 && "-ml-1.5",
            )}
          >
            <StatusIcon status={task.status} size={size} />
          </span>
        ))
      )}
      {more > 0 && (
        <span className="ml-1 rounded-full border border-[color:var(--color-edge)] px-1 text-micro leading-4 text-[color:var(--color-faint)]">
          +{more}
        </span>
      )}
    </span>
  );
}

/** 混合风格：运行 / 复审用圆环，失败、卡住、完成用实心徽章。 */
function StatusIcon({ status, size = 18 }: { status: Task["status"]; size?: number }) {
  const solid = status === "failed" || status === "blocked" || status === "done";
  const idle = !solid && status !== "running" && status !== "review";
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden className={cn("shrink-0", STATUS_COLOR[status])}>
      {solid ? (
        <>
          <circle cx="10" cy="10" r="8" fill="currentColor" />
          {status === "done" ? (
            <path
              d="m6.4 10.4 2.3 2.2 4.9-5"
              fill="none"
              stroke="var(--color-panel-2)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : status === "failed" ? (
            <>
              <path d="M10 5.8v5" stroke="var(--color-panel-2)" strokeWidth="2" strokeLinecap="round" />
              <circle cx="10" cy="14" r="1.2" fill="var(--color-panel-2)" />
            </>
          ) : (
            <path d="M8 6.4v7.2M12 6.4v7.2" stroke="var(--color-panel-2)" strokeWidth="2" strokeLinecap="round" />
          )}
        </>
      ) : idle ? (
        <>
          <circle
            cx="10"
            cy="10"
            r="7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeDasharray="2.6 3.2"
            strokeLinecap="round"
          />
          <circle cx="10" cy="10" r="1.5" fill="currentColor" />
        </>
      ) : (
        <>
          <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
          {status === "running" ? (
            <>
              <circle
                cx="10"
                cy="10"
                r="7"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeDasharray="30 14"
                transform="rotate(-90 10 10)"
              />
              <circle cx="10" cy="10" r="2" fill="currentColor" />
            </>
          ) : (
            <>
              <path
                d="M5.9 10c1.1-1.7 2.5-2.6 4.1-2.6s3 .9 4.1 2.6c-1.1 1.7-2.5 2.6-4.1 2.6S7 11.7 5.9 10Z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <circle cx="10" cy="10" r="1.2" fill="currentColor" />
            </>
          )}
        </>
      )}
    </svg>
  );
}
