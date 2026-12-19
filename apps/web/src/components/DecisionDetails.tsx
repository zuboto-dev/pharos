import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Ban,
  Check,
  Clock,
  FileText,
  Hash,
  Maximize2,
  MessageSquareText,
  Paperclip,
  PencilLine,
  RotateCcw,
  Scale,
  ThumbsUp,
  X,
} from 'lucide-react';
import { Link } from 'react-router';
import {
  computeConnections,
  resolveMentions,
  type AttachedFile,
  type Decision,
  type DecisionOption,
  type PharosDocument,
} from '@pharos/schema';
import { DECISION_TONE } from '../lib/counts';
import { contextLines, reportFirstImageSrc, reportSectionTitles } from '../lib/decisionDetails';
import { agentsInWorkspace } from '../lib/people';
import { useWorkspace } from '../state/workspace';
import { ConnectedStrip } from './ConnectedStrip';
import { CopyReferenceButton } from './CopyReferenceButton';
import { DateChip } from './DateChip';
import { fileContentUrl, useOpenFile } from './FilePreviewDrawer';
import { reportPictureDoc } from './DecisionPicture';
import { ChoiceNoteBox, DecisionComments, asksForChanges, useDecisionThread } from './DecisionNote';
import { ImageViewer, type ViewerImage } from './ImageViewer';
import { ProjectIcon } from './ProjectIcon';
import { Spinner } from './WorkingSign';

const LABEL = 'ph-heading';

type NoteMode = 'changes' | 'decline' | null;

/** Every button in the answer bar is 32 px high (the shared scale) and never sizes to its words. */
const BAR_ICON = {
  height: 'var(--spacing-ctl)',
  width: 'var(--spacing-ctl)',
  minWidth: 'var(--spacing-ctl)',
  padding: 0,
} as const;
const BAR_ICON_ON = { borderColor: 'var(--accent)', color: 'var(--accent)' } as const;
const BAR_PRIMARY = { height: 'var(--spacing-ctl)', width: 112 } as const;

