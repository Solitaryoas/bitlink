import { useEffect, useMemo, useState } from "react";

import { useBoard, type ProjectEntry, type Stats, type Task } from "./lib/api";
import { Board } from "./components/Board";
import { Chat } from "./components/Chat";
import { Inbox } from "./components/Inbox";
import { Rail, type NavView } from "./components/Rail";
import { SearchPalette } from "./components/SearchPalette";
import { Sidebar } from "./components/Sidebar";
import { StatsBar } from "./components/StatsBar";
import { TaskDetail } from "./components/TaskDetail";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { formatTime } from "./lib/utils";

const STORAGE_KEY = "bitlink.project";
const VIEW_STORAGE_KEY = "bitlink.view";
const VALID_VIEWS: NavView[] = ["board", "inbox", "chat", "stats", "settings"];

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

/** 用 `?view=` 持久化当前页，刷新后保持；非法值回落到 board。 */
function rememberedView(): NavView {
  const fromUrl = new URLSearchParams(window.location.search).get("view");
  if (fromUrl && (VALID_VIEWS as string[]).includes(fromUrl)) return fromUrl as NavView;
  try {
    const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (stored && (VALID_VIEWS as string[]).includes(stored)) return stored as NavView;
  } catch {
    // 同上
  }
  return "board";
}

