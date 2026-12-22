import { describe, expect, it } from 'vitest';
import {
  addPage,
  hasChanges,
  pageHasWidgets,
  pageToSelect,
  removePage,
  selectPage,
  withAiPanelOpen,
  withFiltersPanelFor,
} from '@/app/dashboard/report-state';

type State = Parameters<typeof hasChanges>[0];

const fresh = (): State => ({
  schema: 'chamapot-report-v1',
  selectedPageId: 'overview',
  pages: [
    { id: 'overview', widgets: { kpi: { type: 'kpi', title: 'Pot' } }, widgetLayout: { kpi: { x: 0, y: 0 } }, layout: 'grid', filter: { cycle: 7 } },
    { id: 'members', widgets: {}, widgetLayout: {}, layout: 'grid', filter: {} },
    { id: 'payouts', widgets: { table: { type: 'table' } }, widgetLayout: {}, layout: 'grid', filter: {} },
  ],
  panels: {
    filters: { collapsed: false, width: 280 },
    ai: { collapsed: true, width: 360 },
    edit: { collapsed: false },
    data: { collapsed: false },
  },
  selection: { widgetIds: ['kpi'] },
  crossFilters: { member: 'wanjiru' },
} as unknown as State);

const page = (state: State, id: string) => (state.pages as unknown as { id: string }[]).find(p => p.id === id);

describe('hasChanges', () => {
  it('reports no change for an identical copy', () => {
    expect(hasChanges(fresh(), fresh())).toBe(false);
  });
  it('ignores the selected page, cross-filters, selection and panel state', () => {
    const state = fresh();
    Object.assign(state, {
      selectedPageId: 'members',
      selection: { widgetIds: [] },
      crossFilters: { member: 'grace' },
      panels: { filters: { collapsed: true }, ai: { collapsed: false, width: 500 }, edit: { collapsed: true }, data: { collapsed: true } },
    });
    expect(hasChanges(state, fresh())).toBe(false);
  });
  it('reports a change to a widget on a page', () => {
    const state = fresh();
    (page(state, 'overview') as any).widgets.kpi.title = 'Pot (KES)';
    expect(hasChanges(state, fresh())).toBe(true);
  });
  it('reports a change to a page filter, layout or widget layout', () => {
    const filtered = fresh();
    (page(filtered, 'overview') as any).filter.cycle = 8;
    expect(hasChanges(filtered, fresh())).toBe(true);

    const laidOut = fresh();
    (page(laidOut, 'payouts') as any).widgetLayout = { table: { x: 2, y: 1 } };
    expect(hasChanges(laidOut, fresh())).toBe(true);

    const relaid = fresh();
    (page(relaid, 'members') as any).layout = 'stack';
    expect(hasChanges(relaid, fresh())).toBe(true);
  });
  it('reports a change to the schema and to the page list', () => {
    const schema = fresh();
    (schema as any).schema = 'chamapot-report-v2';
    expect(hasChanges(schema, fresh())).toBe(true);

    expect(hasChanges(addPage(fresh(), 'new-page'), fresh())).toBe(true);
  });
});

describe('withFiltersPanelFor', () => {
  it('collapses the filters panel in both modes', () => {
    expect((withFiltersPanelFor('view', fresh()).panels as any).filters.collapsed).toBe(true);
    expect((withFiltersPanelFor('edit', fresh()).panels as any).filters.collapsed).toBe(true);
  });
  it('keeps the filters width and leaves the other panels alone', () => {
    const result = withFiltersPanelFor('edit', fresh()) as any;
    expect(result.panels.filters).toEqual({ collapsed: true, width: 280 });
    expect(result.panels.ai).toEqual({ collapsed: true, width: 360 });
    expect(result.panels.edit).toEqual({ collapsed: false });
  });
  it('creates a collapsed filters panel when none exists and does not mutate the input', () => {
    const state = { ...fresh(), panels: undefined } as unknown as State;
    const result = withFiltersPanelFor('view', state) as any;
    expect(result.panels).toEqual({ filters: { collapsed: true } });
    expect(state.panels).toBeUndefined();
  });
});

