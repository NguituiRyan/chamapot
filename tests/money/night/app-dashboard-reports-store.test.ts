import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILT_IN_ID,
  blankReport,
  copyOf,
  defaultReport,
  findReport,
  initialReports,
  loadReports,
  newId,
  remove,
  saveReports,
  upsert,
} from '@/app/dashboard/reports-store';
import type { SavedReport, StoredReports } from '@/app/dashboard/reports-store';
import { PAGE_TITLES, dashboardReport } from '@/app/dashboard/studio/initial-report';

const KEY = 'chamapot:dashboards:v1';
const T0 = '2026-12-01T10:00:00.000Z';

// The browser's localStorage is the only outside store here; an in-memory map stands in for it.
let items: Map<string, string>;

beforeEach(() => {
  items = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  });
  // The clock is the only outside time source; pin it so updatedAt values are exact.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(T0));
});

afterEach(() => {
  vi.useRealTimers();
});

const report = (id: string, name: string): SavedReport => ({
  id,
  name,
  pageTitles: { 'page-a': 'Overview' },
  state: { selectedPageId: 'page-a', pages: [{ id: 'page-a' }] },
  updatedAt: T0,
});

const storedJson = (value: unknown) => JSON.stringify(value);

describe('built-in report', () => {
  it('is the treasurer dashboard, built from initial-report.ts and listed under BUILT_IN_ID', () => {
    const built = defaultReport();
    expect(BUILT_IN_ID).toBe('treasurer-dashboard');
    expect(built).toMatchObject({
      id: 'treasurer-dashboard',
      name: 'Treasurer dashboard',
      builtIn: true,
      updatedAt: '1970-01-01T00:00:00.000Z',
    });
    expect(built.state).toBe(dashboardReport);
    expect(built.pageTitles).toEqual(PAGE_TITLES);
    expect(Object.keys(built.pageTitles).length).toBeGreaterThan(0);
  });

  it('starts a fresh demo with only the built-in report active', () => {
    expect(initialReports()).toEqual({ reports: [defaultReport()], activeId: BUILT_IN_ID });
  });
});

describe('creating and copying', () => {
  it('newId prefixes an 8-character hex suffix and differs between calls', () => {
    const first = newId('page');
    expect(first).toMatch(/^page-[0-9a-f]{8}$/);
    expect(newId('page')).not.toBe(first);
  });

  it('blankReport makes one page named "Page 1", selected, stamped with the current time', () => {
    const blank = blankReport('Q1 review');
    const [pageId] = Object.keys(blank.pageTitles);
    expect(blank.id).toMatch(/^report-[0-9a-f]{8}$/);
    expect(blank.name).toBe('Q1 review');
    expect(blank.updatedAt).toBe(T0);
    expect(pageId).toMatch(/^page-[0-9a-f]{8}$/);
    expect(blank.pageTitles).toEqual({ [pageId]: 'Page 1' });
    expect(blank.state).toEqual({ selectedPageId: pageId, pages: [{ id: pageId }] });
    expect(blank.builtIn).toBeUndefined();
  });

  it('copyOf gives a new id, a "(copy)" name, a fresh timestamp and no built-in flag', () => {
    vi.setSystemTime(new Date('2026-12-02T08:00:00.000Z'));
    const source = defaultReport();
    const copy = copyOf(source);
    expect(copy.id).toMatch(/^report-[0-9a-f]{8}$/);
    expect(copy.id).not.toBe(BUILT_IN_ID);
    expect(copy.name).toBe('Treasurer dashboard (copy)');
    expect(copy.updatedAt).toBe('2026-12-02T08:00:00.000Z');
    expect(copy.builtIn).toBeUndefined();
    expect(copy.state).toBe(source.state);
    expect(copy.pageTitles).toEqual(source.pageTitles);
    expect(source.name).toBe('Treasurer dashboard');
  });

  it('findReport returns the matching report, or undefined when none has the id', () => {
    const a = report('a', 'A');
    const b = report('b', 'B');
    expect(findReport([a, b], 'b')).toBe(b);
    expect(findReport([a, b], 'missing')).toBeUndefined();
  });
});

