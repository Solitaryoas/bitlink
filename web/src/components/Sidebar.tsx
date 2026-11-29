import type { ProjectEntry } from "../lib/api";
import { cn } from "../lib/utils";

/**
 * 侧栏（268px）：产品标题 + 项目列表 + 底部提示。
 *
 * 视觉参照 DSH：与图标轨同画布（panel-2），无右边描边，仅用 0.5px 分隔线；
 * 项目行是圆角 8px 的可点行，选中态用 accent 洗色而非整块高亮。
 * 加号是占位（daemon 侧没有创建项目 API），点击回调由 App 决定如何提示。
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
    <aside className="flex h-full w-[268px] shrink-0 flex-col bg-[color:var(--color-panel-2)]">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        <span className="text-[15px] font-semibold tracking-tight text-[color:var(--color-ink)]">
          BitLink
        </span>
        <button
          type="button"
          onClick={onAddHint}
          title="新建项目"
          aria-label="新建项目"
          className="grid size-7 place-items-center rounded-full text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>

      <div className="px-4 pb-1.5 pt-2 text-[11px] font-medium text-[color:var(--color-faint)]">
        项目
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
        {projects.length === 0 && (
          <li className="px-2 py-3 text-[12px] leading-5 text-[color:var(--color-muted)]">
            还没有已初始化的项目：先运行{" "}
            <code className="bl-inline-code">bitlink init</code>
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
                  "flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[13px] transition-colors",
                  active
                    ? "bg-[color:var(--color-accent-tint)] font-medium text-[color:var(--color-ink)] dark:bg-[color:color-mix(in_srgb,var(--color-accent)_20%,transparent)]"
                    : "text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      project.error
                        ? "bg-rose-500"
                        : active
                          ? "bg-[color:var(--color-accent)]"
                          : "bg-[color:var(--color-faint)]",
                    )}
                  />
                  <span className="min-w-0 truncate">{project.name}</span>
                </span>
                <span className="shrink-0 text-[11px] tabular-nums text-[color:var(--color-faint)]">
                  {project.error ? "读不到" : project.tasks.length}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="border-t border-[color:var(--color-edge)] px-4 py-3">
        <p className="text-[11px] leading-4 text-[color:var(--color-faint)]">
          多项目并行、依赖链与复审回环，见{" "}
          <code className="bl-inline-code">docs/</code>
        </p>
      </div>
    </aside>
  );
}
