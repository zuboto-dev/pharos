import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  Bookmark,
  Check,
  Cloud,
  ExternalLink,
  Eye,
  Globe,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Link } from 'react-router';
import {
  inferFileLocationType,
  validateFileLocation,
  type AttachedFile,
  type WorkspaceData,
} from '@pharos/schema';
import { EmptyLine } from '../components/EmptyLine';
import { MorePage, MoreSection } from '../components/MorePage';
import { DeleteThingConfirm } from '../components/OwnerMenu';
import { usePluginPrefs } from '../lib/plugins';
import { formatShortDate } from '../lib/theme';
import {
  isPendingBookmarkId,
  MAX_BOOKMARK_TITLE_LEN,
  MAX_BOOKMARK_URL_LEN,
  useOwnerActions,
} from '../state/ownerActions';
import { useWorkspace } from '../state/workspace';

/** A saved web link: a source whose location is a web or cloud address. */
export function savedWebLinks(data: WorkspaceData): AttachedFile[] {
  return data.files.filter((f) => {
    if (!f.location || !/^https?:\/\//i.test(f.location)) return false;
    const type = f.locationType ?? inferFileLocationType(f.location, f.hasContent);
    return type === 'web' || type === 'cloud';
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function validateBookmarkUrl(raw: string): { ok: true; url: URL; normalized: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
  }
  const normalized = parsed.toString();
  if (normalized.length > MAX_BOOKMARK_URL_LEN) {
    return { ok: false, error: `URL must be ${MAX_BOOKMARK_URL_LEN} characters or fewer.` };
  }
  const locType = inferFileLocationType(normalized, false);
  const check = validateFileLocation(locType, normalized);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }
  return { ok: true, url: parsed, normalized };
}

function defaultTitleForUrl(url: URL): string {
  const host = url.host.replace(/^www\./, '');
  const seg = url.pathname
    .split('/')
    .filter(Boolean)
    .pop();
  let label = host;
  if (seg) {
    try {
      label = `${host} / ${decodeURIComponent(seg)}`;
    } catch {
      label = `${host} / ${seg}`;
    }
  }
  return label.slice(0, MAX_BOOKMARK_TITLE_LEN);
}

function countFileReferences(data: WorkspaceData, fileId: string): number {
  let count = 0;
  for (const i of data.items) if (i.evidenceFileIds.includes(fileId)) count += 1;
  for (const d of data.documents) if (d.sourceFileIds.includes(fileId)) count += 1;
  for (const dec of data.decisions) if (dec.sourceFileIds.includes(fileId)) count += 1;
  for (const req of data.requests) if (req.referenceFileIds.includes(fileId)) count += 1;
  return count;
}

function deleteDetailForBookmark(data: WorkspaceData, file: AttachedFile): string {
  const refs = countFileReferences(data, file.id);
  const parts: string[] = [];
  if (file.hasContent) {
    parts.push('This bookmark also holds a stored local source copy.');
  }
  if (refs > 0) {
    parts.push(
      `It is linked as a source in ${refs} ${refs === 1 ? 'task, report, decision, or request' : 'tasks, reports, decisions, or requests'}.`,
    );
  }
  if (parts.length > 0) {
    return `${parts.join(' ')} Deleting it permanently removes the underlying source file and all references. This cannot be undone.`;
  }
  return 'This removes the saved bookmark and any links from tasks, reports, or decisions. This cannot be undone.';
}

interface EditSnapshot {
  name: string;
  url: string;
  topic: string;
  summary: string;
}

/**
 * Every saved web link in the workspace, by project. Supports owner quick-add, dirty-field
 * inline edit, project/topic/text filtering, and explicit DeleteThingConfirm over `/api/files`.
 */
export function BookmarksPage() {
  const { data, openFilePreview, pushToast, updateUiPreferences } = useWorkspace();
  const { addBookmark, updateBookmark, removeFile } = useOwnerActions();
  const pluginPrefs = usePluginPrefs();

  const availableAddProjects = useMemo(() => {
    const active = data.projects.filter((p) => !p.archivedAt);
    return active.length > 0 ? active : data.projects;
  }, [data.projects]);

  const links = useMemo(() => savedWebLinks(data), [data]);
  const topics = useMemo(() => {
    const set = new Set<string>();
    for (const f of links) {
      const t = (f.topic ?? f.folder ?? '').trim();
      if (t) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [links]);

  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [topicFilter, setTopicFilter] = useState('');

  // Quick-add state
  const [addOpen, setAddOpen] = useState(false);
  const [addUrl, setAddUrl] = useState('');
  const [addName, setAddName] = useState('');
  const [addProjectId, setAddProjectId] = useState('');
  const [addTopic, setAddTopic] = useState('Bookmarks');
  const [addSummary, setAddSummary] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const addSessionRef = useRef(0);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editInitial, setEditInitial] = useState<EditSnapshot | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editTopic, setEditTopic] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const editSessionRef = useRef(0);
  const editNameRef = useRef<HTMLInputElement | null>(null);
  const returnFocusFileIdRef = useRef<string | null>(null);

  // Delete confirmation dialog state (reuses DeleteThingConfirm)
  const [deleteTarget, setDeleteTarget] = useState<AttachedFile | null>(null);

  // Focus title input whenever entering inline edit mode
  useEffect(() => {
    if (editingId) {
      editNameRef.current?.focus();
    } else if (returnFocusFileIdRef.current) {
      const id = returnFocusFileIdRef.current;
      returnFocusFileIdRef.current = null;
      const safeId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(id)
          : id.replace(/["\\]/g, '\\$&');
      const btn = document.querySelector<HTMLButtonElement>(`[data-bookmark-edit="${safeId}"]`);
      btn?.focus();
    }
  }, [editingId]);

  // Guaranteed parity between displayed <select> option and submitted destination project
  const resolvedAddProjectId = useMemo(
    () =>
      availableAddProjects.some((p) => p.id === addProjectId)
        ? addProjectId
        : (availableAddProjects[0]?.id ?? ''),
    [availableAddProjects, addProjectId],
  );

  const filteredLinks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return links.filter((f) => {
      if (projectFilter && f.projectId !== projectFilter) return false;
      const topic = (f.topic ?? f.folder ?? '').trim();
      if (topicFilter && topic !== topicFilter) return false;
      if (!q) return true;
      const hay = `${f.name} ${f.location ?? ''} ${topic} ${f.summary ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [links, projectFilter, topicFilter, query]);

  const byProject = useMemo(
    () =>
      data.projects
        .map((p) => ({ project: p, files: filteredLinks.filter((f) => f.projectId === p.id) }))
        .filter((g) => g.files.length > 0),
    [data.projects, filteredLinks],
  );

  const hasFilters = Boolean(query.trim() || projectFilter || topicFilter);

  if (!pluginPrefs.bookmarks) {
    return (
      <MorePage title="Bookmarks">
        <div
          data-plugin-disabled="bookmarks"
          className="ph-panel flex flex-wrap items-center justify-between gap-4 px-5 py-4"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 text-lead font-semibold" style={{ color: 'var(--ink)' }}>
              <Bookmark className="h-4 w-4" style={{ color: 'var(--mute)' }} aria-hidden="true" />
              Bookmarks plugin is turned off
            </div>
            <p className="text-body" style={{ color: 'var(--mute)' }}>
              Turn on the Bookmarks plugin to save, edit, filter, and organize web and cloud links
              across your projects.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              data-plugin-enable="bookmarks"
              onClick={() => {
                void updateUiPreferences(
                  { plugins: { bookmarks: true } },
                  {
                    onLocalApplied: (localPersisted) => {
                      pushToast(
                        localPersisted
                          ? 'Bookmarks plugin enabled'
                          : 'Bookmarks enabled for this session (storage unavailable)',
                        localPersisted ? 'ok' : 'info',
                      );
                    },
                  },
                );
              }}
              className="ph-press inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl px-3 text-body font-semibold hover:opacity-90"
              style={{ background: 'var(--ink)', color: 'var(--bg)' }}
            >
              Enable Bookmarks
            </button>
            <Link
              to="/settings"
              className="inline-flex h-ctl items-center rounded-ctl border px-3 text-body font-semibold no-underline transition hover:bg-[var(--surface-2)]"
              style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
            >
              Settings
            </Link>
          </div>
        </div>
      </MorePage>
    );
  }

  const openQuickAdd = () => {
    addSessionRef.current += 1;
    setAddError(null);
    const defaultProj = availableAddProjects.some((p) => p.id === projectFilter)
      ? projectFilter
      : (availableAddProjects[0]?.id ?? '');
    setAddProjectId(defaultProj);
    setAddTopic(topicFilter || 'Bookmarks');
    setAddOpen(true);
  };

  const resetQuickAdd = () => {
    addSessionRef.current += 1;
    setAddOpen(false);
    setAddUrl('');
    setAddName('');
    setAddSummary('');
    setAddError(null);
  };

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (adding) return;
    const urlCheck = validateBookmarkUrl(addUrl);
    if (!urlCheck.ok) {
      setAddError(urlCheck.error);
      return;
    }
    if (!resolvedAddProjectId) {
      setAddError('Create an active project before saving bookmarks.');
      return;
    }
    const title = addName.trim() || defaultTitleForUrl(urlCheck.url);
    if (title.length > MAX_BOOKMARK_TITLE_LEN) {
      setAddError(`Title must be ${MAX_BOOKMARK_TITLE_LEN} characters or fewer.`);
      return;
    }
    const session = addSessionRef.current;
    setAdding(true);
    setAddError(null);
    try {
      const ok = await addBookmark({
        projectId: resolvedAddProjectId,
        name: title,
        location: urlCheck.normalized,
        topic: addTopic.trim() || 'Bookmarks',
        summary: addSummary.trim() || undefined,
      });
      if (ok && addSessionRef.current === session) {
        pushToast('Bookmark saved', 'ok');
        resetQuickAdd();
      }
    } finally {
      setAdding(false);
    }
  };

  const startEdit = (f: AttachedFile) => {
    if (isPendingBookmarkId(f.id)) return;
    editSessionRef.current += 1;
    setDeleteTarget(null);
    const snap: EditSnapshot = {
      name: f.name,
      url: f.location ?? '',
      topic: (f.topic ?? f.folder ?? 'Bookmarks').trim() || 'Bookmarks',
      summary: f.summary ?? '',
    };
    setEditingId(f.id);
    setEditInitial(snap);
    setEditName(snap.name);
    setEditUrl(snap.url);
    setEditTopic(snap.topic);
    setEditSummary(snap.summary);
    setEditError(null);
  };

  const cancelEdit = (restoreFocusForId?: string) => {
    editSessionRef.current += 1;
    if (restoreFocusForId) returnFocusFileIdRef.current = restoreFocusForId;
    setEditingId(null);
    setEditInitial(null);
    setEditError(null);
  };

  const handleEditSubmit = async (e: FormEvent, fileId: string) => {
    e.preventDefault();
    if (savingEdit || !editInitial) return;

    const patch: { name?: string; location?: string; topic?: string; summary?: string } = {};

    const trimmedName = editName.trim();
    if (trimmedName !== editInitial.name) {
      if (!trimmedName) {
        setEditError('Title is required.');
        return;
      }
      if (trimmedName.length > MAX_BOOKMARK_TITLE_LEN) {
        setEditError(`Title must be ${MAX_BOOKMARK_TITLE_LEN} characters or fewer.`);
        return;
      }
      patch.name = trimmedName;
    }

    const trimmedUrl = editUrl.trim();
    if (trimmedUrl !== editInitial.url.trim()) {
      const urlCheck = validateBookmarkUrl(trimmedUrl);
      if (!urlCheck.ok) {
        setEditError(urlCheck.error);
        return;
      }
      patch.location = urlCheck.normalized;
    }

    const trimmedTopic = editTopic.trim() || 'Bookmarks';
    if (trimmedTopic !== editInitial.topic) {
      patch.topic = trimmedTopic;
    }

    const trimmedSummary = editSummary.trim();
    if (trimmedSummary !== editInitial.summary.trim()) {
      if (trimmedSummary) {
        patch.summary = trimmedSummary;
      }
    }

    if (Object.keys(patch).length === 0) {
      cancelEdit(fileId);
      return;
    }

    const session = editSessionRef.current;
    setSavingEdit(true);
    setEditError(null);
    try {
      const ok = await updateBookmark(fileId, patch);
      if (ok && editSessionRef.current === session) {
        pushToast('Bookmark updated', 'ok');
        returnFocusFileIdRef.current = fileId;
        setEditingId(null);
        setEditInitial(null);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleEditKeyDown = (e: KeyboardEvent, fileId: string) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      cancelEdit(fileId);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    const ok = await removeFile(target.id);
    if (ok) {
      pushToast('Bookmark removed', 'info');
    }
  };

  return (
    <MorePage title="Bookmarks" count={links.length} countTitle={`${links.length} saved web links`}>
      <div
        data-bookmarks-toolbar=""
        className="flex flex-wrap items-center justify-between gap-2 border-b pb-4"
        style={{ borderColor: 'var(--line)' }}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-44 flex-1">
            <Search
              className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5"
              style={{ color: 'var(--mute)' }}
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Filter bookmarks"
              data-bookmarks-search=""
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by title, domain, topic, or note..."
              className="h-ctl w-full rounded-ctl border pr-2.5 pl-8 text-body"
              style={{
                borderColor: 'var(--line-control)',
                background: 'var(--card)',
                color: 'var(--ink)',
              }}
            />
          </div>

          <select
            aria-label="Filter by project"
            data-bookmarks-filter-project=""
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="h-ctl rounded-ctl border px-2 text-body"
            style={{
              borderColor: 'var(--line-control)',
              background: 'var(--card)',
              color: 'var(--ink)',
            }}
          >
            <option value="">All projects</option>
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          {topics.length > 0 && (
            <select
              aria-label="Filter by topic"
              data-bookmarks-filter-topic=""
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value)}
              className="h-ctl rounded-ctl border px-2 text-body"
              style={{
                borderColor: 'var(--line-control)',
                background: 'var(--card)',
                color: 'var(--ink)',
              }}
            >
              <option value="">All topics</option>
              {topics.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}

          {hasFilters && (
            <button
              type="button"
              data-bookmarks-clear-filters=""
              onClick={() => {
                setQuery('');
                setProjectFilter('');
                setTopicFilter('');
              }}
              className="h-ctl cursor-pointer rounded-ctl px-2 text-small font-semibold hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              Clear
            </button>
          )}
        </div>

        <button
          type="button"
          data-bookmark-add-toggle=""
          disabled={availableAddProjects.length === 0}
          onClick={() => (addOpen ? resetQuickAdd() : openQuickAdd())}
          className="ph-press inline-flex h-ctl shrink-0 cursor-pointer items-center gap-1.5 rounded-ctl px-3 text-body font-semibold hover:opacity-90 disabled:opacity-50"
          style={{ background: 'var(--ink)', color: 'var(--bg)' }}
        >
          {addOpen ? (
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {addOpen ? 'Close' : 'Add bookmark'}
        </button>
      </div>

      {addOpen && (
        <form
          data-bookmark-add-form=""
          onSubmit={(e) => void handleAddSubmit(e)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              resetQuickAdd();
            }
          }}
          className="ph-panel space-y-3 p-4"
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="space-y-1">
              <span className="block text-small font-semibold" style={{ color: 'var(--mute)' }}>
                URL
              </span>
              <input
                type="url"
                required
                autoFocus
                maxLength={MAX_BOOKMARK_URL_LEN}
                data-bookmark-add-url=""
                value={addUrl}
                onChange={(e) => setAddUrl(e.target.value)}
                placeholder="https://docs.example.com/guide"
                className="h-ctl w-full rounded-ctl border px-2.5 text-body"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-small font-semibold" style={{ color: 'var(--mute)' }}>
                Title (optional)
              </span>
              <input
                type="text"
                maxLength={MAX_BOOKMARK_TITLE_LEN}
                data-bookmark-add-name=""
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                placeholder="API reference"
                className="h-ctl w-full rounded-ctl border px-2.5 text-body"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              />
            </label>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="space-y-1">
              <span className="block text-small font-semibold" style={{ color: 'var(--mute)' }}>
                Project
              </span>
              <select
                data-bookmark-add-project=""
                value={resolvedAddProjectId}
                onChange={(e) => setAddProjectId(e.target.value)}
                className="h-ctl w-full rounded-ctl border px-2 text-body"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              >
                {availableAddProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="block text-small font-semibold" style={{ color: 'var(--mute)' }}>
                Topic
              </span>
              <input
                type="text"
                data-bookmark-add-topic=""
                value={addTopic}
                onChange={(e) => setAddTopic(e.target.value)}
                placeholder="Bookmarks"
                className="h-ctl w-full rounded-ctl border px-2.5 text-body"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-small font-semibold" style={{ color: 'var(--mute)' }}>
                Note (optional)
              </span>
              <input
                type="text"
                data-bookmark-add-summary=""
                value={addSummary}
                onChange={(e) => setAddSummary(e.target.value)}
                placeholder="Why this link matters"
                className="h-ctl w-full rounded-ctl border px-2.5 text-body"
                style={{
                  borderColor: 'var(--line-control)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              />
            </label>
          </div>
          {addError && (
            <p role="alert" className="text-small font-semibold" style={{ color: 'var(--danger)' }}>
              {addError}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={resetQuickAdd}
              className="h-ctl cursor-pointer rounded-ctl border px-3 text-body font-semibold transition hover:bg-[var(--surface-2)]"
              style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              data-bookmark-add-submit=""
              disabled={adding || !resolvedAddProjectId}
              className="ph-press h-ctl cursor-pointer rounded-ctl px-3 text-body font-semibold hover:opacity-90 disabled:opacity-60"
              style={{ background: 'var(--ink)', color: 'var(--bg)' }}
            >
              {adding ? 'Saving…' : 'Save bookmark'}
            </button>
          </div>
        </form>
      )}

      {links.length === 0 && <EmptyLine text="No saved web links yet" />}
      {links.length > 0 && byProject.length === 0 && (
        <EmptyLine text="No bookmarks match the current filter" />
      )}

      {byProject.map(({ project, files }) => (
        <MoreSection
          key={project.id}
          title={project.name}
          side={
            <span className="tabular text-small font-normal" style={{ color: 'var(--mute)' }}>
              {files.length}
            </span>
          }
        >
          {files.map((f) => {
            const cloud =
              (f.locationType ?? inferFileLocationType(f.location, f.hasContent)) === 'cloud';
            const topic = (f.topic ?? f.folder ?? '').trim();
            const isPending = isPendingBookmarkId(f.id);
            const isEditing = editingId === f.id;

            if (isEditing) {
              return (
                <form
                  key={f.id}
                  data-bookmark={f.id}
                  data-bookmark-edit-form={f.id}
                  onSubmit={(e) => void handleEditSubmit(e, f.id)}
                  onKeyDown={(e) => handleEditKeyDown(e, f.id)}
                  className="space-y-2.5 py-3"
                >
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    <input
                      ref={editNameRef}
                      type="text"
                      aria-label="Bookmark title"
                      data-bookmark-edit-name=""
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="h-ctl rounded-ctl border px-2.5 text-body"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--card)',
                        color: 'var(--ink)',
                      }}
                    />
                    <input
                      type="url"
                      aria-label="Bookmark URL"
                      maxLength={MAX_BOOKMARK_URL_LEN}
                      data-bookmark-edit-url=""
                      value={editUrl}
                      onChange={(e) => setEditUrl(e.target.value)}
                      className="h-ctl rounded-ctl border px-2.5 text-body"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--card)',
                        color: 'var(--ink)',
                      }}
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    <input
                      type="text"
                      aria-label="Bookmark topic"
                      data-bookmark-edit-topic=""
                      value={editTopic}
                      onChange={(e) => setEditTopic(e.target.value)}
                      placeholder="Topic"
                      className="h-ctl rounded-ctl border px-2.5 text-body"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--card)',
                        color: 'var(--ink)',
                      }}
                    />
                    <input
                      type="text"
                      aria-label="Bookmark note"
                      data-bookmark-edit-summary=""
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                      placeholder="Short note"
                      className="h-ctl rounded-ctl border px-2.5 text-body"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--card)',
                        color: 'var(--ink)',
                      }}
                    />
                  </div>
                  {editError && (
                    <p role="alert" className="text-small font-semibold" style={{ color: 'var(--danger)' }}>
                      {editError}
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => cancelEdit(f.id)}
                      className="h-ctl-sm cursor-pointer rounded-ctl border px-2.5 text-small font-semibold transition hover:bg-[var(--surface-2)]"
                      style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      data-bookmark-edit-save=""
                      disabled={savingEdit}
                      className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl px-2.5 text-small font-semibold hover:opacity-90 disabled:opacity-60"
                      style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      Save
                    </button>
                  </div>
                </form>
              );
            }

            return (
              <div
                key={f.id}
                data-bookmark={f.id}
                data-bookmark-pending={isPending ? '1' : undefined}
                className="flex min-h-11 items-center gap-3 py-1.5 text-body"
              >
                <span
                  className="grid w-5 shrink-0 place-items-center"
                  style={{ color: 'var(--mute)' }}
                  title={cloud ? 'Cloud file' : 'Web page'}
                >
                  {cloud ? (
                    <Cloud className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Globe className="h-4 w-4" aria-hidden="true" />
                  )}
                </span>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => openFilePreview(f.id)}
                  title={f.summary}
                  className="min-w-0 flex-1 cursor-pointer truncate text-left font-semibold hover:underline disabled:cursor-default disabled:no-underline disabled:opacity-70"
                  style={{ color: 'var(--ink)' }}
                >
                  {f.name}
                </button>
                {topic && (
                  <span
                    className="hidden max-w-28 shrink-0 truncate rounded-ctl px-1.5 py-0.5 text-small lg:inline"
                    style={{ background: 'var(--surface-2)', color: 'var(--mute)' }}
                    title={`Topic: ${topic}`}
                  >
                    {topic}
                  </span>
                )}
                <span
                  className="hidden w-48 shrink-0 truncate text-small md:inline"
                  style={{ color: 'var(--mute)' }}
                  title={f.location}
                >
                  {hostOf(f.location!)}
                </span>
                <span
                  className="tabular w-16 shrink-0 text-right text-small"
                  style={{ color: 'var(--mute)' }}
                  title={isPending ? 'Saving…' : `Saved ${formatShortDate(f.updatedAt)}`}
                >
                  {isPending ? 'Saving…' : formatShortDate(f.updatedAt)}
                </span>
                <span className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => openFilePreview(f.id)}
                    title="Preview"
                    aria-label={`Preview ${f.name}`}
                    className="ph-icon-btn"
                  >
                    <Eye className="h-3.5 w-3.5" />
                  </button>
                  <a
                    href={f.location}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open the link in a new tab"
                    aria-label={`Open ${f.name} in a new tab`}
                    className="ph-icon-btn"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                  <button
                    type="button"
                    disabled={isPending}
                    data-bookmark-edit={f.id}
                    onClick={() => startEdit(f)}
                    title="Edit bookmark"
                    aria-label={`Edit ${f.name}`}
                    className="ph-icon-btn"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={isPending}
                    data-bookmark-delete={f.id}
                    onClick={() => {
                      setEditingId(null);
                      setDeleteTarget(f);
                    }}
                    title="Delete bookmark"
                    aria-label={`Delete ${f.name}`}
                    className="ph-icon-btn"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              </div>
            );
          })}
        </MoreSection>
      ))}

      {deleteTarget && (
        <DeleteThingConfirm
          kind="file"
          title={deleteTarget.name}
          detail={deleteDetailForBookmark(data, deleteTarget)}
          onCancel={() => setDeleteTarget(null)}
          onArchive={null}
          onDelete={() => void handleDeleteConfirm()}
        />
      )}
    </MorePage>
  );
}
