import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown, paypal: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/paypal/sdk', async importOriginal => ({ ...await importOriginal<object>(), paypalSdk: () => state.paypal }));
vi.mock('@/lib/chama/snapshot', () => ({ getChamaSnapshot: async () => ({ group: state.tables.chama_groups[0], contributions: state.tables.chama_contributions }) }));

import { reconcile } from '@/lib/chama/server/reconcile';

const groupId = '30000000-0000-4000-8000-000000000001';

type Search = ReturnType<typeof vi.fn>;
const search = () => (state.paypal as { transactions: { searchTransactions: Search } }).transactions.searchTransactions;

function txn(transactionId: string | undefined, o: { amount?: string; currency?: string; status?: string; invoiceId?: string; paypalReferenceId?: string; cartInvoice?: string } = {}): any {
  return {
    cartInfo: o.cartInvoice ? { paypalInvoiceId: o.cartInvoice } : undefined,
    transactionInfo: {
      transactionId,
      transactionStatus: o.status ?? 'S',
      transactionAmount: { value: o.amount ?? '50.00', currencyCode: o.currency ?? 'USD' },
      invoiceId: o.invoiceId,
      paypalReferenceId: o.paypalReferenceId,
    },
  };
}

function page(transactionDetails: unknown[], totalPages?: number) {
  return { result: { transactionDetails, totalPages } };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
  state.tables = {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters' }],
    chama_contributions: [
      { id: 'C1', group_id: groupId, paypal_invoice_id: 'INV-A', paypal_invoice_number: 'UMOJA-1', amount: 50, currency: 'USD', status: 'paid' },
      { id: 'C2', group_id: groupId, paypal_invoice_id: 'INV-B', paypal_invoice_number: 'UMOJA-2', amount: 50, currency: 'USD', status: 'invoiced' },
    ],
    chama_events: [],
  };
  state.db = fakeDb(state.tables);
  state.paypal = { transactions: { searchTransactions: vi.fn() } };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('reconcile pagination', () => {
  it('searches the last 31 days in one page of 500 with the full field set', async () => {
    search().mockResolvedValueOnce(page([], 1));
    await reconcile('umoja-sisters');
    expect(search()).toHaveBeenCalledTimes(1);
    expect(search()).toHaveBeenNthCalledWith(1, { startDate: '2026-10-31T00:00:00Z', endDate: '2026-12-01T00:00:00Z', fields: 'all', pageSize: 500, page: 1 }, { abortSignal: expect.any(AbortSignal) });
  });

  it('treats a missing totalPages as a single page', async () => {
    search().mockResolvedValueOnce(page([txn('T1', { cartInvoice: 'INV-A' })]));
    const result = await reconcile('umoja-sisters');
    expect(search()).toHaveBeenCalledTimes(1);
    expect(result.matched).toHaveLength(1);
  });

  it('follows every page until totalPages and combines their transactions', async () => {
    search()
      .mockResolvedValueOnce(page([txn('T1', { cartInvoice: 'INV-A' })], 3))
      .mockResolvedValueOnce(page([txn('T2', { invoiceId: 'UMOJA-2' })], 3))
      .mockResolvedValueOnce(page([txn('T3', { amount: '12.00', cartInvoice: 'INV-B' })], 3));
    const result = await reconcile('umoja-sisters');
    expect(search().mock.calls.map(c => c[0].page)).toEqual([1, 2, 3]);
    expect(result.matched.map(m => m.transactionId)).toEqual(['T1', 'T2']);
    expect(result.unmatched.map(u => u.transactionId)).toEqual(['T3']);
  });

  it('fails once the search would exceed 100 pages, after exactly 100 requests', async () => {
    search().mockResolvedValue(page([], 101));
    await expect(reconcile('umoja-sisters')).rejects.toThrow('Transaction Search exceeded 100 pages; narrow the reconciliation window');
    expect(search()).toHaveBeenCalledTimes(100);
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('propagates a PayPal search failure and logs nothing', async () => {
    search().mockRejectedValueOnce(new Error('PayPal unavailable'));
    await expect(reconcile('umoja-sisters')).rejects.toThrow('PayPal unavailable');
    expect(state.tables.chama_events).toHaveLength(0);
  });
});

describe('reconcile matching', () => {
  it('matches a successful transaction through each invoice reference field', async () => {
    search().mockResolvedValueOnce(page([
      txn('T1', { cartInvoice: 'INV-A' }),
      txn('T2', { invoiceId: 'UMOJA-2' }),
      txn('T3', { paypalReferenceId: 'INV-B' }),
    ], 1));
    const result = await reconcile('umoja-sisters');
    expect(result.matched).toEqual([
      { transactionId: 'T1', contributionId: 'C1', invoiceId: 'INV-A', ledgerStatus: 'paid' },
      { transactionId: 'T2', contributionId: 'C2', invoiceId: 'INV-B', ledgerStatus: 'invoiced' },
      { transactionId: 'T3', contributionId: 'C2', invoiceId: 'INV-B', ledgerStatus: 'invoiced' },
    ]);
    expect(result.unmatched).toEqual([]);
  });

  it('counts a transaction seen twice (same transactionId across pages) once', async () => {
    search()
      .mockResolvedValueOnce(page([txn('T1', { cartInvoice: 'INV-A' })], 2))
      .mockResolvedValueOnce(page([txn('T1', { cartInvoice: 'INV-A' })], 2));
    const result = await reconcile('umoja-sisters');
    expect(result.matched).toHaveLength(1);
    expect(result.unmatched).toHaveLength(0);
  });

  it('keeps transactions without an id, since they cannot be deduplicated', async () => {
    search().mockResolvedValueOnce(page([txn(undefined, { status: 'V', cartInvoice: 'INV-A' }), txn(undefined, { status: 'V', cartInvoice: 'INV-A' })], 1));
    const result = await reconcile('umoja-sisters');
    expect(result.unmatched.map(u => u.transactionId)).toEqual([undefined, undefined]);
  });

  it('leaves a transaction unmatched when its status is not successful (S)', async () => {
    search().mockResolvedValueOnce(page([txn('T1', { status: 'V', cartInvoice: 'INV-A' })], 1));
    const result = await reconcile('umoja-sisters');
    expect(result.matched).toEqual([]);
    expect(result.unmatched).toEqual([{ transactionId: 'T1', reason: 'No successful transaction with matching invoice, currency and amount', transaction: expect.objectContaining({ transactionInfo: expect.objectContaining({ transactionId: 'T1' }) }) }]);
  });

  it('leaves a transaction unmatched on a currency or amount mismatch', async () => {
    search().mockResolvedValueOnce(page([
      txn('T1', { cartInvoice: 'INV-A', currency: 'EUR' }),
      txn('T2', { cartInvoice: 'INV-A', amount: '49.99' }),
    ], 1));
    const result = await reconcile('umoja-sisters');
    expect(result.matched).toEqual([]);
    expect(result.unmatched.map(u => u.transactionId)).toEqual(['T1', 'T2']);
    expect(result.unmatched.every(u => u.reason === 'No successful transaction with matching invoice, currency and amount')).toBe(true);
  });

  it('never assigns a payment by amount alone when no invoice reference matches', async () => {
    search().mockResolvedValueOnce(page([txn('T1', { amount: '50.00' })], 1));
    const result = await reconcile('umoja-sisters');
    expect(result.matched).toEqual([]);
    expect(result.unmatched[0]).toMatchObject({ transactionId: 'T1', reason: 'No successful transaction with matching invoice, currency and amount' });
  });

  it('marks a transaction ambiguous when several contributions match its invoice', async () => {
    state.tables.chama_contributions.push({ id: 'C3', group_id: groupId, paypal_invoice_id: 'INV-B', paypal_invoice_number: 'UMOJA-3', amount: 50, currency: 'USD', status: 'pending' });
    search().mockResolvedValueOnce(page([txn('T1', { paypalReferenceId: 'INV-B' })], 1));
    const result = await reconcile('umoja-sisters');
    expect(result.matched).toEqual([]);
    expect(result.unmatched).toEqual([{ transactionId: 'T1', reason: 'ambiguous invoice', transaction: expect.any(Object) }]);
  });

  it('logs the reconciliation summary to the ledger with the group id', async () => {
    search().mockResolvedValueOnce(page([txn('T1', { cartInvoice: 'INV-A' }), txn('T2', { amount: '1.00', cartInvoice: 'INV-A' }), txn('T3', { amount: '1.00', cartInvoice: 'INV-A' })], 1));
    const result = await reconcile('umoja-sisters');
    expect(result.matched).toHaveLength(1);
    expect(state.tables.chama_events).toHaveLength(1);
    expect(state.tables.chama_events[0]).toMatchObject({
      group_id: groupId,
      kind: 'reconcile',
      actor: 'system',
      summary: 'Reconciled last 31 days: 1 matched, 2 unmatched PayPal transactions',
      payload: { matched: 1, unmatched: 2 },
    });
  });
});
