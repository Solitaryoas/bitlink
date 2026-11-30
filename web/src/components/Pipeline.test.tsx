import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { PipelineActivity, TaskPipeline } from "../lib/api";
import { TaskCard } from "./TaskCard";
import { ActivityFeed, PipelineFlow, activityHeadline } from "./Pipeline";

function pipeline(states: TaskPipeline["stages"][number]["state"][], current: string | null): TaskPipeline {
  const keys = ["queued", "worktree", "exec", "review", "commit"];
  const labels = ["排队", "准备工作区", "执行", "复审", "提交"];
  return {
    attempt_no: 2,
    attempt_count: 2,
    current,
    stages: keys.map((key, index) => ({
      key,
      label: labels[index],
      state: states[index],
      duration_seconds: index * 30,
      detail: null,
    })),
    activity: null,
  };
}

describe("PipelineFlow", () => {
  it("五个阶段各带状态，当前阶段高亮", () => {
    const view = pipeline(["done", "done", "active", "pending", "pending"], "exec");
    render(<PipelineFlow pipeline={view} />);
    const flow = screen.getByRole("img", { name: "当前阶段：执行" });
    expect(within(flow).getByLabelText("排队：已完成")).toBeTruthy();
    expect(within(flow).getByLabelText("准备工作区：已完成")).toBeTruthy();
    expect(within(flow).getByLabelText("执行：进行中").className).toContain("bl-pulse");
    expect(within(flow).getByLabelText("复审：未开始")).toBeTruthy();
    expect(within(flow).getByLabelText("提交：未开始")).toBeTruthy();
    // 非精简视图显示已完成阶段的用时
    expect(within(flow).getByText("30s")).toBeTruthy();
  });

  it("失败的阶段与不经过的阶段都能区分，精简视图不显示用时", () => {
    const view = pipeline(["done", "done", "failed", "skipped", "skipped"], "exec");
    render(<PipelineFlow pipeline={view} compact />);
    expect(screen.getByLabelText("执行：失败").textContent).toContain("×");
    expect(screen.getByLabelText("复审：不经过").className).toContain("border-dashed");
    expect(screen.queryByText("30s")).toBeNull();
  });

  it("没有流水线数据时什么都不画（旧后端 / 还没入队）", () => {
    const { container } = render(<PipelineFlow pipeline={null} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("ActivityFeed", () => {
  const activity: PipelineActivity = {
    source: "exec",
    counts: { command_execution: 2, file_change: 1 },
    in_progress: ["pnpm build"],
    last_message: "先补测试",
    last_command: "pnpm build",
    log: [
      { kind: "turn.started", item_type: "", id: "", status: "completed", text: "" },
      { kind: "item", item_type: "agent_message", id: "m1", status: "completed", text: "先补测试" },
      { kind: "item", item_type: "command_execution", id: "c1", status: "completed", text: "pnpm test", exit_code: 1 },
      { kind: "item", item_type: "command_execution", id: "c2", status: "running", text: "pnpm build" },
    ],
  };

  it("按时间顺序列出命令、改动与回复，进行中的条目带实时标记", () => {
    render(<ActivityFeed activity={activity} />);
    expect(screen.getByText("执行日志")).toBeTruthy();
    expect(screen.getByTestId("log-live").textContent).toContain("实时");
    expect(screen.getByText("命令 2 · 改动 1")).toBeTruthy();
    const rows = [0, 1, 2, 3].map((index) => screen.getByTestId(`log-row-${index}`));
    expect(rows[0].textContent).toContain("开始一轮");
    expect(rows[1].textContent).toContain("回复");
    expect(rows[1].textContent).toContain("先补测试");
    expect(rows[2].textContent).toContain("pnpm test");
    expect(rows[2].textContent).toContain("exit 1");
    expect(rows[3].textContent).toContain("进行中");
    expect(rows[3].className).toContain("bg-[color:var(--color-accent-tint)]");
  });

  it("复审阶段的日志换标题，没有进行中的条目时显示已结束", () => {
    render(
      <ActivityFeed
        activity={{
          ...activity,
          source: "review",
          in_progress: [],
          log: activity.log?.filter((entry) => entry.status !== "running"),
          log_truncated: true,
        }}
      />,
    );
    expect(screen.getByText("复审日志")).toBeTruthy();
    expect(screen.getByTestId("log-live").textContent).toContain("已结束");
    expect(screen.getByText("只显示最近 200 条")).toBeTruthy();
  });

  it("还没有日志时给出占位说明而不是空白", () => {
    render(<ActivityFeed activity={{ ...activity, log: [] }} />);
    expect(screen.getByText(/执行会话建立后/)).toBeTruthy();
  });
});

describe("activityHeadline", () => {
  it("优先显示正在跑的命令，其次最近回复，再次最近命令", () => {
    expect(activityHeadline({ source: "exec", counts: {}, in_progress: ["pnpm test"], last_message: "回复", last_command: "pnpm install" })).toBe("pnpm test");
    expect(activityHeadline({ source: "exec", counts: {}, in_progress: [], last_message: "回复", last_command: "pnpm install" })).toBe("回复");
    expect(activityHeadline({ source: "exec", counts: {}, in_progress: [], last_message: "", last_command: "pnpm install" })).toBe("pnpm install");
    expect(activityHeadline(null)).toBe("");
  });
});

describe("TaskCard 流水线", () => {
  it("执行中的卡在卡片上画出精简流水线和当前动作，未入队的卡不画", () => {
    const running = pipeline(["done", "done", "active", "pending", "pending"], "exec");
    running.activity = {
      source: "exec",
      counts: {},
      in_progress: ["pnpm test"],
      last_message: "",
      last_command: "pnpm test",
    };
    const base = {
      id: "task-1",
      title: "接入流水线",
      status: "running" as const,
      attempt_count: 1,
      max_attempts: 3,
    };
    const { rerender } = render(<TaskCard task={{ ...base, pipeline: running }} onOpen={vi.fn()} selected={false} />);
    const block = screen.getByTestId("card-pipeline");
    expect(within(block).getByRole("img", { name: "当前阶段：执行" })).toBeTruthy();
    expect(block.textContent).toContain("pnpm test");

    rerender(<TaskCard task={base} onOpen={vi.fn()} selected={false} />);
    expect(screen.queryByTestId("card-pipeline")).toBeNull();
  });
});
