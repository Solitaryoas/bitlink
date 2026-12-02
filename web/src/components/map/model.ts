import type { ChatMessage } from "../chatStorage";
import type { ConversationMeta } from "../conversations";

/**
 * 会话地图的纯数据层：把扁平的 messages 配对成「轮次」，
 * 再把会话/轮次组织成带分支边的有向图。
 * 不读 DOM、不写存储，方便单测。
 */

export type TurnStatus =
  | "done"
  | "streaming"
  | "interrupted"
  | "failed"
  | "cancelled"
  | "queued"
  | "empty";

export interface Turn {
  /** turn:<会话 id|default>:<user 消息 id> */
  id: string;
  conversationId: string;
  index: number;
  user: ChatMessage;
  assistant?: ChatMessage;
  status: TurnStatus;
  /** 没有对应 user 消息的孤立助手回复（历史数据异常时兜底）。 */
  orphan?: boolean;
}

export interface ConversationNode {
  kind: "conversation";
  id: string;
  conversationId: string;
  meta: ConversationMeta;
  turns: Turn[];
  depth: number;
  archived: boolean;
}

export interface TurnNode {
  kind: "turn";
  id: string;
  conversationId: string;
  meta: ConversationMeta;
  turn: Turn;
  depth: number;
}

export type MapNode = ConversationNode | TurnNode;

export interface MapEdge {
  id: string;
  from: string;
  to: string;
  kind: "chain" | "branch";
}

export interface MapGraph {
  nodes: MapNode[];
  byId: Map<string, MapNode>;
  conversations: ConversationNode[];
  edges: MapEdge[];
}

export function convNodeId(conversationId: string) {
  return `conv:${conversationId || "default"}`;
}

export function turnNodeId(conversationId: string, userMessageId: string) {
  return `turn:${conversationId || "default"}:${userMessageId}`;
}

function turnStatus(user: ChatMessage, assistant?: ChatMessage): TurnStatus {
  if (assistant) {
    if (assistant.cancelled) return "cancelled";
    if (assistant.interrupted) return "interrupted";
    if (assistant.error) return "failed";
    if (!assistant.done) return "streaming";
    return "done";
  }
  return user.queued ? "queued" : "empty";
}

export function extractTurns(conversationId: string, messages: ChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  let open: Turn | null = null;
  for (const message of messages) {
    if (message.role === "user") {
      open = {
        id: turnNodeId(conversationId, message.id),
        conversationId,
        index: turns.length,
        user: message,
        status: turnStatus(message),
      };
      turns.push(open);
      continue;
    }
    if (open && !open.assistant) {
      open.assistant = message;
      open.status = turnStatus(open.user, message);
      continue;
    }
    // 多余的助手回复单独成轮，避免直接从地图上消失。
    const syntheticUser: ChatMessage = {
      id: `orphan-${message.id}`,
      role: "user",
      text: "（孤立回复）",
      tools: [],
      done: true,
    };
    const orphan: Turn = {
      id: turnNodeId(conversationId, syntheticUser.id),
      conversationId,
      index: turns.length,
      user: syntheticUser,
      assistant: message,
      status: turnStatus(syntheticUser, message),
      orphan: true,
    };
    turns.push(orphan);
    open = orphan;
  }
  return turns;
}

function conversationDepth(
  conversationId: string,
  byId: Map<string, ConversationMeta>,
  seen = new Set<string>(),
): number {
  if (seen.has(conversationId)) return 0;
  const meta = byId.get(conversationId);
  if (!meta?.branchFrom) return 0;
  const parentId = meta.branchFrom.conversationId;
  if (!byId.has(parentId)) return 0;
  seen.add(conversationId);
  return 1 + conversationDepth(parentId, byId, seen);
}

