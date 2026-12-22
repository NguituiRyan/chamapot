import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown, paypal: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/paypal/sdk', async importOriginal => ({ ...await importOriginal<object>(), paypalSdk: () => state.paypal }));

import { dynamic, POST } from '@/app/api/chama/fines/orders/route';

const groupId = '40000000-0000-4000-8000-000000000001';
const cycleId = '40000000-0000-4000-8000-000000000002';
const contributionId = '40000000-0000-4000-8000-000000000004';
const missingId = '40000000-0000-4000-8000-0000000000ff';

// Replaces only the PayPal SDK client and the ledger database; the real route, fine order and money rules run.
function paypalMock() {
  return {
    orders: { createOrder: vi.fn(), getOrder: vi.fn(), captureOrder: vi.fn() },
    payments: { getCapturedPayment: vi.fn() },
  };
}
const paypal = () => state.paypal as ReturnType<typeof paypalMock>;

function post(body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return POST(new Request('https://example.test', { method: 'POST', body: text }));
}

function seedFineOrderEvent(orderId = 'ORDER-OLD') {
  state.tables.chama_events.push({ id: 'event-1', group_id: groupId, kind: 'fine-order', actor: 'grace', summary: 'Created fine payment order', payload: { contributionId, orderId } });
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

describe('POST /api/chama/fines/orders', () => {
  it('is a force-dynamic route so PayPal order creation is never cached', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('creates a PayPal order for the stored fine, records it in the ledger and returns it as no-store JSON', async () => {
    paypal().orders.createOrder.mockResolvedValue({ result: { id: 'ORDER-NEW', status: 'CREATED' } });

    const response = await post({ contributionId });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ orderId: 'ORDER-NEW' });
    expect(paypal().orders.createOrder).toHaveBeenCalledTimes(1);
    const [request] = paypal().orders.createOrder.mock.calls[0];
    expect(request).toMatchObject({
      paypalRequestId: 'chamapot-fine-order-umoja-sisters-c7-grace',
      body: { purchaseUnits: [{ customId: contributionId, invoiceId: `chamapot-fine-${contributionId}`, amount: { currencyCode: 'USD', value: '5.00' } }] },
    });
    expect(state.tables.chama_events).toEqual([expect.objectContaining({ group_id: groupId, kind: 'fine-order', actor: 'grace', summary: 'Created fine payment order for Grace Wanjiku', payload: { contributionId, orderId: 'ORDER-NEW' } })]);
  });

  it('returns the order already recorded for this fine without creating a second PayPal order', async () => {
    seedFineOrderEvent('ORDER-OLD');

    const response = await post({ contributionId });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ orderId: 'ORDER-OLD' });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(1);
  });

  it('returns 409 and contacts no PayPal endpoint when the contribution has no fine', async () => {
    state.tables.chama_contributions[0].fine = 0;

    const response = await post({ contributionId });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'This contribution has no fine to pay' });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 409 and contacts no PayPal endpoint when the fine is already paid', async () => {
    state.tables.chama_contributions[0].fine_paid = true;

    const response = await post({ contributionId });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'This fine is already paid' });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 404 for a contribution that does not exist, contacting no PayPal endpoint', async () => {
    const response = await post({ contributionId: missingId });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('not found') });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
  });

  it('returns 400 naming the field when contributionId is not a UUID, before touching money', async () => {
    const response = await post({ contributionId: 'not-a-uuid' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/^contributionId: /) });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 400 when contributionId is missing from the body', async () => {
    const response = await post({});

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/^contributionId: /) });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
  });

  it('returns 400 for a malformed JSON body, before touching money', async () => {
    const response = await post('{"contributionId": ');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(0);
  });
});
