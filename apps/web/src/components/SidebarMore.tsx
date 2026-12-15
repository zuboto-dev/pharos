import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, Bookmark, CalendarDays, Ellipsis, Plug, Settings, type LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router';
import { usePluginPrefs, type PharosPluginId } from '../lib/plugins';

interface MorePageDescriptor {
  to: string;
  label: string;
  Icon: LucideIcon;
  plugin?: PharosPluginId;
  defaultShown?: boolean;
}

const ALL_MORE_PAGES: readonly MorePageDescriptor[] = [
  { to: '/settings', label: 'Settings', Icon: Settings, defaultShown: true },
  { to: '/guides', label: 'Guides', Icon: BookOpen, defaultShown: true },
  { to: '/bookmarks', label: 'Bookmarks', Icon: Bookmark, plugin: 'bookmarks', defaultShown: true },
  { to: '/calendar', label: 'Calendar', Icon: CalendarDays, plugin: 'calendar', defaultShown: false },
  { to: '/agents', label: 'Connected agents', Icon: Plug, defaultShown: true },
];

/** Default pages behind the sidebar's More button, the same in the full sidebar and the rail. */
export const MORE_PAGES: Array<{ to: string; label: string; Icon: LucideIcon }> = ALL_MORE_PAGES
  .filter((p) => p.defaultShown)
  .map(({ to, label, Icon }) => ({ to, label, Icon }));

const MENU_WIDTH = 224;

/**
 * The More button and its menu. In the full sidebar the menu opens above the button; on the
 * slim rail it opens to the right of it. Escape, a click outside or picking a page closes it.
 */
export function SidebarMore({
  placement,
  onOpenChange,
}: {
  placement: 'sidebar' | 'rail';
  onOpenChange?: (open: boolean) => void;
}) {
  const pluginPrefs = usePluginPrefs();
  const visiblePages = ALL_MORE_PAGES.filter((p) => !p.plugin || pluginPrefs[p.plugin]);
  const buttonTitle = `More: ${visiblePages.map((p) => p.label.toLowerCase()).join(', ')}`;

  const [open, setOpenState] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChangeRef.current?.(next);
  };

  // Fixed position from the button, so the sidebar's own edges never clip the menu
  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const fromBottom = window.innerHeight - r.bottom;
    setPos(
      placement === 'rail'
        ? { left: r.right + 8, bottom: Math.max(8, fromBottom) }
        : {
            left: Math.max(8, Math.min(r.left, window.innerWidth - MENU_WIDTH - 8)),
            bottom: window.innerHeight - r.top + 6,
          },
    );
  }, [open, placement]);

  // The first page takes the focus, so the arrow keys work at once
  useEffect(() => {
    if (!open || !pos) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open, pos]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      btnRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
    // setOpen only changes state and calls the latest callback
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen(!open)}
        title={buttonTitle}
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        data-more-button={placement}
        className={`grid cursor-pointer place-items-center rounded-ctl transition hover:bg-[var(--surface-2)] ${
          placement === 'rail' ? 'h-ctl w-ctl' : 'h-ctl-sm w-ctl-sm'
        }`}
        style={{
          color: open ? 'var(--ink)' : 'var(--mute)',
          background: open ? 'var(--surface-2)' : undefined,
        }}
      >
        <Ellipsis className="h-4 w-4" aria-hidden="true" />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="More"
            data-more-menu={placement}
            onKeyDown={onMenuKey}
            className="ph-panel ph-pop ph-menu-in fixed z-50 w-56 py-1"
            style={{ left: pos.left, bottom: pos.bottom }}
          >
            {visiblePages.map(({ to, label, Icon }) => (
              <NavLink
                key={to}
                to={to}
                role="menuitem"
                onClick={() => setOpen(false)}
                className={({ isActive }) =>
                  `flex h-ctl items-center gap-2.5 px-3 text-body no-underline outline-none transition hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)] ${
                    isActive ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink)]'
                  }`
                }
              >
                <Icon className="h-3.5 w-3.5" style={{ color: 'var(--mute)' }} aria-hidden="true" />
                {label}
              </NavLink>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
