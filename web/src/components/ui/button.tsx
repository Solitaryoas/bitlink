import type { ButtonHTMLAttributes } from "react";

import { cn } from "../../lib/utils";

/*
 * 按钮阶梯对齐 CDS：控件高 32px、圆角 8px、13px 字号。
 * primary 是陶土橙唯一的大面积落点，其余变体只用表面与描边。
 */
const variants = {
  primary:
    "bg-[color:var(--color-accent-strong)] text-[color:var(--color-accent-ink)] shadow-sm hover:bg-[color:var(--color-accent-strong-hover)]",
  default:
    "border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] text-[color:var(--color-ink)] hover:bg-[color:var(--color-hover)] hover:border-[color:var(--color-edge-2)]",
  ghost:
    "text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)] hover:bg-[color:var(--color-hover)]",
  danger:
    "border border-[color:var(--color-edge)] bg-transparent text-[color:var(--color-danger)] hover:bg-[color:var(--color-danger-tint)]",
} as const;

export function Button({
  variant = "default",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants }) {
  return (
    <button
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-ui font-medium transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-focus-ring)]",
        "disabled:pointer-events-none disabled:opacity-50",
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}
