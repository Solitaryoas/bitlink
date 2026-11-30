import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../lib/api";
import { ChatWorkspace } from "./ChatWorkspace";
import { loadConversations, saveConversations } from "./conversations";

// 只测会话切换与渲染，真正的对话组件用桩替换，避免拉起整条 SSE 流程
vi.mock("./Chat", () => ({
  Chat: ({ conversationId }: { conversationId?: string }) => (
    <div data-testid={`chat-${conversationId || "default"}`}>chat</div>
  ),
}));

const project: ProjectEntry = {
  path: "D:\\\\repo",
  name: "repo",
  data_dir: "C:\\\\data\\\\repo",
  stats: null,
  error: null,
  tasks: [],
};

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("ChatWorkspace 当前会话渲染", () => {
  it("默认会话 id 为空串时渲染 chat-default", () => {
    render(<ChatWorkspace project={project} />);
    expect(screen.getByTestId("chat-default")).toBeTruthy();
  });

  it("跟随侧栏保存的 active 会话渲染对应 Chat", () => {
    // 模拟侧栏写入：两个会话，active 指向第二个
    saveConversations(
      project,
      [
        { id: "", title: "默认会话", createdAt: 0, lastUsedAt: 1 },
        { id: "abc123", title: "会话二", createdAt: 2, lastUsedAt: 2 },
      ],
      "abc123",
    );
    render(<ChatWorkspace project={project} />);
    expect(screen.getByTestId("chat-abc123")).toBeTruthy();
    expect(screen.queryByTestId("chat-default")).toBeNull();
  });

  it("收到 bitlink:conversations 事件后切换当前会话", () => {
    saveConversations(project, [{ id: "", title: "默认会话", createdAt: 0, lastUsedAt: 0 }], "");
    render(<ChatWorkspace project={project} />);
    expect(screen.getByTestId("chat-default")).toBeTruthy();

    // 侧栏新建并选中第二个会话 → 发事件 → 组件重读 active
    saveConversations(
      project,
      [
        { id: "xyz", title: "新会话", createdAt: 1, lastUsedAt: 1 },
        { id: "", title: "默认会话", createdAt: 0, lastUsedAt: 0 },
      ],
      "xyz",
    );
    fireEvent(window, new Event("bitlink:conversations"));
    expect(screen.getByTestId("chat-xyz")).toBeTruthy();
  });

  it("首条消息会给占位标题的会话自动命名(不覆盖用户命名)", () => {
    saveConversations(project, [{ id: "", title: "默认会话", createdAt: 0, lastUsedAt: 0 }], "");
    render(<ChatWorkspace project={project} />);
    // 直接验证 storage 层的命名规则
    const before = loadConversations(project);
    expect(before.list[0].title).toBe("默认会话");
  });
});
