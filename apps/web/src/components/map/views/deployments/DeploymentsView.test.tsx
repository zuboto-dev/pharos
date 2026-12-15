import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project, WorkspaceData } from '@pharos/schema';
import { ProjectProgressPage } from '../../../../pages/ProjectProgressPage';
import { MapFrame } from '../../MapFrame';
import { availableViews, MAP_VIEWS } from '../../registry';
import type { MapData } from '../../types';
import { WorkspaceProvider } from '../../../../state/workspace';
import { INITIAL_WORKSPACE } from '../../../../data/fixtures';
import { computeDeploymentsGraphLayout } from './deploymentsLayout';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const softwareProject: Project = {
  id: 'prj_deploy_ui',
  name: 'Pharos Deploy UI',
  slug: 'pharos-deploy-ui',
  category: 'Product',
  summary: 'Deployments graph UI verification',
  goal: 'Track local and remote deployment status and versions',
  status: 'on_track',
  accent: 'blue',
  currentStageId: null,
  isSample: false,
  deployments: [
    {
      key: 'local_dev',
      status: 'healthy',
      version: 'v0.4.0-dev',
      commitSha: '999aaaa',
      branch: 'feat/next',
      url: 'http://127.0.0.1:4310',
      updatedBy: 'gemini',
      updatedAt: '2026-12-15T20:00:00.000Z',
    },
    {
      key: 'remote_stage',
      status: 'healthy',
      version: 'v0.3.0',
      commitSha: '3c84aac',
      url: 'https://stage.example.com',
      healthUrl: 'https://stage.example.com/api/health',
      updatedBy: 'deploy',
      updatedAt: '2026-12-15T19:50:00.000Z',
    },
    {
      key: 'remote_production',
      status: 'healthy',
      version: 'v0.3.0',
      commitSha: '3c84aac',
      url: 'https://pharos.int.zuboto.com',
      healthUrl: 'https://pharos.int.zuboto.com/api/health',
      updatedBy: 'deploy',
      updatedAt: '2026-12-15T19:55:00.000Z',
    },
  ],
  updatedAt: '2026-12-15T20:00:00.000Z',
};

const nonSoftwareProject: Project = {
  ...softwareProject,
  id: 'prj_legal_only',
  slug: 'legal-only',
  category: 'Legal',
  deployments: undefined,
};

function mapDataFor(project: Project): MapData {
  return {
    project,
    stages: [],
    items: [],
    documents: [],
    decisions: [],
    files: [],
  };
}

