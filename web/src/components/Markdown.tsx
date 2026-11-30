import { memo, type ReactNode } from "react";

import { CopyButton } from "./ui/copy-button";

/**
 * 对话所需的轻量 Markdown：标题、段落、引用、列表（含嵌套）、表格、分隔线、
 * 围栏代码（允许缩进）、行内代码、粗体、删除线和 http(s) 链接。
 * 所有内容都经 React 文本节点渲染，不解析 HTML，也不接受 javascript: 链接。
 */
type Align = "left" | "center" | "right";

interface ListItem {
  text: string;
  children: ListItem[];
}

type Block =
  | { kind: "paragraph"; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; language: string; text: string }
  | { kind: "list"; ordered: boolean; items: ListItem[] }
  | { kind: "quote"; text: string }
  | { kind: "table"; header: string[]; align: Align[]; rows: string[][] }
  | { kind: "hr" };

const INLINE_PATTERN = /(\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;
const LIST_ITEM = /^(\s*)([-+*]|\d+[.)])\s+(.+)$/;
const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;

const HEADING_CLASS: Record<number, string> = {
  1: "text-[20px] font-semibold leading-7",
  2: "text-[17px] font-semibold leading-6",
  3: "text-[15px] font-semibold leading-6",
  4: "text-[14px] font-semibold leading-6",
  5: "text-[14px] font-medium leading-6",
  6: "text-[13px] font-medium leading-6 text-[color:var(--color-muted)]",
};

