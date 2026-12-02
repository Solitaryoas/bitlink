import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../lib/api";
import { Chat } from "./Chat";

const project: ProjectEntry = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  stats: null,
  error: null,
  tasks: [],
};
const storageKey = `bitlink.chat.v1:${project.data_dir}`;

function optionsResponse() {
  return {
    ok: true,
    json: async () => ({
      models: [{ id: "model-a", label: "Model A", default: true }],
      permission_modes: ["workspace-write"],
      default_permission_mode: "workspace-write",
    }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("Chat 分支上下文", () => {
  it("首条消息注入一次摘要，之后不再重复；气泡只显示用户原文", async () => {
    window.localStorage.setItem(storageKey, JSON.stringify({
      version: 1,
      messages: [],
      draft: "",
      attachments: [],
      queue: [],
      contextSeed: "分支前的上下文",
    }));
    const bodies: Array<{ text: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat/options") return optionsResponse();
      if (url === "/api/chat") {
        bodies.push(JSON.parse(String(init?.body)));
        return {
          ok: true,
          body: new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    expect(screen.getByText(/本会话由历史分支创建/)).not.toBeNull();

    const box = screen.getByRole("textbox", { name: "消息" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "继续这个问题" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter" });

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].text).toBe("分支前的上下文\n\n继续这个问题");
    expect(screen.getByText("继续这个问题")).not.toBeNull();
    await waitFor(() => expect(screen.queryByText(/本会话由历史分支创建/)).toBeNull());
    await waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem(storageKey) || "{}");
      expect(stored.contextSeed || "").toBe("");
    });

    // 首条消息后空态 composer 会换成对话态 composer，需要重新取节点。
    const nextBox = screen.getByRole("textbox", { name: "消息" }) as HTMLTextAreaElement;
    fireEvent.change(nextBox, { target: { value: "第二轮" } });
    fireEvent.keyDown(nextBox, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(bodies).toHaveLength(2), { timeout: 3000 });
    expect(bodies[1].text).toBe("第二轮");
  });

  it("收到 bitlink:chat-draft 时整值覆盖草稿", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => optionsResponse()));
    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });

    fireEvent(window, new CustomEvent("bitlink:chat-draft", {
      detail: { dataDir: project.data_dir, conversationId: "", draft: "> 引用内容\n\n" },
    }));

    const box = screen.getByRole("textbox", { name: "消息" }) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe("> 引用内容\n\n"));
  });
});
