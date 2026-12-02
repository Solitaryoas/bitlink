import type { HTMLAttributes } from "react";

import { cn } from "../../lib/utils";

/*
 * 状态徽章：pill（999px）+ 12px，颜色走语义令牌而不是 Tailwind 调色板，
 * 深浅模式由令牌自动切换，不再需要 dark: 分支。
 * tone 的键保持旧代码用过的六个值。
 */
const tones = {
  neutral:
    "bg-[color:var(--color-hover)] text-[color:var(--color-muted)] ring-[color:var(--color-edge)]",
  accent:
    "bg-[color:var(--color-accent-tint)] text-[color:var(--color-accent-deep)] ring-transparent",
  green:
    "bg-[color:var(--color-success-tint)] text-[color:var(--color-success)] ring-transparent",
  red: "bg-[color:var(--color-danger-tint)] text-[color:var(--color-danger)] ring-transparent",
  amber:
    "bg-[color:var(--color-warning-tint)] text-[color:var(--color-warning)] ring-transparent",
  violet:
    "bg-[color:var(--color-info-tint)] text-[color:var(--color-info)] ring-transparent",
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
        // shrink-0 + nowrap：窄屏下同一行有可截断标题时，徽章不能被压成竖排两行
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-meta font-medium ring-1 ring-inset tabular-nums",
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
