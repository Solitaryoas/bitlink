import { describe, expect, it } from "vitest";

import { formatBlockReason, formatPhase } from "./utils";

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
