import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PublishDocumentInput } from '@pharos/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';

let home: string;
let store: PharosStore;
let projectId: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'pharos-wiki-'));
  store = new PharosStore(home);
  projectId = store.createProject({ name: 'Handbook', summary: 'Wiki tests' }).id;
});

afterEach(() => {
  store.close();
  rmSync(home, { recursive: true, force: true });
});

function page(id: string, fields: Partial<PublishDocumentInput> = {}) {
  return {
    projectId,
    id,
    folder: 'Handbook',
    title: id,
    summary: 'Release guidance',
    takeaway: 'Follow these steps for each release.',
    html: '<main><h1>Release guidance</h1><p>Check the build before publishing.</p></main>',
    ...fields,
  };
}

function publish(id: string, fields?: Partial<PublishDocumentInput>) {
  return store.publishDocument(page(id, fields)).document;
}

describe('Two-level document hierarchy', () => {
  it('rejects self-parenting and both ways of creating a third level, including archived children', () => {
    expect(() => publish('root', { parentDocumentId: 'root' })).toThrow(/own parent/);
    publish('root');
    publish('other');
    publish('child', { parentDocumentId: 'root' });
    expect(() => publish('leaf', { parentDocumentId: 'child' })).toThrow(/max depth/);
    expect(() => publish('root', { parentDocumentId: 'child' })).toThrow(/max depth/);
    expect(() => publish('root', { parentDocumentId: 'other' })).toThrow(/children/);
    store.setArchived('document', 'child', { archived: true });
    expect(() => publish('root', { parentDocumentId: 'other' })).toThrow(/children/);
    expect(store.getDocument('root').parentDocumentId).toBeNull();
    expect(() => store.getDocument('leaf')).toThrow(/not found/i);
  });

  it('blocks new archived parents, preserves existing links, and allows moving or detaching children', () => {
    publish('root');
    publish('other');
    publish('child', { parentDocumentId: 'root', sortOrder: 9, supersededBy: 'other' });
    store.setArchived('document', 'root', { archived: true });
    expect(() => publish('new', { parentDocumentId: 'root' })).toThrow(/archived/);
    expect(publish('child', { summary: 'New summary' })).toMatchObject({
      parentDocumentId: 'root',
      sortOrder: 9,
      supersededBy: 'other',
    });
    expect(publish('child', { parentDocumentId: 'other' }).parentDocumentId).toBe('other');
    expect(publish('child', { parentDocumentId: null })).toMatchObject({
      parentDocumentId: null,
      sortOrder: 9,
      supersededBy: 'other',
      revisionNumber: 1,
    });
    expect(publish('child', { supersededBy: null })).toMatchObject({
      sortOrder: 9,
      supersededBy: null,
    });
  });

  it.each(['parentDocumentId', 'supersededBy'] as const)(
    'rejects missing and cross-project %s targets with store errors before mutating content',
    (field) => {
      const other = store.createProject({ name: 'Other', summary: 'Separate handbook' });
      publish('foreign', { projectId: other.id });
      publish('local');
      for (const [target, statusCode] of [
        ['missing', 404],
        ['foreign', 409],
      ] as const) {
        expect(() => publish('local', { [field]: target, title: 'Invalid' })).toThrow(
          expect.objectContaining({ name: 'PharosStoreError', statusCode }),
        );
      }
      expect(store.getDocument('local')).toMatchObject({ title: 'local', revisionNumber: 1 });
    },
  );

  it('rejects self, two-node and multi-hop replacement cycles and permits a broken chain', () => {
    publish('c');
    publish('b', { supersededBy: 'c' });
    publish('a', { supersededBy: 'b' });
    expect(() => publish('c', { supersededBy: 'c' })).toThrow(/itself/);
    expect(() => publish('c', { supersededBy: 'b' })).toThrow(/cycle/);
    expect(() => publish('c', { supersededBy: 'a' })).toThrow(/cycle/);
    expect(store.getDocument('c').supersededBy).toBeNull();
    publish('b', { supersededBy: null });
    expect(publish('c', { supersededBy: 'a' }).supersededBy).toBe('a');
  });

  it('promotes all children, clears only deleted targets and invalidates stale upload preconditions', () => {
    publish('root');
    publish('latest');
    const links = { parentDocumentId: 'root', supersededBy: 'latest', sortOrder: 5 };
    const first = publish('first', links);
    publish('second', links);
    store.setArchived('document', 'second', { archived: true });
    const slim = () => store.getWorkspace({ slim: true }).documents.find((d) => d.id === 'first');
    expect(slim()).toMatchObject({ ...links, htmlOmitted: true });
    const prepared = store.inspectPublishTarget(projectId, 'first');
    store.deleteDocument('root');
    expect(slim()).toMatchObject({ ...links, parentDocumentId: null });
    expect(() =>
      store.publishDocumentWithPrecondition(page('first', links), {
        mode: 'update',
        expectedFingerprint: prepared.fingerprint!,
      }),
    ).toThrow(/modified/);
    store.deleteDocument('latest');
    store.close();
    store = new PharosStore(home);
    for (const id of ['first', 'second']) {
      expect(store.getDocument(id)).toMatchObject({
        parentDocumentId: null,
        sortOrder: 5,
        supersededBy: null,
        revisionNumber: 1,
      });
    }
    expect(store.getDocument('first').html).toBe(first.html);
    expect(store.getProjectSnapshot(projectId).documents[0]?.reportUrl).toBe('/reports/first');
  });

  it('restores out-of-order links and rejects invalid workspace replacements atomically', () => {
    publish('root');
    const links = { parentDocumentId: 'root', sortOrder: -1, supersededBy: 'root' };
    publish('child', links);
    store.setArchived('document', 'root', { archived: true });
    const backup = store.getWorkspace();
    backup.documents.sort((a, b) => a.id.localeCompare(b.id));
    store.replaceWorkspace(backup);
    expect(store.getDocument('child')).toMatchObject(links);
    const root = backup.documents.find((d) => d.id === 'root')!;
    root.supersededBy = 'child';
    expect(() => store.replaceWorkspace(backup)).toThrow(/cycle/);
    expect(store.getDocument('root').supersededBy).toBeNull();
    expect(store.getDocument('child')).toMatchObject(links);
  });

  it('allows repeating an unchanged archived parentDocumentId on re-publish and metadata update, while rejecting a new archived parent', () => {
    publish('root');
    publish('otherArchived');
    publish('child', { parentDocumentId: 'root', sortOrder: 1 });
    store.setArchived('document', 'root', { archived: true });
    store.setArchived('document', 'otherArchived', { archived: true });

    // Re-publishing and PATCHing with the existing archived parent unchanged succeed cleanly
    expect(publish('child', { parentDocumentId: 'root', sortOrder: 2 })).toMatchObject({
      parentDocumentId: 'root',
      sortOrder: 2,
    });
    expect(store.renameDocument('child', { parentDocumentId: 'root', sortOrder: 3 })).toMatchObject({
      parentDocumentId: 'root',
      sortOrder: 3,
    });

    // Assigning a different archived document as parent still fails loudly
    expect(() => publish('child', { parentDocumentId: 'otherArchived' })).toThrow(/archived/i);
    expect(() => store.renameDocument('child', { parentDocumentId: 'otherArchived' })).toThrow(
      /archived/i,
    );
  });
});

