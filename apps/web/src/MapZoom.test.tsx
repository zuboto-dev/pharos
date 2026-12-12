import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { SensecapeRoadmap } from './components/SensecapeRoadmap';
import { INITIAL_WORKSPACE } from './data/fixtures';
import {
  MAP_PAN_STEP,
  MAP_PAN_STEP_LARGE,
  MAX_MAP_ZOOM,
  MIN_MAP_ZOOM,
  clampZoom,
  computeFitViewport,
  formatZoomPercent,
  stepZoom,
  zoomAroundPoint,
  zoomDeltaFromWheel,
} from './lib/mapZoom';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderRoadmap() {
  const ws = INITIAL_WORKSPACE;
  const project = ws.projects.find((p) => p.id === 'prj_permit')!;
  return render(
    <MemoryRouter>
      <WorkspaceProvider initialData={ws}>
        <SensecapeRoadmap
          project={project}
          stages={ws.stages.filter((s) => s.projectId === project.id)}
          items={ws.items.filter((i) => i.projectId === project.id)}
          documents={ws.documents.filter((d) => d.projectId === project.id)}
          decisions={ws.decisions.filter((d) => d.projectId === project.id)}
          files={ws.files.filter((f) => f.projectId === project.id)}
        />
      </WorkspaceProvider>
    </MemoryRouter>,
  );
}

function parseTransform(el: HTMLElement): { x: number; y: number; scale: number } {
  const m = el.style.transform.match(
    /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\(([\d.]+)\)/,
  );
  if (!m) throw new Error(`Unexpected transform: ${el.style.transform}`);
  return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
}

describe('mapZoom pure math', () => {
  it('keeps the map point under the pointer stationary when zooming around a point', () => {
    const start = { scale: 1, x: 40, y: 25 };
    const pointer = { x: 240, y: 145 };
    const mapCoordBefore = {
      x: (pointer.x - start.x) / start.scale,
      y: (pointer.y - start.y) / start.scale,
    };

    const zoomedIn = zoomAroundPoint(start, 1.5, pointer);
    expect(zoomedIn.scale).toBe(1.5);
    const screenAfterIn = {
      x: zoomedIn.x + mapCoordBefore.x * zoomedIn.scale,
      y: zoomedIn.y + mapCoordBefore.y * zoomedIn.scale,
    };
    expect(screenAfterIn.x).toBeCloseTo(pointer.x, 6);
    expect(screenAfterIn.y).toBeCloseTo(pointer.y, 6);

    const zoomedOut = zoomAroundPoint(zoomedIn, 0.6, pointer);
    expect(zoomedOut.scale).toBe(0.6);
    const screenAfterOut = {
      x: zoomedOut.x + mapCoordBefore.x * zoomedOut.scale,
      y: zoomedOut.y + mapCoordBefore.y * zoomedOut.scale,
    };
    expect(screenAfterOut.x).toBeCloseTo(pointer.x, 6);
    expect(screenAfterOut.y).toBeCloseTo(pointer.y, 6);
  });

  it('clamps zoom strictly to 40% and 200% and steps in 10% increments', () => {
    expect(MIN_MAP_ZOOM).toBe(0.4);
    expect(MAX_MAP_ZOOM).toBe(2.0);
    expect(clampZoom(0.1)).toBe(0.4);
    expect(clampZoom(0.39)).toBe(0.4);
    expect(clampZoom(0.4)).toBe(0.4);
    expect(clampZoom(2.0)).toBe(2.0);
    expect(clampZoom(2.01)).toBe(2.0);
    expect(clampZoom(5)).toBe(2.0);
    expect(clampZoom(Number.NaN)).toBe(1);

    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(0.4, -1)).toBe(0.4);
    expect(stepZoom(2.0, 1)).toBe(2.0);
    expect(formatZoomPercent(0.4)).toBe('40%');
    expect(formatZoomPercent(2.0)).toBe('200%');

    // Clamped zoom-around-point does not drift pan once at the limit
    const atMax = { scale: 2.0, x: -120, y: -40 };
    expect(zoomAroundPoint(atMax, 2.5, { x: 300, y: 200 })).toEqual(atMax);
    const atMin = { scale: 0.4, x: 80, y: 60 };
    expect(zoomAroundPoint(atMin, 0.2, { x: 300, y: 200 })).toEqual(atMin);
  });

  it('computes wheel deltas for mouse notches and fine trackpad pinch and fits to box', () => {
    expect(zoomDeltaFromWheel(-100)).toBe(0.1);
    expect(zoomDeltaFromWheel(100)).toBe(-0.1);
    expect(zoomDeltaFromWheel(-4)).toBe(0.02);
    expect(zoomDeltaFromWheel(0)).toBe(0);

    const fitted = computeFitViewport({
      contentWidth: 1000,
      contentHeight: 500,
      viewportWidth: 840,
      viewportHeight: 432,
      padX: 20,
      padY: 16,
    });
    expect(fitted.scale).toBe(0.8);
    expect(fitted.x).toBe(20);
    expect(fitted.y).toBe(16);
  });
});

