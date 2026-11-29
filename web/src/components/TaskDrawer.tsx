import type { Attempt, ProjectEntry } from "../lib/api";
import { useTaskDetail } from "../lib/api";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { STATUS_META, verdictTone } from "./TaskCard";
import { formatDuration, formatTime, parseBlockedBy } from "../lib/utils";
import { ActionBar } from "./ActionBar";

function scoreText(score?: number | null) {
  if (score === null || score === undefined) return "unknown";
  if (score < 0) return "unknown";
  return String(score);
}

function AttemptRow({ attempt }: { attempt: Attempt }) {
  const staticGate = attempt.review_mode === "static";
  return (
    <li className="rounded-lg border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Badge tone="neutral">#{attempt.attempt_no}</Badge>
          <Badge tone={attempt.phase === "passed" ? "green" : attempt.phase === "rejected" ? "red" : "accent"}>
            {attempt.phase}
          </Badge>
          {attempt.review_verdict && (
            <Badge tone={verdictTone(attempt.review_verdict)}>{attempt.review_verdict}</Badge>
          )}
          {staticGate && <Badge tone="violet">静态闸门</Badge>}
        </div>
        <span className="text-[11px] text-[color:var(--color-muted)]">
          {formatDuration(attempt.started_at, attempt.ended_at)}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
        <Badge tone="neutral">分 {scoreText(attempt.review_score)}</Badge>
        <Badge tone={attempt.review_category ? "amber" : "neutral"}>
          归因 {attempt.review_category || "—"}
        </Badge>
        <Badge tone={attempt.exec_sandbox === "bypass" ? "red" : "neutral"}>
          执行沙箱 {attempt.exec_sandbox || "—"}
        </Badge>
        <Badge tone={attempt.review_sandbox === "bypass" ? "red" : "neutral"}>
          复审沙箱 {attempt.review_sandbox || (staticGate ? "未启动" : "—")}
        </Badge>
        {attempt.exit_code !== null && attempt.exit_code !== undefined && (
          <Badge tone={attempt.exit_code === 0 ? "neutral" : "red"}>
            exit {attempt.exit_code}
          </Badge>
        )}
      </div>

      {attempt.report_summary && (
        <p className="mt-2 text-[12px] leading-5 text-[color:var(--color-muted)]">
          {attempt.report_summary}
        </p>
      )}
      {attempt.review_reason && (
        <p className="mt-1.5 border-l-2 border-[color:var(--color-edge)] pl-2 text-[12px] leading-5 text-[color:var(--color-muted)]">
          {attempt.review_reason}
        </p>
      )}
      <div className="mt-2 text-[11px] text-[color:var(--color-muted)]/70">
        {formatTime(attempt.started_at)} → {formatTime(attempt.ended_at)}
      </div>
    </li>
  );
}

export function TaskDrawer({
  project,
  taskId,
  onClose,
}: {
  project: ProjectEntry;
  taskId: string;
  onClose: () => void;
}) {
  const { detail, error, loading, refresh } = useTaskDetail(project, taskId);
  const task = detail?.task;
  const attempts = task?.attempts ?? [];
  const dependencies = parseBlockedBy(task?.blocked_by);
  const meta = task ? STATUS_META[task.status] : null;

  return (
    <aside className="flex w-[440px] shrink-0 flex-col border-l border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
      <header className="flex items-center justify-between border-b border-[color:var(--color-edge)] px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-medium">卡片详情</span>
          {meta && <Badge tone={meta.tone}>{meta.label}</Badge>}
        </div>
        <Button variant="ghost" onClick={onClose} aria-label="关闭">
          关闭
        </Button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {loading && <p className="text-[12px] text-[color:var(--color-muted)]">读取中…</p>}
        {error && (
          <p className="rounded-md bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">{error}</p>
        )}

        {task && (
          <>
            <div>
              <h2 className="text-[15px] leading-6 font-semibold">{task.title}</h2>
              <p className="mt-1 text-[12px] text-[color:var(--color-muted)]">
                <code>{task.id}</code>
                {task.priority ? ` · 优先级 ${task.priority}` : ""}
                {` · 尝试 ${task.attempt_count}/${task.max_attempts}`}
              </p>
            </div>

            <ActionBar project={project} task={task} onChanged={refresh} />

            <div className="flex flex-wrap gap-1.5">
              <Badge tone="neutral">契约 v{task.plan_schema_version ?? "—"}</Badge>
              <Badge tone="neutral">提示词 {task.planner_prompt_version || "手写"}</Badge>
              <Badge tone="neutral">模板 {task.planner_prompt_version ? task.template_version || "—" : "—"}</Badge>
            </div>

            {task.description && (
              <section>
                <h3 className="mb-1 text-[12px] font-medium text-[color:var(--color-muted)]">描述</h3>
                <p className="text-[13px] leading-6 whitespace-pre-wrap">{task.description}</p>
              </section>
            )}

            {task.acceptance && (
              <section>
                <h3 className="mb-1 text-[12px] font-medium text-[color:var(--color-muted)]">验收标准</h3>
                <pre className="overflow-x-auto rounded-md border border-[color:var(--color-edge)] bg-black/30 p-2.5 text-[12px] leading-5 whitespace-pre-wrap">
                  {task.acceptance}
                </pre>
              </section>
            )}

            {dependencies.length > 0 && (
              <section>
                <h3 className="mb-1 text-[12px] font-medium text-[color:var(--color-muted)]">依赖</h3>
                <div className="flex flex-wrap gap-1.5">
                  {dependencies.map((id) => (
                    <code key={id} className="rounded bg-white/5 px-1.5 py-0.5 text-[11px]">
                      {id}
                    </code>
                  ))}
                </div>
              </section>
            )}

            {task.block_reason && (
              <p className="rounded-md bg-amber-500/10 px-3 py-2 text-[12px] text-amber-300">
                {task.block_reason}
              </p>
            )}

            {task.commit_sha && (
              <p className="text-[12px] text-[color:var(--color-muted)]">
                提交 <code>{task.commit_sha.slice(0, 12)}</code>
              </p>
            )}

            <section>
              <h3 className="mb-2 text-[12px] font-medium text-[color:var(--color-muted)]">
                尝试时间线（{attempts.length}）
              </h3>
              {attempts.length === 0 ? (
                <p className="text-[12px] text-[color:var(--color-muted)]/70">还没有尝试</p>
              ) : (
                <ul className="space-y-2">
                  {attempts.map((attempt) => (
                    <AttemptRow key={attempt.attempt_no} attempt={attempt} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
