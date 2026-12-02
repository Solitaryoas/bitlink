import type { ProjectEntry } from "../../lib/api";
import { loadStoredChat, saveStoredChat, type ChatMessage } from "../chatStorage";
import {
  loadConversations,
  saveConversations,
  type ConversationMeta,
} from "../conversations";
import { extractTurns, type Turn } from "./model";

/**
 * 从某条历史回答开分支：
 * - 复制分支点之前的消息，只作 UI 参考；
 * - 新会话是全新 dsh 上下文，首轮注入一份摘要（最多 8 轮 / 4000 字）；
 * - 新会话通过 branchFrom 记录来源，地图据此画虚线分支边。
 */

export interface BranchResult {
  conversationId: string;
  meta: ConversationMeta;
  messages: ChatMessage[];
  turns: Turn[];
  seed: string;
  /** true 表示这条分支是后端 dsh 原生 fork，而不是复制消息 + 摘要种子。 */
  native?: boolean;
}

interface BranchPlan {
  list: ConversationMeta[];
  meta: ConversationMeta;
  messages: ChatMessage[];
  seed: string;
  conversationId: string;
  /** 目标轮次在 dsh 会话里的 1 起编号；孤立回复不占 dsh 轮次。 */
  dshTurn: number;
}

const MAX_SUMMARY_TURNS = 8;
const MAX_SUMMARY_CHARS = 4000;
const MAX_USER_CHARS = 240;
const MAX_ASSISTANT_CHARS = 300;

function clip(text: string, limit: number) {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

export function summarizeBranch(
  parentTitle: string,
  turns: Turn[],
  uptoIndex: number,
  options: { maxTurns?: number; maxChars?: number } = {},
): string {
  const maxTurns = Math.max(1, options.maxTurns ?? MAX_SUMMARY_TURNS);
  const maxChars = Math.max(200, options.maxChars ?? MAX_SUMMARY_CHARS);
  const end = Math.min(Math.max(0, uptoIndex), turns.length - 1);
  if (end < 0) return "";
  const start = Math.max(0, end - maxTurns + 1);

  const blocks: string[] = [];
  for (let index = end; index >= start; index -= 1) {
    const turn = turns[index];
    const lines: string[] = [];
    const question = clip(turn.user.text, MAX_USER_CHARS);
    if (question) lines.push(`用户：${question}`);
    if (turn.assistant) {
      const answer = clip(turn.assistant.text, MAX_ASSISTANT_CHARS);
      if (answer) lines.push(`助手：${answer}`);
      const tools = turn.assistant.tools.map((tool) => tool.tool).filter(Boolean);
      if (tools.length > 0) lines.push(`工具：${Array.from(new Set(tools)).join("、")}`);
    }
    if (lines.length > 0) blocks.unshift(`第 ${index + 1} 轮\n${lines.join("\n")}`);
  }

  const omitted = start > 0 ? `（更早的 ${start} 轮已省略）\n` : "";
  const header = `以下是本会话从《${parentTitle || "未命名会话"}》第 ${end + 1} 轮分支而来之前的对话，仅作参考；与当前指令冲突时以当前指令为准。\n${omitted}`;
  const body = blocks.join("\n\n");
  const text = `${header}${body}`;
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…（摘要已截断）` : text;
}

function copyMessage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    id: `copy-${message.id}`,
    queued: false,
    context: undefined,
    tools: message.tools.map((tool) => ({ ...tool })),
    cards: message.cards?.map((card) => ({ ...card })),
  };
}

function planBranch(
  project: ProjectEntry | null,
  parentId: string,
  turnId: string,
): BranchPlan | null {
  if (!project) return null;
  const { list } = loadConversations(project);
  const parent = list.find((item) => item.id === parentId);
  if (!parent) return null;

  const parentChat = loadStoredChat(project, parentId);
  const turns = extractTurns(parentId, parentChat.messages);
  const targetIndex = turns.findIndex((turn) => turn.id === turnId || turn.user.id === turnId);
  if (targetIndex < 0) return null;
  const target = turns[targetIndex];

  const cutId = target.assistant?.id ?? target.user.id;
  const cutIndex = parentChat.messages.findIndex((message) => message.id === cutId);
  if (cutIndex < 0) return null;
  const cut = parentChat.messages.slice(0, cutIndex + 1);
  if (cut.length === 0) return null;

  const now = Date.now();
  const conversationId = `conv-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const title = `↳ ${parent.title.length > 20 ? `${parent.title.slice(0, 20)}…` : parent.title}`;
  const meta: ConversationMeta = {
    id: conversationId,
    title,
    createdAt: now,
    lastUsedAt: now,
    branchFrom: { conversationId: parentId, turnId: target.id, at: now },
  };
  return {
    list,
    meta,
    messages: cut.map(copyMessage),
    seed: summarizeBranch(parent.title, turns, targetIndex),
    conversationId,
    dshTurn: turns.slice(0, targetIndex + 1).filter((turn) => !turn.orphan).length,
  };
}

function publishBranch(
  project: ProjectEntry,
  plan: BranchPlan,
  mode: "native" | "seed",
): BranchResult {
  const native = mode === "native";
  saveConversations(project, [...plan.list, plan.meta], plan.conversationId);
  saveStoredChat(project, plan.conversationId, {
    messages: plan.messages,
    draft: "",
    attachments: [],
    queue: [],
    ...(native ? {} : { contextSeed: plan.seed }),
  });
  try {
    window.dispatchEvent(new Event("bitlink:conversations"));
  } catch {
    /* 事件派发失败不影响已写入的数据 */
  }
  return {
    conversationId: plan.conversationId,
    meta: plan.meta,
    messages: plan.messages,
    turns: extractTurns(plan.conversationId, plan.messages),
    seed: native ? "" : plan.seed,
    ...(native ? { native: true } : {}),
  };
}

export function createBranch(
  project: ProjectEntry | null,
  parentId: string,
  turnId: string,
): BranchResult | null {
  if (!project) return null;
  const plan = planBranch(project, parentId, turnId);
  if (!plan) return null;
  return publishBranch(project, plan, "seed");
}

/**
 * 优先后端 dsh 原生 fork：请求成功时新会话直接继承父会话到目标轮次的完整日志，
 * 不再注入摘要；后端没有父会话（例如旧数据或服务刚重启且从未对话）时，
 * 回退到原来的「复制消息 + 摘要种子」方案。
 */
export async function forkBranch(
  project: ProjectEntry | null,
  parentId: string,
  turnId: string,
): Promise<BranchResult | null> {
  if (!project) return null;
  const plan = planBranch(project, parentId, turnId);
  if (!plan) return null;
  let native = false;
  try {
    const response = await fetch("/api/chat/fork", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project: project.data_dir,
        parent_conversation_id: parentId,
        conversation_id: plan.conversationId,
        at_turn: plan.dshTurn,
      }),
    });
    native = response.ok;
  } catch {
    native = false;
  }
  if (!native) return createBranch(project, parentId, turnId);
  return publishBranch(project, plan, "native");
}
