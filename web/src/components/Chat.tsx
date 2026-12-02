import { memo, useEffect, useRef, useState } from "react";

import { motion, useReducedMotion } from "framer-motion";

import { cn } from "../lib/utils";
import type { ProjectEntry } from "../lib/api";
import { Button } from "./ui/button";
import { CopyButton } from "./ui/copy-button";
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
  attachmentPaths?: string[]; // 用户消息附件的绝对路径，重试时复用
  queued?: boolean; // 用户消息已入队、等待当前回答完成
  at?: number; // 本轮开始时间戳，给等待行的回合时钟用
  thinking?: string; // dsh 的 thinking 事件（模型的推理草稿），与正文分开折叠展示
  mode?: "chat" | "dispatch"; // 产生这条回复时的模式，重试沿用它
  model?: string; // 产生这条回复时的模型，重试沿用它
  permission?: string; // 产生这条回复时的权限模式，重试沿用它
}

/** 一轮待发送的消息：发送时就冻结当时的模式/模型/权限/附件，避免被后续切换污染。 */
interface QueuedTurn {
  turnId: string;
  userMessageId: string;
  text: string;
  mode: "chat" | "dispatch";
  model: string;
  permission: string;
  attachments: string[];
  attachmentNames: string[];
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
  queue: QueuedTurn[];
}

function chatStorageKey(project: ProjectEntry | null, conversationId = "") {
  if (!project) return "";
  return `${CHAT_STORAGE_PREFIX}${project.data_dir}${conversationId ? `:${conversationId}` : ""}`;
}

function turnStorageKey(project: ProjectEntry | null, conversationId = "") {
  if (!project) return "";
  return `${TURN_STORAGE_PREFIX}${project.data_dir}${conversationId ? `:${conversationId}` : ""}`;
}

/** 活动轮次放 sessionStorage：同一标签页刷新能找回，其它标签页看不到，避免互停。 */
function readActiveTurn(project: ProjectEntry | null, conversationId = "") {
  const key = turnStorageKey(project, conversationId);
  if (!key) return null;
  try {
    return window.sessionStorage.getItem(key) || null;
  } catch {
    return null;
  }
}

function rememberActiveTurn(project: ProjectEntry | null, turnId: string, conversationId = "") {
  const key = turnStorageKey(project, conversationId);
  if (!key) return;
  try {
    window.sessionStorage.setItem(key, turnId);
  } catch {
    /* 隐私模式下不持久化轮次，停止仍由当前实例负责 */
  }
}

function forgetActiveTurn(project: ProjectEntry | null, turnId?: string, conversationId = "") {
  const key = turnStorageKey(project, conversationId);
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
function loadStoredChat(project: ProjectEntry | null, conversationId = ""): StoredChat {
  const empty: StoredChat = { messages: [], draft: "", attachments: [], queue: [] };
  const key = chatStorageKey(project, conversationId);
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
    const messageIds = new Set(messages.map((msg) => msg.id));
    const queue = (Array.isArray(parsed.queue) ? parsed.queue : [])
      .filter((item): item is QueuedTurn => Boolean(
        item && typeof item.turnId === "string" && typeof item.userMessageId === "string"
        && typeof item.text === "string" && Array.isArray(item.attachments)
        && Array.isArray(item.attachmentNames) && messageIds.has(item.userMessageId),
      ))
      .map((item) => ({
        ...item,
        mode: item.mode === "dispatch" ? "dispatch" as const : "chat" as const,
        model: typeof item.model === "string" ? item.model : "",
        permission: typeof item.permission === "string" ? item.permission : "workspace-write",
      }));
    return {
      messages,
      draft: typeof parsed.draft === "string" ? parsed.draft : "",
      attachments,
      queue,
    };
  } catch {
    return empty;
  }
}

