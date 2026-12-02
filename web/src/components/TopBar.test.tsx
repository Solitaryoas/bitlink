import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../lib/api";
import { TopBar, type TopBarProps } from "./TopBar";

// 待办面板会拉 /api/todos；单测不需要真实网络，直接把 hook 置空。
vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return {
    ...actual,
    useTodos: () => ({ todos: [], error: "", reload: vi.fn() }),
  };
});

const project = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  tasks: [],
  stats: null,
  error: null,
} as unknown as ProjectEntry;

function props(overrides: Partial<TopBarProps> = {}): TopBarProps {
  return {
    view: "board",
    project,
    breadcrumb: null,
    doneCount: 0,
    connectionState: "live",
    onReconnect: vi.fn(),
    onOpenPalette: vi.fn(),
    onOpenMobileSidebar: vi.fn(),
    mobileSidebarOpen: false,
    onNavigate: vi.fn(),
    inboxCount: 0,
    notifyState: "off",
    onToggleNotify: vi.fn(),
    onOpenTodoChat: vi.fn(),
    onOpenTodoManager: vi.fn(),
    leftOpen: true,
    onToggleLeft: vi.fn(),
    rightOpen: true,
    onToggleRight: vi.fn(),
    onOpenRightDrawer: vi.fn(),
    showRightToggle: true,
    ...overrides,
  };
}

describe("TopBar", () => {
  it("主视图与功能入口都能导航到对应视图", () => {
    const onNavigate = vi.fn();
    render(<TopBar {...props({ onNavigate })} />);
    for (const [label, view] of [
      ["看板", "board"],
      ["收件箱", "inbox"],
      ["统计", "stats"],
      ["地图", "map"],
      ["仓库", "repos"],
      ["MCP", "mcp"],
      ["设置", "settings"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(onNavigate).toHaveBeenLastCalledWith(view);
    }
  });

  it("左栏开关按当前状态给出可读标签", () => {
    const onToggleLeft = vi.fn();
    const { rerender } = render(<TopBar {...props({ onToggleLeft })} />);
    fireEvent.click(screen.getByRole("button", { name: "收起左侧栏" }));
    expect(onToggleLeft).toHaveBeenCalledTimes(1);

    rerender(<TopBar {...props({ onToggleLeft, leftOpen: false })} />);
    expect(screen.getByRole("button", { name: "展开左侧栏" })).toBeTruthy();
  });

  it("收件箱角标显示待处理数量，超过 99 显示 99+", () => {
    const { rerender } = render(<TopBar {...props({ inboxCount: 3 })} />);
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByRole("button", { name: "收件箱，3 条待处理" })).toBeTruthy();

    rerender(<TopBar {...props({ inboxCount: 120 })} />);
    expect(screen.getByText("99+")).toBeTruthy();
  });

  it("系统通知按钮按状态切换文案和语义", () => {
    const onToggleNotify = vi.fn();
    const { rerender } = render(<TopBar {...props({ onToggleNotify })} />);
    fireEvent.click(screen.getByRole("button", { name: "开启系统通知" }));
    expect(onToggleNotify).toHaveBeenCalledTimes(1);

    rerender(<TopBar {...props({ notifyState: "on" })} />);
    expect(screen.getByRole("button", { name: "关闭系统通知" }).getAttribute("aria-pressed")).toBe("true");
  });
});
