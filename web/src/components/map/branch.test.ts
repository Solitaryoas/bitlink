import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../../lib/api";
import { loadStoredChat, saveStoredChat, type ChatMessage } from "../chatStorage";
import { loadConversations } from "../conversations";
import { createBranch, forkBranch, summarizeBranch } from "./branch";
import { extractTurns, turnNodeId } from "./model";

const project = { data_dir: "D:/data/demo", path: "D:/demo", name: "demo", tasks: [] } as unknown as ProjectEntry;

function message(role: "user" | "assistant", id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role, text, tools: [], done: true, ...extra };
}

function parentMessages(): ChatMessage[] {
  return [
    message("user", "u1", "第一个问题", { context: "旧摘要" }),
    message("assistant", "a1", "第一个回答", {
      tools: [{ callId: "c1", tool: "read", input: {}, status: "completed", result: "x" }],
    }),
    message("user", "u2", "第二个问题", { queued: true }),
    message("assistant", "a2", "第二个回答"),
    message("user", "u3", "第三个问题"),
    message("assistant", "a3", "第三个回答"),
    message("user", "u4", "第四个问题"),
    message("assistant", "a4", "第四个回答"),
  ];
}

describe("summarizeBranch", () => {
  const turns = extractTurns("", parentMessages());

  it("只保留最近 N 轮并标注省略", () => {
    const text = summarizeBranch("默认会话", turns, 3, { maxTurns: 2 });
    expect(text).toContain("第 4 轮分支");
    expect(text).toContain("更早的 2 轮已省略");
    expect(text).toContain("第三个问题");
    expect(text).not.toContain("第一个问题");
  });

  it("总长度不超过上限", () => {
    const text = summarizeBranch("默认会话", turns, 3, { maxChars: 260 });
    expect(text.length).toBeLessThanOrEqual(260 + "…（摘要已截断）".length);
  });
});

describe("createBranch", () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredChat(project, "", {
      messages: parentMessages(),
      draft: "",
      attachments: [],
      queue: [],
    });
  });

  it("复制分支点之前的消息，生成独立会话与上下文摘要", () => {
    const result = createBranch(project, "", turnNodeId("", "u1"));
    expect(result).not.toBeNull();
    expect(result!.messages).toHaveLength(2);
    expect(result!.messages.map((item) => item.id)).toEqual(["copy-u1", "copy-a1"]);
    expect(result!.messages[0].context).toBeUndefined();
    expect(result!.messages[0].queued).toBe(false);
    expect(result!.meta.branchFrom).toEqual({
      conversationId: "",
      turnId: turnNodeId("", "u1"),
      at: expect.any(Number),
    });
    expect(result!.meta.branchFrom?.turnId).toBe(turnNodeId("", "u1"));

    const stored = loadStoredChat(project, result!.conversationId);
    expect(stored.messages).toHaveLength(2);
    expect(stored.contextSeed).toContain("《默认会话》第 1 轮");
    expect(stored.contextSeed).toContain("第一个回答");

    const { list, active } = loadConversations(project);
    expect(active).toBe(result!.conversationId);
    expect(list.some((item) => item.id === result!.conversationId)).toBe(true);
  });

  it("分支点不存在时返回空，不写坏数据", () => {
    expect(createBranch(project, "", "turn::nope")).toBeNull();
    expect(createBranch(project, "missing", turnNodeId("", "u1"))).toBeNull();
  });
});

describe("forkBranch", () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredChat(project, "", {
      messages: parentMessages(),
      draft: "",
      attachments: [],
      queue: [],
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("后端原生 fork 成功时不注入摘要，只复制展示用消息", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }) as Response);
    vi.stubGlobal("fetch", fetchMock);

    const result = await forkBranch(project, "", turnNodeId("", "u1"));
    expect(result).not.toBeNull();
    expect(result!.native).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat/fork",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          project: project.data_dir,
          parent_conversation_id: "",
          conversation_id: result!.conversationId,
          at_turn: 1,
        }),
      }),
    );
    const stored = loadStoredChat(project, result!.conversationId);
    expect(stored.contextSeed).toBeUndefined();
    expect(stored.messages).toHaveLength(2);
  });

  it("原生 fork 不可用时回退到摘要分支", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false }) as Response));

    const result = await forkBranch(project, "", turnNodeId("", "u1"));
    expect(result).not.toBeNull();
    expect(result!.native).toBeUndefined();
    const stored = loadStoredChat(project, result!.conversationId);
    expect(stored.contextSeed).toContain("《默认会话》第 1 轮");
  });
});
