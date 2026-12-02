import type { ProjectEntry, Todo } from "../lib/api";
import { cn } from "../lib/utils";
import type { NotifyState } from "../lib/notifications";
import { MODE_LABEL, useThemeMode } from "../lib/theme";
import { Monitor, Moon, Sun } from "lucide-react";
import { TodoMenu } from "./TodoMenu";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

/**
 * 顶部命令栏：主视图导航为 看板 / 收件箱 / 统计。
 * 看板即对话模块的工作区视图，会话明细已并入统计；
 * 右侧保留仓库、MCP、设置等跨视图入口与左右侧栏开关。
 */
export type NavView = "board" | "inbox" | "stats" | "map" | "settings" | "repos" | "mcp";
export interface TopBarProps {
  view: NavView;
  project: ProjectEntry | null;
  breadcrumb: string | null;
  doneCount: number;
  connectionState: "connecting" | "live" | "offline";
  onReconnect: () => void;
  onOpenPalette: () => void;
  onOpenMobileSidebar: () => void;
  mobileSidebarOpen: boolean;
  onNavigate: (view: NavView) => void;
  inboxCount: number;
  notifyState: NotifyState;
  onToggleNotify: () => void;
  onOpenTodoChat: (todo: Todo) => void;
  onOpenTodoManager: () => void;
  leftOpen: boolean;
  onToggleLeft: () => void;
  rightOpen: boolean;
  onToggleRight: () => void;
  onOpenRightDrawer: () => void;
  showRightToggle: boolean;
}

interface Entry {
  view: NavView;
  label: string;
  icon: React.ReactNode;
}

/** 主视图导航（取代原来的最左侧图标轨）。 */
const MAIN_NAV: Entry[] = [
  {
    view: "board",
    label: "看板",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="3" y="4" width="5" height="16" rx="1.5" />
        <rect x="10" y="4" width="5" height="10" rx="1.5" />
        <rect x="17" y="4" width="4" height="7" rx="1.5" />
      </svg>
    ),
  },
  {
    view: "inbox",
    label: "收件箱",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M4 13l2.2-7.2A2 2 0 0 1 8.1 4.3h7.8a2 2 0 0 1 1.9 1.5L20 13" />
        <path d="M4 13v4.5A2 2 0 0 0 6 19.5h12a2 2 0 0 0 2-2V13h-5a3 3 0 0 1-6 0H4z" />
      </svg>
    ),
  },
  {
    view: "stats",
    label: "统计",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M4 20h16" />
        <rect x="6" y="11" width="3" height="7" rx="1" />
        <rect x="11" y="6" width="3" height="12" rx="1" />
        <rect x="16" y="8" width="3" height="10" rx="1" />
      </svg>
    ),
  },
  {
    view: "map",
    label: "地图",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <circle cx="6" cy="6" r="2.4" />
        <circle cx="18" cy="6" r="2.4" />
        <circle cx="12" cy="18" r="2.4" />
        <path d="M8.1 7.5 10.4 15.8M15.9 7.5 13.6 15.8" />
      </svg>
    ),
  },
];

/** 跨视图功能入口。 */
const ENTRIES: Entry[] = [
  {
    view: "repos",
    label: "仓库",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
      </svg>
    ),
  },
  {
    view: "mcp",
    label: "MCP",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M9 7V4M15 7V4" />
        <rect x="6" y="7" width="12" height="8" rx="2" />
        <path d="M12 15v3a2 2 0 0 1-2 2H8" />
      </svg>
    ),
  },
  {
    view: "settings",
    label: "设置",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </svg>
    ),
  },
];

const iconButton =
  "grid size-7 shrink-0 place-items-center rounded-[8px] text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]";

/** 三态主题开关：跟随系统 → 浅色 → 深色 循环 */
function ThemeToggle() {
  const { mode, cycle } = useThemeMode();
  const Icon = mode === "light" ? Sun : mode === "dark" ? Moon : Monitor;
  return (
    <button
      type="button"
      onClick={cycle}
      aria-label={`主题：${MODE_LABEL[mode]}，点击切换`}
      title={`主题：${MODE_LABEL[mode]}（点击切换）`}
      className={cn(iconButton, "hidden md:grid")}
    >
      <Icon size={14} strokeWidth={2} aria-hidden />
    </button>
  );
}