describe('updates', () => {
  const a = report('a', 'A');
  const b = report('b', 'B');

  it('upsert replaces a report in place by id and leaves the input unchanged', () => {
    const current: StoredReports = { reports: [a, b], activeId: 'a' };
    const next = upsert(current, { ...b, name: 'B2' });
    expect(next.reports.map((r) => [r.id, r.name])).toEqual([['a', 'A'], ['b', 'B2']]);
    expect(next.activeId).toBe('a');
    expect(current.reports[1].name).toBe('B');
  });

  it('upsert appends a report whose id is new', () => {
    const next = upsert({ reports: [a, b], activeId: 'a' }, report('c', 'C'));
    expect(next.reports.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('remove drops a non-active report and keeps the active id', () => {
    expect(remove({ reports: [a, b], activeId: 'a' }, 'b')).toEqual({ reports: [a], activeId: 'a' });
  });

  it('remove of the active report falls back to the built-in report id', () => {
    expect(remove({ reports: [a, b], activeId: 'b' }, 'b')).toEqual({ reports: [a], activeId: BUILT_IN_ID });
  });

  it('remove of the built-in report resets it to default in place, keeping the active id', () => {
    const edited = { ...defaultReport(), name: 'Edited' };
    const next = remove({ reports: [edited, a], activeId: BUILT_IN_ID }, BUILT_IN_ID);
    expect(next.reports).toHaveLength(2);
    expect(next.reports[0]).toEqual(defaultReport());
    expect(next.reports[1]).toBe(a);
    expect(next.activeId).toBe(BUILT_IN_ID);
  });

  it('remove of the built-in report appends the default when it is not listed', () => {
    const next = remove({ reports: [a], activeId: 'a' }, BUILT_IN_ID);
    expect(next.reports.map((r) => r.id)).toEqual(['a', BUILT_IN_ID]);
    expect(next.activeId).toBe('a');
  });
});

describe('loading', () => {
  it('returns the fresh demo when nothing is stored', () => {
    expect(loadReports()).toEqual({ reports: [defaultReport()], activeId: BUILT_IN_ID });
  });

  it('lists the built-in first, uses a saved built-in copy over the code default, and keeps a valid active id', () => {
    const mine = report('report-mine', 'Mine');
    const savedBuiltIn = { ...defaultReport(), name: 'Edited' };
    items.set(KEY, storedJson({ reports: [mine, savedBuiltIn], activeId: mine.id }));
    const loaded = loadReports();
    expect(loaded.reports.map((r) => r.id)).toEqual([BUILT_IN_ID, 'report-mine']);
    expect(loaded.reports[0].name).toBe('Edited');
    expect(loaded.reports[1]).toEqual(mine);
    expect(loaded.activeId).toBe('report-mine');
  });

  it('uses the code default for the built-in report when no copy was saved', () => {
    const mine = report('report-mine', 'Mine');
    items.set(KEY, storedJson({ reports: [mine], activeId: mine.id }));
    expect(loadReports()).toEqual({ reports: [defaultReport(), mine], activeId: 'report-mine' });
  });

  it('falls back to the built-in report when the stored active id is not a listed report', () => {
    const mine = report('report-mine', 'Mine');
    items.set(KEY, storedJson({ reports: [mine], activeId: 'report-gone' }));
    expect(loadReports().activeId).toBe(BUILT_IN_ID);
  });

  it('returns the fresh demo when the stored text is not valid JSON', () => {
    items.set(KEY, '{not json');
    expect(loadReports()).toEqual({ reports: [defaultReport()], activeId: BUILT_IN_ID });
  });

  it('returns the fresh demo when the stored shape has no reports list', () => {
    items.set(KEY, storedJson({ activeId: 'report-mine' }));
    expect(loadReports()).toEqual({ reports: [defaultReport()], activeId: BUILT_IN_ID });
  });

  it('returns the fresh demo when storage cannot be read', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage blocked');
      },
    });
    expect(loadReports()).toEqual({ reports: [defaultReport()], activeId: BUILT_IN_ID });
  });
});

describe('saving', () => {
  it('writes under the dashboards key and leaves out the untouched built-in report', () => {
    const mine = report('report-mine', 'Mine');
    saveReports({ reports: [defaultReport(), mine], activeId: mine.id });
    const saved = JSON.parse(items.get(KEY) ?? 'null');
    expect(saved.reports.map((r: SavedReport) => r.id)).toEqual(['report-mine']);
    expect(saved.activeId).toBe('report-mine');
  });

  it('keeps the built-in report once its name differs from the code default', () => {
    saveReports({ reports: [{ ...defaultReport(), name: 'Edited' }], activeId: BUILT_IN_ID });
    const saved = JSON.parse(items.get(KEY) ?? 'null');
    expect(saved.reports).toHaveLength(1);
    expect(saved.reports[0]).toMatchObject({ id: BUILT_IN_ID, name: 'Edited' });
  });

  it('keeps the built-in report once its state is no longer the code default', () => {
    saveReports({ reports: [{ ...defaultReport(), state: { ...dashboardReport } }], activeId: BUILT_IN_ID });
    const saved = JSON.parse(items.get(KEY) ?? 'null');
    expect(saved.reports.map((r: SavedReport) => r.id)).toEqual([BUILT_IN_ID]);
  });

  it('round-trips through loadReports', () => {
    const mine = report('report-mine', 'Mine');
    saveReports({ reports: [defaultReport(), mine], activeId: mine.id });
    expect(loadReports()).toEqual({ reports: [defaultReport(), mine], activeId: 'report-mine' });
  });

  it('does not throw when storage rejects the write, and stores nothing', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(() => saveReports({ reports: [report('report-mine', 'Mine')], activeId: 'report-mine' })).not.toThrow();
    expect(items.has(KEY)).toBe(false);
  });
});
