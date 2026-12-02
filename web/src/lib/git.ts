import { useCallback, useEffect, useState } from "react";

import type { ProjectEntry } from "./api";

export interface GitChange {
  path: string;
  orig_path?: string | null;
  display_path?: string;
  code: string;
  index_code?: string;
  worktree_code?: string;
  untracked: boolean;
  staged?: boolean;
  unstaged?: boolean;
  conflict?: boolean;
  binary?: boolean;
  additions: number | null;
  deletions: number | null;
  staged_additions?: number | null;
  staged_deletions?: number | null;
  worktree_additions?: number | null;
  worktree_deletions?: number | null;
}

export interface GitCommit {
  sha: string;
  author: string;
  when: string;
  subject: string;
  parents?: string[];
  refs?: string[];
}

export interface GitOperation {
  kind: "merge" | "rebase" | "cherry-pick" | "revert";
  label: string;
  step: number | null;
  total: number | null;
}

export interface GitRemote {
  name: string;
  url: string;
}

export interface GitGraphCommit {
  sha: string;
  short: string;
  parents: string[];
  author: string;
  iso: string;
  relative: string;
  refs: string[];
  subject: string;
}

export interface GitLogPayload {
  path: string;
  branch: string;
  commits: GitGraphCommit[];
  generated_at: string;
}

export interface GitCommitFile {
  path: string;
  orig_path: string | null;
  status: string;
  binary: boolean;
  additions: number | null;
  deletions: number | null;
}

export interface GitCommitDetailPayload {
  path: string;
  sha: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  iso: string;
  relative: string;
  refs: string[];
  subject: string;
  body: string;
  is_merge: boolean;
  files: GitCommitFile[];
  total_additions: number;
  total_deletions: number;
  generated_at: string;
}

export interface GitCommitDiffPayload {
  file: string;
  sha: string;
  diff: string;
  truncated: boolean;
  generated_at: string;
}

export interface GitActionResult {
  action: string;
  output: { argv: string[]; stdout: string; stderr: string } | null;
  status: GitStatusPayload | null;
  generated_at: string;
}

export interface GitWorktree {
  path: string;
  head: string;
  branch: string;
  detached: boolean;
  bare: boolean;
}

export interface GitStatusPayload {
  path: string;
  branch: string;
  head: string;
  detached?: boolean;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  operation?: GitOperation | null;
  remotes?: GitRemote[];
  branches?: string[];
  tags?: string[];
  dirty: boolean;
  changes: GitChange[];
  conflicts?: string[];
  commits: GitCommit[];
  worktrees: GitWorktree[];
  generated_at: string;
}

export interface GitDiffPayload {
  file: string;
  mode?: "staged" | "worktree" | "head";
  diff: string;
  truncated: boolean;
  generated_at: string;
}

export interface TaskLogEntry {
  kind: string;
  item_type: string;
  id: string;
  status: string;
  text: string;
  exit_code?: number | null;
}

export interface TaskLogsPayload {
  task_id: string;
  attempt_no: number | null;
  stream: "exec" | "review";
  available: boolean;
  entries: TaskLogEntry[];
  truncated: boolean;
  updated_at: string | null;
  size?: number;
  counts?: Record<string, number>;
}

async function readJson<T>(response: Response): Promise<T> {
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
  return payload as T;
}

/** 右栏 Changes / Git 共用的工作区状态。
 *
 * 平时不轮询：后端用文件监听（watchdog）盯住工作区与 .git，有变化就通过
 * `/api/git/events` 推一个版本号，这里收到后重拉一次。EventSource 不可用或
 * 连接被判死（服务端没有该端点）时退回 intervalMs 轮询。
 */
export function useGitStatus(
  project: ProjectEntry | null,
  path: string | null,
  intervalMs = 5000,
  lite = false,
) {
  const [data, setData] = useState<GitStatusPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!project || !path) {
      setData(null);
      setError(null);
      return;
    }
    let alive = true;
    let debounce: number | undefined;
    let pollTimer: number | undefined;
    let pollTick: (() => void) | null = null;
    let source: EventSource | null = null;
    // 手动刷新时让第一次请求带 refresh=1 绕过服务端缓存，之后照常走缓存。
    let pendingForce = refreshKey > 0;

    const pull = () => {
      if (!alive) return;
      const params = new URLSearchParams({ project: project.data_dir, path });
      if (lite) params.set("lite", "1");
      if (pendingForce) {
        params.set("refresh", "1");
        pendingForce = false;
      }
      setLoading(true);
      fetch(`/api/git?${params.toString()}`)
        .then(readJson<GitStatusPayload>)
        .then((payload) => {
          if (!alive) return;
          setData(payload);
          setError(null);
        })
        .catch((exc: Error) => {
          if (alive) setError(exc.message);
        })
        .finally(() => {
          if (!alive) return;
          setLoading(false);
          setRefreshing(false);
        });
    };

    // 一批文件写入会产生多个事件，合并成一次请求。
    const schedule = () => {
      if (debounce != null) window.clearTimeout(debounce);
      debounce = window.setTimeout(pull, 120);
    };

    const startPolling = () => {
      if (pollTimer != null) return;
      pollTick = () => {
        if (!alive) return;
        pull();
        pollTimer = window.setTimeout(pollTick as () => void, intervalMs);
      };
      pollTimer = window.setTimeout(pollTick, intervalMs);
    };

    pull();

    const params = new URLSearchParams({ project: project.data_dir, path });
    if (typeof EventSource !== "undefined") {
      try {
        source = new EventSource(`/api/git/events?${params.toString()}`);
        source.onmessage = () => schedule();
        source.onerror = () => {
          // readyState=CLOSED 说明服务端不认这条流（老版本或端点缺失），退回轮询。
          if (source && source.readyState === EventSource.CLOSED) startPolling();
        };
      } catch {
        startPolling();
      }
    } else {
      startPolling();
    }

    return () => {
      alive = false;
      if (debounce != null) window.clearTimeout(debounce);
      if (pollTimer != null) window.clearTimeout(pollTimer);
      source?.close();
    };
  }, [project?.data_dir, path, intervalMs, refreshKey, lite]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    setRefreshKey((value) => value + 1);
  }, []);
  return { data, loading, error, refresh, refreshing };
}

