import type { ButtonHTMLAttributes } from "react";

import { cn } from "../../lib/utils";

const variants = {
  default:
    "bg-black/5 text-[color:var(--color-ink)] hover:bg-black/10 dark:bg-white/8 dark:hover:bg-white/12",
  ghost:
    "text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)] hover:bg-black/5 dark:hover:bg-white/5",
  primary:
    "bg-[color:var(--color-accent)] text-[color:var(--color-accent-ink)] hover:brightness-110",
} as const;

export function Button({
  variant = "default",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants }) {
  return (
    <button
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-accent)]",
        "disabled:pointer-events-none disabled:opacity-50",
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}
