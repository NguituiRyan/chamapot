import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/chama/snapshot', () => ({ getChamaSnapshot: async () => ({ group: state.tables.chama_groups[0], members: state.tables.chama_members, cycles: state.tables.chama_cycles, contributions: state.tables.chama_contributions, payouts: state.tables.chama_payouts, approvals: state.tables.chama_approvals, currentCycleId: cycleId }) }));

import { approvePayout, payoutStatus, proposePayout, recordCash } from '@/lib/chama/server/money';

const PAYPAL = 'https://api-m.sandbox.paypal.com';
const groupId = '10000000-0000-4000-8000-000000000001';
const cycleId = '10000000-0000-4000-8000-000000000002';
const payoutId = '10000000-0000-4000-8000-000000000003';
const contributionId = '10000000-0000-4000-8000-000000000004';

// Routes every PayPal call through the real rest client; only the HTTP transport is replaced.
function stubPayPal(handle: (method: string, path: string, body: unknown) => unknown) {
  vi.stubEnv('PAYPAL_CLIENT_ID', 'test-id');
  vi.stubEnv('PAYPAL_SECRET', 'test-secret');
  vi.stubEnv('PAYPAL_SANDBOX_PERSONAL_EMAIL', '');
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    return Response.json(handle(init?.method ?? 'GET', url.slice(PAYPAL.length), body));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  state.tables = {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters', grace_days: 7, late_fine: 5, approvals_required: 2 }],
    chama_cycles: [{ id: cycleId, group_id: groupId, number: 7, label: 'November 2026', due_on: '2026-11-07', recipient_member_id: 'wanjiru', status: 'ready' }],
    chama_members: [
      { id: 'wanjiru', group_id: groupId, handle: 'wanjiru', full_name: 'Wanjiru Kamau', email: 'wanjiru@example.com', role: 'member' },
      { id: 'grace', group_id: groupId, handle: 'grace', full_name: 'Grace Wanjiku', email: 'grace@example.com', role: 'chair' },
      { id: 'akinyi', group_id: groupId, handle: 'akinyi', full_name: 'Akinyi Odhiambo', email: 'akinyi@example.com', role: 'treasurer' },
    ],
    chama_contributions: [{ id: contributionId, group_id: groupId, cycle_id: cycleId, member_id: 'grace', amount: 50, status: 'paid', paypal_invoice_id: 'INV2-TEST', paypal_invoice_number: 'UMOJA-C7-GRACE', last_reminded_at: null }],
    chama_payouts: [{ id: payoutId, group_id: groupId, cycle_id: cycleId, recipient_member_id: 'wanjiru', amount: 50, status: 'proposed', sent_at: null, sender_batch_id: 'chamapot-payout-umoja-sisters-c7' }],
    chama_approvals: [], chama_events: [],
  };
  state.db = fakeDb(state.tables);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('recordCash', () => {
  it('records cash on the invoice, marks the contribution late and readies the cycle', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-17T09:00:00Z'));
    Object.assign(state.tables.chama_contributions[0], { status: 'invoiced' });
    state.tables.chama_cycles[0].status = 'collecting';
    const fetchMock = stubPayPal((method, path) => {
      if (method === 'GET' && path === '/v2/invoicing/invoices/INV2-TEST') return { id: 'INV2-TEST', status: 'SENT' };
      if (method === 'POST' && path === '/v2/invoicing/invoices/INV2-TEST/payments') return {};
      throw new Error(`Unexpected ${method} ${path}`);
    });

    expect(await recordCash(contributionId, 'grace', 'Handed over at market')).toEqual({ status: 'paid', method: 'cash_recorded', contributionId });

    const [, init] = fetchMock.mock.calls.find(([url]) => url.endsWith('/payments')) as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ method: 'CASH', payment_date: '2026-11-17', amount: { currency_code: 'USD', value: '50.00' }, note: 'Handed over at market' });
    // 10 days after the 2026-11-07 due date, less the 7 grace days, leaves 3 days late and a $5 fine.
    expect(state.tables.chama_contributions[0]).toMatchObject({ status: 'paid', method: 'cash_recorded', paid_at: '2026-11-17T09:00:00.000Z', days_late: 3, fine: 5 });
    expect(state.tables.chama_cycles[0].status).toBe('ready');
    expect(state.tables.chama_events.at(-1)).toMatchObject({ kind: 'contribution', actor: 'grace', summary: 'Recorded $50.00 cash from Grace Wanjiku', payload: { contributionId, invoiceId: 'INV2-TEST', note: 'Handed over at market' } });
  });

  it('refuses cash when PayPal already settled the invoice, recording nothing', async () => {
    Object.assign(state.tables.chama_contributions[0], { status: 'invoiced' });
    const fetchMock = stubPayPal((method, path) => {
      if (method === 'GET' && path === '/v2/invoicing/invoices/INV2-TEST') return { id: 'INV2-TEST', status: 'PAID' };
      throw new Error(`Unexpected ${method} ${path}`);
    });

    await expect(recordCash(contributionId, 'grace')).rejects.toMatchObject({ status: 409, message: 'PayPal invoice is PAID; wait for confirmation or ask an official to reconcile it before recording cash' });
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/payments'))).toBe(false);
    expect(state.tables.chama_contributions[0].status).toBe('invoiced');
    expect(state.tables.chama_events).toHaveLength(0);
  });
});