function makeWheelEvent(init: {
  deltaY: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  clientX?: number;
  clientY?: number;
}): WheelEvent {
  // happy-dom's WheelEvent extends UIEvent rather than MouseEvent, so modifier/pointer
  // fields from MouseEventInit need to be assigned onto the event instance in tests.
  const ev = new WheelEvent('wheel', {
    deltaY: init.deltaY,
    bubbles: true,
    cancelable: true,
  });
  Object.assign(ev, {
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  return ev;
}

describe('SensecapeRoadmap mouse and keyboard zoom', () => {
  it('changes zoom on Ctrl+wheel and Cmd+wheel, ignores plain wheel, and updates the percentage chip', () => {
    const { container } = renderRoadmap();
    const mapBox = screen.getByRole('region', { name: 'Project map' });
    const chip = container.querySelector<HTMLElement>('[data-zoom-percent]')!;

    expect(chip.textContent).toBe('100%');

    // Plain wheel keeps scrolling the page and must not change zoom
    const plainWheel = makeWheelEvent({ deltaY: -120 });
    fireEvent(mapBox, plainWheel);
    expect(plainWheel.defaultPrevented).toBe(false);
    expect(chip.textContent).toBe('100%');

    // Ctrl + wheel zooms in and prevents browser page zoom
    const ctrlZoomIn = makeWheelEvent({ deltaY: -120, ctrlKey: true, clientX: 200, clientY: 120 });
    fireEvent(mapBox, ctrlZoomIn);
    expect(ctrlZoomIn.defaultPrevented).toBe(true);
    expect(chip.textContent).toBe('110%');

    // Cmd + wheel zooms out
    const metaZoomOut = makeWheelEvent({ deltaY: 120, metaKey: true, clientX: 200, clientY: 120 });
    fireEvent(mapBox, metaZoomOut);
    expect(metaZoomOut.defaultPrevented).toBe(true);
    expect(chip.textContent).toBe('100%');
  });

  it('changes zoom on +, =, -, 0, F and pans on arrows only while the map has focus', () => {
    const { container } = renderRoadmap();
    const mapBox = screen.getByRole('region', { name: 'Project map' });
    const plane = container.querySelector<HTMLElement>('.map-plane')!;
    const chip = container.querySelector<HTMLElement>('[data-zoom-percent]')!;

    // Map box is focusable with a visible focus ring class
    expect(mapBox.getAttribute('tabindex')).toBe('0');
    expect(mapBox.className).toContain('focus:ring-2');

    // Before the map has focus, keyboard shortcuts on document body do nothing
    fireEvent.keyDown(document.body, { key: '+' });
    fireEvent.keyDown(document.body, { key: '-' });
    fireEvent.keyDown(document.body, { key: '0' });
    expect(chip.textContent).toBe('100%');

    // Focus the map box -> + / = zoom in, - zooms out, 0 resets to 100%
    mapBox.focus();
    fireEvent.keyDown(mapBox, { key: '+' });
    expect(chip.textContent).toBe('110%');

    fireEvent.keyDown(mapBox, { key: '=' });
    expect(chip.textContent).toBe('120%');

    fireEvent.keyDown(mapBox, { key: '-' });
    expect(chip.textContent).toBe('110%');

    fireEvent.keyDown(mapBox, { key: '0' });
    expect(chip.textContent).toBe('100%');

    // Arrow keys pan; Shift + arrow pans by larger steps
    const beforePan = parseTransform(plane);
    fireEvent.keyDown(mapBox, { key: 'ArrowRight' });
    expect(parseTransform(plane).x).toBe(beforePan.x - MAP_PAN_STEP);

    fireEvent.keyDown(mapBox, { key: 'ArrowDown', shiftKey: true });
    expect(parseTransform(plane).y).toBe(beforePan.y - MAP_PAN_STEP_LARGE);

    // F fits the map back cleanly
    fireEvent.keyDown(mapBox, { key: '+' });
    expect(chip.textContent).toBe('110%');
    fireEvent.keyDown(mapBox, { key: 'f' });
    expect(chip.textContent).toBe('100%');
  });

  it('supports double-click zoom, toolbar zoom/fit buttons, and keeps task selection working while zoomed', () => {
    const { container } = renderRoadmap();
    const mapBox = screen.getByRole('region', { name: 'Project map' });
    const chip = container.querySelector<HTMLElement>('[data-zoom-percent]')!;

    // Toolbar buttons have tooltips naming the keys
    const zoomOutBtn = screen.getByRole('button', { name: 'Zoom out' });
    const zoomInBtn = screen.getByRole('button', { name: 'Zoom in' });
    const fitBtn = screen.getByRole('button', { name: 'Fit map to box' });
    expect(zoomOutBtn.getAttribute('title')).toContain('-');
    expect(zoomInBtn.getAttribute('title')).toContain('+');
    expect(fitBtn.getAttribute('title')).toContain('F');
    expect(chip.getAttribute('title')).toContain('0');
    expect(screen.getByRole('button', { name: 'Full screen' })).toBeTruthy();

    // Inside the phase that holds the task: a click on a phase opens its tasks at automatic size
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-phase="stg_prm_3"]')!);
    expect(chip.textContent).toBe('100%');

    // Double-click empty map space zooms in one step; double-click on a task card does not zoom
    fireEvent.doubleClick(mapBox, { clientX: 180, clientY: 140 });
    expect(chip.textContent).toBe('110%');
    fireEvent.doubleClick(within(mapBox).getByText('Permit Packet Lock'));
    expect(chip.textContent).toBe('110%');

    // Drag on empty map space pans the map plane
    const plane = container.querySelector<HTMLElement>('.map-plane')!;
    const beforeDrag = parseTransform(plane);
    fireEvent.pointerDown(mapBox, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(mapBox, { pointerId: 1, clientX: 145, clientY: 130 });
    fireEvent.pointerUp(mapBox, { pointerId: 1 });
    const afterDrag = parseTransform(plane);
    expect(afterDrag.x).toBe(beforeDrag.x + 45);
    expect(afterDrag.y).toBe(beforeDrag.y + 30);

    // A click on a task goes into it (automatic size again) and opens its panel alongside
    fireEvent.click(within(mapBox).getByText('Permit Packet Lock'));
    const panel = screen.getByLabelText('Selection details');
    expect(within(panel).getByText('Permit Packet Lock')).toBeTruthy();
    expect(chip.textContent).toBe('100%');

    // Clicking toolbar + zooms; clicking the task the layer is about keeps the zoom intact
    fireEvent.click(zoomInBtn);
    fireEvent.click(zoomInBtn);
    expect(chip.textContent).toBe('120%');
    fireEvent.click(within(mapBox).getByText('Permit Packet Lock'));
    expect(chip.textContent).toBe('120%');

    // Chosen task card and its connected lineage arrows stay highlighted while zoomed
    const chosenCard = within(mapBox).getByText('Permit Packet Lock').closest<HTMLElement>('[data-map-task]')!;
    expect(chosenCard.style.opacity).toBe('1');
    expect(chosenCard.style.borderColor).toBe('var(--accent)');
    expect(plane.querySelectorAll('path[stroke="var(--accent)"]').length).toBeGreaterThan(0);

    // Typing in the panel's comment box must not change map zoom
    const commentBox = within(panel).getByLabelText('Add a comment');
    commentBox.focus();
    fireEvent.keyDown(commentBox, { key: '-' });
    fireEvent.keyDown(commentBox, { key: '0' });
    expect(chip.textContent).toBe('120%');

    // Clicking the percentage chip resets to 100%
    fireEvent.click(chip);
    expect(chip.textContent).toBe('100%');
  });
});

describe('map task panel', () => {
  it('a click into a task opens its layer; opening the panel for what it shows then never moves, pans or rescales the map', () => {
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 600,
    });
    try {
      const { container } = renderRoadmap();
      const mapBox = screen.getByRole('region', { name: 'Project map' });
      const plane = container.querySelector<HTMLElement>('.map-plane')!;
      fireEvent.click(container.querySelector<HTMLElement>('[data-map-phase="stg_prm_3"]')!);
      fireEvent.click(within(mapBox).getByText('Permit Packet Lock').closest('button')!);
      expect(screen.getByLabelText('Selection details')).toBeTruthy();
      expect(plane.getAttribute('data-map-layer')).toBe('3');
      const before = plane.style.transform;
      // Its files open in the same panel; the map stays where it was (a report opens its page)
      const boxes = [...container.querySelectorAll<HTMLElement>('[data-map-file] button')];
      expect(boxes.length).toBeGreaterThan(0);
      for (const b of boxes) fireEvent.click(b);
      expect(plane.style.transform).toBe(before);
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }));
      expect(plane.style.transform).toBe(before);
    } finally {
      if (desc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', desc);
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  });
});
