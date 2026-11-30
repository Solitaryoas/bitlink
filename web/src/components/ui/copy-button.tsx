import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";

/** 复制文本：优先 Clipboard API，旧环境退回 textarea + execCommand。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * 小号复制按钮：代码块、工具输出和助手回复共用。
 * 点击后短暂显示「已复制」，不弹提示、不打断阅读。
 */
export function CopyButton({
  text,
  label = "复制",
  className,
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "done" | "error">("idle");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const onCopy = async () => {
    const ok = await copyText(text);
    setState(ok ? "done" : "error");
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setState("idle"), 1600);
  };

  return (
    <button
      type="button"
      onClick={() => void onCopy()}
      aria-label={state === "done" ? "已复制" : state === "error" ? "复制失败" : label}
      className={cn(
        "inline-flex h-6 items-center rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 text-[12px] text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
        state === "error" && "text-rose-600 dark:text-rose-300",
        className,
      )}
    >
      {state === "done" ? "已复制" : state === "error" ? "复制失败" : label}
    </button>
  );
}
