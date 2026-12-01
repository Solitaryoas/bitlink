import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("Chat 输入法", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("输入法组合中的 Enter 不会发送消息", async () => {
    const chatCalls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/chat/options") {
        return {
          ok: true,
          json: async () => ({
            models: [{ id: "model-a", label: "Model A", default: true }],
            permission_modes: ["workspace-write"],
            default_permission_mode: "workspace-write",
          }),
        };
      }
      if (url === "/api/chat") {
        chatCalls.push(url);
        return {
          ok: true,
          body: new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    const box = screen.getByRole("textbox", { name: "消息" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "nihao" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", isComposing: true });

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(chatCalls).toHaveLength(0);
    expect(box.value).toBe("nihao");
  });
});

describe("Chat 空态起手式", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("点击建议后填入草稿并聚焦输入框", async () => {
    window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/chat/options") {
        return {
          ok: true,
          json: async () => ({
            models: [{ id: "model-a", label: "Model A", default: true }],
            permission_modes: ["workspace-write"],
            default_permission_mode: "workspace-write",
          }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    fireEvent.click(screen.getByRole("button", { name: "解释这个项目的目录结构" }));

    const box = screen.getByRole("textbox", { name: "消息" }) as HTMLTextAreaElement;
    expect(box.value).toBe("解释这个项目的目录结构");
    expect(document.activeElement).toBe(box);
  });
});

describe("Chat 派发任务", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("以 dispatch 模式把 cards 事件渲染成任务卡，并提示另开 worker", async () => {
    const encoder = new TextEncoder();
    let chatPayload: { mode?: string; turn_id?: string } = {};
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode('data: {"type":"cards","cards":[{"id":"card-1","title":"修复登录流程","status":"ready","priority":1,"blocked_by":[]}],"message":"任务卡已入队，需要该项目执行 bitlink worker 才会开始跑"}\n\n'));
        c.close();
      },
    });

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat/options") {
        return {
          ok: true,
          json: async () => ({
            models: [{ id: "model-a", label: "Model A", default: true }],
            permission_modes: ["workspace-write"],
            default_permission_mode: "workspace-write",
          }),
        };
      }
      if (url === "/api/chat") {
        chatPayload = JSON.parse(String(init?.body));
        return { ok: true, body: stream };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    fireEvent.click(screen.getByRole("button", { name: "派发任务" }));
    expect(screen.getByText("只建任务卡，不会自动执行；需要另开 bitlink worker")).not.toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "拆一个登录修复任务" } });
    fireEvent.click(screen.getByRole("button", { name: "派发" }));

    await screen.findByText("修复登录流程");
    expect(screen.getByText("本次派发 1 张任务卡")).not.toBeNull();
    expect(screen.getByText(/任务卡已入队.*worker/)).not.toBeNull();
    expect(chatPayload.mode).toBe("dispatch");
    expect(chatPayload.turn_id).toBeTruthy();
  });
});

describe("Chat 停止生成", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("用同一个 turn id 停止后端，取消工具状态并恢复发送", async () => {
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let chatPayload: { turn_id?: string } = {};
    let stopPayload: { turn_id?: string } = {};
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        c.enqueue(encoder.encode('data: {"type":"tool_call","callId":"c1","tool":"pwsh","input":{"command":"long-run"}}\n\n'));
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat/options") {
        return {
          ok: true,
          json: async () => ({
            models: [{ id: "model-a", label: "Model A", default: true }],
            permission_modes: ["workspace-write"],
            default_permission_mode: "workspace-write",
          }),
        };
      }
      if (url === "/api/chat") {
        chatPayload = JSON.parse(String(init?.body));
        return { ok: true, body: stream };
      }
      if (url === "/api/chat/stop") {
        stopPayload = JSON.parse(String(init?.body));
        controller?.enqueue(encoder.encode('data: {"type":"cancelled","message":"已停止本轮生成"}\n\n'));
        controller?.close();
        return { ok: true, json: async () => ({ status: "stopping" }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<Chat project={project} />);
    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "执行长任务" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    const stopButton = await screen.findByRole("button", { name: "停止生成" });
    await screen.findByText("正在 运行命令");
    fireEvent.click(stopButton);

    await screen.findByText("已停止生成");
    await waitFor(() => expect(screen.queryByRole("button", { name: "停止生成" })).toBeNull());
    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "下一条消息" } });
    expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText("已停止 · 1 步未完成")).not.toBeNull();
    expect(stopPayload.turn_id).toBeTruthy();
    expect(stopPayload.turn_id).toBe(chatPayload.turn_id);
  });
});

describe("Chat 失败重试", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("失败后点重试会复用上一条用户消息并重新请求", async () => {
    const encoder = new TextEncoder();
    const payloads: { text?: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat/options") {
        return {
          ok: true,
          json: async () => ({
            models: [{ id: "model-a", label: "Model A", default: true }],
            permission_modes: ["workspace-write"],
            default_permission_mode: "workspace-write",
          }),
        };
      }
      if (url === "/api/chat") {
        payloads.push(JSON.parse(String(init?.body)));
        if (payloads.length === 1) {
          return { ok: false, status: 500, text: async () => "" };
        }
        return {
          ok: true,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"type":"text","text":"重试成功"}\n\n'));
              controller.close();
            },
          }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    render(<Chat project={project} />);
    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "重试这条" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    await screen.findByText("HTTP 500");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    await screen.findByText("重试成功");
    expect(payloads).toHaveLength(2);
    expect(payloads[1].text).toBe("重试这条");
  });
});

describe("Chat 消息队列", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("当前回答未结束时发送的消息进入队列，等回答完成后再按顺序发送", async () => {
    const encoder = new TextEncoder();
    let firstController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const firstStream = new ReadableStream<Uint8Array>({
      start(c) {
        firstController = c;
        c.enqueue(encoder.encode('data: {"type":"tool_call","callId":"c1","tool":"pwsh","input":{"command":"long-run"}}\n\n'));
      },
    });
    const secondStream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode('data: {"type":"text","text":"第二答"}\n\n'));
        c.close();
      },
    });
    const payloads: { text?: string; mode?: string }[] = [];
    let chatCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat/options") {
        return {
          ok: true,
          json: async () => ({
            models: [{ id: "model-a", label: "Model A", default: true }],
            permission_modes: ["workspace-write"],
            default_permission_mode: "workspace-write",
          }),
        };
      }
      if (url === "/api/chat") {
        payloads.push(JSON.parse(String(init?.body)));
        chatCalls += 1;
        return { ok: true, body: chatCalls === 1 ? firstStream : secondStream };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "第一条" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await screen.findByText("正在 运行命令");

    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "第二条" } });
    fireEvent.click(screen.getByRole("button", { name: "加入队列" }));
    await screen.findByText("第二条");
    expect(screen.getByText("排队中")).not.toBeNull();
    expect(screen.getByText(/队列中 1 条/)).not.toBeNull();
    expect(payloads).toHaveLength(1);

    firstController?.close();
    await waitFor(() => expect(payloads).toHaveLength(2));
    expect(payloads[1].text).toBe("第二条");
    await screen.findByText("第二答");
    await waitFor(() => expect(screen.queryByText("排队中")).toBeNull());
  });
});
