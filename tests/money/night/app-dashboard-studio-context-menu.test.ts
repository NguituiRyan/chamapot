import { describe, expect, it, vi } from 'vitest';
import type { AgGetContextMenuParams } from 'ag-studio';
import { chamaContextMenu } from '@/app/dashboard/studio/context-menu';
import type { ChamaMenuActions } from '@/app/dashboard/studio/context-menu';
import type { ChamaContribution, ChamaCycle, ChamaMember, ChamaSnapshot } from '@/lib/chama/types';

const grace = { id: 'grace', group_id: 'g', handle: 'grace', full_name: 'Grace Wanjiku', email: 'grace@example.com', role: 'chair' } as ChamaMember;
const wanjiru = { id: 'wanjiru', group_id: 'g', handle: 'wanjiru', full_name: 'Wanjiru Kamau', email: 'wanjiru@example.com', role: 'member' } as ChamaMember;
const mumbi = { id: 'mumbi', group_id: 'g', handle: 'mumbi', full_name: 'Mumbi Njeri', email: 'mumbi@example.com', role: 'secretary' } as ChamaMember;

const cycle7 = { id: 'cycle-7', group_id: 'g', number: 7, label: 'November 2026', starts_on: '2026-11-01', due_on: '2026-11-07', status: 'collecting' } as ChamaCycle;
const cycle8 = { id: 'cycle-8', group_id: 'g', number: 8, label: 'December 2026', starts_on: '2026-12-01', due_on: '2026-12-07', status: 'upcoming' } as ChamaCycle;

const graceUnpaid = {
  id: 'c-grace-7', group_id: 'g', cycle_id: 'cycle-7', member_id: 'grace', amount: 50, status: 'invoiced',
  paypal_invoice_id: 'INV2-GRACE', paypal_invoice_number: 'UMOJA-C7-GRACE', paypal_invoice_url: null, paid_at: null,
} as ChamaContribution;
const wanjiruPaid = {
  id: 'c-wanjiru-7', group_id: 'g', cycle_id: 'cycle-7', member_id: 'wanjiru', amount: 50, status: 'paid',
  paypal_invoice_id: 'INV2-WANJIRU', paypal_invoice_number: 'UMOJA-C7-WANJIRU', paid_at: '2026-11-07T12:00:00Z',
} as ChamaContribution;

function snapshot(contributions: ChamaContribution[] = [graceUnpaid, wanjiruPaid], currentCycleId: string | null = 'cycle-7'): ChamaSnapshot {
  return {
    group: {} as ChamaSnapshot['group'],
    members: [grace, wanjiru, mumbi],
    cycles: [cycle7, cycle8],
    contributions,
    payouts: [],
    approvals: [],
    rules: [],
    events: [],
    currentCycleId,
  };
}

function actionsFor(snap: ChamaSnapshot): ChamaMenuActions {
  return {
    snapshot: vi.fn(() => snap),
    remind: vi.fn(),
    recordCash: vi.fn(),
    openStatement: vi.fn(),
    focusMember: vi.fn(),
    goTo: vi.fn(),
  };
}

type Item = { name: string; disabled?: boolean; tooltip?: string; action?: () => void };
type Entry = Item | 'separator';

const params = (filter?: object, restoreFocusOnClose?: () => void) =>
  ({ filter, restoreFocusOnClose }) as unknown as AgGetContextMenuParams;
const eq = (fieldId: string, value: unknown) => ({ field: { id: fieldId }, operator: 'equals', value });
const open = (actions: ChamaMenuActions, filter?: object, restoreFocusOnClose?: () => void) =>
  chamaContextMenu(actions)(params(filter, restoreFocusOnClose)) as unknown as Entry[];
const names = (items: Entry[]) => items.map((i) => (i === 'separator' ? '---' : i.name));
const entry = (items: Entry[], name: string) => items.find((i): i is Item => i !== 'separator' && i.name === name) as Item;