function rememberView(view: NavView) {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // ignore
  }
  const url = new URL(window.location.href);
  if (url.searchParams.get("view") !== view) {
    url.searchParams.set("view", view);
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

/** 统计页：把 8 个指标做成大卡片网格（24px 数字 + 12px 标签）。 */
function StatsPage({ project }: { project: ProjectEntry | null }) {
  const stats: Stats | null = project?.stats ?? null;
  if (!project) {
    return (
      <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">
        没有可展示的项目
      </div>
    );
  }
  if (!stats) {
    return (
      <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">
        暂无统计（库未初始化或不可读）
      </div>
    );
  }
  const cards: { label: string; value: string; hint?: string }[] = [
    { label: "任务总数", value: String(stats.tasks_total) },
    {
      label: "一次通过率",
      value: stats.first_pass_rate === null ? "—" : `${Math.round(stats.first_pass_rate * 100)}%`,
      hint: `${stats.first_pass}/${stats.done}`,
    },
    { label: "平均尝试", value: stats.avg_attempts === null ? "—" : String(stats.avg_attempts) },
    { label: "平均耗时", value: stats.avg_attempt_seconds === null ? "—" : `${stats.avg_attempt_seconds}s` },
    {
      label: "review 均分",
      value: stats.avg_review_score === null ? "未知" : String(stats.avg_review_score),
      hint: `未给分 ${stats.reviewed_without_score} 次`,
    },
    { label: "静态闸门", value: String(stats.static_reviews) },
    { label: "无沙箱执行", value: String(stats.unsandboxed_executions), hint: "exec_sandbox = bypass 的尝试数" },
    {
      label: "打回归因",
      value: Object.entries(stats.reject_categories)
        .map(([name, count]) => `${name}=${count}`)
        .join(" · ") || "无打回",
    },
  ];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-1">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((card) => (
          <div
            key={card.label}
            className="rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-4"
            title={card.hint}
          >
            <div className="text-[26px] font-semibold leading-tight tabular-nums text-[color:var(--color-ink)]">
              {card.value}
            </div>
            <div className="mt-1.5 text-[12px] text-[color:var(--color-muted)]">{card.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 设置页：静态只读面板，不做任何写入。 */
function SettingsPage({ project }: { project: ProjectEntry | null }) {
  if (!project) {
    return (
      <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">
        没有可展示的项目
      </div>
    );
  }
  const rows: { label: string; value: string }[] = [
    { label: "项目路径", value: project.path },
    { label: "数据目录", value: project.data_dir },
    { label: "版本", value: "BitLink 浏览器看板 · 三区工作台" },
  ];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-1">
      <div className="max-w-[640px] overflow-hidden rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
        {rows.map((row, index) => (
          <div
            key={row.label}
            className={[
              "flex items-start gap-4 px-4 py-3",
              index > 0 ? "border-t border-[color:var(--color-edge)]" : "",
            ].join(" ")}
          >
            <span className="w-[88px] shrink-0 text-[12px] text-[color:var(--color-muted)]">
              {row.label}
            </span>
            <span className="min-w-0 break-all font-mono text-[12px] text-[color:var(--color-ink)]">
              {row.value}
            </span>
          </div>
        ))}
      </div>
      <p className="mt-3 max-w-[640px] text-[12px] leading-5 text-[color:var(--color-faint)]">
        本页只读。配置改 <code className="bl-inline-code">config.json</code>，用{" "}
        <code className="bl-inline-code">bitlink serve</code> 重启生效。
      </p>
    </div>
  );
}

export default function App() {
  const { snapshot, state, reconnect } = useBoard();
  const [activePath, setActivePath] = useState<string | null>(() => rememberedProject());
  const [view, setView] = useState<NavView>(rememberedView);
  const [paletteOpen, setPaletteOpen] = useState(false);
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

  useEffect(() => {
    rememberView(view);
  }, [view]);

  // Ctrl/Cmd+K 打开命令面板
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (event.key === "Escape") {
        setPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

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

  const addHint = () => {
    // 加号是占位：daemon 侧没有创建项目 API，不做一个假的新建流程。
    window.alert("项目由命令行初始化：在目标仓库运行 bitlink init，刷新后即出现在侧栏。");
  };

  const doneCount = project ? project.tasks.filter((task) => task.status === "done").length : 0;

  return (
    <div className="flex h-full overflow-hidden bg-[color:var(--color-surface)]">
      {/* 左侧：图标轨 + 项目侧栏（选中任务时收起侧栏，整页给详情） */}
      <div className="flex h-full shrink-0 border-r border-[color:var(--color-edge)]">
        <Rail view={view} onNavigate={setView} />
        {!(project && selectedTaskId) && (
          <Sidebar
            projects={projects}
            activePath={project?.path ?? null}
            onSelect={(path) => {
              setActivePath(path);
              setSelectedTaskId(null);
            }}
            onAddHint={addHint}
          />
        )}
      </div>

      {project && selectedTaskId ? (
        <TaskDetail
          project={project}
          taskId={selectedTaskId}
          onClose={() => setSelectedTaskId(null)}
        />
      ) : (
        <div className="flex min-w-0 flex-1 flex-col">
          {/* 顶部 40px 全局条 */}
          <header className="flex h-10 shrink-0 items-center gap-3 border-b border-[color:var(--color-edge)] px-4">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">
                {project?.name ?? "未选择项目"}
              </span>
              {project && <Badge tone="neutral">{project.tasks.length} 张卡</Badge>}
              {project && doneCount > 0 && <Badge tone="green">完成 {doneCount}</Badge>}
            </div>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="mx-auto flex h-7 w-[240px] items-center gap-2 rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2.5 text-[12px] text-[color:var(--color-faint)] transition-colors hover:border-[color:var(--color-edge-2)] hover:text-[color:var(--color-muted)]"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <span className="flex-1 text-left">搜索</span>
              <kbd className="rounded-[4px] border border-[color:var(--color-edge)] px-1 text-[11px]">Ctrl K</kbd>
            </button>

            <div className="ml-auto flex items-center gap-2">
              <span className="text-[11px] text-[color:var(--color-faint)]">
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
            <div className="border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-[12px] text-rose-600 dark:text-rose-300">
              项目 {project.name} 的数据库读不出来：{project.error}
            </div>
          )}

          {view === "board" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <StatsBar stats={project?.stats ?? null} />
              {project ? (
                <Board project={project} selectedId={selectedTaskId} onOpen={openTask} />
              ) : (
                <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">
                  没有可展示的项目
                </div>
              )}
            </div>
          )}

          {view === "inbox" && (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {project ? (
                <Inbox project={project} selectedId={selectedTaskId} onOpen={openTask} />
              ) : (
                <div className="grid h-full place-items-center text-[13px] text-[color:var(--color-muted)]">
                  没有可展示的项目
                </div>
              )}
            </div>
          )}

          {view === "stats" && <StatsPage project={project} />}
          {view === "chat" && <Chat project={project} />}
          {view === "settings" && <SettingsPage project={project} />}
        </div>
      )}

      <SearchPalette
        open={paletteOpen}
        projects={projects}
        onClose={() => setPaletteOpen(false)}
        onOpenTask={(task) => {
          // 切到该任务所属项目再打开，避免读到别的库
          const owner = projects.find((item) => item.tasks.some((t) => t.id === task.id));
          if (owner) setActivePath(owner.path);
          setSelectedTaskId(task.id);
        }}
      />
    </div>
  );
}
