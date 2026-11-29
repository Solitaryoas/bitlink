import { cn } from "../lib/utils";

/**
 * 图标轨（56px）：产品图标 + 四个导航项 + 底部本地机器图标。
 *
 * 只做视觉与导航切换，不承载任何业务状态；当前页由 App 通过 `view` 传入，
 * 点击只调用 `onNavigate`，URL 持久化由 App 负责。
 */
export type NavView = "board" | "inbox" | "chat" | "stats" | "settings";

interface NavItem {
  id: NavView;
  label: string;
  /** 用内联 SVG，不引图标库——保持零依赖。 */
  icon: (active: boolean) => React.ReactNode;
}

const strokeProps = (active: boolean) => ({
  fill: "none",
  stroke: "currentColor",
  strokeWidth: active ? 2 : 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
});

const NAV: NavItem[] = [
  {
    id: "board",
    label: "看板",
    icon: (active) => (
      <svg width="20" height="20" viewBox="0 0 24 24" {...strokeProps(active)}>
        <rect x="3" y="4" width="5" height="16" rx="1.5" />
        <rect x="10" y="4" width="5" height="10" rx="1.5" />
        <rect x="17" y="4" width="4" height="7" rx="1.5" />
      </svg>
    ),
  },
  {
    id: "inbox",
    label: "收件箱",
    icon: (active) => (
      <svg width="20" height="20" viewBox="0 0 24 24" {...strokeProps(active)}>
        <path d="M4 13l2.2-7.2A2 2 0 0 1 8.1 4.3h7.8a2 2 0 0 1 1.9 1.5L20 13" />
        <path d="M4 13v4.5A2 2 0 0 0 6 19.5h12a2 2 0 0 0 2-2V13h-5a3 3 0 0 1-6 0H4z" />
      </svg>
    ),
  },
  {
    id: "chat",
    label: "对话",
    icon: (active) => (
      <svg width="20" height="20" viewBox="0 0 24 24" {...strokeProps(active)}>
        <path d="M21 12a8 8 0 0 1-8 8H7l-3 3v-4.5A8 8 0 0 1 3 8" opacity={active ? 1 : 0.95} />
        <path d="M8 9h8M8 13h5" />
      </svg>
    ),
  },
  {
    id: "stats",
    label: "统计",
    icon: (active) => (
      <svg width="20" height="20" viewBox="0 0 24 24" {...strokeProps(active)}>
        <path d="M4 20h16" />
        <rect x="6" y="11" width="3" height="7" rx="1" />
        <rect x="11" y="6" width="3" height="12" rx="1" />
        <rect x="16" y="8" width="3" height="10" rx="1" />
      </svg>
    ),
  },
  {
    id: "settings",
    label: "设置",
    icon: (active) => (
      <svg width="20" height="20" viewBox="0 0 24 24" {...strokeProps(active)}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </svg>
    ),
  },
];

export function Rail({
  view,
  onNavigate,
}: {
  view: NavView;
  onNavigate: (view: NavView) => void;
}) {
  return (
    <nav className="flex h-full w-[56px] shrink-0 flex-col items-center border-r border-[color:var(--color-edge)] bg-[color:var(--color-panel)] py-3">
      <div className="mb-4 grid size-9 place-items-center rounded-lg bg-[color:var(--color-accent)] text-[15px] font-bold text-[color:var(--color-accent-ink)]">
        B
      </div>
      <ul className="flex flex-1 flex-col items-center gap-1">
        {NAV.map((item) => {
          const active = item.id === view;
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => onNavigate(item.id)}
                title={item.label}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "grid size-10 place-items-center rounded-lg transition-colors",
                  active
                    ? "bg-[color:var(--color-accent)]/12 text-[color:var(--color-accent)]"
                    : "text-[color:var(--color-muted)] hover:bg-black/5 hover:text-[color:var(--color-ink)] dark:hover:bg-white/5",
                )}
              >
                {item.icon(active)}
              </button>
            </li>
          );
        })}
      </ul>
      {/* 底部：本地机器图标（静态标识，表示连的是本机 daemon） */}
      <div
        className="grid size-10 place-items-center text-[color:var(--color-faint)]"
        title="本地机器"
        aria-label="本地机器"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" {...strokeProps(false)}>
          <rect x="3" y="4" width="18" height="12" rx="2" />
          <path d="M8 20h8M12 16v4" />
        </svg>
      </div>
    </nav>
  );
}
