import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';
import { PayPalApiError } from '@/lib/paypal/rest';
import { dynamic, POST as reconcileRoute } from '@/app/api/chama/reconcile/route';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown, paypal: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db, supabasePublicServer: () => state.db }));
vi.mock('@/lib/paypal/sdk', async importOriginal => ({ ...await importOriginal<object>(), paypalSdk: () => state.paypal }));

const groupId = '30000000-0000-4000-8000-000000000001';

type Search = ReturnType<typeof vi.fn>;
const search = () => (state.paypal as { transactions: { searchTransactions: Search } }).transactions.searchTransactions;

function txn(transactionId: string, o: { amount?: string; currency?: string; status?: string; cartInvoice?: string } = {}): any {
  return {
    cartInfo: o.cartInvoice ? { paypalInvoiceId: o.cartInvoice } : undefined,
    transactionInfo: {
      transactionId,
      transactionStatus: o.status ?? 'S',
      transactionAmount: { value: o.amount ?? '50.00', currencyCode: o.currency ?? 'USD' },
    },
  };
}

function page(transactionDetails: unknown[], totalPages?: number) {
  return { result: { transactionDetails, totalPages } };
}

function reconcile(body: unknown) {
  return reconcileRoute(new Request('https://example.test', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
  state.tables = {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters' }],
    chama_cycles: [],
    chama_members: [],
    chama_contributions: [
      { id: 'C1', group_id: groupId, paypal_invoice_id: 'INV-A', paypal_invoice_number: 'UMOJA-1', amount: 50, currency: 'USD', status: 'paid' },
      { id: 'C2', group_id: groupId, paypal_invoice_id: 'INV-B', paypal_invoice_number: 'UMOJA-2', amount: 50, currency: 'USD', status: 'invoiced' },
    ],
    chama_payouts: [],
    chama_approvals: [],
    chama_events: [],
    chama_webhook_events: [],
  };
  state.db = fakeDb(state.tables);
  state.paypal = { transactions: { searchTransactions: vi.fn() } };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('reconcile route', () => {
  it('is configured as force-dynamic so each reconciliation reads live PayPal data', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('reconciles the chama over the last 31 days and returns matched and unmatched transactions as no-store JSON', async () => {
    search().mockResolvedValueOnce(page([
      txn('T1', { cartInvoice: 'INV-A' }),
      txn('T2', { amount: '49.99', cartInvoice: 'INV-B' }),
    ], 1));
    const response = await reconcile({ slug: 'umoja-sisters' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body.matched).toEqual([{ transactionId: 'T1', contributionId: 'C1', invoiceId: 'INV-A', ledgerStatus: 'paid' }]);
    expect(body.unmatched.map((u: { transactionId: string }) => u.transactionId)).toEqual(['T2']);
    expect(body.unmatched[0].reason).toBe('No successful transaction with matching invoice, currency and amount');
    expect(search()).toHaveBeenCalledTimes(1);
    expect(search()).toHaveBeenCalledWith({ startDate: '2026-10-31T00:00:00Z', endDate: '2026-12-01T00:00:00Z', fields: 'all', pageSize: 500, page: 1 }, { abortSignal: expect.any(AbortSignal) });
  });

  it('records the reconciliation summary in the ledger for the chama', async () => {
    search().mockResolvedValueOnce(page([txn('T1', { cartInvoice: 'INV-A' }), txn('T2', { amount: '1.00', cartInvoice: 'INV-A' })], 1));
    await reconcile({ slug: 'umoja-sisters' });
    expect(state.tables.chama_events).toHaveLength(1);
    expect(state.tables.chama_events[0]).toMatchObject({
      group_id: groupId,
      kind: 'reconcile',
      actor: 'system',
      summary: 'Reconciled last 31 days: 1 matched, 1 unmatched PayPal transactions',
      payload: { matched: 1, unmatched: 1 },
    });
  });

  it('returns 400 for a body that is not JSON and never calls PayPal', async () => {
    const response = await reconcile('{not json');
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
    expect(search()).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 400 naming the slug field when the slug is malformed or missing, and never calls PayPal', async () => {
    const malformed = await reconcile({ slug: 'Umoja Sisters' });
    expect(malformed.status).toBe(400);
    expect((await malformed.json()).error).toMatch(/^slug: /);
    const missing = await reconcile({});
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toMatch(/^slug: /);
    expect(search()).not.toHaveBeenCalled();
  });

  it('returns a generic 500 and reconciles nothing when the chama does not exist', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await reconcile({ slug: 'no-such-chama' });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Money operation failed. Retry safely or check the server logs.' });
    expect(consoleError).toHaveBeenCalledWith('[chamapot.money]', { error: expect.stringContaining('Chama "no-such-chama" not found') });
    expect(search()).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('maps a PayPal search failure to 502 with its debug id, and a PayPal rate limit to 429, logging nothing', async () => {
    search()
      .mockRejectedValueOnce(new PayPalApiError(503, '/v1/reporting/transactions', { message: 'Service down', debug_id: 'DBG-503' }))
      .mockRejectedValueOnce(new PayPalApiError(429, '/v1/reporting/transactions', { message: 'Too many requests', debug_id: 'DBG-429' }));
    const unavailable = await reconcile({ slug: 'umoja-sisters' });
    expect(unavailable.status).toBe(502);
    expect(await unavailable.json()).toEqual({ error: 'PayPal 503 on /v1/reporting/transactions: Service down', debug_id: 'DBG-503' });
    const limited = await reconcile({ slug: 'umoja-sisters' });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'PayPal 429 on /v1/reporting/transactions: Too many requests', debug_id: 'DBG-429' });
    expect(state.tables.chama_events).toHaveLength(0);
  });
});