const STATEMENT_ITEMS = ['Open member statement', 'Drill through to Grace’s statement', 'Focus dashboard on Grace'];

describe('chamaContextMenu: which member and cycle the click means', () => {
  it('offers nothing when the filter names no member or uses an unsupported operator', () => {
    const actions = actionsFor(snapshot());
    expect(open(actions, undefined)).toEqual([]);
    expect(open(actions, eq('members.full_name', 'Nobody Here'))).toEqual([]);
    expect(open(actions, eq('contributions.invoice_number', 'NO-SUCH-INVOICE'))).toEqual([]);
    expect(open(actions, { field: { id: 'members.full_name' }, operator: 'contains', value: 'Grace' })).toEqual([]);
    expect(actions.focusMember).not.toHaveBeenCalled();
  });

  it('takes the PayPal invoice number over a conflicting name', () => {
    const items = open(actionsFor(snapshot()), {
      conditions: [eq('contributions.invoice_number', 'UMOJA-C7-GRACE'), eq('members.full_name', 'Wanjiru Kamau')],
    });
    expect(names(items)).toContain('Send PayPal reminder');
    expect(names(items)).toContain('Focus dashboard on Grace');
    expect(names(items)).not.toContain('Focus dashboard on Wanjiru');
  });

  it.each([
    ['full name', eq('members.full_name', 'Grace Wanjiku')],
    ['payout recipient handle', eq('payouts.recipient_handle', 'grace')],
    ['member handle', eq('members.handle', 'grace')],
    ['first name', eq('members.first_name', 'Grace')],
    ['approval recipient name', eq('approvals.recipient_name', 'Grace Wanjiku')],
    ['single-value list', { field: { id: 'members.full_name' }, operator: 'isIn', value: ['Grace Wanjiku'] }],
  ])('finds Grace by %s and her unpaid contribution', (_label, filter) => {
    const items = open(actionsFor(snapshot()), filter);
    expect(names(items)).toContain('Send PayPal reminder');
    expect(names(items)).toContain('Focus dashboard on Grace');
  });

  it('matches nobody for a list of two names, since the value is ambiguous', () => {
    const items = open(actionsFor(snapshot()), { field: { id: 'members.full_name' }, operator: 'isIn', value: ['Grace Wanjiku', 'Wanjiru Kamau'] });
    expect(items).toEqual([]);
  });

  it('flattens nested AND filters and applies the cycle they name', () => {
    const items = open(actionsFor(snapshot()), { conditions: [eq('members.full_name', 'Grace Wanjiku'), eq('cycles.number', 8)] });
    expect(names(items)).toEqual(STATEMENT_ITEMS);
  });

  it('falls back to the current cycle when the filter names none', () => {
    const items = open(actionsFor(snapshot()), eq('members.full_name', 'Grace Wanjiku'));
    expect(entry(items, 'Send PayPal reminder').tooltip).toBe('Re-send Grace’s November 2026 PayPal invoice (UMOJA-C7-GRACE)');
  });

  it('uses the cycle the filter names over the current cycle', () => {
    const items = open(actionsFor(snapshot(undefined, 'cycle-8')), { conditions: [eq('members.full_name', 'Grace Wanjiku'), eq('cycles.cycle', '07 · Nov')] });
    expect(entry(items, 'Send PayPal reminder').tooltip).toBe('Re-send Grace’s November 2026 PayPal invoice (UMOJA-C7-GRACE)');
  });

  it.each([
    ['cycle number', eq('cycles.number', 8)],
    ['cycle number as text', eq('contributions.cycle_number', '8')],
    ['cycle label', eq('cycles.label', 'December 2026')],
    ['cycle name', eq('payouts.cycle', '08 · Dec')],
  ])('selects December by %s, where Grace has no contribution', (_label, cycleFilter) => {
    const items = open(actionsFor(snapshot()), { conditions: [eq('members.full_name', 'Grace Wanjiku'), cycleFilter] });
    expect(names(items)).toEqual(STATEMENT_ITEMS);
  });

  it('builds the full unpaid menu with an enabled reminder', () => {
    const items = open(actionsFor(snapshot()), eq('members.full_name', 'Grace Wanjiku'));
    expect(names(items)).toEqual(['Send PayPal reminder', 'Record cash payment', '---', ...STATEMENT_ITEMS]);
    const reminder = entry(items, 'Send PayPal reminder');
    expect(reminder.disabled).toBe(false);
    expect(reminder.tooltip).toBe('Re-send Grace’s November 2026 PayPal invoice (UMOJA-C7-GRACE)');
    expect(entry(items, 'Record cash payment').tooltip).toBe('Record Grace’s cash for November 2026 against her PayPal invoice');
  });

  it('omits the invoice number from the reminder tooltip when there is none', () => {
    const noNumber = { ...graceUnpaid, paypal_invoice_number: null } as ChamaContribution;
    const items = open(actionsFor(snapshot([noNumber, wanjiruPaid])), eq('members.full_name', 'Grace Wanjiku'));
    expect(entry(items, 'Send PayPal reminder').tooltip).toBe('Re-send Grace’s November 2026 PayPal invoice');
  });

  it('disables the reminder when no PayPal invoice exists yet', () => {
    const noInvoice = { ...graceUnpaid, paypal_invoice_id: null, paypal_invoice_number: null } as ChamaContribution;
    const items = open(actionsFor(snapshot([noInvoice, wanjiruPaid])), eq('members.full_name', 'Grace Wanjiku'));
    const reminder = entry(items, 'Send PayPal reminder');
    expect(reminder.disabled).toBe(true);
    expect(reminder.tooltip).toBe('No PayPal invoice yet: create this cycle’s invoices first');
  });

  it('shows a paid contribution as a disabled row with its paid date', () => {
    const items = open(actionsFor(snapshot()), eq('members.full_name', 'Wanjiru Kamau'));
    expect(names(items)).toEqual(['Wanjiru paid November 2026 on 7 Nov', '---', 'Open member statement', 'Drill through to Wanjiru’s statement', 'Focus dashboard on Wanjiru']);
    expect(entry(items, 'Wanjiru paid November 2026 on 7 Nov').disabled).toBe(true);
  });

  it('omits the date from a paid row whose payment date is unknown', () => {
    const paidNoDate = { ...wanjiruPaid, paid_at: null } as ChamaContribution;
    const items = open(actionsFor(snapshot([graceUnpaid, paidNoDate])), eq('members.full_name', 'Wanjiru Kamau'));
    expect(names(items)[0]).toBe('Wanjiru paid November 2026');
  });

  it('offers only the statement actions when the member has no contribution in the cycle', () => {
    const items = open(actionsFor(snapshot()), eq('members.full_name', 'Mumbi Njeri'));
    expect(names(items)).toEqual(['Open member statement', 'Drill through to Mumbi’s statement', 'Focus dashboard on Mumbi']);
  });

  it('wires each menu item to its action with the matching member and contribution', () => {
    const actions = actionsFor(snapshot());
    const restore = vi.fn();
    const items = open(actions, eq('members.full_name', 'Grace Wanjiku'), restore);

    entry(items, 'Send PayPal reminder').action?.();
    expect(actions.remind).toHaveBeenCalledWith(graceUnpaid, grace);

    entry(items, 'Record cash payment').action?.();
    expect(actions.recordCash).toHaveBeenCalledWith(graceUnpaid, grace);

    entry(items, 'Open member statement').action?.();
    expect(actions.goTo).toHaveBeenCalledWith('/members/grace');

    entry(items, 'Drill through to Grace’s statement').action?.();
    expect(actions.openStatement).toHaveBeenCalledWith(grace, restore);

    entry(items, 'Focus dashboard on Grace').action?.();
    expect(actions.focusMember).toHaveBeenCalledWith(grace);
  });
});
