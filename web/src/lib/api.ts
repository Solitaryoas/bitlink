import { useCallback, useEffect, useRef, useState } from "react";

export type TaskStatus =
  | "ready"
  | "running"
  | "review"
  | "done"
  | "failed"
  | "blocked"
  | "cancelled";

/** 流水线阶段的状态：还没轮到 / 正在进行 / 已完成 / 失败 / 这次尝试不经过。 */
export type PipelineState = "pending" | "active" | "done" | "failed" | "skipped";

export interface PipelineStage {
  key: string;
  label: string;
  state: PipelineState;
  started_at?: string | null;
  ended_at?: string | null;
  /** 看板快照里的精简版不带这个字段。 */
  duration_seconds?: number | null;
  detail?: string | null;
  /** 处理这个阶段的 agent 名（排队=调度器、执行=Codex、复审=Codex 复审/静态闸门） */
  agent?: string | null;
  /** 该阶段所用的模型；确定性步骤（排队/工作区/提交）为 null。 */
  model?: string | null;
}

/** 执行日志里的一条：item.started / item.completed 会配对，其余事件各占一行。 */
export interface ActivityLogEntry {
  kind: string;
  item_type: string;
  id: string;
  status: "running" | "completed";
  text: string;
  exit_code?: number | null;
}

export interface PipelineActivity {
  source: string | null;
  counts: Record<string, number>;
  in_progress: string[];
  last_message: string;
  last_command: string;
  log_updated_at?: string | null;
  log_size?: number;
  /** 完整版才有日志条目；看板与会话页只拿计数和「正在做什么」。 */
  log?: ActivityLogEntry[];
  log_truncated?: boolean;
}

export interface TaskPipeline {
  attempt_no: number;
  attempt_count: number;
  stages: PipelineStage[];
  current: string | null;
  activity: PipelineActivity | null;
}

export interface Task {
  id: string;
  title: string;
  description?: string;
  acceptance?: string;
  status: TaskStatus;
  blocked_by?: string;
  attempt_count: number;
  max_attempts: number;
  timeout_seconds?: number | null;
  priority?: number;
  block_reason?: string | null;
  plan_schema_version?: number | null;
  planner_prompt_version?: string | null;
  template_version?: string | null;
  base_commit?: string | null;
  commit_sha?: string | null;
  worktree_path?: string | null;
  branch?: string | null;
  created_at?: string;
  updated_at?: string;
  last_summary?: string | null;
  last_verdict?: string | null;
  /** 只有执行中 / 复审中的卡才带，由看板快照附上。 */
  pipeline?: TaskPipeline;
}

export interface Attempt {
  task_id: string;
  attempt_no: number;
  phase: string;
  exit_code?: number | null;
  started_at?: string | null;
  ended_at?: string | null;
  report_summary?: string | null;
  review_verdict?: string | null;
  review_reason?: string | null;
  review_category?: string | null;
  review_score?: number | null;
  review_mode?: string | null;
  exec_sandbox?: string | null;
  review_sandbox?: string | null;
  exec_session_id?: string | null;
  review_session_id?: string | null;
  commit_sha?: string | null;
}

export interface Stats {
  tasks_total: number;
  by_status: Record<string, number>;
  done: number;
  first_pass: number;
  first_pass_rate: number | null;
  avg_attempts: number | null;
  avg_review_score: number | null;
  reviewed_without_score: number;
  static_reviews: number;
  unsandboxed_executions: number;
  reject_categories: Record<string, number>;
  avg_attempt_seconds: number | null;
}

export interface ProjectEntry {
  path: string;
  name: string;
  data_dir: string;
  tasks: Task[];
  stats: Stats | null;
  error: string | null;
}

export interface BoardSnapshot {
  generated_at: string | null;
  projects: ProjectEntry[];
}

export type ConnectionState = "connecting" | "live" | "offline";

const EMPTY: BoardSnapshot = { generated_at: null, projects: [] };
const POLL_MS = 2000;

/** `?sse=0` 强制走轮询：代理掐断长连接时有个退路，调试截图也需要它。 */
function usePollingOnly(): boolean {
  return new URLSearchParams(window.location.search).get("sse") === "0";
}

/**
 * 订阅看板快照。
 *
 * 服务端每次都发整份快照，所以这里只做替换、不做增量合并——漏一条事件就
 * 永久停留在旧状态，是这类界面最贵的 bug。EventSource 自己会重连。
 */
