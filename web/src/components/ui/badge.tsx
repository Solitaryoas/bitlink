import type { HTMLAttributes } from "react";

import { cn } from "../../lib/utils";

/*
 * 状态徽章：圆角 9999（pill），4px 节奏，颜色取 DeepSeek 卡的状态语义色。
 * 语义与旧代码保持一致（neutral/accent/green/red/amber/violet）。
 */
const tones = {
  neutral:
    "bg-[color:var(--color-hover)] text-[color:var(--color-muted)] ring-[color:var(--color-edge)]",
  accent:
    "bg-[color:var(--color-accent-tint)] text-[color:var(--color-accent)] ring-transparent dark:bg-[color:color-mix(in_srgb,var(--color-accent)_20%,transparent)] dark:text-[#9bb6ff]",
  green:
    "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300",
  red: "bg-rose-500/10 text-rose-600 ring-rose-500/25 dark:text-rose-300",
  amber:
    "bg-amber-500/12 text-amber-700 ring-amber-500/25 dark:text-amber-300",
  violet:
    "bg-violet-500/10 text-violet-600 ring-violet-500/25 dark:text-violet-300",
} as const;

export type Tone = keyof typeof tones;

export function Badge({
  tone = "neutral",
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset tabular-nums",
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
