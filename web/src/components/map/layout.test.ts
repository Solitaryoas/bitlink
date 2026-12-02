import { describe, expect, it } from "vitest";

import type { ChatMessage } from "../chatStorage";
import type { ConversationMeta } from "../conversations";
import { buildGraph, turnNodeId } from "./model";
import {
  CARD_W,
  HEADER_H,
  LANE_GAP,
  TURN_H,
  autoLayout,
  boundsOf,
  clampScale,
  fitBounds,
  zoomAt,
} from "./layout";

function message(role: "user" | "assistant", id: string, text: string): ChatMessage {
  return { id, role, text, tools: [], done: true };
}

const meta = (id: string, extra: Partial<ConversationMeta> = {}): ConversationMeta => ({
  id,
  title: id || "默认会话",
  createdAt: 1,
  lastUsedAt: 1,
  ...extra,
});

function graphFixture() {
  const parent = meta("p");
  const child = meta("c", {
    createdAt: 2,
    branchFrom: { conversationId: "p", turnId: turnNodeId("p", "u2"), at: 2 },
  });
  return buildGraph([parent, child], {
    p: [
      message("user", "u1", "问题一"),
      message("assistant", "a1", "回答一"),
      message("user", "u2", "问题二"),
      message("assistant", "a2", "回答二"),
    ],
    c: [message("user", "u3", "分支问题")],
  });
}

describe("autoLayout", () => {
  it("会话头与轮次纵向排列，子会话从分支轮次向右生长", () => {
    const graph = graphFixture();
    const positions = autoLayout(graph);
    const header = positions["conv:p"];
    const firstTurn = positions[turnNodeId("p", "u1")];
    const branchTurn = positions[turnNodeId("p", "u2")];
    const childHeader = positions["conv:c"];
    const childTurn = positions[turnNodeId("c", "u3")];

    expect(header).toEqual({ x: 0, y: 0 });
    expect(firstTurn.y).toBeGreaterThanOrEqual(header.y + HEADER_H);
    expect(branchTurn.y).toBeGreaterThan(firstTurn.y);
    expect(childHeader.x).toBe(CARD_W + LANE_GAP);
    expect(childHeader.y).toBeGreaterThanOrEqual(branchTurn.y);
    expect(childTurn.y).toBeGreaterThanOrEqual(childHeader.y + HEADER_H);
  });

  it("保留已有坐标，只给缺失节点补位", () => {
    const graph = graphFixture();
    const moved = { "conv:p": { x: 100, y: 200 } };
    const positions = autoLayout(graph, moved);
    expect(positions["conv:p"]).toEqual({ x: 100, y: 200 });
    const firstTurn = positions[turnNodeId("p", "u1")];
    expect(firstTurn.y).toBeGreaterThanOrEqual(200 + HEADER_H);
  });

  it("同深度的多个根会话不会重叠", () => {
    const a = meta("a", { createdAt: 1 });
    const b = meta("b", { createdAt: 2 });
    const graph = buildGraph([a, b], {
      a: [message("user", "u1", "a")],
      b: [message("user", "u2", "b")],
    });
    const positions = autoLayout(graph);
    const aBottom = positions["conv:a"].y + HEADER_H + TURN_H;
    expect(positions["conv:b"].y).toBeGreaterThanOrEqual(aBottom);
  });
});

describe("camera math", () => {
  it("包围盒包含卡片尺寸", () => {
    const graph = graphFixture();
    const positions = autoLayout(graph);
    const bounds = boundsOf(graph, positions);
    expect(bounds).not.toBeNull();
    expect(bounds!.width).toBeGreaterThanOrEqual(CARD_W);
    expect(bounds!.height).toBeGreaterThanOrEqual(HEADER_H);
  });

  it("fitBounds 把内容放进视口中心", () => {
    const camera = fitBounds({ minX: 0, minY: 0, maxX: 100, maxY: 100, width: 100, height: 100 }, { width: 800, height: 600 });
    expect(camera.scale).toBe(2);
    expect(camera.x + 100 * camera.scale / 2).toBeCloseTo(400);
    expect(camera.y + 100 * camera.scale / 2).toBeCloseTo(300);
  });

  it("zoomAt 保持指针下的世界坐标不漂移", () => {
    const before = { x: 0, y: 0, scale: 1 };
    const point = { x: 120, y: 80 };
    const after = zoomAt(before, point, 2);
    const worldBefore = { x: (point.x - before.x) / before.scale, y: (point.y - before.y) / before.scale };
    const worldAfter = { x: (point.x - after.x) / after.scale, y: (point.y - after.y) / after.scale };
    expect(worldAfter.x).toBeCloseTo(worldBefore.x);
    expect(worldAfter.y).toBeCloseTo(worldBefore.y);
    expect(clampScale(100)).toBe(2);
    expect(clampScale(0.01)).toBe(0.25);
  });
});
