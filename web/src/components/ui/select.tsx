import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

import { cn } from "../../lib/utils";

/**
 * CDS 风格下拉菜单：替代原生 <select>，避免各平台系统菜单样式不一致。
 *
 * - 触发器是普通按钮，菜单通过 portal 挂到 body，不会被父级 overflow 裁掉；
 * - 菜单沿用浮层令牌（.bl-popover）：12px 圆角、发丝边、轻阴影；
 * - 选中项右侧打勾，键盘 ↑↓/Enter/Esc 可用。
 */

export interface SelectOption {
  value: string;
  label: string;
  /** 选项前缀图标；触发器会复用当前选中项的图标。 */
  icon?: ReactNode;
  /** 次级说明，显示在标签右侧。 */
  hint?: string;
  disabled?: boolean;
  title?: string;
}

export interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  /** ghost：无边框，适合工具条；outlined：带描边，适合表单/详情页。 */
  variant?: "ghost" | "outlined";
  /** 触发器字号：meta 12px / ui 13px。 */
  size?: "meta" | "ui";
  className?: string;
  menuClassName?: string;
  placeholder?: string;
  /** 触发器最大宽度，防止长标题撑破工具栏。 */
  maxWidth?: number;
  disabled?: boolean;
}

interface MenuPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

export function Select({
  value,
  options,
  onChange,
  ariaLabel,
  variant = "ghost",
  size = "meta",
  className,
  menuClassName,
  placeholder = "请选择",
  maxWidth,
  disabled = false,
}: SelectProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<MenuPosition | null>(null);

  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const selected = options[selectedIndex];

  const measure = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 180), window.innerWidth - 16);
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    // 用选项数量估算菜单高度，决定向上还是向下展开，避免先渲染再跳位。
    const estimated = options.length * 32 + 8;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < Math.min(estimated, 200) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, openUp ? spaceAbove : spaceBelow);
    setPosition({
      top: openUp ? Math.max(8, rect.top - Math.min(estimated, maxHeight) - 4) : rect.bottom + 4,
      left,
      width,
      maxHeight,
    });
  }, [options.length]);

  // 打开时先定位，再把焦点交给菜单，方向键、Enter、Esc 都在菜单内处理。
  useLayoutEffect(() => {
    if (!open) return;
    measure();
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.focus({ preventScroll: true });
  }, [open, position !== null]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onReposition = () => measure();
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onReposition);
    window.addEventListener("scroll", onReposition, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, true);
    };
  }, [open, measure]);

  const openMenu = (index?: number) => {
    if (disabled) return;
    setActive(index ?? selectedIndex);
    setOpen(true);
  };

  const commit = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const move = (delta: number) => {
    if (options.length === 0) return;
    let next = active;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) break;
    }
    setActive(next);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) openMenu();
            else move(event.key === "ArrowDown" ? 1 : -1);
          } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (open) commit(active);
            else openMenu();
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            setOpen(false);
          }
        }}
        style={maxWidth ? { maxWidth } : undefined}
        className={cn(
          "inline-flex items-center gap-1.5 whitespace-nowrap rounded-[8px] outline-none transition-colors",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-focus-ring)]",
          size === "meta" ? "text-meta" : "text-ui",
          variant === "ghost"
            ? "h-7 px-2 text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
            : "h-7 border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 text-[color:var(--color-ink)] hover:bg-[color:var(--color-hover)]",
          open && "bg-[color:var(--color-hover)] text-[color:var(--color-ink)]",
          disabled && "pointer-events-none opacity-50",
          className,
        )}
      >
        {selected?.icon ? <span className="grid size-3.5 shrink-0 place-items-center">{selected.icon}</span> : null}
        <span className="min-w-0 truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown
          className={cn("size-3.5 shrink-0 opacity-70 transition-transform", open && "rotate-180")}
          strokeWidth={2}
          aria-hidden
        />
      </button>

      {open && position
        ? createPortal(
            <div
              ref={menuRef}
              role="listbox"
              aria-label={ariaLabel}
              tabIndex={-1}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  move(1);
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  move(-1);
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  commit(active);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(false);
                  triggerRef.current?.focus();
                }
              }}
              style={{
                position: "fixed",
                top: position.top,
                left: position.left,
                width: position.width,
                maxHeight: position.maxHeight,
              }}
              className={cn(
                "z-[90] overflow-y-auto p-1",
                "rounded-[10px] bg-[color:var(--color-popover)]",
                "shadow-[inset_0_0_0_1px_var(--color-edge),0_6px_24px_rgba(11,11,11,0.12)]",
                menuClassName,
              )}
            >
              {options.map((option, index) => {
                const activeItem = index === active;
                const selectedItem = index === selectedIndex;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={selectedItem}
                    disabled={option.disabled}
                    title={option.title ?? option.label}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => commit(index)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-ui transition-colors",
                      option.disabled
                        ? "cursor-not-allowed text-[color:var(--color-faint)]"
                        : activeItem
                          ? "bg-[color:var(--color-hover)] text-[color:var(--color-ink)]"
                          : "text-[color:var(--color-muted)]",
                      selectedItem && "font-medium text-[color:var(--color-ink)]",
                    )}
                  >
                    {option.icon ? (
                      <span className="grid size-4 shrink-0 place-items-center">{option.icon}</span>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {option.hint ? (
                      <span className="shrink-0 text-micro text-[color:var(--color-faint)]">{option.hint}</span>
                    ) : null}
                    <Check
                      className={cn(
                        "size-3.5 shrink-0",
                        selectedItem ? "opacity-100 text-[color:var(--color-accent-deep)]" : "opacity-0",
                      )}
                      strokeWidth={2}
                      aria-hidden
                    />
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
