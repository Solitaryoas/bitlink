import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../lib/api";
import { RightSidebar } from "./RightSidebar";

const git = vi.hoisted(() => ({
  status: {
    path: "D:\\repo\\worktrees\\task-1",
    branch: "bitlink/task-1",
    head: "abc12345",
    dirty: true,
    changes: [
      { path: "a.txt", code: " M", untracked: false, additions: 3, deletions: 1 },
      { path: "b.txt", code: "??", untracked: true, additions: null, deletions: null },
    ],
    commits: [{ sha: "abc12345", author: "T", when: "刚刚", subject: "init" }],
    worktrees: [
      { path: "D:\\repo", head: "abc12345", branch: "main", detached: false, bare: false },
    ],
    generated_at: "2026-12-01T00:00:00Z",
  },
  diff: { file: "a.txt", diff: "-old\n+new\n", truncated: false, generated_at: "2026-12-01T00:00:00Z" },
  logs: {
    task_id: "task-1",
    attempt_no: 1,
    stream: "exec" as const,
    available: true,
    entries: [{ kind: "item.completed", item_type: "command_execution", id: "c1", status: "completed", text: "pnpm test", exit_code: 0 }],
    truncated: false,
    updated_at: "2026-12-01T00:00:00Z",
  },
}));

vi.mock("../lib/git", () => ({
  useGitStatus: () => ({ data: git.status, loading: false, error: null, refresh: vi.fn() }),
  useGitDiff: () => ({ data: git.diff, loading: false, error: null }),
  useTaskLogs: () => ({ data: git.logs, loading: false, error: null, refresh: vi.fn() }),
}));

const project = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  stats: null,
  error: null,
  tasks: [
    {
      id: "task-1",
      title: "接入右侧栏",
      status: "running",
      attempt_count: 1,
      max_attempts: 3,
      worktree_path: "D:\\repo\\worktrees\\task-1",
    },
  ],
} as unknown as ProjectEntry;

function renderSidebar() {
  return render(
    <RightSidebar
      project={project}
      activeTaskId="task-1"
      width={380}
      onWidthChange={vi.fn()}
      onToggle={vi.fn()}
    />,
  );
}

describe("RightSidebar", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("默认显示 Changes，并列出改动与单文件 diff", () => {
    renderSidebar();
    expect(screen.getByRole("tab", { name: "Changes", selected: true })).toBeTruthy();
    expect(screen.getByText("a.txt")).toBeTruthy();
    expect(screen.getByText("+3")).toBeTruthy();
    fireEvent.click(screen.getByText("a.txt"));
    expect(screen.getByText(/\+new/)).toBeTruthy();
  });

  it("切换到 Git / Terminal 时展示对应数据，并记住选中的 tab", () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("tab", { name: "Git" }));
    expect(screen.getAllByText("bitlink/task-1").length).toBeGreaterThan(0);
    expect(screen.getByText("init")).toBeTruthy();
    expect(window.localStorage.getItem("bitlink.right.tab")).toBe("git");

    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(screen.getByText("pnpm test")).toBeTruthy();
    expect(screen.getByText("exit 0")).toBeTruthy();
  });

  it("笔记按工作区自动保存到 localStorage", async () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("tab", { name: "笔记" }));
    const editor = screen.getByLabelText("工作区笔记");
    fireEvent.change(editor, { target: { value: "# 决策\n先做只读面板" } });
    await waitFor(() => {
      expect(
        window.localStorage.getItem("bitlink.notes.D:\\repo|D:\\repo\\worktrees\\task-1"),
      ).toContain("先做只读面板");
    });
  });
});
