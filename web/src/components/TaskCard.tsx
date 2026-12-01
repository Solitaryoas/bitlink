import type { Task, TaskStatus } from "../lib/api";
import type { Tone } from "./ui/badge";
import { Badge } from "./ui/badge";
import { PipelineFlow, activityHeadline } from "./Pipeline";
import { formatBlockReason, formatRelativeTime, formatTime, parseBlockedBy } from "../lib/utils";

export const STATUS_META: Record<TaskStatus, { label: string; tone: Tone; dot: string }> = {
  ready: { label: "待派发", tone: "neutral", dot: "bg-slate-400" },
  running: { label: "执行中", tone: "accent", dot: "bg-[color:var(--color-accent)]" },
  review: { label: "复审中", tone: "violet", dot: "bg-violet-400" },
  done: { label: "已完成", tone: "green", dot: "bg-emerald-400" },
  failed: { label: "失败", tone: "red", dot: "bg-rose-400" },
  blocked: { label: "卡住", tone: "amber", dot: "bg-amber-400" },
  cancelled: { label: "已取消", tone: "neutral", dot: "bg-slate-500" },
};

export const COLUMN_ORDER: TaskStatus[] = [
  "ready",
  "running",
  "review",
  "done",
  "failed",
  "blocked",
  "cancelled",
];

export function verdictTone(verdict?: string | null): Tone {
  if (verdict === "pass") return "green";
  if (verdict === "reject") return "red";
  return "neutral";
}

export function TaskCard({
  task,
  onOpen,
  selected,
}: {
  task: Task;
  onOpen: (task: Task) => void;
  selected: boolean;
}) {
  const dependencies = parseBlockedBy(task.blocked_by);
  const priority = task.priority ?? 0;
  const currentStage = task.pipeline?.stages.find((stage) => stage.key === task.pipeline?.current);
  const headline =
    currentStage?.state === "active" ? activityHeadline(task.pipeline?.activity) : "";
  return (
    <button
      type="button"
      draggable
      onDragStart={(event) => {
        // 原生 HTML5 拖拽：只携带任务 id，落点逻辑全在 Board 里裁决。
        event.dataTransfer.setData("text/task-id", task.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onClick={() => onOpen(task)}
      className={[
        "w-full min-w-0 cursor-grab overflow-hidden rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-3 text-left",
        "shadow-[0_1px_2px_rgba(20,20,19,0.04)] transition-colors hover:border-[color:var(--color-edge-2)] active:cursor-grabbing",
        selected ? "ring-2 ring-[color:var(--color-accent)]/60" : "",
      ].join(" ")}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="line-clamp-2 break-words text-[13px] leading-5 font-medium text-[color:var(--color-ink)]">
          {task.title}
        </span>
        {priority !== 0 && (
          <Badge tone={priority > 0 ? "violet" : "neutral"} title="派发优先级">
            P{priority}
          </Badge>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Badge tone="neutral">
          {task.attempt_count}/{task.max_attempts} 次
        </Badge>
        {task.last_verdict && (
          <Badge tone={verdictTone(task.last_verdict)}>{task.last_verdict}</Badge>
        )}
        {dependencies.length > 0 && (
          <Badge tone="neutral" title={dependencies.join(", ")}>
            依赖 {dependencies.length}
          </Badge>
        )}
      </div>

      {/* 执行中 / 复审中的卡直接在看板上亮出走到哪一步、此刻在做什么 */}
      {task.pipeline && (
        <div
          className="mt-2.5 rounded-[8px] bg-[color:var(--color-panel-2)] px-1.5 pt-2 pb-1.5"
          data-testid="card-pipeline"
        >
          <PipelineFlow pipeline={task.pipeline} compact />
          {headline && (
            <p className="mt-1 truncate text-[12px] text-[color:var(--color-muted)]" title={headline}>
              {headline}
            </p>
          )}
        </div>
      )}

      {task.last_summary && (
        <p className="mt-2 line-clamp-2 break-words text-[12px] leading-4 text-[color:var(--color-muted)]">
          {task.last_summary}
        </p>
      )}
      {task.block_reason && (
        <p
          title={task.block_reason}
          className="mt-1 line-clamp-2 break-words text-[12px] leading-4 text-amber-700 dark:text-amber-300/80"
        >
          {formatBlockReason(task.block_reason)}
        </p>
      )}

      <div className="mt-2.5 flex items-center justify-between text-[12px] text-[color:var(--color-faint)]">
        <code className="truncate font-mono">{task.id.slice(0, 10)}</code>
        <span title={formatTime(task.updated_at)}>{formatRelativeTime(task.updated_at)}</span>
      </div>
    </button>
  );
}
