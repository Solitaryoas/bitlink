import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProjectEntry, SessionRecent } from "../lib/api";
import { WorkspaceBoard } from "./WorkspaceBoard";

function project(
  path: string,
  name: string,
  status: "running" | "done" | "blocked",
): ProjectEntry {
  return {
    path,
    name,
    data_dir: `${path}\\data`,
    stats: null,
    error: null,
    tasks: [
      {
        id: `task-${name}`,
        title: `任务-${name}`,
        status,
        attempt_count: 1,
        max_attempts: 3,
        worktree_path: `${path}\\worktrees\\task-${name}`,
        branch: `bitlink/${name}`,
      },
    ],
  } as ProjectEntry;
}

const running = project("D:\\running", "运行中项目", "running");
const idle = project("D:\\idle", "空闲项目", "done");
const attention = project("D:\\attention", "异常项目", "blocked");

const recent: SessionRecent[] = [
  {
    project_path: running.path,
    project_name: running.name,
    task_id: "task-运行中项目",
    title: "执行任务A",
    status: "running",
    attempt_no: 2,
    phase: "exec",
    exec_session_id: "exec-1",
    review_session_id: null,
    exec_exit_code: null,
    review_verdict: null,
    started_at: "2026-11-30T06:00:00Z",
    ended_at: null,
    duration_seconds: 12,
  },
];

describe("WorkspaceBoard", () => {
  it("按任务 worktree 的运行中/空闲/异常分组，并展示子会话", () => {
    render(
      <WorkspaceBoard
        projects={[running, idle, attention]}
        activeTaskId="task-运行中项目"
        recent={recent}
        onOpenWorkspace={vi.fn()}
        onOpenTask={vi.fn()}
      />,
    );

    expect(screen.getByText("任务-运行中项目")).toBeTruthy();
    expect(screen.getByText("任务-空闲项目")).toBeTruthy();
    expect(screen.getByText("任务-异常项目")).toBeTruthy();
    // worktree 路径是工作区卡片的身份标识
    expect(screen.getByText("D:\\running\\worktrees\\task-运行中项目")).toBeTruthy();
    expect(screen.getByText("第 2 次")).toBeTruthy();
  });

  it("点 worktree 文件夹打开调度会话，点子会话打开任务", () => {
    const onOpenWorkspace = vi.fn();
    const onOpenTask = vi.fn();
    render(
      <WorkspaceBoard
        projects={[running, idle, attention]}
        activeTaskId={null}
        recent={recent}
        onOpenWorkspace={onOpenWorkspace}
        onOpenTask={onOpenTask}
      />,
    );

    fireEvent.click(screen.getByText("任务-运行中项目"));
    expect(onOpenWorkspace).toHaveBeenCalledWith(running, running.tasks[0]);

    fireEvent.click(screen.getByText("第 2 次"));
    expect(onOpenTask).toHaveBeenCalledWith(running, "task-运行中项目");
  });

  it("搜索任务或 worktree 会过滤卡片", () => {
    render(
      <WorkspaceBoard
        projects={[running, idle, attention]}
        activeTaskId={null}
        recent={[]}
        onOpenWorkspace={vi.fn()}
        onOpenTask={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作区" }), {
      target: { value: "空闲" },
    });
    expect(screen.getByText("任务-空闲项目")).toBeTruthy();
    expect(screen.queryByText("任务-运行中项目")).toBeNull();
  });

  it("可以在流程状态与任务状态两种分组间切换", () => {
    render(
      <WorkspaceBoard
        projects={[running, idle, attention]}
        activeTaskId={null}
        recent={[]}
        onOpenWorkspace={vi.fn()}
        onOpenTask={vi.fn()}
      />,
    );

    expect(screen.getByTestId("ws-col-running")).toBeTruthy();
    expect(screen.queryByTestId("ws-col-ready")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "任务" }));
    expect(screen.getByTestId("ws-col-ready")).toBeTruthy();
    expect(screen.getByTestId("ws-col-review")).toBeTruthy();
    expect(screen.getByTestId("ws-col-done")).toBeTruthy();
    // 流程维度的「空闲」列在任务状态下不存在
    expect(screen.queryByTestId("ws-col-idle")).toBeNull();

    // 还原默认分组，避免影响同一文件里的其它用例
    fireEvent.click(screen.getByRole("button", { name: "流程" }));
    expect(screen.getByTestId("ws-col-idle")).toBeTruthy();
    expect(screen.queryByTestId("ws-col-ready")).toBeNull();
  });

  it("没有 worktree 的任务不出现在工作区看板", () => {
    const noWorktree = {
      ...idle,
      tasks: [{ ...idle.tasks[0], id: "task-plain", title: "任务-未开工", worktree_path: null }],
    } as ProjectEntry;
    render(
      <WorkspaceBoard
        projects={[noWorktree]}
        activeTaskId={null}
        recent={[]}
        onOpenWorkspace={vi.fn()}
        onOpenTask={vi.fn()}
      />,
    );

    expect(screen.queryByText("任务-未开工")).toBeNull();
    expect(screen.getByText("还没有任务 worktree")).toBeTruthy();
  });
});
