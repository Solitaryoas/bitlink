import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

import { cn } from "../../lib/utils";

function Overlay({ children }: { children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/30 px-4 backdrop-blur-[1px]">
      {children}
    </div>
  );
}

export function PromptDialog({
  title,
  label,
  placeholder,
  defaultValue = "",
  submitLabel = "确定",
  onSubmit,
  onClose,
}: {
  title: string;
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  submitLabel?: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const submit = () => {
    const text = value.trim();
    if (!text) return;
    onSubmit(text);
    onClose();
  };

  return (
    <Overlay>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-[380px] rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-4 shadow-[0_20px_50px_rgba(20,20,19,0.22)]"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h3 className="text-[13px] font-semibold text-[color:var(--color-ink)]">{title}</h3>
        {label && <p className="mt-1 text-[11px] text-[color:var(--color-faint)]">{label}</p>}
        <input
          ref={inputRef}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          placeholder={placeholder}
          className="mt-3 h-8 w-full rounded-[6px] border border-[color:var(--color-edge-2)] bg-[color:var(--color-surface)] px-2 font-mono text-[12px] text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)] focus:border-[color:var(--color-accent)]"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-7 rounded-[6px] border border-[color:var(--color-edge-2)] px-3 text-[11px] text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!value.trim()}
            className="h-7 rounded-[6px] bg-[color:var(--color-accent-strong)] px-3 text-[11px] font-semibold text-[color:var(--color-accent-ink)] hover:bg-[color:var(--color-accent-hover)] disabled:opacity-50"
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </Overlay>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = "确认",
  danger = false,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  return (
    <Overlay>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-[380px] rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-4 shadow-[0_20px_50px_rgba(20,20,19,0.22)]"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h3 className="text-[13px] font-semibold text-[color:var(--color-ink)]">{title}</h3>
        <p className="mt-1.5 whitespace-pre-wrap text-[11.5px] leading-5 text-[color:var(--color-muted)]">
          {message}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-7 rounded-[6px] border border-[color:var(--color-edge-2)] px-3 text-[11px] text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
            className={cn(
              "h-7 rounded-[6px] px-3 text-[11px] font-semibold text-white",
              danger
                ? "bg-rose-600 hover:bg-rose-500"
                : "bg-[color:var(--color-accent-strong)] hover:bg-[color:var(--color-accent-hover)]",
            )}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Overlay>
  );
}

export function OutputDialog({
  title,
  output,
  error,
  onClose,
}: {
  title: string;
  output: { argv: string[]; stdout: string; stderr: string } | null;
  error?: string | null;
  onClose: () => void;
}) {
  const body = output
    ? [output.stdout, output.stderr].filter(Boolean).join("\n") || "（没有输出）"
    : error || "（没有输出）";
  return (
    <Overlay>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[70vh] w-full max-w-[620px] flex-col rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-3 shadow-[0_20px_50px_rgba(20,20,19,0.22)]"
      >
        <div className="flex items-center gap-2">
          <h3 className="text-[13px] font-semibold text-[color:var(--color-ink)]">{title}</h3>
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-[color:var(--color-faint)]">
            {output?.argv.join(" ")}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="grid size-6 place-items-center rounded-[4px] text-[color:var(--color-faint)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
          >
            <X className="size-3.5" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
        <pre className="mt-2 min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-code-bg)] p-3 font-mono text-[11px] leading-5 text-[color:var(--color-ink)]">
          {body}
        </pre>
      </div>
    </Overlay>
  );
}
