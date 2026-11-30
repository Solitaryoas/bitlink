import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../lib/api";
import { Board } from "./Board";

const runAction = vi.hoisted(() => vi.fn());

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return { ...actual, useTaskAction: () => ({ run: runAction, busy: false, error: null }) };
});

const project: ProjectEntry = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  stats: null,
  error: null,
  tasks: [{
    id: "task-1",
    title: "可以取消的任务",
    status: "ready",
    attempt_count: 0,
    max_attempts: 3,
  }],
};

describe("Board", () => {
  beforeEach(() => {
    runAction.mockReset().mockResolvedValue(true);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("空的已取消列也是有效拖放目标，行内确认后调用动作", async () => {
    render(<Board project={project} selectedId={null} onOpen={vi.fn()} />);
    const target = screen.getByTestId("column-cancelled");
    fireEvent.dragOver(target, { dataTransfer: { dropEffect: "none" } });
    fireEvent.drop(target, {
      dataTransfer: { getData: (type: string) => type === "text/task-id" ? "task-1" : "" },
    });

    await screen.findByText(/取消任务「可以取消的任务」/);
    expect(runAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认取消" }));
    await waitFor(() => expect(runAction).toHaveBeenCalledWith("cancel"));
  });

  it("不展示没有行为的新建和更多按钮", () => {
    render(<Board project={project} selectedId={null} onOpen={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "新建" })).toBeNull();
    expect(screen.queryByRole("button", { name: "更多" })).toBeNull();
  });
});
