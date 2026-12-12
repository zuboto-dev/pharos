import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive } from 'lucide-react';
import { DEFAULT_TASK_FILTERS, TaskList, TaskListMenus, TaskStatusPicker, type TaskListFilters } from '../../../TaskList';
import { PRESSED } from '../../ui';
import type { MapViewProps } from '../../types';

/** List: the project's tasks by phase; a row opens the same panel as the map. */
export function ListView({ data, changed, onlyChanged, archived, selected, select, arrivedBySwitch, bar }: MapViewProps) {
  const selectedTaskId = selected?.kind === 'item' ? selected.id : null;
  // Switched to with a done task selected: the list opens on all tasks, so its row is there
  const [filters, setFilters] = useState<TaskListFilters>(() => {
    const done = arrivedBySwitch && data.items.some((i) => i.id === selectedTaskId && i.status === 'done');
    return done ? { ...DEFAULT_TASK_FILTERS, status: 'all' } : DEFAULT_TASK_FILTERS;
  });
  const patch = (p: Partial<TaskListFilters>) => setFilters((prev) => ({ ...prev, ...p }));
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Switched to with a task selected: its row comes into sight
  useEffect(() => {
    if (!arrivedBySwitch || !selectedTaskId) return;
    const row = rootRef.current?.querySelector<HTMLElement>(`[data-task-row="${selectedTaskId}"]`);
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' });
    // Only on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rightTools = (
    <>
      <TaskListMenus items={data.items} filters={filters} onChange={patch} />
      {archived.count > 0 && (
        <button
          type="button"
          onClick={archived.toggle}
          aria-pressed={archived.shown}
          title={`${archived.shown ? 'Hide' : 'Show'} archived tasks (${archived.count})`}
          aria-label={`${archived.shown ? 'Hide' : 'Show'} archived tasks (${archived.count})`}
          data-show-archived="tasks"
          className="ph-icon-btn"
          style={archived.shown ? PRESSED : undefined}
        >
          <Archive className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </>
  );

  return (
    <>
      {bar.left && createPortal(<TaskStatusPicker value={filters.status} onChange={(status) => patch({ status })} />, bar.left)}
      {bar.right && createPortal(rightTools, bar.right)}
      <div ref={rootRef} className="min-w-0 flex-1" aria-label="Task list" role="region">
        <TaskList
          stages={data.stages}
          items={data.items}
          filters={filters}
          onlyChanged={onlyChanged}
          changedItemIds={changed.itemIds}
          changedSince={changed.since}
          selectedId={selectedTaskId}
          onOpen={(id) => select({ kind: 'item', id })}
        />
      </div>
    </>
  );
}
