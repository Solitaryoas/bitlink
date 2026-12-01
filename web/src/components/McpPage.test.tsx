import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { McpPage } from "./McpPage";

function mockFetch(payload: unknown, ok = true) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok,
    json: async () => payload,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("McpPage", () => {
  it("展示只读服务器清单与环境变量键名", async () => {
    mockFetch({
      available: true,
      config_path: "C:\\Users\\me\\.codex\\config.toml",
      error: null,
      servers: [
        {
          name: "alpha",
          command: "node",
          args: ["server.js", "--port", "9000"],
          env_keys: ["TOKEN"],
          url: null,
          invalid: false,
        },
      ],
    });
    render(<McpPage />);
    expect(await screen.findByText("alpha")).toBeTruthy();
    expect(screen.getByText(/node server\.js --port 9000/)).toBeTruthy();
    expect(screen.getByText(/环境变量：TOKEN/)).toBeTruthy();
    expect(screen.getByText("C:\\Users\\me\\.codex\\config.toml")).toBeTruthy();
    expect(screen.getByText("只读")).toBeTruthy();
  });

  it("配置文件缺失时显示空态与配置位置", async () => {
    mockFetch({
      available: false,
      config_path: "C:\\Users\\me\\.codex\\config.toml",
      servers: [],
      error: "config_missing",
    });
    render(<McpPage />);
    expect(await screen.findByText("还没有可用的 MCP 配置")).toBeTruthy();
    expect(screen.getByText(/codex mcp add/)).toBeTruthy();
  });

  it("接口失败时给出错误与重试入口", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    render(<McpPage />);
    expect(await screen.findByText(/读取 MCP 配置失败/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "刷新" })).toBeTruthy();
  });
});
