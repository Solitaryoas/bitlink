import { Fragment, useEffect, useRef } from "react";

import { cn } from "../../lib/utils";
import {
  CARD_W,
  HEADER_H,
  ROW_GAP,
  boundsOf,
  fitBounds,
  nodeHeight,
  panBy,
  type Camera,
  type Point,
  zoomAt,
} from "./layout";
import { ConversationCard, FoldedTurnsCard, TurnCard } from "./MapCard";
import { convNodeId, type ConversationNode, type MapGraph, type MapNode, type TurnNode } from "./model";

/**
 * 画布：一个 transform 世界层 + 绝对定位卡片 + SVG 连线。
 * 所有坐标都是世界坐标，缩放/平移只改世界层的 transform。
 */

export interface FitCommand {
  id: number;
  ids?: Set<string>;
}

type Drag =
  | { kind: "pan"; startX: number; startY: number; camera: Camera; moved: boolean }
  | {
      kind: "node";
      nodeId: string;
      startX: number;
      startY: number;
      startPos: Point;
      camera: Camera;
      moved: boolean;
    }
  | null;

function edgePath(from: MapNode, to: MapNode, positions: Record<string, Point>, kind: "chain" | "branch") {
  const a = positions[from.id];
  const b = positions[to.id];
  if (!a || !b) return "";
  if (kind === "branch") {
    const x1 = a.x + CARD_W;
    const y1 = a.y + nodeHeight(from.id) / 2;
    const x2 = b.x;
    const y2 = b.y + nodeHeight(to.id) / 2;
    const curve = Math.max(48, Math.abs(x2 - x1) / 2);
    return `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`;
  }
  const x1 = a.x + CARD_W / 2;
  const y1 = a.y + nodeHeight(from.id);
  const x2 = b.x + CARD_W / 2;
  const y2 = b.y;
  return `M ${x1} ${y1} L ${x2} ${y2}`;
}