/** Full words of one option, joined cleanly for plain-text callers. */
export function optionTooltip(opt: DecisionOption): string {
  return [
    opt.label,
    opt.summary,
    opt.tradeoff ? `Trade-off: ${opt.tradeoff}` : '',
    opt.recommended ? 'Recommended by the agent' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * One option as a full-width readable row: a radio mark, the complete label, summary and
 * trade-off without truncation, and the recommended mark centered in a fixed spot at the end.
 * Open decisions: a button that marks the row. Answered: the same row, with the chosen one marked.
 */
export function OptionRow({
  option: opt,
  open,
  selected,
  disabled,
  onSelect,
}: {
  option: DecisionOption;
  open: boolean;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const tone = open ? 'var(--accent)' : 'var(--ok)';
  const content = (
    <>
      <span
        aria-hidden={open ? 'true' : undefined}
        role={open ? undefined : selected ? 'img' : undefined}
        aria-label={!open && selected ? 'Your choice' : undefined}
        title={!open && selected ? 'Your choice' : undefined}
        data-option-mark={selected ? 'on' : 'off'}
        className="grid h-4 w-4 shrink-0 place-items-center rounded-full border-[1.5px]"
        style={{ borderColor: selected ? tone : 'var(--line-strong)' }}
      >
        {selected && <span className="h-2 w-2 rounded-full" style={{ background: tone }} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="break-words text-body font-semibold leading-snug" data-option-label>
          {opt.label}
        </span>
        <span
          className="break-words text-body leading-snug text-[var(--mute)]"
          data-option-summary
        >
          {opt.summary}
        </span>
        {opt.tradeoff && (
          <span
            className="flex items-start gap-1 break-words text-small leading-snug text-[var(--mute)]"
            data-option-tradeoff
          >
            <Scale
              className="mt-0.5 h-3 w-3 shrink-0 text-[var(--faint)]"
              aria-label="Trade-off"
              role="img"
            />
            <span className="min-w-0">{opt.tradeoff}</span>
          </span>
        )}
      </span>
      <span
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
        data-option-recommended
      >
        {opt.recommended && (
          <span
            title="Recommended by the agent"
            aria-label="Recommended by the agent"
            role="img"
            className="inline-flex"
          >
            <ThumbsUp className="h-3.5 w-3.5 text-[var(--ok)] opacity-80" aria-hidden="true" />
          </span>
        )}
      </span>
    </>
  );
  const box =
    'flex min-h-16 w-full min-w-0 items-center gap-2.5 rounded-ctl border px-3 py-2.5 text-left';
  const style = {
    borderColor: selected ? tone : 'var(--line)',
    background: selected ? 'var(--surface-2)' : 'var(--card)',
    color: 'var(--ink)',
  };
  if (!open) {
    return (
      <div
        data-details-option={opt.id}
        data-recommended={opt.recommended ? 'true' : undefined}
        data-option-row
        className={box}
        style={style}
      >
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      aria-pressed={selected}
      aria-label={`Choose ${opt.label}`}
      title={selected ? `Selected: ${opt.label}` : `Select ${opt.label}`}
      data-answer-option={opt.id}
      data-details-option={opt.id}
      data-recommended={opt.recommended ? 'true' : undefined}
      data-option-row
      className={`${box} cursor-pointer transition hover:border-[var(--accent)] disabled:cursor-wait disabled:opacity-60`}
      style={style}
    >
      {content}
    </button>
  );
}

/** The answer's state with who gave it, for the answer icon's tooltip ("Decided by you"). */
function answeredBy(decision: Decision): string {
  const state =
    decision.status === 'decided' ? 'Decided' : decision.status === 'declined' ? 'Declined' : 'Deferred';
  const who =
    decision.decidedBy === 'owner'
      ? ' by you'
      : decision.decidedBy === 'agent'
        ? ' by an agent'
        : decision.decidedBy === 'sample'
          ? ' (sample answer)'
          : '';
  return `${state}${who}`;
}

/** Escape closes the panel, unless another window (picture, file, request) is open over it. */
function useEscapeToClose(onClose: () => void, blocked: boolean) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || blocked) return;
      if (document.querySelector('[aria-modal="true"]:not([data-decision-details])')) return;
      ref.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [blocked]);
}

export function BigPicture({
  doc,
  onZoom,
  image,
}: {
  doc: PharosDocument;
  onZoom?: () => void;
  /** The report's first picture when it is an embedded image: shown whole at full width. */
  image?: ViewerImage | null;
}) {
  const { theme } = useWorkspace();
  const pictureDoc = useMemo(() => reportPictureDoc(doc.html, theme), [doc.html, theme]);
  if (!pictureDoc) {
    return (
      <Link
        to={`/projects/${doc.projectId}/docs/${doc.id}`}
        title={`Open report: ${doc.title}`}
        data-details-picture="preview"
        className="block border-t border-b py-2.5 text-inherit no-underline transition hover:text-[var(--accent)]"
        style={{ borderColor: 'var(--line)' }}
      >
        <span className="block truncate text-body font-semibold">{doc.title}</span>
        <span className="mt-1 block text-body leading-snug text-[var(--mute)]">{doc.takeaway}</span>
      </Link>
    );
  }
  // An embedded image shows whole at the panel's width; a chart keeps its fitted frame
  const frame = image ? (
    <img
      src={image.src}
      alt={image.alt || `First picture in ${doc.title}`}
      draggable={false}
      className="block h-auto w-full"
    />
  ) : (
    <iframe
      title={`First picture in ${doc.title}`}
      sandbox=""
      srcDoc={pictureDoc}
      tabIndex={-1}
      aria-hidden="true"
      className="pointer-events-none block h-[200px] w-full border-0"
    />
  );
  const box = `group relative block w-full overflow-hidden rounded-box border ${
    image ? 'p-0' : 'p-2'
  } transition hover:border-[var(--accent)]`;
  const style = { borderColor: 'var(--line)', background: 'var(--card)' };
  const corner = (
    <span
      className="ph-icon-btn absolute right-2 top-2 opacity-80 group-hover:opacity-100"
      style={{ background: 'var(--card)' }}
      aria-hidden="true"
    >
      {onZoom ? <Maximize2 className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />}
    </span>
  );
  if (onZoom) {
    return (
      <button
        type="button"
        onClick={onZoom}
        title="Open picture full size"
        aria-label="Open picture full size"
        data-details-picture="image"
        className={`${box} cursor-zoom-in`}
        style={style}
      >
        {frame}
        {corner}
      </button>
    );
  }
  return (
    <Link
      to={`/projects/${doc.projectId}/docs/${doc.id}`}
      title={`Open report: ${doc.title}`}
      aria-label={`Open report: ${doc.title}`}
      data-details-picture="report"
      className={box}
      style={style}
    >
      {frame}
      {corner}
    </Link>
  );
}

/** An attached picture file with the address of its bytes. */
export interface DecisionPicture {
  file: AttachedFile;
  src: string;
}

/**
 * The decision's attached pictures, first in the panel: each one at the panel's full width, one
 * per row, whole (never cut), with the file's summary under it. A click or Enter opens it full
 * screen; the paperclip opens the file's own preview.
 */
export function DecisionPictures({
  pictures,
  onOpen,
  onOpenFile,
}: {
  pictures: DecisionPicture[];
  onOpen: (index: number) => void;
  onOpenFile: (fileId: string) => void;
}) {
  return (
    <section aria-label="Pictures" data-details-pictures className="flex flex-col gap-4">
      {pictures.map(({ file, src }, i) => (
        <figure key={file.id} className="m-0 flex w-full flex-col gap-1.5" data-details-figure={file.id}>
          <button
            type="button"
            onClick={() => onOpen(i)}
            title={`Open full screen: ${file.name}`}
            aria-label={`Open picture full screen: ${file.summary}`}
            data-details-image={file.id}
            className="group relative block w-full cursor-zoom-in overflow-hidden rounded-box border p-0 transition hover:border-[var(--accent)]"
            style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
          >
            <img
              src={src}
              alt={file.summary}
              draggable={false}
              className="block h-auto w-full"
              data-details-image-img
            />
            <span
              className="ph-icon-btn absolute right-2 top-2 opacity-80 group-hover:opacity-100"
              style={{ background: 'var(--card)' }}
              aria-hidden="true"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </span>
          </button>
          <figcaption className="flex min-w-0 items-start gap-2">
            <span
              className="min-w-0 flex-1 text-small leading-snug text-[var(--mute)]"
              data-details-caption
            >
              {file.summary}
            </span>
            <button
              type="button"
              onClick={() => onOpenFile(file.id)}
              title={`Open ${file.name}`}
              aria-label={`Open ${file.name}`}
              className="ph-icon-btn shrink-0"
            >
              <Paperclip className="h-3.5 w-3.5" />
            </button>
          </figcaption>
        </figure>
      ))}
    </section>
  );
}

interface DecisionDetailsProps {
  decision: Decision;
  onClose: () => void;
  /** Opens a connected task on this page; without it the task opens on its project map. */
  onOpenTask?: (taskId: string) => void;
}

/** Everything about one decision, with the choice at the bottom. */
export function DecisionDetailsBody({ decision, onClose, onOpenTask }: DecisionDetailsProps) {
  const {
    data,
    today,
    connectionMode,
    getProject,
    getDocument,
    loadDocumentHtml,
    answerDecision,
    addThreadComment,
    deferDecision,
    declineDecision,
    reopenDecision,
    mentionGroups,
    mentionGroupsLoaded,
    pushToast,
    isPending,
  } = useWorkspace();
  const openFilePreview = useOpenFile();
  const [submittingChange, setSubmittingChange] = useState(false);
  const submittingChangeRef = useRef(false);
  const changeReqSeqRef = useRef(0);
  const busy = isPending(`decision:${decision.id}`) || submittingChange;
  const thread = useDecisionThread(decision);
  const isOpen = decision.status === 'open';
  const projectKnownTargets = useMemo(() => {
    const names: string[] = [];
    for (const item of data.items) {
      if (item.projectId !== decision.projectId) continue;
      if (item.assignee) names.push(item.assignee);
      if (item.claimedBy) names.push(item.claimedBy);
      for (const r of item.reviewers ?? []) names.push(r);
    }
    for (const a of agentsInWorkspace(data)) {
      names.push(a.target);
    }
    return names;
  }, [data, decision.projectId]);
  // A click on a row only marks it; "Choose" in the bar sends it.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedOption = decision.options.find((o) => o.id === selectedId);
  // "Ask for changes" (or a row that asks for changes) and "Decline" open one reason box; the
  // reason is sent with the answer and as a comment in the decision's thread, for the agent.
  const [noteMode, setNoteMode] = useState<NoteMode>(null);
  const [note, setNote] = useState('');
  // True when a row that asks for changes opened the box (not the "Ask for changes" button)
  const [noteByRow, setNoteByRow] = useState(false);
  const closeNote = () => {
    setNoteMode(null);
    setNote('');
    setNoteByRow(false);
  };
  useEffect(
    () => () => {
      changeReqSeqRef.current += 1;
      submittingChangeRef.current = false;
    },
    [],
  );
  // A new decision or state (answered, deferred, reopened, or changed on the server) starts fresh
  useEffect(() => {
    changeReqSeqRef.current += 1;
    submittingChangeRef.current = false;
    setSubmittingChange(false);
    setSelectedId(null);
    setNoteMode(null);
    setNote('');
    setNoteByRow(false);
  }, [decision.id, decision.status]);
  const select = (optId: string) => {
    const opt = decision.options.find((o) => o.id === optId);
    if (!opt) return;
    setSelectedId(optId);
    if (asksForChanges(opt)) {
      if (noteMode !== 'changes') {
        setNoteMode('changes');
        setNote('');
        setNoteByRow(true);
      }
    } else if (noteMode === 'changes' && noteByRow) {
      closeNote();
    }
  };
  const choose = () => {
    if (!selectedOption || busy) return;
    const reason = noteMode === 'changes' ? note.trim() : '';
    // The reason also stays the answer's note, which agents already read with the decision.
    answerDecision(decision.id, selectedOption.id, reason || undefined);
    if (reason) void addThreadComment(thread.target, `${selectedOption.label}: ${reason}`, 'all');
    closeNote();
    setSelectedId(null);
  };
  const sendChangeRequest = async () => {
    const reason = note.trim();
    if (!reason || busy || submittingChangeRef.current) return;
    const seq = ++changeReqSeqRef.current;
    submittingChangeRef.current = true;
    setSubmittingChange(true);
    const resolved = resolveMentions(reason, {
      author: 'owner',
      knownTargets: projectKnownTargets,
      groups: mentionGroups,
    });
    // If custom mention groups haven't finished loading yet on a live server and the draft has an
    // unresolved @token (e.g. a custom @group), omit `to` so the server resolves it rather than
    // broadcasting to `'all'`.
    const deferToServerResolution =
      connectionMode === 'server' &&
      !mentionGroupsLoaded &&
      !resolved.to &&
      resolved.unresolvedTokens.length > 0;
    const recipient = deferToServerResolution ? undefined : resolved.to || 'all';
    try {
      const saved = await addThreadComment(
        thread.target,
        `Changes requested: ${reason}`,
        recipient,
      );
      if (changeReqSeqRef.current !== seq) return;
      if (saved) {
        closeNote();
        pushToast('Change request sent');
      }
    } finally {
      if (changeReqSeqRef.current === seq) {
        submittingChangeRef.current = false;
        setSubmittingChange(false);
      }
    }
  };
  const askForChanges = () => {
    if (noteMode === 'changes') {
      closeNote();
      return;
    }
    // With no row marked yet, the option that already asks for changes is the natural pick
    if (!selectedOption) {
      const changeOption = decision.options.find((o) => asksForChanges(o));
      if (changeOption) setSelectedId(changeOption.id);
    }
    setNoteMode('changes');
    setNote('');
    setNoteByRow(false);
  };
  const decline = () => {
    if (noteMode !== 'decline') {
      setNoteMode('decline');
      setNote('');
      return;
    }
    // Second press (or Send): decline, with the reason when one was written
    const reason = note.trim();
    declineDecision(decision.id, reason || undefined);
    if (reason) void addThreadComment(thread.target, `Declined: ${reason}`, 'all');
    closeNote();
    setSelectedId(null);
  };
  // The full-screen picture: the report's picture, or one of the attached pictures
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  useEscapeToClose(onClose, viewer !== null);

  const project = getProject(decision.projectId);
  const report = decision.documentId ? getDocument(decision.documentId) : undefined;
  useEffect(() => {
    if (report?.htmlOmitted && !report.html && connectionMode === 'server') {
      void loadDocumentHtml(report.id);
    }
  }, [report?.id, report?.htmlOmitted, report?.html, connectionMode, loadDocumentHtml]);
  // In the order the agent attached them
  const files = decision.sourceFileIds.flatMap((id) => data.files.filter((f) => f.id === id));
  // Attached pictures whose bytes the server holds lead the panel; other files stay as chips
  const pictures: DecisionPicture[] = files.flatMap((file) => {
    const src = file.fileType === 'image' ? fileContentUrl(file, connectionMode) : null;
    return src ? [{ file, src }] : [];
  });
  const chipFiles = files.filter((f) => !pictures.some((p) => p.file.id === f.id));
  const pictureImages: ViewerImage[] = pictures.map((p) => ({ src: p.src, alt: p.file.summary }));
  const lines = useMemo(() => contextLines(decision.context), [decision.context]);
  const sections = useMemo(
    () => (report ? (report.sectionTitles ?? reportSectionTitles(report.html)) : []),
    [report],
  );
  const image = useMemo(() => (report ? reportFirstImageSrc(report.html) : null), [report]);
  const chosen = decision.options.find((o) => o.id === decision.chosenOptionId);
  const reportPath = report ? `/projects/${decision.projectId}/docs/${report.id}` : null;
  // The report, tasks and sources connected to this decision, from the one connection graph
  const connections = useMemo(
    () => computeConnections(data, { kind: 'decision', id: decision.id }),
    [data, decision.id],
  );
  // Files attached to the decision already show above (pictures, chips); the list adds the rest
  const shownFileIds = new Set(files.map((f) => f.id));

  return (
    <>
      <div
        className="flex shrink-0 items-center gap-2 border-b px-4 py-3"
        style={{ borderColor: 'var(--line)' }}
      >
        {/* Narrow windows: the panel covers the list, so it offers a way back */}
        <span className="inline-flex shrink-0 lg:hidden">
          <button
            type="button"
            onClick={onClose}
            title="Back to the list"
            aria-label="Back to the list"
            className="ph-icon-btn"
            data-details-back
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
        </span>
        {project && (
          <Link
            to={`/projects/${project.id}`}
            title={`Open ${project.name}`}
            className="flex min-w-0 items-center gap-1.5 text-body font-semibold text-[var(--mute)] no-underline hover:text-[var(--accent)]"
          >
            <ProjectIcon project={project} size="sm" />
            <span className="truncate">{project.name}</span>
          </Link>
        )}
        <span className="flex-1" />
        {decision.dueDate && <DateChip date={decision.dueDate} today={today} kind="due" />}
        {report && reportPath && (
          <Link
            to={reportPath}
            title={`Open report: ${report.title}`}
            aria-label={`Open report: ${report.title}`}
            className="ph-icon-btn shrink-0"
          >
            <FileText className="h-3.5 w-3.5" />
          </Link>
        )}
        <CopyReferenceButton kind="decision" id={decision.id} />
        <span className="hidden shrink-0 lg:inline-flex">
          <button
            type="button"
            onClick={onClose}
            title="Close details"
            aria-label="Close details"
            className="ph-icon-btn"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      </div>

      <div className="ph-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <h2 className="text-lead font-bold leading-snug">{decision.title}</h2>

        {pictures.length > 0 ? (
          <DecisionPictures
            pictures={pictures}
            onOpen={(index) => setViewer({ images: pictureImages, index })}
            onOpenFile={openFilePreview}
          />
        ) : (
          report && (
            <BigPicture
              doc={report}
              image={image}
              onZoom={image ? () => setViewer({ images: [image], index: 0 }) : undefined}
            />
          )
        )}

        <section aria-label="Background">
          <h3 className={LABEL}>Background</h3>
          <ul data-details-context className="mt-1.5 space-y-1">
            {lines.map((line, i) => (
              <li key={i} className="flex gap-2 text-body leading-snug">
                <span
                  aria-hidden="true"
                  className="mt-[7px] h-1.5 w-1.5 shrink-0"
                  style={{ background: line.bullet ? 'var(--ink)' : 'var(--line-strong)' }}
                />
                <span className="min-w-0 break-words">{line.text}</span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Options">
          <h3 className={`${LABEL} flex items-baseline gap-2`}>
            Options
            <span className="tabular font-normal" style={{ color: 'var(--mute)' }}>
              {decision.options.length}
            </span>
          </h3>
          <div className="mt-1.5 flex flex-col gap-1.5" data-answer-options>
            {decision.options.map((opt) => (
              <OptionRow
                key={opt.id}
                option={opt}
                open={isOpen}
                selected={isOpen ? opt.id === selectedId : opt.id === decision.chosenOptionId}
                disabled={busy}
                onSelect={() => select(opt.id)}
              />
            ))}
          </div>
          {chipFiles.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Evidence files">
              {chipFiles.map((file) => (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => openFilePreview(file.id)}
                  title={`Open ${file.name}`}
                  className="inline-flex h-ctl-sm max-w-[240px] cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-normal transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  style={{ borderColor: 'var(--line)', color: 'var(--mute)' }}
                >
                  <Paperclip className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{file.name}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <ConnectedStrip
          connections={connections}
          layout="list"
          surface="decision"
          onOpenFile={openFilePreview}
          hideFileIds={shownFileIds}
          onOpenTask={onOpenTask}
        />

        {report && reportPath && sections.length > 0 && (
          <section aria-label="Report sections">
            <h3 className={`${LABEL} flex items-center gap-1.5`}>
              <span className="min-w-0 truncate" title={report.title}>
                {report.title}
              </span>
            </h3>
            <ul className="mt-1.5 grid gap-0.5" data-details-sections>
              {sections.map((title, i) => (
                <li key={`${i}-${title}`}>
                  <Link
                    to={`${reportPath}?section=${encodeURIComponent(title)}`}
                    title={`Open the report at: ${title}`}
                    className="flex items-center gap-1.5 rounded-ctl px-1.5 py-1 text-body text-inherit no-underline hover:bg-[var(--surface-2)] hover:text-[var(--accent)]"
                  >
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                    <ArrowRight
                      className="h-3 w-3 shrink-0 text-[var(--faint)]"
                      aria-hidden="true"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <DecisionComments decision={decision} />
      </div>

      <div
        data-details-choose
        className="shrink-0 space-y-2 border-t px-5 py-3"
        style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
      >
        {isOpen ? (
          <>
            {noteMode && (
              <ChoiceNoteBox
                key={noteMode}
                optionLabel={noteMode === 'changes' ? (selectedOption?.label ?? null) : null}
                label={
                  noteMode === 'changes'
                    ? selectedOption
                      ? 'Reason'
                      : 'What should change'
                    : 'Reason for declining'
                }
                sendLabel={
                  noteMode === 'changes' && !selectedOption ? 'Send change request' : undefined
                }
                value={note}
                onChange={setNote}
                onSend={
                  noteMode === 'changes'
                    ? selectedOption
                      ? choose
                      : () => void sendChangeRequest()
                    : decline
                }
                onCancel={closeNote}
                busy={busy}
              />
            )}
            <div data-answer-bar className="flex items-center gap-2">
              <button
                type="button"
                onClick={choose}
                disabled={busy || !selectedOption}
                title={selectedOption ? `Choose ${selectedOption.label}` : 'Pick an option first'}
                aria-label="Choose"
                data-answer-action="choose"
                className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-ctl border text-body font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  ...BAR_PRIMARY,
                  borderColor: 'var(--accent)',
                  background: 'var(--accent)',
                  color: 'var(--card)',
                }}
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Choose
              </button>
              <span className="flex-1" />
              {busy && <Spinner label="Saving" className="text-[var(--mute)]" />}
              <button
                type="button"
                onClick={askForChanges}
                disabled={busy}
                title="Ask for changes"
                aria-label="Ask for changes"
                aria-pressed={noteMode === 'changes'}
                data-answer-action="changes"
                className="ph-icon-btn shrink-0"
                style={noteMode === 'changes' ? { ...BAR_ICON, ...BAR_ICON_ON } : BAR_ICON}
              >
                <PencilLine className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  closeNote();
                  deferDecision(decision.id);
                }}
                disabled={busy}
                title="Defer"
                aria-label="Defer"
                data-answer-action="defer"
                className="ph-icon-btn shrink-0"
                style={BAR_ICON}
              >
                <Clock className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={decline}
                disabled={busy}
                title={noteMode === 'decline' ? 'Decline now (the reason is optional)' : 'Decline'}
                aria-label="Decline"
                aria-pressed={noteMode === 'decline'}
                data-answer-action="decline"
                className="ph-icon-btn shrink-0 hover:!text-[var(--danger)]"
                style={
                  noteMode === 'decline'
                    ? { ...BAR_ICON, borderColor: 'var(--danger)', color: 'var(--danger)' }
                    : BAR_ICON
                }
              >
                <Ban className="h-4 w-4" />
              </button>
            </div>
          </>
        ) : (
          <div data-details-answer className="space-y-1.5 text-body">
            <div className="flex min-w-0 items-start gap-2">
              <span className="mt-0.5 inline-flex shrink-0">
                {decision.status === 'decided' && chosen ? (
                  <span
                    title={`${answeredBy(decision)}: ${chosen.label}`}
                    aria-label={answeredBy(decision)}
                    role="img"
                    className="inline-flex"
                  >
                    <Check
                      className="h-4 w-4 shrink-0"
                      style={{ color: 'var(--ok)' }}
                      aria-hidden="true"
                    />
                  </span>
                ) : (
                  <span
                    title={answeredBy(decision)}
                    aria-label={answeredBy(decision)}
                    role="img"
                    className="inline-flex"
                  >
                    {decision.status === 'declined' ? (
                      <X className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                    ) : (
                      <Clock className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                    )}
                  </span>
                )}
              </span>
              <span
                className="min-w-0 flex-1 break-words font-semibold leading-snug"
                style={{ color: chosen ? 'var(--ok)' : 'var(--mute)' }}
              >
                {chosen ? chosen.label : decision.status === 'declined' ? 'Declined' : 'Deferred'}
              </span>
              {busy && <Spinner label="Saving" className="text-[var(--mute)]" />}
              <button
                type="button"
                onClick={() => reopenDecision(decision.id)}
                disabled={busy}
                title={chosen ? 'Change decision' : 'Reopen decision'}
                aria-label={chosen ? 'Change decision' : 'Reopen decision'}
                className="ph-icon-btn shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>
            {/* An older note not already in the thread */}
            {decision.ownerNote && !thread.comments.some((c) => c.body.endsWith(decision.ownerNote!)) && (
              <div
                data-details-owner-note
                className="flex min-w-0 items-start gap-1.5 pl-6 text-small leading-snug text-[var(--mute)]"
              >
                <MessageSquareText className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{decision.ownerNote}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {viewer && (
        <ImageViewer
          images={viewer.images}
          startIndex={viewer.index}
          onClose={() => setViewer(null)}
        />
      )}
    </>
  );
}

/**
 * The decision panel beside the Inbox list. On narrow windows it covers the list,
 * with a back icon.
 */
export function DecisionDetailsPanel({ decision, onClose }: DecisionDetailsProps) {
  return (
    <aside
      role="region"
      aria-label={`Decision details: ${decision.title}`}
      data-decision-details={decision.id}
      // Below the sticky top bar (52px and its line): the answer row stays on screen
      className="fixed inset-0 z-40 flex flex-col lg:sticky lg:inset-auto lg:top-[69px] lg:z-auto lg:h-[calc(100vh-165px)] lg:rounded-box lg:border"
      style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
    >
      <DecisionDetailsBody decision={decision} onClose={onClose} />
    </aside>
  );
}

/** The same panel as a drawer over a page (report page, project page). */
export function DecisionDetailsDrawer({ decision, onClose, onOpenTask }: DecisionDetailsProps) {
  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/35"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Decision details: ${decision.title}`}
        data-decision-details={decision.id}
        className="flex h-full w-full max-w-[640px] flex-col border-l ph-pop"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
      >
        <DecisionDetailsBody decision={decision} onClose={onClose} onOpenTask={onOpenTask} />
      </aside>
    </div>
  );
}
