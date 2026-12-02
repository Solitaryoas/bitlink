import type { ReactNode } from "react";
import { Archive, ArchiveRestore, ChevronsDown, ChevronsUp, ExternalLink, Focus, GitBranch, Layers } from "lucide-react";

import { cn } from "../../lib/utils";
import { CARD_W, FOLD_H, HEADER_H, TURN_H, type Point } from "./layout";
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

/**
 * 卡片悬浮动作：直接在地图上完成打开 / 聚焦 / 归档，
 * 不再需要先选中卡片、再操作右侧详情面板。
 * 按下与点击都要阻止冒泡，否则会被 MapCanvas 当成拖拽或选中。
 */
function CardAction({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        "grid size-[22px] place-items-center rounded-[5px] transition-colors hover:bg-[color:var(--color-hover)]",
        active
          ? "text-[color:var(--color-accent-deep)]"
          : "text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]",
      )}
    >
      {children}
    </button>
  );
}

export function ConversationCard({
  node,
  position,
  selected,
  active,
  focused,
  collapsed,
  hasChildren,
  onSelect,
  onToggleCollapse,
  onOpen,
  onFocus,
  onArchive,
  onBranch,
  folded,
  onToggleFold,
}: {
  node: ConversationNode;
  position: Point;
  selected: boolean;
  active: boolean;
  focused: boolean;
  collapsed: boolean;
  hasChildren: boolean;
  onSelect: () => void;
  onToggleCollapse: () => void;
  onOpen: () => void;
  onFocus: () => void;
  onArchive: () => void;
  onBranch: () => void;
  folded: boolean;
  onToggleFold: () => void;
}) {
  const { meta, turns } = node;
  const pending = turns.filter((turn) => turn.status === "streaming" || turn.status === "queued").length;
  const lastDone = [...turns].reverse().find((turn) => turn.assistant?.done && !turn.orphan);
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
        "group/card absolute cursor-grab touch-none select-none overflow-visible rounded-[12px] border bg-[color:var(--color-panel)] px-3 py-2 shadow-card transition-shadow active:cursor-grabbing",
        selected
          ? "border-[color:var(--color-accent)] ring-2 ring-[color:var(--color-accent)]/25"
          : "border-[color:var(--color-edge)] hover:shadow-popover",
        node.archived && "opacity-60",
      )}
    >
      {active && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-[color:var(--color-accent)]" />}

      {/* 悬浮动作：默认隐藏，不占标题行空间 */}
      <div className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-[6px] bg-[color:var(--color-panel)]/95 p-0.5 opacity-0 shadow-sm ring-1 ring-[color:var(--color-edge)] transition-opacity duration-150 group-hover/card:opacity-100 group-focus-within/card:opacity-100">
        <CardAction label="打开会话" onClick={onOpen}>
          <ExternalLink className="size-3.5" strokeWidth={2} aria-hidden />
        </CardAction>
        <CardAction label={focused ? "取消聚焦" : "聚焦会话"} active={focused} onClick={onFocus}>
          <Focus className="size-3.5" strokeWidth={2} aria-hidden />
        </CardAction>
        <CardAction label={node.archived ? "移出归档" : "归档会话"} onClick={onArchive}>
          {node.archived
            ? <ArchiveRestore className="size-3.5" strokeWidth={2} aria-hidden />
            : <Archive className="size-3.5" strokeWidth={2} aria-hidden />}
        </CardAction>
        {lastDone && (
          <CardAction label="从最新回答分支" onClick={onBranch}>
            <GitBranch className="size-3.5" strokeWidth={2} aria-hidden />
          </CardAction>
        )}
        {turns.length > 0 && (
          <CardAction label={folded ? "展开轮次" : "折叠轮次"} onClick={onToggleFold}>
            {folded
              ? <ChevronsDown className="size-3.5" strokeWidth={2} aria-hidden />
              : <ChevronsUp className="size-3.5" strokeWidth={2} aria-hidden />}
          </CardAction>
        )}
      </div>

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

/**
 * 折叠后的轮次摘要卡：磁吸成一张薄卡，占位从 N×84px 收到 40px；
 * 点「展开 N 轮」恢复轮次卡（含用户手动拖过的坐标）。
 */
export function FoldedTurnsCard({
  node,
  position,
  onExpand,
}: {
  node: ConversationNode;
  position: Point;
  onExpand: () => void;
}) {
  const pending = node.turns.filter((turn) => turn.status === "streaming" || turn.status === "queued").length;
  return (
    <div
      style={{ left: position.x, top: position.y, width: CARD_W, height: FOLD_H }}
      className="absolute flex items-center gap-2 rounded-[10px] border border-dashed border-[color:var(--color-edge-2)] bg-[color:var(--color-panel)]/80 px-3 text-micro text-[color:var(--color-muted)]"
    >
      <Layers className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />
      <span className="min-w-0 truncate">
        {node.turns.length} 轮已折叠
        {pending > 0 ? ` · ${pending} 条进行中` : ""}
      </span>
      <button
        type="button"
        aria-label={`展开 ${node.turns.length} 轮`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onExpand();
        }}
        className="ml-auto shrink-0 rounded-[5px] px-1.5 py-0.5 text-micro font-medium text-[color:var(--color-accent-deep)] transition-colors hover:bg-[color:var(--color-accent-tint)]"
      >
        展开
      </button>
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
  onBranch,
}: {
  node: TurnNode;
  position: Point;
  selected: boolean;
  collapsed: boolean;
  hasChildren: boolean;
  onSelect: () => void;
  onToggleCollapse: () => void;
  onBranch: () => void;
}) {
  const { turn } = node;
  const preview = turn.assistant?.text?.replace(/\s+/g, " ").trim() ?? "";
  const toolCount = turn.assistant?.tools.length ?? 0;
  const branchable = Boolean(turn.assistant?.done && !turn.orphan);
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
        "group/card absolute cursor-grab touch-none select-none overflow-visible rounded-[12px] border bg-[color:var(--color-panel)] px-3 py-2 shadow-sm transition-shadow active:cursor-grabbing",
        selected
          ? "border-[color:var(--color-accent)] ring-2 ring-[color:var(--color-accent)]/25"
          : "border-[color:var(--color-edge)] hover:shadow-card",
      )}
    >
      {branchable && (
        <div className="absolute right-1.5 top-1.5 flex items-center rounded-[6px] bg-[color:var(--color-panel)]/95 p-0.5 opacity-0 shadow-sm ring-1 ring-[color:var(--color-edge)] transition-opacity duration-150 group-hover/card:opacity-100 group-focus-within/card:opacity-100">
          <CardAction label="从此轮分支" onClick={onBranch}>
            <GitBranch className="size-3.5" strokeWidth={2} aria-hidden />
          </CardAction>
        </div>
      )}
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
