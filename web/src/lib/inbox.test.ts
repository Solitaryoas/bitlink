import { describe, expect, it } from "vitest";

import type { Task, TaskStatus } from "./api";
import { asksForAttention, inboxOf, needsAttention } from "./inbox";

function task(overrides: Partial<Task> & { id: string }): Task {
  return {
    title: overrides.id,
    status: "ready",
    updated_at: "2026-11-29T10:00:00+00:00",
    ...overrides,
  } as Task;
}

describe("needsAttention", () => {
  it("把停下等人判断的三个状态算进来", () => {
    for (const status of ["review", "failed", "blocked"] as TaskStatus[]) {
      expect(needsAttention({ status })).toBe(true);
    }
  });

  it("把进行中的状态排除在外：它们还在自己跑", () => {
    for (const status of ["ready", "running", "done", "cancelled"] as TaskStatus[]) {
      expect(needsAttention({ status })).toBe(false);
    }
  });
});

describe("inboxOf", () => {
  it("只留需要人拍板的卡", () => {
    const tasks = [
      task({ id: "a", status: "done" }),
      task({ id: "b", status: "review" }),
      task({ id: "c", status: "running" }),
      task({ id: "d", status: "failed" }),
    ];
    expect(inboxOf(tasks).map((item) => item.id)).toEqual(["b", "d"]);
  });

  it("复审排最前，因为它挡着依赖链", () => {
    const tasks = [
      task({ id: "blocked", status: "blocked" }),
      task({ id: "failed", status: "failed" }),
      task({ id: "review", status: "review" }),
    ];
    expect(inboxOf(tasks).map((item) => item.id)).toEqual(["review", "failed", "blocked"]);
  });

  it("同状态内按更新时间倒序：刚出的事先看", () => {
    const tasks = [
      task({ id: "old", status: "failed", updated_at: "2026-11-29T08:00:00+00:00" }),
      task({ id: "new", status: "failed", updated_at: "2026-11-29T12:00:00+00:00" }),
    ];
    expect(inboxOf(tasks).map((item) => item.id)).toEqual(["new", "old"]);
  });

  it("时间缺失或非法时不炸，也不抢前面", () => {
    const tasks = [
      task({ id: "no-time", status: "failed", updated_at: null as unknown as string }),
      task({ id: "bad-time", status: "failed", updated_at: "不是时间" }),
      task({ id: "ok", status: "failed", updated_at: "2026-11-29T09:00:00+00:00" }),
    ];
    expect(inboxOf(tasks).map((item) => item.id)).toEqual(["ok", "no-time", "bad-time"]);
  });

  it("空列表返回空，不改动入参顺序", () => {
    const tasks = [task({ id: "a", status: "done" }), task({ id: "b", status: "ready" })];
    expect(inboxOf(tasks)).toEqual([]);
    expect(tasks.map((item) => item.id)).toEqual(["a", "b"]);
  });
});

describe("asksForAttention", () => {
  it("每种待处理状态都给一句说明，不出现空白提示", () => {
    for (const status of ["review", "failed", "blocked"] as TaskStatus[]) {
      expect(asksForAttention({ status }).length).toBeGreaterThan(0);
    }
  });

  it("没有映射的状态返回空串而不是抛错", () => {
    expect(asksForAttention({ status: "done" })).toBe("");
  });
});
