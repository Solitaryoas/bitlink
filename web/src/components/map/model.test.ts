import { describe, expect, it } from "vitest";

import type { ChatMessage } from "../chatStorage";
import type { ConversationMeta } from "../conversations";
import { buildGraph, convNodeId, extractTurns, parseTurnNode, turnNodeId, visibleConversations } from "./model";

function message(role: "user" | "assistant", id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role, text, tools: [], done: true, ...extra };
}

const meta = (id: string, extra: Partial<ConversationMeta> = {}): ConversationMeta => ({
  id,
  title: id || "默认会话",
  createdAt: 1,
  lastUsedAt: 1,
  ...extra,
});

describe("extractTurns", () => {
  it("把 user 与后续 assistant 配成一轮，并计算状态", () => {
    const turns = extractTurns("c1", [
      message("user", "u1", "问题一"),
      message("assistant", "a1", "回答一"),
      message("user", "u2", "问题二"),
      message("assistant", "a2", "写到一半", { done: false }),
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[0].id).toBe(turnNodeId("c1", "u1"));
    expect(turns[0].status).toBe("done");
    expect(turns[1].status).toBe("streaming");
  });

  it("排队、取消、中断、失败各有独立状态", () => {
    const turns = extractTurns("c1", [
      message("user", "u1", "排队", { queued: true }),
      message("user", "u2", "取消"),
      message("assistant", "a2", "", { cancelled: true }),
      message("user", "u3", "中断"),
      message("assistant", "a3", "", { interrupted: true }),
      message("user", "u4", "失败"),
      message("assistant", "a4", "", { error: "boom" }),
      message("user", "u5", "只有提问"),
    ]);
    expect(turns.map((turn) => turn.status)).toEqual([
      "queued",
      "cancelled",
      "interrupted",
      "failed",
      "empty",
    ]);
  });

  it("多余的助手回复单独成孤立轮，不丢失", () => {
    const turns = extractTurns("c1", [
      message("user", "u1", "问题"),
      message("assistant", "a1", "回答"),
      message("assistant", "a2", "额外回复"),
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[1].orphan).toBe(true);
    expect(turns[1].assistant?.id).toBe("a2");
  });
});

describe("buildGraph", () => {
  it("生成会话头、轮次链与分支边", () => {
    const parent = meta("p");
    const child = meta("c", {
      branchFrom: { conversationId: "p", turnId: turnNodeId("p", "u1"), at: 2 },
    });
    const graph = buildGraph(
      [parent, child],
      {
        p: [
          message("user", "u1", "问题"),
          message("assistant", "a1", "回答"),
        ],
        c: [message("user", "u2", "分支问题")],
      },
    );
    expect(graph.conversations.map((node) => node.conversationId)).toEqual(["p", "c"]);
    const branch = graph.edges.find((edge) => edge.kind === "branch");
    expect(branch?.from).toBe(turnNodeId("p", "u1"));
    expect(branch?.to).toBe("conv:c");
    const chain = graph.edges.filter((edge) => edge.kind === "chain");
    expect(chain).toHaveLength(2);
    expect(graph.byId.get("conv:p")?.kind).toBe("conversation");
    expect(graph.byId.get(turnNodeId("p", "u1"))?.kind).toBe("turn");
  });

  it("父轮次缺失时分支边回退到父会话头", () => {
    const parent = meta("p");
    const child = meta("c", {
      branchFrom: { conversationId: "p", turnId: turnNodeId("p", "missing"), at: 2 },
    });
    const graph = buildGraph([parent, child], { p: [], c: [] });
    expect(graph.edges.find((edge) => edge.kind === "branch")?.from).toBe("conv:p");
  });

  it("默认会话 id 用 default 占位并可反解", () => {
    const graph = buildGraph([meta("")], { "": [message("user", "u1", "hi")] });
    expect(graph.byId.has("conv:default")).toBe(true);
    expect(parseTurnNode(turnNodeId("", "u1"))).toEqual({
      conversationId: "",
      userMessageId: "u1",
    });
  });
});

describe("visibleConversations", () => {
  function fixture(archived = false) {
    const parent = meta("p");
    const child = meta("c", {
      createdAt: 2,
      archived,
      branchFrom: { conversationId: "p", turnId: turnNodeId("p", "u1"), at: 2 },
    });
    return buildGraph([parent, child], {
      p: [message("user", "u1", "问题"), message("assistant", "a1", "回答")],
      c: [message("user", "u2", "分支")],
    });
  }

  it("默认显示全部；归档子会话默认隐藏，打开开关后恢复", () => {
    const graph = fixture(true);
    expect(Array.from(visibleConversations(graph, { focused: null, collapsed: [], showArchived: false }))).toEqual(["p"]);
    expect(Array.from(visibleConversations(graph, { focused: null, collapsed: [], showArchived: true }))).toEqual(["p", "c"]);
  });

  it("折叠会话头或分支轮次都会隐藏对应后代", () => {
    const graph = fixture();
    expect(Array.from(visibleConversations(graph, { focused: null, collapsed: [convNodeId("p")], showArchived: false }))).toEqual(["p"]);
    expect(Array.from(visibleConversations(graph, { focused: null, collapsed: [turnNodeId("p", "u1")], showArchived: false }))).toEqual(["p"]);
  });

  it("聚焦只保留目标会话及其后代", () => {
    const graph = fixture();
    expect(Array.from(visibleConversations(graph, { focused: "c", collapsed: [], showArchived: false }))).toEqual(["c"]);
    expect(Array.from(visibleConversations(graph, { focused: "p", collapsed: [], showArchived: false }))).toEqual(["p", "c"]);
  });
});