export function TopBar({
  view,
  project,
  breadcrumb,
  doneCount,
  connectionState,
  onReconnect,
  onOpenPalette,
  onOpenMobileSidebar,
  mobileSidebarOpen,
  onNavigate,
  inboxCount,
  notifyState,
  onToggleNotify,
  onOpenTodoChat,
  onOpenTodoManager,
  leftOpen,
  onToggleLeft,
  rightOpen,
  onToggleRight,
  onOpenRightDrawer,
  showRightToggle,
}: TopBarProps) {
  // 主视图导航按参考截图紧凑排列，功能入口共用同一种按钮样式。
  const navButton = (entry: Entry) => {
    const active = view === entry.view;
    return (
      <button
        key={entry.view}
        type="button"
        onClick={() => onNavigate(entry.view)}
        title={entry.label}
        aria-label={
          entry.view === "inbox" && inboxCount > 0
            ? `收件箱，${inboxCount} 条待处理`
            : entry.label
        }
        aria-current={active ? "page" : undefined}
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-ui transition-colors",
          active
            ? "bg-[color:var(--color-accent-tint)] font-medium text-[color:var(--color-accent-deep)]"
            : "text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
        )}
      >
        <span className="relative flex shrink-0 items-center">
          {entry.icon}
          {entry.view === "inbox" && inboxCount > 0 && (
            <span
              aria-hidden
              className="absolute -right-1.5 -top-1.5 min-w-[14px] rounded-full bg-[color:var(--color-accent)] px-1 text-center text-micro font-medium leading-[14px] text-[color:var(--color-accent-ink)]"
            >
              {inboxCount > 99 ? "99+" : inboxCount}
            </span>
          )}
        </span>
        <span className="hidden md:inline">{entry.label}</span>
      </button>
    );
  };

  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[color:var(--color-edge)] bg-[color:var(--color-surface)] px-2 sm:px-4">
      <button
        type="button"
        onClick={onOpenMobileSidebar}
        aria-label="打开工作区侧栏"
        aria-expanded={mobileSidebarOpen}
        className={cn(iconButton, "md:hidden")}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
        </svg>
      </button>

      {/* 主视图导航：按参考截图紧凑排列，刷新与切页都不移动 */}
      <div
        role="group"
        aria-label="视图导航"
        className="flex min-w-0 shrink items-center gap-0.5 overflow-x-auto"
      >
        {MAIN_NAV.map((entry) => navButton(entry))}
      </div>

      <span aria-hidden className="hidden h-4 w-px shrink-0 bg-[color:var(--color-edge)] md:inline-block" />

      {/* 项目状态徽标：项目切换改由侧栏文件夹完成 */}
      <div className="flex min-w-0 shrink-0 items-center gap-1.5">
        <span className="hidden w-[76px] shrink-0 justify-center sm:flex">
          {project ? <Badge tone="neutral" size="sm">{project.tasks.length} 张卡</Badge> : null}
        </span>

        <span className="hidden w-[84px] shrink-0 justify-center lg:flex">
          {project && doneCount > 0 ? <Badge tone="green" size="sm">完成 {doneCount}</Badge> : null}
        </span>

        <span
          className="hidden w-[200px] shrink-0 truncate text-meta text-[color:var(--color-muted)] 2xl:block"
          title={breadcrumb ?? undefined}
        >
          {breadcrumb ? (
            <>
              <span className="text-[color:var(--color-faint)]">/</span> {breadcrumb}
            </>
          ) : null}
        </span>
      </div>

      <button
        type="button"
        onClick={onOpenPalette}
        aria-label="搜索任务"
        className="ml-auto flex h-7 w-7 shrink-0 items-center justify-center gap-2 rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-1.5 text-ui text-[color:var(--color-faint)] transition-colors hover:border-[color:var(--color-edge-2)] hover:text-[color:var(--color-muted)] sm:mx-auto sm:w-[240px] sm:justify-start sm:px-2.5"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <span className="hidden flex-1 text-left sm:inline">搜索</span>
        <kbd className="hidden rounded-[4px] border border-[color:var(--color-edge)] px-1 text-micro sm:inline">Ctrl K</kbd>
      </button>

      <div className="flex shrink-0 items-center gap-1.5 sm:ml-auto">
        <div role="group" aria-label="功能入口" className="flex items-center gap-0.5">
          {ENTRIES.map((entry) => navButton(entry))}
        </div>

        <TodoMenu project={project} onOpenChat={onOpenTodoChat} onOpenManager={onOpenTodoManager} />

        <span aria-hidden className="mx-0.5 hidden h-4 w-px bg-[color:var(--color-edge)] md:inline-block" />

        {notifyState !== "unsupported" && (
          <button
            type="button"
            onClick={onToggleNotify}
            aria-label={
              notifyState === "on"
                ? "关闭系统通知"
                : notifyState === "denied"
                  ? "系统通知已被拒绝"
                  : "开启系统通知"
            }
            aria-pressed={notifyState === "on"}
            title={
              notifyState === "on"
                ? "系统通知已开启"
                : notifyState === "denied"
                  ? "系统通知被浏览器拒绝，请在站点权限里允许"
                  : "开启系统通知（Windows 通知中心）"
            }
            className={cn(
              iconButton,
              "hidden md:grid",
              notifyState === "on" && "text-[color:var(--color-accent)]",
            )}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
              <path d="M10.3 20a2 2 0 0 0 3.4 0" />
            </svg>
          </button>
        )}

        <ThemeToggle />

        <button
          type="button"
          onClick={onToggleLeft}
          aria-label={leftOpen ? "收起左侧栏" : "展开左侧栏"}
          aria-pressed={leftOpen}
          className={cn(iconButton, "hidden md:grid")}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
          </svg>
        </button>

        {/* 右侧上下文面板开关：桌面折叠 / 窄屏抽屉，所有页面都保留固定槽位 */}
        <span className="hidden w-7 shrink-0 justify-center lg:flex">
          {showRightToggle ? (
            <button
              type="button"
              onClick={onToggleRight}
              aria-label={rightOpen ? "收起右侧面板" : "展开右侧面板"}
              aria-pressed={rightOpen}
              className={iconButton}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M15 4v16" />
              </svg>
            </button>
          ) : null}
        </span>
        <span className="w-7 shrink-0 lg:hidden">
          {showRightToggle ? (
            <button
              type="button"
              onClick={onOpenRightDrawer}
              aria-label="打开右侧面板"
              className={iconButton}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M15 4v16" />
              </svg>
            </button>
          ) : null}
        </span>

        {connectionState === "offline" && <Button variant="ghost" onClick={onReconnect}>重连</Button>}
      </div>
    </header>
  );
}
