import type { HTMLAttributes } from "react";

import { cn } from "../../lib/utils";

const tones = {
  neutral:
    "bg-black/5 text-[color:var(--color-muted)] ring-black/10 dark:bg-white/5 dark:ring-white/10",
  accent:
    "bg-[color:var(--color-accent)]/10 text-[color:var(--color-accent)] ring-[color:var(--color-accent)]/30 dark:bg-[color:var(--color-accent)]/15 dark:text-[#9bb6ff]",
  green: "bg-emerald-500/10 text-emerald-600 ring-emerald-500/30 dark:text-emerald-300",
  red: "bg-rose-500/10 text-rose-600 ring-rose-500/30 dark:text-rose-300",
  amber: "bg-amber-500/10 text-amber-600 ring-amber-500/30 dark:text-amber-300",
  violet: "bg-violet-500/10 text-violet-600 ring-violet-500/30 dark:text-violet-300",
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
        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset tabular-nums",
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
