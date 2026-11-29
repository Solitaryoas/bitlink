import { useEffect, useMemo, useState } from "react";

import { useBoard, type Task } from "./lib/api";
import { Board } from "./components/Board";
import { Inbox } from "./components/Inbox";
import { StatsBar } from "./components/StatsBar";
import { TaskDrawer } from "./components/TaskDrawer";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { formatTime } from "./lib/utils";

const STORAGE_KEY = "bitlink.project";

function rememberedProject(): string | null {
  const fromUrl = new URLSearchParams(window.location.search).get("project");
  if (fromUrl) return fromUrl;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function rememberProject(path: string) {
  try {
    window.localStorage.setItem(STORAGE_KEY, path);
  } catch {
    // 隐私模式下 localStorage 会抛，忽略即可
  }
  const url = new URL(window.location.href);
  if (url.searchParams.get("project") !== path) {
    url.searchParams.set("project", path);
    window.history.replaceState(null, "", url);
  }
}

function lastActivity(project: { tasks: { updated_at?: string }[] }) {
  return project.tasks.reduce((latest, task) => {
    const at = task.updated_at ? new Date(task.updated_at).getTime() : 0;
    return Number.isNaN(at) ? latest : Math.max(latest, at);
  }, 0);
}

const CONNECTION = {
  connecting: { label: "连接中", tone: "amber" as const },
  live: { label: "实时", tone: "green" as const },
  offline: { label: "离线", tone: "red" as const },
};

export default function App() {
  const { snapshot, state, reconnect } = useBoard();
  const [activePath, setActivePath] = useState<string | null>(null);
  // `?task=` 支持直接打开某张卡：分享一条链接就能让人看到同一次失败
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get("task"),
  );

  const projects = snapshot.projects;
  const project = useMemo(() => {
    if (projects.length === 0) return null;
    const wanted = activePath ?? rememberedProject();
    return (
      projects.find((item) => item.path === wanted) ??
      // 没有任何偏好时选「最近有动静」的项目，而不是字母序第一个——
      // 临时仓库排在前面时，打开就是空看板最容易让人以为坏了。
      [...projects].sort((left, right) => lastActivity(right) - lastActivity(left))[0]
    );
  }, [projects, activePath]);

  useEffect(() => {
    if (project) rememberProject(project.path);
  }, [project]);

  const connection = CONNECTION[state];

  const openTask = (task: Task) => {
    setSelectedTaskId((current) => (current === task.id ? null : task.id));
  };

  useEffect(() => {
    const url = new URL(window.location.href);
    if (selectedTaskId) url.searchParams.set("task", selectedTaskId);
    else url.searchParams.delete("task");
    window.history.replaceState(null, "", url);
  }, [selectedTaskId]);

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-[color:var(--color-edge)] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="grid size-6 place-items-center rounded-md bg-[color:var(--color-accent)]/20 text-[13px] font-bold text-[#9bb6ff]">
            B
          </span>
          <span className="text-[14px] font-semibold tracking-wide">BitLink</span>
        </div>

        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
          {projects.map((item) => {
            const active = project?.path === item.path;
            return (
              <button
                key={item.path}
                type="button"
                onClick={() => {
                  setActivePath(item.path);
                  setSelectedTaskId(null);
                }}
                className={[
                  "flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] transition-colors",
                  active
                    ? "bg-white/10 text-[color:var(--color-ink)]"
                    : "text-[color:var(--color-muted)] hover:bg-white/5 hover:text-[color:var(--color-ink)]",
                ].join(" ")}
                title={item.path}
              >
                {item.name}
                {item.error ? (
                  <Badge tone="red">读不到</Badge>
                ) : (
                  <Badge tone="neutral">{item.tasks.length}</Badge>
                )}
              </button>
            );
          })}
          {projects.length === 0 && (
            <span className="text-[12px] text-[color:var(--color-muted)]">
              还没有已初始化的项目：先运行 <code className="mx-1">bitlink init</code>
            </span>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <span className="text-[11px] text-[color:var(--color-muted)]">
            {snapshot.generated_at ? formatTime(snapshot.generated_at) : "—"}
          </span>
          <Badge tone={connection.tone}>{connection.label}</Badge>
          {state === "offline" && (
            <Button variant="ghost" onClick={reconnect}>
              重连
            </Button>
          )}
        </div>
      </header>

      {project?.error && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-[12px] text-rose-300">
          项目 {project.name} 的数据库读不出来：{project.error}
        </div>
      )}

      <StatsBar stats={project?.stats ?? null} />

      {project && (
        <Inbox project={project} selectedId={selectedTaskId} onOpen={openTask} />
      )}

      <main className="flex min-h-0 flex-1">
        {project ? (
          <Board project={project} selectedId={selectedTaskId} onOpen={openTask} />
        ) : (
          <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">
            没有可展示的项目
          </div>
        )}
        {project && selectedTaskId && (
          <TaskDrawer
            project={project}
            taskId={selectedTaskId}
            onClose={() => setSelectedTaskId(null)}
          />
        )}
      </main>
    </div>
  );
}
