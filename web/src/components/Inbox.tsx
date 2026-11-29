import { useMemo } from "react";

import type { ProjectEntry, Task } from "../lib/api";
import { asksForAttention, inboxOf } from "../lib/inbox";
import { Badge } from "./ui/badge";
import { STATUS_META } from "./TaskCard";

/**
 * 收件箱：只把「在等人」的卡挑出来。
 *
 * 看板按状态分列，适合看全局；但一天里真正要做的判断只有几条，
 * 而且要在一堆 done 里找那几条是浪费。这张条子在为空时整体消失，
 * 不占版面，也不制造「有东西没处理」的假象。
 */
export function Inbox({
  project,
  selectedId,
  onOpen,
}: {
  project: ProjectEntry;
  selectedId: string | null;
  onOpen: (task: Task) => void;
}) {
  const tasks = useMemo(() => inboxOf(project.tasks ?? []), [project.tasks]);
  if (tasks.length === 0) return null;

  return (
    <section className="border-b border-[color:var(--color-edge)] bg-[color:var(--color-panel)]/60 px-4 py-2.5">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-[12px] font-medium text-[color:var(--color-ink)]">需我处理</h2>
        <Badge tone="amber">{tasks.length}</Badge>
        <span className="text-[11px] text-[color:var(--color-muted)]">
          这些卡已经停下，等你决定；其余的在看板上继续跑
        </span>
      </div>
      <ul className="flex gap-2 overflow-x-auto pb-1">
        {tasks.map((task) => {
          const meta = STATUS_META[task.status];
          const active = selectedId === task.id;
          return (
            <li key={task.id} className="min-w-[240px] max-w-[320px] flex-1">
              <button
                type="button"
                onClick={() => onOpen(task)}
                className={[
                  "w-full rounded-lg border px-3 py-2 text-left transition-colors",
                  active
                    ? "border-[color:var(--color-accent)]/70 bg-[color:var(--color-accent)]/10"
                    : "border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] hover:border-[color:var(--color-accent)]/40",
                ].join(" ")}
              >
                <div className="flex items-center gap-1.5">
                  <Badge tone={meta?.tone ?? "neutral"}>{meta?.label ?? task.status}</Badge>
                  <span className="truncate text-[12px] font-medium">{task.title}</span>
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] text-[color:var(--color-muted)]">
                  {asksForAttention(task)}
                  {task.last_summary ? ` · ${task.last_summary}` : ""}
                </p>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