describe('Deployments graph Roadmap view', () => {
  it('auto-registers in MAP_VIEWS and computes Local/Remote zones, 5 stages, and parity against Production', () => {
    const view = MAP_VIEWS.find((v) => v.id === 'deployments');
    expect(view).toBeTruthy();
    expect(view?.label).toBe('Deployments');
    expect(view?.order).toBe(18);

    expect(availableViews(mapDataFor(softwareProject)).some((v) => v.id === 'deployments')).toBe(true);
    expect(availableViews(mapDataFor(nonSoftwareProject)).some((v) => v.id === 'deployments')).toBe(false);
    // Non-software project WITH recorded deployments still shows the view
    expect(
      availableViews(
        mapDataFor({ ...nonSoftwareProject, deployments: softwareProject.deployments }),
      ).some((v) => v.id === 'deployments'),
    ).toBe(true);

    const layout = computeDeploymentsGraphLayout({ project: softwareProject });
    expect(layout.zones.map((z) => z.scope)).toEqual(['local', 'remote']);
    expect(layout.nodes).toHaveLength(5);
    expect(layout.nodes.map((n) => n.def.key)).toEqual([
      'local_dev',
      'local_stage',
      'remote_dev',
      'remote_stage',
      'remote_production',
    ]);
    expect(layout.nodes.find((n) => n.def.key === 'local_dev')?.drift).toBe('differs');
    expect(layout.nodes.find((n) => n.def.key === 'local_stage')?.status).toBe('not_configured');
    expect(layout.nodes.find((n) => n.def.key === 'remote_stage')?.drift).toBe('in_sync');
    expect(layout.nodes.find((n) => n.def.key === 'remote_production')?.drift).toBe('baseline');
    expect(layout.edges.find((e) => e.from === 'remote_stage' && e.to === 'remote_production')?.kind).toBe(
      'synced',
    );
    expect(layout.summary).toMatchObject({
      configuredCount: 3,
      healthyCount: 3,
      driftCount: 1,
      remoteProbeCount: 2,
      productionVersion: 'v0.3.0',
      productionSha: '3c84aac',
    });
  });

  it('renders all 5 stage cards, edits inline via PATCH, validates HTTPS remote healthUrl, and probes remote health via POST', async () => {
    const patchCalls: Array<Record<string, unknown>> = [];
    const probeCalls: Array<Record<string, unknown>> = [];

    const wsData: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: [softwareProject, ...INITIAL_WORKSPACE.projects],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/projects/prj_deploy_ui/deployments/probe') && init?.method === 'POST') {
          probeCalls.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>);
          const updated = (softwareProject.deployments ?? []).map((d) =>
            d.key === 'remote_stage'
              ? { ...d, status: 'healthy' as const, version: 'v0.4.0', commitSha: '999aaaa', checkedAt: '2026-12-15T20:10:00.000Z' }
              : d,
          );
          return Promise.resolve(
            new Response(
              JSON.stringify({
                projectId: 'prj_deploy_ui',
                deployments: updated,
                results: [
                  {
                    key: 'remote_stage',
                    ok: true,
                    status: 'healthy',
                    version: 'v0.4.0',
                    commitSha: '999aaaa',
                    checkedAt: '2026-12-15T20:10:00.000Z',
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        if (url.includes('/api/projects/prj_deploy_ui/deployments') && init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body ?? '{}')) as {
            deployments: Array<{ key: string; version?: string; status?: string }>;
          };
          patchCalls.push(body as unknown as Record<string, unknown>);
          const next = [
            ...(softwareProject.deployments ?? []),
            {
              key: 'local_stage',
              status: 'healthy',
              version: 'v0.4.0-rc1',
              commitSha: '888bbbb',
              updatedAt: '2026-12-15T20:05:00.000Z',
            },
          ];
          return Promise.resolve(
            new Response(JSON.stringify({ projectId: 'prj_deploy_ui', deployments: next }), { status: 200 }),
          );
        }
        if (url.includes('/api/workspace')) {
          return Promise.resolve(new Response('', { status: 500 }));
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, toolCount: 7 }), { status: 200 }));
      }),
    );

    render(
      <WorkspaceProvider initialData={wsData} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/projects/prj_deploy_ui?view=deployments']}>
          <MapFrame
            project={softwareProject}
            stages={[]}
            items={[]}
            documents={[]}
            decisions={[]}
            files={[]}
            view="deployments"
          />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    expect(document.querySelector('[data-deployments-graph]')).toBeTruthy();
    expect(document.querySelectorAll('[data-deployment-card]')).toHaveLength(5);
    expect(document.querySelector('[data-deployment-card="local_dev"]')?.getAttribute('data-deployment-drift')).toBe(
      'differs',
    );

    // Click Local Stage card -> opens inline editor and saves via PATCH
    fireEvent.click(document.querySelector('[data-deployment-card="local_stage"]')!);
    expect(document.querySelector('[data-deployment-panel="local_stage"]')).toBeTruthy();
    fireEvent.change(document.querySelector('[data-dep-field="status"]')!, { target: { value: 'healthy' } });
    fireEvent.change(document.querySelector('[data-dep-field="version"]')!, { target: { value: 'v0.4.0-rc1' } });
    fireEvent.change(document.querySelector('[data-dep-field="commitSha"]')!, { target: { value: '888bbbb' } });
    fireEvent.click(document.querySelector('[data-dep-save]')!);
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // Clicking Remote Stage and entering insecure http:// health URL shows inline validation error
    fireEvent.click(document.querySelector('[data-deployment-card="remote_stage"]')!);
    fireEvent.change(document.querySelector('[data-dep-field="healthUrl"]')!, {
      target: { value: 'http://insecure.example.com/health' },
    });
    fireEvent.click(document.querySelector('[data-dep-save]')!);
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/https:\/\//i);

    // Clicking Check remote health probes configured remote stages via POST
    fireEvent.click(document.querySelector('[data-deployments-probe-all]')!);
    await waitFor(() => expect(probeCalls).toHaveLength(1));

    // Pressing Escape inside an inspector field closes the inspector and restores focus to the card
    const noteField = document.querySelector<HTMLTextAreaElement>('[data-dep-field="note"]')!;
    noteField.focus();
    fireEvent.keyDown(noteField, { key: 'Escape' });
    expect(document.querySelector('[data-deployment-panel]')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-deployment-card="remote_stage"]'));
  });

  it('opens deployment-only projects on ProjectProgressPage instead of showing No tasks yet, and submits only dirty fields on Save', async () => {
    const patchBodies: Array<Record<string, unknown>> = [];
    const wsData: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: [softwareProject],
      stages: [],
      items: [],
      documents: [],
      decisions: [],
      files: [],
      requests: [],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/projects/prj_deploy_ui/deployments') && init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
          patchBodies.push(body);
          return Promise.resolve(
            new Response(
              JSON.stringify({ projectId: 'prj_deploy_ui', deployments: softwareProject.deployments }),
              { status: 200 },
            ),
          );
        }
        if (url.includes('/api/workspace')) {
          return Promise.resolve(new Response('', { status: 500 }));
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, toolCount: 7 }), { status: 200 }));
      }),
    );

    render(
      <WorkspaceProvider initialData={wsData} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/projects/prj_deploy_ui?view=deployments']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    expect(document.querySelector('[data-project-empty]')).toBeNull();
    expect(document.querySelector('[data-deployments-graph]')).toBeTruthy();

    // Edit ONLY note on remote_production -> PATCH must omit untouched version/commitSha/status
    fireEvent.click(document.querySelector('[data-deployment-card="remote_production"]')!);
    fireEvent.change(document.querySelector('[data-dep-field="note"]')!, {
      target: { value: 'Release freeze until Monday' },
    });
    fireEvent.click(document.querySelector('[data-dep-save]')!);
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]).toEqual({
      deployments: [
        {
          key: 'remote_production',
          updatedBy: 'owner',
          note: 'Release freeze until Monday',
        },
      ],
    });
  });

  it('does not claim "All active stages in sync" when another configured stage has no version or SHA', () => {
    const partialProject: Project = {
      ...softwareProject,
      deployments: [
        {
          key: 'local_dev',
          status: 'healthy',
          updatedAt: '2026-12-15T20:00:00.000Z',
        },
        {
          key: 'remote_production',
          status: 'healthy',
          version: 'v0.3.0',
          commitSha: '3c84aac',
          updatedAt: '2026-12-15T20:00:00.000Z',
        },
      ],
    };
    const layout = computeDeploymentsGraphLayout({ project: partialProject });
    expect(layout.summary.nonProdConfiguredCount).toBe(1);
    expect(layout.summary.inSyncCount).toBe(0);
  });
});
