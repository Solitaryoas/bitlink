import { useMemo } from "react";

import type { ProjectEntry, Task } from "../lib/api";
import { COLUMN_ORDER, STATUS_META, TaskCard } from "./TaskCard";
import { Badge } from "./ui/badge";

export function Board({
  project,
  selectedId,
  onOpen,
}: {
  project: ProjectEntry;
  selectedId: string | null;
  onOpen: (task: Task) => void;
}) {
  const columns = useMemo(() => {
    const grouped = new Map<string, Task[]>();
    for (const status of COLUMN_ORDER) grouped.set(status, []);
    for (const task of project.tasks) {
      const bucket = grouped.get(task.status);
      if (bucket) bucket.push(task);
      else grouped.set(task.status, [task]);
    }
    return COLUMN_ORDER.map((status) => ({ status, tasks: grouped.get(status) ?? [] }));
  }, [project.tasks]);

  return (
    <div className="board-scroll flex-1 overflow-x-auto overflow-y-hidden px-4 pb-4">
      <div className="flex h-full min-w-max gap-3">
        {columns.map(({ status, tasks }) => {
          const meta = STATUS_META[status];
          return (
            <section
              key={status}
              className="flex h-full w-[272px] shrink-0 flex-col rounded-xl border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]"
            >
              <header className="flex items-center justify-between px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className={`size-2 rounded-full ${meta.dot}`} />
                  <span className="text-[13px] font-medium">{meta.label}</span>
                </div>
                <Badge tone={tasks.length ? meta.tone : "neutral"}>{tasks.length}</Badge>
              </header>
              <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-3">
                {tasks.length === 0 ? (
                  <p className="px-2 py-6 text-center text-[12px] text-[color:var(--color-muted)]/60">
                    没有卡
                  </p>
                ) : (
                  tasks.map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      onOpen={onOpen}
                      selected={task.id === selectedId}
                    />
                  ))
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
