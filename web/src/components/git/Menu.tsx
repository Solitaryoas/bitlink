import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";

import { motion, useReducedMotion } from "framer-motion";

import { cn } from "../../lib/utils";
import { GitIcon, type GitIconName } from "./icons";

export type MenuEntry =
  | { type: "separator" }
  | {
      type: "item";
      key: string;
      label: string;
      icon?: GitIconName;
      disabled?: boolean;
      danger?: boolean;
      hint?: string;
      children?: MenuEntry[];
      onSelect?: () => void;
    };

export function menuSeparator(): MenuEntry {
  return { type: "separator" };
}

export function menuItem(
  key: string,
  label: string,
  options: Omit<Extract<MenuEntry, { type: "item" }>, "type" | "key" | "label"> = {},
): MenuEntry {
  return { type: "item", key, label, ...options };
}

export interface MenuAnchor {
  x: number;
  y: number;
  items: MenuEntry[];
}

export function menuAnchor(event: ReactMouseEvent, items: MenuEntry[]): MenuAnchor {
  const rect = event.currentTarget.getBoundingClientRect();
  const width = 232;
  const rows = items.reduce(
    (total, item) => total + (item.type === "separator" ? 9 : 32),
    10,
  );
  const height = Math.min(rows, window.innerHeight - 24);
  const x = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
  let y = rect.bottom + 4;
  if (y + height > window.innerHeight - 8) y = Math.max(8, rect.top - height - 4);
  return { x, y, items };
}

function MenuList({
  items,
  onClose,
  initialOpenKey,
}: {
  items: MenuEntry[];
  onClose: () => void;
  initialOpenKey?: string;
}) {
  const [openKey, setOpenKey] = useState<string | null>(initialOpenKey ?? null);
  return (
    <div role="menu" className="p-1">
      {items.map((item, index) => {
        if (item.type === "separator") {
          return <div key={`sep-${index}`} className="mx-1 my-1 h-px bg-[color:var(--color-edge)]" />;
        }
        const active = openKey === item.key;
        return (
          <div key={item.key} className="relative">
            <button
              type="button"
              role="menuitem"
              disabled={item.disabled}
              aria-haspopup={item.children ? "menu" : undefined}
              aria-expanded={item.children ? active : undefined}
              onMouseEnter={() => setOpenKey(item.children ? item.key : null)}
              onClick={() => {
                if (item.children) {
                  setOpenKey(active ? null : item.key);
                  return;
                }
                if (item.disabled) return;
                item.onSelect?.();
                onClose();
              }}
              className={cn(
                "flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-ui transition-colors",
                item.disabled
                  ? "cursor-default text-[color:var(--color-faint)] opacity-55"
                  : item.danger
                    ? "text-[color:var(--color-danger)] hover:bg-[color:var(--color-danger-tint)]"
                    : "text-[color:var(--color-ink)] hover:bg-[color:var(--color-hover)]",
                active && !item.disabled && "bg-[color:var(--color-hover)]",
              )}
            >
              {item.icon && <GitIcon name={item.icon} className="size-3.5 text-[color:var(--color-faint)]" />}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.hint && (
                <span className="shrink-0 font-mono text-micro text-[color:var(--color-faint)]">
                  {item.hint}
                </span>
              )}
              {item.children && <GitIcon name="chevron-right" className="size-3 text-[color:var(--color-faint)]" />}
            </button>

            {item.children && active && (
              <div className="bl-popover absolute right-full top-0 z-10 -mr-1 w-[190px] overflow-hidden rounded-[10px]">
                <MenuList items={item.children} onClose={onClose} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ContextMenu({
  anchor,
  onClose,
}: {
  anchor: MenuAnchor;
  onClose: () => void;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const style = useMemo(
    () => ({ left: anchor.x, top: anchor.y, width: 232 }),
    [anchor.x, anchor.y],
  );
  const reduce = useReducedMotion();

  return createPortal(
    <div className="fixed inset-0 z-[70]" onMouseDown={onClose}>
      <motion.div
        className="bl-popover absolute overflow-hidden rounded-[10px]"
        style={style}
        initial={reduce ? false : { opacity: 0, y: -4, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.12, ease: "easeOut" }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <MenuList items={anchor.items} onClose={onClose} />
      </motion.div>
    </div>,
    document.body,
  );
}
