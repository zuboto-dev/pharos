import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, ChevronRight, Eye, EyeOff, LayoutDashboard, Settings2 } from 'lucide-react';
import type { MapBoard } from './registry';
import type { MapViewDef } from './types';

interface ViewPickerProps {
  /** The view on now. */
  value: string;
  /** Views shown in the list (available, not hidden). */
  views: readonly MapViewDef[];
  /** Every view this project has data for, for the show-or-hide menu. */
  available: readonly MapViewDef[];
  hidden: readonly string[];
  boards: readonly MapBoard[];
  onChange: (id: string) => void;
  onHiddenChange: (hidden: string[]) => void;
}

const ITEM =
  'flex h-ctl w-full cursor-pointer items-center gap-2 rounded-ctl px-2 text-left text-body outline-none hover:bg-[var(--surface-2)] focus:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-40';

/**
 * The view dropdown in the map bar: the views this project has data for, then the boards made by
 * agents, then a small menu to show or hide each view here. A dropdown, since the list grows.
 * Keyboard: arrows move, Enter or Space picks, Escape closes the menu only.
 */
export function ViewPicker({ value, views, available, hidden, boards, onChange, onHiddenChange }: ViewPickerProps) {
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const board = boards.find((b) => `board:${b.id}` === value);
  const current =
    views.find((v) => v.id === value) ??
    available.find((v) => v.id === value) ??
    (board ? { label: board.title, icon: LayoutDashboard } : undefined);
  const Icon = current?.icon;

  const close = (focusButton = true) => {
    setOpen(false);
    setSettingsOpen(false);
    if (focusButton) buttonRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
        setSettingsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // On opening, the chosen view takes the focus
  useEffect(() => {
    if (!open) return;
    const el = menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]');
    el?.focus();
  }, [open]);

  const items = () => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? [])];
  const onMenuKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      // Closes the menu only: not full screen, not the layer
      e.preventDefault();
      e.stopPropagation();
      if (settingsOpen) {
        setSettingsOpen(false);
        menuRef.current?.querySelector<HTMLElement>('[data-view-settings]')?.focus();
      } else close();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const list = items();
      const at = list.indexOf(document.activeElement as HTMLElement);
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? list.length - 1
            : (at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  const shownCount = available.filter((v) => !hidden.includes(v.id)).length;
  const toggleHidden = (id: string) => {
    const isHidden = hidden.includes(id);
    if (!isHidden && shownCount <= 1) return;
    onHiddenChange(isHidden ? hidden.filter((h) => h !== id) : [...hidden, id]);
  };

  return (
    <div ref={rootRef} className="relative" data-view-picker="">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`View: ${current?.label ?? ''}`}
        title="Choose a view"
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className="flex h-ctl-sm w-40 cursor-pointer items-center gap-2 rounded-ctl border px-2 text-left text-body font-semibold outline-none transition focus:border-[var(--accent)]"
        style={{ borderColor: open ? 'var(--accent)' : 'var(--line-control)', background: 'var(--bg)', color: 'var(--ink)' }}
      >
        {Icon && <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 flex-1 truncate">{current?.label}</span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 transition-transform"
          style={{ color: 'var(--mute)', transform: open ? 'rotate(180deg)' : undefined }}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Views"
          onKeyDown={onMenuKey}
          className="ph-panel absolute left-0 top-full z-40 mt-1 w-72 p-1"
          style={{ boxShadow: 'var(--shadow-pop)' }}
        >
          {views.map((v) => {
            const VIcon = v.icon;
            const on = v.id === value;
            return (
              <button
                key={v.id}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                data-view-option={v.id}
                onClick={() => {
                  close();
                  if (!on) onChange(v.id);
                }}
                className={`${ITEM} ${on ? 'font-semibold' : ''}`}
                style={{ color: 'var(--ink)' }}
              >
                <VIcon className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--mute)' }} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{v.label}</span>
                {on && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
              </button>
            );
          })}

          {boards.length > 0 && (
            <div role="group" aria-label="Boards made by agents" data-view-boards="" className="mt-1 border-t pt-1" style={{ borderColor: 'var(--line)' }}>
              <div className="ph-heading px-2 pb-1 pt-1.5" style={{ color: 'var(--faint)' }} aria-hidden="true">
                Boards made by agents
              </div>
              {boards.map((b) => {
                const id = `board:${b.id}`;
                const on = id === value;
                return (
                  <button
                    key={b.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={on}
                    data-view-board={b.id}
                    onClick={() => {
                      close();
                      if (!on) onChange(id);
                    }}
                    className={ITEM}
                    style={{ color: 'var(--ink)' }}
                  >
                    <LayoutDashboard className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--mute)' }} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{b.title}</span>
                    {b.by && (
                      <span className="shrink-0 text-small" style={{ color: 'var(--mute)' }}>
                        {b.by}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <div className="relative mt-1 border-t pt-1" style={{ borderColor: 'var(--line)' }}>
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={settingsOpen}
              data-view-settings=""
              onClick={() => setSettingsOpen((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' && !settingsOpen) {
                  e.preventDefault();
                  setSettingsOpen(true);
                }
              }}
              className={ITEM}
              style={{ color: 'var(--mute)' }}
            >
              <Settings2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">Show or hide views</span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </button>
            {settingsOpen && (
              <div
                role="menu"
                aria-label="Show or hide views"
                data-view-settings-menu=""
                className="ph-panel absolute bottom-0 left-full z-40 ml-1 w-56 p-1"
                style={{ boxShadow: 'var(--shadow-pop)' }}
              >
                {available.map((v) => {
                  const isShown = !hidden.includes(v.id);
                  const last = isShown && shownCount <= 1;
                  const tip = last ? `${v.label}: the last view shown stays` : isShown ? `Hide ${v.label} here` : `Show ${v.label} here`;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={isShown}
                      aria-label={v.label}
                      title={tip}
                      disabled={last}
                      data-view-toggle={v.id}
                      onClick={() => toggleHidden(v.id)}
                      className={ITEM}
                      style={{ color: isShown ? 'var(--ink)' : 'var(--mute)' }}
                    >
                      {isShown ? (
                        <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{v.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
