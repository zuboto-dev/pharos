import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';

export interface PickerOption {
  value: string;
  label: string;
  /** Muted second part shown after the label, for example a project's category. */
  hint?: string;
  icon?: ReactNode;
  /** Heading the option is listed under; options with the same group sit together. */
  group?: string;
  /** Shown but not pickable; `title` says why. */
  disabled?: boolean;
  /** Tooltip for the option. */
  title?: string;
}

interface PickerProps {
  value: string;
  options: readonly PickerOption[];
  onChange: (value: string) => void;
  /** Field name; read out together with the chosen value, and shown as the tooltip. */
  label: string;
  /** Id of the visible label element, if there is one. */
  labelId?: string;
  className?: string;
  /** A search box at the top of the list narrows it while typing. */
  searchable?: boolean;
  /** Shown on the button when the value is none of the options. */
  placeholder?: string;
  /** Open the list above the button (for a field at the bottom of the page). */
  openUp?: boolean;
}

function matches(opt: PickerOption, q: string): boolean {
  if (!q) return true;
  return `${opt.label} ${opt.hint ?? ''} ${opt.group ?? ''}`.toLowerCase().includes(q);
}

/**
 * A styled picker in place of the browser's own dropdown: same height, corners and colours as
 * the other fields. Keyboard: arrows move, Enter or Space picks, Escape closes only the list.
 * With `searchable`, typing in the box at the top narrows the list; options can sit under
 * group headings, and a disabled option is skipped and says why in its tooltip.
 */
