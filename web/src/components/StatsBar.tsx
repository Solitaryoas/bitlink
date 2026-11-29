import type { Stats } from "../lib/api";

function percent(value: number | null) {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

function metric(label: string, value: string, hint?: string) {
  return (
    <div key={label} className="flex min-w-[92px] flex-col gap-0.5">
      <span className="text-[11px] text-[color:var(--color-muted)]">{label}</span>
      <span className="text-[15px] font-semibold tabular-nums" title={hint}>
        {value}
      </span>
    </div>
  );
}

export function StatsBar({ stats }: { stats: Stats | null }) {
  if (!stats) {
    return (
      <div className="border-b border-[color:var(--color-edge)] px-4 py-2 text-[12px] text-[color:var(--color-muted)]">
        这个项目还没有统计（库未初始化或不可读）
      </div>
    );
  }
  const categories = Object.entries(stats.reject_categories)
    .map(([name, count]) => `${name}=${count}`)
    .join(" · ") || "无打回";
  return (
    <div className="flex items-center gap-6 overflow-x-auto border-b border-[color:var(--color-edge)] px-4 py-2.5">
      {metric("任务", String(stats.tasks_total))}
      {metric(
        "一次通过率",
        stats.first_pass_rate === null ? "—" : `${percent(stats.first_pass_rate)}`,
        `${stats.first_pass}/${stats.done}`,
      )}
      {metric("平均尝试", stats.avg_attempts === null ? "—" : String(stats.avg_attempts))}
      {metric("平均耗时", stats.avg_attempt_seconds === null ? "—" : `${stats.avg_attempt_seconds}s`)}
      {metric(
        "review 均分",
        stats.avg_review_score === null ? "unknown" : String(stats.avg_review_score),
        `未给分 ${stats.reviewed_without_score} 次`,
      )}
      {metric("静态闸门", String(stats.static_reviews))}
      {metric(
        "无沙箱执行",
        String(stats.unsandboxed_executions),
        "exec_sandbox = bypass 的尝试数",
      )}
      <div className="flex min-w-[140px] flex-col gap-0.5">
        <span className="text-[11px] text-[color:var(--color-muted)]">打回归因</span>
        <span className="text-[13px]">{categories}</span>
      </div>
    </div>
  );
}