describe('selectPage', () => {
  it('selects the given page without touching the pages', () => {
    const state = fresh();
    const result = selectPage(state, 'payouts');
    expect(result.selectedPageId).toBe('payouts');
    expect(result.pages).toEqual(fresh().pages);
    expect(state.selectedPageId).toBe('overview');
  });
});

describe('pageToSelect', () => {
  it('returns the preferred page when the state has it', () => {
    expect(pageToSelect(fresh(), 'members')).toBe('members');
  });
  it('falls back to the state selection when the preferred page is missing', () => {
    expect(pageToSelect(fresh(), 'deleted-page')).toBe('overview');
  });
});

describe('addPage', () => {
  it('appends the page and selects it, leaving the input unchanged', () => {
    const state = fresh();
    const result = addPage(state, 'reminders');
    expect(result.pages.map(p => p.id)).toEqual(['overview', 'members', 'payouts', 'reminders']);
    expect(result.pages[3]).toEqual({ id: 'reminders' });
    expect(result.selectedPageId).toBe('reminders');
    expect(state.pages).toHaveLength(3);
    expect(state.selectedPageId).toBe('overview');
  });
});

describe('removePage', () => {
  it('removes an unselected page and keeps the selection', () => {
    const result = removePage(fresh(), 'members');
    expect(result.pages.map(p => p.id)).toEqual(['overview', 'payouts']);
    expect(result.selectedPageId).toBe('overview');
  });
  it('selects the page before a removed selected middle page', () => {
    const state = { ...fresh(), selectedPageId: 'payouts' } as State;
    const result = removePage(state, 'payouts');
    expect(result.pages.map(p => p.id)).toEqual(['overview', 'members']);
    expect(result.selectedPageId).toBe('members');
  });
  it('selects the page that moves into place when the first selected page is removed', () => {
    const result = removePage(fresh(), 'overview');
    expect(result.pages.map(p => p.id)).toEqual(['members', 'payouts']);
    expect(result.selectedPageId).toBe('members');
  });
  it('leaves the pages and selection unchanged for an unknown page id', () => {
    const result = removePage(fresh(), 'no-such-page');
    expect(result.pages).toEqual(fresh().pages);
    expect(result.selectedPageId).toBe('overview');
  });
});

describe('pageHasWidgets', () => {
  it('is true when the selected page has widgets', () => {
    expect(pageHasWidgets(fresh())).toBe(true);
  });
  it('is false when the selected page has no widgets', () => {
    expect(pageHasWidgets({ ...fresh(), selectedPageId: 'members' } as State)).toBe(false);
  });
  it('is false when the selected page id matches no page', () => {
    expect(pageHasWidgets({ ...fresh(), selectedPageId: 'missing' } as State)).toBe(false);
  });
});

describe('withAiPanelOpen', () => {
  it('opens the AI panel and folds the edit, data and filters panels', () => {
    const result = withAiPanelOpen(fresh()) as any;
    expect(result.panels.ai).toEqual({ collapsed: false, width: 360 });
    expect(result.panels.edit).toEqual({ collapsed: true });
    expect(result.panels.data).toEqual({ collapsed: true });
    expect(result.panels.filters).toEqual({ collapsed: true, width: 280 });
  });
  it('uses a 420 width for the AI panel when none is set', () => {
    const state = { ...fresh(), panels: {} } as unknown as State;
    const result = withAiPanelOpen(state) as any;
    expect(result.panels.ai).toEqual({ width: 420, collapsed: false });
    expect(result.panels.filters).toEqual({ collapsed: true });
  });
  it('keeps the rest of the state and does not mutate the input', () => {
    const state = fresh();
    const result = withAiPanelOpen(state);
    expect(result.selectedPageId).toBe('overview');
    expect(result.pages).toEqual(fresh().pages);
    expect((state.panels as any).ai.collapsed).toBe(true);
    expect((state.panels as any).edit.collapsed).toBe(false);
  });
});
