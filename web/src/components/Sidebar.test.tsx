import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProjectEntry, Task } from "../lib/api";
import { Sidebar } from "./Sidebar";

const runningTask: Task = {
  id: "t-running",
  title: "修复登录",
  status: "running",
  attempt_count: 1,
  max_attempts: 3,
  worktree_path: "D:\\repo\\worktrees\\t-running",
  branch: "bitlink/login",
};

const idleTask: Task = {
  id: "t-idle",
  title: "补测试",
  status: "done",
  attempt_count: 1,
  max_attempts: 3,
  worktree_path: "D:\\repo\\worktrees\\t-idle",
};

const attentionTask: Task = {
  id: "t-attention",
  title: "迁移数据库",
  status: "blocked",
  attempt_count: 2,
  max_attempts: 3,
  worktree_path: "D:\\repo\\worktrees\\t-attention",
};

const plainTask: Task = {
  id: "t-plain",
  title: "未开工",
  status: "ready",
  attempt_count: 0,
  max_attempts: 3,
};

const project: ProjectEntry = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  stats: null,
  error: null,
  tasks: [runningTask, idleTask, attentionTask, plainTask],
};

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  return render(
    <Sidebar
      projects={[project]}
      activePath={project.path}
      activeTaskId={null}
      onOpenWorkspace={vi.fn()}
      onOpenTask={vi.fn()}
      onAddHint={vi.fn()}
      {...overrides}
    />,
  );
}

describe("Sidebar 工作区文件夹", () => {
  it("项目是文件夹，下面先列已建 worktree 的任务卡", () => {
    renderSidebar();
    expect(screen.getByRole("button", { name: "repo" })).toBeTruthy();
    expect(screen.getByText("修复登录")).toBeTruthy();
    expect(screen.getByText("补测试")).toBeTruthy();
    expect(screen.getByText("迁移数据库")).toBeTruthy();
    // 没有 worktree 的任务默认收在「其他任务」里
    expect(screen.queryByText("未开工")).toBeNull();
    expect(screen.getByRole("button", { name: /其他任务/ })).toBeTruthy();
  });

  it("展开「其他任务」后显示没有 worktree 的卡", () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: /其他任务/ }));
    expect(screen.getByText("未开工")).toBeTruthy();
    expect(screen.getByText("未建工作区")).toBeTruthy();
  });

  it("项目文件夹可以整体收起和展开", () => {
    renderSidebar();
    const folder = screen.getByRole("button", { name: "repo" });
    expect(folder.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(folder);
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("修复登录")).toBeNull();

    fireEvent.click(folder);
    expect(screen.getByText("修复登录")).toBeTruthy();
  });

  it("点非当前项目的文件夹会选中该项目", () => {
    const onSelectProject = vi.fn();
    const other = { ...project, path: "D:\\other", name: "other", data_dir: "C:\\data\\other" };
    renderSidebar({ projects: [project, other], onSelectProject });
    fireEvent.click(screen.getByRole("button", { name: "other" }));
    expect(onSelectProject).toHaveBeenCalledWith("D:\\other");
  });

  it("搜索按任务标题过滤，并强制展开其他任务", () => {
    renderSidebar();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作区" }), {
      target: { value: "未开工" },
    });
    expect(screen.getByText("未开工")).toBeTruthy();
    expect(screen.queryByText("修复登录")).toBeNull();
  });

  it("没有项目时显示空态", () => {
    renderSidebar({ projects: [] });
    expect(screen.getByText("还没有项目")).toBeTruthy();
  });

  it("任务卡按 需要注意 / 运行中 / 已完成 分组", () => {
    renderSidebar();
    expect(within(screen.getByTestId("task-group-attention")).getByText("迁移数据库")).toBeTruthy();
    expect(within(screen.getByTestId("task-group-running")).getByText("修复登录")).toBeTruthy();
    expect(within(screen.getByTestId("task-group-done")).getByText("补测试")).toBeTruthy();
  });

  it("文件夹图标层叠展示多个任务，异常优先", () => {
    renderSidebar();
    // 卡住（异常）+ 执行中 + 已完成 三个任务都会层叠
    expect(screen.getByLabelText(/文件夹状态：卡住、执行中、已完成/)).toBeTruthy();
  });

  it("只有一个任务时文件夹直接显示流程状态", () => {
    renderSidebar({ projects: [{ ...project, tasks: [idleTask] }] });
    expect(screen.getByLabelText("文件夹状态：已完成")).toBeTruthy();
  });

  it("多个已完成任务也会层叠，超出 3 个显示 +N", () => {
    const doneTasks = [1, 2, 3, 4].map((index) => ({
      ...idleTask,
      id: `done-${index}`,
      title: `已完成任务 ${index}`,
    }));
    renderSidebar({ projects: [{ ...project, tasks: doneTasks }] });
    expect(screen.getByLabelText("文件夹状态：已完成 4")).toBeTruthy();
    expect(screen.getByText("+1")).toBeTruthy();
  });
});

describe("Sidebar 任务卡交互", () => {
  it("点任务卡打开任务详情", () => {
    const onOpenTask = vi.fn();
    renderSidebar({ onOpenTask });
    fireEvent.click(screen.getByRole("button", { name: "打开任务 修复登录" }));
    expect(onOpenTask).toHaveBeenCalledWith(project, runningTask.id);
  });

  it("卡片右侧文件夹按钮打开该 worktree 的调度会话", () => {
    const onOpenWorkspace = vi.fn();
    renderSidebar({ onOpenWorkspace });
    fireEvent.click(screen.getByRole("button", { name: "打开 修复登录 的工作区会话" }));
    expect(onOpenWorkspace).toHaveBeenCalledWith(project, runningTask);
  });

  it("当前任务有标记", () => {
    renderSidebar({ activeTaskId: runningTask.id });
    expect(screen.getAllByLabelText("当前工作区").length).toBe(1);
  });

  it("多个项目各自成为一个文件夹", () => {
    const other = { ...project, path: "D:\\other", name: "other", data_dir: "C:\\data\\other" };
    renderSidebar({ projects: [project, other] });
    expect(screen.getByRole("button", { name: "repo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "other" })).toBeTruthy();
  });

  it("文件夹菜单可以新建任务，也可以收起文件夹", () => {
    const onAddTask = vi.fn();
    renderSidebar({ onAddTask });

    fireEvent.click(screen.getByRole("button", { name: "repo 菜单" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "新建任务" }));
    expect(onAddTask).toHaveBeenCalledWith(project);

    fireEvent.click(screen.getByRole("button", { name: "repo 菜单" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "收起文件夹" }));
    expect(screen.queryByText("修复登录")).toBeNull();
  });

  it("文件夹行的新建任务按钮直接触发新建", () => {
    const onAddTask = vi.fn();
    renderSidebar({ onAddTask });
    fireEvent.click(screen.getByRole("button", { name: "在 repo 新建任务" }));
    expect(onAddTask).toHaveBeenCalledWith(project);
  });
});
