import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry } from "../lib/api";
import { Sidebar } from "./Sidebar";
import { loadConversations, saveConversations } from "./conversations";

const project: ProjectEntry = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\repo",
  stats: null,
  error: null,
  tasks: [],
};

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
});

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  return render(
    <Sidebar
      projects={[project]}
      activePath={project.path}
      onSelect={vi.fn()}
      onAddHint={vi.fn()}
      expandedPath={project.path}
      onToggleExpand={vi.fn()}
      activeConvId=""
      onSelectConversation={vi.fn()}
      onConversationsChange={vi.fn()}
      {...overrides}
    />,
  );
}

describe("Sidebar 项目文件夹", () => {
  it("未展开时不显示会话", () => {
    renderSidebar({ expandedPath: null });
    expect(screen.queryByTestId("conv-list")).toBeNull();
  });

  it("项目行用 aria-expanded 表示开合", () => {
    renderSidebar();
    const folder = screen.getByTitle(project.path);
    expect(folder.getAttribute("aria-expanded")).toBe("true");
  });
});

describe("Sidebar 指挥会话工作区", () => {
  it("默认会话排最前，其余按最近使用倒序", () => {
    saveConversations(
      project,
      [
        { id: "", title: "默认会话", createdAt: 0, lastUsedAt: 0 },
        { id: "old", title: "旧会话", createdAt: 1, lastUsedAt: 10 },
        { id: "new", title: "新会话", createdAt: 2, lastUsedAt: 99 },
      ],
      "new",
    );
    renderSidebar({ activeConvId: "new" });
    const list = screen.getByTestId("conv-list");
    const titles = Array.from(list.querySelectorAll("button")).map((b) => b.textContent ?? "");
    // 默认会话在最前，即使它的 lastUsedAt 最小
    expect(titles[0]).toContain("默认会话");
    const defIdx = titles.findIndex((t) => t.includes("默认会话"));
    const newIdx = titles.findIndex((t) => t.includes("新会话"));
    const oldIdx = titles.findIndex((t) => t.includes("旧会话"));
    expect(defIdx).toBeLessThan(newIdx);
    expect(newIdx).toBeLessThan(oldIdx);
  });

  it("当前会话有标记", () => {
    saveConversations(
      project,
      [
        { id: "", title: "默认会话", createdAt: 0, lastUsedAt: 0 },
        { id: "c", title: "会话 C", createdAt: 2, lastUsedAt: 2 },
      ],
      "c",
    );
    renderSidebar({ activeConvId: "c" });
    expect(screen.getAllByLabelText("当前会话").length).toBe(1);
  });

  it("点 ＋ 新建会话会写入并选中", () => {
    const onSelectConversation = vi.fn();
    renderSidebar({ onSelectConversation });
    fireEvent.click(screen.getByLabelText("在 repo 新建会话"));
    expect(onSelectConversation).toHaveBeenCalledTimes(1);
    const [, convId] = onSelectConversation.mock.calls[0];
    expect(convId).not.toBe("");
    const saved = loadConversations(project);
    expect(saved.list.length).toBe(2);
    expect(saved.active).toBe(convId);
  });
});

describe("Sidebar 执行会话工作区", () => {
  it("切到执行会话分类后列出执行会话并可打开任务", () => {
    const onOpenTask = vi.fn();
    renderSidebar({
      onOpenTask,
      execSessions: [
        { taskId: "t1", taskTitle: "修复登录", status: "running", updatedAt: "2026-11-30T10:00:00Z" },
        { taskId: "t2", taskTitle: "补测试", status: "done", updatedAt: "2026-11-30T09:00:00Z" },
      ],
    });
    // 默认是「指挥会话」段，执行会话应不可见
    expect(screen.queryByTestId("exec-list")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /执行会话/ }));
    expect(screen.getByTestId("exec-list")).toBeTruthy();
    expect(screen.getByText("修复登录")).toBeTruthy();
    expect(screen.getByText("补测试")).toBeTruthy();
    fireEvent.click(screen.getByText("修复登录"));
    expect(onOpenTask).toHaveBeenCalledWith(project.path, "t1");
  });

  it("没有执行会话时显示空态", () => {
    renderSidebar({ execSessions: [] });
    fireEvent.click(screen.getByRole("button", { name: /执行会话/ }));
    expect(screen.getByText("暂无执行会话")).toBeTruthy();
  });
});
