import { useEffect, useMemo, useRef, useState } from "react";

import { useBoard, useSessions, type ConnectionState, type ProjectEntry, type Stats, type Task, type Todo } from "./lib/api";
import { Chat } from "./components/Chat";
import { ChatWorkspace } from "./components/ChatWorkspace";
import { WorkspaceBoard } from "./components/WorkspaceBoard";
import { loadConversations, saveConversations } from "./components/conversations";
import { SessionMap } from "./components/map/SessionMap";
import { McpPage } from "./components/McpPage";
import { ReposPage } from "./components/ReposPage";
import { AddWorkspaceDialog, type AddedProject } from "./components/AddWorkspaceDialog";
import {
  RightSidebar,
  readRightOpen,
  readRightWidth,
  rememberRightOpen,
  rememberRightWidth,
} from "./components/RightSidebar";
import { Inbox, readSnoozedIds } from "./components/Inbox";
import { SearchPalette } from "./components/SearchPalette";
import { SessionsPage } from "./components/Sessions";
import { Sidebar } from "./components/Sidebar";
import { TaskDetail } from "./components/TaskDetail";
import { TopBar, type NavView } from "./components/TopBar";
import { Button } from "./components/ui/button";
import { inboxOf } from "./lib/inbox";
import {
  disableNotifications,
  enableNotifications,
  notifyState as currentNotifyState,
  notifyTask,
  type NotifyState,
} from "./lib/notifications";

const STORAGE_KEY = "bitlink.project";
const VIEW_STORAGE_KEY = "bitlink.view";
const LEFT_STORAGE_KEY = "bitlink.sidebar.left";
const VALID_VIEWS: NavView[] = ["board", "inbox", "stats", "map", "settings", "repos", "mcp"];

type ChatTarget =
  | { kind: "project"; projectPath: string }
  | {
      kind: "worktree";
      projectPath: string;
      taskId: string;
      worktreePath: string;
      conversationId: string;
    }
  | {
      kind: "todo";
      projectPath: string;
      todoId: string;
      title: string;
      conversationId: string;
    }
  | {
      kind: "todoManager";
      projectPath: string;
      conversationId: string;
    };
type WorktreeChatTarget = Extract<ChatTarget, { kind: "worktree" }>;
type TodoChatTarget = Extract<ChatTarget, { kind: "todo" }>;
type TodoManagerTarget = Extract<ChatTarget, { kind: "todoManager" }>;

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

/** 读取 localStorage 里的 0/1 开关；读写失败只影响记忆，不影响当前会话。 */
function storedFlag(key: string, fallback: boolean): boolean {
  try {
    const value = window.localStorage.getItem(key);
    if (value === "1") return true;
    if (value === "0") return false;
  } catch {
    // 隐私模式下 localStorage 会抛
  }
  return fallback;
}

function rememberFlag(key: string, value: boolean) {
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // 同上
  }
}

function lastActivity(project: { tasks: { updated_at?: string }[] }) {
  return project.tasks.reduce((latest, task) => {
    const at = task.updated_at ? new Date(task.updated_at).getTime() : 0;
    return Number.isNaN(at) ? latest : Math.max(latest, at);
  }, 0);
}

/** 首屏还没拿到项目时的占位：连接中给骨架，离线给可重试的错误态，不冒充「没有项目」。 */
function WorkspacePlaceholder({ state, onRetry }: { state: ConnectionState; onRetry: () => void }) {
  if (state === "offline") {
    return (
      <div className="grid flex-1 place-items-center px-4 text-center">
        <div className="flex flex-col items-center gap-3">
          <p className="text-ui text-[color:var(--color-muted)]">
            无法连接看板服务，项目列表没有加载出来。
          </p>
          <Button variant="default" onClick={onRetry}>重连</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3" aria-busy="true" aria-live="polite">
      <div className="flex items-center gap-2 text-ui text-[color:var(--color-muted)]">
        <span className="size-1.5 rounded-full bg-[color:var(--color-accent)] bl-pulse" />
        正在读取项目…
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((item) => (
          <div key={item} className="bl-skeleton h-32" />
        ))}
      </div>
    </div>
  );
}

