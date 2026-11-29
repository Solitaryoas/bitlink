import { useCallback, useEffect, useRef, useState } from "react";

export type TaskStatus =
  | "ready"
  | "running"
  | "review"
  | "done"
  | "failed"
  | "blocked"
  | "cancelled";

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
  created_at?: string;
  updated_at?: string;
  last_summary?: string | null;
  last_verdict?: string | null;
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

/** 一张卡的全部尝试；打开抽屉时取，不进看板快照（快照要小）。 */
export function useTaskDetail(project: ProjectEntry | null, taskId: string | null) {
  const [detail, setDetail] = useState<{ task: Task & { attempts: Attempt[] } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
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
  }, [project, taskId, refreshKey]);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  return { detail, error, loading, refresh };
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
 * 一张卡的事件流（Daemon 与人工动作的每一条留痕）。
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
