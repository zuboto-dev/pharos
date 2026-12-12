import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface MenuEntry {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  /** Red, for an action that removes something. */
  danger?: boolean;
}

/**
 * An icon button that opens a short list of actions. Keyboard: Enter, Space or Arrow Down opens
 * it on the first action; arrows, Home and End move; Enter runs; Escape or Tab closes and puts
 * the focus back on the button.
 */
export function SidebarMenu({
  label,
  icon,
  entries,
  buttonProps,
  className = '',
  onOpenChange,
}: {
  /** Tooltip and accessible name of the button. */
  label: string;
  icon: ReactNode;
  entries: readonly MenuEntry[];
  buttonProps?: Record<string, string>;
  className?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpenState] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();

  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  useEffect(() => {
    if (open) itemRefs.current[active]?.focus();
  }, [open, active]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(e.key === 'ArrowDown' ? 0 : entries.length - 1);
      setOpen(true);
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = entries.length - 1;
    if (e.key === 'ArrowDown') setActive((i) => (i >= last ? 0 : i + 1));
    else if (e.key === 'ArrowUp') setActive((i) => (i <= 0 ? last : i - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(last);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') return close(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={rootRef}
      className={/\babsolute\b/.test(className) ? className : `relative ${className}`}
    >
      <button
        ref={buttonRef}
        type="button"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setActive(0);
          setOpen(!open);
        }}
        onKeyDown={onButtonKey}
        className="ph-icon-btn ghost w-ctl-sm px-0"
        {...buttonProps}
      >
        {icon}
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className="ph-panel ph-pop absolute right-0 top-full z-40 mt-1 w-48 p-1"
        >
          {entries.map((entry, i) => (
            <button
              key={entry.key}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={i === active ? 0 : -1}
              data-menu-item={entry.key}
              onMouseEnter={() => setActive(i)}
              onClick={(e) => {
                e.stopPropagation();
                close();
                entry.onSelect();
              }}
              className="flex h-ctl w-full cursor-pointer items-center gap-2 rounded-ctl px-2 text-left text-body transition hover:bg-[var(--surface-2)] focus:bg-[var(--surface-2)] focus:outline-none"
              style={{ color: entry.danger ? 'var(--danger)' : 'var(--ink)' }}
            >
              <span
                className="grid w-4 shrink-0 place-items-center"
                style={{ color: entry.danger ? 'var(--danger)' : 'var(--mute)' }}
                aria-hidden="true"
              >
                {entry.icon}
              </span>
              <span className="truncate">{entry.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
