import {
  Check,
  Crosshair,
  Eye,
  EyeOff,
  Inbox,
  Info,
  LayoutGrid,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  RotateCcw,
  Sun,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import type { WorkspaceData } from '@pharos/schema';
import { NavLink, Outlet, useLocation, useSearchParams } from 'react-router';
import { rememberOpened, sectionKey } from '../lib/finder';
import { useRouteFrictionSignals } from '../lib/frictionSignals';
import { toastStackPositionClasses, useAlertPrefs } from '../lib/liveAlerts';
import { currentSectionTitle } from '../lib/pickOnScreen';
import { DECISION_TONE, waitingCounts, waitingTooltip } from '../lib/counts';
import { useNarrowScreen, useSidebarPinned } from '../lib/sidebar';
import { signOutOwner } from '../lib/serverInfo';
import { useWorkspace } from '../state/workspace';
import { PICK_TOGGLE_ATTR, usePickMode } from './ClipboardPicker';
import { CopiedIcon, useCopiedTick } from './CopyReferenceButton';
import { FindBox, type FindContext } from './FindBox';
import { FilePreviewDrawer } from './FilePreviewDrawer';
import { InteractiveTour } from './InteractiveTour';
import { LiveAlertStack } from './LiveAlertStack';
import { ConnectionDot, WaitingCount, useConnectionState } from './Marks';
import { OnboardingDemoBar } from './OnboardingDemoBar';
import { PharosMark } from './PharosMark';
import { SidebarMore } from './SidebarMore';
import { SidebarProjects, SidebarTreeLayer } from './SidebarProjects';
import { liveProjects } from '../lib/sidebarTree';
import { ThinBar } from './WorkingSign';

/** What is open on the page now, the most specific first, as finder keys. */
function onScreenNow(
  data: WorkspaceData,
  pathname: string,
  params: URLSearchParams,
  previewFileId: string | null,
  /** Off for "Recent": a report counts as opened, not each section scrolled past. */
  withSection = true,
): FindContext {
  const pathMatch = pathname.match(/^\/projects\/([^/]+)(?:\/docs\/([^/]+))?/);
  const decision = data.decisions.find((d) => d.id === params.get('decision'));
  const task = data.items.find((i) => i.id === params.get('task'));
  const doc = data.documents.find((d) => d.id === pathMatch?.[2]);
  const file = data.files.find((f) => f.id === previewFileId);
  const keys: string[] = [];
  if (decision) keys.push(`decision:${decision.id}`);
  if (task) keys.push(`task:${task.id}`);
  if (file) keys.push(`file:${file.id}`);
  if (doc) {
    const section = withSection ? (params.get('section') ?? currentSectionTitle()) : undefined;
    if (section) keys.push(sectionKey(doc.id, section));
    keys.push(`report:${doc.id}`);
  }
  const projectId = pathMatch?.[1];
  return {
    ...(projectId && data.projects.some((p) => p.id === projectId) ? { projectId } : {}),
    onScreen: keys,
  };
}

export function AppShell() {
  const {
    data,
    theme,
    toggleTheme,
    resetDemo,
    pushToast,
    toasts,
    connectionMode,
    hydrating,
    sseConnected,
    sampleProjectCount,
    samplesHidden,
    setSamplesHidden,
    previewFileId,
    updateUiPreferences,
  } = useWorkspace();
  const location = useLocation();
  const [params] = useSearchParams();
  const [findContext, setFindContext] = useState<FindContext | null>(null);
  const [copied, flashCopied] = useCopiedTick();
  const pick = usePickMode({ onCopied: flashCopied });

  // Pinned: the full sidebar. Unpinned (and on a narrow window): the slim icon rail, with the
  // full sidebar sliding over the page while the pointer or the keyboard focus is on the rail.
  const pinned = useSidebarPinned();
  const setPinned = (next: boolean) => {
    void updateUiPreferences({ sidebarPinned: next });
  };
  const narrow = useNarrowScreen();
  const showFull = pinned && !narrow;
  const alertPrefs = useAlertPrefs();
  const [peekOpen, setPeekOpen] = useState(false);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const moreOpenRef = useRef(false);
  /** After Escape the focus goes back to the rail; that focus must not open the sidebar again. */
  const quietFocus = useRef(false);
  const railRef = useRef<HTMLElement | null>(null);
  const peekRef = useRef<HTMLElement | null>(null);
  const railToggleRef = useRef<HTMLButtonElement | null>(null);
  const peekOpenedFrom = useRef<HTMLElement | null>(null);

  const clearTimers = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  };
  const openPeek = () => {
    clearTimers();
    if (!peekOpen) {
      peekOpenedFrom.current =
        document.activeElement instanceof HTMLElement && railRef.current?.contains(document.activeElement)
          ? document.activeElement
          : null;
    }
    setPeekOpen(true);
  };
  const closePeek = () => {
    clearTimers();
    setPeekOpen(false);
  };
  const peekSoon = () => {
    if (narrow || showFull) return;
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(openPeek, 80);
  };
  const closeSoon = () => {
    window.clearTimeout(openTimer.current);
    if (narrow || moreOpenRef.current) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setPeekOpen(false), 220);
  };
  const keepPeek = () => window.clearTimeout(closeTimer.current);
  useEffect(() => clearTimers, []);

  // Moving to another page, pinning, or widening the window closes the sliding sidebar
  useEffect(() => {
    setPeekOpen(false);
  }, [location.pathname, location.search, showFull, narrow]);

  // Escape closes the sliding sidebar and gives the focus back to the rail. Pick mode, the search
  // box and the menus handle their own Escape first.
  useEffect(() => {
    if (!peekOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || pick.picking || findContext) return;
      if (moreOpenRef.current) return;
      closePeek();
      quietFocus.current = true;
      const back =
        peekOpenedFrom.current && document.contains(peekOpenedFrom.current)
          ? peekOpenedFrom.current
          : railToggleRef.current;
      back?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // closePeek only clears timers and state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peekOpen, pick.picking, findContext]);

  /** Focus moving between the rail and the sliding sidebar keeps it open; focus elsewhere closes it. */
  const onFocusLeave = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (!to) return;
    if (railRef.current?.contains(to) || peekRef.current?.contains(to)) return;
    if (document.querySelector('[data-more-menu]')?.contains(to)) return;
    quietFocus.current = false;
    if (!narrow) closePeek();
  };

  // ⌘K / Ctrl+K opens the search from anywhere; ⌘⇧X / Ctrl+Shift+X starts pick mode (⌘⇧C is the
  // browsers' own inspect-element key in Chrome and Firefox, so the page never gets it)
  const openFindRef = useRef<() => void>(() => undefined);
  const togglePickRef = useRef(pick.toggle);
  togglePickRef.current = pick.toggle;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (!e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openFindRef.current();
      } else if (e.shiftKey && e.code === 'KeyX') {
        e.preventDefault();
        togglePickRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Passive zero-PII local observational friction signals (server mode only; zero keystrokes/prose)
  useRouteFrictionSignals(location.pathname, connectionMode === 'server');

  // The finder's "Recent": each thing opened is remembered in this browser
  const openedKey = onScreenNow(data, location.pathname, params, previewFileId, false)
    .onScreen?.[0];
  useEffect(() => {
    if (openedKey) rememberOpened(openedKey);
  }, [openedKey]);

  // The sign beside the Pharos name; a short drop (the server restarting) shows nothing
  const connection = useConnectionState(connectionMode, sseConnected);

  // Wait for initial live server probe before rendering so deep-linked pages never flash sample numbers (gap_01).
  // Hooks stay above this return so their order never changes between renders.
  if (hydrating) {
    return (
      <div className="relative h-screen w-screen" style={{ background: 'var(--bg)' }}>
        <ThinBar label="Loading Pharos" />
      </div>
    );
  }

  openFindRef.current = () => {
    pick.stop();
    setFindContext((open) => open ?? onScreenNow(data, location.pathname, params, previewFileId));
  };
  const waiting = waitingCounts(data);
  const buildMeta =
    typeof document !== 'undefined' ? document.querySelector('meta[name="pharos-build"]') : null;
  const buildInfo = buildMeta
    ? {
        version: buildMeta.getAttribute('data-version') || undefined,
        commitSha: buildMeta.getAttribute('data-commit') || undefined,
        envLabel: buildMeta.getAttribute('data-env') || undefined,
        browserSignIn: buildMeta.getAttribute('data-browser-signin') === '1',
        sessionCookie: buildMeta.getAttribute('data-session-cookie') === '1',
      }
    : undefined;
  const buildLabel = buildInfo?.commitSha ?? buildInfo?.version;
  const buildTitle = [
    buildInfo?.version ? `Pharos v${buildInfo.version}` : 'Pharos',
    buildInfo?.envLabel ?? 'Live',
    buildInfo?.commitSha ? `commit ${buildInfo.commitSha}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  const pathMatch = location.pathname.match(/^\/projects\/([^/]+)(?:\/docs\/([^/]+))?/);
  const activeProjectId = pathMatch?.[1];
  const pickTitle = copied
    ? 'Copied'
    : pick.picking
      ? 'Click anything on the page to copy its reference (Escape stops)'
      : 'Pick on screen to copy a reference: point at a card, row or report part and click (⌘ ⇧ X). Search: ⌘ K';
  const pickStyle = pick.picking
    ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)', color: 'var(--accent)' }
    : { borderColor: 'var(--line-strong)', background: 'var(--bg)', color: 'var(--ink)' };
  const iconBtn =
    'grid h-ctl-sm w-ctl-sm cursor-pointer place-items-center rounded-ctl transition hover:bg-[var(--surface-2)]';
  const railBtn =
    'grid h-ctl w-ctl cursor-pointer place-items-center rounded-ctl border border-transparent transition hover:bg-[var(--surface-2)]';

  /** The full sidebar: pinned in the page, or sliding over it from the rail. */
  const renderPanel = (variant: 'pinned' | 'peek' | 'drawer') => (
    <>
      {/* The same 52 px row and bottom line as the top bar, so the two lines meet level */}
      <div data-sidebar-head="" className="border-b" style={{ borderColor: 'var(--line)' }}>
        <div className="flex h-13 items-center justify-between gap-2 px-4">
          <NavLink to="/" className="flex min-w-0 items-center gap-2.5 text-inherit no-underline">
            <PharosMark className="h-5 w-5 shrink-0" />
            <span className="text-lead font-bold tracking-tight">Pharos</span>
            {buildInfo?.envLabel && (
              <span
                data-env-badge=""
                title={buildTitle}
                className="rounded-ctl border px-1.5 py-0.5 text-small font-semibold leading-none"
                style={{
                  borderColor: 'var(--warn)',
                  background: 'var(--warn-soft)',
                  color: 'var(--warn)',
                }}
              >
                {buildInfo.envLabel}
              </span>
            )}
          </NavLink>
          <ConnectionDot state={connection} />
        </div>
      </div>

      <div className="px-3 pt-3">
        <button
          type="button"
          onClick={pick.toggle}
          title={pickTitle}
          aria-pressed={pick.picking}
          data-copied={copied || undefined}
          data-copy-icon="pick"
          {...{ [PICK_TOGGLE_ATTR]: '' }}
          className="flex h-ctl w-full cursor-pointer items-center justify-center gap-2 rounded-ctl border px-3 text-body font-semibold transition hover:bg-[var(--surface-2)]"
          style={pickStyle}
        >
          {copied ? <CopiedIcon copied /> : <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />}
          Copy reference
        </button>
      </div>

      {/* Portfolio and Inbox stay put; only the projects below them scroll */}
      <nav className="flex min-h-0 flex-1 flex-col gap-5 px-3 pt-4">
        <div className="shrink-0 space-y-0.5">
          <NavLink
            to="/"
            end
            className={({ isActive }) =>
              `flex h-ctl items-center justify-between rounded-ctl px-2.5 text-body font-normal no-underline transition ${
                isActive
                  ? 'bg-[var(--surface-2)] font-semibold text-[var(--ink)]'
                  : 'text-[var(--mute)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]'
              }`
            }
          >
            <span>Portfolio</span>
            <span
              data-portfolio-count=""
              title={`${liveProjects(data.projects).length} ${liveProjects(data.projects).length === 1 ? 'active project' : 'active projects'}`}
              aria-label={`${liveProjects(data.projects).length} ${liveProjects(data.projects).length === 1 ? 'active project' : 'active projects'}`}
              className="tabular text-small text-[var(--faint)]"
            >
              {liveProjects(data.projects).length}
            </span>
          </NavLink>

          <NavLink
            to="/inbox"
            className={({ isActive }) =>
              `flex h-ctl items-center justify-between rounded-ctl px-2.5 text-body font-normal no-underline transition ${
                isActive
                  ? 'bg-[var(--surface-2)] font-semibold text-[var(--ink)]'
                  : 'text-[var(--mute)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]'
              }`
            }
          >
            <span>Inbox</span>
            {waiting.total > 0 && (
              <WaitingCount
                count={waiting.total}
                title={waitingTooltip(waiting)}
                countKey="waiting"
              />
            )}
          </NavLink>
        </div>

        <SidebarProjects data={data} activeProjectId={activeProjectId} />
      </nav>

      <div
        className="flex items-center justify-between border-t px-3.5 py-2.5"
        style={{ borderColor: 'var(--line)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <SidebarMore
            placement="sidebar"
            onOpenChange={(open) => {
              moreOpenRef.current = open;
            }}
          />
          {buildLabel && (
            <span
              data-build-sha=""
              title={buildTitle}
              className="tabular truncate font-mono text-small"
              style={{ color: 'var(--faint)' }}
            >
              {buildLabel}
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          {sampleProjectCount > 0 && (
            <button
              type="button"
              onClick={() => setSamplesHidden(!samplesHidden)}
              title={samplesHidden ? 'Show example projects' : 'Hide example projects'}
              aria-label={samplesHidden ? 'Show example projects' : 'Hide example projects'}
              aria-pressed={!samplesHidden}
              className={iconBtn}
              style={{ color: 'var(--mute)' }}
            >
              {samplesHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            </button>
          )}
          {buildInfo?.sessionCookie && connectionMode === 'server' && (
            <button
              type="button"
              onClick={() => {
                void signOutOwner().then((ok) => {
                  if (!ok) pushToast('Could not sign out — check connection', 'info');
                });
              }}
              title="Sign out"
              aria-label="Sign out"
              data-sidebar-sign-out=""
              className={iconBtn}
              style={{ color: 'var(--mute)' }}
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className={iconBtn}
            style={{ color: 'var(--mute)' }}
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
          {connectionMode === 'offline' && (
            <button
              type="button"
              onClick={resetDemo}
              title="Reset sample data"
              aria-label="Reset sample data"
              className={iconBtn}
              style={{ color: 'var(--mute)' }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
          {variant === 'pinned' && (
            <button
              type="button"
              onClick={() => setPinned(false)}
              title="Fold the sidebar to icons"
              aria-label="Fold the sidebar to icons"
              data-sidebar-pin="unpin"
              className={iconBtn}
              style={{ color: 'var(--mute)' }}
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          )}
          {variant === 'peek' && (
            <button
              type="button"
              onClick={() => setPinned(true)}
              title="Keep the sidebar open"
              aria-label="Keep the sidebar open"
              data-sidebar-pin="pin"
              className={iconBtn}
              style={{ color: 'var(--mute)' }}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
          )}
          {variant === 'drawer' && (
            <button
              type="button"
              onClick={() => {
                closePeek();
                railToggleRef.current?.focus();
              }}
              title="Close the sidebar"
              aria-label="Close the sidebar"
              className={iconBtn}
              style={{ color: 'var(--mute)' }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </>
  );

  const railLink = (to: string, label: string, Icon: typeof Inbox, count?: ReactNode) => (
    <NavLink
      to={to}
      end={to === '/'}
      aria-label={label}
      title={label}
      className={({ isActive }) =>
        `${railBtn} relative no-underline ${
          isActive ? 'bg-[var(--surface-2)] text-[var(--ink)]' : 'text-[var(--mute)] hover:text-[var(--ink)]'
        }`
      }
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      {count}
    </NavLink>
  );

  return (
    <div className="flex h-full min-h-screen w-full" style={{ background: 'var(--bg)' }}>
      {showFull ? (
        <aside
          aria-label="Sidebar"
          data-sidebar="pinned"
          className="flex w-60 shrink-0 flex-col border-r"
          style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
        >
          {renderPanel('pinned')}
        </aside>
      ) : (
        <aside
          ref={railRef}
          aria-label="Sidebar icons"
          data-rail={narrow ? 'narrow' : 'wide'}
          onMouseLeave={closeSoon}
          onBlur={onFocusLeave}
          className="flex w-12 shrink-0 flex-col items-center gap-1 border-r py-2.5"
          style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
        >
          <NavLink
            to="/"
            aria-label="Pharos: Portfolio"
            title="Pharos"
            className="relative mb-1 grid h-ctl w-ctl place-items-center no-underline"
            style={{ color: 'var(--ink)' }}
          >
            <PharosMark className="h-5 w-5 shrink-0" />
            {connection !== 'live' && (
              <span className="absolute top-0 right-0 flex">
                <ConnectionDot state={connection} />
              </span>
            )}
          </NavLink>
          <button
            ref={railToggleRef}
            type="button"
            onClick={() => (narrow ? (peekOpen ? closePeek() : openPeek()) : setPinned(true))}
            title={narrow ? 'Open sidebar' : 'Keep the sidebar open'}
            aria-label={narrow ? 'Open sidebar' : 'Pin sidebar'}
            aria-expanded={narrow ? peekOpen : undefined}
            data-sidebar-pin={narrow ? 'drawer' : 'pin'}
            className={railBtn}
            style={{ color: 'var(--mute)' }}
          >
            <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={pick.toggle}
            title={pickTitle}
            aria-label="Copy reference"
            aria-pressed={pick.picking}
            data-copied={copied || undefined}
            data-copy-icon="pick"
            {...{ [PICK_TOGGLE_ATTR]: '' }}
            className="grid h-ctl w-ctl cursor-pointer place-items-center rounded-ctl border transition hover:bg-[var(--surface-2)]"
            style={pickStyle}
          >
            {copied ? <CopiedIcon copied /> : <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
          <nav
            aria-label="Main"
            data-rail-nav=""
            onMouseEnter={peekSoon}
            onFocus={() => {
              if (quietFocus.current || narrow) return;
              openPeek();
            }}
            className="mt-2 flex w-full flex-1 flex-col items-center gap-1 border-t pt-2"
            style={{ borderColor: 'var(--line)' }}
          >
            {railLink('/', `Portfolio: ${liveProjects(data.projects).length} projects`, LayoutGrid)}
            {railLink(
              '/inbox',
              waiting.total > 0 ? `Inbox: ${waitingTooltip(waiting)}` : 'Inbox',
              Inbox,
              waiting.total > 0 ? (
                <span
                  data-count="waiting-rail"
                  aria-hidden="true"
                  className="tabular absolute top-0.5 right-0.5 text-small font-semibold leading-none"
                  style={{ color: DECISION_TONE.fg }}
                >
                  {waiting.total}
                </span>
              ) : undefined,
            )}
          </nav>
          <SidebarMore
            placement="rail"
            onOpenChange={(open) => {
              moreOpenRef.current = open;
              if (open) closePeek();
            }}
          />
        </aside>
      )}

      {!showFull && peekOpen && (
        <>
          {narrow && (
            <div
              aria-hidden="true"
              data-drawer-backdrop=""
              onClick={closePeek}
              className="ph-fade-in fixed inset-0 left-12 z-30"
              style={{ background: 'color-mix(in srgb, var(--ink) 18%, transparent)' }}
            />
          )}
          <aside
            ref={peekRef}
            aria-label="Sidebar"
            data-sidebar={narrow ? 'drawer' : 'peek'}
            onMouseEnter={keepPeek}
            onMouseLeave={closeSoon}
            onBlur={onFocusLeave}
            className="ph-peek-in ph-pop fixed top-0 bottom-0 left-12 z-40 flex w-60 flex-col border-r"
            style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
          >
            {renderPanel(narrow ? 'drawer' : 'peek')}
          </aside>
        </>
      )}

      <main className="ph-scroll min-w-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>

      <FilePreviewDrawer />
      {findContext && (
        <FindBox context={findContext} onClose={() => setFindContext(null)} onCopied={flashCopied} />
      )}
      <InteractiveTour
        onOpenFinder={() =>
          setFindContext(onScreenNow(data, location.pathname, params, previewFileId))
        }
      />
      <OnboardingDemoBar sidebarPinned={showFull} />
      {pick.layer}
      <SidebarTreeLayer sidebarPinned={showFull} />
      <LiveAlertStack sidebarPinned={showFull} />

      {/* Wordless confirmations: a mark on screen, the words only for screen readers and the tooltip.
          Bottom left of the page, just right of the sidebar: every side panel and drawer (decision,
          task, file) opens on the right, so the mark never sits over their buttons. */}
      <div
        role="status"
        aria-live="polite"
        data-toast-stack
        className={`pointer-events-none fixed z-50 flex flex-col gap-2 ${toastStackPositionClasses(
          alertPrefs.position,
          showFull,
        )}`}
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            title={toast.text}
            className="grid h-9 w-9 place-items-center rounded-ctl border ph-pop"
            style={{
              borderColor: toast.tone === 'ok' ? 'var(--ok)' : 'var(--line-strong)',
              background: 'var(--card)',
              color: toast.tone === 'ok' ? 'var(--ok)' : 'var(--mute)',
            }}
          >
            {toast.tone === 'ok' ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Info className="h-4 w-4" aria-hidden="true" />
            )}
            <span className="sr-only">{toast.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
