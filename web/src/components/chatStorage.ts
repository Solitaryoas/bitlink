import type { ProjectEntry } from "../lib/api";

/**
 * 对话本地存储：Chat 与「会话地图」共用同一份读写规则。
 *
 * 键名、结构与 `version: 1` 必须保持不变——刷新恢复、中断标记、
 * 队列与草稿都依赖这些契约。
 */

export type ToolStatus = "running" | "completed" | "error" | "cancelled" | "interrupted";

export interface ToolCard {
  callId: string;
  tool: string;
  input: unknown;
  status: ToolStatus;
  result?: string;
}

export interface DispatchCard {
  id: string;
  title: string;
  status: string;
  priority?: number;
  blocked_by?: string[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: ToolCard[];
  cards?: DispatchCard[];
  error?: string;
  cancelled?: boolean;
  interrupted?: boolean;
  done: boolean;
  attachments?: string[];
  attachmentPaths?: string[];
  queued?: boolean;
  at?: number;
  thinking?: string;
  mode?: "chat" | "dispatch";
  model?: string;
  permission?: string;
  /** 分支会话首轮实际注入的上下文摘要（只给 user 消息记）。 */
  context?: string;
}

/** 一轮待发送的消息：发送时就冻结当时的模式/模型/权限/附件，避免被后续切换污染。 */
export interface QueuedTurn {
  turnId: string;
  userMessageId: string;
  text: string;
  mode: "chat" | "dispatch";
  model: string;
  permission: string;
  attachments: string[];
  attachmentNames: string[];
  /** 本轮要附在正文前的分支上下文摘要。 */
  context?: string;
}

export interface UploadedAttachment {
  path: string;
  name: string;
}

export interface StoredChat {
  messages: ChatMessage[];
  draft: string;
  attachments: UploadedAttachment[];
  queue: QueuedTurn[];
  /** 分支会话首轮要注入的上下文摘要；发送后清空。 */
  contextSeed?: string;
}

const CHAT_STORAGE_PREFIX = "bitlink.chat.v1:";
export const MAX_STORED_MESSAGES = 100;
const MAX_STORED_RESULT_CHARS = 4000;

export function chatStorageKey(project: ProjectEntry | null, conversationId = "") {
  if (!project) return "";
  return `${CHAT_STORAGE_PREFIX}${project.data_dir}${conversationId ? `:${conversationId}` : ""}`;
}

/** 历史记录只用于恢复显示，单个工具输出不无限占配额。 */
export function compactForStorage(messages: ChatMessage[]): ChatMessage[] {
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
export function loadStoredChat(project: ProjectEntry | null, conversationId = ""): StoredChat {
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
      contextSeed: typeof parsed.contextSeed === "string" ? parsed.contextSeed : undefined,
    };
  } catch {
    return empty;
  }
}

export function saveStoredChat(project: ProjectEntry | null, conversationId: string, chat: StoredChat) {
  const key = chatStorageKey(project, conversationId);
  if (!key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify({
      version: 1,
      messages: compactForStorage(chat.messages),
      draft: chat.draft,
      attachments: chat.attachments,
      queue: chat.queue,
      contextSeed: chat.contextSeed,
    }));
  } catch {
    // 隐私模式或配额不足时仍允许对话，只是不承诺刷新后恢复。
  }
}

/** 只改草稿，保留原始消息/队列，不触发「未完成→中断」的归一化副作用。 */
export function updateStoredDraft(project: ProjectEntry | null, conversationId: string, draft: string) {
  const key = chatStorageKey(project, conversationId);
  if (!key) return;
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    window.localStorage.setItem(key, JSON.stringify({ ...parsed, version: 1, draft }));
  } catch {
    // 同上：写不进去也不影响本轮输入。
  }
}
