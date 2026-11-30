import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({
  useSessions: () => ({
    state: "live",
    snapshot: {
      generated_at: "2026-11-29T08:00:00Z",
      queue: { pending: 2, classifying: 1 },
      conversations: [
        {
          session_id: "chat-session-1234567890",
          project_path: "D:\\repo",
          project_name: "repo",
          label: "repo · 对话",
          source: "chat",
          created_at: "2026-11-29T07:00:00Z",
          last_used_at: "2026-11-29T07:59:00Z",
          status: "active",
          turn: {
            turn_id: "turn-12345678",
            project_path: "D:\\repo",
            session_id: "chat-session-1234567890",
            model: "workbuddy/deepseek-v4.1-flash",
            permission_mode: "workspace-write",
            started_at: "2026-11-29T07:59:00Z",
            last_event_at: "2026-11-29T08:00:00Z",
            pid: 4321,
            running: true,
          },
        },
      ],
      executions: [
        {
          project_path: "D:\\repo",
          project_name: "repo",
          task_id: "task-1",
          title: "接入会话页",
          status: "running",
          attempt_no: 1,
          phase: "running",
          exec_session_id: "exec-session-abcdef",
          review_session_id: null,
          worktree_path: "D:\\repo\\.bitlink\\worktrees\\task-1",
          pid: 4321,
          pid_alive: true,
          started_at: "2026-11-29T07:58:00Z",
          elapsed_seconds: 125,
          timeout_seconds: 1800,
          exec_log_path: null,
          exec_log_size: 1024,
          review_log_path: null,
          review_log_size: null,
          last_event_at: "2026-11-29T08:00:00Z",
          last_event_age_seconds: 3,
          pipeline: {
            attempt_no: 1,
            attempt_count: 1,
            current: "review",
            stages: [
              { key: "queued", label: "排队", state: "done" },
              { key: "worktree", label: "准备工作区", state: "done" },
              { key: "exec", label: "执行", state: "done" },
              { key: "review", label: "复审", state: "active" },
              { key: "commit", label: "提交", state: "pending" },
            ],
            activity: {
              source: "review",
              counts: { command_execution: 2 },
              in_progress: ["pnpm review"],
              last_message: "",
              last_command: "pnpm review",
            },
          },
        },
      ],
      recent: [
        {
          project_path: "D:\\repo",
          project_name: "repo",
          task_id: "task-0",
          title: "旧任务",
          status: "done",
          attempt_no: 2,
          phase: "passed",
          exec_session_id: "exec-old-1234",
          review_session_id: "review-old-1234",
          exec_exit_code: 0,
          review_verdict: "pass",
          started_at: "2026-11-29T06:00:00Z",
          ended_at: "2026-11-29T06:01:00Z",
          duration_seconds: 60,
        },
      ],
      manager: {
        running: true,
        stale: false,
        pid: 9876,
        started_at: "2026-11-29T07:00:00Z",
        generated_at: "2026-11-29T08:00:00Z",
        last_heartbeat: "2026-11-29T08:00:00Z",
        interval_seconds: 2,
        max_restarts: 3,
        projects: [
          {
            path: "D:/repo",
            name: "repo",
            data_dir: "C:/BitLink/repo",
            state: "running",
            thread_alive: true,
            restart_count: 0,
            concurrency: 2,
            started_at: "2026-11-29T07:00:00Z",
            error: null,
            stats: { tasks_total: 3, by_status: { running: 1, ready: 1 }, ready: 1 },
            slots: { used: 1, total: 2, free: 1 },
          },
        ],
        totals: {
          projects: 1,
          running_projects: 1,
          running_tasks: 1,
          review_tasks: 0,
          ready_tasks: 1,
          blocked_tasks: 0,
          failed_tasks: 0,
          active_slots: 1,
          concurrency: 2,
        },
        events: [
          { at: "2026-11-29T08:00:00Z", kind: "manager.started", message: "调度 Manager 启动" },
        ],
      },
      errors: [],
    },
  }),
}));

import { SessionsPage } from "./Sessions";

describe("SessionsPage", () => {
  it("同时展示常驻会话、正在执行与最近执行会话", () => {
    render(
      <SessionsPage onOpenConversation={vi.fn()} onOpenProject={vi.fn()} onOpenTask={vi.fn()} />,
    );
    expect(screen.getAllByText("调度会话").length).toBeGreaterThan(0);
    expect(screen.getByText("巡检中")).toBeTruthy();
    expect(screen.getAllByText("常驻会话").length).toBeGreaterThan(0);
    expect(screen.getByText("repo · 对话")).toBeTruthy();
    expect(screen.getAllByText("正在执行").length).toBeGreaterThan(0);
    expect(screen.getByText("接入会话页")).toBeTruthy();
    expect(screen.getByText("exec-sessi…abcdef")).toBeTruthy();
    expect(screen.getAllByText("最近执行会话").length).toBeGreaterThan(0);
    expect(screen.getByText("旧任务")).toBeTruthy();
  });

  it("正在执行的卡带上流水线：走到复审，并显示此刻在做什么", () => {
    render(
      <SessionsPage onOpenConversation={vi.fn()} onOpenProject={vi.fn()} onOpenTask={vi.fn()} />,
    );
    const block = screen.getByTestId("execution-pipeline");
    expect(block.textContent).toContain("复审");
    expect(block.textContent).toContain("提交");
    expect(block.textContent).toContain("pnpm review");
    expect(block.querySelector(".bl-pulse")).toBeTruthy();
  });
});