export function useBoard() {
  const [snapshot, setSnapshot] = useState<BoardSnapshot>(EMPTY);
  const [state, setState] = useState<ConnectionState>("connecting");
  const [attempt, setAttempt] = useState(0);
  const polling = usePollingOnly();

  useEffect(() => {
    if (polling) {
      let alive = true;
      let timer: ReturnType<typeof setInterval> | null = null;
      const pull = () => {
        fetch("/api/board")
          .then((response) => response.json())
          .then((payload: BoardSnapshot) => {
            if (!alive) return;
            setSnapshot(payload);
            setState("live");
          })
          .catch(() => {
            if (alive) setState("offline");
          });
      };
      pull();
      timer = setInterval(pull, POLL_MS);
      return () => {
        alive = false;
        if (timer) clearInterval(timer);
      };
    }

    const source = new EventSource("/api/events");
    source.onopen = () => setState("live");
    source.addEventListener("snapshot", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as {
          snapshot: BoardSnapshot;
        };
        setSnapshot(payload.snapshot);
        setState("live");
      } catch {
        // 单条解析失败不动状态：下一次快照会覆盖
      }
    });
    source.onerror = () => setState("offline");
    return () => source.close();
  }, [attempt, polling]);

  const reconnect = useCallback(() => {
    setState("connecting");
    setAttempt((value) => value + 1);
  }, []);

  return { snapshot, state, reconnect };
}

export type SessionStatus = "active" | "idle";

export interface SessionTurn {
  turn_id: string;
  project_path: string;
  session_id: string | null;
  model: string | null;
  permission_mode: string | null;
  started_at: string | null;
  last_event_at: string | null;
  pid: number | null;
  running: boolean;
}

/** 常驻会话：对话页的 dsh 会话 + 中枢会话历史。 */
export interface SessionConversation {
  session_id: string;
  project_path: string;
  project_name: string;
  label: string;
  source: string;
  created_at: string | null;
  last_used_at: string | null;
  status: SessionStatus;
  turn: SessionTurn | null;
}

/** 当前正在执行/复审的任务会话。 */
export interface SessionExecution {
  project_path: string;
  project_name: string;
  task_id: string;
  title: string;
  status: TaskStatus;
  attempt_no: number;
  phase: string;
  exec_session_id: string | null;
  review_session_id: string | null;
  worktree_path: string | null;
  pid: number | null;
  pid_alive: boolean;
  started_at: string | null;
  elapsed_seconds: number | null;
  timeout_seconds: number | null;
  exec_log_path: string | null;
  exec_log_size: number | null;
  review_log_path: string | null;
  review_log_size: number | null;
  last_event_at: string | null;
  last_event_age_seconds: number | null;
  /** 精简流水线：阶段状态 + 正在做什么，不带日志条目。 */
  pipeline?: TaskPipeline;
}

/** 最近结束的执行会话（exec 与 review 两条 session id 都保留）。 */
export interface SessionRecent {
  project_path: string;
  project_name: string;
  task_id: string;
  title: string;
  status: TaskStatus;
  attempt_no: number;
  phase: string;
  exec_session_id: string | null;
  review_session_id: string | null;
  exec_exit_code: number | null;
  review_verdict: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
}

/** 调度 Manager 巡检到的一个项目。 */
export interface ManagerProject {
  path: string;
  name: string;
  data_dir: string;
  state: string;
  thread_alive: boolean;
  restart_count: number;
  concurrency: number;
  started_at: string | null;
  error: string | null;
  stats: {
    tasks_total?: number;
    by_status?: Record<string, number>;
    ready?: number;
    oldest_ready_at?: string | null;
  } | null;
  slots: { used: number; total: number; free: number } | null;
}

export interface ManagerEvent {
  at: string;
  kind: string;
  message: string;
  project_name?: string;
  project_path?: string;
}

export interface ManagerSnapshot {
  running: boolean;
  stale: boolean;
  pid: number | null;
  started_at: string | null;
  generated_at: string | null;
  last_heartbeat: string | null;
  interval_seconds: number;
  max_restarts: number;
  projects: ManagerProject[];
  totals: {
    projects: number;
    running_projects: number;
    running_tasks: number;
    review_tasks: number;
    ready_tasks: number;
    blocked_tasks: number;
    failed_tasks: number;
    active_slots: number;
    concurrency: number;
  };
  events: ManagerEvent[];
}

export interface SessionSnapshot {
  generated_at: string | null;
  queue: Record<string, number>;
  conversations: SessionConversation[];
  executions: SessionExecution[];
  recent: SessionRecent[];
  manager: ManagerSnapshot;
  errors: { project: string; error: string }[];
}

