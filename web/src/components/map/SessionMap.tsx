import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ProjectEntry } from "../../lib/api";
import { cn } from "../../lib/utils";
import { loadStoredChat, updateStoredDraft, type ChatMessage } from "../chatStorage";
import {
  loadConversations,
  newConversationMeta,
  saveConversations,
  type ConversationMeta,
} from "../conversations";
import { forkBranch } from "./branch";
import { autoLayout, type Camera, type Point } from "./layout";
import { MapCanvas, type FitCommand } from "./MapCanvas";
import {
  buildGraph,
  convNodeId,
  visibleConversations,
  type ConversationNode,
  type MapNode,
  type TurnNode,
} from "./model";
import { loadMapState, mapStateKey, saveMapState, type MapState } from "./mapState";
import { TurnDetail } from "./TurnDetail";

/**
 * 会话地图：把当前项目的指挥会话、轮次与分支画成一张可拖拽缩放的画布。
 * 数据全部来自 localStorage，不依赖后端。
 */

function shortDate(value: number) {
  try {
    return new Date(value).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function ConversationDetail({
  node,
  focused,
  onClose,
  onOpen,
  onFocus,
  onArchive,
  onRename,
  onSelectTurn,
}: {
  node: ConversationNode;
  focused: boolean;
  onClose: () => void;
  onOpen: () => void;
  onFocus: () => void;
  onArchive: () => void;
  onRename: (title: string) => void;
  onSelectTurn: (nodeId: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(node.meta.title);
  useEffect(() => {
    setValue(node.meta.title);
    setEditing(false);
  }, [node.meta.id, node.meta.title]);

  const save = () => {
    const next = value.trim();
    if (next && next !== node.meta.title) onRename(next);
    setEditing(false);
  };

  return (
    <aside
      aria-label="会话详情"
      className="flex h-full w-[340px] shrink-0 flex-col overflow-y-auto border-l border-[color:var(--color-edge)] bg-[color:var(--color-panel)]"
    >
      <header className="sticky top-0 z-10 flex items-start gap-2 border-b border-[color:var(--color-edge)] bg-[color:var(--color-panel)]/95 px-3 py-2 backdrop-blur">
        <div className="min-w-0 flex-1">
          {editing ? (
            <input
              autoFocus
              value={value}
              aria-label="会话标题"
              onChange={(event) => setValue(event.target.value)}
              onBlur={save}
              onKeyDown={(event) => {
                if (event.key === "Enter") save();
                if (event.key === "Escape") {
                  setValue(node.meta.title);
                  setEditing(false);
                }
              }}
              className="w-full rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-surface)] px-2 py-1 text-title text-[color:var(--color-ink)] outline-none focus:border-[color:var(--color-accent)]"
            />
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="truncate text-title font-semibold text-[color:var(--color-ink)]">{node.meta.title}</span>
              <button
                type="button"
                aria-label="重命名会话"
                onClick={() => setEditing(true)}
                className="shrink-0 rounded-[6px] px-1 text-micro text-[color:var(--color-faint)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
              >
                重命名
              </button>
            </div>
          )}
          <div className="mt-0.5 flex items-center gap-2 text-micro text-[color:var(--color-faint)]">
            <span>{node.turns.length} 轮</span>
            <span>·</span>
            <span>更新 {shortDate(node.meta.lastUsedAt)}</span>
            {node.archived && <span className="text-[color:var(--color-warning)]">已归档</span>}
            {node.meta.branchFrom && <span className="text-[color:var(--color-accent)]">分支</span>}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭详情"
          className="grid size-7 shrink-0 place-items-center rounded-[6px] text-lg leading-none text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          ×
        </button>
      </header>

      <div className="flex flex-wrap gap-1.5 border-b border-[color:var(--color-edge)] px-3 py-2">
        <button
          type="button"
          onClick={onOpen}
          className="h-8 rounded-[8px] bg-[color:var(--color-accent-strong)] px-3 text-ui font-medium text-[color:var(--color-accent-ink)] transition-colors hover:bg-[color:var(--color-accent-strong-hover)]"
        >
          打开对话
        </button>
        <button
          type="button"
          onClick={onFocus}
          className="h-8 rounded-[8px] border border-[color:var(--color-edge)] px-3 text-ui text-[color:var(--color-ink)] transition-colors hover:bg-[color:var(--color-hover)]"
        >
          {focused ? "取消聚焦" : "聚焦此会话"}
        </button>
        <button
          type="button"
          onClick={onArchive}
          className="h-8 rounded-[8px] border border-[color:var(--color-edge)] px-3 text-ui text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          {node.archived ? "移出归档" : "归档"}
        </button>
      </div>

      <div className="flex flex-col gap-1 px-3 py-3">
        <div className="mb-1 text-micro font-medium text-[color:var(--color-faint)]">轮次</div>
        {node.turns.length === 0 ? (
          <div className="rounded-[8px] border border-dashed border-[color:var(--color-edge)] px-3 py-4 text-ui text-[color:var(--color-faint)]">
            这段会话还没有消息。打开对话开始第一条。
          </div>
        ) : (
          node.turns.slice(-30).map((turn) => (
            <button
              key={turn.id}
              type="button"
              onClick={() => onSelectTurn(turn.id)}
              className="rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-2.5 py-1.5 text-left transition-colors hover:border-[color:var(--color-edge-2)] hover:bg-[color:var(--color-hover)]"
            >
              <div className="flex items-center gap-1.5 text-micro text-[color:var(--color-faint)]">
                <span>#{turn.index + 1}</span>
                <span>{turn.status === "done" ? "完成" : turn.status}</span>
              </div>
              <div className="line-clamp-1 text-ui text-[color:var(--color-ink)]">{turn.user.text || "（无提问内容）"}</div>
            </button>
          ))
        )}
      </div>
    </aside>
  );
}

export function SessionMap({
  project,
  onOpenConversation,
  onToast,
}: {
  project: ProjectEntry | null;
  onOpenConversation: (projectPath: string, conversationId: string) => void;
  onToast?: (message: string) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [mapState, setMapState] = useState<MapState>(() => loadMapState(project));
  const [fitCommand, setFitCommand] = useState<FitCommand | null>(null);
  const fitSeq = useRef(0);
  const lastFocus = useRef<string | null>(null);

  const data = useMemo(() => {
    if (!project) return { conversations: [] as ConversationMeta[], messages: {} as Record<string, ChatMessage[]>, active: "" };
    const { list, active } = loadConversations(project);
    const messages: Record<string, ChatMessage[]> = {};
    for (const meta of list) messages[meta.id] = loadStoredChat(project, meta.id).messages;
    return { conversations: list, messages, active };
  }, [project?.data_dir, revision]);

  const graph = useMemo(() => buildGraph(data.conversations, data.messages), [data]);
  const visible = useMemo(
    () => visibleConversations(graph, {
      focused: mapState.focused,
      collapsed: mapState.collapsed,
      showArchived: mapState.showArchived,
    }),
    [graph, mapState.focused, mapState.collapsed, mapState.showArchived],
  );
  const folded = useMemo(() => new Set(mapState.folded), [mapState.folded]);
  const positions = useMemo(
    () => autoLayout(graph, mapState.positions, { visible, folded }),
    [graph, mapState.positions, visible, folded],
  );
  const collapsed = useMemo(() => new Set(mapState.collapsed), [mapState.collapsed]);
  const selectedNode = selected ? graph.byId.get(selected) ?? null : null;

  const bump = useCallback(() => setRevision((value) => value + 1), []);

  // 项目切换：重新读地图状态并清空选择。
  useEffect(() => {
    setMapState(loadMapState(project));
    setSelected(null);
    setFitCommand(null);
    lastFocus.current = null;
  }, [project?.data_dir]);

  // 会话清单变化（新建/分支/重命名/归档）与跨标签页 storage 同步。
  useEffect(() => {
    const onConversations = () => bump();
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith("bitlink.")) bump();
    };
    window.addEventListener("bitlink:conversations", onConversations);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("bitlink:conversations", onConversations);
      window.removeEventListener("storage", onStorage);
    };
  }, [bump]);

  // 聊天流式写入：同标签页不会触发 storage，这里接 Chat 的节流事件。
  useEffect(() => {
    let timer: number | null = null;
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ dataDir?: string }>).detail;
      if (detail?.dataDir && project && detail.dataDir !== project.data_dir) return;
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => bump(), 400);
    };
    window.addEventListener("bitlink:chat-updated", onUpdated);
    return () => {
      window.removeEventListener("bitlink:chat-updated", onUpdated);
      if (timer != null) window.clearTimeout(timer);
    };
  }, [project?.data_dir, bump]);

  // 选择失效（会话被删/分支被折叠）时自动关闭详情。
  useEffect(() => {
    if (selected && !graph.byId.has(selected)) setSelected(null);
  }, [graph, selected]);

  // 地图状态落盘：250ms 防抖，页面隐藏时强制 flush。
  const stateRef = useRef(mapState);
  stateRef.current = mapState;
  useEffect(() => {
    const timer = window.setTimeout(() => saveMapState(project, stateRef.current), 250);
    return () => window.clearTimeout(timer);
  }, [mapState, project]);
  useEffect(() => {
    const flush = () => saveMapState(project, stateRef.current);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [project]);

  const requestFit = useCallback((ids?: Set<string>) => {
    fitSeq.current += 1;
    setFitCommand({ id: fitSeq.current, ids });
  }, []);

  // 首次进入且没有保存过布局时，自动把整张图放进视口。
  useEffect(() => {
    if (!project || graph.nodes.length === 0) return;
    if (window.localStorage.getItem(mapStateKey(project))) return;
    const timer = window.setTimeout(() => requestFit(), 0);
    return () => window.clearTimeout(timer);
  }, [project?.data_dir, graph.nodes.length, requestFit]);

  // 聚焦切换时把聚焦子树放进视口；折叠/流式更新不重复取景。
  useEffect(() => {
    if (!mapState.focused) {
      lastFocus.current = null;
      return;
    }
    if (lastFocus.current === mapState.focused) return;
    lastFocus.current = mapState.focused;
    const ids = new Set(graph.nodes.filter((node) => visible.has(node.conversationId)).map((node) => node.id));
    if (ids.size > 0) requestFit(ids);
  }, [mapState.focused, graph, visible, requestFit]);

  const moveNode = useCallback((nodeId: string, point: Point) => {
    setMapState((state) => ({ ...state, positions: { ...state.positions, [nodeId]: point } }));
  }, []);

  const changeCamera = useCallback((camera: Camera) => {
    setMapState((state) => ({ ...state, camera }));
  }, []);

  const toggleCollapse = useCallback((nodeId: string) => {
    setMapState((state) => ({
      ...state,
      collapsed: state.collapsed.includes(nodeId)
        ? state.collapsed.filter((item) => item !== nodeId)
        : [...state.collapsed, nodeId],
    }));
  }, []);

  /** 折叠/展开某条会话的轮次：折叠后只剩一张摘要卡，布局自动磁吸上移。 */
  const toggleFold = useCallback((conversationId: string) => {
    setMapState((state) => ({
      ...state,
      folded: state.folded.includes(conversationId)
        ? state.folded.filter((item) => item !== conversationId)
        : [...state.folded, conversationId],
    }));
  }, []);

  const updateMeta = (conversationId: string, patch: Partial<ConversationMeta>) => {
    if (!project) return;
    const { list, active } = loadConversations(project);
    saveConversations(
      project,
      list.map((meta) => (meta.id === conversationId ? { ...meta, ...patch } : meta)),
      active,
    );
    bump();
  };

  const createConversation = () => {
    if (!project) return;
    const { list } = loadConversations(project);
    const meta = newConversationMeta(`conv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
    saveConversations(project, [...list, meta], meta.id);
    bump();
    setSelected(convNodeId(meta.id));
    onOpenConversation(project.path, meta.id);
  };

  const branchAt = async (conversationId: string, turnId: string) => {
    if (!project) return;
    const result = await forkBranch(project, conversationId, turnId);
    if (!result) {
      onToast?.("这一轮暂时不能分支");
      return;
    }
    bump();
    const first = result.turns[0];
    setSelected(first ? first.id : convNodeId(result.conversationId));
    onToast?.(
      result.native
        ? "已创建原生分支；父会话到这一轮的上下文会被完整继承"
        : "已创建分支；首条消息会附带分支前的上下文摘要",
    );
    onOpenConversation(project.path, result.conversationId);
  };

  const branchSelected = () => {
    if (selectedNode?.kind !== "turn") return;
    void branchAt(selectedNode.conversationId, selectedNode.id);
  };

  /** 会话卡上的分支：从最后一条已完成的回答切开。 */
  const branchConversation = (node: ConversationNode) => {
    const lastDone = [...node.turns].reverse().find((turn) => turn.assistant?.done && !turn.orphan);
    if (!lastDone) {
      onToast?.("这段会话还没有完成的回答，暂时不能分支");
      return;
    }
    void branchAt(node.conversationId, lastDone.id);
  };

  /** 轮次卡上的分支：必须是有完整回答、且不是孤立回复的一轮。 */
  const branchTurn = (node: TurnNode) => {
    if (!node.turn.assistant?.done || node.turn.orphan) return;
    void branchAt(node.conversationId, node.id);
  };

  const quoteIntoChat = (text: string) => {
    if (!project || selectedNode?.kind !== "turn") return;
    const conversationId = selectedNode.conversationId;
    const existing = loadStoredChat(project, conversationId).draft.trim();
    const quote = `> ${text.split("\n").join("\n> ")}\n\n`;
    const draft = existing ? `${existing}\n\n${quote}` : quote;
    updateStoredDraft(project, conversationId, draft);
    try {
      window.dispatchEvent(new CustomEvent("bitlink:chat-draft", {
        detail: { dataDir: project.data_dir, conversationId, draft },
      }));
    } catch {
      /* 事件失败时仍可从 localStorage 读到草稿 */
    }
    onOpenConversation(project.path, conversationId);
  };

  const archiveConversation = (node: MapNode) => {
    updateMeta(node.conversationId, { archived: !node.meta.archived });
  };

  const focusConversation = (conversationId: string) => {
    setMapState((state) => ({
      ...state,
      focused: state.focused === conversationId ? null : conversationId,
    }));
  };

  const archiveSelected = () => {
    if (selectedNode) archiveConversation(selectedNode);
  };

  const focusSelected = () => {
    if (selectedNode) focusConversation(selectedNode.conversationId);
  };

  if (!project) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center bg-[color:var(--color-surface)] px-6 text-center">
        <div>
          <div className="text-title font-medium text-[color:var(--color-ink)]">还没有选中项目</div>
          <p className="mt-1 text-ui text-[color:var(--color-muted)]">会话地图按项目展示指挥会话与分支。</p>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="session-map" className="flex min-h-0 flex-1 flex-col bg-[color:var(--color-surface)]">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[color:var(--color-edge)] px-3">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <h2 className="text-title font-semibold text-[color:var(--color-ink)]">会话地图</h2>
            <span className="truncate text-micro text-[color:var(--color-faint)]">
              {project.name} · {data.conversations.length} 个会话
            </span>
          </div>
        </div>

        {mapState.focused && (
          <button
            type="button"
            onClick={() => setMapState((state) => ({ ...state, focused: null }))}
            className="ml-2 inline-flex h-7 items-center gap-1 rounded-full bg-[color:var(--color-accent-tint)] px-2 text-micro text-[color:var(--color-accent-deep)]"
          >
            聚焦中 · 返回全工作区
          </button>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMapState((state) => ({ ...state, showArchived: !state.showArchived }))}
            aria-pressed={mapState.showArchived}
            className={cn(
              "h-7 rounded-[8px] border px-2.5 text-micro transition-colors",
              mapState.showArchived
                ? "border-[color:var(--color-accent)] bg-[color:var(--color-accent-tint)] text-[color:var(--color-accent-deep)]"
                : "border-[color:var(--color-edge)] text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)]",
            )}
          >
            显示已归档
          </button>
          <button
            type="button"
            onClick={() => {
              setMapState((state) => ({ ...state, positions: {} }));
              window.setTimeout(() => requestFit(), 0);
            }}
            className="h-7 rounded-[8px] border border-[color:var(--color-edge)] px-2.5 text-micro text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
          >
            自动整理
          </button>
          <button
            type="button"
            onClick={createConversation}
            className="h-7 rounded-[8px] bg-[color:var(--color-accent-strong)] px-2.5 text-micro font-medium text-[color:var(--color-accent-ink)] transition-colors hover:bg-[color:var(--color-accent-strong-hover)]"
          >
            新建会话
          </button>
        </div>
      </header>

      {data.conversations.length === 0 ? (
        <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
          <div>
            <div className="text-title font-medium text-[color:var(--color-ink)]">还没有指挥会话</div>
            <p className="mt-1 text-ui text-[color:var(--color-muted)]">新建一条会话，或者从历史回答开一条分支。</p>
            <button
              type="button"
              onClick={createConversation}
              className="mt-3 h-8 rounded-[8px] bg-[color:var(--color-accent-strong)] px-3 text-ui font-medium text-[color:var(--color-accent-ink)]"
            >
              新建会话
            </button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <MapCanvas
            graph={graph}
            visible={visible}
            positions={positions}
            camera={mapState.camera}
            onCameraChange={changeCamera}
            selected={selected}
            activeConversationId={data.active}
            focusedConversationId={mapState.focused}
            collapsed={collapsed}
            folded={folded}
            onSelect={setSelected}
            onToggleCollapse={toggleCollapse}
            onToggleFold={toggleFold}
            onMoveNode={moveNode}
            onOpenCard={(node) => onOpenConversation(project.path, node.conversationId)}
            onFocusCard={(node) => focusConversation(node.conversationId)}
            onArchiveCard={archiveConversation}
            onBranchCard={branchConversation}
            onBranchTurn={branchTurn}
            fitCommand={fitCommand}
          />
          {selectedNode?.kind === "turn" ? (
            <TurnDetail
              project={project}
              node={selectedNode}
              onClose={() => setSelected(null)}
              onOpenConversation={() => onOpenConversation(project.path, selectedNode.conversationId)}
              onBranch={branchSelected}
              onQuote={quoteIntoChat}
            />
          ) : selectedNode?.kind === "conversation" ? (
            <ConversationDetail
              node={selectedNode}
              focused={mapState.focused === selectedNode.conversationId}
              onClose={() => setSelected(null)}
              onOpen={() => onOpenConversation(project.path, selectedNode.conversationId)}
              onFocus={focusSelected}
              onArchive={archiveSelected}
              onRename={(title) => updateMeta(selectedNode.conversationId, { title })}
              onSelectTurn={setSelected}
            />
          ) : null}
        </div>
      )}

      <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-[color:var(--color-edge)] px-3 text-micro text-[color:var(--color-faint)]">
        <span>仅显示最近 100 条消息</span>
        <span className="inline-flex items-center gap-1">
          <span aria-hidden className="inline-block h-px w-4 bg-[color:var(--color-edge-2)]" /> 同会话轮次
        </span>
        <span className="inline-flex items-center gap-1">
          <span aria-hidden className="inline-block h-px w-4 border-t border-dashed border-[color:var(--color-accent)]" /> 分支
        </span>
        {selectedNode && (
          <button
            type="button"
            onClick={() => requestFit(new Set([selectedNode.id]))}
            className="ml-auto text-micro text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]"
          >
            定位选中卡片
          </button>
        )}
      </footer>
    </div>
  );
}
