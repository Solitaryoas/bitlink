import type { ProjectEntry } from "../lib/api";
import { cn } from "../lib/utils";
import { STATUS_META } from "./TaskCard";
import { Badge } from "./ui/badge";

/**
 * 仓库页：列出本机已初始化的 BitLink 项目，选中后展开它的 worktree。
 *
 * 数据全部来自看板快照，不额外跑 git：仓库路径、数据目录、任务状态都有，
 * worktree 则是每张卡执行时落下的路径。
 */
export function ReposPage({
  projects,
  activePath,
  onSelect,
}: {
  projects: ProjectEntry[];
  activePath: string | null;
  onSelect: (path: string) => void;
}) {
  if (projects.length === 0) {
    return (
      <div className="grid flex-1 place-items-center px-4 text-center text-[13px] text-[color:var(--color-muted)]">
        还没有初始化任何仓库。在目标仓库运行 <code className="bl-inline-code">bitlink init</code> 后刷新。
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <div className="min-w-0">
        <h1 className="text-[15px] font-semibold text-[color:var(--color-ink)]">仓库</h1>
        <p className="mt-0.5 text-[12px] text-[color:var(--color-muted)]">
          本机已初始化的 BitLink 项目。选中一个仓库查看它的 worktree 与数据目录。
        </p>
      </div>

      <ul className="mt-3 max-w-[880px] space-y-2">
        {projects.map((project) => {
          const active = project.path === activePath;
          const worktrees = project.tasks.filter((task) => task.worktree_path);
          const running = project.tasks.filter(
            (task) => task.status === "running" || task.status === "review",
          ).length;
          const done = project.tasks.filter((task) => task.status === "done").length;
          return (
            <li key={project.path}>
              <button
                type="button"
                onClick={() => onSelect(project.path)}
                aria-pressed={active}
                className={cn(
                  "w-full rounded-[12px] border px-3.5 py-3 text-left transition-colors",
                  active
                    ? "border-[color:var(--color-accent)]/50 bg-[color:var(--color-panel)]"
                    : "border-[color:var(--color-edge)] bg-[color:var(--color-panel)] hover:bg-[color:var(--color-hover)]",
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">
                    {project.name}
                  </span>
                  {active && <Badge tone="accent">当前</Badge>}
                  <span className="ml-auto flex items-center gap-1.5">
                    <Badge tone="neutral">{project.tasks.length} 张卡</Badge>
                    {running > 0 && <Badge tone="accent">进行中 {running}</Badge>}
                    {done > 0 && <Badge tone="green">完成 {done}</Badge>}
                  </span>
                </div>
                <div className="mt-1 break-all font-mono text-[12px] text-[color:var(--color-muted)]">
                  {project.path}
                </div>
                <div className="mt-0.5 break-all font-mono text-[11px] text-[color:var(--color-faint)]">
                  数据目录 {project.data_dir}
                </div>
                {project.error && (
                  <div className="mt-1 text-[12px] text-rose-600 dark:text-rose-300">{project.error}</div>
                )}
              </button>

              {active && (
                <div className="mt-1.5 rounded-[10px] border border-[color:var(--color-edge)] px-3 py-2">
                  <div className="flex items-center gap-2 text-[12px] text-[color:var(--color-muted)]">
                    <span>worktree</span>
                    <span className="tabular-nums text-[color:var(--color-faint)]">{worktrees.length}</span>
                  </div>
                  {worktrees.length === 0 ? (
                    <p className="mt-1 text-[12px] text-[color:var(--color-faint)]">
                      还没有 worktree；任务开始执行时会自动创建。
                    </p>
                  ) : (
                    <ul className="mt-1.5 space-y-1.5">
                      {worktrees.map((task) => (
                        <li key={task.id} className="flex min-w-0 items-center gap-2">
                          <span className="size-1.5 shrink-0 rounded-full bg-[color:var(--color-accent)]" />
                          <span className="min-w-0 flex-1 truncate text-[12px] text-[color:var(--color-ink)]" title={task.title}>
                            {task.title}
                          </span>
                          {task.branch && (
                            <span className="hidden shrink-0 font-mono text-[11px] text-[color:var(--color-faint)] sm:inline">
                              {task.branch}
                            </span>
                          )}
                          <Badge tone={STATUS_META[task.status].tone}>{STATUS_META[task.status].label}</Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