export const EMPTY_MANAGER: ManagerSnapshot = {
  running: false,
  stale: false,
  pid: null,
  started_at: null,
  generated_at: null,
  last_heartbeat: null,
  interval_seconds: 2,
  max_restarts: 3,
  projects: [],
  totals: {
    projects: 0,
    running_projects: 0,
    running_tasks: 0,
    review_tasks: 0,
    ready_tasks: 0,
    blocked_tasks: 0,
    failed_tasks: 0,
    active_slots: 0,
    concurrency: 0,
  },
  events: [],
};

const EMPTY_SESSIONS: SessionSnapshot = {
  generated_at: null,
  queue: {},
  conversations: [],
  executions: [],
  recent: [],
  manager: EMPTY_MANAGER,
  errors: [],
};

/**
 * 会话页数据：常驻对话与执行会话都由服务端聚合，页面不自己拼。
 *
 * 这里用轮询而不是 SSE：会话页是低频查看页，2s 的轮询足够；而且
 * `/api/sessions` 的载荷与看板分开，避免执行日志路径等细节挤占看板带宽。
 */
export function useSessions(intervalMs = POLL_MS) {
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(EMPTY_SESSIONS);
  const [state, setState] = useState<ConnectionState>("connecting");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    const pull = () => {
      fetch("/api/sessions")
        .then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return (await response.json()) as SessionSnapshot;
        })
        .then((payload) => {
          if (!alive) return;
          setSnapshot(payload);
          setState("live");
        })
        .catch(() => {
          if (alive) setState("offline");
        });
    };
    pull();
    timer = setInterval(pull, intervalMs);
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [intervalMs, attempt]);

  // 离线时手动重试一次，不必等下一轮轮询；语义与看板的 reconnect 一致。
  const refresh = useCallback(() => {
    setState("connecting");
    setAttempt((value) => value + 1);
  }, []);

  return { snapshot, state, refresh };
}

/** 一张卡的全部尝试与流水线；打开详情时取，不进看板快照（快照要小）。 */
export function useTaskDetail(project: ProjectEntry | null, taskId: string | null) {
  const [detail, setDetail] = useState<{ task: Task & { attempts: Attempt[] }; pipeline: TaskPipeline | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  useTaskDetailFetch(project, taskId, refreshKey, setDetail, setError, setLoading);
  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);
  return { detail, error, loading, refresh };
}

export interface TaskDiff {
  task_id: string;
  attempt_no: number | null;
  available: boolean;
  truncated: boolean;
  diff: string;
  base_commit?: string | null;
  commit_sha?: string | null;
  worktree_path?: string | null;
  generated_at?: string | null;
}

