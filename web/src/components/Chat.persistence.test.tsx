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
const storageKey = `bitlink.chat.v1:${project.data_dir}`;

function blobText(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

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
  Reflect.deleteProperty(window.navigator, "sendBeacon");
});

describe("Chat 刷新连续性", () => {
  it("按项目恢复已完成消息和草稿，并继续保存修改", async () => {
    window.localStorage.setItem(storageKey, JSON.stringify({
      version: 1,
      messages: [
        { id: "u1", role: "user", text: "历史问题", tools: [], done: true },
        { id: "a1", role: "assistant", text: "历史回答", tools: [], done: true },
      ],
      draft: "未完成草稿",
      attachments: [],
    }));
    vi.stubGlobal("fetch", vi.fn(async () => optionsResponse()));

    const first = render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    expect(screen.getByText("历史问题")).not.toBeNull();
    expect(screen.getByText("历史回答")).not.toBeNull();
    expect((screen.getByRole("textbox", { name: "消息" }) as HTMLTextAreaElement).value).toBe("未完成草稿");

    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "刷新后仍保留" } });
    await waitFor(() => expect(window.localStorage.getItem(storageKey)).toContain("刷新后仍保留"));
    first.unmount();
    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    expect((screen.getByRole("textbox", { name: "消息" }) as HTMLTextAreaElement).value).toBe("刷新后仍保留");
    expect(screen.getByText("历史回答")).not.toBeNull();
  });

  it("刷新前未完成的输出恢复为中断，而不是成功或已停止", async () => {
    window.localStorage.setItem(storageKey, JSON.stringify({
      version: 1,
      messages: [
        { id: "u1", role: "user", text: "长任务", tools: [], done: true },
        {
          id: "a1", role: "assistant", text: "部分输出", done: false,
          tools: [{ callId: "c1", tool: "pwsh", input: { command: "long-run" }, status: "running" }],
        },
      ],
      draft: "",
      attachments: [],
    }));
    vi.stubGlobal("fetch", vi.fn(async () => optionsResponse()));

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    expect(screen.getByText("部分输出")).not.toBeNull();
    expect(screen.getByText("页面刷新，输出未完整接收")).not.toBeNull();
    expect(screen.getByText("已中断 · 1 步未完成")).not.toBeNull();
    // 整组已停 → 过程卡默认收起，计数行可点开
    const group = screen.getByRole("button", { name: "已中断 · 1 步未完成" });
    expect(group.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(group);
    expect(screen.getByText("中断 运行命令")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "停止生成" })).toBeNull();
    expect(screen.getByRole("button", { name: "发送" })).not.toBeNull();
  });

  it("pagehide 用 sendBeacon 停止当前 turn", async () => {
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let chatPayload: { turn_id?: string } = {};
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        c.enqueue(encoder.encode('data: {"type":"tool_call","callId":"c1","tool":"pwsh","input":{"command":"long-run"}}\n\n'));
      },
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat/options") return optionsResponse();
      if (url === "/api/chat") {
        chatPayload = JSON.parse(String(init?.body));
        return { ok: true, body: stream };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));
    const sendBeacon = vi.fn().mockReturnValue(true);
    Object.defineProperty(window.navigator, "sendBeacon", { configurable: true, value: sendBeacon });

    render(<Chat project={project} />);
    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "执行长任务" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await screen.findByText("正在 运行命令");
    fireEvent(window, new Event("pagehide"));

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const [url, body] = sendBeacon.mock.calls[0] as [string, Blob];
    expect(url).toBe("/api/chat/stop");
    expect(JSON.parse(await blobText(body))).toEqual({ project: project.data_dir, turn_id: chatPayload.turn_id });
    controller?.close();
    await waitFor(() => expect(screen.queryByRole("button", { name: "停止生成" })).toBeNull());
  });

  it("刷新恢复时只停止本标签页记录的活动轮次", async () => {
    const turnKey = `bitlink.turn.v1:${project.data_dir}`;
    window.sessionStorage.setItem(turnKey, "turn-restored");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat/options") return optionsResponse();
      if (url === "/api/chat/stop") return { ok: true, json: async () => ({ ok: true }) };
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[0]) === "/api/chat/stop")).toBe(true);
    });
    const stopCall = fetchMock.mock.calls.find((call) => String(call[0]) === "/api/chat/stop");
    expect(JSON.parse(String(stopCall?.[1]?.body))).toEqual({
      project: project.data_dir,
      turn_id: "turn-restored",
    });
    await waitFor(() => expect(window.sessionStorage.getItem(turnKey)).toBeNull());
  });

  it("其它标签页没有本标签页的活动轮次，不会误停别人的 turn", async () => {
    window.localStorage.setItem(storageKey, JSON.stringify({
      version: 1,
      messages: [
        { id: "u1", role: "user", text: "别的标签页", tools: [], done: true },
      ],
      activeTurnId: "other-tab-turn",
      draft: "",
      attachments: [],
    }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/chat/options") return optionsResponse();
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    expect(fetchMock.mock.calls.filter((call) => String(call[0]) === "/api/chat/stop")).toHaveLength(0);
  });

  it("看板快照换新对象时不会误停本标签页正在生成的轮次", async () => {
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        c.enqueue(encoder.encode('data: {"type":"tool_call","callId":"c1","tool":"pwsh","input":{"command":"long-run"}}\n\n'));
      },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/chat/options") return optionsResponse();
      if (url === "/api/chat") return { ok: true, body: stream };
      if (url === "/api/chat/stop") return { ok: true, json: async () => ({ ok: true }) };
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const view = render(<Chat project={project} />);
    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "正在跑的任务" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await screen.findByText("正在 运行命令");

    // 看板 SSE 每次快照都会生成新 project 对象；同一接口路径的重渲染不得触发旧轮次停止。
    view.rerender(<Chat project={{ ...project }} />);
    expect(fetchMock.mock.calls.filter((call) => String(call[0]) === "/api/chat/stop")).toHaveLength(0);
    controller?.close();
    await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).not.toBeNull());
  });

  it("超长工具输出写入历史记录时截断，避免撑爆存储配额", async () => {
    const long = "x".repeat(5000);
    window.localStorage.setItem(storageKey, JSON.stringify({
      version: 1,
      messages: [
        { id: "u1", role: "user", text: "长输出", tools: [], done: true },
        {
          id: "a1", role: "assistant", text: "完成", done: true,
          tools: [{ callId: "c1", tool: "pwsh", input: { command: "dump" }, status: "done", result: long }],
        },
      ],
      draft: "",
      attachments: [],
    }));
    vi.stubGlobal("fetch", vi.fn(async () => optionsResponse()));

    render(<Chat project={project} />);
    await screen.findByRole("option", { name: "Model A" });
    await waitFor(() => {
      expect(window.localStorage.getItem(storageKey)).toContain("历史记录已截断");
    });
    const stored = JSON.parse(window.localStorage.getItem(storageKey) || "{}");
    expect(stored.messages[1].tools[0].result.length).toBeLessThan(4200);
    expect(stored.messages[1].tools[0].result).toContain("xxxx");
  });

  it("流异常中断时保留轮次记录，交给下次加载停止", async () => {
    const turnKey = `bitlink.turn.v1:${project.data_dir}`;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/chat/options") return optionsResponse();
      if (url === "/api/chat") return { ok: true, body: stream };
      if (url === "/api/chat/stop") return { ok: true, json: async () => ({ ok: true }) };
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<Chat project={project} />);
    fireEvent.change(screen.getByRole("textbox", { name: "消息" }), { target: { value: "会断线的任务" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[0]) === "/api/chat")).toBe(true);
    });
    expect(window.sessionStorage.getItem(turnKey)).not.toBeNull();

    controller?.error(new Error("network lost"));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "发送" })).not.toBeNull();
    });
    expect(window.sessionStorage.getItem(turnKey)).not.toBeNull();
  });
});
