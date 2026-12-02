import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { Select } from "./select";

const options = [
  { value: "a", label: "选项 A" },
  { value: "b", label: "选项 B" },
  { value: "c", label: "选项 C" },
];

describe("Select", () => {
  it("点击触发器展开菜单，选中项写回并关闭", () => {
    const onChange = vi.fn();
    render(<Select ariaLabel="测试选择" value="a" options={options} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "测试选择" }));
    expect(screen.getByRole("listbox", { name: "测试选择" })).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: "选项 B" }));
    expect(onChange).toHaveBeenCalledWith("b");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("键盘上下移动并用 Enter 选中", () => {
    const onChange = vi.fn();
    render(<Select ariaLabel="键盘选择" value="a" options={options} onChange={onChange} />);

    const trigger = screen.getByRole("button", { name: "键盘选择" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const listbox = screen.getByRole("listbox");
    fireEvent.keyDown(listbox, { key: "ArrowDown" });
    fireEvent.keyDown(listbox, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("b");
  });
});