/** 某次尝试的 diff；只在打开复审页签时取，避免详情首屏多一条大请求。 */
export function useTaskDiff(
  project: ProjectEntry | null,
  taskId: string | null,
  attemptNo: number | null,
  enabled = true,
) {
  const [data, setData] = useState<TaskDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  useEffect(() => {
    if (!project || !taskId || !enabled) return;
    let alive = true;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ project: project.data_dir });
    if (attemptNo !== null) params.set("attempt", String(attemptNo));
    fetch(`/api/tasks/${encodeURIComponent(taskId)}/diff?${params.toString()}`)
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
        return payload as TaskDiff;
      })
      .then((payload) => {
        if (alive) setData(payload);
      })
      .catch((exc: Error) => {
        if (alive) {
          setError(exc.message);
          setData(null);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [project?.data_dir, taskId, attemptNo, enabled, refreshKey]);

  return { data, loading, error, refresh };
}

export interface ReportEvidence {
  command: string;
  exit_code: number | null;
  output_digest: string;
}

export interface TaskReport {
  task_id: string;
  attempt_no: number | null;
  available: boolean;
  status: string | null;
  summary: string;
  evidence: ReportEvidence[];
  files_changed: string[];
  blockers: string[];
  error: string | null;
}

/** 某次尝试的 report.json；复审页签用它展示验收标准的自动证据。 */
export function useTaskReport(
  project: ProjectEntry | null,
  taskId: string | null,
  attemptNo: number | null,
  enabled = true,
) {
  const [data, setData] = useState<TaskReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!project || !taskId || !enabled) return;
    let alive = true;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ project: project.data_dir });
    if (attemptNo !== null) params.set("attempt", String(attemptNo));
    fetch(`/api/tasks/${encodeURIComponent(taskId)}/report?${params.toString()}`)
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
        return payload as TaskReport;
      })
      .then((payload) => {
        if (alive) setData(payload);
      })
      .catch((exc: Error) => {
        if (alive) {
          setError(exc.message);
          setData(null);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [project?.data_dir, taskId, attemptNo, enabled, refreshKey]);

  return { data, loading, error, refresh: () => setRefreshKey((value) => value + 1) };
}

/** 一次性拉某张卡的详情（不触发 loading 抖动），供侧栏「执行会话」按任务聚合 session。 */
export type TaskDetailPayload = { task: Task & { attempts: Attempt[] }; pipeline: TaskPipeline | null };

export function useTaskDetails(
  project: ProjectEntry | null,
  taskIds: string[],
  intervalMs = 4000,
): Record<string, TaskDetailPayload> {
  const [map, setMap] = useState<Record<string, TaskDetailPayload>>({});
  const key = taskIds.slice().sort().join(",");
  const idsRef = useRef<string[]>(taskIds);
  idsRef.current = taskIds;

  useEffect(() => {
    if (!project || !key) {
      setMap({});
      return;
    }
    let alive = true;
    const pull = () => {
      const ids = idsRef.current;
      Promise.all(
        ids.map((taskId) =>
          fetch(`/api/tasks/${encodeURIComponent(taskId)}?project=${encodeURIComponent(project.data_dir)}`)
            .then((r) => (r.ok ? (r.json() as Promise<TaskDetailPayload>) : null))
            .catch(() => null),
        ),
      ).then((payloads) => {
        if (!alive) return;
        const next: Record<string, TaskDetailPayload> = {};
        ids.forEach((id, i) => {
          const p = payloads[i];
          if (p && p.task) next[id] = p;
        });
        setMap(next);
      });
    };
    pull();
    const timer = setInterval(pull, intervalMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [project?.data_dir, key, intervalMs]);

  return map;
}

function useTaskDetailFetch(
  project: ProjectEntry | null,
  taskId: string | null,
  refreshKey: number,
  setDetail: (v: TaskDetailPayload | null) => void,
  setError: (v: string | null) => void,
  setLoading: (v: boolean) => void,
) {
  const requestId = useRef(0);

  useEffect(() => {
    if (!project || !taskId) {
      setDetail(null);
      setError(null);
      return;
    }
    const current = ++requestId.current;
    setLoading(true);
    setError(null);
    fetch(`/api/tasks/${encodeURIComponent(taskId)}?project=${encodeURIComponent(project.data_dir)}`)
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
        return payload;
      })
      .then((payload) => {
        if (current === requestId.current) setDetail(payload);
      })
      .catch((exc: Error) => {
        if (current === requestId.current) setError(exc.message);
      })
      .finally(() => {
        if (current === requestId.current) setLoading(false);
      });
  }, [project, taskId, refreshKey, setDetail, setError, setLoading]);
}

export type TaskAction = "cancel" | "retry" | "approve" | "reject";

/**
 * 人工干预动作。
 *
 * 成功后不自己改本地状态：刷新详情，看板由 SSE 推来的新快照更新——
 * 本地乐观更新一旦和服务端不一致，界面就会长期说谎。
 */
export function useTaskAction(project: ProjectEntry | null, taskId: string | null) {
  const [pending, setPending] = useState<TaskAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<TaskAction | null>(null);

  const run = useCallback(
    async (action: TaskAction, extra: { reason?: string; note?: string } = {}) => {
      if (!project || !taskId) return false;
      setPending(action);
      setError(null);
      setDone(null);
      try {
        const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/actions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, project: project.data_dir, ...extra }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
        setDone(action);
        return true;
      } catch (exc) {
        setError((exc as Error).message);
        return false;
      } finally {
        setPending(null);
      }
    },
    [project, taskId],
  );

  return { run, pending, error, done };
}

export interface TaskEvent {
  id: number;
  at: string;
  actor: string;
  type: string;
  payload: unknown;
}

/**
 * 一张卡的事件流（Worker 与人工动作的每一条留痕）。
 *
 * 与 useTaskDetail 分开取：事件会持续增长，而详情只在打开时读一次；
 * 塞进同一个请求会让详情响应随着任务跑得越久越慢。
 */