describe('Topic reuse guidance', () => {
  it.each([
    ['Reviews', 'Review'],
    ['Architecture', 'architecture'],
    ['Design Review', 'design   reviews'],
    ['Policies', 'Policy'],
    ['Status', 'Statuses'],
  ])('warns without blocking or rewriting %s vs %s', (existing, topic) => {
    publish('original', { folder: existing });
    const result = store.publishDocument(page('next', { topic }));
    expect(result.qualityWarnings).toContainEqual(expect.stringContaining(`Reuse "${existing}"`));
    expect(store.getDocument('next')).toMatchObject({
      topic,
      qualityWarnings: result.qualityWarnings,
    });
    // Exact reuse wins even when another spelling also exists.
    for (const folder of [existing, topic]) {
      expect(publish('again', { folder }).qualityWarnings.join(' ')).not.toMatch(
        /duplicate topic/i,
      );
    }
  });

  it('ignores unrelated, archived and foreign topics and includes active file-only topics', () => {
    const other = store.createProject({ name: 'Other', summary: 'Separate handbook' });
    publish('foreign', { projectId: other.id, topic: 'Reviews' });
    publish('archived', { topic: 'REVIEW' });
    store.setArchived('document', 'archived', { archived: true });
    publish('unrelated', { topic: 'Review Board' });
    expect(publish('local', { folder: 'Review' }).qualityWarnings.join(' ')).not.toMatch(
      /duplicate topic/i,
    );
    store.attachFile({
      projectId,
      topic: 'Diagrams',
      name: 'Map',
      summary: 'Architecture map',
      contentText: 'Map',
    });
    expect(publish('map', { folder: 'Diagram' }).qualityWarnings.join(' ')).toMatch(
      /duplicate topic/i,
    );
  });
});
