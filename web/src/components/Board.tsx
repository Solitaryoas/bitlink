import { useMemo, useState, useEffect } from "react";

import type { ProjectEntry, Task, TaskStatus } from "../lib/api";
import { useTaskAction } from "../lib/api";
import { COLUMN_ORDER, STATUS_META, TaskCard } from "./TaskCard";
import { Badge } from "./ui/badge";

/**
 * 看板：有卡的列 340px 宽；0 张卡的列折叠进右侧窄条。
 *
 * 拖拽落点规则（刻意做的安全限制）：BitLink 的状态流转由 daemon 驱动，
 * 前端不能任意改状态——把「拖到任意列就改状态」实现出来只会是假象。
 * 因此这里只允许一个真实动作：拖到「已取消」列 = 调 cancel。
 * 拖到其它有卡的列，弹 callout 说明「状态由 daemon 驱动，人工只能取消/重试/审批」。
 */
export function Board({
  project,
  selectedId,
  onOpen,
}: {
  project: ProjectEntry;
  selectedId: string | null;
  onOpen: (task: Task) => void;
}) {
  // 取消落点复用 useTaskAction：把要取消的卡 id 存进 state 驱动 hook 的 taskId。
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);
  const { run: runAction } = useTaskAction(project, cancelTargetId);
  const [callout, setCallout] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<TaskStatus | null>(null);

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

  const populated = columns.filter((column) => column.tasks.length > 0);
  const collapsed = columns.filter((column) => column.tasks.length === 0);

  // cancelTargetId 变化时发起取消；完成后清空，错误通过 callout 反馈。
  useEffect(() => {
    if (!cancelTargetId) return;
    let alive = true;
    void runAction("cancel").then((ok) => {
      if (!alive) return;
      if (!ok) setCallout("取消失败：该状态下不可取消，或服务端拒绝。");
      setCancelTargetId(null);
    });
    return () => {
      alive = false;
    };
    // runAction 依赖 project/taskId，cancelTargetId 已在依赖里驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelTargetId]);

  const onDropTo = (status: TaskStatus, event: React.DragEvent) => {
    event.preventDefault();
    setDragOver(null);
    const taskId = event.dataTransfer.getData("text/task-id");
    if (!taskId) return;
    const task = project.tasks.find((item) => item.id === taskId);
    if (!task || task.status === status) return;

    if (status === "cancelled") {
      // 唯一真实动作：取消。落点复用 useTaskAction 的 run——把这张卡的 id 写进
      // 驱动 hook 的 state，再在 effect 里发起，避免用另一个临时 fetch 绕开 hook。
      if (!window.confirm(`取消任务「${task.title}」？`)) return;
      setCallout(null);
      setCancelTargetId(task.id);
    } else {
      setCallout(
        `「${STATUS_META[status].label}」列不能通过拖拽进入：BitLink 的状态由 daemon 驱动，人工只能取消 / 重试 / 审批。`,
      );
    }
  };

  return (
    <div className="board-scroll flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden px-4 pb-4 pt-1">
      {populated.length === 0 && collapsed.length === COLUMN_ORDER.length && (
        <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">
          这个项目还没有任务卡
        </div>
      )}

      <div className="flex h-full gap-3">
        {populated.map(({ status, tasks }) => {
          const meta = STATUS_META[status];
          const isCancelTarget = status === "cancelled";
          return (
            <section
              key={status}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = isCancelTarget ? "move" : "none";
                setDragOver(status);
              }}
              onDragLeave={() => setDragOver((current) => (current === status ? null : current))}
              onDrop={(event) => onDropTo(status, event)}
              className={[
                // 列本身无底板、无描边（HiFox 风格），只保留 24px 列头。
                // 手机上 340px 会超出内容区，按可用宽度收窄，避免卡片右侧被裁掉。
                "flex h-full w-[340px] max-w-[calc(100vw-88px)] shrink-0 flex-col rounded-lg transition-colors",
                dragOver === status
                  ? isCancelTarget
                    ? "bg-[color:var(--color-accent-tint)] ring-1 ring-[color:var(--color-accent)]/40 dark:bg-[color:color-mix(in_srgb,var(--color-accent)_15%,transparent)]"
                    : "ring-1 ring-[color:var(--color-edge)]"
                  : "",
              ].join(" ")}
            >
              <header className="flex h-6 items-center px-1">
                <div className="flex items-center gap-2">
                  <span className={`size-2 rounded-full ${meta.dot}`} />
                  <span className="text-[12px] font-medium text-[color:var(--color-ink)]">
                    {meta.label}
                  </span>
                  <Badge tone={tasks.length ? meta.tone : "neutral"}>{tasks.length}</Badge>
                </div>
              </header>
              <div className="mt-1.5 flex-1 space-y-2 overflow-y-auto px-1 pb-3">
                {tasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    onOpen={onOpen}
                    selected={task.id === selectedId}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>

      {collapsed.length > 0 && (
        <aside className="hidden w-[180px] shrink-0 sm:block">
          <div className="mb-1.5 px-1 text-[12px] font-medium uppercase tracking-wide text-[color:var(--color-faint)]">
            折叠的列
          </div>
          <ul className="space-y-1">
            {collapsed.map(({ status }) => {
              const meta = STATUS_META[status];
              return (
                <li
                  key={status}
                  data-testid={`column-${status}`}
                  title={status === "cancelled" ? "把任务拖到这里可取消" : `${meta.label}列由 daemon 驱动`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = status === "cancelled" ? "move" : "none";
                    setDragOver(status);
                  }}
                  onDragLeave={() => setDragOver((current) => (current === status ? null : current))}
                  onDrop={(event) => onDropTo(status, event)}
                  className={[
                    "flex items-center gap-2 rounded-[6px] px-2 py-1.5 text-[12px] text-[color:var(--color-muted)]",
                    dragOver === status
                      ? status === "cancelled"
                        ? "bg-[color:var(--color-accent-tint)] ring-1 ring-[color:var(--color-accent)]/40"
                        : "ring-1 ring-[color:var(--color-edge)]"
                      : "",
                  ].join(" ")}
                >
                  <span className={`size-2 rounded-full ${meta.dot}`} />
                  <span className="flex-1 truncate">{meta.label}</span>
                  <Badge tone="neutral">0</Badge>
                </li>
              );
            })}
          </ul>
        </aside>
      )}

      {callout && (
        <div className="fixed bottom-4 left-1/2 z-40 -translate-x-1/2">
          <div className="flex items-start gap-3 rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-4 py-2.5 shadow-[0_4px_18px_rgba(20,20,19,0.10),0_1px_3px_rgba(20,20,19,0.05)]">
            <span className="text-[12px] leading-5 text-[color:var(--color-ink)]">{callout}</span>
            <button
              type="button"
              onClick={() => setCallout(null)}
              className="shrink-0 text-[color:var(--color-faint)] hover:text-[color:var(--color-ink)]"
              aria-label="关闭"
            >
              ×
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
