import type { SessionRecent } from "../lib/api";
import type { ExecSession } from "./Sidebar";

/**
 * 执行会话列表：直接用 `/api/sessions` 的 recent 段（服务端已按尝试聚合、
 * 最近的排前面），不再逐任务拉详情——页面上少打一圈请求，也更省电。
 *
 * 同一次尝试可能同时有 exec 与 review 两条 session：这里各出一条，
 * 但列表按任务去重展示时更清爽，所以只保留「该任务最近一次尝试」的一条，
 * 优先展示 review（复审往往代表最新状态）。
 */
export function buildExecSessions(recent: SessionRecent[], projectPath?: string | null): ExecSession[] {
  const seen = new Set<string>();
  const out: ExecSession[] = [];
  for (const item of recent) {
    if (projectPath && item.project_path !== projectPath) continue;
    if (seen.has(item.task_id)) continue;
    const hasExec = Boolean(item.exec_session_id);
    const hasReview = Boolean(item.review_session_id);
    if (!hasExec && !hasReview) continue;
    seen.add(item.task_id);
    out.push({
      taskId: item.task_id,
      taskTitle: item.title || item.task_id,
      status: item.status,
      execSessionId: item.exec_session_id,
      reviewSessionId: item.review_session_id,
      updatedAt: item.ended_at ?? item.started_at ?? null,
      kind: hasReview ? "review" : "exec",
      attemptNo: item.attempt_no,
    });
  }
  return out;
}
