import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ImageOff } from 'lucide-react';
import {
  evaluateItemReviewGate,
  type Item,
  type ItemPriority,
  type ReviewConfirmation,
} from '@pharos/schema';
import { formatCommentAuthor, formatRelativeTime } from '../lib/theme';
import { personKind, savePicture, shrinkPicture, usePicture } from '../lib/people';
import { PersonMark } from './PersonMark';

/** "owner" reads as "You"; any other name is shown as written. */
export function personName(name: string): string {
  return formatCommentAuthor(name);
}

/** Full date and time for a tooltip, e.g. "Dec 3, 2026, 9:00 AM". */
export function formatFullDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export const PRIORITY_WORD: Record<ItemPriority, string> = {
  high: 'High',
  normal: 'Normal',
  low: 'Low',
};

/** Who should do the task: their picture or icon; the full name is in the tooltip. */
export function AssigneeMark({ name }: { name: string }) {
  return (
    <PersonMark
      name={name}
      label={`Assigned to ${personName(name)}`}
      dataAttrs={{ 'data-assignee-mark': name }}
    />
  );
}

/** Priority as an arrow: up for high, down for low; normal has no mark. */
export function PriorityMark({ priority }: { priority?: ItemPriority }) {
  if (priority !== 'high' && priority !== 'low') return null;
  const label = `${PRIORITY_WORD[priority]} priority`;
  const high = priority === 'high';
  return (
    <span
      role="img"
      title={label}
      aria-label={label}
      data-priority-mark={priority}
      className="inline-flex shrink-0"
      style={{ color: high ? 'var(--danger)' : 'var(--mute)' }}
    >
      {high ? (
        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" strokeWidth={2.5} />
      ) : (
        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </span>
  );
}

interface FieldRow {
  key: string;
  label: string;
  value: string;
  title?: string;
  /** People shown as chips (assignee, reviewers, created by). */
  names?: string[];
  /** Shown muted: the field has no value yet. */
  empty?: boolean;
}

const NOT_SET = 'Not set';

function whenRow(key: string, label: string, iso?: string): FieldRow | null {
  if (!iso) return null;
  return { key, label, value: formatRelativeTime(iso), title: formatFullDateTime(iso) };
}

/** One name: their picture or icon, then the name. Plain, no chip around it. */
function NameChip({
  name,
  role,
  confirmation,
}: {
  name: string;
  role: string;
  confirmation?: ReviewConfirmation;
}) {
  const shown = personName(name);
  const confirmedLabel = confirmation
    ? `Confirmed ${formatFullDateTime(confirmation.confirmedAt)}${confirmation.note ? ` — ${confirmation.note}` : ''}`
    : undefined;
  const tip = confirmedLabel ? `${shown} · ${confirmedLabel}` : shown;
  return (
    <span
      data-person-chip={name}
      {...(role === 'reviewers' ? { 'data-reviewer-chip': name } : {})}
      {...(confirmation ? { 'data-reviewer-confirmed': 'true', tabIndex: 0, 'aria-label': tip } : {})}
      title={tip}
      className="inline-flex max-w-full items-center gap-1.5 pr-2 text-body leading-5 font-normal"
      style={{ color: 'var(--ink)' }}
    >
      {personKind(name) === 'owner' ? <OwnPicturePicker /> : <PersonMark name={name} decorative />}
      <span className="truncate">{shown}</span>
      {confirmation && confirmedLabel && (
        <span
          role="img"
          aria-label={confirmedLabel}
          className="inline-flex shrink-0 items-center"
        >
          <Check
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: 'var(--ok)' }}
            aria-hidden="true"
            strokeWidth={2.5}
          />
        </span>
      )}
    </span>
  );
}

/**
 * The owner's own mark, which also sets their picture (kept in this browser only): a click picks
 * a local image, made small enough to keep; a second icon removes it.
 */
