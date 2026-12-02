import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../../lib/api";
import type { ChatMessage } from "../chatStorage";
import { loadStoredChat, saveStoredChat } from "../chatStorage";
import { loadConversations, saveConversations, type ConversationMeta } from "../conversations";
import { SessionMap } from "./SessionMap";

const project: ProjectEntry = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  stats: null,
  error: null,
  tasks: [],
};

function message(role: "user" | "assistant", id: string, text: string): ChatMessage {
  return { id, role, text, tools: [], done: true };
}

const defaultMeta: ConversationMeta = { id: "", title: "默认会话", createdAt: 1, lastUsedAt: 1 };

function seed(messages: ChatMessage[] = [message("user", "u1", "第一个问题"), message("assistant", "a1", "第一个回答")]) {
  window.localStorage.clear();
  saveConversations(project, [defaultMeta], "");
  saveStoredChat(project, "", {
    messages,
    draft: "",
    attachments: [],
    queue: [],
  });
}

afterEach(() => {
  window.localStorage.clear();
});

describe("SessionMap", () => {
  it("渲染会话头与轮次卡，点开显示整轮详情", async () => {
    seed();
    render(<SessionMap project={project} onOpenConversation={vi.fn()} />);

    expect(await screen.findByRole("button", { name: "会话：默认会话，1 轮" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^第 1 轮：/ }));
    expect(await screen.findByLabelText("轮次详情")).not.toBeNull();
    expect(screen.getAllByText("第一个回答").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "从此回答分支" }).getAttribute("disabled")).toBeNull();
  });

  it("从回答开分支：写入新会话、上下文摘要，并打开对话", async () => {
    seed();
    const onOpen = vi.fn();
    const onToast = vi.fn();
    render(<SessionMap project={project} onOpenConversation={onOpen} onToast={onToast} />);

    fireEvent.click(await screen.findByRole("button", { name: /^第 1 轮：/ }));
    fireEvent.click(await screen.findByRole("button", { name: "从此回答分支" }));

    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    const { list, active } = loadConversations(project);
    const branch = list.find((item) => item.id === active);
    expect(branch?.branchFrom?.conversationId).toBe("");
    expect(branch?.title).toContain("默认会话");
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining("分支"));
    expect(await screen.findByRole("button", { name: "会话：↳ 默认会话，1 轮" })).not.toBeNull();
  });

  it("归档会话后从地图消失，打开「显示已归档」后恢复", async () => {
    seed();
    render(<SessionMap project={project} onOpenConversation={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "会话：默认会话，1 轮" }));
    fireEvent.click(await screen.findByRole("button", { name: "归档" }));

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "会话：默认会话，1 轮" })).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "显示已归档" }));
    expect(await screen.findByRole("button", { name: "会话：默认会话，1 轮" })).not.toBeNull();
  });

  it("卡片悬浮动作可直接打开、聚焦、归档，不必先看右侧详情", async () => {
    seed();
    const onOpen = vi.fn();
    render(<SessionMap project={project} onOpenConversation={onOpen} />);

    await screen.findByRole("button", { name: "会话：默认会话，1 轮" });
    fireEvent.click(screen.getByRole("button", { name: "打开会话" }));
    expect(onOpen).toHaveBeenCalledWith(project.path, "");

    fireEvent.click(screen.getByRole("button", { name: "聚焦会话" }));
    expect(await screen.findByRole("button", { name: "取消聚焦" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "归档会话" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "会话：默认会话，1 轮" })).toBeNull();
    });
  });

  it("会话卡悬浮动作可以直接从最新回答分支", async () => {
    seed();
    const onOpen = vi.fn();
    render(<SessionMap project={project} onOpenConversation={onOpen} onToast={vi.fn()} />);

    await screen.findByRole("button", { name: "会话：默认会话，1 轮" });
    fireEvent.click(screen.getByRole("button", { name: "从最新回答分支" }));

    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "会话：↳ 默认会话，1 轮" })).not.toBeNull();
  });

  it("折叠会话轮次后只剩摘要卡，展开恢复轮次卡", async () => {
    seed();
    render(<SessionMap project={project} onOpenConversation={vi.fn()} />);

    await screen.findByRole("button", { name: "会话：默认会话，1 轮" });
    expect(screen.getByRole("button", { name: /^第 1 轮：/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "折叠轮次" }));

    expect(screen.queryByRole("button", { name: /^第 1 轮：/ })).toBeNull();
    expect(screen.getByText("1 轮已折叠")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "展开 1 轮" }));
    expect(await screen.findByRole("button", { name: /^第 1 轮：/ })).toBeTruthy();
  });

  it("选中详情文字后可以引用追问，并把引用写进草稿", async () => {
    seed();
    const onOpen = vi.fn();
    render(<SessionMap project={project} onOpenConversation={onOpen} />);

    fireEvent.click(await screen.findByRole("button", { name: /^第 1 轮：/ }));
    const aside = await screen.findByLabelText("轮次详情");
    const spy = vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "需要引用的回答",
      rangeCount: 1,
      getRangeAt: () => ({
        getBoundingClientRect: () => ({ left: 120, top: 180, width: 80, height: 16 }),
      }),
    } as unknown as Selection);
    fireEvent.mouseUp(aside);
    fireEvent.click(await screen.findByRole("button", { name: "引用这段追问" }));

    expect(onOpen).toHaveBeenCalledWith(project.path, "");
    expect(loadStoredChat(project, "").draft).toContain("> 需要引用的回答");
    spy.mockRestore();
  });

  it("新建会话会写入清单并打开对话", async () => {
    seed();
    const onOpen = vi.fn();
    render(<SessionMap project={project} onOpenConversation={onOpen} />);

    fireEvent.click(await screen.findByRole("button", { name: "新建会话" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    const { list, active } = loadConversations(project);
    expect(list).toHaveLength(2);
    expect(active).not.toBe("");
    expect(await screen.findByRole("button", { name: "会话：新会话，0 轮" })).not.toBeNull();
  });
});
