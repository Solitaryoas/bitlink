import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../lib/api";
import { ReposPage } from "./ReposPage";

function project(overrides: Partial<ProjectEntry> = {}): ProjectEntry {
  return {
    path: "D:\\DevRepository\\BitLink",
    name: "BitLink",
    data_dir: "C:\\data\\bitlink",
    stats: null,
    error: null,
    tasks: [
      {
        id: "t1",
        title: "补顶部栏",
        status: "running",
        attempt_count: 1,
        max_attempts: 3,
        worktree_path: "C:\\data\\bitlink\\worktrees\\t1",
        branch: "bitlink/topbar",
      },
      {
        id: "t2",
        title: "还没开工",
        status: "ready",
        attempt_count: 0,
        max_attempts: 3,
      },
    ],
    ...overrides,
  };
}

describe("ReposPage", () => {
  it("没有仓库时给出初始化提示", () => {
    render(<ReposPage projects={[]} activePath={null} onSelect={vi.fn()} />);
    expect(screen.getByText(/bitlink init/)).toBeTruthy();
  });

  it("列出仓库信息，选中后展示 worktree", () => {
    const onSelect = vi.fn();
    render(<ReposPage projects={[project()]} activePath={"D:\\DevRepository\\BitLink"} onSelect={onSelect} />);
    expect(screen.getByText("BitLink")).toBeTruthy();
    expect(screen.getAllByText("D:\\DevRepository\\BitLink").length).toBeGreaterThan(0);
    expect(screen.getByText("补顶部栏")).toBeTruthy();
    expect(screen.getByText("bitlink/topbar")).toBeTruthy();
    expect(screen.queryByText("还没开工")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("点击仓库卡片会把选择交给上层", () => {
    const onSelect = vi.fn();
    render(<ReposPage projects={[project()]} activePath={null} onSelect={onSelect} />);
    fireEvent.click(screen.getByText("BitLink"));
    expect(onSelect).toHaveBeenCalledWith("D:\\DevRepository\\BitLink");
  });
});
