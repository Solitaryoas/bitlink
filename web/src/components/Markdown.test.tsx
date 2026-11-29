import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Markdown } from "./Markdown";

describe("Markdown", () => {
  it("把围栏代码渲染为代码块，不显示反引号围栏", () => {
    const { container } = render(<Markdown text={"```python\nprint('ok')\n```"} />);
    expect(container.querySelector("pre[data-language='python']")?.textContent).toBe("print('ok')");
    expect(screen.queryByText(/```/)).toBeNull();
  });

  it("支持无序与有序列表", () => {
    const { container } = render(<Markdown text={"- 甲\n- 乙\n\n1. 第一\n2. 第二"} />);
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelectorAll("ol li")).toHaveLength(2);
  });

  it("支持粗体、行内代码和安全链接", () => {
    const { container } = render(
      <Markdown text={"请看 **结果** 和 `README.md`：[文档](https://example.com/docs)"} />,
    );
    expect(screen.getByText("结果").tagName).toBe("STRONG");
    expect(container.querySelector("code")?.textContent).toBe("README.md");
    expect(screen.getByRole("link", { name: "文档" })).toHaveProperty(
      "href",
      "https://example.com/docs",
    );
  });

  it("HTML 和 javascript 链接只作为文本，不产生可执行节点", () => {
    const { container } = render(
      <Markdown text={"<img src=x onerror=alert(1)> [危险](javascript:alert(1))"} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(screen.getByText(/onerror/)).toBeTruthy();
  });
});