function OwnPicturePicker() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const picture = usePicture('owner');
  const [failed, setFailed] = useState(false);
  const tip = failed
    ? 'That picture could not be used: choose another image'
    : picture
      ? 'You · change your picture'
      : 'You · choose your picture';
  return (
    <span className="inline-flex shrink-0 items-center">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        aria-label={tip}
        title={tip}
        data-own-picture=""
        className="grid cursor-pointer place-items-center rounded-full"
      >
        <PersonMark name="owner" label={tip} decorative />
      </button>
      {picture && (
        <button
          type="button"
          onClick={() => {
            savePicture('owner', null);
            setFailed(false);
          }}
          aria-label="Remove your picture"
          title="Remove your picture"
          data-own-picture-remove=""
          className="ph-icon-btn ghost ml-0.5"
        >
          <ImageOff className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        data-own-picture-file=""
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          const data = await shrinkPicture(file);
          setFailed(!(data && savePicture('owner', data)));
        }}
      />
    </span>
  );
}

/**
 * Who, priority and when for one task, as a two-column list of names and values. Assignee and
 * reviewers always show (muted "Not set" when empty); the rest only when they have a value;
 * normal priority is left out because it is the usual case.
 */
export function TaskFieldsBlock({ item }: { item: Item }) {
  const reviewers = item.reviewers ?? [];
  const reviewGate = evaluateItemReviewGate(item);
  const confirmationByReviewer = new Map(
    reviewGate.confirmations.map((c) => [c.reviewer.trim().toLowerCase(), c]),
  );
  const rows = [
    item.assignee
      ? {
          key: 'assignee',
          label: 'Assignee',
          value: personName(item.assignee),
          names: [item.assignee],
        }
      : { key: 'assignee', label: 'Assignee', value: NOT_SET, empty: true },
    reviewers.length > 0
      ? {
          key: 'reviewers',
          label: 'Reviewers',
          value: reviewers.map(personName).join(', '),
          names: reviewers,
        }
      : { key: 'reviewers', label: 'Reviewers', value: NOT_SET, empty: true },
    item.priority === 'high' || item.priority === 'low'
      ? { key: 'priority', label: 'Priority', value: PRIORITY_WORD[item.priority] }
      : null,
    item.createdBy
      ? {
          key: 'createdBy',
          label: 'Created by',
          value: personName(item.createdBy),
          names: [item.createdBy],
        }
      : null,
    whenRow('createdAt', 'Created', item.createdAt),
    whenRow('startedAt', 'Started', item.startedAt),
    item.status === 'done' ? whenRow('doneAt', 'Done', item.doneAt) : null,
  ].filter((r): r is FieldRow => r !== null);
  return (
    <dl
      data-task-fields=""
      className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-t border-b py-2.5 text-body"
      style={{ borderColor: 'var(--line)' }}
    >
      {rows.map((row) => (
        <div
          key={row.key}
          className="contents"
          data-task-field={row.key}
          {...(row.empty ? { 'data-empty': '' } : {})}
        >
          <dt className="text-small leading-5" style={{ color: 'var(--mute)' }}>
            {row.label}
          </dt>
          <dd
            className={
              row.names
                ? 'flex min-w-0 flex-wrap gap-1 leading-5'
                : `min-w-0 truncate leading-5 ${row.empty ? '' : 'font-normal'}`
            }
            style={{
              color: row.empty
                ? 'var(--mute)'
                : row.key === 'priority' && item.priority === 'high'
                  ? 'var(--danger)'
                  : 'var(--ink)',
            }}
            title={row.empty ? `${row.label}: not set` : (row.title ?? row.value)}
          >
            {row.names ? (
              row.names.map((name) => (
                <NameChip
                  key={name}
                  name={name}
                  role={row.key}
                  confirmation={
                    row.key === 'reviewers'
                      ? confirmationByReviewer.get(name.trim().toLowerCase())
                      : undefined
                  }
                />
              ))
            ) : row.key === 'priority' ? (
              <span className="inline-flex items-center gap-1">
                <PriorityMark priority={item.priority} />
                {row.value}
              </span>
            ) : (
              row.value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