describe('proposePayout', () => {
  it('returns the existing pot payout for the cycle instead of inserting another', async () => {
    const payout = await proposePayout({ slug: 'umoja-sisters' });

    expect(payout).toMatchObject({ id: payoutId, status: 'proposed' });
    expect(state.tables.chama_payouts).toHaveLength(1);
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('proposes the whole pot for the scheduled recipient and logs it for officials', async () => {
    state.tables.chama_payouts = [];

    const payout = await proposePayout({ slug: 'umoja-sisters', reason: 'November pot' });

    expect(payout).toMatchObject({ group_id: groupId, cycle_id: cycleId, recipient_member_id: 'wanjiru', amount: 50, currency: 'USD', proposed_by: 'treasurer-agent', reason: 'November pot', status: 'proposed', sender_batch_id: 'chamapot-payout-umoja-sisters-c7' });
    expect(state.tables.chama_payouts).toHaveLength(1);
    expect(state.tables.chama_events.at(-1)).toMatchObject({ kind: 'payout', summary: 'Proposed $50.00 pot for Wanjiru Kamau; officials must approve', payload: { payoutId: payout.id } });
  });

  it('returns the winning payout when a concurrent proposal inserts first', async () => {
    state.tables.chama_payouts = [];
    const inner = state.db as ReturnType<typeof fakeDb>;
    let payoutQueries = 0;
    // The first query is the existence check; a rival proposer commits before our insert (second query).
    state.db = { from: (table: string) => {
      if (table === 'chama_payouts' && ++payoutQueries === 2) state.tables.chama_payouts.push({ id: 'racer-payout', group_id: groupId, cycle_id: cycleId, recipient_member_id: 'wanjiru', amount: 50, status: 'proposed', sent_at: null });
      return inner.from(table);
    } };

    expect(await proposePayout({ slug: 'umoja-sisters' })).toMatchObject({ id: 'racer-payout' });
    expect(state.tables.chama_payouts).toHaveLength(1);
    expect(state.tables.chama_events).toHaveLength(0);
  });
});

describe('approvePayout on an approved pot', () => {
  it('refuses a rejection once the pot is approved for dispatch', async () => {
    state.tables.chama_payouts[0].status = 'approved';

    await expect(approvePayout(payoutId, { memberHandle: 'akinyi', decision: 'reject' })).rejects.toMatchObject({ status: 409, message: 'Voting is closed: the pot has already been approved for dispatch' });
    expect(state.tables.chama_approvals).toHaveLength(0);
    expect(state.tables.chama_payouts[0].status).toBe('approved');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('dispatches the approved pot to PayPal once and records the batch', async () => {
    state.tables.chama_payouts[0].status = 'approved';
    const fetchMock = stubPayPal((method, path) => {
      if (method === 'POST' && path === '/v1/payments/payouts') return { batch_header: { payout_batch_id: 'BATCH-9', batch_status: 'PENDING' } };
      throw new Error(`Unexpected ${method} ${path}`);
    });

    const payout = await approvePayout(payoutId, { memberHandle: 'akinyi', decision: 'approve' });

    expect(payout).toMatchObject({ status: 'sent', paypal_batch_id: 'BATCH-9', paypal_status: 'PENDING', sender_batch_id: 'chamapot-payout-umoja-sisters-c7' });
    const [, init] = fetchMock.mock.calls.find(([url]) => url.endsWith('/v1/payments/payouts')) as [string, RequestInit];
    expect(JSON.parse(String(init.body)).items[0]).toMatchObject({ receiver: 'wanjiru@example.com', amount: { currency: 'USD', value: '50.00' } });
    expect(state.tables.chama_events.at(-1)).toMatchObject({ kind: 'payout', summary: 'Sent $50.00 pot to Wanjiru Kamau through PayPal sandbox' });
  });
});

describe('payoutStatus', () => {
  it('returns a payout with no PayPal batch unchanged without asking PayPal', async () => {
    expect(await payoutStatus(payoutId)).toMatchObject({ id: payoutId, status: 'proposed' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('applies a PayPal success to the payout and marks the cycle paid out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-17T09:00:00Z'));
    state.tables.chama_payouts[0].paypal_batch_id = 'BATCH-7';
    stubPayPal((method, path) => {
      if (method === 'GET' && path === '/v1/payments/payouts/BATCH-7?page_size=1000') return { batch_header: { payout_batch_id: 'BATCH-7', batch_status: 'SUCCESS' }, items: [{ payout_item_id: 'ITEM-7', transaction_status: 'SUCCESS' }] };
      throw new Error(`Unexpected ${method} ${path}`);
    });

    expect(await payoutStatus(payoutId)).toMatchObject({ status: 'succeeded', paypal_status: 'SUCCESS', paypal_item_id: 'ITEM-7', completed_at: '2026-11-17T09:00:00.000Z' });
    expect(state.tables.chama_payouts[0]).toMatchObject({ status: 'succeeded', paypal_item_id: 'ITEM-7' });
    expect(state.tables.chama_cycles[0].status).toBe('paid_out');
    expect(state.tables.chama_events.at(-1)).toMatchObject({ kind: 'payout', summary: 'PayPal payout is success' });
  });

  it('fails when PayPal returns neither an item status nor a batch status, leaving the payout unchanged', async () => {
    state.tables.chama_payouts[0].paypal_batch_id = 'BATCH-7';
    stubPayPal(() => ({ batch_header: {} }));

    await expect(payoutStatus(payoutId)).rejects.toThrow('PayPal payout status missing');
    expect(state.tables.chama_payouts[0].status).toBe('proposed');
  });
});