export function buildGraph(
  conversations: ConversationMeta[],
  messagesByConversation: Record<string, ChatMessage[]>,
): MapGraph {
  const byId = new Map<string, ConversationMeta>();
  for (const meta of conversations) byId.set(meta.id, meta);

  const depthById = new Map<string, number>();
  for (const meta of conversations) {
    depthById.set(meta.id, conversationDepth(meta.id, byId));
  }

  const children = new Map<string, ConversationMeta[]>();
  const roots: ConversationMeta[] = [];
  for (const meta of conversations) {
    const parentId = meta.branchFrom?.conversationId;
    if (parentId !== undefined && byId.has(parentId) && parentId !== meta.id) {
      const bucket = children.get(parentId) ?? [];
      bucket.push(meta);
      children.set(parentId, bucket);
    } else {
      roots.push(meta);
    }
  }
  const byCreated = (a: ConversationMeta, b: ConversationMeta) => a.createdAt - b.createdAt;
  roots.sort(byCreated);
  for (const bucket of children.values()) bucket.sort(byCreated);

  const nodes: MapNode[] = [];
  const nodeById = new Map<string, MapNode>();
  const edges: MapEdge[] = [];
  const conversationNodes: ConversationNode[] = [];

  const visit = (meta: ConversationMeta) => {
    const turns = extractTurns(meta.id, messagesByConversation[meta.id] ?? []);
    const node: ConversationNode = {
      kind: "conversation",
      id: convNodeId(meta.id),
      conversationId: meta.id,
      meta,
      turns,
      depth: depthById.get(meta.id) ?? 0,
      archived: meta.archived === true,
    };
    conversationNodes.push(node);
    nodes.push(node);
    nodeById.set(node.id, node);

    let previous = node.id;
    for (const turn of turns) {
      const turnNode: TurnNode = {
        kind: "turn",
        id: turn.id,
        conversationId: meta.id,
        meta,
        turn,
        depth: node.depth,
      };
      nodes.push(turnNode);
      nodeById.set(turnNode.id, turnNode);
      edges.push({ id: `chain:${previous}->${turnNode.id}`, from: previous, to: turnNode.id, kind: "chain" });
      previous = turnNode.id;
    }
    for (const child of children.get(meta.id) ?? []) visit(child);
  };
  for (const root of roots) visit(root);
  // 分支关系成环或父会话缺失时，兜底把没访问到的会话也画出来。
  for (const meta of conversations) {
    if (!nodeById.has(convNodeId(meta.id))) visit(meta);
  }

  for (const meta of conversations) {
    const branch = meta.branchFrom;
    if (!branch) continue;
    const childId = convNodeId(meta.id);
    const sourceId = nodeById.has(branch.turnId)
      ? branch.turnId
      : convNodeId(branch.conversationId);
    if (!nodeById.has(sourceId) || !nodeById.has(childId)) continue;
    edges.push({
      id: `branch:${sourceId}->${childId}`,
      from: sourceId,
      to: childId,
      kind: "branch",
    });
  }

  return { nodes, byId: nodeById, conversations: conversationNodes, edges };
}

export interface VisibilityOptions {
  focused: string | null;
  collapsed: string[];
  showArchived: boolean;
}

/**
 * 计算当前可见的会话集合：
 * - 归档默认隐藏；可见子会话的祖先行保留，避免树断掉；
 * - 聚焦只保留目标会话及其后代；
 * - 折叠会话头或轮次卡会隐藏对应的分支后代。
 */
export function visibleConversations(graph: MapGraph, options: VisibilityOptions): Set<string> {
  const byConversation = new Map(graph.conversations.map((node) => [node.conversationId, node]));
  const collapsed = new Set(options.collapsed);
  const ancestorsOf = (conversationId: string): string[] => {
    const chain: string[] = [];
    let current = byConversation.get(conversationId);
    const guard = new Set<string>();
    while (current?.meta.branchFrom) {
      const parentId = current.meta.branchFrom.conversationId;
      if (guard.has(parentId)) break;
      guard.add(parentId);
      chain.push(parentId);
      current = byConversation.get(parentId);
    }
    return chain;
  };
  const isDescendant = (conversationId: string, rootId: string) => {
    if (conversationId === rootId) return true;
    return ancestorsOf(conversationId).includes(rootId);
  };
  const hiddenByCollapse = (conversationId: string): boolean => {
    let child = byConversation.get(conversationId);
    const guard = new Set<string>();
    while (child?.meta.branchFrom) {
      const parentId = child.meta.branchFrom.conversationId;
      if (guard.has(parentId)) break;
      guard.add(parentId);
      if (collapsed.has(convNodeId(parentId))) return true;
      // 父会话的某张轮次卡被折叠：只隐藏从那轮分出去的分支。
      if (collapsed.has(child.meta.branchFrom.turnId)) return true;
      // 聚焦点以上的折叠不再生效，否则聚焦永远看不到内容。
      if (options.focused && parentId === options.focused) break;
      child = byConversation.get(parentId);
    }
    return false;
  };

  const base = graph.conversations.filter((node) => {
    if (options.focused) {
      return isDescendant(node.conversationId, options.focused)
        && (options.showArchived || !node.archived || node.conversationId === options.focused);
    }
    return options.showArchived || !node.archived;
  });
  const keep = new Set(base.map((node) => node.conversationId));
  if (!options.focused) {
    for (const node of base) {
      if (node.archived && !options.showArchived) continue;
      for (const ancestor of ancestorsOf(node.conversationId)) keep.add(ancestor);
    }
  }
  for (const conversationId of Array.from(keep)) {
    if (hiddenByCollapse(conversationId)) keep.delete(conversationId);
  }
  return keep;
}

/** 会话 id → 节点 id 的反解，默认会话用 "default" 占位。 */
export function conversationIdFromNode(nodeId: string): string | null {
  if (!nodeId.startsWith("conv:")) return null;
  const value = nodeId.slice("conv:".length);
  return value === "default" ? "" : value;
}

/** 轮次节点 → 会话 id + user 消息 id。 */
export function parseTurnNode(nodeId: string): { conversationId: string; userMessageId: string } | null {
  if (!nodeId.startsWith("turn:")) return null;
  const rest = nodeId.slice("turn:".length);
  const sep = rest.indexOf(":");
  if (sep < 0) return null;
  const conversationId = rest.slice(0, sep);
  const userMessageId = rest.slice(sep + 1);
  if (!userMessageId) return null;
  return {
    conversationId: conversationId === "default" ? "" : conversationId,
    userMessageId,
  };
}