export function MapCanvas({
  graph,
  visible,
  positions,
  camera,
  onCameraChange,
  selected,
  activeConversationId,
  focusedConversationId,
  collapsed,
  folded,
  onSelect,
  onToggleCollapse,
  onToggleFold,
  onMoveNode,
  onOpenCard,
  onFocusCard,
  onArchiveCard,
  onBranchCard,
  onBranchTurn,
  fitCommand,
}: {
  graph: MapGraph;
  visible: Set<string>;
  positions: Record<string, Point>;
  camera: Camera;
  onCameraChange: (camera: Camera) => void;
  selected: string | null;
  activeConversationId: string;
  focusedConversationId: string | null;
  collapsed: Set<string>;
  folded: Set<string>;
  onSelect: (nodeId: string | null) => void;
  onToggleCollapse: (nodeId: string) => void;
  onToggleFold: (conversationId: string) => void;
  onMoveNode: (nodeId: string, point: Point) => void;
  onOpenCard: (node: ConversationNode) => void;
  onFocusCard: (node: ConversationNode) => void;
  onArchiveCard: (node: ConversationNode) => void;
  onBranchCard: (node: ConversationNode) => void;
  onBranchTurn: (node: TurnNode) => void;
  fitCommand: FitCommand | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const changeRef = useRef(onCameraChange);
  changeRef.current = onCameraChange;
  const dragRef = useRef<Drag>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; center: Point; camera: Camera } | null>(null);

  // visible 里存的是会话 id；取景需要的是节点 id，这里先换一次。
  const visibleNodeIds = new Set(
    graph.nodes.filter((node) => visible.has(node.conversationId)).map((node) => node.id),
  );

  const viewport = () => containerRef.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 };

  const fitAll = () => {
    const rect = viewport();
    const bounds = boundsOf(graph, positions, visibleNodeIds);
    if (!bounds || rect.width <= 0 || rect.height <= 0) return;
    onCameraChange(fitBounds(bounds, { width: rect.width, height: rect.height }));
  };

  useEffect(() => {
    if (!fitCommand) return;
    const rect = viewport();
    const bounds = boundsOf(graph, positions, fitCommand.ids ?? visibleNodeIds);
    if (!bounds || rect.width <= 0 || rect.height <= 0) return;
    onCameraChange(fitBounds(bounds, { width: rect.width, height: rect.height }));
    // fitCommand.id 是唯一触发信号；graph/positions 变化不自动重新取景。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitCommand?.id]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const current = cameraRef.current;
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * 0.0018);
        changeRef.current(zoomAt(current, point, current.scale * factor));
        return;
      }
      const dx = event.shiftKey ? -event.deltaY : -event.deltaX;
      const dy = event.shiftKey ? 0 : -event.deltaY;
      changeRef.current(panBy(current, dx, dy));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  const pointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    const node = containerRef.current;
    if (!node) return;
    const target = event.target as HTMLElement | null;
    // 画布上的按钮（缩放、适配、卡片折叠）交给按钮自己处理：
    // 提前返回，避免指针捕获把后续 click 重定向到画布上。
    if (target?.closest("button")) return;
    // 拖拽平移时不要触发文本选择：否则会划过左上角提示条、选中文字并弹出浏览器菜单。
    event.preventDefault();
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    node.setPointerCapture(event.pointerId);
    if (pointersRef.current.size === 2) {
      const [a, b] = Array.from(pointersRef.current.values());
      const rect = node.getBoundingClientRect();
      pinchRef.current = {
        distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        center: { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top },
        camera: cameraRef.current,
      };
      dragRef.current = null;
      return;
    }
    const card = target?.closest("[data-map-card]") as HTMLElement | null;
    const nodeId = card?.dataset.mapCard;
    if (nodeId && positions[nodeId]) {
      dragRef.current = {
        kind: "node",
        nodeId,
        startX: event.clientX,
        startY: event.clientY,
        startPos: positions[nodeId],
        camera: cameraRef.current,
        moved: false,
      };
    } else {
      dragRef.current = {
        kind: "pan",
        startX: event.clientX,
        startY: event.clientY,
        camera: cameraRef.current,
        moved: false,
      };
    }
  };

  const pointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pinchRef.current && pointersRef.current.size >= 2) {
      const [a, b] = Array.from(pointersRef.current.values());
      const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const ratio = distance / pinchRef.current.distance;
      onCameraChange(
        zoomAt(pinchRef.current.camera, pinchRef.current.center, pinchRef.current.camera.scale * ratio),
      );
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (drag.kind === "pan") {
      onCameraChange({ ...drag.camera, x: drag.camera.x + dx, y: drag.camera.y + dy });
      return;
    }
    const scale = drag.camera.scale || 1;
    onMoveNode(drag.nodeId, { x: drag.startPos.x + dx / scale, y: drag.startPos.y + dy / scale });
  };

  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size > 0) return;
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (!drag.moved) onSelect(drag.kind === "node" ? drag.nodeId : null);
  };

  const fitButton = () => {
    const rect = viewport();
    const bounds = boundsOf(graph, positions, visibleNodeIds);
    if (!bounds || rect.width <= 0) return;
    onCameraChange(fitBounds(bounds, { width: rect.width, height: rect.height }));
  };

  const zoomTo = (scale: number) => {
    const rect = viewport();
    onCameraChange(zoomAt(camera, { x: rect.width / 2, y: rect.height / 2 }, scale));
  };

  const visibleNodes = graph.nodes.filter((node) => {
    if (!visibleNodeIds.has(node.id)) return false;
    // 折叠轮次的会话只画摘要卡，轮次卡与连线都不出现。
    if (node.kind === "turn" && folded.has(node.conversationId)) return false;
    return true;
  });
  const visibleEdges = graph.edges
    .filter((edge) => {
      const from = graph.byId.get(edge.from);
      const to = graph.byId.get(edge.to);
      return Boolean(
        from && to && visible.has(from.conversationId) && visible.has(to.conversationId),
      );
    })
    .map((edge) => {
      if (edge.kind !== "branch") return edge;
      const from = graph.byId.get(edge.from);
      // 分支源轮次被折叠：连线改挂到会话卡，避免分支线直接消失。
      if (from?.kind === "turn" && folded.has(from.conversationId)) {
        return { ...edge, from: convNodeId(from.conversationId) };
      }
      return edge;
    })
    .filter((edge) => Boolean(positions[edge.from] && positions[edge.to]));
  const branchChildren = new Set<string>();
  for (const node of graph.conversations) {
    const branch = node.meta.branchFrom;
    if (!branch) continue;
    branchChildren.add(`conv:${branch.conversationId || "default"}`);
    branchChildren.add(branch.turnId);
  }

  return (
    <div
      ref={containerRef}
      role="application"
      aria-label="会话地图画布"
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onContextMenu={(event) => event.preventDefault()}
      onDoubleClick={(event) => {
        if (!(event.target as HTMLElement).closest("[data-map-card]")) fitAll();
      }}
      className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-[color:var(--color-surface)] select-none active:cursor-grabbing"
    >
      <div
        className="absolute origin-top-left"
        style={{ transform: `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.scale})` }}
      >
        <div aria-hidden className="bl-map-canvas absolute" style={{ left: -10000, top: -10000, width: 20000, height: 20000 }} />
        <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden>
          {visibleEdges.map((edge) => {
            const from = graph.byId.get(edge.from);
            const to = graph.byId.get(edge.to);
            if (!from || !to) return null;
            return (
              <path
                key={edge.id}
                d={edgePath(from, to, positions, edge.kind)}
                fill="none"
                stroke={edge.kind === "branch" ? "var(--color-accent)" : "var(--color-edge-2)"}
                strokeWidth={edge.kind === "branch" ? 1.6 : 1.2}
                strokeDasharray={edge.kind === "branch" ? "6 5" : undefined}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
        {visibleNodes.map((node) => {
          if (node.kind !== "conversation") {
            return (
              <TurnCard
                key={node.id}
                node={node}
                position={positions[node.id] ?? { x: 0, y: 0 }}
                selected={selected === node.id}
                collapsed={collapsed.has(node.id)}
                hasChildren={branchChildren.has(node.id)}
                onSelect={() => onSelect(node.id)}
                onToggleCollapse={() => onToggleCollapse(node.id)}
                onBranch={() => onBranchTurn(node)}
              />
            );
          }
          const nodeFolded = folded.has(node.conversationId) && node.turns.length > 0;
          const position = positions[node.id] ?? { x: 0, y: 0 };
          return (
            <Fragment key={node.id}>
              <ConversationCard
                node={node}
                position={position}
                selected={selected === node.id}
                active={activeConversationId === node.conversationId}
                focused={focusedConversationId === node.conversationId}
                collapsed={collapsed.has(node.id)}
                hasChildren={branchChildren.has(node.id)}
                folded={nodeFolded}
                onSelect={() => onSelect(node.id)}
                onToggleCollapse={() => onToggleCollapse(node.id)}
                onToggleFold={() => onToggleFold(node.conversationId)}
                onOpen={() => onOpenCard(node)}
                onFocus={() => onFocusCard(node)}
                onArchive={() => onArchiveCard(node)}
                onBranch={() => onBranchCard(node)}
              />
              {nodeFolded && (
                <FoldedTurnsCard
                  node={node}
                  position={{ x: position.x, y: position.y + HEADER_H + ROW_GAP }}
                  onExpand={() => onToggleFold(node.conversationId)}
                />
              )}
            </Fragment>
          );
        })}
      </div>

      <div className="absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded-[10px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]/95 p-1 shadow-card backdrop-blur">
        <button type="button" aria-label="缩小" onClick={() => zoomTo(camera.scale / 1.2)} className="grid size-7 place-items-center rounded-[6px] text-ui text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]">−</button>
        <button type="button" aria-label="恢复 100%" onClick={() => zoomTo(1)} className="h-7 rounded-[6px] px-2 text-micro tabular-nums text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]">
          {Math.round(camera.scale * 100)}%
        </button>
        <button type="button" aria-label="放大" onClick={() => zoomTo(camera.scale * 1.2)} className="grid size-7 place-items-center rounded-[6px] text-ui text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]">＋</button>
        <button type="button" aria-label="适配全部" onClick={fitButton} className="h-7 rounded-[6px] px-2 text-micro text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]">适配</button>
      </div>

      <div className={cn("pointer-events-none absolute left-3 top-3 rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]/90 px-2 py-1 text-micro text-[color:var(--color-faint)] shadow-sm backdrop-blur")}>
        拖动卡片调整位置 · 滚轮平移 · Ctrl/⌘ + 滚轮缩放 · 双击空白复位
      </div>
    </div>
  );
}
