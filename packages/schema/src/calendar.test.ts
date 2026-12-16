import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  buildCalendarIcs,
  collectCalendarEvents,
  extractCalendarDateKey,
  isValidIanaTimeZone,
  parseCalendarDateTime,
  type WorkspaceData,
} from './index.js';

function sampleWorkspace(): WorkspaceData {
  return {
    projects: [
      {
        id: 'prj_alpha',
        name: 'Alpha Launch',
        slug: 'alpha-launch',
        category: 'Product',
        summary: 'Active launch',
        goal: 'Ship v1',
        status: 'on_track',
        accent: 'blue',
        currentStageId: 'stg_a1',
        isSample: false,
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'prj_sample',
        name: 'Sample Demo',
        slug: 'sample-demo',
        category: 'Product',
        summary: 'Example project',
        goal: 'Demo',
        status: 'on_track',
        accent: 'amber',
        currentStageId: 'stg_s1',
        isSample: true,
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'prj_archived',
        name: 'Old Archive',
        slug: 'old-archive',
        category: 'Product',
        summary: 'Archived project',
        goal: 'Done',
        status: 'completed',
        accent: 'teal',
        currentStageId: null,
        archivedAt: '2026-11-01T00:00:00.000Z',
        isSample: false,
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ],
    stages: [
      {
        id: 'stg_a1',
        projectId: 'prj_alpha',
        title: 'Beta Release',
        order: 1,
        status: 'active',
        summary: 'Ship beta',
        targetDate: '2026-12-20',
      },
      {
        id: 'stg_a0',
        projectId: 'prj_alpha',
        title: 'Kickoff',
        order: 0,
        status: 'done',
        summary: 'Done kickoff',
        targetDate: '2026-12-01',
      },
      {
        id: 'stg_s1',
        projectId: 'prj_sample',
        title: 'Sample Milestone',
        order: 0,
        status: 'active',
        summary: 'Hidden when samples disabled',
        targetDate: '2026-12-21',
      },
      {
        id: 'stg_old',
        projectId: 'prj_archived',
        title: 'Old Milestone',
        order: 0,
        status: 'active',
        summary: 'Hidden by project archive',
        targetDate: '2026-12-22',
      },
    ],
    items: [
      {
        id: 'itm_open',
        projectId: 'prj_alpha',
        stageId: 'stg_a1',
        title: 'Finalize QA checklist',
        kind: 'action',
        status: 'open',
        dueDate: '2026-12-18',
        summary: 'Verify signoff',
        outcomes: [],
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'itm_tz',
        projectId: 'prj_alpha',
        stageId: 'stg_a1',
        title: 'Timezone sensitive deadline',
        kind: 'deadline',
        status: 'in_progress',
        dueDate: '2026-12-18T20:00:00.000Z',
        summary: 'Dec 18 in Chicago, Dec 19 in Seoul',
        outcomes: [],
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'itm_done',
        projectId: 'prj_alpha',
        stageId: 'stg_a0',
        title: 'Completed task',
        kind: 'action',
        status: 'done',
        dueDate: '2026-12-05',
        summary: 'Already done',
        outcomes: [],
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        updatedAt: '2026-12-05T10:00:00.000Z',
      },
      {
        id: 'itm_archived',
        projectId: 'prj_alpha',
        stageId: 'stg_a1',
        title: 'Archived task',
        kind: 'action',
        status: 'open',
        dueDate: '2026-12-19',
        archivedAt: '2026-12-10T00:00:00.000Z',
        summary: 'Should not appear',
        outcomes: [],
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
    ],
    documents: [],
    requests: [],
    decisions: [
      {
        id: 'dec_open',
        projectId: 'prj_alpha',
        title: 'Approve pricing tier',
        context: 'Choose launch pricing',
        status: 'open',
        dueDate: '2026-12-18',
        options: [
          { id: 'opt_1', label: 'A', summary: 'Option A' },
          { id: 'opt_2', label: 'B', summary: 'Option B' },
        ],
        sourceFileIds: [],
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
    ],
    files: [],
  };
}

describe('calendar projection and RFC 5545 serializer', () => {
  it('validates IANA time zones cleanly', () => {
    expect(isValidIanaTimeZone('UTC')).toBe(true);
    expect(isValidIanaTimeZone('America/Chicago')).toBe(true);
    expect(isValidIanaTimeZone('Asia/Seoul')).toBe(true);
    expect(isValidIanaTimeZone('')).toBe(false);
    expect(isValidIanaTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidIanaTimeZone('America/Chicago\r\nX-BAD:1')).toBe(false);
  });

  it('strictly parses dates and timestamps with consistent offset-free parity and impossible-date rejection', () => {
    expect(extractCalendarDateKey('2026-12-18', 'Asia/Seoul')).toBe('2026-12-18');
    expect(extractCalendarDateKey('2026-12-18', 'America/Chicago')).toBe('2026-12-18');
    expect(extractCalendarDateKey('2026-12-18T20:00:00.000Z', 'America/Chicago')).toBe('2026-12-18');
    expect(extractCalendarDateKey('2026-12-18T20:00:00.000Z', 'Asia/Seoul')).toBe('2026-12-19');
    // Offset-free wall-clock timestamps stay identical across runtimes/timezones
    expect(parseCalendarDateTime('2026-12-18T20:00:00', 'UTC')).toEqual({
      day: '2026-12-18',
      hour: 20,
      minute: 0,
    });
    expect(parseCalendarDateTime('2026-12-18T20:00:00', 'Asia/Seoul')).toEqual({
      day: '2026-12-18',
      hour: 20,
      minute: 0,
    });
    // Impossible calendar dates are rejected (both date-only and timestamp)
    expect(extractCalendarDateKey('2026-02-30', 'UTC')).toBeNull();
    expect(extractCalendarDateKey('2026-02-30T00:00:00Z', 'UTC')).toBeNull();
    expect(extractCalendarDateKey('2026-12-18T25:00:00Z', 'UTC')).toBeNull();
    expect(extractCalendarDateKey('not-a-date', 'UTC')).toBeNull();
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('collects and sorts cross-project events, respecting filters, time zone, sample visibility, and archived exclusions', () => {
    const ws = sampleWorkspace();
    const openNoSamples = collectCalendarEvents(ws, {
      includeDone: false,
      includeSamples: false,
      timeZone: 'Asia/Seoul',
    });
    expect(openNoSamples.map((e) => `${e.id}@${e.date}`)).toEqual([
      'decision:dec_open@2026-12-18',
      'task:itm_open@2026-12-18',
      'task:itm_tz@2026-12-19',
      'stage:stg_a1@2026-12-20',
    ]);
    expect(openNoSamples.some((e) => e.entityId === 'itm_archived')).toBe(false);
    expect(openNoSamples.some((e) => e.entityId === 'stg_old')).toBe(false);
    expect(openNoSamples.some((e) => e.entityId === 'stg_s1')).toBe(false);

    // Samples included by default
    const withSamples = collectCalendarEvents(ws, { includeDone: false, timeZone: 'Asia/Seoul' });
    expect(withSamples.some((e) => e.entityId === 'stg_s1')).toBe(true);

    // Same workspace in America/Chicago places itm_tz on 2026-12-18
    const chicago = collectCalendarEvents(ws, {
      includeDone: false,
      includeSamples: false,
      timeZone: 'America/Chicago',
    });
    expect(chicago.find((e) => e.entityId === 'itm_tz')?.date).toBe('2026-12-18');

    // includeDone: true adds done task & done stage
    const all = collectCalendarEvents(ws, { includeDone: true, includeSamples: false, timeZone: 'UTC' });
    expect(all.some((e) => e.entityId === 'itm_done')).toBe(true);
    expect(all.some((e) => e.entityId === 'stg_a0')).toBe(true);

    // Kind filter
    const stagesOnly = collectCalendarEvents(ws, {
      kinds: ['stage'],
      includeDone: false,
      includeSamples: false,
    });
    expect(stagesOnly.map((e) => e.id)).toEqual(['stage:stg_a1']);

    // Explicitly querying an archived projectId still returns its events
    const archivedDirect = collectCalendarEvents(ws, { projectId: 'prj_archived', includeDone: false });
    expect(archivedDirect.map((e) => e.id)).toEqual(['stage:stg_old']);
  });

  it('produces strictly collision-free deterministic UIDs across punctuation and Unicode IDs', () => {
    const trickyIds = ['review/A', 'review-A', 'review_A', '_2f', '/', '일정/A', '일정-A'];
    const events = trickyIds.map((id) => ({
      id: `task:${id}`,
      entityId: id,
      kind: 'task' as const,
      projectId: 'prj_alpha',
      projectName: 'Alpha',
      projectAccent: 'blue' as const,
      title: `Task ${id}`,
      date: '2026-12-20',
      status: 'open',
      done: false,
    }));

    const fixedDate = new Date('2026-12-15T12:00:00.000Z');
    const ics1 = buildCalendarIcs(events, { generatedAt: fixedDate });
    const ics2 = buildCalendarIcs(events, { generatedAt: fixedDate });
    expect(ics1).toBe(ics2);

    const unfolded = ics1.replace(/\r\n /g, '');
    const uids = [...unfolded.matchAll(/^UID:([^\r\n]+)$/gm)].map((m) => m[1]!);
    expect(uids).toHaveLength(trickyIds.length);
    expect(new Set(uids).size).toBe(trickyIds.length);
  });

  it('generates RFC 5545 compliant .ics output with escaping, exclusive DTEND, and 75-octet UTF-8 folding including 4-byte emoji', () => {
    const events = [
      {
        id: 'decision:dec_escape',
        entityId: 'dec_escape',
        kind: 'decision' as const,
        projectId: 'prj_alpha',
        projectName: 'Alpha; Beta, Launch\\1',
        projectAccent: 'blue' as const,
        title: '🚀 긴 한국어 제목과 함께하는 아주 긴 캘린더 일정 테스트 🚀 — line 1\nline 2; confirm, ready',
        date: '2026-12-31',
        status: 'open',
        done: false,
        summary: 'Note with\r\nnewline, comma; semicolon and \\ backslash \x07bell',
      },
    ];
    const ics = buildCalendarIcs(events, {
      calendarName: 'Pharos; Test, Cal',
      generatedAt: new Date('2026-12-15T12:00:00.000Z'),
    });

    expect(ics.endsWith('\r\n')).toBe(true);
    const lines = ics.split('\r\n').slice(0, -1);
    const utf8ByteLength = (str: string) => {
      let bytes = 0;
      for (const ch of str) {
        const cp = ch.codePointAt(0) ?? 0;
        bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
      }
      return bytes;
    };
    for (const line of lines) {
      expect(utf8ByteLength(line)).toBeLessThanOrEqual(75);
    }

    // Unfold RFC 5545 continuation lines to verify logical content
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n');
    expect(unfolded).not.toContain('METHOD:PUBLISH');
    expect(unfolded).toContain('X-WR-CALNAME:Pharos\\; Test\\, Cal\r\n');
    expect(unfolded).toContain('DTSTART;VALUE=DATE:20261231\r\n');
    expect(unfolded).toContain('DTEND;VALUE=DATE:20270101\r\n');
    expect(unfolded).toContain('STATUS:CONFIRMED\r\n');
    expect(unfolded).toContain('TRANSP:TRANSPARENT\r\n');
    expect(unfolded).toContain(
      'SUMMARY:Alpha\\; Beta\\, Launch\\\\1: 🚀 긴 한국어 제목과 함께하는 아주 긴 캘린더 일정 테스트 🚀 — line 1\\nline 2\\; confirm\\, ready\r\n',
    );
    expect(unfolded).not.toContain('\x07');
    expect(unfolded).toContain('END:VEVENT\r\nEND:VCALENDAR\r\n');
  });
});