function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor) nodes.push(text.slice(cursor, index));
    const token = match[0];
    if (token.startsWith("**")) {
      nodes.push(<strong className="font-semibold" key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("~~")) {
      nodes.push(<del key={key++}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith("`")) {
      nodes.push(<code className="bl-inline-code" key={key++}>{token.slice(1, -1)}</code>);
    } else {
      const label = token.slice(1, token.indexOf("]("));
      const href = token.slice(token.indexOf("](") + 2, -1);
      nodes.push(
        <a
          key={key++}
          href={href}
          target="_blank"
          rel="noreferrer"
          className="text-[color:var(--color-link)] underline decoration-current/40 underline-offset-[3px] hover:decoration-current"
        >
          {label}
        </a>,
      );
    }
    cursor = index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

/** 单行换行按 Markdown 的软换行处理：中文之间不插空格，西文之间保留一个空格。 */
function joinSoftLines(lines: string[]): string {
  let out = "";
  for (const raw of lines) {
    const text = raw.trim();
    if (!text) continue;
    if (!out) {
      out = text;
      continue;
    }
    const previous = out[out.length - 1];
    const next = text[0];
    out += CJK.test(previous) || CJK.test(next) ? text : ` ${text}`;
  }
  return out;
}

function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function isTableStart(lines: string[], index: number): boolean {
  return lines[index].includes("|") && index + 1 < lines.length && isTableSeparator(lines[index + 1]);
}

function cellAlign(cell: string): Align {
  const text = cell.trim();
  if (text.startsWith(":") && text.endsWith(":")) return "center";
  if (text.endsWith(":")) return "right";
  return "left";
}

function alignClass(align: Align): string {
  if (align === "center") return "text-center";
  if (align === "right") return "text-right";
  return "text-left";
}

function renderList(items: ListItem[], ordered: boolean, keyPrefix: string): ReactNode {
  const List = ordered ? "ol" : "ul";
  return (
    <List key={keyPrefix}>
      {items.map((item, index) => {
        const key = `${keyPrefix}-${index}`;
        return (
          <li key={key}>
            {inline(item.text)}
            {item.children.length > 0 && renderList(item.children, ordered, key)}
          </li>
        );
      })}
    </List>
  );
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    // 围栏允许缩进：模型在列表里写代码时经常把 ``` 一起缩进 2-4 格。
    const fence = line.match(/^\s*```\s*([^\s`]*)\s*$/);
    if (fence) {
      const indent = line.match(/^\s*/)?.[0] ?? "";
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        const codeLine = lines[index];
        code.push(codeLine.startsWith(indent) ? codeLine.slice(indent.length) : codeLine);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ kind: "code", language: fence[1], text: code.join("\n") });
      continue;
    }

    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      index += 1;
      continue;
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ kind: "hr" });
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = splitRow(line);
      const align = splitRow(lines[index + 1]).map(cellAlign);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
        rows.push(splitRow(lines[index]));
        index += 1;
      }
      blocks.push({ kind: "table", header, align, rows });
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      blocks.push({ kind: "quote", text: joinSoftLines(quote) });
      continue;
    }

    const list = line.match(LIST_ITEM);
    if (list) {
      const ordered = Boolean(list[2].match(/^\d/));
      const root: ListItem[] = [];
      const stack: { indent: number; item: ListItem }[] = [];
      while (index < lines.length) {
        const item = lines[index].match(LIST_ITEM);
        if (!item) break;
        if (Boolean(item[2].match(/^\d/)) !== ordered) break;
        const indent = item[1].replace(/\t/g, "  ").length;
        const node: ListItem = { text: item[3], children: [] };
        while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
        if (stack.length === 0) root.push(node);
        else stack[stack.length - 1].item.children.push(node);
        stack.push({ indent, item: node });
        index += 1;
      }
      blocks.push({ kind: "list", ordered, items: root });
      continue;
    }

    const text = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index];
      if (!next.trim()) break;
      if (/^\s*```/.test(next)) break;
      if (/^\s*#{1,6}\s+/.test(next)) break;
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(next)) break;
      if (/^\s*>/.test(next)) break;
      if (LIST_ITEM.test(next)) break;
      if (isTableStart(lines, index)) break;
      text.push(next);
      index += 1;
    }
    blocks.push({ kind: "paragraph", text: joinSoftLines(text) });
  }
  return blocks;
}

// memo：流式批处理提交时只有文本变化的那条消息会重新解析 Markdown
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="space-y-3 break-words [&_li]:pl-1 [&_ol]:list-decimal [&_ol]:space-y-1 [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-6">
      {parseBlocks(text).map((block, index) => {
        if (block.kind === "code") {
          return (
            <div key={index} className="relative">
              <pre className="bl-code p-3 pr-16" data-language={block.language || undefined}>
                <code>{block.text}</code>
              </pre>
              <CopyButton
                text={block.text}
                label="复制"
                className="absolute right-2 top-2 shadow-[0_1px_2px_rgba(20,20,19,0.06)]"
              />
            </div>
          );
        }
        if (block.kind === "heading") {
          const Tag = `h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
          return (
            <Tag key={index} className={HEADING_CLASS[block.level] ?? HEADING_CLASS[6]}>
              {inline(block.text)}
            </Tag>
          );
        }
        if (block.kind === "list") {
          return renderList(block.items, block.ordered, `list-${index}`);
        }
        if (block.kind === "quote") {
          return (
            <blockquote
              key={index}
              className="border-l-2 border-[color:var(--color-edge-2)] pl-3 text-[color:var(--color-muted)]"
            >
              {inline(block.text)}
            </blockquote>
          );
        }
        if (block.kind === "table") {
          return (
            <div key={index} className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr>
                    {block.header.map((cell, cellIndex) => (
                      <th
                        key={cellIndex}
                        className={`border-b border-[color:var(--color-edge)] px-2 py-1.5 font-medium text-[color:var(--color-ink)] ${alignClass(block.align[cellIndex] ?? "left")}`}
                      >
                        {inline(cell)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-b border-[color:var(--color-edge)]/60 last:border-b-0">
                      {block.header.map((_, cellIndex) => (
                        <td
                          key={cellIndex}
                          className={`px-2 py-1.5 align-top text-[color:var(--color-ink)] ${alignClass(block.align[cellIndex] ?? "left")}`}
                        >
                          {inline(row[cellIndex] ?? "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.kind === "hr") {
          return <hr key={index} className="border-0 border-t border-[color:var(--color-edge)]" />;
        }
        return (
          <p key={index} className="whitespace-normal">
            {inline(block.text)}
          </p>
        );
      })}
    </div>
  );
});
