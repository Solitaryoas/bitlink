import { useEffect, useRef, useState } from "react";

import { cn } from "../lib/utils";
import type { ProjectEntry } from "../lib/api";
import { Button } from "./ui/button";
import { Markdown } from "./Markdown";

/**
 * 对话页：把 `POST /api/chat` 的 SSE 事件流渲染成"消息气泡 + 工具卡片"。
 *
 * 后端发的是 dsh headless 的原生事件（session / status / tool_call /
 * tool_result / text / final / error），这里按 type 分别处理：
 * - text：逐段拼到当前助手消息里（真流式）
 * - tool_call / tool_result：按 callId 配成一张工具卡片，状态 运行中→完成/失败
 * - final：本轮结束，解除"生成中"
 * 用 fetch + ReadableStream 读 SSE（EventSource 只能 GET，这里要 POST 带消息体）。
 */

type ToolStatus = "running" | "completed" | "error" | "cancelled" | "interrupted";

interface ToolCard {
  callId: string;
  tool: string;
  input: unknown;
  status: ToolStatus;
  result?: string;
}

interface DispatchCard {
  id: string;
  title: string;
  status: string;
  priority?: number;
  blocked_by?: string[];
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: ToolCard[];
  cards?: DispatchCard[];
  error?: string;
  cancelled?: boolean;
  interrupted?: boolean;
  done: boolean;
  attachments?: string[]; // 用户消息附带的文件名（仅展示）
}

interface ChatOptions {
  models: { id: string; label: string; default: boolean }[];
  permission_modes: string[];
  default_permission_mode: string;
}

interface UploadedAttachment {
  path: string; // 服务端绝对路径
  name: string;
}

const PERMISSION_LABEL: Record<string, string> = {
  "read-only": "只读",
  "workspace-write": "可写工作区",
  "danger-full-access": "完全访问",
};

const CARD_STATUS_LABEL: Record<string, string> = {
  ready: "待执行",
  running: "执行中",
  review: "复审中",
  done: "完成",
  failed: "失败",
  blocked: "阻塞",
  cancelled: "已取消",
};

function parseDispatchCards(value: unknown): DispatchCard[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(
      item && typeof item === "object" && typeof (item as Record<string, unknown>).id === "string"
      && typeof (item as Record<string, unknown>).title === "string",
    ))
    .map((item) => ({
      id: String(item.id),
      title: String(item.title),
      status: typeof item.status === "string" ? item.status : "ready",
      priority: typeof item.priority === "number" ? item.priority : 0,
      blocked_by: Array.isArray(item.blocked_by) ? item.blocked_by.map(String) : [],
    }));
}

const TOOL_LABEL: Record<string, string> = {
  pwsh: "运行命令",
  read: "读文件",
  write: "写文件",
  edit: "改文件",
  glob: "查找文件",
  grep: "搜索内容",
  skill: "加载技能",
  web_search: "联网搜索",
  web_fetch: "抓取网页",
};

function toolTitle(tool: string) {
  return TOOL_LABEL[tool] ?? tool;
}

/** 从工具 input 里抽一行最能说明"在干什么"的摘要。 */
function toolSummary(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const obj = input as Record<string, unknown>;
  if (typeof obj.command === "string") return obj.command;
  if (typeof obj.file_path === "string") return obj.file_path;
  if (typeof obj.path === "string") return obj.path;
  if (typeof obj.pattern === "string") return obj.pattern;
  if (typeof obj.query === "string") return obj.query;
  if (typeof obj.name === "string") return obj.name;
  return "";
}

let seq = 0;
function nextId() {
  seq += 1;
  return `m${Date.now()}-${seq}`;
}

const CHAT_STORAGE_PREFIX = "bitlink.chat.v1:";
const TURN_STORAGE_PREFIX = "bitlink.turn.v1:";
const MAX_STORED_MESSAGES = 100;
const MAX_STORED_RESULT_CHARS = 4000;

interface StoredChat {
  messages: ChatMessage[];
  draft: string;
  attachments: UploadedAttachment[];
}

