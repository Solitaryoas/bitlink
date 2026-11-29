import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectEntry, Task } from "../lib/api";
import { ActionBar } from "./ActionBar";

const project = {
  path: "D:\\repo",
  name: "repo",
  data_dir: "C:\\data\\abc",
  tasks: [],
  stats: null,
  error: null,
} as ProjectEntry;

function task(status: string): Task {
  return { id: "t1", title: "卡", status } as Task;
}

const onChanged = vi.fn();

function respondOnce(status: number, payload: unknown) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  });
}

beforeEach(() => {
  onChanged.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ActionBar", () => {
  it("复审中的卡给出四个动作", () => {
    vi.stubGlobal("fetch", respondOnce(200, { result: {} }));
    render(<ActionBar project={project} task={task("review")} onChanged={onChanged} />);
    for (const label of ["通过", "打回", "重试", "取消"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it("已完成的卡没有动作可做，说清楚而不是给灰按钮", () => {
    vi.stubGlobal("fetch", respondOnce(200, { result: {} }));
    render(<ActionBar project={project} task={task("done")} onChanged={onChanged} />);
    expect(screen.queryByText("通过")).toBeNull();
    expect(screen.getByText("这个状态没有可执行的人工动作")).toBeTruthy();
  });

  it("待派发的卡只能取消，不能通过", () => {
    vi.stubGlobal("fetch", respondOnce(200, { result: {} }));
    render(<ActionBar project={project} task={task("ready")} onChanged={onChanged} />);
    expect(screen.queryByText("通过")).toBeNull();
    expect(screen.getByText("取消")).toBeTruthy();
  });

  it("打回必须填原因：确认按钮先禁用，填了才能提交", async () => {
    const fetchMock = respondOnce(200, { result: {} });
    vi.stubGlobal("fetch", fetchMock);
    render(<ActionBar project={project} task={task("review")} onChanged={onChanged} />);

    fireEvent.click(screen.getByText("打回"));
    const confirm = screen.getByText("确认打回") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText(/打回原因/), {
      target: { value: "验收标准没达成" },
    });
    expect(confirm.disabled).toBe(false);

    fireEvent.click(confirm);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.action).toBe("reject");
    expect(body.reason).toBe("验收标准没达成");
    expect(body.project).toBe(project.data_dir);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("取消要点两次，第一次不发请求", async () => {
    const fetchMock = respondOnce(200, { result: {} });
    vi.stubGlobal("fetch", fetchMock);
    render(<ActionBar project={project} task={task("ready")} onChanged={onChanged} />);

    fireEvent.click(screen.getByText("取消"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText("确认取消？")).toBeTruthy();

    fireEvent.click(screen.getByText("确认取消？"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("服务端拒绝时把 detail 原样显示，不当成功", async () => {
    vi.stubGlobal(
      "fetch",
      respondOnce(409, { error: "state.not_allowed", detail: "任务当前状态为 cancelled，不允许 approve" }),
    );
    render(<ActionBar project={project} task={task("review")} onChanged={onChanged} />);

    fireEvent.click(screen.getByText("通过"));
    await waitFor(() =>
      expect(screen.getByText("任务当前状态为 cancelled，不允许 approve")).toBeTruthy(),
    );
    expect(onChanged).not.toHaveBeenCalled();
  });
});
