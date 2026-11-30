import { useEffect, useMemo, useRef, useState } from "react";

import { useBoard, useSessions, type ConnectionState, type ProjectEntry, type Stats, type Task } from "./lib/api";
import { Board } from "./components/Board";
import { ChatWorkspace } from "./components/ChatWorkspace";
import { DependencyGraph } from "./components/DependencyGraph";
import { loadConversations } from "./components/conversations";
import { PipelineSidebar } from "./components/PipelineSidebar";
import { Inbox } from "./components/Inbox";
import { Rail, type NavView } from "./components/Rail";
import { SearchPalette } from "./components/SearchPalette";
import { SessionsPage } from "./components/Sessions";
import { Sidebar } from "./components/Sidebar";
import { buildExecSessions } from "./components/execSessions";
import { StatsBar } from "./components/StatsBar";
import { TaskDetail } from "./components/TaskDetail";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { formatTime } from "./lib/utils";

const STORAGE_KEY = "bitlink.project";
const VIEW_STORAGE_KEY = "bitlink.view";
const VALID_VIEWS: NavView[] = ["board", "inbox", "chat", "sessions", "stats", "settings"];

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

/** 首屏还没拿到项目时的占位：连接中给骨架，离线给可重试的错误态，不冒充「没有项目」。 */
function WorkspacePlaceholder({ state, onRetry }: { state: ConnectionState; onRetry: () => void }) {
  if (state === "offline") {
    return (
      <div className="grid flex-1 place-items-center px-4 text-center">
        <div className="flex flex-col items-center gap-3">
          <p className="text-[13px] text-[color:var(--color-muted)]">
            无法连接看板服务，项目列表没有加载出来。
          </p>
          <Button variant="default" onClick={onRetry}>重连</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3" aria-busy="true" aria-live="polite">
      <div className="flex items-center gap-2 text-[13px] text-[color:var(--color-muted)]">
        <span className="size-1.5 rounded-full bg-[color:var(--color-accent)] animate-pulse" />
        正在读取项目…
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((item) => (
          <div
            key={item}
            className="h-32 animate-pulse rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)]"
          />
        ))}
      </div>
    </div>
  );
}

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
  const { snapshot: sessions } = useSessions(5000);
  const [activePath, setActivePath] = useState<string | null>(() => rememberedProject());
  const [view, setView] = useState<NavView>(rememberedView);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const [mobileProjectsOpen, setMobileProjectsOpen] = useState(false);
  // `?task=` 支持直接打开某张卡：分享一条链接就能让人看到同一次失败
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get("task"),
  );
  // 侧栏展开的项目（显示其指挥会话清单）
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const [convTick, setConvTick] = useState(0);
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // 侧栏「执行会话」直接取 /api/sessions 的 recent（服务端已聚合、去重）；
  // 只展示展开项目的，避免侧栏出现别项目的执行会话。
  const execSessions = useMemo(
    () => buildExecSessions(sessions.recent, expandedPath),
    [sessions.recent, expandedPath],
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
  // 首屏连接中且还没有任何快照：显示读取中，而不是「没有项目」。
  const noProjects = projects.length === 0;
  const loading = state === "connecting" && noProjects;
  const showPlaceholder = noProjects && state !== "live";

  const openTask = (task: Task) => {
    setSelectedTaskId((current) => (current === task.id ? null : task.id));
  };

  const navigate = (next: NavView) => {
    // 详情是覆盖在工作区上的一层状态，不应把图标轨导航困在详情页。
    setView(next);
    setSelectedTaskId(null);
    setMobileProjectsOpen(false);
    setGraphOpen(false);
  };

  const selectProject = (path: string) => {
    setActivePath(path);
    setSelectedTaskId(null);
    setExpandedPath(path);
    setMobileProjectsOpen(false);
    setGraphOpen(false);
  };

  /** 会话页点「打开对话」：先切到会话所属项目，再进对话页。 */
  const openConversation = (projectPath: string) => {
    if (projects.some((item) => item.path === projectPath)) setActivePath(projectPath);
    setSelectedTaskId(null);
    setView("chat");
    setMobileProjectsOpen(false);
  };

  /** 会话页点执行会话：切到所属项目并打开任务详情。 */
  const openSessionTask = (projectPath: string, taskId: string) => {
    if (projects.some((item) => item.path === projectPath)) setActivePath(projectPath);
    setSelectedTaskId(taskId);
    setMobileProjectsOpen(false);
  };

  useEffect(() => {
    const url = new URL(window.location.href);
    if (selectedTaskId) url.searchParams.set("task", selectedTaskId);
    else url.searchParams.delete("task");
    window.history.replaceState(null, "", url);
  }, [selectedTaskId]);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 4200);
  };

  const addHint = () => {
    // 加号是占位：daemon 侧没有创建项目 API，不做一个假的新建流程。
    showToast("项目由命令行初始化：在目标仓库运行 bitlink init，刷新后即出现在侧栏。");
  };

  const doneCount = project ? project.tasks.filter((task) => task.status === "done").length : 0;
  // 对话页头部显示当前指挥会话名，避免必须展开侧栏才知道自己在哪个会话里。
  const activeConversationTitle = useMemo(() => {
    if (!project) return "";
    const { list, active } = loadConversations(project);
    return list.find((item) => item.id === active)?.title || "默认会话";
  }, [project, convTick]);

  return (
    <div className="flex h-full overflow-hidden bg-[color:var(--color-surface)]">
      {/* 手机只保留 56px 图标轨；项目列表由顶栏按钮打开抽屉。 */}
      <div className="flex h-full shrink-0 border-r border-[color:var(--color-edge)]">
        <Rail view={view} onNavigate={navigate} />
        {!(project && selectedTaskId) && (
          <div className="hidden md:block">
            <Sidebar
              projects={projects}
              activePath={project?.path ?? null}
              onSelect={selectProject}
              onAddHint={addHint}
              expandedPath={expandedPath}
              onToggleExpand={(path) => setExpandedPath((cur) => (cur === path ? null : path))}
              activeConvId={project ? loadConversations(project).active : undefined}
              onSelectConversation={(path) => {
                if (projects.some((p) => p.path === path)) setActivePath(path);
                setSelectedTaskId(null);
                setView("chat");
                setExpandedPath(path);
              }}
              onConversationsChange={() => setConvTick((n) => n + 1)}
              execSessions={expandedPath ? execSessions : []}
              onOpenTask={(path, taskId) => openSessionTask(path, taskId)}
            />
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {project && selectedTaskId ? (
          <TaskDetail
            project={project}
            taskId={selectedTaskId}
            onClose={() => setSelectedTaskId(null)}
          />
        ) : (
          <>
            <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[color:var(--color-edge)] px-2 sm:px-4">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileProjectsOpen(true)}
                  aria-label="选择项目"
                  aria-expanded={mobileProjectsOpen}
                  className="truncate rounded-[6px] px-1 py-0.5 text-left text-[13px] font-medium text-[color:var(--color-ink)] hover:bg-[color:var(--color-hover)] md:hidden"
                >
                  {view === "sessions" ? "全部项目" : loading ? "读取项目…" : project?.name ?? "选择项目"}
                </button>
                <span className="hidden truncate text-[13px] font-medium text-[color:var(--color-ink)] md:inline">
                  {view === "sessions" ? "全部项目" : loading ? "读取项目…" : project?.name ?? "未选择项目"}
                </span>
                {view === "chat" && project && (
                  <span className="hidden min-w-0 truncate text-[12px] text-[color:var(--color-muted)] sm:inline">
                    <span className="text-[color:var(--color-faint)]">/</span> {activeConversationTitle}
                  </span>
                )}
                {project && view !== "sessions" && (
                  <span className="hidden sm:inline-flex">
                    <Badge tone="neutral">{project.tasks.length} 张卡</Badge>
                  </span>
                )}
                {project && view !== "sessions" && doneCount > 0 && (
                  <span className="hidden lg:inline-flex">
                    <Badge tone="green">完成 {doneCount}</Badge>
                  </span>
                )}
                {view === "board" && project && (
                  <button
                    type="button"
                    onClick={() => setGraphOpen(true)}
                    aria-label="打开依赖图"
                    className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 text-[12px] text-[color:var(--color-muted)] transition-colors hover:border-[color:var(--color-edge-2)] hover:text-[color:var(--color-ink)]"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <circle cx="5" cy="6" r="2.5" />
                      <circle cx="19" cy="6" r="2.5" />
                      <circle cx="12" cy="18" r="2.5" />
                      <path d="M7.5 6h9M6.3 8.2l4.4 7.6M17.7 8.2l-4.4 7.6" />
                    </svg>
                    <span className="hidden lg:inline">依赖图</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="搜索任务"
                className="ml-auto flex h-7 w-7 items-center justify-center gap-2 rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-1.5 text-[12px] text-[color:var(--color-faint)] transition-colors hover:border-[color:var(--color-edge-2)] hover:text-[color:var(--color-muted)] sm:mx-auto sm:w-[240px] sm:justify-start sm:px-2.5"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                <span className="hidden flex-1 text-left sm:inline">搜索</span>
                <kbd className="hidden rounded-[4px] border border-[color:var(--color-edge)] px-1 text-[12px] sm:inline">Ctrl K</kbd>
              </button>

              <div className="flex items-center gap-2 sm:ml-auto">
                <span className="hidden text-[12px] text-[color:var(--color-faint)] lg:inline">
                  {snapshot.generated_at ? formatTime(snapshot.generated_at) : "—"}
                </span>
                <Badge tone={connection.tone}>{connection.label}</Badge>
                {state === "offline" && <Button variant="ghost" onClick={reconnect}>重连</Button>}
              </div>
            </header>

            {project?.error && (
              <div className="border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-[12px] text-rose-600 dark:text-rose-300">
                项目 {project.name} 的数据库读不出来：{project.error}
              </div>
            )}

            {view === "board" && (
              <div className="flex min-h-0 flex-1 flex-col">
                <StatsBar stats={project?.stats ?? null} loading={loading} />
                {showPlaceholder ? (
                  <WorkspacePlaceholder state={state} onRetry={reconnect} />
                ) : project ? (
                  <div className="flex min-h-0 flex-1">
                    <Board project={project} selectedId={selectedTaskId} onOpen={openTask} />
                    <PipelineSidebar project={project} onOpen={(taskId) => setSelectedTaskId(taskId)} />
                  </div>
                ) : (
                  <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">没有可展示的项目</div>
                )}
              </div>
            )}

            {view === "inbox" && (
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3">
                {showPlaceholder ? (
                  <WorkspacePlaceholder state={state} onRetry={reconnect} />
                ) : project ? (
                  <Inbox project={project} selectedId={selectedTaskId} onOpen={openTask} />
                ) : (
                  <div className="grid h-full place-items-center text-[13px] text-[color:var(--color-muted)]">没有可展示的项目</div>
                )}
              </div>
            )}

            {view === "sessions" && (
              <SessionsPage
                onOpenConversation={openConversation}
                onOpenProject={selectProject}
                onOpenTask={openSessionTask}
              />
            )}

            {view === "stats" && (showPlaceholder
              ? <WorkspacePlaceholder state={state} onRetry={reconnect} />
              : <StatsPage project={project} />)}
            {view === "settings" && (showPlaceholder
              ? <WorkspacePlaceholder state={state} onRetry={reconnect} />
              : <SettingsPage project={project} />)}
          </>
        )}

        {/* 每个项目各保留一个已挂载的对话：切页/打开详情/切项目都不丢草稿和流式会话。 */}
        {projects.length > 0
          ? projects.map((item) => (
              <div
                key={item.path}
                className={view === "chat" && project?.path === item.path && !selectedTaskId
                  ? "flex min-h-0 flex-1 flex-col"
                  : "hidden"}
              >
                <ChatWorkspace project={item} />
              </div>
            ))
          : view === "chat" && (showPlaceholder
            ? <WorkspacePlaceholder state={state} onRetry={reconnect} />
            : <ChatWorkspace project={null} />)}
      </div>

      {mobileProjectsOpen && !(project && selectedTaskId) && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-label="关闭项目列表"
            onClick={() => setMobileProjectsOpen(false)}
            className="absolute inset-0 bg-black/35 backdrop-blur-[1px]"
          />
          <div className="relative ml-[56px] h-full w-[268px] max-w-[calc(100vw-56px)] shadow-[12px_0_32px_rgba(20,20,19,0.16)]">
            <Sidebar
              projects={projects}
              activePath={project?.path ?? null}
              onSelect={selectProject}
              onAddHint={addHint}
              expandedPath={expandedPath}
              onToggleExpand={(path) => setExpandedPath((cur) => (cur === path ? null : path))}
              activeConvId={project ? loadConversations(project).active : undefined}
              onSelectConversation={(path) => {
                if (projects.some((p) => p.path === path)) setActivePath(path);
                setSelectedTaskId(null);
                setView("chat");
                setExpandedPath(path);
              }}
              onConversationsChange={() => setConvTick((n) => n + 1)}
              execSessions={expandedPath ? execSessions : []}
              onOpenTask={(path, taskId) => openSessionTask(path, taskId)}
            />
          </div>
        </div>
      )}

      {graphOpen && project && (
        <DependencyGraph
          project={project}
          onClose={() => setGraphOpen(false)}
          onOpen={(task) => {
            setGraphOpen(false);
            setSelectedTaskId(task.id);
          }}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-start gap-3 rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-4 py-2.5 shadow-[0_4px_18px_rgba(20,20,19,0.12)]"
        >
          <span className="text-[12px] leading-5 text-[color:var(--color-ink)]">{toast}</span>
          <button
            type="button"
            onClick={() => setToast("")}
            aria-label="关闭提示"
            className="shrink-0 text-[color:var(--color-faint)] transition-colors hover:text-[color:var(--color-ink)]"
          >
            ×
          </button>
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
