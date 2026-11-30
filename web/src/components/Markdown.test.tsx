import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Markdown } from "./Markdown";

describe("Markdown", () => {
  it("把围栏代码渲染为代码块，不显示反引号围栏", () => {
    const { container } = render(<Markdown text={"```python\nprint('ok')\n```"} />);
    expect(container.querySelector("pre[data-language='python']")?.textContent).toBe("print('ok')");
    expect(screen.queryByText(/```/)).toBeNull();
  });

  it("围栏代码带复制按钮", () => {
    render(<Markdown text={"```ts\nconst answer = 42\n```"} />);
    expect(screen.getByRole("button", { name: "复制" })).toBeTruthy();
  });

  it("支持无序与有序列表", () => {
    const { container } = render(<Markdown text={"- 甲\n- 乙\n\n1. 第一\n2. 第二"} />);
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelectorAll("ol li")).toHaveLength(2);
  });

  it("把标题渲染为标题节点，不显示井号原文", () => {
    const { container } = render(<Markdown text={"## 已验证可行的两条路"} />);
    expect(container.querySelector("h2")?.textContent).toBe("已验证可行的两条路");
    expect(screen.queryByText(/##/)).toBeNull();
  });

  it("缩进的围栏代码同样渲染为代码块", () => {
    const { container } = render(
      <Markdown text={"   ```powershell\n$env:BITLINK_HOME = \".bitlink\"\n   ```"} />,
    );
    expect(container.querySelector("pre[data-language='powershell']")?.textContent).toBe(
      "$env:BITLINK_HOME = \".bitlink\"",
    );
    expect(screen.queryByText(/```/)).toBeNull();
  });

  it("支持表格与对齐标记", () => {
    const { container } = render(
      <Markdown text={"| 名称 | 数量 |\n| :--- | ---: |\n| 甲 | 1 |\n| 乙 | 2 |"} />,
    );
    expect(container.querySelectorAll("table th")).toHaveLength(2);
    expect(container.querySelectorAll("table tbody td")).toHaveLength(4);
    expect(screen.queryByText(/\|/)).toBeNull();
  });

  it("保留嵌套列表层级", () => {
    const { container } = render(<Markdown text={"- 甲\n  - 甲一\n- 乙"} />);
    const outer = container.querySelector("div > ul");
    expect(outer?.children).toHaveLength(2);
    expect(container.querySelectorAll("ul ul li")).toHaveLength(1);
  });

  it("段落软换行不产生强制换行", () => {
    const { container } = render(<Markdown text={"第一行\n第二行"} />);
    expect(container.querySelector("p")?.textContent).toBe("第一行第二行");
    expect(container.querySelector("br")).toBeNull();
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
