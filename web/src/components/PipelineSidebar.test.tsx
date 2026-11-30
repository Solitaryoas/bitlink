import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProjectEntry, Task, TaskPipeline } from "../lib/api";
import { PipelineSidebar } from "./PipelineSidebar";

function pipeline(current: string | null, agent = "Codex", model: string | null = "workbuddy/gpt-x"): TaskPipeline {
  const keys = ["queued", "worktree", "exec", "review", "commit"];
  const labels = ["排队", "准备工作区", "执行", "复审", "提交"];
  const states = keys.map((key) => (key === current ? "active" : "pending"));
  return {
    attempt_no: 1,
    attempt_count: 1,
    current,
    stages: keys.map((key, index) => ({
      key,
      label: labels[index],
      state: states[index] as TaskPipeline["stages"][number]["state"],
      agent: key === "exec" ? agent : null,
      model: key === "exec" ? model : null,
    })),
    activity: null,
  };
}

function task(id: string, status: Task["status"], p?: TaskPipeline): Task {
  return { id, title: `任务-${id}`, status, attempt_count: 1, priority: 0, pipeline: p } as Task;
}

function project(tasks: Task[]): ProjectEntry {
  return { path: "/p", name: "P", data_dir: "/d", tasks, stats: {} as ProjectEntry["stats"] } as ProjectEntry;
}

describe("PipelineSidebar", () => {
  it("只列出执行中/复审中的卡，并显示进行中数量", () => {
    render(
      <PipelineSidebar
        project={project([
          task("a", "running", pipeline("exec")),
          task("b", "review", pipeline("review", "Codex 复审", null)),
          task("c", "done"),
          task("d", "ready"),
        ])}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByTestId("pipeline-sidebar-count").textContent).toContain("2");
    expect(screen.getByText("任务-a")).toBeTruthy();
    expect(screen.getByText("任务-b")).toBeTruthy();
    expect(screen.queryByText("任务-c")).toBeNull();
    expect(screen.queryByText("任务-d")).toBeNull();
  });

  it("显示当前阶段与处理该阶段的 agent/模型", () => {
    render(<PipelineSidebar project={project([task("a", "running", pipeline("exec"))])} onOpen={vi.fn()} />);
    const card = screen.getByTestId("sidebar-card-pipeline").closest("button")!;
    // 「执行」既出现在流水线节点标签，也出现在「当前阶段」行；至少一处即可
    expect(within(card).getAllByText("执行", { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getByText(/Codex · workbuddy\/gpt-x/)).toBeTruthy();
  });

  it("没有进行中的卡时显示空态", () => {
    render(<PipelineSidebar project={project([task("c", "done")])} onOpen={vi.fn()} />);
    expect(screen.getByText("当前没有正在执行的任务卡")).toBeTruthy();
    expect(screen.getByTestId("pipeline-sidebar-count").textContent).toContain("0");
  });
});