export function Picker({
  value,
  options,
  onChange,
  label,
  labelId,
  className,
  searchable = false,
  placeholder,
  openUp = false,
}: PickerProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const ownLabelId = useId();
  const valueId = useId();
  const found = options.find((o) => o.value === value);
  const selected = found ?? (placeholder === undefined ? options[0] : undefined);

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => options.filter((o) => matches(o, q)), [options, q]);
  const pickable = (i: number) => Boolean(shown[i] && !shown[i]!.disabled);
  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < shown.length; i += dir) if (pickable(i)) return i;
    return from;
  };
  const firstPickable = () => {
    const i = shown.findIndex((o) => !o.disabled);
    return i < 0 ? 0 : i;
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  });

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  useEffect(() => {
    if (open && searchable) searchRef.current?.focus();
  }, [open, searchable]);

  const close = () => {
    setOpen(false);
    setQuery('');
  };

  const openList = () => {
    const idx = options.findIndex((o) => o.value === value && !o.disabled);
    setActive(idx >= 0 ? idx : Math.max(0, options.findIndex((o) => !o.disabled)));
    setOpen(true);
  };

  const pick = (idx: number) => {
    const opt = shown[idx];
    if (!opt || opt.disabled) return;
    close();
    buttonRef.current?.focus();
    if (opt.value !== value) onChange(opt.value);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        openList();
      }
      return;
    }
    const inSearch = e.target === searchRef.current;
    if (e.key === 'Escape') {
      // Close the list only, not the box around it.
      e.preventDefault();
      e.stopPropagation();
      close();
      buttonRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => step(i, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => step(i, -1));
    } else if (e.key === 'Home' && !inSearch) {
      e.preventDefault();
      setActive(firstPickable());
    } else if (e.key === 'End' && !inSearch) {
      e.preventDefault();
      setActive(step(shown.length, -1));
    } else if (e.key === 'Enter' || (e.key === ' ' && !inSearch)) {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Tab') {
      close();
    }
  };

  let lastGroup: string | undefined;
  return (
    <div ref={rootRef} className={`relative min-w-0 ${className ?? ''}`}>
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={`${labelId ?? ownLabelId} ${valueId}`}
        title={label}
        aria-activedescendant={open && !searchable ? `${listId}-${active}` : undefined}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onKeyDown}
        className="flex h-ctl w-full cursor-pointer items-center gap-2 rounded-ctl border px-2.5 text-left text-body outline-none transition focus:border-[var(--accent)]"
        style={{
          borderColor: open ? 'var(--accent)' : 'var(--line-control)',
          background: 'var(--bg)',
          color: 'var(--ink)',
        }}
      >
        {!labelId && (
          <span id={ownLabelId} className="sr-only">
            {label}
          </span>
        )}
        {selected?.icon}
        <span
          id={valueId}
          className="min-w-0 flex-1 truncate"
          style={selected ? undefined : { color: 'var(--faint)' }}
        >
          {selected ? selected.label : placeholder}
          {selected?.hint && <span style={{ color: 'var(--faint)' }}> · {selected.hint}</span>}
        </span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 transition-transform"
          style={{ color: 'var(--mute)', transform: open ? 'rotate(180deg)' : undefined }}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div
          className={`ph-panel absolute left-0 right-0 z-20 p-1 ${
            openUp ? 'bottom-[calc(100%+4px)]' : 'top-[calc(100%+4px)]'
          }`}
          style={{ boxShadow: 'var(--shadow-card), 0 8px 24px rgb(0 0 0 / 0.14)' }}
        >
          {searchable && (
            <div
              className="mb-1 flex h-ctl items-center gap-2 rounded-ctl border px-2"
              style={{ borderColor: 'var(--line-control)', background: 'var(--bg)' }}
            >
              <Search className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--mute)' }} aria-hidden="true" />
              <input
                ref={searchRef}
                type="text"
                role="searchbox"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  const nextQ = e.target.value.trim().toLowerCase();
                  const i = options.filter((o) => matches(o, nextQ)).findIndex((o) => !o.disabled);
                  setActive(i < 0 ? 0 : i);
                }}
                onKeyDown={onKeyDown}
                aria-label={`Search ${label.toLowerCase()}`}
                aria-controls={listId}
                aria-activedescendant={shown.length > 0 ? `${listId}-${active}` : undefined}
                className="min-w-0 flex-1 bg-transparent text-body outline-none"
                style={{ color: 'var(--ink)' }}
              />
            </div>
          )}
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={label}
            className="ph-scroll max-h-64 overflow-y-auto"
          >
            {shown.map((opt, i) => {
              const isSel = opt.value === value;
              const heading =
                opt.group !== undefined && opt.group !== lastGroup ? opt.group : undefined;
              lastGroup = opt.group;
              return [
                heading !== undefined && (
                  <li
                    key={`group:${heading}`}
                    role="presentation"
                    data-picker-group={heading}
                    className="ph-heading truncate px-2 pt-2 pb-1"
                    style={{ color: 'var(--faint)' }}
                  >
                    {heading}
                  </li>
                ),
                <li
                  key={opt.value}
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={isSel}
                  aria-disabled={opt.disabled || undefined}
                  title={opt.title}
                  onMouseEnter={() => !opt.disabled && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(i)}
                  className={`flex h-ctl items-center gap-2 rounded-ctl px-2 text-body ${
                    opt.disabled ? 'cursor-not-allowed' : 'cursor-pointer'
                  }`}
                  style={{
                    background: i === active && !opt.disabled ? 'var(--surface-2)' : undefined,
                    color: opt.disabled ? 'var(--faint)' : isSel ? 'var(--ink)' : 'var(--mute)',
                    fontWeight: isSel ? 600 : undefined,
                  }}
                >
                  {opt.icon}
                  <span className="min-w-0 flex-1 truncate">
                    {opt.label}
                    {opt.hint && (
                      <span className="font-normal" style={{ color: 'var(--faint)' }}>
                        {' '}
                        · {opt.hint}
                      </span>
                    )}
                  </span>
                  {isSel && (
                    <Check className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                  )}
                </li>,
              ];
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * The same picker for choosing several: the list stays open while the owner ticks options, and
 * the button shows what is chosen ("2 chosen: a.pdf, b.csv").
 */
export function MultiPicker({
  values,
  options,
  onToggle,
  label,
  emptyLabel,
  className,
  openUp = false,
}: {
  values: readonly string[];
  options: readonly PickerOption[];
  onToggle: (value: string) => void;
  /** Field name; read out with the current choice, and shown as the tooltip. */
  label: string;
  /** Shown on the button when nothing is chosen. */
  emptyLabel: string;
  className?: string;
  /** Open the list above the button (for the last field of a scrolling box). */
  openUp?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const chosen = options.filter((o) => values.includes(o.value));
  const summary =
    chosen.length === 0
      ? emptyLabel
      : `${chosen.length} chosen: ${chosen.map((o) => o.label).join(', ')}`;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        setActive(0);
        setOpen(true);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(options.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const opt = options[active];
      if (opt) onToggle(opt.value);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className={`relative min-w-0 ${className ?? ''}`}>
      <button
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${label}: ${summary}`}
        title={`${label}: ${summary}`}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onKeyDown}
        className="flex h-ctl w-full cursor-pointer items-center gap-2 rounded-ctl border px-2.5 text-left text-body outline-none transition focus:border-[var(--accent)]"
        style={{
          borderColor: open ? 'var(--accent)' : 'var(--line-control)',
          background: 'var(--bg)',
          color: chosen.length === 0 ? 'var(--mute)' : 'var(--ink)',
        }}
      >
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 transition-transform"
          style={{ color: 'var(--mute)', transform: open ? 'rotate(180deg)' : undefined }}
          aria-hidden="true"
        />
      </button>
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-multiselectable="true"
          aria-label={label}
          className={`ph-panel ph-scroll absolute left-0 right-0 z-20 max-h-64 overflow-y-auto p-1 ${
            openUp ? 'bottom-[calc(100%+4px)]' : 'top-[calc(100%+4px)]'
          }`}
          style={{ boxShadow: 'var(--shadow-card), 0 8px 24px rgb(0 0 0 / 0.14)' }}
        >
          {options.map((opt, i) => {
            const isSel = values.includes(opt.value);
            return (
              <li
                key={opt.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={isSel}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onToggle(opt.value)}
                className="flex h-ctl cursor-pointer items-center gap-2 rounded-ctl px-2 text-body"
                style={{
                  background: i === active ? 'var(--surface-2)' : undefined,
                  color: isSel ? 'var(--ink)' : 'var(--mute)',
                  fontWeight: isSel ? 600 : undefined,
                }}
              >
                <span
                  aria-hidden="true"
                  className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] border"
                  style={{
                    borderColor: isSel ? 'var(--accent)' : 'var(--line-control)',
                    background: isSel ? 'var(--accent)' : 'transparent',
                  }}
                >
                  {isSel && <Check className="h-2.5 w-2.5" style={{ color: 'var(--bg)' }} />}
                </span>
                {opt.icon}
                <span className="min-w-0 flex-1 truncate">
                  {opt.label}
                  {opt.hint && (
                    <span className="font-normal" style={{ color: 'var(--faint)' }}>
                      {' '}
                      · {opt.hint}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
