import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));

import { POST } from '@/app/api/chama/contributions/[id]/record-cash/route';

const groupId = '10000000-0000-4000-8000-000000000001';
const cycleId = '10000000-0000-4000-8000-000000000002';
const contributionId = '10000000-0000-4000-8000-000000000004';
const missingId = '10000000-0000-4000-8000-0000000000ff';

// Replaces only the PayPal HTTP transport; the real rest client, invoice helpers and money rules run.
function stubPayPal(invoiceStatus: string) {
  const calls: { method: string; url: string; body?: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (method === 'GET' && url.endsWith('/v2/invoicing/invoices/INV2-TEST')) return Response.json({ id: 'INV2-TEST', status: invoiceStatus });
    if (method === 'POST' && url.endsWith('/v2/invoicing/invoices/INV2-TEST/payments')) return Response.json({});
    throw new Error(`Unexpected ${method} ${url}`);
  }));
  return calls;
}

function post(id: string, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return POST(new Request('https://example.test', { method: 'POST', body: text }), { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  state.tables = {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters', grace_days: 7, late_fine: 5, approvals_required: 2 }],
    chama_cycles: [{ id: cycleId, group_id: groupId, number: 7, label: 'November 2026', due_on: '2026-11-07', recipient_member_id: 'wanjiru', status: 'collecting' }],
    chama_members: [
      { id: 'wanjiru', group_id: groupId, handle: 'wanjiru', full_name: 'Wanjiru Kamau', email: 'wanjiru@example.com', role: 'member' },
      { id: 'grace', group_id: groupId, handle: 'grace', full_name: 'Grace Wanjiku', email: 'grace@example.com', role: 'chair' },
    ],
    chama_contributions: [{ id: contributionId, group_id: groupId, cycle_id: cycleId, member_id: 'grace', amount: 50, status: 'invoiced', paypal_invoice_id: 'INV2-TEST', paypal_invoice_number: 'UMOJA-C7-GRACE', last_reminded_at: null }],
    chama_payouts: [], chama_approvals: [], chama_events: [], chama_webhook_events: [],
  };
  state.db = fakeDb(state.tables);
  vi.stubEnv('PAYPAL_CLIENT_ID', 'test-id');
  vi.stubEnv('PAYPAL_SECRET', 'test-secret');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-17T09:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('POST /api/chama/contributions/[id]/record-cash', () => {
  it('records cash on the PayPal invoice and returns the paid contribution', async () => {
    const calls = stubPayPal('SENT');

    const response = await post(contributionId, { recordedBy: 'grace', note: 'Handed over at market' });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'paid', method: 'cash_recorded', contributionId });
    const payment = calls.find(c => c.method === 'POST' && c.url.endsWith('/payments'));
    expect(payment?.body).toEqual({ method: 'CASH', payment_date: '2026-11-17', amount: { currency_code: 'USD', value: '50.00' }, note: 'Handed over at market' });
    // 10 days after the 2026-11-07 due date, less the 7 grace days, leaves 3 days late and a $5 fine.
    expect(state.tables.chama_contributions[0]).toMatchObject({ status: 'paid', method: 'cash_recorded', paid_at: '2026-11-17T09:00:00.000Z', days_late: 3, fine: 5 });
    expect(state.tables.chama_cycles[0].status).toBe('ready');
    expect(state.tables.chama_events.at(-1)).toMatchObject({ kind: 'contribution', actor: 'grace', summary: 'Recorded $50.00 cash from Grace Wanjiku', payload: { contributionId, invoiceId: 'INV2-TEST', note: 'Handed over at market' } });
  });

  it('uses the default note naming the official when no note is sent', async () => {
    const calls = stubPayPal('SENT');

    const response = await post(contributionId, { recordedBy: 'grace' });

    expect(response.status).toBe(200);
    expect(calls.find(c => c.url.endsWith('/payments'))?.body).toMatchObject({ note: 'Cash recorded by grace' });
    expect(state.tables.chama_events.at(-1)?.summary).toBe('Recorded $50.00 cash from Grace Wanjiku');
  });

  it('returns alreadyPaid without contacting PayPal when the contribution is already paid', async () => {
    state.tables.chama_contributions[0].status = 'paid';
    const calls = stubPayPal('SENT');

    const response = await post(contributionId, { recordedBy: 'grace' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'paid', alreadyPaid: true });
    expect(calls).toHaveLength(0);
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 409 and records nothing when PayPal already settled the invoice', async () => {
    const calls = stubPayPal('PAID');

    const response = await post(contributionId, { recordedBy: 'grace' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'PayPal invoice is PAID; wait for confirmation or ask an official to reconcile it before recording cash' });
    expect(calls.some(c => c.url.endsWith('/payments'))).toBe(false);
    expect(state.tables.chama_contributions[0].status).toBe('invoiced');
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 403 when the person recording cash is not an official, recording nothing', async () => {
    const calls = stubPayPal('SENT');

    const response = await post(contributionId, { recordedBy: 'wanjiru', note: 'Paid to me directly' });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Only the chair, treasurer or secretary may perform this action' });
    expect(calls).toHaveLength(0);
    expect(state.tables.chama_contributions[0].status).toBe('invoiced');
  });

  it('returns 404 for a contribution that does not exist', async () => {
    const calls = stubPayPal('SENT');

    const response = await post(missingId, { recordedBy: 'grace' });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'contributions record not found' });
    expect(calls).toHaveLength(0);
  });

  it('returns 400 for a malformed JSON body before touching money', async () => {
    const calls = stubPayPal('SENT');

    const response = await post(contributionId, '{"recordedBy": ');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
    expect(calls).toHaveLength(0);
    expect(state.tables.chama_contributions[0].status).toBe('invoiced');
  });

  it('returns 400 naming the field when recordedBy is not a valid handle', async () => {
    const calls = stubPayPal('SENT');

    const response = await post(contributionId, { recordedBy: 'Grace Wanjiku' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/^recordedBy: /) });
    expect(calls).toHaveLength(0);
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 400 when the contribution id in the path is not a UUID', async () => {
    const calls = stubPayPal('SENT');

    const response = await post('not-a-uuid', { recordedBy: 'grace' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('Invalid') });
    expect(calls).toHaveLength(0);
    expect(state.tables.chama_contributions[0].status).toBe('invoiced');
  });
});
