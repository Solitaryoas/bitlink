import { useMemo } from "react";

import { cn } from "../../lib/utils";

type DiffKind = "hunk" | "add" | "del" | "context" | "meta" | "blank";

interface DiffRow {
  kind: DiffKind;
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** 从 hunk 头推导双列行号，仅用于行号沟槽展示。 */
function parseDiff(diff: string): DiffRow[] {
  let oldNo = 0;
  let newNo = 0;
  return diff.split("\n").map((text) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      return { kind: "hunk", text };
    }
    if (!text) return { kind: "blank", text };
    if (text.startsWith("+++") || text.startsWith("---") || text.startsWith("\\")) {
      return { kind: "meta", text };
    }
    if (text.startsWith("+")) {
      const row = { kind: "add" as const, text, newNo };
      newNo += 1;
      return row;
    }
    if (text.startsWith("-")) {
      const row = { kind: "del" as const, text, oldNo };
      oldNo += 1;
      return row;
    }
    const row = { kind: "context" as const, text, oldNo, newNo };
    oldNo += 1;
    newNo += 1;
    return row;
  });
}

function lineTone(kind: DiffKind) {
  if (kind === "hunk") return "text-[color:var(--color-accent-deep)]";
  if (kind === "add") return "text-[color:var(--color-success)]";
  if (kind === "del") return "text-[color:var(--color-danger)]";
  if (kind === "meta") return "text-[color:var(--color-faint)]";
  return "text-[color:var(--color-muted)]";
}

/** 统一的 patch 渲染：新增 / 删除行用 success、danger 底色，行号走弱化灰。 */
export function DiffText({
  diff,
  maxHeight = 320,
  className,
}: {
  diff: string;
  maxHeight?: number;
  className?: string;
}) {
  const rows = useMemo(() => parseDiff(diff), [diff]);
  return (
    <pre
      className={cn("bl-code overflow-auto whitespace-pre", className)}
      style={{ maxHeight }}
    >
      {rows.map((row, index) => (
        <div
          key={index}
          className={cn(
            "flex min-w-max items-start",
            row.kind === "add" && "bg-[color:var(--color-success-tint)]",
            row.kind === "del" && "bg-[color:var(--color-danger-tint)]",
          )}
        >
          <span className="sticky left-0 z-[1] w-8 shrink-0 select-none bg-[color:var(--color-code-bg)] pr-1.5 text-right font-mono text-micro tabular-nums text-[color:var(--color-faint)]">
            {row.kind === "context" || row.kind === "del" ? row.oldNo : ""}
          </span>
          <span className="sticky left-8 z-[1] w-8 shrink-0 select-none border-r border-[color:var(--color-edge)] bg-[color:var(--color-code-bg)] pr-1.5 text-right font-mono text-micro tabular-nums text-[color:var(--color-faint)]">
            {row.kind === "context" || row.kind === "add" ? row.newNo : ""}
          </span>
          <span className={cn("min-w-0 flex-1 whitespace-pre px-2 text-meta", lineTone(row.kind))}>
            {row.text || " "}
          </span>
        </div>
      ))}
    </pre>
  );
}