function chatStorageKey(project: ProjectEntry | null) {
  return project ? `${CHAT_STORAGE_PREFIX}${project.data_dir}` : "";
}

function turnStorageKey(project: ProjectEntry | null) {
  return project ? `${TURN_STORAGE_PREFIX}${project.data_dir}` : "";
}

/** 活动轮次放 sessionStorage：同一标签页刷新能找回，其它标签页看不到，避免互停。 */
function readActiveTurn(project: ProjectEntry | null) {
  const key = turnStorageKey(project);
  if (!key) return null;
  try {
    return window.sessionStorage.getItem(key) || null;
  } catch {
    return null;
  }
}

function rememberActiveTurn(project: ProjectEntry | null, turnId: string) {
  const key = turnStorageKey(project);
  if (!key) return;
  try {
    window.sessionStorage.setItem(key, turnId);
  } catch {
    /* 隐私模式下不持久化轮次，停止仍由当前实例负责 */
  }
}

function forgetActiveTurn(project: ProjectEntry | null, turnId?: string) {
  const key = turnStorageKey(project);
  if (!key) return;
  try {
    if (!turnId || window.sessionStorage.getItem(key) === turnId) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    /* 同上 */
  }
}

/** 历史记录只用于恢复显示，单个工具输出不无限占配额。 */
function compactForStorage(messages: ChatMessage[]): ChatMessage[] {
  return messages.slice(-MAX_STORED_MESSAGES).map((msg) => ({
    ...msg,
    tools: msg.tools.map((tool) => (
      tool.result && tool.result.length > MAX_STORED_RESULT_CHARS
        ? { ...tool, result: `${tool.result.slice(0, MAX_STORED_RESULT_CHARS)}\n…（历史记录已截断）` }
        : tool
    )),
  }));
}

/** 本地记录只用于恢复显示；刷新前未完成的流必须标成中断，不能伪装成功或已停止。 */
function loadStoredChat(project: ProjectEntry | null): StoredChat {
  const empty: StoredChat = { messages: [], draft: "", attachments: [] };
  const key = chatStorageKey(project);
  if (!key) return empty;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<StoredChat>;
    const messages = (Array.isArray(parsed.messages) ? parsed.messages : [])
      .filter((msg): msg is ChatMessage => Boolean(
        msg && (msg.role === "user" || msg.role === "assistant")
        && typeof msg.id === "string" && typeof msg.text === "string" && Array.isArray(msg.tools),
      ))
      .slice(-MAX_STORED_MESSAGES)
      .map((msg) => {
        const interrupted = msg.role === "assistant" && (!msg.done || msg.interrupted === true);
        return {
          ...msg,
          done: msg.role === "user" ? true : msg.done || interrupted,
          interrupted,
          tools: msg.tools.map((tool) =>
            interrupted && tool.status === "running" ? { ...tool, status: "interrupted" as ToolStatus } : tool,
          ),
        };
      });
    const attachments = (Array.isArray(parsed.attachments) ? parsed.attachments : [])
      .filter((att): att is UploadedAttachment => Boolean(
        att && typeof att.path === "string" && typeof att.name === "string",
      ));
    return {
      messages,
      draft: typeof parsed.draft === "string" ? parsed.draft : "",
      attachments,
    };
  } catch {
    return empty;
  }
}

