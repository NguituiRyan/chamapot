import { describe, expect, it } from 'vitest';
import { pageTitle, pageTitlesFor, pagesFor } from '@/app/dashboard/page-titles';
import type { SavedReport } from '@/app/dashboard/reports-store';

// A report with the given page ids in order, and the saved titles for some of them.
const reportWith = (pageIds: string[], pageTitles: Record<string, string> = {}) =>
  ({
    id: 'report-1',
    name: 'Test report',
    pageTitles,
    state: { selectedPageId: pageIds[0], pages: pageIds.map((id) => ({ id })) },
    updatedAt: '2026-12-01T10:00:00.000Z',
  }) as unknown as SavedReport;

describe('pageTitle', () => {
  it('returns the saved title for a page that has one', () => {
    const report = reportWith(['a', 'b'], { a: 'Overview', b: 'Payouts' });
    expect(pageTitle(report, 'b')).toBe('Payouts');
  });

  it('numbers an unsaved page by its position in the report', () => {
    const report = reportWith(['a', 'b', 'c'], { b: 'Summary' });
    expect(pageTitle(report, 'a')).toBe('Page 1');
    expect(pageTitle(report, 'c')).toBe('Page 3');
  });

  it('prefers the saved title over the positional number', () => {
    const report = reportWith(['a', 'b'], { a: 'Overview' });
    expect(pageTitle(report, 'a')).toBe('Overview');
    expect(pageTitle(report, 'b')).toBe('Page 2');
  });
});

describe('pagesFor', () => {
  it('lists every page in report order with its saved or numbered title', () => {
    const report = reportWith(['a', 'b', 'c'], { b: 'Summary' });
    expect(pagesFor(report)).toEqual([
      { id: 'a', title: 'Page 1' },
      { id: 'b', title: 'Summary' },
      { id: 'c', title: 'Page 3' },
    ]);
  });

  it('returns an empty list for a report with no pages', () => {
    expect(pagesFor(reportWith([]))).toEqual([]);
  });
});

describe('pageTitlesFor', () => {
  it('maps each page id to its title', () => {
    const report = reportWith(['a', 'b', 'c'], { a: 'Overview', c: 'Treasurer' });
    expect(pageTitlesFor(report)).toEqual({ a: 'Overview', b: 'Page 2', c: 'Treasurer' });
  });

  it('returns an empty map for a report with no pages', () => {
    expect(pageTitlesFor(reportWith([]))).toEqual({});
  });
});
