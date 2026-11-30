import { PipelineFlow, activityHeadline } from "./Pipeline";
import type { ProjectEntry, Task } from "../lib/api";

/** 项目执行流水线侧边栏：当前项目有几张卡在跑、每张走到哪一步、由哪个 agent/模型在处理这一步。 */
export function PipelineSidebar({
  project,
  onOpen,
}: {
  project: ProjectEntry | null;
  onOpen: (taskId: string) => void;
}) {
  const running = (project?.tasks ?? []).filter(
    (task) => task.status === "running" || task.status === "review",
  );

  return (
    <aside
      data-testid="pipeline-sidebar"
      className={`hidden shrink-0 flex-col border-l border-[color:var(--color-edge)] bg-[color:var(--color-surface)] lg:flex ${
        running.length === 0 ? "w-[200px]" : "w-[300px]"
      }`}
    >
      <div className="flex items-center gap-2 border-b border-[color:var(--color-edge)] px-3 py-2">
        <span className="text-[12px] font-medium text-[color:var(--color-ink)]">执行流水线</span>
        <span
          data-testid="pipeline-sidebar-count"
          className="rounded-full bg-[color:var(--color-hover)] px-1.5 py-0.5 text-[12px] text-[color:var(--color-muted)]"
        >
          进行中 {running.length}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {running.length === 0 ? (
          <p className="px-2 py-6 text-center text-[12px] text-[color:var(--color-muted)]">
            当前没有正在执行的任务卡
          </p>
        ) : (
          <ul className="space-y-2">
            {running.map((task) => (
              <PipelineCard key={task.id} task={task} onOpen={onOpen} />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

function PipelineCard({ task, onOpen }: { task: Task; onOpen: (taskId: string) => void }) {
  const pipeline = task.pipeline;
  const stage = pipeline
    ? pipeline.stages.find((s) => s.key === pipeline.current)
    : undefined;
  const activity = pipeline?.activity ? activityHeadline(pipeline.activity) : "";
  const who = stage?.agent
    ? `${stage.agent}${stage.model ? ` · ${stage.model}` : ""}`
    : "";

  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(task.id)}
        className="w-full rounded-md border border-[color:var(--color-edge)] px-2.5 py-2 text-left transition-colors hover:bg-[color:var(--color-hover)]"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[12px] font-medium text-[color:var(--color-ink)]">{task.title}</span>
          <span className="shrink-0 rounded bg-[color:var(--color-hover)] px-1 py-0.5 text-[11px] text-[color:var(--color-muted)]">
            {task.status === "review" ? "复审中" : "执行中"}
          </span>
        </div>
        {pipeline && (
          <div data-testid="sidebar-card-pipeline" className="mt-1.5">
            <PipelineFlow pipeline={pipeline} compact />
          </div>
        )}
        <div className="mt-1 flex items-center gap-1 text-[12px] text-[color:var(--color-muted)]">
          {stage ? (
            <>
              <span className="text-[color:var(--color-ink)]">{stage.label}</span>
              {who && <span className="truncate">· {who}</span>}
            </>
          ) : (
            <span>等待调度</span>
          )}
        </div>
        {activity && (
          <div className="mt-0.5 truncate text-[12px] text-[color:var(--color-muted)]" title={activity}>
            {activity}
          </div>
        )}
      </button>
    </li>
  );
}
