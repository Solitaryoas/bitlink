import type { MapGraph } from "./model";

/**
 * 地图几何：卡片尺寸、自动布局、包围盒与相机数学。
 * 全部是纯函数，不依赖 DOM，jsdom 下可直接断言。
 */

export const CARD_W = 260;
export const HEADER_H = 60;
export const TURN_H = 84;
/** 折叠轮次后的摘要卡高度：磁吸成一薄层，不再占满每轮 84px。 */
export const FOLD_H = 40;
export const LANE_GAP = 96;
export const ROW_GAP = 16;
export const CONV_GAP = 48;
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 2;

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export function nodeHeight(nodeId: string) {
  return nodeId.startsWith("conv:") ? HEADER_H : TURN_H;
}

export function nodeWidth() {
  return CARD_W;
}

export function clampScale(scale: number) {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/**
 * 按会话深度分泳道，泳道内自上而下排会话头与轮次。
 * 已有坐标优先保留（只来自用户拖拽）；只给缺失节点补位，并让游标越过已有卡片。
 *
 * `visible` 用于跳过已归档/被折叠/聚焦外的会话：它们不占画布空间，避免留下大间隙。
 * `folded` 里的会话只排一张折叠摘要卡，轮次为展开时再恢复。
 */
export function autoLayout(
  graph: MapGraph,
  existing: Record<string, Point> = {},
  options: { visible?: Set<string>; folded?: Set<string> } = {},
): Record<string, Point> {
  const placed: Record<string, Point> = {};
  const cursorY: number[] = [];
  const visible = options.visible;
  const folded = options.folded ?? new Set<string>();
  const isVisible = (conversationId: string) => !visible || visible.has(conversationId);

  const laneX = (depth: number) => depth * (CARD_W + LANE_GAP);
  const readCursor = (depth: number) => cursorY[depth] ?? 0;
  const bumpCursor = (depth: number, bottom: number) => {
    cursorY[depth] = Math.max(readCursor(depth), bottom + CONV_GAP);
  };

  const placeConversation = (nodeId: string) => {
    const node = graph.byId.get(nodeId);
    if (!node || node.kind !== "conversation") return;
    if (!isVisible(node.conversationId)) return;
    const x = laneX(node.depth);
    const headerExisting = existing[node.id];
    const headerY = headerExisting ? headerExisting.y : readCursor(node.depth);
    placed[node.id] = { x: headerExisting?.x ?? x, y: headerY };
    cursorY[node.depth] = Math.max(readCursor(node.depth), headerY + HEADER_H + ROW_GAP);

    const isFolded = folded.has(node.conversationId) && node.turns.length > 0;
    const foldY = headerY + HEADER_H + ROW_GAP;
    let previousBottom = headerY + HEADER_H;
    if (isFolded) {
      previousBottom = foldY + FOLD_H;
      cursorY[node.depth] = Math.max(readCursor(node.depth), previousBottom + ROW_GAP);
    } else {
      for (const turn of node.turns) {
        const turnExisting = existing[turn.id];
        const y = turnExisting ? turnExisting.y : readCursor(node.depth);
        placed[turn.id] = { x: turnExisting?.x ?? x, y };
        cursorY[node.depth] = Math.max(readCursor(node.depth), y + TURN_H + ROW_GAP);
        previousBottom = Math.max(previousBottom, y + TURN_H);
      }
    }
    bumpCursor(node.depth, previousBottom);

    // 子会话从分支轮次处向右生长；轮次被折叠时改从折叠摘要卡下方分叉。
    for (const child of graph.conversations.filter((item) => item.meta.branchFrom?.conversationId === node.conversationId)) {
      if (!isVisible(child.conversationId)) continue;
      const branchY = child.meta.branchFrom
        ? (placed[child.meta.branchFrom.turnId]?.y ?? (isFolded ? previousBottom : headerY + HEADER_H))
        : readCursor(child.depth);
      cursorY[child.depth] = Math.max(readCursor(child.depth), branchY);
      placeConversation(child.id);
    }
  };

  const roots = graph.conversations.filter((item) => {
    if (!isVisible(item.conversationId)) return false;
    const parentId = item.meta.branchFrom?.conversationId;
    return parentId === undefined || !graph.byId.has(`conv:${parentId || "default"}`) || parentId === item.conversationId;
  });
  for (const root of roots) placeConversation(root.id);
  // 环或缺失父节点兜底：没排到的会话放到零深度末尾。
  for (const conversation of graph.conversations) {
    if (placed[conversation.id] || !isVisible(conversation.conversationId)) continue;
    cursorY[conversation.depth] = readCursor(conversation.depth);
    placeConversation(conversation.id);
  }

  // 兜底：图里有但布局没覆盖的节点（理论上不会发生）放到原点，避免 undefined。
  for (const node of graph.nodes) {
    if (!isVisible(node.conversationId)) continue;
    if (node.kind === "turn" && folded.has(node.conversationId)) continue;
    if (!placed[node.id]) placed[node.id] = { x: laneX(node.depth), y: readCursor(node.depth) };
  }
  return placed;
}

export function boundsOf(
  graph: MapGraph,
  positions: Record<string, Point>,
  visible?: Set<string>,
): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;
  for (const node of graph.nodes) {
    if (visible && !visible.has(node.id)) continue;
    const point = positions[node.id];
    if (!point) continue;
    found = true;
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x + CARD_W);
    maxY = Math.max(maxY, point.y + nodeHeight(node.id));
  }
  if (!found) return null;
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function fitBounds(bounds: Bounds, viewport: Viewport, padding = 56): Camera {
  const width = Math.max(1, viewport.width - padding * 2);
  const height = Math.max(1, viewport.height - padding * 2);
  const scale = clampScale(Math.min(width / Math.max(1, bounds.width), height / Math.max(1, bounds.height)));
  return {
    scale,
    x: viewport.width / 2 - (bounds.minX + bounds.width / 2) * scale,
    y: viewport.height / 2 - (bounds.minY + bounds.height / 2) * scale,
  };
}

/** 围绕视口坐标 point 缩放，保证指针下的世界坐标不漂移。 */
export function zoomAt(camera: Camera, point: Point, nextScale: number): Camera {
  const scale = clampScale(nextScale);
  const ratio = scale / camera.scale;
  return {
    scale,
    x: point.x - (point.x - camera.x) * ratio,
    y: point.y - (point.y - camera.y) * ratio,
  };
}

export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return { ...camera, x: camera.x + dx, y: camera.y + dy };
}

/** 把一个世界坐标点移到视口中心，保持缩放。 */
export function centerOn(camera: Camera, point: Point, viewport: Viewport): Camera {
  const target = { x: point.x + CARD_W / 2, y: point.y + TURN_H / 2 };
  return {
    ...camera,
    x: viewport.width / 2 - target.x * camera.scale,
    y: viewport.height / 2 - target.y * camera.scale,
  };
}
