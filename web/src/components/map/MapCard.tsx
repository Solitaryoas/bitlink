import { cn } from "../../lib/utils";
import { CARD_W, HEADER_H, TURN_H, type Point } from "./layout";
import type { ConversationNode, TurnNode, TurnStatus } from "./model";

/**
 * 地图上的两种卡片：会话头与轮次。
 * 拖动与选中由 MapCanvas 通过 data-map-card 统一接管。
 */

const STATUS_LABEL: Record<TurnStatus, string> = {
  done: "完成",
  streaming: "生成中",
  interrupted: "中断",
  failed: "失败",
  cancelled: "已停止",
  queued: "排队中",
  empty: "待回复",
};

const STATUS_TONE: Record<TurnStatus, string> = {
  done: "text-[color:var(--color-faint)]",
  streaming: "text-[color:var(--color-accent)]",
  interrupted: "text-[color:var(--color-warning)]",
  failed: "text-[color:var(--color-danger)]",
  cancelled: "text-[color:var(--color-muted)]",
  queued: "text-[color:var(--color-info)]",
  empty: "text-[color:var(--color-faint)]",
};

function clock(value?: number) {
  if (!value) return "";
  try {
    return new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function day(value: number) {
  try {
    return new Date(value).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
  } catch {
    return "";
  }
}

function CollapseButton({
  collapsed,
  onToggle,
  label,
}: {
  collapsed: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-label={collapsed ? `展开${label}` : `折叠${label}`}
      aria-expanded={!collapsed}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className="absolute -right-2 top-1/2 z-10 grid size-5 -translate-y-1/2 place-items-center rounded-full border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] text-meta text-[color:var(--color-muted)] shadow-sm transition-colors hover:text-[color:var(--color-ink)]"
    >
      {collapsed ? "+" : "−"}
    </button>
  );
}

export function ConversationCard({
  node,
  position,
  selected,
  active,
  collapsed,
  hasChildren,
  onSelect,
  onToggleCollapse,
}: {
  node: ConversationNode;
  position: Point;
  selected: boolean;
  active: boolean;
  collapsed: boolean;
  hasChildren: boolean;
  onSelect: () => void;
  onToggleCollapse: () => void;
}) {
  const { meta, turns } = node;
  const pending = turns.filter((turn) => turn.status === "streaming" || turn.status === "queued").length;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`会话：${meta.title}，${turns.length} 轮`}
      aria-pressed={selected}
      data-map-card={node.id}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      style={{ left: position.x, top: position.y, width: CARD_W, height: HEADER_H }}
      className={cn(
        "absolute cursor-grab touch-none select-none overflow-visible rounded-[12px] border bg-[color:var(--color-panel)] px-3 py-2 shadow-card transition-shadow active:cursor-grabbing",
        selected
          ? "border-[color:var(--color-accent)] ring-2 ring-[color:var(--color-accent)]/25"
          : "border-[color:var(--color-edge)] hover:shadow-popover",
        node.archived && "opacity-60",
      )}
    >
      {active && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-[color:var(--color-accent)]" />}
      <div className="flex items-center gap-1.5 pl-1">
        <span className="truncate text-title font-semibold text-[color:var(--color-ink)]">{meta.title}</span>
        {active && <span className="shrink-0 rounded-full bg-[color:var(--color-accent-tint)] px-1.5 text-micro text-[color:var(--color-accent-deep)]">当前</span>}
        {meta.branchFrom && <span className="shrink-0 rounded-full bg-[color:var(--color-hover)] px-1.5 text-micro text-[color:var(--color-muted)]">分支</span>}
        {node.archived && <span className="shrink-0 rounded-full bg-[color:var(--color-warning-tint)] px-1.5 text-micro text-[color:var(--color-warning)]">已归档</span>}
      </div>
      <div className="mt-1 flex items-center gap-2 pl-1 text-micro text-[color:var(--color-faint)]">
        <span>{turns.length} 轮</span>
        <span>·</span>
        <span>更新 {day(meta.lastUsedAt)}</span>
        {pending > 0 && <span className="text-[color:var(--color-accent)]">· {pending} 条进行中</span>}
      </div>
      {hasChildren && <CollapseButton collapsed={collapsed} onToggle={onToggleCollapse} label="分支" />}
    </div>
  );
}

export function TurnCard({
  node,
  position,
  selected,
  collapsed,
  hasChildren,
  onSelect,
  onToggleCollapse,
}: {
  node: TurnNode;
  position: Point;
  selected: boolean;
  collapsed: boolean;
  hasChildren: boolean;
  onSelect: () => void;
  onToggleCollapse: () => void;
}) {
  const { turn } = node;
  const preview = turn.assistant?.text?.replace(/\s+/g, " ").trim() ?? "";
  const toolCount = turn.assistant?.tools.length ?? 0;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`第 ${turn.index + 1} 轮：${turn.user.text.slice(0, 40)}`}
      aria-pressed={selected}
      data-map-card={node.id}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      style={{ left: position.x, top: position.y, width: CARD_W, height: TURN_H }}
      className={cn(
        "absolute cursor-grab touch-none select-none overflow-visible rounded-[12px] border bg-[color:var(--color-panel)] px-3 py-2 shadow-sm transition-shadow active:cursor-grabbing",
        selected
          ? "border-[color:var(--color-accent)] ring-2 ring-[color:var(--color-accent)]/25"
          : "border-[color:var(--color-edge)] hover:shadow-card",
      )}
    >
      <div className="flex items-center gap-1.5">
        <span className="rounded-full bg-[color:var(--color-hover)] px-1.5 text-micro font-medium text-[color:var(--color-muted)]">
          #{turn.index + 1}
        </span>
        <span className={cn("text-micro", STATUS_TONE[turn.status])}>{STATUS_LABEL[turn.status]}</span>
        {turn.user.context && (
          <span className="rounded-full bg-[color:var(--color-accent-tint)] px-1.5 text-micro text-[color:var(--color-accent-deep)]">含摘要</span>
        )}
        <span className="ml-auto shrink-0 text-micro text-[color:var(--color-faint)]">{clock(turn.user.at)}</span>
      </div>
      <div className="mt-1 line-clamp-2 break-words text-ui leading-[17px] text-[color:var(--color-ink)]">
        {turn.user.text || "（无提问内容）"}
      </div>
      <div className="mt-0.5 flex items-center gap-1.5 text-micro text-[color:var(--color-faint)]">
        <span className="line-clamp-1 min-w-0 flex-1">
          {preview || (turn.status === "streaming" ? "正在生成…" : turn.status === "queued" ? "等待当前回答完成" : "还没有回复")}
        </span>
        {toolCount > 0 && <span className="shrink-0">工具 {toolCount}</span>}
      </div>
      {hasChildren && <CollapseButton collapsed={collapsed} onToggle={onToggleCollapse} label="分支" />}
    </div>
  );
}