/** 统计页顶部：5 个核心指标做成紧凑指标带，质量明细压到一行小字。 */
function StatsPage({ project }: { project: ProjectEntry | null }) {
  const stats: Stats | null = project?.stats ?? null;
  const cards: { label: string; value: string; hint?: string }[] = stats
    ? [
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
          hint: `未给分 ${stats.reviewed_without_score}`,
        },
      ]
    : [];
  const rejectReasons = stats
    ? Object.entries(stats.reject_categories)
        .map(([name, count]) => `${name}=${count}`)
        .join(" · ") || "无打回"
    : "";
  return (
    <section className="px-4 pb-4 pt-1">
      <h1 className="mb-3 text-lg font-semibold text-[color:var(--color-ink)]">统计</h1>
      {!project ? (
        <p className="py-4 text-ui text-[color:var(--color-muted)]">没有可展示的项目</p>
      ) : !stats ? (
        <p className="py-4 text-ui text-[color:var(--color-muted)]">暂无统计（库未初始化或不可读）</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {cards.map((card) => (
              <div key={card.label} className="bl-card px-3 py-2" title={card.hint}>
                <div className="text-meta text-[color:var(--color-muted)]">{card.label}</div>
                <div className="mt-0.5 text-heading font-semibold leading-tight tabular-nums text-[color:var(--color-ink)]">
                  {card.value}
                </div>
                {card.hint && (
                  <div className="mt-0.5 truncate text-meta tabular-nums text-[color:var(--color-faint)]">
                    {card.hint}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-[color:var(--color-faint)]">
            <span>静态闸门 {stats.static_reviews}</span>
            <span className={stats.unsandboxed_executions > 0 ? "text-[color:var(--color-danger)]" : ""}>
              无沙箱执行 {stats.unsandboxed_executions}
            </span>
            <span className="min-w-0 truncate" title={rejectReasons}>打回归因 {rejectReasons}</span>
          </div>
        </>
      )}
    </section>
  );
}

/** 设置页：静态只读面板，不做任何写入。 */
function SettingsPage({ project }: { project: ProjectEntry | null }) {
  if (!project) {
    return (
      <div className="grid flex-1 place-items-center text-ui text-[color:var(--color-muted)]">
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
      <div className="bl-card max-w-[640px] overflow-hidden">
        {rows.map((row, index) => (
          <div
            key={row.label}
            className={[
              "flex items-start gap-4 px-4 py-3",
              index > 0 ? "border-t border-[color:var(--color-edge)]" : "",
            ].join(" ")}
          >
            <span className="w-[88px] shrink-0 text-meta text-[color:var(--color-muted)]">
              {row.label}
            </span>
            <span className="min-w-0 break-all font-mono text-meta text-[color:var(--color-ink)]">
              {row.value}
            </span>
          </div>
        ))}
      </div>
      <p className="mt-3 max-w-[640px] text-meta leading-5 text-[color:var(--color-faint)]">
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
  const [chatTarget, setChatTarget] = useState<ChatTarget | null>(null);
  const [worktreeChats, setWorktreeChats] = useState<Record<string, WorktreeChatTarget>>({});
  const [todoChats, setTodoChats] = useState<Record<string, TodoChatTarget>>({});
  const [todoManagerChats, setTodoManagerChats] = useState<Record<string, TodoManagerTarget>>({});
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  // 左栏开关由顶栏控制；与 `?view=` 一样持久化，刷新后不跳回默认。
  const [leftOpen, setLeftOpen] = useState(() => storedFlag(LEFT_STORAGE_KEY, true));
  // 右侧上下文面板同样持久化：开关与宽度都由顶栏 / 拖拽控制。
  const [rightOpen, setRightOpen] = useState(() => readRightOpen());
  const [rightWidth, setRightWidth] = useState(() => readRightWidth());
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [addWorkspaceOpen, setAddWorkspaceOpen] = useState(false);
  // `?task=` 支持直接打开某张卡：分享一条链接就能让人看到同一次失败
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get("task"),
  );
  const [convTick, setConvTick] = useState(0);
  const [snoozeTick, setSnoozeTick] = useState(0);
  const [notify, setNotify] = useState<NotifyState>(() => currentNotifyState());
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef<number | null>(null);
  const seenInboxRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // 会话标题由 ChatWorkspace 在首条消息后自动命名，侧栏/顶栏靠事件刷新。
  useEffect(() => {
    const bump = () => setConvTick((n) => n + 1);
    window.addEventListener("bitlink:conversations", bump);
    return () => window.removeEventListener("bitlink:conversations", bump);
  }, []);

  // 收件箱「稍后」变化后，顶栏角标跟着刷新。
  useEffect(() => {
    const bump = () => setSnoozeTick((n) => n + 1);
    window.addEventListener("bitlink:snoozed", bump);
    return () => window.removeEventListener("bitlink:snoozed", bump);
  }, []);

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

  // 顶栏收件箱角标：需要人拍板且没被「稍后」压下去的卡。
  const inboxCount = useMemo(() => {
    if (!project) return 0;
    const snoozed = new Set(readSnoozedIds());
    return inboxOf(project.tasks ?? []).filter((task) => !snoozed.has(task.id)).length;
  }, [project, snoozeTick]);

  // 新卡进入收件箱时发系统通知（页面在后台时才弹，避免看页面时打扰）。
  useEffect(() => {
    if (!project) return;
    const items = inboxOf(project.tasks ?? []);
    const ids = new Set(items.map((task) => task.id));
    const seen = seenInboxRef.current;
    if (seen && notify === "on" && document.hidden) {
      for (const task of items) {
        if (seen.has(task.id)) continue;
        notifyTask(project, task, () => setSelectedTaskId(task.id));
      }
    }
    seenInboxRef.current = ids;
  }, [project, notify]);

  useEffect(() => {
    rememberView(view);
  }, [view]);

  useEffect(() => {
    rememberFlag(LEFT_STORAGE_KEY, leftOpen);
  }, [leftOpen]);

  useEffect(() => {
    rememberRightOpen(rightOpen);
  }, [rightOpen]);

  useEffect(() => {
    rememberRightWidth(rightWidth);
  }, [rightWidth]);

  // Ctrl/Cmd+K 打开命令面板；B 开关左栏。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) {
        if (event.key === "Escape") setPaletteOpen(false);
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (key === "b") {
        event.preventDefault();
        setLeftOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // 首屏连接中且还没有任何快照：显示读取中，而不是「没有项目」。
  const noProjects = projects.length === 0;
  const showPlaceholder = noProjects && state !== "live";

  const openTask = (task: Task) => {
    setSelectedTaskId((current) => (current === task.id ? null : task.id));
  };

  const navigate = (next: NavView) => {
    // 详情与调度会话是覆盖在工作区上的一层状态，不应把导航困在里面。
    setView(next);
    setSelectedTaskId(null);
    setMobileSidebarOpen(false);
    setRightDrawerOpen(false);
    setChatTarget(null);
  };

  const selectProject = (path: string) => {
    setActivePath(path);
    setSelectedTaskId(null);
    setMobileSidebarOpen(false);
    setRightDrawerOpen(false);
    setChatTarget(null);
  };

  /** 会话页点「打开对话」：切到会话所属项目，并在看板页打开调度会话。 */
  const openConversation = (projectPath: string) => {
    if (projects.some((item) => item.path === projectPath)) setActivePath(projectPath);
    setSelectedTaskId(null);
    setView("board");
    setMobileSidebarOpen(false);
    setChatTarget({ kind: "project", projectPath });
  };

  /** 会话地图点「打开对话」：只打开调度会话面板，不切走当前视图。 */
  const openConversationPanel = (projectPath: string, conversationId: string) => {
    const target = projects.find((item) => item.path === projectPath);
    if (target) {
      setActivePath(projectPath);
      const { list } = loadConversations(target);
      if (list.some((item) => item.id === conversationId)) {
        saveConversations(target, list, conversationId);
        window.dispatchEvent(new Event("bitlink:conversations"));
      }
    }
    setSelectedTaskId(null);
    setMobileSidebarOpen(false);
    setRightDrawerOpen(false);
    setChatTarget({ kind: "project", projectPath });
  };

  /** 会话页点执行会话：切到所属项目并打开任务详情。 */
  const openSessionTask = (projectPath: string, taskId: string) => {
    if (projects.some((item) => item.path === projectPath)) setActivePath(projectPath);
    setSelectedTaskId(taskId);
    setMobileSidebarOpen(false);
    setChatTarget(null);
  };

  /** 工作区看板：点 worktree 文件夹 = 打开该 worktree 的调度会话。 */
  const openWorkspaceChat = (project: ProjectEntry, task: Task) => {
    if (!task.worktree_path) return;
    const target: WorktreeChatTarget = {
      kind: "worktree",
      projectPath: project.path,
      taskId: task.id,
      worktreePath: task.worktree_path,
      conversationId: `worktree:${task.id}`,
    };
    setActivePath(project.path);
    setSelectedTaskId(null);
    setView("board");
    setMobileSidebarOpen(false);
    setWorktreeChats((prev) => ({ ...prev, [task.id]: target }));
    setChatTarget(target);
  };

  /** 工作区看板：点子会话 = 打开对应任务的执行详情。 */
  const openWorkspaceTask = (item: ProjectEntry, taskId: string) => {
    setActivePath(item.path);
    setSelectedTaskId(taskId);
    setMobileSidebarOpen(false);
    setChatTarget(null);
  };

  /** 顶栏待办：每条待办一个独立 AI 会话，cwd 用当前项目仓库。 */
  const openTodoChat = (todo: Todo) => {
    if (!project) return;
    const target: TodoChatTarget = {
      kind: "todo",
      projectPath: project.path,
      todoId: todo.id,
      title: todo.title,
      conversationId: `todo:${todo.id}`,
    };
    setSelectedTaskId(null);
    setMobileSidebarOpen(false);
    setTodoChats((prev) => ({ ...prev, [todo.id]: target }));
    setChatTarget(target);
  };

  /** 待办模块唯一的管理会话：固定 conversationId，反复打开都是同一条。 */
  const openTodoManager = () => {
    if (!project) return;
    const target: TodoManagerTarget = {
      kind: "todoManager",
      projectPath: project.path,
      conversationId: "todos:manager",
    };
    setSelectedTaskId(null);
    setMobileSidebarOpen(false);
    setTodoManagerChats((prev) => ({ ...prev, [project.path]: target }));
    setChatTarget(target);
  };

  useEffect(() => {
    const url = new URL(window.location.href);
    if (selectedTaskId) url.searchParams.set("task", selectedTaskId);
    else url.searchParams.delete("task");
    window.history.replaceState(null, "", url);
  }, [selectedTaskId]);

  useEffect(() => {
    if (selectedTaskId) setChatTarget(null);
  }, [selectedTaskId]);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 4200);
  };

  const addHint = () => {
    // 兜底：没有接入弹窗时仍然提示命令行方式。
    showToast("项目由命令行初始化：在目标仓库运行 bitlink init，刷新后即出现在侧栏。");
  };

  const workspaceAdded = (added: AddedProject) => {
    showToast(
      added.created === false
        ? `工作区 ${added.name} 已在列表中`
        : `已添加工作区 ${added.name}`,
    );
    selectProject(added.path);
    reconnect();
  };

  const openProjectChat = (item: ProjectEntry) => {
    // 点「新建任务」直接进入该项目的指挥会话，用对话派发新卡。
    openConversation(item.path);
  };

  const toggleNotify = async () => {
    if (notify === "unsupported") return;
    if (notify === "on") {
      disableNotifications();
      setNotify(currentNotifyState());
      showToast("已关闭系统通知");
      return;
    }
    const next = await enableNotifications();
    setNotify(next);
    showToast(
      next === "on"
        ? "已开启系统通知：新任务进入收件箱时会弹出系统提醒"
        : next === "denied"
          ? "系统通知被浏览器拒绝，请在站点权限里允许"
          : "未开启系统通知",
    );
  };

  const doneCount = project ? project.tasks.filter((task) => task.status === "done").length : 0;
  // 对话页头部显示当前指挥会话名，避免必须展开侧栏才知道自己在哪个会话里。
  const activeConversationTitle = useMemo(() => {
    if (!project) return "";
    const { list, active } = loadConversations(project);
    return list.find((item) => item.id === active)?.title || "默认会话";
  }, [project, convTick]);

  // 调度会话侧栏当前的目标项目与任务（worktree 工作区才有任务）。
  const chatProject = useMemo(
    () => (chatTarget ? projects.find((item) => item.path === chatTarget.projectPath) ?? null : null),
    [projects, chatTarget],
  );
  const chatTask = useMemo(() => {
    if (chatTarget?.kind !== "worktree") return null;
    return chatProject?.tasks.find((task) => task.id === chatTarget.taskId) ?? null;
  }, [chatProject, chatTarget]);
  const chatTitle = chatTarget?.kind === "todoManager"
    ? `${chatProject?.name ?? "项目"} / 待办管理`
    : chatTarget?.kind === "todo"
      ? `${chatProject?.name ?? "项目"} / ${chatTarget.title}`
      : chatTarget?.kind === "worktree"
        ? `${chatProject?.name ?? "项目"} / ${chatTask?.title ?? "worktree"}`
        : chatProject
          ? `${chatProject.name} / ${activeConversationTitle}`
          : "调度会话";

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[color:var(--color-surface)]">
      {/* 顶部命令栏单独占满整行，侧栏与内容都排在它下面。 */}
      <TopBar
        view={view}
        project={project}
        breadcrumb={
          chatTarget && project
            ? chatTarget.kind === "worktree"
              ? chatTask?.title ?? "worktree 调度会话"
              : activeConversationTitle
            : null
        }
        doneCount={doneCount}
        connectionState={state}
        onReconnect={reconnect}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
        mobileSidebarOpen={mobileSidebarOpen}
        onNavigate={navigate}
        inboxCount={inboxCount}
        notifyState={notify}
        onToggleNotify={toggleNotify}
        onOpenTodoChat={openTodoChat}
        onOpenTodoManager={openTodoManager}
        leftOpen={leftOpen}
        onToggleLeft={() => setLeftOpen((open) => !open)}
        rightOpen={view === "map" ? rightDrawerOpen : rightOpen}
        onToggleRight={() => {
          // 地图画布右侧已被会话详情占用：顶栏开关改为打开浮层抽屉，按钮不再消失。
          if (view === "map") setRightDrawerOpen((open) => !open);
          else setRightOpen((open) => !open);
        }}
        onOpenRightDrawer={() => setRightDrawerOpen(true)}
        showRightToggle
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 工作区侧栏；手机通过顶栏抽屉打开，桌面可用顶栏开关收起。详情是右侧抽屉，不占用左栏。 */}
        {leftOpen && (
          <div className="hidden h-full shrink-0 border-r border-[color:var(--color-edge)] md:block">
            <Sidebar
              projects={projects}
              activePath={project?.path ?? null}
              activeTaskId={chatTarget?.kind === "worktree" ? chatTarget.taskId : selectedTaskId}
              onSelectProject={selectProject}
              onOpenWorkspace={openWorkspaceChat}
              onOpenTask={openWorkspaceTask}
              onAddHint={addHint}
              onAddWorkspace={() => setAddWorkspaceOpen(true)}
              onAddTask={openProjectChat}
            />
          </div>
        )}

        <div className="flex min-w-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {project?.error && (
              <div className="border-b border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger-tint)] px-4 py-2 text-meta text-[color:var(--color-danger)]">
                项目 {project.name} 的数据库读不出来：{project.error}
              </div>
            )}

            {/* 看板即对话模块的工作区视图：任务 worktree 按运行中 / 空闲 / 异常分组。 */}
            {view === "board" && (
              <div className="flex min-h-0 flex-1 flex-col">
                {showPlaceholder ? (
                  <WorkspacePlaceholder state={state} onRetry={reconnect} />
                ) : (
                  <WorkspaceBoard
                    projects={projects}
                    activeTaskId={chatTarget?.kind === "worktree" ? chatTarget.taskId : selectedTaskId}
                    recent={sessions.recent}
                    onOpenWorkspace={openWorkspaceChat}
                    onOpenTask={openWorkspaceTask}
                  />
                )}
              </div>
            )}

            {view === "inbox" && (              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3">
                {showPlaceholder ? (
                  <WorkspacePlaceholder state={state} onRetry={reconnect} />
                ) : project ? (
                  <Inbox project={project} selectedId={selectedTaskId} onOpen={openTask} />
                ) : (
                  <div className="grid h-full place-items-center text-ui text-[color:var(--color-muted)]">没有可展示的项目</div>
                )}
              </div>
            )}

            {/* 统计与会话合并为同一页：任务指标在上，会话明细在下。 */}
            {view === "stats" && (showPlaceholder
              ? <WorkspacePlaceholder state={state} onRetry={reconnect} />
              : (
                <div className="min-h-0 flex-1 overflow-y-auto">
                  <StatsPage project={project} />
                  <SessionsPage
                    onOpenConversation={openConversation}
                    onOpenProject={selectProject}
                    onOpenTask={openSessionTask}
                  />
                </div>
              ))}
            {view === "map" && (showPlaceholder
              ? <WorkspacePlaceholder state={state} onRetry={reconnect} />
              : (
                <SessionMap
                  project={project}
                  onOpenConversation={openConversationPanel}
                  onToast={showToast}
                />
              ))}

            {view === "settings" && (showPlaceholder
              ? <WorkspacePlaceholder state={state} onRetry={reconnect} />
              : <SettingsPage project={project} />)}

            {view === "repos" && (showPlaceholder
              ? <WorkspacePlaceholder state={state} onRetry={reconnect} />
              : <ReposPage projects={projects} activePath={project?.path ?? null} onSelect={selectProject} />)}
            {view === "mcp" && <McpPage />}
          </div>

          {/* 右侧上下文面板在所有页面常驻：宽度、开关与选中 tab 都持久化。 */}
          {!showPlaceholder && rightOpen && view !== "map" && (
            <aside className="hidden shrink-0 lg:flex" style={{ width: rightWidth }}>
              <RightSidebar
                project={project}
                activeTaskId={chatTarget?.kind === "worktree" ? chatTarget.taskId : selectedTaskId}
                width={rightWidth}
                onWidthChange={setRightWidth}
                onToggle={() => setRightOpen(false)}
              />
            </aside>
          )}
        </div>
      </div>

      {/* 窄屏右侧面板抽屉；地图视图没有内联面板，任何宽度都用抽屉。 */}
      {project && rightDrawerOpen && (
        <div className={`fixed inset-0 z-40 ${view !== "map" ? "lg:hidden" : ""}`}>
          <button
            type="button"
            aria-label="关闭右侧面板"
            onClick={() => setRightDrawerOpen(false)}
            className="absolute inset-0 bg-black/35 backdrop-blur-[1px]"
          />
          <div className="absolute inset-y-0 right-0 flex w-[340px] max-w-[88vw] shadow-popover">
            <RightSidebar
              project={project}
              activeTaskId={chatTarget?.kind === "worktree" ? chatTarget.taskId : selectedTaskId}
              width={340}
              onWidthChange={() => undefined}
              onToggle={() => setRightDrawerOpen(false)}
              resizable={false}
            />
          </div>
        </div>
      )}

      {/* 调度会话侧栏：工作区看板点文件夹后打开；隐藏时仍保持挂载，切页不丢流式消息。 */}
      <div
        data-testid="scheduler-chat-panel"
        className={[
          "fixed inset-0 z-40 flex-col overflow-hidden border-[color:var(--color-edge)] bg-[color:var(--color-surface)] shadow-popover lg:bottom-0 lg:left-auto lg:right-0 lg:top-10 lg:w-[640px] lg:max-w-[58vw] lg:border-l",
          chatTarget ? "flex" : "hidden",
        ].join(" ")}
      >
        <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[color:var(--color-edge)] px-3">
          <div className="min-w-0">
            <div className="truncate text-ui font-medium text-[color:var(--color-ink)]">{chatTitle}</div>
            {chatTarget?.kind === "worktree" ? (
              <div
                className="flex min-w-0 items-center gap-2 text-meta text-[color:var(--color-faint)]"
                title={chatTarget.worktreePath}
              >
                <span className="truncate font-mono">{chatTarget.worktreePath}</span>
                {chatTask && (chatTask.status === "running" || chatTask.status === "review") && (
                  <span className="shrink-0 text-[color:var(--color-accent)]">任务执行中</span>
                )}
              </div>
            ) : chatTarget?.kind === "todo" ? (
              <div className="truncate text-meta text-[color:var(--color-faint)]">待办会话 · 交给 AI 执行</div>
            ) : chatTarget?.kind === "todoManager" ? (
              <div className="truncate text-meta text-[color:var(--color-faint)]">待办管理会话 · 统一管理所有待办</div>
            ) : (
              <div className="text-meta text-[color:var(--color-faint)]">调度会话</div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setChatTarget(null)}
            aria-label="关闭调度会话"
            className="ml-auto rounded-[8px] px-2 py-1 text-lg leading-none text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
          >
            ×
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">
          {projects.length > 0 ? (
            projects.map((item) => (
              <div
                key={`project:${item.path}`}
                className={
                  chatTarget?.kind === "project" && chatTarget.projectPath === item.path
                    ? "flex min-h-0 flex-1 flex-col"
                    : "hidden"
                }
              >
                <ChatWorkspace project={item} />
              </div>
            ))
          ) : (
            <ChatWorkspace project={null} />
          )}
          {/* worktree 调度会话：打开过就保持挂载，切走再切回不丢草稿与流式输出。 */}
          {Object.values(worktreeChats).map((target) => {
            const targetProject = projects.find((item) => item.path === target.projectPath) ?? null;
            const visible = chatTarget?.kind === "worktree" && chatTarget.taskId === target.taskId;
            return (
              <div
                key={`worktree:${target.taskId}`}
                className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"}
              >
                <Chat
                  project={targetProject}
                  conversationId={target.conversationId}
                  cwd={target.worktreePath}
                />
              </div>
            );
          })}
          {/* 待办会话：每条待办独立上下文，首次打开时把标题带进草稿。 */}
          {Object.values(todoChats).map((target) => {
            const targetProject = projects.find((item) => item.path === target.projectPath) ?? null;
            const visible = chatTarget?.kind === "todo" && chatTarget.todoId === target.todoId;
            return (
              <div
                key={`todo:${target.todoId}`}
                className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"}
              >
                <Chat
                  project={targetProject}
                  conversationId={target.conversationId}
                  cwd={targetProject?.path}
                  initialDraft={`这条待办：${target.title}\n请帮我拆解成可执行的步骤，能直接动手就动手。`}
                />
              </div>
            );
          })}
          {/* 待办管理会话：每个项目只有一条，固定 conversationId 保证唯一。 */}
          {Object.values(todoManagerChats).map((target) => {
            const targetProject = projects.find((item) => item.path === target.projectPath) ?? null;
            const visible =
              chatTarget?.kind === "todoManager" && chatTarget.projectPath === target.projectPath;
            return (
              <div
                key={`todo-manager:${target.projectPath}`}
                className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"}
              >
                <Chat
                  project={targetProject}
                  conversationId={target.conversationId}
                  cwd={targetProject?.path}
                  initialDraft={
                    "帮我梳理现在的待办：按优先级排序，指出今天最该做的三件事，必要时把它们转成任务。"
                  }
                />
              </div>
            );
          })}
        </div>
      </div>

      {project && selectedTaskId && (
        <TaskDetail
          project={project}
          taskId={selectedTaskId}
          onClose={() => setSelectedTaskId(null)}
        />
      )}

      {mobileSidebarOpen && !(project && selectedTaskId) && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-label="关闭工作区侧栏"
            onClick={() => setMobileSidebarOpen(false)}
            className="absolute inset-0 bg-black/35 backdrop-blur-[1px]"
          />
          <div className="relative h-full w-[268px] max-w-[calc(100vw-24px)] shadow-popover">
            <Sidebar
              projects={projects}
              activePath={project?.path ?? null}
              activeTaskId={chatTarget?.kind === "worktree" ? chatTarget.taskId : selectedTaskId}
              onSelectProject={selectProject}
              onOpenWorkspace={openWorkspaceChat}
              onOpenTask={openWorkspaceTask}
              onAddHint={addHint}
              onAddWorkspace={() => setAddWorkspaceOpen(true)}
              onAddTask={openProjectChat}
            />
          </div>
        </div>
      )}

      {addWorkspaceOpen && (
        <AddWorkspaceDialog
          onClose={() => setAddWorkspaceOpen(false)}
          onAdded={workspaceAdded}
        />
      )}

      {toast && (
        <div
          role="status"
          className="bl-popover bl-fade-in fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-start gap-3 px-4 py-2.5"
        >
          <span className="text-ui leading-5 text-[color:var(--color-ink)]">{toast}</span>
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
