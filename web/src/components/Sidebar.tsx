import { useEffect, useState } from "react";

import type { ProjectEntry } from "../lib/api";
import { loadConversations, newConversationMeta, saveConversations, type ConversationMeta } from "./conversations";
import { cn } from "../lib/utils";

type Section = "chat" | "exec";

/**
 * 侧栏（268px）：产品标题 + 项目文件夹 + 底部提示。
 *
 * 视觉参照 DSH：与图标轨同画布（panel-2），无右边描边，仅用 0.5px 分隔线。
 * 项目按「文件夹」呈现：点文件夹行展开/收起该项目下的会话，默认收起。
 * 展开后会话分两段——「指挥会话工作区」与「执行会话工作区」；
 * 指挥会话按最近使用倒序、默认会话始终置顶。
 * 执行会话来自 attempt 的 exec/review session（只读展示，可直接打开任务详情）。
 */
export interface ExecSession {
  taskId: string;
  taskTitle: string;
  status: string;
  execSessionId?: string | null;
  reviewSessionId?: string | null;
  updatedAt?: string | null;
  kind?: "exec" | "review";
  attemptNo?: number;
}

export function Sidebar({
  projects,
  activePath,
  onSelect,
  onAddHint,
  expandedPath,
  onToggleExpand,
  activeConvId,
  onSelectConversation,
  onConversationsChange,
  execSessions = [],
  onOpenTask,
}: {
  projects: ProjectEntry[];
  activePath: string | null;
  onSelect: (path: string) => void;
  onAddHint: () => void;
  expandedPath?: string | null;
  onToggleExpand?: (path: string) => void;
  activeConvId?: string;
  onSelectConversation?: (path: string, convId: string) => void;
  onConversationsChange?: () => void;
  execSessions?: ExecSession[];
  onOpenTask?: (projectPath: string, taskId: string) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null); // `${path}::${convId}`
  const [editingTitle, setEditingTitle] = useState("");
  const [section, setSection] = useState<Record<string, Section>>({}); // 每个项目当前展开的分段

  // 会话清单在 localStorage，别处（首条消息自动命名）改动后靠事件刷新
  const [, force] = useState(0);
  useEffect(() => {
    const bump = () => force((n) => n + 1);
    window.addEventListener("bitlink:conversations", bump);
    return () => window.removeEventListener("bitlink:conversations", bump);
  }, []);

  const reload = (project: ProjectEntry | null, list: ConversationMeta[], active: string) => {
    saveConversations(project, list, active);
    try {
      window.dispatchEvent(new Event("bitlink:conversations"));
    } catch {
      /* ignore */
    }
    onConversationsChange?.();
  };

  const createConv = (project: ProjectEntry) => {
    const { list } = loadConversations(project);
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
    const meta = newConversationMeta(id);
    reload(project, [meta, ...list], meta.id);
    onSelectConversation?.(project.path, meta.id);
  };

  const selectConv = (project: ProjectEntry, convId: string) => {
    const { list } = loadConversations(project);
    reload(
      project,
      list.map((c) => (c.id === convId ? { ...c, lastUsedAt: Date.now() } : c)),
      convId,
    );
    onSelectConversation?.(project.path, convId);
  };

  const deleteConv = (project: ProjectEntry, convId: string) => {
    if (convId === "") return; // 默认会话不可删
    const { list, active } = loadConversations(project);
    const next = list.filter((c) => c.id !== convId);
    try {
      window.localStorage.removeItem(`bitlink.chat.v1:${project.data_dir}:${convId}`);
      window.localStorage.removeItem(`bitlink.turn.v1:${project.data_dir}:${convId}`);
    } catch {
      /* ignore */
    }
    reload(project, next, active === convId ? (next[0]?.id ?? "") : active);
    if (active === convId) onSelectConversation?.(project.path, next[0]?.id ?? "");
  };

  const renameConv = (project: ProjectEntry, convId: string, title: string) => {
    const clean = title.trim().slice(0, 40);
    if (!clean) return;
    const { list, active } = loadConversations(project);
    reload(project, list.map((c) => (c.id === convId ? { ...c, title: clean } : c)), active);
  };

  /** 指挥会话：默认会话置顶，其余按 lastUsedAt 倒序。 */
  const chatConvs = (project: ProjectEntry) => {
    const { list } = loadConversations(project);
    const def = list.filter((c) => c.id === "");
    const rest = list.filter((c) => c.id !== "").sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    return [...def, ...rest];
  };

  return (
    <aside className="flex h-full w-[268px] shrink-0 flex-col bg-[color:var(--color-panel-2)]">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        <span className="text-[15px] font-semibold tracking-tight text-[color:var(--color-ink)]">BitLink</span>
        <button
          type="button"
          onClick={onAddHint}
          title="新建项目"
          aria-label="新建项目"
          className="grid size-7 place-items-center rounded-full text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>

      <div className="px-4 pb-1.5 pt-2 text-[12px] font-medium text-[color:var(--color-faint)]">项目</div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
        {projects.length === 0 && (
          <li className="px-2 py-3 text-[12px] leading-5 text-[color:var(--color-muted)]">
            还没有已初始化的项目：先运行 <code className="bl-inline-code">bitlink init</code>
          </li>
        )}
        {projects.map((project) => {
          const isActiveProject = project.path === activePath;
          const expanded = expandedPath === project.path;
          const convs = expanded ? chatConvs(project) : [];
          const exec = expanded ? execSessionsFilter(execSessions, project) : [];
          const sec: Section = section[project.path] ?? "chat";
          return (
            <li key={project.path}>
              {/* 文件夹行 */}
              <div
                className={cn(
                  "group flex items-center gap-1 rounded-[8px] px-1 transition-colors",
                  isActiveProject ? "bg-[color:var(--color-hover)]" : "hover:bg-[color:var(--color-hover)]",
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelect(project.path);
                    onToggleExpand?.(project.path);
                  }}
                  aria-expanded={expanded}
                  title={project.path}
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2 rounded-[8px] px-1.5 py-1.5 text-left text-[13px] transition-colors",
                    isActiveProject ? "font-medium text-[color:var(--color-ink)]" : "text-[color:var(--color-muted)] group-hover:text-[color:var(--color-ink)]",
                  )}
                >
                  {/* 开合箭头 */}
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={cn("shrink-0 text-[color:var(--color-faint)] transition-transform", expanded ? "rotate-90" : "")}
                  >
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                  {/* 文件夹图标 */}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={cn("shrink-0", isActiveProject ? "text-[color:var(--color-accent)]" : "opacity-70")}>
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                  </svg>
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  {project.error && <span className="shrink-0 text-[11px] text-rose-500">读不到</span>}
                </button>
                {!project.error && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect(project.path);
                      createConv(project);
                    }}
                    aria-label={`在 ${project.name} 新建会话`}
                    title="新建指挥会话"
                    className="hidden size-6 shrink-0 place-items-center rounded-full text-[color:var(--color-faint)] hover:bg-[color:var(--color-panel)] hover:text-[color:var(--color-ink)] group-hover:grid"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                )}
              </div>

              {expanded && (
                <div className="mb-1.5 ml-4 mt-1 space-y-1 border-l border-[color:var(--color-edge)] pl-2">
                  {/* 分段切换：指挥会话工作区 / 执行会话工作区 */}
                  <div className="flex gap-1 px-1">
                    {([
                      ["chat", "指挥会话", convs.length],
                      ["exec", "执行会话", exec.length],
                    ] as const).map(([key, label, count]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSection((prev) => ({ ...prev, [project.path]: key }))}
                        aria-pressed={sec === key}
                        className={cn(
                          "flex-1 rounded-[6px] px-1.5 py-1 text-[12px] transition-colors",
                          sec === key
                            ? "bg-[color:var(--color-panel)] font-medium text-[color:var(--color-ink)]"
                            : "text-[color:var(--color-faint)] hover:text-[color:var(--color-muted)]",
                        )}
                      >
                        {label}
                        <span className="ml-1 tabular-nums opacity-70">{count}</span>
                      </button>
                    ))}
                  </div>

                  {sec === "chat" && (
                    <ul className="space-y-0.5" data-testid="conv-list">
                      {convs.map((conv) => {
                        const isActive = isActiveProject && conv.id === (activeConvId ?? "");
                        const editKey = `${project.path}::${conv.id}`;
                        const isEditing = editing === editKey;
                        return (
                          <li key={conv.id || "default"} className="group/conv relative">
                            {isEditing ? (
                              <input
                                autoFocus
                                value={editingTitle}
                                onChange={(e) => setEditingTitle(e.target.value)}
                                onBlur={() => {
                                  renameConv(project, conv.id, editingTitle);
                                  setEditing(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    renameConv(project, conv.id, editingTitle);
                                    setEditing(null);
                                  }
                                  if (e.key === "Escape") setEditing(null);
                                }}
                                aria-label="会话名称"
                                className="w-full rounded-[6px] border border-[color:var(--color-accent)] bg-[color:var(--color-panel)] px-2 py-1 text-[12px] text-[color:var(--color-ink)] outline-none"
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => selectConv(project, conv.id)}
                                onDoubleClick={() => {
                                  setEditing(editKey);
                                  setEditingTitle(conv.title);
                                }}
                                title={conv.title}
                                aria-current={isActive ? "true" : undefined}
                                className={cn(
                                  "flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-[12px] transition-colors",
                                  isActive
                                    ? "bg-[color:var(--color-hover)] font-medium text-[color:var(--color-ink)]"
                                    : "text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
                                )}
                              >
                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 opacity-60">
                                  <path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.4 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5z" />
                                </svg>
                                <span className="min-w-0 flex-1 truncate">{conv.title}</span>
                                {conv.id === "" && <span className="shrink-0 text-[9px] text-[color:var(--color-faint)]">默认</span>}
                                {isActive && <span className="size-1.5 shrink-0 rounded-full bg-[color:var(--color-accent)]" aria-label="当前会话" />}
                              </button>
                            )}
                            {conv.id !== "" && !isEditing && (
                              <div className="absolute right-0.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 group-hover/conv:flex">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditing(editKey);
                                    setEditingTitle(conv.title);
                                  }}
                                  aria-label="重命名会话"
                                  title="重命名"
                                  className="grid size-5 place-items-center rounded-full text-[color:var(--color-faint)] hover:bg-[color:var(--color-panel)] hover:text-[color:var(--color-ink)]"
                                >
                                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => deleteConv(project, conv.id)}
                                  aria-label="删除会话"
                                  title="删除"
                                  className="grid size-5 place-items-center rounded-full text-[color:var(--color-faint)] hover:bg-[color:var(--color-panel)] hover:text-rose-600"
                                >
                                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
                                  </svg>
                                </button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  {sec === "exec" && (
                    <ul className="space-y-0.5" data-testid="exec-list">
                      {exec.length === 0 && (
                        <li className="px-2 py-1.5 text-[12px] text-[color:var(--color-faint)]">暂无执行会话</li>
                      )}
                      {exec.map((item) => (
                        <li key={item.taskId}>
                          <button
                            type="button"
                            onClick={() => onOpenTask?.(project.path, item.taskId)}
                            title={item.taskTitle}
                            className="flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-[12px] text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
                          >
                            <span className={cn("size-1.5 shrink-0 rounded-full", EXEC_DOT[item.status] ?? "bg-[color:var(--color-faint)]")} />
                            <span className="min-w-0 flex-1 truncate">{item.taskTitle || item.taskId}</span>
                            <span className="shrink-0 text-[11px] text-[color:var(--color-faint)]">{EXEC_LABEL[item.status] ?? item.status}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <div className="border-t border-[color:var(--color-edge)] px-4 py-3">
        <p className="text-[12px] leading-4 text-[color:var(--color-faint)]">
          多项目并行、依赖链与复审回环，见 <code className="bl-inline-code">docs/</code>
        </p>
      </div>
    </aside>
  );
}

const EXEC_LABEL: Record<string, string> = {
  running: "执行中",
  review: "复审中",
  done: "完成",
  failed: "失败",
  blocked: "阻塞",
  cancelled: "已取消",
  ready: "待执行",
};
const EXEC_DOT: Record<string, string> = {
  running: "bg-sky-500",
  review: "bg-violet-500",
  failed: "bg-rose-500",
  blocked: "bg-amber-500",
  done: "bg-emerald-500",
};

/** 执行会话已由 App 按项目传入，这里原样返回。 */
function execSessionsFilter(sessions: ExecSession[], _project: ProjectEntry): ExecSession[] {
  return sessions;
}
