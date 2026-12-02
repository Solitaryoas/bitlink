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
    worktree_path: "D:\\repo\\worktrees\\task-1",
    branch: "bitlink/task-1",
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
  useTodos: () => ({ todos: [], error: "", reload: vi.fn() }),
  createTodo: vi.fn(),
  todoAction: vi.fn(),
}));

vi.mock("./components/WorkspaceBoard", () => ({
  WorkspaceBoard: ({
    onOpenWorkspace,
    onOpenTask,
  }: {
    onOpenWorkspace: (project: typeof fixture.project, task: typeof fixture.task) => void;
    onOpenTask: (project: typeof fixture.project, taskId: string) => void;
  }) => (
    <>
      <button type="button" onClick={() => onOpenWorkspace(fixture.project, fixture.task)}>
        打开工作区
      </button>
      <button type="button" onClick={() => onOpenTask(fixture.project, fixture.task.id)}>
        打开任务
      </button>
    </>
  ),
}));

vi.mock("./components/ChatWorkspace", () => ({
  ChatWorkspace: () => <div data-testid="project-chat" />,
}));

vi.mock("./components/RightSidebar", () => ({
  RightSidebar: () => <div data-testid="right-sidebar" />,
  readRightOpen: () => true,
  readRightWidth: () => 380,
  rememberRightOpen: vi.fn(),
  rememberRightWidth: vi.fn(),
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

  it("看板即工作区，点任务打开详情，再点看板导航会回到工作区", () => {
    render(<StatefulProbe />);
    fireEvent.click(screen.getByRole("button", { name: "打开任务" }));
    expect(screen.getByText("任务详情")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "看板" }));
    expect(screen.queryByText("任务详情")).toBeNull();
    expect(screen.getByRole("button", { name: "打开工作区" })).toBeTruthy();
  });

  it("看板右侧面板可以收起与展开", () => {
    render(<StatefulProbe />);
    expect(screen.getByTestId("right-sidebar")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "收起右侧面板" }));
    expect(screen.queryByTestId("right-sidebar")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "展开右侧面板" }));
    expect(screen.getByTestId("right-sidebar")).toBeTruthy();
  });

  it("顶栏仓库入口进入仓库页并持久化 view", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "仓库" }));
    expect(screen.getByRole("heading", { name: "仓库" })).toBeTruthy();
    expect(window.location.search).toContain("view=repos");
  });

  it("顶栏地图入口进入会话地图，右侧开关保留并改为抽屉面板", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "地图" }));
    expect(screen.getByTestId("session-map")).toBeTruthy();
    expect(window.location.search).toContain("view=map");
    // 地图没有内联右栏，但顶栏开关不能消失；点开是浮层抽屉。
    expect(screen.queryByTestId("right-sidebar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开右侧面板" }));
    expect(screen.getByTestId("right-sidebar")).toBeTruthy();
  });

  it("顶栏可以收起左侧栏并记住选择", () => {
    render(<App />);
    expect(screen.getByText("BitLink")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "收起左侧栏" }));
    expect(screen.queryByText("BitLink")).toBeNull();
    expect(window.localStorage.getItem("bitlink.sidebar.left")).toBe("0");
  });

  it("统计页同时包含任务指标与会话明细", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "统计" }));
    expect(window.location.search).toContain("view=stats");
    expect(screen.getByRole("heading", { name: "统计" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "会话" })).toBeTruthy();
    expect(screen.getByText("还没有常驻会话。在「对话」页发一条消息，这里就会出现对应会话。")).toBeTruthy();
  });

  it("调度会话关闭后切页再打开，已输入的草稿仍然保留", () => {
    render(<StatefulProbe />);
    fireEvent.click(screen.getByRole("button", { name: "打开工作区" }));
    const draft = screen.getByLabelText("草稿-repo") as HTMLInputElement;
    fireEvent.change(draft, { target: { value: "尚未发送的内容" } });

    fireEvent.click(screen.getByRole("button", { name: "统计" }));
    const panel = screen.getByTestId("scheduler-chat-panel");
    expect(panel.className).toContain("hidden");

    fireEvent.click(screen.getByRole("button", { name: "看板" }));
    fireEvent.click(screen.getByRole("button", { name: "打开工作区" }));
    expect(panel.className).toContain("flex");
    expect((screen.getByLabelText("草稿-repo") as HTMLInputElement).value).toBe("尚未发送的内容");
  });
});
