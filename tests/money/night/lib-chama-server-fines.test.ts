import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown, paypal: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/paypal/sdk', async importOriginal => ({ ...await importOriginal<object>(), paypalSdk: () => state.paypal }));

import { captureFineOrder, createFineOrder } from '@/lib/chama/server/fines';
import { MoneyError } from '@/lib/chama/server/errors';

const groupId = '20000000-0000-4000-8000-000000000001';
const cycleId = '20000000-0000-4000-8000-000000000002';
const contributionId = '20000000-0000-4000-8000-000000000004';

function paypalMock() {
  return {
    orders: { createOrder: vi.fn(), getOrder: vi.fn(), captureOrder: vi.fn() },
    payments: { getCapturedPayment: vi.fn() },
  };
}
type Paypal = ReturnType<typeof paypalMock>;
const paypal = () => state.paypal as Paypal;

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
const capture = (status: string, withId = true) => ({
  ...(withId ? { id: 'CAPTURE-1' } : {}),
  status,
  amount: { currencyCode: 'USD', value: '5.00' },
});

function seedFineOrderEvent(orderId = 'ORDER-1') {
  state.tables.chama_events.push({ id: 'event-1', group_id: groupId, kind: 'fine-order', actor: 'grace', summary: 'Created fine payment order', payload: { contributionId, orderId } });
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to reject');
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

describe('createFineOrder', () => {
  it('creates a PayPal order for the stored fine and records the association in the ledger', async () => {
    paypal().orders.createOrder.mockResolvedValue({ result: { id: 'ORDER-1', status: 'CREATED' } });

    expect(await createFineOrder(contributionId)).toEqual({ orderId: 'ORDER-1' });

    const [request] = paypal().orders.createOrder.mock.calls[0];
    expect(request).toMatchObject({
      paypalRequestId: 'chamapot-fine-order-umoja-sisters-c7-grace',
      body: { purchaseUnits: [{ customId: contributionId, invoiceId: `chamapot-fine-${contributionId}`, amount: { currencyCode: 'USD', value: '5.00' } }] },
    });
    expect(state.tables.chama_events).toEqual([expect.objectContaining({ group_id: groupId, kind: 'fine-order', actor: 'grace', summary: 'Created fine payment order for Grace Wanjiku', payload: { contributionId, orderId: 'ORDER-1' } })]);
  });

  it('returns the existing order instead of creating a second one', async () => {
    seedFineOrderEvent('ORDER-OLD');

    expect(await createFineOrder(contributionId)).toEqual({ orderId: 'ORDER-OLD' });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(1);
  });

  it('refuses a contribution with no fine, with HTTP 409, before touching PayPal', async () => {
    state.tables.chama_contributions[0].fine = 0;

    const error = await failure(createFineOrder(contributionId));
    expect(error).toBeInstanceOf(MoneyError);
    expect(error).toMatchObject({ status: 409, message: 'This contribution has no fine to pay' });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
  });

  it('refuses a fine that is already paid, with HTTP 409', async () => {
    state.tables.chama_contributions[0].fine_paid = true;

    const error = await failure(createFineOrder(contributionId));
    expect(error).toMatchObject({ status: 409, message: 'This fine is already paid' });
    expect(paypal().orders.createOrder).not.toHaveBeenCalled();
  });

  it('fails when PayPal returns an order without an id and records nothing', async () => {
    paypal().orders.createOrder.mockResolvedValue({ result: {} });

    await expect(createFineOrder(contributionId)).rejects.toThrow('PayPal order response has no id');
    expect(state.tables.chama_events).toHaveLength(0);
  });
});

describe('captureFineOrder', () => {
  it('refuses an order that was never created for this fine, with HTTP 409', async () => {
    const error = await failure(captureFineOrder('ORDER-1', contributionId));

    expect(error).toMatchObject({ status: 409, message: 'Order was not created for this fine' });
    expect(paypal().orders.getOrder).not.toHaveBeenCalled();
  });

  it('returns alreadyPaid without asking PayPal when the fine is already recorded as paid', async () => {
    seedFineOrderEvent();
    state.tables.chama_contributions[0].fine_paid = true;

    expect(await captureFineOrder('ORDER-1', contributionId)).toEqual({ orderId: 'ORDER-1', fine_paid: true, alreadyPaid: true });
    expect(paypal().orders.getOrder).not.toHaveBeenCalled();
  });

  it('refuses an order whose amount or invoice does not match the fine, before capturing', async () => {
    seedFineOrderEvent();
    paypal().orders.getOrder.mockResolvedValue({ result: order('APPROVED', undefined, '4.00') });

    const error = await failure(captureFineOrder('ORDER-1', contributionId));
    expect(error).toMatchObject({ status: 409, message: 'PayPal order does not match this contribution and fine amount' });
    expect(paypal().orders.captureOrder).not.toHaveBeenCalled();
  });

  it('captures an approved order, confirms the payment and marks the fine paid', async () => {
    seedFineOrderEvent();
    paypal().orders.getOrder.mockResolvedValue({ result: order('APPROVED') });
    paypal().orders.captureOrder.mockResolvedValue({ result: order('COMPLETED', [capture('COMPLETED')]) });
    paypal().payments.getCapturedPayment.mockResolvedValue({ result: { status: 'COMPLETED', amount: { currencyCode: 'USD', value: '5.00' } } });

    expect(await captureFineOrder('ORDER-1', contributionId)).toEqual({ orderId: 'ORDER-1', fine_paid: true, captureId: 'CAPTURE-1' });

    expect(paypal().orders.captureOrder.mock.calls[0][0]).toMatchObject({ id: 'ORDER-1', paypalRequestId: 'chamapot-fine-capture-umoja-sisters-c7-grace' });
    expect(paypal().payments.getCapturedPayment.mock.calls[0][0]).toEqual({ captureId: 'CAPTURE-1' });
    expect(state.tables.chama_contributions[0]).toMatchObject({ fine_paid: true });
    expect(state.tables.chama_events.at(-1)).toMatchObject({ kind: 'contribution', summary: 'Fine of $5.00 paid by Grace Wanjiku', payload: { contributionId, orderId: 'ORDER-1', captureId: 'CAPTURE-1' } });
  });

  it('does not capture again when PayPal already reports the order as completed', async () => {
    seedFineOrderEvent();
    paypal().orders.getOrder.mockResolvedValue({ result: order('COMPLETED', [capture('COMPLETED')]) });
    paypal().payments.getCapturedPayment.mockResolvedValue({ result: { status: 'COMPLETED', amount: { currencyCode: 'USD', value: '5.00' } } });

    expect(await captureFineOrder('ORDER-1', contributionId)).toMatchObject({ fine_paid: true, captureId: 'CAPTURE-1' });
    expect(paypal().orders.captureOrder).not.toHaveBeenCalled();
  });

  it('refuses a capture that is not completed and leaves the fine unpaid', async () => {
    seedFineOrderEvent();
    paypal().orders.getOrder.mockResolvedValue({ result: order('APPROVED') });
    paypal().orders.captureOrder.mockResolvedValue({ result: order('COMPLETED', [capture('DECLINED')]) });

    const error = await failure(captureFineOrder('ORDER-1', contributionId));
    expect(error).toMatchObject({ status: 409, message: 'Fine payment is not completed' });
    expect(state.tables.chama_contributions[0].fine_paid).toBe(false);
  });

  it('refuses a completed capture that carries no payment id', async () => {
    seedFineOrderEvent();
    paypal().orders.getOrder.mockResolvedValue({ result: order('COMPLETED', [capture('COMPLETED', false)]) });

    expect(await failure(captureFineOrder('ORDER-1', contributionId))).toMatchObject({ status: 409, message: 'Completed capture has no payment id' });
  });

  it('refuses when PayPal Payments does not confirm the completed capture', async () => {
    seedFineOrderEvent();
    paypal().orders.getOrder.mockResolvedValue({ result: order('COMPLETED', [capture('COMPLETED')]) });
    paypal().payments.getCapturedPayment.mockResolvedValue({ result: { status: 'PENDING', amount: { currencyCode: 'USD', value: '5.00' } } });

    expect(await failure(captureFineOrder('ORDER-1', contributionId))).toMatchObject({ status: 409, message: 'PayPal Payments has not confirmed the completed fine' });
    expect(state.tables.chama_contributions[0].fine_paid).toBe(false);
  });
});