export function Chat({
  project,
  conversationId = "",
  cwd,
  initialDraft,
  onFirstMessage,
}: {
  project: ProjectEntry | null;
  conversationId?: string;
  /** 调度会话的工作目录；worktree 工作区会传对应 worktree 路径。 */
  cwd?: string;
  /** 首次打开且没有历史/草稿时预填到输入框，比如待办转交 AI。 */
  initialDraft?: string;
  onFirstMessage?: (text: string) => void;
}) {
  // 一个组件实例对应一个指挥会话：App/ChatWorkspace 以 (项目, 会话) 作为 key。
  const [initial] = useState(() => loadStoredChat(project, conversationId));
  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages);
  const [draft, setDraft] = useState(
    () =>
      initial.draft ||
      (initial.messages.length === 0 && initialDraft ? initialDraft : ""),
  );
  const [busy, setBusy] = useState(false);
  const [activeMode, setActiveMode] = useState<"chat" | "dispatch" | null>(null);
  const [queue, setQueue] = useState<QueuedTurn[]>(initial.queue);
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
  const activeAssistantRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const queueRef = useRef<QueuedTurn[]>(initial.queue);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // 滚动跟随：单条 rAF 循环把 scrollTop 缓动贴向底部，内容边长边追，
  // 不是每个流式片段硬跳一次（硬跳会被下一个片段反复打断，观感就是卡顿）。
  const scrollRafRef = useRef<number | null>(null);
  const lastTopRef = useRef(0);
  const didInitScrollRef = useRef(false);
  const touchYRef = useRef<number | null>(null);
  // 流式文本批处理：token 先攒进缓冲，~30ms 合并提交一次，渲染频率与 token 速率解耦。
  // field 区分往哪条通道追加：正文 text 或思考草稿 thinking。
  const textBufRef = useRef<{ id: string; field: "text" | "thinking"; text: string } | null>(null);
  const textTimerRef = useRef<number | null>(null);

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
    const turnId = readActiveTurn(project, conversationId);
    if (!project || !turnId) return;
    void fetch("/api/chat/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: project.data_dir, turn_id: turnId, cwd: cwd || undefined }),
      keepalive: true,
    }).then(() => {
      // 请求已送达就清掉记录；404 也表示该轮已经结束，不必下次再发。
      forgetActiveTurn(project, turnId, conversationId);
    }).catch(() => {
      // 旧轮次可能已正常结束或刚被 pagehide 停止；恢复显示不依赖该请求成功。
    });
  }, [project?.data_dir, conversationId, cwd]);

  useEffect(() => {
    const key = chatStorageKey(project, conversationId);
    if (!key) return;
    try {
      window.localStorage.setItem(key, JSON.stringify({
        version: 1,
        messages: compactForStorage(messages),
        draft,
        attachments,
        queue,
      }));
    } catch {
      // 隐私模式或配额不足时仍允许对话，只是不承诺刷新后恢复。
    }
  }, [project, conversationId, messages, draft, attachments, queue, busy]);

  useEffect(() => {
    const onPageHide = () => {
      const turnId = readActiveTurn(project, conversationId) ?? activeTurnRef.current;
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
  }, [project, conversationId]);

  // 缓动贴底：每帧吃掉剩余距离的 30%，内容增长时目标跟着变，循环不被打断。
  //  settled 且不再跟随时自行停表；下一次 messages 变化再启动。
  const pumpScroll = () => {
    if (scrollRafRef.current != null) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const step = () => {
      scrollRafRef.current = null;
      const node = scrollRef.current;
      if (!node || !followOutputRef.current) return;
      const target = node.scrollHeight - node.clientHeight;
      const gap = target - node.scrollTop;
      if (reduce || gap <= 0.5) {
        node.scrollTop = target;
        lastTopRef.current = node.scrollTop;
        return;
      }
      node.scrollTop += Math.max(gap * 0.3, 0.75);
      lastTopRef.current = node.scrollTop;
      scrollRafRef.current = requestAnimationFrame(step);
    };
    scrollRafRef.current = requestAnimationFrame(step);
  };

  useEffect(() => {
    const node = scrollRef.current;
    if (!node || !followOutputRef.current) return;
    setShowJump(false);
    // 首次挂载（含刷新恢复的历史）直接落底，不做长距离 glide。
    if (!didInitScrollRef.current) {
      didInitScrollRef.current = true;
      node.scrollTop = node.scrollHeight;
      lastTopRef.current = node.scrollTop;
      return;
    }
    pumpScroll();
  }, [messages]);

  // 卸载时停掉滚动循环与文本批处理定时器
  useEffect(() => {
    return () => {
      if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
      if (textTimerRef.current != null) window.clearTimeout(textTimerRef.current);
    };
  }, []);

  const updateMessage = (messageId: string, mutate: (msg: ChatMessage) => ChatMessage) => {
    setMessages((prev) => prev.map((msg) => (msg.id === messageId ? mutate(msg) : msg)));
  };

  // 把缓冲里的文本一次性提交；非 text 事件与回合收尾前先调用，保证事件顺序不乱。
  const flushText = () => {
    if (textTimerRef.current != null) {
      window.clearTimeout(textTimerRef.current);
      textTimerRef.current = null;
    }
    const buf = textBufRef.current;
    textBufRef.current = null;
    if (buf && buf.text) {
      if (buf.field === "thinking") {
        updateMessage(buf.id, (msg) => ({ ...msg, thinking: (msg.thinking ?? "") + buf.text }));
      } else {
        updateMessage(buf.id, (msg) => ({ ...msg, text: msg.text + buf.text }));
      }
    }
  };

  const queueText = (assistantId: string, piece: string, field: "text" | "thinking" = "text") => {
    if (!piece) return;
    if (!textBufRef.current || textBufRef.current.id !== assistantId || textBufRef.current.field !== field) {
      // 正文与思考交替到达时先各自落账，再做多行连续思考的换行分隔。
      flushText();
      if (field === "thinking") piece = piece.replace(/^\n+/, "");
      textBufRef.current = { id: assistantId, field, text: "" };
    } else if (field === "thinking") {
      piece = "\n" + piece.replace(/^\n+/, "");
    }
    textBufRef.current.text += piece;
    if (textTimerRef.current == null) {
      textTimerRef.current = window.setTimeout(flushText, 30);
    }
  };

  const setQueueItems = (items: QueuedTurn[]) => {
    queueRef.current = items;
    setQueue(items);
  };

  const runTurn = async (item: QueuedTurn) => {
    if (!project) return;
    busyRef.current = true;
    setBusy(true);
    setActiveMode(item.mode);
    setStopping(false);
    activeTurnRef.current = item.turnId;
    const assistantId = nextId();
    activeAssistantRef.current = assistantId;
    rememberActiveTurn(project, item.turnId, conversationId);
    followOutputRef.current = true;
    setShowJump(false);
    setMessages((prev) => {
      const index = prev.findIndex((msg) => msg.id === item.userMessageId);
      const assistant: ChatMessage = {
        id: assistantId,
        role: "assistant",
        text: "",
        tools: [],
        done: false,
        at: Date.now(),
        mode: item.mode,
        model: item.model,
        permission: item.permission,
      };
      if (index < 0) return [...prev, assistant];
      const copy = prev.slice();
      copy[index] = { ...copy[index], queued: false };
      copy.splice(index + 1, 0, assistant);
      return copy;
    });

    let failure = "";
    let finished = false;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: project.data_dir,
          turn_id: item.turnId,
          text: item.text,
          mode: item.mode,
          model: item.model || undefined,
          permission_mode: item.permission || undefined,
          attachments: item.attachments,
          conversation_id: conversationId || undefined,
          cwd: cwd || undefined,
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
          handleBlock(block, assistantId);
          sep = buffer.indexOf("\n\n");
        }
      }
      finished = true;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    } finally {
      flushText();
      updateMessage(assistantId, (msg) => ({
        ...msg,
        done: true,
        tools: msg.tools.map((tool) =>
          tool.status === "running"
            ? { ...tool, status: (msg.cancelled ? "cancelled" : "error") as ToolStatus }
            : tool,
        ),
        error: failure && !msg.cancelled ? failure : msg.error,
      }));
      busyRef.current = false;
      setBusy(false);
      setActiveMode(null);
      setStopping(false);
      if (activeAssistantRef.current === assistantId) activeAssistantRef.current = null;
      if (activeTurnRef.current === item.turnId) activeTurnRef.current = null;
      // 流异常中断（含刷新卸载）时保留轮次记录，交给下一次挂载或 pagehide 去真正停止。
      if (finished) forgetActiveTurn(project, item.turnId, conversationId);
      else rememberActiveTurn(project, item.turnId, conversationId);
    }
  };

  const drainQueue = async () => {
    if (busyRef.current) return;
    const item = queueRef.current[0];
    if (!item) return;
    setQueueItems(queueRef.current.slice(1));
    await runTurn(item);
    if (queueRef.current.length > 0) void drainQueue();
  };

  // 刷新后继续处理刷新前已经排队的消息；先等页面挂载时的 stop 请求把旧轮次清掉。
  useEffect(() => {
    if (initial.queue.length === 0) return;
    const timer = window.setTimeout(() => {
      void drainQueue();
    }, 800);
    return () => window.clearTimeout(timer);
  }, []);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    if (!project) {
      setNotice("先选一个项目，对话要对着一个项目目录干活");
      return;
    }
    setNotice("");
    setDraft("");
    // 首条消息回调：父层据此给会话命名；App 当前未传，可选链零副作用
    if (messages.length === 0) onFirstMessage?.(text);
    const userMessageId = nextId();
    const sentAttachments = attachments.map((a) => a.path);
    const sentNames = attachments.map((a) => a.name);
    const item: QueuedTurn = {
      turnId: nextId(),
      userMessageId,
      text,
      mode,
      model,
      permission,
      attachments: sentAttachments,
      attachmentNames: sentNames,
    };
    const shouldQueue = busyRef.current || queueRef.current.length > 0;
    setMessages((prev) => [
      ...prev,
      {
        id: userMessageId,
        role: "user",
        text,
        tools: [],
        done: true,
        attachments: sentNames,
        attachmentPaths: sentAttachments,
        queued: shouldQueue,
      },
    ]);
    setAttachments([]);
    setQueueItems([...queueRef.current, item]);
    if (!busyRef.current) void drainQueue();
  };

  /** 重试最后一条失败的回复：复用上一条用户消息、附件和当时的模式/模型。 */
  const retry = (failed: ChatMessage) => {
    if (busyRef.current) return;
    const index = messages.findIndex((msg) => msg.id === failed.id);
    if (index < 0 || index !== messages.length - 1) return;
    const user = [...messages.slice(0, index)].reverse().find((msg) => msg.role === "user");
    if (!user) return;
    const item: QueuedTurn = {
      turnId: nextId(),
      userMessageId: user.id,
      text: user.text,
      mode: failed.mode ?? mode,
      model: failed.model ?? model,
      permission: failed.permission ?? permission,
      attachments: user.attachmentPaths ?? [],
      attachmentNames: user.attachments ?? [],
    };
    setNotice("");
    setMessages((prev) => prev.filter((msg) => msg.id !== failed.id));
    setQueueItems([...queueRef.current, item]);
    if (!busyRef.current) void drainQueue();
  };

  const stop = async () => {
    const turnId = activeTurnRef.current;
    const assistantId = activeAssistantRef.current;
    if (!project || !turnId || stopping) return;
    setStopping(true);
    setNotice("");
    try {
      const response = await fetch("/api/chat/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: project.data_dir, turn_id: turnId, conversation_id: conversationId || undefined }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail || `HTTP ${response.status}`);
      }
      if (assistantId) {
        flushText();
        updateMessage(assistantId, (msg) => ({
          ...msg,
          done: true,
          cancelled: true,
          tools: msg.tools.map((tool) =>
            tool.status === "running" ? { ...tool, status: "cancelled" as ToolStatus } : tool,
          ),
        }));
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
      setStopping(false);
    }
  };

  const handleBlock = (block: string, assistantId: string) => {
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
    applyEvent(event, assistantId);
  };

  const applyEvent = (event: Record<string, unknown>, assistantId: string) => {
    const type = event.type as string;
    if (type === "text") {
      queueText(assistantId, (event.text as string) ?? "");
      return;
    }
    if (type === "thinking") {
      queueText(assistantId, (event.text as string) ?? "", "thinking");
      return;
    }
    // 非文本事件先把攒着的文本落账，保证「文本 → 工具卡」的先后顺序不乱
    flushText();
    if (type === "tool_call") {
      const card: ToolCard = {
        callId: String(event.callId ?? nextId()),
        tool: String(event.tool ?? "tool"),
        input: event.input,
        status: "running",
      };
      updateMessage(assistantId, (msg) => ({ ...msg, tools: [...msg.tools, card] }));
    } else if (type === "tool_result") {
      const callId = String(event.callId ?? "");
      const ok = (event.status as string) !== "error";
      const result = typeof event.result === "string" ? event.result : JSON.stringify(event.result ?? "");
      updateMessage(assistantId, (msg) => ({
        ...msg,
        tools: msg.tools.map((tool) =>
          tool.callId === callId ? { ...tool, status: ok ? "completed" : "error", result } : tool,
        ),
      }));
    } else if (type === "cards") {
      const cards = parseDispatchCards(event.cards);
      const message = typeof event.message === "string" ? event.message : "";
      updateMessage(assistantId, (msg) => ({ ...msg, cards, text: msg.text || message }));
    } else if (type === "error") {
      updateMessage(assistantId, (msg) => ({ ...msg, error: String(event.message ?? "出错了") }));
    } else if (type === "cancelled") {
      updateMessage(assistantId, (msg) => ({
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
    // 中文输入法用 Enter 确认候选词时不能当发送；keyCode 229 兼容旧浏览器。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  if (!project) {
    return (
      <div className="grid flex-1 place-items-center text-ui text-[color:var(--color-muted)]">
        没有可展示的项目
      </div>
    );
  }

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "早上好" : hour < 18 ? "下午好" : "晚上好";

  // composer 在空态与对话态各挂一次位置，内容只写一份
  const composer = (
    <div className="mx-auto w-full max-w-[760px]">
      {notice && (
        <div className="px-1 pb-2 text-meta text-[color:var(--color-danger)]">{notice}</div>
      )}
      {queue.length > 0 && (
        <div className="mb-2 flex items-center gap-1.5 px-1 text-meta text-[color:var(--color-faint)]">
          <span className="size-1.5 rounded-full bg-[color:var(--color-warning)]" />
          队列中 {queue.length} 条，当前回答完成后依次发送
        </div>
      )}

      {/* composer 卡：聚焦态由 .bl-composer 画发丝边提亮 + halo（STYLE.md「Focus」） */}
      <div className="bl-composer overflow-hidden rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 border-b-[0.5px] border-[color:var(--color-edge)] px-3 pb-2.5 pt-3">
            {attachments.map((att) => (
              <span
                key={att.path}
                className="inline-flex items-center gap-1.5 rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-2 py-1 text-meta text-[color:var(--color-muted)]"
              >
                <span className="max-w-[180px] truncate">{att.name}</span>
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((a) => a.path !== att.path))}
                  className="grid size-4 place-items-center rounded-full leading-none hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
                  title="移除"
                  aria-label={`移除附件 ${att.name}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          aria-label="消息"
          rows={1}
          placeholder={busy
            ? (activeMode === "dispatch" ? "正在拆解任务卡…可继续输入，加入队列等待派发" : "正在回答…可继续输入，加入队列等待发送")
            : (mode === "dispatch" ? "描述要拆成任务卡的需求，Enter 派发，Shift+Enter 换行" : "输入消息，Enter 发送，Shift+Enter 换行")}
          className="block max-h-[200px] min-h-[60px] w-full resize-none bg-transparent px-4 pb-2 pt-4 text-body leading-relaxed text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)]"
        />

        {/* 底部托盘：附件 · 模式 · 模型 · 权限 …… 目录 …… 停止 / 发送 */}
        <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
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
            disabled={uploading}
            title="添加附件（图片 / 文件）"
            aria-label="添加附件"
            className="grid size-7 shrink-0 place-items-center rounded-full border border-[color:var(--color-edge)] text-[15px] leading-none text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)] disabled:opacity-50"
          >
            ＋
          </button>

          {/* 模式：带底的分段组，选中项从画布上「剪」出来带发丝边 */}
          <div className="inline-flex rounded-full bg-[color:var(--color-hover)] p-0.5">
            {(["chat", "dispatch"] as const).map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setMode(item)}
                aria-pressed={mode === item}
                className={cn(
                  "rounded-full px-2.5 py-1 text-meta transition-colors",
                  mode === item
                    ? "bg-[color:var(--color-panel)] font-medium text-[color:var(--color-ink)] shadow-[0_0_0_0.5px_var(--color-edge)]"
                    : "text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]",
                )}
              >
                {item === "chat" ? "对话" : "派发任务"}
              </button>
            ))}
          </div>

          {mode === "chat" && (
            <>
              <label className="inline-flex h-7 items-center gap-1 rounded-[8px] px-2 text-meta text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)]">
                <select
                  aria-label="模型"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="max-w-[160px] cursor-pointer bg-transparent text-meta text-[color:var(--color-ink)] outline-none"
                >
                  {(options?.models ?? (model ? [{ id: model, label: model, default: true }] : [])).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex h-7 items-center gap-1 rounded-[8px] px-2 text-meta text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)]">
                <select
                  aria-label="权限模式"
                  value={permission}
                  onChange={(e) => setPermission(e.target.value)}
                  className="cursor-pointer bg-transparent text-meta text-[color:var(--color-ink)] outline-none"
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
            className="ml-1 hidden min-w-0 flex-1 items-center gap-1 truncate px-1 font-mono text-meta text-[color:var(--color-faint)] sm:inline-flex"
            title={cwd || project.path}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
            <span className="truncate">{cwd || project.path}</span>
          </span>

          <div className="ml-auto flex items-center gap-1.5">
            {busy && activeMode === "chat" && (
              <Button variant="ghost" onClick={() => void stop()} disabled={stopping} aria-label="停止生成">
                <span className="size-2 rounded-[2px] bg-current" aria-hidden />
                {stopping ? "停止中…" : "停止生成"}
              </Button>
            )}
            {busy && activeMode === "dispatch" && (
              <span className="text-meta text-[color:var(--color-faint)]">拆解中…</span>
            )}
            {/* 主按钮走 pill（STYLE.md「Shapes」：CTA 用 pill） */}
            <Button
              variant="primary"
              onClick={() => void send()}
              disabled={!draft.trim()}
              className="rounded-full px-4"
            >
              {busy ? "加入队列" : (mode === "dispatch" ? "派发" : "发送")}
            </Button>
          </div>
        </div>

        {mode === "dispatch" && (
          <div className="border-t-[0.5px] border-[color:var(--color-edge)] px-4 py-2 text-meta text-[color:var(--color-faint)]">
            只建任务卡，不会自动执行；需要另开 bitlink worker
          </div>
        )}
      </div>
    </div>
  );

  // 空态（STYLE.md「Home · Classic」）：serif 问候居中，composer 在滚动体垂直居中
  if (messages.length === 0) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full flex-col items-center justify-center gap-8 px-6 py-10">
          <div className="bl-enter flex flex-col items-center gap-4 text-center">
            <div className="grid size-10 place-items-center rounded-[12px] bg-[color:var(--color-accent)] text-[17px] font-bold text-[color:var(--color-accent-ink)]">
              B
            </div>
            <h1 className="bl-serif m-0 text-display text-[color:var(--color-ink)]">{greeting}</h1>
            <p className="m-0 max-w-[420px] text-body leading-relaxed text-[color:var(--color-muted)]">
              对着 <span className="font-medium text-[color:var(--color-ink)]">{project.name}</span> 聊点什么，agent 会在这个项目目录里读文件、跑命令。
            </p>
            <div className="flex max-w-[560px] flex-wrap justify-center gap-2">
              {(mode === "dispatch"
                ? ["拆解一个需求成任务卡", "把失败的卡重新拆解", "补一组可机检验收标准"]
                : ["解释这个项目的目录结构", "找出最近失败任务的原因", "检查 .gitignore 是否遗漏"]
              ).map((text) => (
                <button
                  key={text}
                  type="button"
                  onClick={() => {
                    setDraft(text);
                    textareaRef.current?.focus();
                  }}
                  className="rounded-full border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-3 py-1.5 text-meta text-[color:var(--color-muted)] transition-colors hover:border-[color:var(--color-edge-2)] hover:text-[color:var(--color-ink)]"
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
          <div className="w-full max-w-[760px]">{composer}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onWheel={(event) => {
            // 向上滚轮立刻断开跟随，不等滚出 96px 判定带，避免和缓动贴底「拔河」
            if (event.deltaY < 0) followOutputRef.current = false;
          }}
          onTouchStart={(event) => {
            touchYRef.current = event.touches[0]?.clientY ?? null;
          }}
          onTouchMove={(event) => {
            const y = event.touches[0]?.clientY;
            if (y != null && touchYRef.current != null && y > touchYRef.current + 2) {
              followOutputRef.current = false;
            }
            if (y != null) touchYRef.current = y;
          }}
          onScroll={(event) => {
            const node = event.currentTarget;
            const top = node.scrollTop;
            const nearBottom = node.scrollHeight - top - node.clientHeight < 96;
            setShowJump(!nearBottom);
            // 只在「人为向上」时断开跟随：rAF 贴底写入只会向下，不会误判；
            // 内容收起导致 scrollTop 被浏览器钳回时仍在底部附近，也不误判。
            if (nearBottom) {
              followOutputRef.current = true;
            } else if (top < lastTopRef.current - 1) {
              followOutputRef.current = false;
            }
            lastTopRef.current = top;
          }}
          className="bl-transcript bl-scroll-fade h-full overflow-y-auto px-4 pb-[calc(var(--bl-composer-fade-h)+24px)] pt-6"
        >
          <div className="mx-auto flex max-w-[760px] flex-col gap-7">
            {messages.map((msg, index) => (
              <MessageRow
                key={msg.id}
                msg={msg}
                onRetry={index === messages.length - 1 ? retry : undefined}
              />
            ))}
          </div>
        </div>
        {showJump && (
          <button
            type="button"
            onClick={() => {
              followOutputRef.current = true;
              setShowJump(false);
              pumpScroll();
            }}
            className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-3 py-1.5 text-meta text-[color:var(--color-muted)] shadow-card transition-colors hover:text-[color:var(--color-ink)]"
          >
            ↓ 回到最新
          </button>
        )}
      </div>

      {/*
        composer 座位：不透明 surface 横条，上沿压一条渐变带盖住滚出来的最后一行，
        transcript 的底部留白 = 渐变带高度（STYLE.md「Bottom edge」）
      */}
      <div className="bl-composer-seat relative shrink-0 px-4 pb-4">{composer}</div>
    </div>
  );
}

function DispatchCardList({ cards }: { cards: DispatchCard[] }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-2.5">
      <div className="text-meta font-medium text-[color:var(--color-muted)]">
        本次派发 {cards.length} 张任务卡
      </div>
      {cards.map((card) => (
        <div key={card.id} className="rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2.5 py-2">
          <div className="flex items-start justify-between gap-2">
            <span className="text-ui font-medium leading-5 text-[color:var(--color-ink)]">{card.title}</span>
            <span className="shrink-0 rounded-full bg-[color:var(--color-panel-2)] px-2 py-0.5 text-micro text-[color:var(--color-muted)]">
              {CARD_STATUS_LABEL[card.status] ?? card.status}
            </span>
          </div>
          <div className="mt-0.5 font-mono text-micro text-[color:var(--color-faint)]">
            {card.id.slice(0, 10)}
            {card.blocked_by && card.blocked_by.length > 0
              ? ` · 依赖 ${card.blocked_by.map((id) => id.slice(0, 8)).join(", ")}`
              : ""}
          </div>
        </div>
      ))}
    </div>
  );
}

// 消息进场缓动：与 index.css 的 --bl-ease-out 保持一致
const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

// memo：流式期间只有正在生成的那条消息对象换新，其余消息行整行跳过重渲染
const MessageRow = memo(function MessageRow({
  msg,
  onRetry,
}: {
  msg: ChatMessage;
  onRetry?: (msg: ChatMessage) => void;
}) {
  const reduce = useReducedMotion();
  const entrance = reduce
    ? { initial: false as const }
    : {
        initial: { opacity: 0, y: 12 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.3, ease: EASE_OUT },
      };

  if (msg.role === "user") {
    return (
      <motion.div {...entrance} className="flex flex-col items-end gap-1.5">
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1">
            {msg.attachments.map((name) => (
              <span
                key={name}
                className="rounded-full border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2.5 py-0.5 text-meta text-[color:var(--color-muted)]"
              >
                {name}
              </span>
            ))}
          </div>
        )}
        {/* 读者气泡：Claude 卡的暖灰 bubble，18px 圆角，右对齐收窄 */}
        <div className="max-w-[80%] whitespace-pre-wrap break-words rounded-[18px] bg-[color:var(--color-bubble)] px-4 py-2.5 text-body leading-relaxed text-[color:var(--color-ink)]">
          {msg.text}
        </div>
        {msg.queued && (
          <div className="flex items-center gap-1 text-meta text-[color:var(--color-faint)]">
            <span className="size-1.5 rounded-full bg-[color:var(--color-faint)]" />
            排队中
          </div>
        )}
      </motion.div>
    );
  }

  // 还没有任何可读内容且本轮未结束：画等待行（只有思考草稿时也算有内容，不再画等待行）
  const waiting = !msg.text && !msg.done && !msg.cards?.length && !msg.thinking;

  return (
    <motion.div {...entrance} className="group flex flex-col gap-3">
      {msg.thinking && (
        <ThinkingBlock
          text={msg.thinking}
          live={!msg.done && !msg.text && !(msg.cards && msg.cards.length > 0)}
        />
      )}
      {msg.tools.length > 0 && <ProcessGroup tools={msg.tools} />}
      {msg.text && (
        <div className="bl-fade-in text-body leading-relaxed text-[color:var(--color-ink)]">
          <Markdown text={msg.text} />
          {!msg.done && <span className="bl-caret" aria-hidden />}
        </div>
      )}
      {msg.cards && msg.cards.length > 0 && <DispatchCardList cards={msg.cards} />}
      {msg.text && msg.done && (
        <div className="flex items-center gap-2 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100">
          <CopyButton text={msg.text} label="复制回复" />
          {msg.at !== undefined && (
            <span className="text-meta text-[color:var(--color-faint)]">{formatClock(msg.at)}</span>
          )}
        </div>
      )}
      {waiting && <WaitingLine since={msg.at} />}
      {msg.cancelled && (
        <div className="text-meta text-[color:var(--color-muted)]">已停止生成</div>
      )}
      {msg.interrupted && (
        <div className="text-meta text-[color:var(--color-muted)]">页面刷新，输出未完整接收</div>
      )}
      {msg.error && (
        <div className="flex items-start gap-3 rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-danger-tint)] px-3 py-2 text-meta text-[color:var(--color-danger)]">
          <span className="min-w-0 flex-1 break-words">{msg.error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={() => onRetry(msg)}
              className="shrink-0 rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 py-1 text-meta text-[color:var(--color-danger)] transition-colors hover:bg-[color:var(--color-hover)]"
            >
              重试
            </button>
          )}
        </div>
      )}
    </motion.div>
  );
});

/** 助手回复时间：只显示时分，保持过程区安静。 */
function formatClock(value: number) {
  return new Date(value).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 回合时钟：从本轮开始计时，tabular 数字，本轮结束就不再渲染。 */
function TurnClock({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, []);
  const total = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return (
    <span className="font-mono text-meta tabular-nums text-[color:var(--color-faint)]">
      {mm}:{ss}
    </span>
  );
}

/**
 * 等待行（STYLE.md「Waiting line」）：accent 点阵 + 高光带扫过的文案 + 回合时钟。
 */
function WaitingLine({ since }: { since?: number }) {
  return (
    <div className="flex h-6 items-center gap-2 text-meta">
      <span className="bl-dots" aria-hidden>
        <span />
        <span />
        <span />
      </span>
      <span className="bl-shimmer-text">正在思考…</span>
      {since !== undefined && <TurnClock since={since} />}
    </div>
  );
}

/**
 * 思考草稿（dsh 的 thinking 事件）。Claude Code 的读法：正文还没出、本轮仍在生成时默认展开，
 * 一旦开始写正文就自动收起只留一行摘要，想看可点开。留白紧一点，和过程行同一梯队，不抢正文。
 */
const ThinkingBlock = memo(function ThinkingBlock({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(live);
  useEffect(() => {
    setOpen(live);
  }, [live]);
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="-mx-1 flex h-6 items-center gap-2 rounded-[6px] px-1 text-left text-meta text-[color:var(--color-muted)] transition-colors hover:text-[color:var(--color-ink)]"
      >
        {live ? (
          <span className="bl-dots" aria-hidden>
            <span />
            <span />
            <span />
          </span>
        ) : (
          <span className="size-1.5 rounded-full bg-[color:var(--color-faint)]" aria-hidden />
        )}
        <span className={cn(live && "bl-shimmer-text")}>{live ? "正在思考" : "思考过程"}</span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className={cn("shrink-0 text-[color:var(--color-faint)] transition-transform duration-200", open && "rotate-90")}
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
      <div className="bl-collapse" data-open={open}>
        <div className="bl-collapse-inner">
          <div className="border-l-2 border-[color:var(--color-edge-2)] pl-3 text-ui leading-relaxed whitespace-pre-wrap break-words text-[color:var(--color-muted)]">
            {text}
          </div>
        </div>
      </div>
    </div>
  );
});

/**
 * 过程行（STYLE.md「Process rows · Column」）：一组工具调用收成一张卡片，
 * 1px 描边 + 8px 圆角，每行 36px、12px 内缩，行间 0.5px 分隔线，行首无图标。
 * 计数行在卡外上方；整组跑完后默认收起，只留计数行（Claude Code 的读法）。
 */
const ProcessGroup = memo(function ProcessGroup({ tools }: { tools: ToolCard[] }) {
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

  // 只在「忙/闲」切换时改默认开合，中途的手动开合不被覆盖
  const idle = running === 0;
  const [open, setOpen] = useState(!idle);
  useEffect(() => {
    setOpen(!idle);
  }, [idle]);

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="-mx-1 flex h-6 items-center gap-2 rounded-[6px] px-1 text-left text-meta text-[color:var(--color-muted)] transition-colors hover:text-[color:var(--color-ink)]"
      >
        {running > 0 ? (
          <span className="bl-dots" aria-hidden>
            <span />
            <span />
            <span />
          </span>
        ) : failed > 0 ? (
          <span className="size-1.5 rounded-full bg-[color:var(--color-danger)]" />
        ) : null}
        <span className={cn(running > 0 && "bl-shimmer-text")}>{header}</span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className={cn("shrink-0 text-[color:var(--color-faint)] transition-transform duration-200", open && "rotate-90")}
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
      {/* 开合走 grid 行高过渡：收起不是瞬间卸载，而是一段时间内高度淡出到 0 */}
      <div className="bl-collapse" data-open={open}>
        <div className="bl-collapse-inner">
          <div className="overflow-hidden rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
            {tools.map((tool, index) => (
              <ToolRow key={tool.callId} tool={tool} first={index === 0} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
});

const ToolRow = memo(function ToolRow({ tool, first }: { tool: ToolCard; first: boolean }) {
  const [open, setOpen] = useState(false);
  const [showFull, setShowFull] = useState(false);
  // 完成态不画点：只有进行中（accent 脉冲）与失败（rose）才有状态记号
  const dot =
    tool.status === "running"
      ? "bg-[color:var(--color-accent)] animate-pulse"
      : tool.status === "error"
        ? "bg-[color:var(--color-danger)]"
        : "bg-transparent";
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
    // 新行挂载时从 0 高长出；key=callId + memo 保证已挂载的行不因流式更新重播动画
    <div className="bl-row bl-row-in">
      <div className={cn("bl-row-inner", !first && "border-t-[0.5px] border-[color:var(--color-edge)]")}>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex w-full items-center gap-2 px-3 text-left transition-colors hover:bg-[color:var(--color-hover)]"
          style={{ height: 36 }}
        >
          <span className={cn("size-1.5 shrink-0 rounded-full", dot)} />
          {/* 文案：动词 + 工具与目的；chevron 跟在文字后同色，展开时转向下 */}
          <span className="shrink-0 text-ui text-[color:var(--color-ink)]">
            {verb} {toolTitle(tool.tool)}
          </span>
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            className={cn("shrink-0 text-[color:var(--color-ink)] opacity-60 transition-transform duration-200", open && "rotate-90")}
          >
            <path d="m9 6 6 6-6 6" />
          </svg>
          {summary && (
            <code className="min-w-0 flex-1 truncate font-mono text-meta text-[color:var(--color-faint)]">
              {summary}
            </code>
          )}
        </button>
        {/* 详情在卡内该行下打开，开合走 grid 行高过渡 */}
        <div className="bl-collapse" data-open={open}>
          <div className="bl-collapse-inner">
            <div className="px-3 pb-3">
              {summary && (
                <pre className="mb-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-[6px] bg-[color:var(--color-hover)] p-2 font-mono text-meta leading-5 text-[color:var(--color-muted)]">
                  {summary}
                </pre>
              )}
              {tool.result !== undefined && (
                <div>
                  <div className="mb-1 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowFull((value) => !value)}
                      aria-expanded={showFull}
                      className="text-meta text-[color:var(--color-muted)] transition-colors hover:text-[color:var(--color-ink)]"
                    >
                      {showFull ? "收起输出" : "展开全部输出"}
                    </button>
                    <CopyButton text={tool.result || ""} label="复制输出" className="h-5 px-1.5" />
                  </div>
                  <pre
                    role="button"
                    tabIndex={0}
                    aria-expanded={showFull}
                    aria-label={showFull ? "收起输出" : "展开全部输出"}
                    onClick={() => setShowFull((value) => !value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setShowFull((value) => !value);
                      }
                    }}
                    title={showFull ? "点击收起" : "点击展开全部"}
                    className={cn(
                      "bl-code cursor-pointer p-2.5 whitespace-pre-wrap break-words",
                      showFull ? "max-h-none" : "max-h-[240px] overflow-auto",
                    )}
                  >
                    {tool.result || "(空)"}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
