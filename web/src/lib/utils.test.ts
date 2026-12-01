import { afterEach, describe, expect, it, vi } from "vitest";

import {
  formatBlockReason,
  formatPhase,
  formatRelativeTime,
  formatTime,
  parseBlockedBy,
} from "./utils";

describe("parseBlockedBy", () => {
  it("兼容 JSON 数组与 worker 的 dependency:<id> 文本", () => {
    expect(parseBlockedBy('["a","b"]')).toEqual(["a", "b"]);
    expect(parseBlockedBy("dependency:abc:blocked")).toEqual(["abc"]);
    expect(parseBlockedBy("dependency:abc:blocked, dependency:def:blocked")).toEqual([
      "abc",
      "def",
    ]);
    expect(parseBlockedBy("[]")).toEqual([]);
    expect(parseBlockedBy("")).toEqual([]);
  });
});

describe("formatBlockReason", () => {
  it("把 dependency:<id>:blocked 转成人话", () => {
    expect(formatBlockReason("dependency:03925945359c4beba1e4fe64be01c6c8:blocked")).toBe(
      "依赖 03925945… 尚未完成",
    );
  });

  it("短 id 不截断，普通原因原样返回", () => {
    expect(formatBlockReason("dependency:abc:blocked")).toBe("依赖 abc 尚未完成");
    expect(formatBlockReason("等待人工审批")).toBe("等待人工审批");
    expect(formatBlockReason(null)).toBe("");
  });
});

describe("formatPhase", () => {
  it("已知阶段转中文，未知阶段原样保留", () => {
    expect(formatPhase("passed")).toBe("已通过");
    expect(formatPhase("reviewing")).toBe("复审中");
    expect(formatPhase("weird")).toBe("weird");
    expect(formatPhase(null)).toBe("—");
  });
});

describe("formatRelativeTime", () => {
  afterEach(() => vi.useRealTimers());

  it("按时间差给相对时间，超过一周回到绝对时间", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));

    expect(formatRelativeTime("2026-11-30T09:59:55Z")).toBe("刚刚");
    expect(formatRelativeTime("2026-11-30T09:59:00Z")).toBe("1 分钟前");
    expect(formatRelativeTime("2026-11-30T08:00:00Z")).toBe("2 小时前");
    expect(formatRelativeTime("2026-11-27T10:00:00Z")).toBe("3 天前");

    const old = "2026-11-20T10:00:00Z";
    expect(formatRelativeTime(old)).toBe(formatTime(old));
    expect(formatRelativeTime(null)).toBe("—");
  });
});
