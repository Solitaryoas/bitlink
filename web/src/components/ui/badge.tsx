import type { HTMLAttributes } from "react";

import { cn } from "../../lib/utils";

const tones = {
  neutral: "bg-white/5 text-[color:var(--color-muted)] ring-white/10",
  accent: "bg-[color:var(--color-accent)]/15 text-[#9bb6ff] ring-[color:var(--color-accent)]/30",
  green: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  red: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  amber: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  violet: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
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
