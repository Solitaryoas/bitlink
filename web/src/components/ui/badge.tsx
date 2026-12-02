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

/*
 * 两档尺寸：md 用于状态文案，sm 用于纯数字计数。
 * 计数徽章必须比同级标题小一档，避免 20px 胶囊压在 12/13px 文字旁边显得突兀。
 */
const sizes = {
  md: "h-5 px-2 text-meta",
  sm: "h-[18px] px-1.5 text-micro",
} as const;

export function Badge({
  tone = "neutral",
  size = "md",
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone; size?: keyof typeof sizes }) {
  return (
    <span
      className={cn(
        // shrink-0 + nowrap：窄屏下同一行有可截断标题时，徽章不能被压成竖排两行
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full font-medium ring-1 ring-inset tabular-nums",
        sizes[size],
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