export function Chat({ project }: { project: ProjectEntry | null }) {
  // App 以项目 path 作为 Chat 的 key，所以一个组件实例只对应一个本地会话。
  const [initial] = useState(() => loadStoredChat(project));
  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages);
  const [draft, setDraft] = useState(initial.draft);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState("");
  const [model, setModel] = useState("");
  const [permission, setPermission] = useState("workspace-write");
  const [mode, setMode] = useState<"chat" | "dispatch">("chat");
  const [attachments, setAttachments] = useState<UploadedAttachment[]>(initial.attachments);
  const [options, setOptions] = useState<ChatOptions | null>(null);
  const [uploading, setUploading] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followOutputRef = useRef(true);
  const activeTurnRef = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // 拉一次模型 / 权限模式选项
  useEffect(() => {
    let alive = true;
    fetch("/api/chat/options")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: ChatOptions) => {
        if (!alive) return;
        setOptions(data);
        const def = data.models.find((m) => m.default);
        setModel((cur) => cur || def?.id || data.models[0]?.id || "");
        setPermission((cur) => cur || data.default_permission_mode);
      })
      .catch(() => {
        /* 选项拉不到就保持默认，不影响对话 */
      });
    return () => {
      alive = false;
    };
  }, []);

  // pagehide 与旧流断开存在时序竞争；恢复页面时再幂等停止一次，确保旧 agent 不继续跑。
  // 依赖 data_dir 而不是 project 对象：看板快照每次推送都会换新对象，按对象身份重跑会误停正在生成的轮次。
  useEffect(() => {
    const turnId = readActiveTurn(project);
    if (!project || !turnId) return;
    void fetch("/api/chat/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: project.data_dir, turn_id: turnId }),
      keepalive: true,
    }).then(() => {
      // 请求已送达就清掉记录；404 也表示该轮已经结束，不必下次再发。
      forgetActiveTurn(project, turnId);
    }).catch(() => {
      // 旧轮次可能已正常结束或刚被 pagehide 停止；恢复显示不依赖该请求成功。
    });
  }, [project?.data_dir]);

  useEffect(() => {
    const key = chatStorageKey(project);
    if (!key) return;
    try {
      window.localStorage.setItem(key, JSON.stringify({
        version: 1,
        messages: compactForStorage(messages),
        draft,
        attachments,
      }));
    } catch {
      // 隐私模式或配额不足时仍允许对话，只是不承诺刷新后恢复。
    }
  }, [project, messages, draft, attachments, busy]);

  useEffect(() => {
    const onPageHide = () => {
      const turnId = readActiveTurn(project) ?? activeTurnRef.current;
      if (!project || !turnId || typeof navigator.sendBeacon !== "function") return;
      // pagehide 中普通 fetch 不可靠；sendBeacon 会随页面卸载把真实停止请求交给服务端。
      navigator.sendBeacon(
        "/api/chat/stop",
        new Blob([JSON.stringify({ project: project.data_dir, turn_id: turnId })], {
          type: "application/json",
        }),
      );
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [project]);

  useEffect(() => {
    const node = scrollRef.current;
    // 用户向上翻时不再被每个流式片段拽回底部。
    if (node && followOutputRef.current) {
      node.scrollTop = node.scrollHeight;
      setShowJump(false);
    }
  }, [messages]);

  const updateLast = (mutate: (msg: ChatMessage) => ChatMessage) => {
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const copy = prev.slice();
      copy[copy.length - 1] = mutate(copy[copy.length - 1]);
      return copy;
    });
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    if (!project) {
      setNotice("先选一个项目，对话要对着一个项目目录干活");
      return;
    }
    setNotice("");
    setDraft("");
    setBusy(true);
    setStopping(false);
    const turnId = nextId();
    activeTurnRef.current = turnId;
    rememberActiveTurn(project, turnId);
    followOutputRef.current = true;
    setShowJump(false);
    const sentAttachments = attachments.map((a) => a.path);
    const sentNames = attachments.map((a) => a.name);
    setMessages((prev) => [
      ...prev,
      { id: nextId(), role: "user", text, tools: [], done: true, attachments: sentNames },
      { id: nextId(), role: "assistant", text: "", tools: [], done: false },
    ]);
    setAttachments([]);

    let failure = "";
    let finished = false;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: project.data_dir,
          turn_id: turnId,
          text,
          mode,
          model: model || undefined,
          permission_mode: permission || undefined,
          attachments: sentAttachments,
        }),
      });
      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail || `HTTP ${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      // SSE：块之间用空行分隔；逐块解析 event:/data:
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sep = buffer.indexOf("\n\n");
        while (sep >= 0) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          handleBlock(block);
          sep = buffer.indexOf("\n\n");
        }
      }
      finished = true;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    } finally {
      updateLast((msg) => ({
        ...msg,
        done: true,
        tools: msg.tools.map((tool) =>
          tool.status === "running"
            ? { ...tool, status: (msg.cancelled ? "cancelled" : "error") as ToolStatus }
            : tool,
        ),
        error: failure && !msg.cancelled ? failure : msg.error,
      }));
      setBusy(false);
      setStopping(false);
      activeTurnRef.current = null;
      // 流异常中断（含刷新卸载）时保留轮次记录，交给下一次挂载或 pagehide 去真正停止。
      if (finished) forgetActiveTurn(project, turnId);
      else rememberActiveTurn(project, turnId);
    }
  };

  const stop = async () => {
    const turnId = activeTurnRef.current;
    if (!project || !turnId || stopping) return;
    setStopping(true);
    setNotice("");
    try {
      const response = await fetch("/api/chat/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: project.data_dir, turn_id: turnId }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail || `HTTP ${response.status}`);
      }
      updateLast((msg) => ({
        ...msg,
        done: true,
        cancelled: true,
        tools: msg.tools.map((tool) =>
          tool.status === "running" ? { ...tool, status: "cancelled" as ToolStatus } : tool,
        ),
      }));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
      setStopping(false);
    }
  };

  const handleBlock = (block: string) => {
    let dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }
    applyEvent(event);
  };

  const applyEvent = (event: Record<string, unknown>) => {
    const type = event.type as string;
    if (type === "text") {
      const piece = (event.text as string) ?? "";
      updateLast((msg) => ({ ...msg, text: msg.text + piece }));
    } else if (type === "tool_call") {
      const card: ToolCard = {
        callId: String(event.callId ?? nextId()),
        tool: String(event.tool ?? "tool"),
        input: event.input,
        status: "running",
      };
      updateLast((msg) => ({ ...msg, tools: [...msg.tools, card] }));
    } else if (type === "tool_result") {
      const callId = String(event.callId ?? "");
      const ok = (event.status as string) !== "error";
      const result = typeof event.result === "string" ? event.result : JSON.stringify(event.result ?? "");
      updateLast((msg) => ({
        ...msg,
        tools: msg.tools.map((tool) =>
          tool.callId === callId ? { ...tool, status: ok ? "completed" : "error", result } : tool,
        ),
      }));
    } else if (type === "cards") {
      const cards = parseDispatchCards(event.cards);
      const message = typeof event.message === "string" ? event.message : "";
      updateLast((msg) => ({ ...msg, cards, text: msg.text || message }));
    } else if (type === "error") {
      updateLast((msg) => ({ ...msg, error: String(event.message ?? "出错了") }));
    } else if (type === "cancelled") {
      updateLast((msg) => ({
        ...msg,
        done: true,
        cancelled: true,
        tools: msg.tools.map((tool) =>
          tool.status === "running" ? { ...tool, status: "cancelled" as ToolStatus } : tool,
        ),
      }));
    }
    // session / status / final / stderr 不再单独展示
  };

  const uploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !project) return;
    setUploading(true);
    setNotice("");
    try {
      for (const file of Array.from(files)) {
        const response = await fetch(
          `/api/chat/upload?project=${encodeURIComponent(project.data_dir)}&name=${encodeURIComponent(file.name)}`,
          { method: "POST", body: file },
        );
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new Error(detail || `上传失败 HTTP ${response.status}`);
        }
        const data = (await response.json()) as { path: string; name: string };
        setAttachments((prev) => [...prev, { path: data.path, name: data.name }]);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  if (!project) {
    return (
      <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">
        没有可展示的项目
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={(event) => {
            const node = event.currentTarget;
            const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 96;
            followOutputRef.current = nearBottom;
            setShowJump(!nearBottom);
          }}
          className="h-full overflow-y-auto px-3 py-5 sm:px-4"
        >
          <div className="mx-auto flex max-w-[720px] flex-col gap-6">
            {messages.length === 0 && (
              <div className="mt-16 flex flex-col items-center gap-2 text-center">
                <div className="grid size-11 place-items-center rounded-[14px] bg-[color:var(--color-accent-tint)] text-[18px] font-bold text-[color:var(--color-accent)] dark:bg-[color:color-mix(in_srgb,var(--color-accent)_20%,transparent)] dark:text-[#9bb6ff]">
                  B
                </div>
                <p className="text-[13px] text-[color:var(--color-faint)]">
                  对着 <span className="font-medium text-[color:var(--color-muted)]">{project.name}</span> 聊点什么，agent 会在这个项目目录里读文件、跑命令。
                </p>
              </div>
            )}
            {messages.map((msg) => <MessageRow key={msg.id} msg={msg} />)}
          </div>
        </div>
        {showJump && (
          <button
            type="button"
            onClick={() => {
              followOutputRef.current = true;
              const node = scrollRef.current;
              if (node) node.scrollTop = node.scrollHeight;
              setShowJump(false);
            }}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-3 py-1.5 text-[12px] text-[color:var(--color-muted)] shadow-[0_2px_10px_rgba(20,20,19,0.10)] hover:text-[color:var(--color-ink)]"
          >
            ↓ 回到最新
          </button>
        )}
      </div>

      {notice && (
        <div className="mx-auto w-full max-w-[720px] px-4 pb-1 text-[12px] text-rose-500">{notice}</div>
      )}

      {/* 输入区：底部不淡出，composer 卡片自持一块实体底板（STYLE.md「Bottom edge」） */}
      <div className="shrink-0 px-4 pb-4 pt-2">
        <div className="mx-auto max-w-[720px]">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-0.5">
              {(["chat", "dispatch"] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setMode(item)}
                  disabled={busy}
                  aria-pressed={mode === item}
                  className={cn(
                    "rounded-[6px] px-2.5 py-1 text-[11px] transition-colors disabled:opacity-50",
                    mode === item
                      ? "bg-[color:var(--color-accent-tint)] font-medium text-[color:var(--color-accent)]"
                      : "text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)]",
                  )}
                >
                  {item === "chat" ? "对话" : "派发任务"}
                </button>
              ))}
            </div>
            {mode === "dispatch" && (
              <span className="text-[11px] text-[color:var(--color-faint)]">
                只建任务卡，不会自动执行；需要另开 bitlink daemon
              </span>
            )}
          </div>
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {attachments.map((att) => (
                <span
                  key={att.path}
                  className="inline-flex items-center gap-1 rounded-full border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-2.5 py-1 text-[11px] text-[color:var(--color-muted)]"
                >
                  {att.name}
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((a) => a.path !== att.path))}
                    className="text-[color:var(--color-faint)] hover:text-rose-500"
                    title="移除"
                    aria-label={`移除附件 ${att.name}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="overflow-hidden rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] shadow-[0_2px_8px_rgba(20,20,19,0.06)] transition-shadow focus-within:border-[color:var(--color-accent)]/35 focus-within:shadow-[0_4px_18px_rgba(20,20,19,0.10),0_1px_3px_rgba(20,20,19,0.05)]">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              aria-label="消息"
              rows={1}
              placeholder={busy
                ? (mode === "dispatch" ? "正在拆解任务卡…" : "正在生成…")
                : (mode === "dispatch" ? "描述要拆成任务卡的需求，Enter 派发，Shift+Enter 换行" : "输入消息，Enter 发送，Shift+Enter 换行")}
              className="max-h-[180px] min-h-[52px] w-full resize-none bg-transparent px-3.5 py-3 text-[13px] leading-6 text-[color:var(--color-ink)] outline-none"
            />

            <div className="flex flex-wrap items-center gap-1 border-t border-[color:var(--color-edge)] px-2 py-1.5">
              {/* 附件 */}
              <input
                ref={fileRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void uploadFiles(e.target.files)}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading || busy}
                title="添加附件（图片 / 文件）"
                className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[12px] text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] disabled:opacity-50"
              >
                <span className="text-[14px] leading-none">＋</span>
                {uploading ? "上传中" : "附件"}
              </button>

              {mode === "chat" && (
                <>
                  {/* 模型 */}
                  <label className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[12px] text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)]">
                    <span className="text-[color:var(--color-faint)]">模型</span>
                    <select
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      disabled={busy}
                      className="max-w-[150px] cursor-pointer bg-transparent text-[12px] text-[color:var(--color-ink)] outline-none"
                    >
                      {(options?.models ?? (model ? [{ id: model, label: model, default: true }] : [])).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  {/* 权限模式 */}
                  <label className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[12px] text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)]">
                    <span className="text-[color:var(--color-faint)]">权限</span>
                    <select
                      value={permission}
                      onChange={(e) => setPermission(e.target.value)}
                      disabled={busy}
                      className="cursor-pointer bg-transparent text-[12px] text-[color:var(--color-ink)] outline-none"
                    >
                      {(options?.permission_modes ?? ["read-only", "workspace-write", "danger-full-access"]).map((m) => (
                        <option key={m} value={m}>
                          {PERMISSION_LABEL[m] ?? m}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}

              {/* 当前目录（只读展示，就是选中的项目仓库） */}
              <span
                className="ml-1 hidden min-w-0 flex-1 items-center gap-1 truncate px-1 text-[11px] text-[color:var(--color-faint)] sm:inline-flex"
                title={project.path}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                </svg>
                <span className="truncate">{project.path}</span>
              </span>

              <div className="ml-auto">
                {busy ? (
                  mode === "dispatch" ? (
                    <Button variant="default" disabled>
                      拆解中…
                    </Button>
                  ) : (
                    <Button variant="default" onClick={() => void stop()} disabled={stopping} aria-label="停止生成">
                      <span className="size-2 rounded-[1px] bg-current" aria-hidden />
                      {stopping ? "停止中…" : "停止生成"}
                    </Button>
                  )
                ) : (
                  <Button variant="primary" onClick={() => void send()} disabled={!draft.trim()}>
                    {mode === "dispatch" ? "派发" : "发送"}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function DispatchCardList({ cards }: { cards: DispatchCard[] }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-2.5">
      <div className="text-[11px] font-medium text-[color:var(--color-muted)]">
        本次派发 {cards.length} 张任务卡
      </div>
      {cards.map((card) => (
        <div key={card.id} className="rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2.5 py-2">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[12px] font-medium leading-5 text-[color:var(--color-ink)]">{card.title}</span>
            <span className="shrink-0 rounded-full bg-[color:var(--color-panel-2)] px-2 py-0.5 text-[10px] text-[color:var(--color-muted)]">
              {CARD_STATUS_LABEL[card.status] ?? card.status}
            </span>
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-[color:var(--color-faint)]">
            {card.id}
            {card.blocked_by && card.blocked_by.length > 0 ? ` · 依赖 ${card.blocked_by.join(", ")}` : ""}
          </div>
        </div>
      ))}
    </div>
  );
}

function MessageRow({ msg }: { msg: ChatMessage }) {
  if (msg.role === "user") {
    return (
      <div className="flex flex-col items-end gap-1.5">
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1">
            {msg.attachments.map((name) => (
              <span
                key={name}
                className="rounded-full border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted)]"
              >
                {name}
              </span>
            ))}
          </div>
        )}
        {/* 读者气泡：DeepSeek 卡的 bubble 洗色，而非品牌实心（STYLE.md「Palette」） */}
        <div className="max-w-[82%] whitespace-pre-wrap break-words rounded-[16px] rounded-br-[6px] bg-[color:var(--color-bubble)] px-3.5 py-2.5 text-[13px] leading-6 text-[color:var(--color-ink)]">
          {msg.text}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2.5">
      {msg.tools.length > 0 && <ProcessGroup tools={msg.tools} />}
      {msg.text && (
        <div className="text-[13px] leading-7 text-[color:var(--color-ink)]">
          <Markdown text={msg.text} />
          {!msg.done && <span className="bl-caret" aria-hidden />}
        </div>
      )}
      {msg.cards && msg.cards.length > 0 && <DispatchCardList cards={msg.cards} />}
      {!msg.text && !msg.done && msg.tools.length === 0 && !msg.cards?.length && (
        <div className="flex items-center gap-1.5 text-[12px] text-[color:var(--color-faint)]">
          <span className="size-1.5 animate-pulse rounded-full bg-[color:var(--color-accent)]" />
          正在思考…
        </div>
      )}
      {msg.cancelled && (
        <div className="text-[12px] text-[color:var(--color-muted)]">已停止生成</div>
      )}
      {msg.interrupted && (
        <div className="text-[12px] text-[color:var(--color-muted)]">页面刷新，输出未完整接收</div>
      )}
      {msg.error && (
        <div className="rounded-[8px] border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-300">
          {msg.error}
        </div>
      )}
    </div>
  );
}

/**
 * 过程行（STYLE.md「Process rows · Column」）：一组工具调用收成一张卡片，
 * 1px 描边 + 8px 圆角，每行 36px、12px 内缩，行间 0.5px 分隔线，行首无图标，
 * 行尾一个 chevron 表示可展开——比"每行一张独立卡片"更像 Claude Code。
 */
function ProcessGroup({ tools }: { tools: ToolCard[] }) {
  const count = tools.length;
  const running = tools.filter((t) => t.status === "running").length;
  const failed = tools.filter((t) => t.status === "error").length;
  const cancelled = tools.filter((t) => t.status === "cancelled").length;
  const interrupted = tools.filter((t) => t.status === "interrupted").length;
  const header =
    running > 0
      ? `正在处理 · ${count} 步`
      : failed > 0
        ? `处理完成 · ${failed} 步失败`
        : cancelled > 0
          ? `已停止 · ${cancelled} 步未完成`
          : interrupted > 0
            ? `已中断 · ${interrupted} 步未完成`
            : `处理完成 · ${count} 步`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5 text-[11px] text-[color:var(--color-faint)]">
        {running > 0 ? (
          <span className="size-1.5 animate-pulse rounded-full bg-amber-500" />
        ) : failed > 0 ? (
          <span className="size-1.5 rounded-full bg-rose-500" />
        ) : cancelled > 0 || interrupted > 0 ? (
          <span className="size-1.5 rounded-full bg-[color:var(--color-faint)]" />
        ) : (
          <span className="size-1.5 rounded-full bg-emerald-500" />
        )}
        {header}
      </div>
      <div className="overflow-hidden rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
        {tools.map((tool, index) => (
          <ToolRow key={tool.callId} tool={tool} first={index === 0} />
        ))}
      </div>
    </div>
  );
}

function ToolRow({ tool, first }: { tool: ToolCard; first: boolean }) {
  const [open, setOpen] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const dot =
    tool.status === "running"
      ? "bg-amber-500 animate-pulse"
      : tool.status === "error"
        ? "bg-rose-500"
        : tool.status === "cancelled" || tool.status === "interrupted"
          ? "bg-[color:var(--color-faint)]"
          : "bg-emerald-500";
  const verb =
    tool.status === "running"
      ? "正在"
      : tool.status === "error"
        ? "失败"
        : tool.status === "cancelled"
          ? "停止"
          : tool.status === "interrupted"
            ? "中断"
            : "完成";
  const summary = toolSummary(tool.input);
  return (
    <div className={first ? "" : "border-t-[0.5px] border-[color:var(--color-edge)]"}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 text-left transition-colors hover:bg-[color:var(--color-hover)]"
        style={{ height: 36 }}
      >
        <span className={cn("size-1.5 shrink-0 rounded-full", dot)} />
        <span className="shrink-0 text-[12px] font-medium text-[color:var(--color-ink)]">
          {verb} {toolTitle(tool.tool)}
        </span>
        {summary && (
          <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-faint)]">
            {summary}
          </code>
        )}
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className={cn("shrink-0 text-[color:var(--color-faint)] transition-transform", open && "rotate-90")}
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
      {open && (
        <div className="px-3 pb-2.5">
          {summary && (
            <pre className="mb-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-2 font-mono text-[11px] leading-5 text-[color:var(--color-muted)]">
              {summary}
            </pre>
          )}
          {tool.result !== undefined && (
            <pre
              onClick={() => setShowFull((v) => !v)}
              title={showFull ? "点击收起" : "点击展开全部"}
              className={cn(
                "bl-code cursor-pointer p-2.5 whitespace-pre-wrap break-words",
                showFull ? "max-h-none" : "max-h-[240px] overflow-auto",
              )}
            >
              {tool.result || "(空)"}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
