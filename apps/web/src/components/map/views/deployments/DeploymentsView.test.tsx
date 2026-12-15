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
  goal: 'Track local, remote host, and planned cloud deployment stages',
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
      key: 'local_stage',
      status: 'not_configured',
      updatedBy: 'gemini',
      updatedAt: '2026-12-15T20:00:00.000Z',
    },
    {
      key: 'remote_stage',
      zone: 'Home Host',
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
      zone: 'Home Host',
      status: 'healthy',
      version: 'v0.3.0',
      commitSha: '3c84aac',
      url: 'https://app.example.com',
      healthUrl: 'https://app.example.com/api/health',
      updatedBy: 'deploy',
      updatedAt: '2026-12-15T19:55:00.000Z',
    },
    {
      key: 'cloud_production',
      zone: 'Cloud',
      status: 'planned',
      note: 'Future hosted SaaS',
      updatedBy: 'gemini',
      updatedAt: '2026-12-15T20:00:00.000Z',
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
  it('auto-registers in MAP_VIEWS, hides unconfigured stages, applies custom zone labels, and marks Cloud planned cleanly', () => {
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
    expect(layout.zones.map((z) => ({ scope: z.scope, label: z.label, isPlannedOnly: z.isPlannedOnly }))).toEqual([
      { scope: 'local', label: 'Local', isPlannedOnly: false },
      { scope: 'remote', label: 'Home Host', isPlannedOnly: false },
      { scope: 'cloud', label: 'Cloud', isPlannedOnly: true },
    ]);
    // Only configured & planned stages appear (local_stage & remote_dev are hidden)
    expect(layout.nodes.map((n) => n.def.key)).toEqual([
      'local_dev',
      'remote_stage',
      'remote_production',
      'cloud_production',
    ]);
    expect(layout.availableToAdd.map((d) => d.key)).toEqual([
      'local_stage',
      'remote_dev',
      'cloud_dev',
      'cloud_stage',
    ]);
    expect(layout.nodes.find((n) => n.def.key === 'local_dev')?.drift).toBe('differs');
    expect(layout.nodes.find((n) => n.def.key === 'remote_stage')?.drift).toBe('in_sync');
    expect(layout.nodes.find((n) => n.def.key === 'remote_production')?.drift).toBe('baseline');
    expect(layout.nodes.find((n) => n.def.key === 'remote_production')?.label).toBe('Home Host Production');
    expect(layout.nodes.find((n) => n.def.key === 'cloud_production')?.drift).toBe('none');
    expect(layout.edges.find((e) => e.from === 'remote_stage' && e.to === 'remote_production')?.kind).toBe(
      'synced',
    );
    expect(layout.edges.find((e) => e.from === 'remote_production' && e.to === 'cloud_production')?.kind).toBe(
      'inactive',
    );
    expect(layout.summary).toMatchObject({
      activeCount: 3,
      plannedCount: 1,
      healthyCount: 3,
      driftCount: 1,
      probeableCount: 2,
      productionZoneLabel: 'Home Host',
      productionVersion: 'v0.3.0',
      productionSha: '3c84aac',
    });
  });

  it('renders only active/planned cards, supports adding/removing stages, renaming zones, HTTPS validation, and live probes', async () => {
    const patchCalls: Array<Record<string, unknown>> = [];
    const probeCalls: Array<Record<string, unknown>> = [];
    let serverDeps = [...(softwareProject.deployments ?? [])];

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
          serverDeps = serverDeps.map((d) =>
            d.key === 'remote_stage'
              ? { ...d, status: 'healthy' as const, version: 'v0.4.0', commitSha: '999aaaa', checkedAt: '2026-12-15T20:10:00.000Z' }
              : d,
          );
          return Promise.resolve(
            new Response(
              JSON.stringify({
                projectId: 'prj_deploy_ui',
                deployments: serverDeps,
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
            deployments: Array<{
              key: Project['deployments'] extends Array<infer T> | undefined ? (T extends { key: infer K } ? K : never) : string;
              zone?: string | null;
              status?: string;
              version?: string | null;
              commitSha?: string | null;
            }>;
          };
          patchCalls.push(body as unknown as Record<string, unknown>);
          const byKey = new Map(serverDeps.map((d) => [d.key, d]));
          for (const u of body.deployments) {
            const prev = byKey.get(u.key as typeof serverDeps[number]['key']);
            const nextZone = u.zone === null ? undefined : (u.zone ?? prev?.zone);
            byKey.set(u.key as typeof serverDeps[number]['key'], {
              ...(prev ?? { key: u.key, status: 'unknown', updatedAt: '2026-12-15T20:05:00.000Z' }),
              ...(nextZone ? { zone: nextZone } : {}),
              ...(u.status ? { status: u.status } : {}),
              ...(u.version ? { version: u.version } : {}),
              ...(u.commitSha ? { commitSha: u.commitSha } : {}),
              updatedAt: '2026-12-15T20:05:00.000Z',
            } as typeof serverDeps[number]);
          }
          serverDeps = [...byKey.values()];
          return Promise.resolve(
            new Response(JSON.stringify({ projectId: 'prj_deploy_ui', deployments: serverDeps }), { status: 200 }),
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
    // Only the 4 active/planned cards render (local_stage & remote_dev are hidden)
    expect(document.querySelectorAll('[data-deployment-card]')).toHaveLength(4);
    expect(document.querySelector('[data-deployment-card="local_stage"]')).toBeNull();
    expect(document.querySelector('[data-deployment-zone="remote"]')?.textContent).toContain('Home Host');
    expect(document.querySelector('[data-deployment-zone="cloud"]')?.getAttribute('data-zone-planned')).toBe('true');

    // Add remote_dev via "+ Add stage" dropdown -> inherits custom zone "Home Host"
    fireEvent.change(document.querySelector('[data-deployments-add-stage]')!, {
      target: { value: 'remote_dev' },
    });
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]).toEqual({
      deployments: [{ key: 'remote_dev', zone: 'Home Host', status: 'unknown', updatedBy: 'owner' }],
    });

    // Clicking Remote Stage and entering insecure http:// health URL shows inline validation error
    fireEvent.click(document.querySelector('[data-deployment-card="remote_stage"]')!);
    fireEvent.change(document.querySelector('[data-dep-field="healthUrl"]')!, {
      target: { value: 'http://insecure.example.com/health' },
    });
    fireEvent.click(document.querySelector('[data-dep-save]')!);
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/https:\/\//i);

    // Clicking Check health probes configured active stages via POST
    fireEvent.click(document.querySelector('[data-deployments-probe-all]')!);
    await waitFor(() => expect(probeCalls).toHaveLength(1));

    // Pressing Escape inside an inspector field closes the inspector and restores focus to the card
    const noteField = document.querySelector<HTMLTextAreaElement>('[data-dep-field="note"]')!;
    noteField.focus();
    fireEvent.keyDown(noteField, { key: 'Escape' });
    expect(document.querySelector('[data-deployment-panel]')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-deployment-card="remote_stage"]'));

    // Removing a stage sets status: 'not_configured' and clears stale deployment metadata
    fireEvent.click(document.querySelector('[data-deployment-card="cloud_production"]')!);
    fireEvent.click(document.querySelector('[data-dep-remove]')!);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]).toEqual({
      deployments: [
        {
          key: 'cloud_production',
          status: 'not_configured',
          label: null,
          version: null,
          commitSha: null,
          branch: null,
          url: null,
          healthUrl: null,
          note: null,
          probeNote: null,
          deployedAt: null,
          checkedAt: null,
          updatedBy: 'owner',
        },
      ],
    });
    await waitFor(() => expect(document.querySelector('[data-deployment-panel]')).toBeNull());
  });

  it('opens deployment-only projects on ProjectProgressPage, submits only dirty fields, and propagates zone renames across the scope', async () => {
    const patchBodies: Array<Record<string, unknown>> = [];
    const wsData: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: [
        {
          ...softwareProject,
          deployments: [
            ...(softwareProject.deployments ?? []),
            {
              key: 'remote_dev',
              zone: 'Home Host',
              status: 'not_configured',
              updatedAt: '2026-12-15T19:40:00.000Z',
            },
          ],
        },
      ],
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

    // Edit ONLY note on remote_production -> PATCH must omit untouched fields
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

    // Renaming Zone label updates every stored stage in the same scope atomically (including removed ones)
    fireEvent.change(document.querySelector('[data-dep-field="zone"]')!, {
      target: { value: 'Cluster A' },
    });
    fireEvent.click(document.querySelector('[data-dep-save]')!);
    await waitFor(() => expect(patchBodies).toHaveLength(2));
    expect(patchBodies[1]).toEqual({
      deployments: [
        { key: 'remote_production', updatedBy: 'owner', zone: 'Cluster A' },
        { key: 'remote_dev', zone: 'Cluster A', updatedBy: 'owner' },
        { key: 'remote_stage', zone: 'Cluster A', updatedBy: 'owner' },
      ],
    });
  });

  it('renders an empty state when no active/planned stages exist and does not claim sync when a stage lacks version/SHA', () => {
    const emptyProject: Project = {
      ...softwareProject,
      deployments: [{ key: 'local_stage', status: 'not_configured', updatedAt: '2026-12-15T20:00:00.000Z' }],
    };
    const emptyLayout = computeDeploymentsGraphLayout({ project: emptyProject });
    expect(emptyLayout.nodes).toHaveLength(0);
    expect(emptyLayout.zones).toHaveLength(0);
    expect(emptyLayout.availableToAdd).toHaveLength(8);

    const wsData: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: [emptyProject],
    };
    render(
      <WorkspaceProvider initialData={wsData}>
        <MemoryRouter initialEntries={['/projects/prj_deploy_ui?view=deployments']}>
          <MapFrame
            project={emptyProject}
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
    expect(document.querySelector('[data-deployments-empty]')).toBeTruthy();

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
    expect(layout.summary.nonBaselineActiveCount).toBe(1);
    expect(layout.summary.inSyncCount).toBe(0);
    expect(layout.summary.allActiveInSync).toBe(false);

    // Version-only production baseline with conflicting SHAs upstream must never report global sync
    const conflictingShaProject: Project = {
      ...softwareProject,
      deployments: [
        {
          key: 'local_dev',
          status: 'healthy',
          version: 'v0.3.0',
          commitSha: 'aaaa111',
          updatedAt: '2026-12-15T20:00:00.000Z',
        },
        {
          key: 'remote_stage',
          status: 'healthy',
          version: 'v0.3.0',
          commitSha: 'bbbb222',
          updatedAt: '2026-12-15T20:00:00.000Z',
        },
        {
          key: 'remote_production',
          status: 'healthy',
          version: 'v0.3.0',
          updatedAt: '2026-12-15T20:00:00.000Z',
        },
      ],
    };
    const conflictLayout = computeDeploymentsGraphLayout({ project: conflictingShaProject });
    expect(conflictLayout.edges.find((e) => e.from === 'local_dev' && e.to === 'remote_stage')?.kind).toBe('promote');
    expect(conflictLayout.summary.allActiveInSync).toBe(false);
  });
});
