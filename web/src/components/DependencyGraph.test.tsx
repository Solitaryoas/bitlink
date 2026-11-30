import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProjectEntry, Task } from "../lib/api";
import { DependencyGraph } from "./DependencyGraph";

function task(partial: Partial<Task> & Pick<Task, "id" | "title" | "status">): Task {
  return {
    attempt_count: 1,
    max_attempts: 3,
    ...partial,
  } as Task;
}

const project = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  stats: null,
  error: null,
  tasks: [
    task({ id: "up", title: "上游任务", status: "done", blocked_by: "[]" }),
    task({ id: "down", title: "下游任务", status: "ready", blocked_by: '["up"]' }),
  ],
} as ProjectEntry;

describe("DependencyGraph", () => {
  it("按依赖关系渲染节点，点击节点打开任务", () => {
    const onOpen = vi.fn();
    const { container } = render(
      <DependencyGraph project={project} onClose={vi.fn()} onOpen={onOpen} />,
    );

    expect(screen.getByRole("img", { name: "任务依赖图" })).toBeTruthy();
    expect(container.querySelectorAll("g[role='button']")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /下游任务/ }));
    expect(onOpen).toHaveBeenCalledWith(project.tasks[1]);
  });

  it("可以隐藏已完成任务", () => {
    render(<DependencyGraph project={project} onClose={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByRole("button", { name: /上游任务/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "隐藏已完成" }));
    expect(screen.queryByRole("button", { name: /上游任务/ })).toBeNull();
    expect(screen.getByRole("button", { name: /下游任务/ })).toBeTruthy();
  });
});
