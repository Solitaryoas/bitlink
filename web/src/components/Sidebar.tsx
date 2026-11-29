import type { ProjectEntry } from "../lib/api";
import { cn } from "../lib/utils";
import { Badge } from "./ui/badge";

/**
 * 侧栏（280px）：产品标题 + 圆形加号；项目列表；底部一条「进阶指引」占位。
 *
 * 不负责「新建项目」——加号只是占位（daemon 侧没有创建项目的 API），
 * 点击弹出 `onAddHint` 让 App 决定怎么提示，避免做出一个假按钮。
 */
export function Sidebar({
  projects,
  activePath,
  onSelect,
  onAddHint,
}: {
  projects: ProjectEntry[];
  activePath: string | null;
  onSelect: (path: string) => void;
  onAddHint: () => void;
}) {
  return (
    <aside className="flex h-full w-[280px] shrink-0 flex-col border-r border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        <span className="text-[16px] font-semibold tracking-tight text-[color:var(--color-ink)]">
          BitLink
        </span>
        <button
          type="button"
          onClick={onAddHint}
          title="新建项目"
          aria-label="新建项目"
          className="grid size-7 place-items-center rounded-full border border-[color:var(--color-edge)] text-[color:var(--color-muted)] transition-colors hover:border-[color:var(--color-accent)]/50 hover:text-[color:var(--color-accent)]"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>

      <div className="px-4 pb-1.5 pt-2 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-faint)]">
        项目
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
        {projects.length === 0 && (
          <li className="px-2 py-3 text-[12px] leading-5 text-[color:var(--color-muted)]">
            还没有已初始化的项目：先运行 <code className="mx-1 rounded bg-black/5 px-1 py-0.5 text-[11px] dark:bg-white/10">bitlink init</code>
          </li>
        )}
        {projects.map((project) => {
          const active = project.path === activePath;
          return (
            <li key={project.path}>
              <button
                type="button"
                onClick={() => onSelect(project.path)}
                title={project.path}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors",
                  active
                    ? "bg-[color:var(--color-accent)]/12 font-medium text-[color:var(--color-ink)]"
                    : "text-[color:var(--color-muted)] hover:bg-black/5 hover:text-[color:var(--color-ink)] dark:hover:bg-white/5",
                )}
              >
                <span className="min-w-0 truncate">{project.name}</span>
                {project.error ? (
                  <Badge tone="red">读不到</Badge>
                ) : (
                  <Badge tone="neutral">{project.tasks.length}</Badge>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="border-t border-[color:var(--color-edge)] px-4 py-3">
        <p className="text-[12px] font-medium text-[color:var(--color-muted)]">进阶指引</p>
        <p className="mt-1 text-[11px] leading-4 text-[color:var(--color-faint)]">
          多项目并行、依赖链与复审回环，见 <code className="rounded bg-black/5 px-1 dark:bg-white/10">docs/</code>（占位）
        </p>
      </div>
    </aside>
  );
}
