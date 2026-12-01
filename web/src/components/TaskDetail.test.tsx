import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PipelineStage, Task, TaskEvent, TaskPipeline } from "../lib/api";
import { TaskDetail } from "./TaskDetail";

/**
 * 详情页实时性：任务、事件、流水线都取自 `/live` 快照，
 * 卡片状态变化后不刷新页面也能在下一个轮询周期看到。
 */

const project = { path: "D:\\repo", name: "repo", data_dir: "C:\\data\\repo", stats: null, error: null, tasks: [] };

function stages(states: PipelineStage["state"][]): PipelineStage[] {
  const keys = ["queued", "worktree", "exec", "review", "commit"];
  const labels = ["排队", "准备工作区", "执行", "复审", "提交"];
  return keys.map((key, index) => ({ key, label: labels[index], state: states[index], detail: null }));
}

type DetailTask = Task & { attempts: { task_id: string; attempt_no: number; phase: string; review_mode?: string }[] };

interface ServerState {
  task: DetailTask;
  events: TaskEvent[];
  pipeline: TaskPipeline;
}

const running: ServerState = {
  task: {
    id: "t1",
    title: "给对话页加流水线",
    description: "在详情里看到卡片走到哪一步",
    acceptance: "1. 运行 `npm test` 通过\n2. 运行 `npm run lint` 无错误",
    status: "running",
    attempt_count: 1,
    max_attempts: 3,
    attempts: [{ task_id: "t1", attempt_no: 1, phase: "running" }],
  },
  events: [{ id: 1, at: "2026-11-30T06:00:00Z", actor: "daemon", type: "claimed", payload: { attempt_no: 1 } }],
  pipeline: {
    attempt_no: 1,
    attempt_count: 1,
    current: "exec",
    stages: stages(["done", "done", "active", "pending", "pending"]),
    activity: {
      source: "exec",
      counts: { command_execution: 1 },
      in_progress: ["pnpm test"],
      last_message: "先补一条测试",
      last_command: "pnpm test",
      log: [
        { kind: "item", item_type: "agent_message", id: "m1", status: "completed", text: "先补一条测试" },
        { kind: "item", item_type: "command_execution", id: "c1", status: "running", text: "pnpm test" },
      ],
    },
  },
};

const done: ServerState = {
  task: {
    ...running.task,
    status: "done",
    commit_sha: "abcdef1234567890",
    attempts: [{ task_id: "t1", attempt_no: 1, phase: "passed", review_mode: "static" }],
  },
  events: [
    ...running.events,
    { id: 2, at: "2026-11-30T06:05:00Z", actor: "daemon", type: "done", payload: { commit: "abcdef1234567890" } },
  ],
  pipeline: {
    ...running.pipeline,
    // 后端只把「进行中」的阶段记为 current，走完以后是 null
    current: null,
    stages: stages(["done", "done", "done", "done", "done"]),
    activity: {
      ...running.pipeline.activity!,
      source: "exec",
      in_progress: [],
      log: running.pipeline.activity!.log!.map((entry) =>
        entry.status === "running" ? { ...entry, status: "completed" as const, exit_code: 0 } : entry,
      ),
    },
  },
};

let server: ServerState;

function installFetch() {
  const liveCalls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const send = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.includes("/live?")) {
        liveCalls.push(url);
        return send({ project, ...server, generated_at: "2026-11-30T06:05:01Z" });
      }
      if (url.includes("/report?")) {
        return send({
          task_id: "t1",
          attempt_no: 1,
          available: true,
          status: "completed",
          summary: "测试通过",
          evidence: [
            { command: "npm test", exit_code: 0, output_digest: "ok" },
            { command: "", exit_code: null, output_digest: "验收命令 npm run lint 退出码 0" },
          ],
          files_changed: [],
          blockers: [],
          error: null,
        });
      }
      if (url.includes("/diff?")) {
        return send({
          task_id: "t1",
          attempt_no: 1,
          available: true,
          truncated: false,
          diff: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+added\n",
          base_commit: "abcdef1234567890",
          commit_sha: "abcdef1234567890",
          worktree_path: "C:\\wt",
        });
      }
      // 打开瞬间的第一帧：故意给旧状态，页面应以实时快照为准
      if (url.includes("/events?")) return send({ events: running.events });
      return send({ task: running.task, pipeline: running.pipeline });
    }),
  );
  return liveCalls;
}

