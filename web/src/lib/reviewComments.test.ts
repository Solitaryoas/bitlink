import { afterEach, describe, expect, it } from "vitest";

import {
  loadReviewComments,
  newReviewComment,
  reviewCommentsKey,
  saveReviewComments,
  summarizeReviewComments,
} from "./reviewComments";

describe("reviewComments", () => {
  afterEach(() => window.localStorage.clear());

  it("按项目/任务/尝试保存并恢复评论", () => {
    const key = reviewCommentsKey("C:\\data", "t1", 2);
    const comment = newReviewComment(4, "README.md:12", "这里应该补充退出码");
    saveReviewComments(key, [comment]);

    expect(loadReviewComments(key)).toEqual([comment]);
    expect(loadReviewComments(reviewCommentsKey("C:\\data", "t1", 1))).toEqual([]);
  });

  it("坏数据不会抛错，摘要按行号排序", () => {
    window.localStorage.setItem("bad", "{not json");
    expect(loadReviewComments("bad")).toEqual([]);

    const summary = summarizeReviewComments([
      newReviewComment(9, "b.ts:20", "第二条"),
      newReviewComment(2, "a.ts:3", "第一条"),
    ]);
    expect(summary).toBe("a.ts:3：第一条\nb.ts:20：第二条");
  });
});
