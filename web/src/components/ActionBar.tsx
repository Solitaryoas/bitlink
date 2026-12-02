import { useState } from "react";

import type { Task, TaskAction } from "../lib/api";
import { useTaskAction } from "../lib/api";
import { Button } from "./ui/button";

const CANCELABLE = ["ready", "running", "review", "failed", "blocked"];
const RETRYABLE = ["failed", "blocked", "review"];
const REJECTABLE = ["ready", "blocked", "failed", "review"];

const LABELS: Record<TaskAction, string> = {
  approve: "通过",
  reject: "打回",
  retry: "重试",
  cancel: "取消",
};

export function ActionBar({
  project,
  task,
  onChanged,
  suggestedReason = "",
}: {
  project: Parameters<typeof useTaskAction>[0];
  task: Task;
  onChanged: () => void;
  suggestedReason?: string;
}) {
  const { run, pending, error, done } = useTaskAction(project, task.id);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);

  const status = task.status;
  const actions: TaskAction[] = [];
  if (status === "review") actions.push("approve");
  if (REJECTABLE.includes(status)) actions.push("reject");
  if (RETRYABLE.includes(status)) actions.push("retry");
  if (CANCELABLE.includes(status)) actions.push("cancel");

  if (actions.length === 0) {
    return (
      <p className="text-meta text-[color:var(--color-faint)]">
        {status === "done" || status === "cancelled"
          ? "这个状态没有可执行的人工动作"
          : "当前状态没有可用动作"}
      </p>
    );
  }

  const fire = async (action: TaskAction, extra: { reason?: string } = {}) => {
    const ok = await run(action, extra);
    if (ok) {
      setRejecting(false);
      setReason("");
      setConfirmCancel(false);
      onChanged();
    }
  };

  return (
    <section className="group rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-3 shadow-card">
      <div className="flex flex-wrap items-center gap-2 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100">
        {actions.map((action) => {
          if (action === "approve") {
            return (
              <Button key={action} variant="primary" disabled={pending !== null} onClick={() => fire("approve")}>
                {pending === "approve" ? "提交中…" : LABELS.approve}
              </Button>
            );
          }
          if (action === "reject") {
            return (
              <Button
                key={action}
                variant="default"
                disabled={pending !== null}
                onClick={() => {
                  const next = !rejecting;
                  setRejecting(next);
                  if (next && !reason.trim() && suggestedReason) setReason(suggestedReason);
                }}
              >
                {LABELS.reject}
              </Button>
            );
          }
          if (action === "cancel") {
            return (
              <Button
                key={action}
                variant="ghost"
                disabled={pending !== null}
                onClick={() => {
                  if (confirmCancel) fire("cancel");
                  else setConfirmCancel(true);
                }}
              >
                {pending === "cancel" ? "提交中…" : confirmCancel ? "确认取消？" : LABELS.cancel}
              </Button>
            );
          }
          return (
            <Button key={action} variant="default" disabled={pending !== null} onClick={() => fire("retry")}>
              {pending === "retry" ? "提交中…" : LABELS.retry}
            </Button>
          );
        })}
        {done && <span className="text-meta text-[color:var(--color-success)]">已提交：{LABELS[done]}</span>}
      </div>

      {rejecting && (
        <div className="mt-2 space-y-2">
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={2}
            placeholder="打回原因（会写进事件，供慢环回流）"
            className="w-full resize-y rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-surface)] px-2 py-1.5 text-ui text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)] focus:border-[color:var(--color-accent-strong)]"
          />
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              disabled={pending !== null || reason.trim().length === 0}
              onClick={() => fire("reject", { reason })}
            >
              {pending === "reject" ? "提交中…" : "确认打回"}
            </Button>
            <Button variant="ghost" onClick={() => setRejecting(false)}>
              取消输入
            </Button>
          </div>
        </div>
      )}

      {confirmCancel && (
        <p className="mt-2 text-meta text-[color:var(--color-warning)]">再点一次「确认取消？」，取消后不可恢复</p>
      )}
      {error && <p className="mt-2 text-meta text-[color:var(--color-danger)]">{error}</p>}
    </section>
  );
}