describe("TaskDetail 实时流水线", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("打开即显示流水线、当前动作和执行日志，状态在下一个轮询周期自动更新", async () => {
    server = running;
    const liveCalls = installFetch();
    render(<TaskDetail project={project} taskId="t1" onClose={vi.fn()} />);

    const headline = await screen.findByTestId("pipeline-headline");
    expect(headline.textContent).toContain("正在");
    expect(headline.textContent).toContain("执行");
    expect(headline.textContent).toContain("pnpm test");
    expect(screen.getByLabelText("执行：进行中").className).toContain("bl-pulse");
    expect(screen.getByText("执行日志")).toBeTruthy();
    expect(screen.getByTestId("log-live").textContent).toContain("实时");
    expect(screen.getByTestId("log-row-1").textContent).toContain("pnpm test");
    expect(screen.getByTestId("detail-live").dataset.state).toBe("live");
    // 状态变化：daemon 的留痕与日志分开列
    expect(screen.getByText("状态变化")).toBeTruthy();
    expect(screen.getByText("派发认领")).toBeTruthy();
    expect(screen.queryByText("完成")).toBeNull();
    expect(screen.getByText("尝试时间线（1）")).toBeTruthy();
    const before = liveCalls.length;
    expect(before).toBeGreaterThan(0);

    // 卡片跑完：不刷新页面，下一次 /live 之后流水线、状态与事件一起变
    server = done;
    await waitFor(
      () => {
        expect(screen.getByTestId("pipeline-headline").textContent).toContain("已走完全部阶段");
        expect(screen.getByLabelText("执行：已完成")).toBeTruthy();
      },
      { timeout: 4000 },
    );
    expect(liveCalls.length).toBeGreaterThan(before);
    expect(screen.getAllByText("已完成").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("提交 abcdef12")).toBeTruthy();
    expect(screen.getByTestId("log-live").textContent).toContain("已结束");
    expect(screen.getByText("abcdef123456").textContent).toBe("abcdef123456");
    expect(screen.queryByText("pnpm test", { selector: ".bl-caret" })).toBeNull();
    const aside = screen.getByText("动作").closest("aside") as HTMLElement;
    expect(within(aside).getByText("abcdef123456")).toBeTruthy();
  });

  it("复审页签展示 diff、验收证据并支持行内评论", async () => {
    server = done;
    installFetch();
    render(<TaskDetail project={project} taskId="t1" onClose={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "复审" }));
    expect(await screen.findByText("+added")).toBeTruthy();
    expect(await screen.findByText("npm test")).toBeTruthy();
    expect(screen.getAllByText("证据通过")).toHaveLength(2);
    expect(screen.getByText("推断 exit 0")).toBeTruthy();
    expect(screen.getByText("0/2 已核对")).toBeTruthy();
    expect(screen.getByText("第 1 次复审")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: /添加评论/ })[0]);
    fireEvent.change(screen.getByPlaceholderText(/评论/), {
      target: { value: "这里需要补充退出码" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存评论" }));
    expect(await screen.findByText("这里需要补充退出码")).toBeTruthy();
    expect(screen.getByRole("button", { name: "删除评论" })).toBeTruthy();
  });

  it("旧后端没有 /live 接口时退回一次性详情，并提示实时更新不可用", async () => {
    server = running;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const send = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
        if (url.includes("/live?")) return send({ error: "not_found", detail: "接口不存在" }, 404);
        if (url.includes("/events?")) return send({ events: running.events });
        return send({ task: running.task, pipeline: running.pipeline });
      }),
    );
    render(<TaskDetail project={project} taskId="t1" onClose={vi.fn()} />);

    expect(await screen.findByTestId("pipeline-headline")).toBeTruthy();
    expect(await screen.findByText("实时更新不可用")).toBeTruthy();
    expect(screen.getByTestId("detail-live").dataset.state).toBe("offline");
    expect(screen.getByText("派发认领")).toBeTruthy();
    expect(screen.getByLabelText("执行：进行中")).toBeTruthy();
  });
});
