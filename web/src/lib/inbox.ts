import type { Task } from "./api";

/**
 * 「需要人拍板」的状态：执行方已经停下，等的是一句判断。
 *
 * 这三条与 `bitlink/actions.py` 的可动作集合对齐——看板能把它们挑出来，
 * 是因为每个都有对应的动作可做；没有动作可做的状态不进收件箱。
 */
export const NEEDS_ATTENTION = ["review", "failed", "blocked"] as const;

/** 收件箱里每条卡的一句话提示：说清楚「等的是什么」。 */
const HINT: Record<string, string> = {
  review: "复审已给出结论，等你通过或打回",
  failed: "执行失败，等你看要不要重试",
  blocked: "尝试次数已用尽，得改卡或取消",
};

export function needsAttention(task: Pick<Task, "status">): boolean {
  return (NEEDS_ATTENTION as readonly string[]).includes(task.status);
}

export function asksForAttention(task: Pick<Task, "status">): string {
  return HINT[task.status] ?? "";
}

/**
 * 收件箱：按「最需要先看」排序。
 *
 * 复审中的卡挡着后面的依赖链，优先级高于失败；同状态内按更新时间倒序，
 * 刚出的事排在前面。
 */
export function inboxOf(tasks: Task[]): Task[] {
  const order: Record<string, number> = { review: 0, failed: 1, blocked: 2 };
  return tasks
    .filter(needsAttention)
    .sort((left, right) => {
      const byStatus = (order[left.status] ?? 9) - (order[right.status] ?? 9);
      if (byStatus !== 0) return byStatus;
      return timeOf(right) - timeOf(left);
    });
}

function timeOf(task: Task): number {
  const at = task.updated_at ? new Date(task.updated_at).getTime() : 0;
  return Number.isNaN(at) ? 0 : at;
}
