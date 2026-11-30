import { useEffect, useMemo, useState } from "react";

import type { ProjectEntry, Task, TaskStatus } from "../lib/api";
import { COLUMN_ORDER, STATUS_META } from "./TaskCard";
import { parseBlockedBy } from "../lib/utils";
import { Button } from "./ui/button";

const NODE_W = 220;
const NODE_H = 64;
const GAP_X = 88;
const GAP_Y = 22;
const PAD = 32;

const STATUS_COLOR: Record<TaskStatus, string> = {
  ready: "#94a3b8",
  running: "var(--color-accent)",
  review: "#8b5cf6",
  done: "#10b981",
  failed: "#f43f5e",
  blocked: "#f59e0b",
  cancelled: "#64748b",
};

interface GraphNode {
  task: Task;
  level: number;
  x: number;
  y: number;
}

interface GraphLayout {
  nodes: Map<string, GraphNode>;
  deps: Map<string, string[]>;
  cycleIds: Set<string>;
  width: number;
  height: number;
}

function buildLayout(tasks: Task[]): GraphLayout {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const deps = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();

  for (const task of tasks) {
    const list = parseBlockedBy(task.blocked_by).filter((id) => byId.has(id));
    deps.set(task.id, list);
    for (const dep of list) {
      const bucket = dependents.get(dep) ?? [];
      bucket.push(task.id);
      dependents.set(dep, bucket);
    }
  }

  const indegree = new Map<string, number>();
  for (const task of tasks) indegree.set(task.id, deps.get(task.id)?.length ?? 0);

  const level = new Map<string, number>();
  const queue: string[] = [];
  for (const task of tasks) {
    if ((indegree.get(task.id) ?? 0) === 0) {
      level.set(task.id, 0);
      queue.push(task.id);
    }
  }

  while (queue.length > 0) {
    const id = queue.shift()!;
    const current = level.get(id) ?? 0;
    for (const child of dependents.get(id) ?? []) {
      level.set(child, Math.max(level.get(child) ?? 0, current + 1));
      const next = (indegree.get(child) ?? 1) - 1;
      indegree.set(child, next);
      if (next === 0) queue.push(child);
    }
  }

  // 环依赖的卡不会被 Kahn 排出层级：统一放到最后一列并标记，而不是让它们消失。
  const cycleIds = new Set(tasks.filter((task) => (indegree.get(task.id) ?? 0) > 0).map((task) => task.id));
  let maxLevel = Math.max(0, ...Array.from(level.values()));
  if (cycleIds.size > 0) {
    maxLevel += 1;
    for (const id of cycleIds) level.set(id, maxLevel);
  }

  const groups = new Map<number, Task[]>();
  for (const task of tasks) {
    const index = level.get(task.id) ?? 0;
    const bucket = groups.get(index) ?? [];
    bucket.push(task);
    groups.set(index, bucket);
  }

  const statusOrder = new Map<TaskStatus, number>(
    COLUMN_ORDER.map((status, index) => [status, index] as [TaskStatus, number]),
  );
  for (const bucket of groups.values()) {
    bucket.sort((left, right) => (statusOrder.get(left.status) ?? 9) - (statusOrder.get(right.status) ?? 9));
  }

  const nodes = new Map<string, GraphNode>();
  const maxCount = Math.max(0, ...Array.from(groups.values()).map((bucket) => bucket.length));
  const maxLevelUsed = Math.max(0, ...Array.from(groups.keys()));
  const width = PAD * 2 + (maxLevelUsed + 1) * NODE_W + maxLevelUsed * GAP_X;
  const height = PAD * 2 + Math.max(1, maxCount) * NODE_H + Math.max(0, maxCount - 1) * GAP_Y;

  for (const [index, bucket] of groups) {
    bucket.forEach((task, row) => {
      nodes.set(task.id, {
        task,
        level: index,
        x: PAD + index * (NODE_W + GAP_X),
        y: PAD + row * (NODE_H + GAP_Y),
      });
    });
  }

  return { nodes, deps, cycleIds, width, height };
}

