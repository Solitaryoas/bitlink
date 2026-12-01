import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../../lib/api";
import { GitPanel } from "./GitPanel";

const mocks = vi.hoisted(() => ({
  runGitAction: vi.fn(),
  refresh: vi.fn(),
  status: {
    path: "D:\\repo",
    branch: "main",
    head: "abc1234",
    detached: false,
    upstream: "origin/main",
    ahead: 1,
    behind: 0,
    operation: null,
    remotes: [{ name: "origin", url: "git@github.com:user/repo.git" }],
    branches: ["main", "feat/git"],
    tags: ["v0.3.0"],
    dirty: true,
    changes: [
      {
        path: "src/a.ts",
        code: " M",
        untracked: false,
        staged: false,
        unstaged: true,
        additions: 2,
        deletions: 0,
        worktree_additions: 2,
        worktree_deletions: 0,
      },
      {
        path: "src/b.ts",
        code: "M ",
        untracked: false,
        staged: true,
        unstaged: false,
        additions: 5,
        deletions: 1,
        staged_additions: 5,
        staged_deletions: 1,
      },
      {
        path: "new.txt",
        code: "??",
        untracked: true,
        staged: false,
        unstaged: false,
        additions: null,
        deletions: null,
      },
      {
        path: "conflict.txt",
        code: "UU",
        untracked: false,
        staged: false,
        unstaged: false,
        conflict: true,
        additions: 1,
        deletions: 1,
      },
    ],
    conflicts: ["conflict.txt"],
    commits: [
      { sha: "abc1234", author: "T", when: "刚刚", subject: "init", parents: [], refs: ["HEAD -> main"] },
    ],
    worktrees: [],
    generated_at: "2026-12-01T00:00:00Z",
  },
  diff: {
    file: "src/a.ts",
    mode: "worktree",
    diff: "@@ -1 +1 @@\n-old\n+new\n",
    truncated: false,
    generated_at: "2026-12-01T00:00:00Z",
  },
}));

vi.mock("../../lib/git", () => ({
  useGitStatus: () => ({ data: mocks.status, loading: false, error: null, refresh: mocks.refresh }),
  useGitDiff: () => ({ data: mocks.diff, loading: false, error: null }),
  useGitLog: () => ({
    data: {
      path: "D:\\repo",
      branch: "main",
      commits: [
        {
          sha: "abc1234def",
          short: "abc1234",
          parents: [],
          author: "T",
          iso: "2026-12-01T00:00:00Z",
          relative: "刚刚",
          refs: ["HEAD -> main"],
          subject: "init",
        },
      ],
      generated_at: "2026-12-01T00:00:00Z",
    },
    loading: false,
    error: null,
    refresh: mocks.refresh,
  }),
  useCommitDetail: () => ({
    data: {
      path: "D:\\repo",
      sha: "abc1234def",
      short: "abc1234",
      parents: [],
      author: "T",
      email: "t@example.com",
      iso: "2026-12-01T00:00:00Z",
      relative: "刚刚",
      refs: ["HEAD -> main"],
      subject: "init",
      body: "",
      is_merge: false,
      files: [
        { path: "src/b.ts", orig_path: null, status: "M", binary: false, additions: 5, deletions: 1 },
        { path: "new.txt", orig_path: null, status: "A", binary: false, additions: 3, deletions: 0 },
      ],
      total_additions: 8,
      total_deletions: 1,
      generated_at: "2026-12-01T00:00:00Z",
    },
    loading: false,
    error: null,
  }),
  useCommitFileDiff: () => ({
    data: {
      file: "src/b.ts",
      sha: "abc1234def",
      diff: "@@ -1 +1 @@\n-old line\n+new line\n",
      truncated: false,
      generated_at: "2026-12-01T00:00:00Z",
    },
    loading: false,
    error: null,
  }),
  runGitAction: mocks.runGitAction,
}));

const project = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  stats: null,
  error: null,
  tasks: [],
} as unknown as ProjectEntry;

describe("GitPanel", () => {
  beforeEach(() => {
    mocks.runGitAction.mockReset();
    mocks.refresh.mockReset();
    mocks.runGitAction.mockResolvedValue({
      action: "stage",
      output: { argv: ["git", "add"], stdout: "", stderr: "" },
      status: mocks.status,
      generated_at: "2026-12-01T00:00:00Z",
    });
  });

  it("按已暂存 / 更改 / 未跟踪 / 冲突分组并展示图形", () => {
    render(<GitPanel project={project} target={"D:\\repo"} />);
    expect(screen.getByText("已暂存的更改")).toBeTruthy();
    expect(screen.getByText("更改")).toBeTruthy();
    expect(screen.getByText("未跟踪")).toBeTruthy();
    expect(screen.getByText("冲突")).toBeTruthy();
    expect(screen.getByText("init")).toBeTruthy();
    expect(screen.getAllByText("main").length).toBeGreaterThan(0);
  });

  it("文件行可以暂存，提交框可以提交", async () => {
    render(<GitPanel project={project} target={"D:\\repo"} />);
    fireEvent.click(screen.getAllByLabelText("暂存")[0]);
    await waitFor(() => {
      expect(mocks.runGitAction).toHaveBeenCalledWith(
        project,
        "D:\\repo",
        "stage",
        { paths: ["src/a.ts"] },
      );
    });

    fireEvent.change(screen.getByLabelText("提交信息"), {
      target: { value: "feat: 接入 Git 面板" },
    });
    fireEvent.click(screen.getByLabelText("提交变更"));
    await waitFor(() => {
      expect(mocks.runGitAction).toHaveBeenCalledWith(
        project,
        "D:\\repo",
        "commit",
        { message: "feat: 接入 Git 面板", amend: false, stage_all: false },
      );
    });
  });

  it("分支菜单可以打开 Git 输出", () => {
    render(<GitPanel project={project} target={"D:\\repo"} />);
    fireEvent.click(screen.getByLabelText("更多分支操作"));
    fireEvent.click(screen.getByText("显示 Git 输出"));
    expect(screen.getByRole("dialog", { name: "Git 输出" })).toBeTruthy();
  });

  it("图形页展示提交文件清单，点文件展开提交内 diff", () => {
    render(<GitPanel project={project} target={"D:\\repo"} />);
    fireEvent.click(screen.getByText("展开"));
    expect(screen.getByText("更改的文件")).toBeTruthy();
    // b.ts 同时出现在面板分组和提交详情里，取最后渲染的图形页那一行
    const rows = screen.getAllByText("b.ts");
    expect(rows.length).toBeGreaterThan(1);
    expect(screen.getAllByText("new.txt").length).toBeGreaterThan(1);

    fireEvent.click(rows[rows.length - 1]);
    expect(screen.getByText("-old line")).toBeTruthy();
    expect(screen.getByText("+new line")).toBeTruthy();
  });
});