/** 单文件 diff：点开某个改动文件时才取，避免首屏拉整份 patch。 */
export function useGitDiff(
  project: ProjectEntry | null,
  path: string | null,
  file: string | null,
  enabled: boolean,
  staged: boolean | null = null,
) {
  const [data, setData] = useState<GitDiffPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!project || !path || !file || !enabled) {
      setData(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ project: project.data_dir, path, file });
    if (staged !== null) params.set("staged", staged ? "1" : "0");
    fetch(`/api/git/diff?${params.toString()}`)
      .then(readJson<GitDiffPayload>)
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
  }, [project?.data_dir, path, file, enabled, staged]);

  return { data, loading, error };
}

/** 提交图形：只在展开图形时拉取，避免首屏多一次 log。 */
export function useGitLog(
  project: ProjectEntry | null,
  path: string | null,
  enabled: boolean,
  allBranches = false,
  limit = 80,
) {
  const [data, setData] = useState<GitLogPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!project || !path || !enabled) {
      setData(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    const params = new URLSearchParams({
      project: project.data_dir,
      path,
      limit: String(limit),
    });
    if (allBranches) params.set("all", "1");
    fetch(`/api/git/log?${params.toString()}`)
      .then(readJson<GitLogPayload>)
      .then((payload) => {
        if (!alive) return;
        setData(payload);
        setError(null);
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
  }, [project?.data_dir, path, enabled, allBranches, limit, refreshKey]);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);
  return { data, loading, error, refresh };
}

/** 单个提交的元信息与改动文件清单；选中提交时才拉。 */
export function useCommitDetail(
  project: ProjectEntry | null,
  path: string | null,
  sha: string | null,
) {
  const [data, setData] = useState<GitCommitDetailPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!project || !path || !sha) {
      setData(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    const params = new URLSearchParams({ project: project.data_dir, path, sha });
    fetch(`/api/git/commit?${params.toString()}`)
      .then(readJson<GitCommitDetailPayload>)
      .then((payload) => {
        if (!alive) return;
        setData(payload);
        setError(null);
      })
      .catch((exc: Error) => {
        if (!alive) {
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
  }, [project?.data_dir, path, sha]);

  return { data, loading, error };
}

/** 提交内单文件 diff：点开某个文件时才取。 */
export function useCommitFileDiff(
  project: ProjectEntry | null,
  path: string | null,
  sha: string | null,
  file: string | null,
) {
  const [data, setData] = useState<GitCommitDiffPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!project || !path || !sha || !file) {
      setData(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      project: project.data_dir,
      path,
      sha,
      file,
    });
    fetch(`/api/git/commit/diff?${params.toString()}`)
      .then(readJson<GitCommitDiffPayload>)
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
  }, [project?.data_dir, path, sha, file]);

  return { data, loading, error };
}

/** 写操作：stage / commit / branch / push 等，成功后返回最新快照。 */
export async function runGitAction(
  project: ProjectEntry,
  path: string,
  action: string,
  payload: Record<string, unknown> = {},
): Promise<GitActionResult> {
  const response = await fetch("/api/git/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project: project.data_dir, path, action, ...payload }),
  });
  return readJson<GitActionResult>(response);
}

/** 执行 / 复审会话的日志尾部；Terminal 面板按拍轮询。 */
export function useTaskLogs(
  project: ProjectEntry | null,
  taskId: string | null,
  stream: "exec" | "review",
  intervalMs = 2000,
) {
  const [data, setData] = useState<TaskLogsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!project || !taskId) {
      setData(null);
      setError(null);
      return;
    }
    let alive = true;
    let timer: number | undefined;
    const pull = () => {
      const params = new URLSearchParams({
        project: project.data_dir,
        stream,
        limit: "160",
      });
      setLoading(true);
      fetch(`/api/tasks/${encodeURIComponent(taskId)}/logs?${params.toString()}`)
        .then(readJson<TaskLogsPayload>)
        .then((payload) => {
          if (!alive) return;
          setData(payload);
          setError(null);
        })
        .catch((exc: Error) => {
          if (alive) setError(exc.message);
        })
        .finally(() => {
          if (!alive) return;
          setLoading(false);
          timer = window.setTimeout(pull, intervalMs);
        });
    };
    pull();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [project?.data_dir, taskId, stream, intervalMs, refreshKey]);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);
  return { data, loading, error, refresh };
}
