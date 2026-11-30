import { cn } from "../lib/utils";

/**
 * 图标轨（56px）：品牌标 + 六个导航项 + 底部本地机器图标。
 *
 * 视觉参照 DSH 侧栏：无描边、与内容同画布，仅 hover 时浮出底板；激活项用
 * accent 洗色 + accent 图标。只做视觉与导航切换，URL 持久化由 App 负责。
 */
export type NavView = "board" | "inbox" | "chat" | "sessions" | "stats" | "settings";

interface NavItem {
  id: NavView;
  label: string;
  icon: (active: boolean) => React.ReactNode;
}

const stroke = (active: boolean) => ({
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
      <svg width="20" height="20" viewBox="0 0 24 24" {...stroke(active)}>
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
      <svg width="20" height="20" viewBox="0 0 24 24" {...stroke(active)}>
        <path d="M4 13l2.2-7.2A2 2 0 0 1 8.1 4.3h7.8a2 2 0 0 1 1.9 1.5L20 13" />
        <path d="M4 13v4.5A2 2 0 0 0 6 19.5h12a2 2 0 0 0 2-2V13h-5a3 3 0 0 1-6 0H4z" />
      </svg>
    ),
  },
  {
    id: "chat",
    label: "对话",
    icon: (active) => (
      <svg width="20" height="20" viewBox="0 0 24 24" {...stroke(active)}>
        <path d="M21 12a8 8 0 0 1-8 8H7l-3 3v-4.5A8 8 0 0 1 3 8" opacity={active ? 1 : 0.95} />
        <path d="M8 9h8M8 13h5" />
      </svg>
    ),
  },
  {
    id: "sessions",
    label: "会话",
    icon: (active) => (
      <svg width="20" height="20" viewBox="0 0 24 24" {...stroke(active)}>
        <rect x="3" y="4" width="18" height="16" rx="2.5" />
        <path d="M7 9.5l2.8 2.6L7 14.7" />
        <path d="M12.5 15h4.5" />
      </svg>
    ),
  },
  {
    id: "stats",
    label: "统计",
    icon: (active) => (
      <svg width="20" height="20" viewBox="0 0 24 24" {...stroke(active)}>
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
      <svg width="20" height="20" viewBox="0 0 24 24" {...stroke(active)}>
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
    <nav className="flex h-full w-[56px] shrink-0 flex-col items-center bg-[color:var(--color-panel-2)] py-3">
      <div
        className="mb-5 grid size-9 place-items-center rounded-[10px] bg-[color:var(--color-accent)] text-[15px] font-bold text-[color:var(--color-accent-ink)]"
        title="BitLink"
      >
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
                  "grid size-10 place-items-center rounded-[8px] transition-colors",
                  active
                    ? "bg-[color:var(--color-accent-tint)] text-[color:var(--color-accent)] dark:bg-[color:color-mix(in_srgb,var(--color-accent)_22%,transparent)] dark:text-[#9bb6ff]"
                    : "text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
                )}
              >
                {item.icon(active)}
              </button>
            </li>
          );
        })}
      </ul>
      <div
        className="grid size-10 place-items-center text-[color:var(--color-faint)]"
        title="本地机器"
        aria-label="本地机器"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" {...stroke(false)}>
          <rect x="3" y="4" width="18" height="12" rx="2" />
          <path d="M8 20h8M12 16v4" />
        </svg>
      </div>
    </nav>
  );
}
