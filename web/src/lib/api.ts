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
  }, [project, taskId]);

  return { detail, error, loading };
}
