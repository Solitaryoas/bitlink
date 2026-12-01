import { cn } from "../../lib/utils";

/** 统一的 patch 渲染：新增绿、删除红、hunk 用 accent 深色，表头走弱化灰。 */
export function DiffText({
  diff,
  maxHeight = 320,
  className,
}: {
  diff: string;
  maxHeight?: number;
  className?: string;
}) {
  return (
    <pre
      className={cn(
        "overflow-auto whitespace-pre font-mono text-[10px] leading-4",
        className,
      )}
      style={{ maxHeight }}
    >
      {diff.split("\n").map((line, index) => (
        <div
          key={index}
          className={cn(
            line.startsWith("+++") || line.startsWith("---")
              ? "text-[color:var(--color-faint)]"
              : line.startsWith("+")
                ? "text-emerald-600 dark:text-emerald-400"
                : line.startsWith("-")
                  ? "text-rose-600 dark:text-rose-300"
                  : line.startsWith("@@")
                    ? "text-[color:var(--color-accent-deep)]"
                    : "text-[color:var(--color-muted)]",
          )}
        >
          {line || " "}
        </div>
      ))}
    </pre>
  );
}
