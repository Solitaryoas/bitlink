import type { ButtonHTMLAttributes } from "react";

import { cn } from "../../lib/utils";

const variants = {
  /* 实心主按钮：Claude 卡 accent 填充，全站 accent 的主要落点之一 */
  primary:
    "bg-[color:var(--color-accent-strong)] text-[color:var(--color-accent-ink)] hover:bg-[color:var(--color-accent-strong-hover)] shadow-[0_1px_2px_rgba(20,20,19,0.08)]",
  /* 次按钮：hover 底板 + 1px 描边，圆角 8px */
  default:
    "border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] text-[color:var(--color-ink)] hover:bg-[color:var(--color-hover)]",
  /* 纯文字：只染色与 hover 洗色 */
  ghost:
    "text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)] hover:bg-[color:var(--color-hover)]",
  /* 危险：打回 / 取消 */
  danger:
    "border border-[color:var(--color-edge)] bg-transparent text-[color:#e40014] hover:bg-[color:color-mix(in_srgb,#e40014_10%,transparent)] dark:text-[#ff6568]",
} as const;

export function Button({
  variant = "default",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants }) {
  return (
    <button
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-focus-ring)]",
        "disabled:pointer-events-none disabled:opacity-50",
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}
