import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

import App from "./App";

const fixture = vi.hoisted(() => {
  const task = {
    id: "task-1",
    title: "验证导航",
    status: "ready",
    attempt_count: 0,
    max_attempts: 3,
  };
  const project = {
    path: "D:\\repo",
    name: "repo",
    data_dir: "C:\\data\\repo",
    tasks: [task],
    stats: null,
    error: null,
  };
  const board = {
    state: "live" as "connecting" | "live" | "offline",
    projects: [project] as typeof project[],
  };
  return { task, project, board };
});

vi.mock("./lib/api", () => ({
  useBoard: () => ({
    snapshot: { generated_at: "2026-11-29T08:00:00Z", projects: fixture.board.projects },
    state: fixture.board.state,
    reconnect: vi.fn(),
  }),
  useSessions: () => ({
    snapshot: {
      generated_at: null,
      queue: {},
      conversations: [],
      executions: [],
      recent: [],
      manager: {
        running: false,
        stale: false,
        pid: null,
        started_at: null,
        generated_at: null,
        last_heartbeat: null,
        interval_seconds: 2,
        max_restarts: 3,
        projects: [],
        totals: {
          projects: 0,
          running_projects: 0,
          running_tasks: 0,
          review_tasks: 0,
          ready_tasks: 0,
          blocked_tasks: 0,
          failed_tasks: 0,
          active_slots: 0,
          concurrency: 0,
        },
        events: [],
      },
      errors: [],
    },
    state: "live",
  }),
}));

vi.mock("./components/Board", () => ({
  Board: ({ onOpen }: { onOpen: (task: typeof fixture.task) => void }) => (
    <button type="button" onClick={() => onOpen(fixture.task)}>打开任务</button>
  ),
}));

vi.mock("./components/TaskDetail", () => ({
  TaskDetail: () => <div>任务详情</div>,
}));

vi.mock("./components/Chat", async () => {
  const React = await import("react");
  return {
    Chat: ({ project }: { project: { name: string } | null }) => {
      const [draft, setDraft] = React.useState("");
      return (
        <input
          aria-label={`草稿-${project?.name ?? "none"}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      );
    },
  };
});

function StatefulProbe() {
  // 防止测试环境把 state 更新误判成非 React 渲染，保留一个真实组件边界。
  const [ready] = useState(true);
  return ready ? <App /> : null;
}

describe("App 工作区状态", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, "", "/?view=board");
    fixture.board.state = "live";
    fixture.board.projects = [fixture.project];
  });

  it("首屏连接中显示读取中，而不是「没有可展示的项目」", () => {
    fixture.board.state = "connecting";
    fixture.board.projects = [];
    render(<App />);
    expect(screen.getByText("正在读取项目…")).toBeTruthy();
    expect(screen.queryByText("没有可展示的项目")).toBeNull();
  });

  it("首屏连接失败时给出重连入口", () => {
    fixture.board.state = "offline";
    fixture.board.projects = [];
    render(<App />);
    expect(screen.getByText("无法连接看板服务，项目列表没有加载出来。")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "重连" }).length).toBeGreaterThan(0);
  });

  it("从看板顶栏打开依赖图", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "打开依赖图" }));
    expect(screen.getByRole("dialog", { name: "任务依赖图" })).toBeTruthy();
  });

  it("从任务详情点击图标轨会真正进入对话，而不是停在详情", () => {
    render(<StatefulProbe />);
    fireEvent.click(screen.getByRole("button", { name: "打开任务" }));
    expect(screen.getByText("任务详情")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.queryByText("任务详情")).toBeNull();
    expect(screen.getByLabelText("草稿-repo")).toBeTruthy();
    expect(window.location.search).toContain("view=chat");
  });

  it("切到统计再返回对话，已输入的草稿仍然保留", () => {
    window.history.replaceState(null, "", "/?view=chat");
    render(<App />);
    const draft = screen.getByLabelText("草稿-repo") as HTMLInputElement;
    fireEvent.change(draft, { target: { value: "尚未发送的内容" } });

    fireEvent.click(screen.getByRole("button", { name: "统计" }));
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect((screen.getByLabelText("草稿-repo") as HTMLInputElement).value).toBe("尚未发送的内容");
  });
});