export function useTaskEvents(project: ProjectEntry | null, taskId: string | null) {
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!project || !taskId) {
      setEvents([]);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    fetch(`/api/tasks/${encodeURIComponent(taskId)}/events?project=${encodeURIComponent(project.data_dir)}`)
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
        return payload as { events: TaskEvent[] };
      })
      .then((payload) => {
        if (alive) setEvents(payload.events ?? []);
      })
      .catch((exc: Error) => {
        if (alive) setError(exc.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [project, taskId, refreshKey]);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  return { events, error, loading, refresh };
}

export type LiveState = "idle" | "live" | "offline";

export interface TaskLiveSnapshot {
  project: ProjectEntry;
  task: Task & { attempts: Attempt[] };
  events: TaskEvent[];
  pipeline: TaskPipeline | null;
  generated_at?: string;
}

/**
 * 详情页实时视图：打开详情后按 `intervalMs` 轮询任务、事件与流水线。
 *
 * 轮询而不是再开一条 SSE：详情页同时只有一个读者，三样数据来自同一次请求，
 * 「阶段亮在执行」和「日志已经进入复审」不会错开。
 * `intervalFor` 按上一次快照决定下一次间隔（执行中的卡 1.5 秒、静止的卡 6 秒），
 * 这样卡片从 ready 变成 running 时详情页会自己加快，不需要重新打开。
 */
export function useTaskLive(
  project: ProjectEntry | null,
  taskId: string | null,
  intervalMs: number,
  intervalFor?: (snapshot: TaskLiveSnapshot) => number,
) {
  const intervalForRef = useRef(intervalFor);
  intervalForRef.current = intervalFor;
  const [snapshot, setSnapshot] = useState<TaskLiveSnapshot | null>(null);
  const [state, setState] = useState<LiveState>("idle");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!project || !taskId) {
      setSnapshot(null);
      setState("idle");
      return;
    }
    let alive = true;
    let timer: number | undefined;
    let failing = false;
    let last: TaskLiveSnapshot | null = null;
    const pull = () => {
      fetch(`/api/tasks/${encodeURIComponent(taskId)}/live?project=${encodeURIComponent(project.data_dir)}`)
        .then(async (response) => {
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
          return payload as TaskLiveSnapshot;
        })
        .then((payload) => {
          if (!alive) return;
          failing = false;
          last = payload;
          setSnapshot(payload);
          setState("live");
        })
        .catch(() => {
          if (!alive) return;
          failing = true;
          setState("offline");
        })
        .finally(() => {
          // 拉取失败（后端重启中、旧版本没有该接口）时放慢到 5 秒一次，恢复后回到正常间隔
          if (!alive) return;
          const normal = last && intervalForRef.current ? intervalForRef.current(last) : intervalMs;
          timer = window.setTimeout(pull, failing ? Math.max(normal, 5000) : normal);
        });
    };
    pull();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, taskId, intervalMs, refreshKey]);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  return { snapshot, state, refresh };
}

/** 现实中的待办：与任务卡分表，不参与 worker 调度。 */
export interface Todo {
  id: string;
  title: string;
  done: boolean;
  source: "user" | "ai" | string;
  note?: string | null;
  created_at: string;
  updated_at: string;
}

export async function fetchTodos(dataDir: string): Promise<Todo[]> {
  const response = await fetch(`/api/todos?project=${encodeURIComponent(dataDir)}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = (await response.json()) as { todos?: Todo[] };
  return payload.todos ?? [];
}

export async function createTodo(dataDir: string, title: string): Promise<Todo> {
  const response = await fetch("/api/todos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project: dataDir, title }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
  return payload.todo as Todo;
}

export async function todoAction(
  dataDir: string,
  todoId: string,
  action: "toggle" | "delete",
): Promise<void> {
  const response = await fetch(`/api/todos/${encodeURIComponent(todoId)}/actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project: dataDir, action }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
  }
}

/**
 * 待办列表：项目切换时重新拉，增删改后手动 reload。
 * 待办属于本机项目库，多个页面同时改时靠 `bitlink:todos` 事件同步。
 */
export function useTodos(project: ProjectEntry | null) {
  const dataDir = project?.data_dir ?? "";
  const [todos, setTodos] = useState<Todo[]>([]);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    if (!dataDir) {
      setTodos([]);
      return;
    }
    try {
      setTodos(await fetchTodos(dataDir));
      setError("");
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "待办加载失败");
    }
  }, [dataDir]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const bump = () => {
      void reload();
    };
    window.addEventListener("bitlink:todos", bump);
    return () => window.removeEventListener("bitlink:todos", bump);
  }, [reload]);

  return { todos, error, reload };
}
