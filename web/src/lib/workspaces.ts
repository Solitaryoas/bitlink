import type { ProjectEntry, SessionRecent, Task, TaskStatus } from "./api";

/** 工作区按任务状态分三组，顺序与侧栏一致：异常优先，其次运行中，最后空闲。 */
export type WorkspaceBucket = "attention" | "running" | "idle";

export const WORKSPACE_GROUPS: {
  key: WorkspaceBucket;
  label: string;
  hint: string;
  dot: string;
}[] = [
  { key: "attention", label: "需要注意", hint: "任务失败或卡住", dot: "bg-rose-400" },
  { key: "running", label: "运行中", hint: "任务正在执行或复审", dot: "bg-[color:var(--color-accent)]" },
  { key: "idle", label: "空闲", hint: "worktree 当前没有在跑", dot: "bg-slate-400" },
];

export interface WorktreeWorkspace {
  project: ProjectEntry;
  task: Task;
  path: string;
}

export interface ChildSession {
  id: string;
  kind: "exec" | "review";
  phase: string;
  status: TaskStatus;
  attemptNo: number;
  at: string | null;
}

export function bucketOf(task: Task): WorkspaceBucket {
  if (task.status === "failed" || task.status === "blocked") return "attention";
  if (task.status === "running" || task.status === "review") return "running";
  return "idle";
}

/** 一张任务的一张 worktree；只展示已经创建了 worktree 的任务。 */
export function buildWorkspaces(projects: ProjectEntry[]): WorktreeWorkspace[] {
  const out: WorktreeWorkspace[] = [];
  for (const project of projects) {
    for (const task of project.tasks) {
      if (!task.worktree_path) continue;
      out.push({ project, task, path: task.worktree_path });
    }
  }
  return out;
}

/** 同一任务的 exec 与 review 各算一条子会话，按时间倒序。 */
export function childSessions(
  projectPath: string,
  taskId: string,
  recent: SessionRecent[],
): ChildSession[] {
  const seen = new Set<string>();
  const out: ChildSession[] = [];
  for (const item of recent) {
    if (item.project_path !== projectPath || item.task_id !== taskId) continue;
    const at = item.ended_at ?? item.started_at ?? null;
    if (item.exec_session_id && !seen.has(item.exec_session_id)) {
      seen.add(item.exec_session_id);
      out.push({
        id: item.exec_session_id,
        kind: "exec",
        phase: item.phase,
        status: item.status,
        attemptNo: item.attempt_no,
        at,
      });
    }
    if (item.review_session_id && !seen.has(item.review_session_id)) {
      seen.add(item.review_session_id);
      out.push({
        id: item.review_session_id,
        kind: "review",
        phase: item.phase,
        status: item.status,
        attemptNo: item.attempt_no,
        at,
      });
    }
  }
  return out.sort((left, right) => (right.at ?? "").localeCompare(left.at ?? ""));
}

export function groupWorkspaces(
  workspaces: WorktreeWorkspace[],
): Record<WorkspaceBucket, WorktreeWorkspace[]> {
  const buckets: Record<WorkspaceBucket, WorktreeWorkspace[]> = {
    attention: [],
    running: [],
    idle: [],
  };
  for (const item of workspaces) buckets[bucketOf(item.task)].push(item);
  return buckets;
}
