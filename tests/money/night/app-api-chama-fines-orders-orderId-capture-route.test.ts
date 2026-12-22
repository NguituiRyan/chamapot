import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown, paypal: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/paypal/sdk', async importOriginal => ({ ...await importOriginal<object>(), paypalSdk: () => state.paypal }));

import { POST } from '@/app/api/chama/fines/orders/[orderId]/capture/route';

const groupId = '30000000-0000-4000-8000-000000000001';
const cycleId = '30000000-0000-4000-8000-000000000002';
const contributionId = '30000000-0000-4000-8000-000000000004';
const missingId = '30000000-0000-4000-8000-0000000000ff';

// Replaces only the PayPal SDK client; the real route, fine capture and money rules run.
function paypalMock() {
  return {
    orders: { createOrder: vi.fn(), getOrder: vi.fn(), captureOrder: vi.fn() },
    payments: { getCapturedPayment: vi.fn() },
  };
}
const paypal = () => state.paypal as ReturnType<typeof paypalMock>;

const order = (status: string, captures?: unknown[], value = '5.00') => ({
  id: 'ORDER-1',
  status,
  purchaseUnits: [{
    customId: contributionId,
    invoiceId: `chamapot-fine-${contributionId}`,
    amount: { currencyCode: 'USD', value },
    ...(captures ? { payments: { captures } } : {}),
  }],
});
const capture = (status: string) => ({ id: 'CAPTURE-1', status, amount: { currencyCode: 'USD', value: '5.00' } });

function seedFineOrderEvent(orderId = 'ORDER-1') {
  state.tables.chama_events.push({ id: 'event-1', group_id: groupId, kind: 'fine-order', actor: 'grace', summary: 'Created fine payment order', payload: { contributionId, orderId } });
}

function post(orderId: string, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return POST(new Request('https://example.test', { method: 'POST', body: text }), { params: Promise.resolve({ orderId }) });
}

beforeEach(() => {
  state.tables = {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters', grace_days: 7, late_fine: 5, approvals_required: 2 }],
    chama_cycles: [{ id: cycleId, group_id: groupId, number: 7, label: 'November 2026', due_on: '2026-11-07', status: 'collecting' }],
    chama_members: [{ id: 'grace', group_id: groupId, handle: 'grace', full_name: 'Grace Wanjiku', email: 'grace@example.com', role: 'chair' }],
    chama_contributions: [{ id: contributionId, group_id: groupId, cycle_id: cycleId, member_id: 'grace', amount: 50, fine: 5, fine_paid: false, status: 'paid' }],
    chama_payouts: [], chama_approvals: [], chama_events: [], chama_webhook_events: [],
  };
  state.db = fakeDb(state.tables);
  state.paypal = paypalMock();
});

describe('POST /api/chama/fines/orders/[orderId]/capture', () => {
  it('captures the approved fine order and returns the captured payment as no-store JSON', async () => {
    seedFineOrderEvent();
    paypal().orders.getOrder.mockResolvedValue({ result: order('APPROVED') });
    paypal().orders.captureOrder.mockResolvedValue({ result: order('COMPLETED', [capture('COMPLETED')]) });
    paypal().payments.getCapturedPayment.mockResolvedValue({ result: { status: 'COMPLETED', amount: { currencyCode: 'USD', value: '5.00' } } });

    const response = await post('ORDER-1', { contributionId });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ orderId: 'ORDER-1', fine_paid: true, captureId: 'CAPTURE-1' });
    expect(paypal().orders.getOrder.mock.calls[0][0]).toEqual({ id: 'ORDER-1' });
    expect(state.tables.chama_contributions[0].fine_paid).toBe(true);
    expect(state.tables.chama_events.at(-1)).toMatchObject({ kind: 'contribution', summary: 'Fine of $5.00 paid by Grace Wanjiku' });
  });

  it('returns 409 and contacts no PayPal endpoint when the order was never created for this fine', async () => {
    const response = await post('ORDER-1', { contributionId });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Order was not created for this fine' });
    expect(paypal().orders.getOrder).not.toHaveBeenCalled();
    expect(paypal().orders.captureOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_contributions[0].fine_paid).toBe(false);
  });

  it('returns 409 when PayPal reports an order whose amount does not match the fine', async () => {
    seedFineOrderEvent();
    paypal().orders.getOrder.mockResolvedValue({ result: order('APPROVED', undefined, '4.00') });

    const response = await post('ORDER-1', { contributionId });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'PayPal order does not match this contribution and fine amount' });
    expect(paypal().orders.captureOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_contributions[0].fine_paid).toBe(false);
  });

  it('returns 400 for an order id outside the PayPal order id format, before touching PayPal', async () => {
    seedFineOrderEvent('order-1');

    const response = await post('order-1', { contributionId });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('Invalid') });
    expect(paypal().orders.getOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_contributions[0].fine_paid).toBe(false);
  });

  it('returns 400 for a malformed JSON body before touching money', async () => {
    seedFineOrderEvent();

    const response = await post('ORDER-1', '{"contributionId": ');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
    expect(paypal().orders.getOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_contributions[0].fine_paid).toBe(false);
  });

  it('returns 400 naming the field when contributionId is not a UUID', async () => {
    seedFineOrderEvent();

    const response = await post('ORDER-1', { contributionId: 'not-a-uuid' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/^contributionId: /) });
    expect(paypal().orders.getOrder).not.toHaveBeenCalled();
  });

  it('returns 404 for a contribution that does not exist, contacting no PayPal endpoint', async () => {
    seedFineOrderEvent();

    const response = await post('ORDER-1', { contributionId: missingId });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('not found') });
    expect(paypal().orders.getOrder).not.toHaveBeenCalled();
  });
});