function GraphNodeView({
  node,
  cycle,
  onOpen,
}: {
  node: GraphNode;
  cycle: boolean;
  onOpen: (task: Task) => void;
}) {
  const meta = STATUS_META[node.task.status];
  const title = node.task.title.length > 26 ? `${node.task.title.slice(0, 26)}…` : node.task.title;
  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={`${node.task.title}：${meta.label}`}
      transform={`translate(${node.x} ${node.y})`}
      onClick={() => onOpen(node.task)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(node.task);
        }
      }}
      className="cursor-pointer"
    >
      <title>{node.task.title}</title>
      <rect
        width={NODE_W}
        height={NODE_H}
        rx={8}
        fill="var(--color-panel)"
        stroke={cycle ? "#f59e0b" : "var(--color-edge)"}
        strokeWidth={1}
        strokeDasharray={cycle ? "4 3" : undefined}
      />
      <rect x={0} y={0} width={4} height={NODE_H} rx={2} fill={STATUS_COLOR[node.task.status]} />
      <circle cx={18} cy={22} r={4} fill={STATUS_COLOR[node.task.status]} />
      <text x={28} y={26} fontSize={13} fontWeight={500} fill="var(--color-ink)">
        {title}
      </text>
      <text x={18} y={48} fontSize={11} fill="var(--color-muted)">
        {meta.label} · {node.task.id.slice(0, 8)}
        {node.task.priority ? ` · P${node.task.priority}` : ""}
      </text>
    </g>
  );
}

/**
 * 项目级依赖图：从上游依赖指向下游任务。
 *
 * 布局是分层 DAG（Kahn 拓扑层），环依赖放最后一列并用虚线框标出；
 * 只做只读展示与跳转，不在这里改状态。
 */
export function DependencyGraph({
  project,
  onClose,
  onOpen,
}: {
  project: ProjectEntry;
  onClose: () => void;
  onOpen: (task: Task) => void;
}) {
  const [hideDone, setHideDone] = useState(false);
  const tasks = useMemo(
    () =>
      hideDone
        ? project.tasks.filter((task) => task.status !== "done" && task.status !== "cancelled")
        : project.tasks,
    [project.tasks, hideDone],
  );
  const layout = useMemo(() => buildLayout(tasks), [tasks]);
  const nodes = Array.from(layout.nodes.values());

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-2 backdrop-blur-[2px]"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="任务依赖图"
        className="flex h-full max-h-[calc(100vh-16px)] w-full max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-surface)] shadow-[0_16px_48px_rgba(20,20,19,0.22)]"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex flex-wrap items-center gap-3 border-b border-[color:var(--color-edge)] px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[color:var(--color-ink)]">依赖图</h2>
            <p className="mt-0.5 text-[12px] text-[color:var(--color-muted)]">
              箭头从上游依赖指向下游任务；点卡片打开详情，Esc 关闭。
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {layout.cycleIds.size > 0 && (
              <span className="text-[12px] text-amber-700 dark:text-amber-300">
                {layout.cycleIds.size} 张卡无法排出依赖顺序（环依赖或受其阻塞）
              </span>
            )}
            <button
              type="button"
              onClick={() => setHideDone((value) => !value)}
              aria-pressed={hideDone}
              className="rounded-[6px] border border-[color:var(--color-edge)] px-2.5 py-1 text-[12px] text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
            >
              {hideDone ? "显示已完成" : "隐藏已完成"}
            </button>
            <Button variant="ghost" onClick={onClose}>关闭</Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto p-4">
          {nodes.length === 0 ? (
            <div className="grid h-full place-items-center text-[13px] text-[color:var(--color-muted)]">
              没有可展示的任务卡
            </div>
          ) : (
            <svg
              role="img"
              aria-label="任务依赖图"
              width={layout.width}
              height={layout.height}
              className="mx-auto block"
            >
              <defs>
                <marker
                  id="dependency-arrow"
                  viewBox="0 0 10 10"
                  refX={9}
                  refY={5}
                  markerWidth={6}
                  markerHeight={6}
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--color-edge-2)" />
                </marker>
              </defs>
              {nodes.flatMap((node) =>
                (layout.deps.get(node.task.id) ?? []).map((depId) => {
                  const from = layout.nodes.get(depId);
                  if (!from) return null;
                  const x1 = from.x + NODE_W;
                  const y1 = from.y + NODE_H / 2;
                  const x2 = node.x;
                  const y2 = node.y + NODE_H / 2;
                  const bend = Math.max(40, (x2 - x1) / 2);
                  return (
                    <path
                      key={`${depId}-${node.task.id}`}
                      d={`M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
                      fill="none"
                      stroke="var(--color-edge-2)"
                      strokeWidth={1.5}
                      markerEnd="url(#dependency-arrow)"
                    />
                  );
                }),
              )}
              {nodes.map((node) => (
                <GraphNodeView
                  key={node.task.id}
                  node={node}
                  cycle={layout.cycleIds.has(node.task.id)}
                  onOpen={onOpen}
                />
              ))}
            </svg>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[color:var(--color-edge)] px-4 py-2 text-[12px] text-[color:var(--color-muted)]">
          {COLUMN_ORDER.map((status) => (
            <span key={status} className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ background: STATUS_COLOR[status] }} />
              {STATUS_META[status].label}
              <span className="tabular-nums text-[color:var(--color-faint)]">
                {tasks.filter((task) => task.status === status).length}
              </span>
            </span>
          ))}
        </footer>
      </div>
    </div>
  );
}
