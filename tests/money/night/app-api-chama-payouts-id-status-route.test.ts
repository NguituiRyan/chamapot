import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';
import { dynamic, GET as statusRoute } from '@/app/api/chama/payouts/[id]/status/route';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));

const groupId = '10000000-0000-4000-8000-000000000001';
const cycleId = '10000000-0000-4000-8000-000000000002';
const payoutId = '10000000-0000-4000-8000-000000000003';
const batchUrl = 'https://api-m.sandbox.paypal.com/v1/payments/payouts/BATCH-7?page_size=1000';

let batchReply: () => Response;
let fetchMock: ReturnType<typeof vi.fn>;

function status(id: string) {
  return statusRoute(new Request('https://example.test'), { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  state.tables = {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters', grace_days: 7, late_fine: 5, approvals_required: 2 }],
    chama_cycles: [{ id: cycleId, group_id: groupId, number: 7, label: 'November 2026', due_on: '2026-11-07', recipient_member_id: 'wanjiru', status: 'ready' }],
    chama_members: [],
    chama_contributions: [],
    chama_payouts: [{ id: payoutId, group_id: groupId, cycle_id: cycleId, recipient_member_id: 'wanjiru', amount: 50, status: 'sent', sent_at: '2026-11-07T10:00:00Z', sender_batch_id: 'chamapot-payout-umoja-sisters-c7', paypal_batch_id: 'BATCH-7', paypal_status: 'PROCESSING' }],
    chama_approvals: [], chama_events: [], chama_webhook_events: [],
  };
  state.db = fakeDb(state.tables);
  vi.stubEnv('PAYPAL_CLIENT_ID', 'test-id');
  vi.stubEnv('PAYPAL_SECRET', 'test-secret');
  batchReply = () => Response.json({});
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
    if (url.startsWith('https://api-m.sandbox.paypal.com/v1/payments/payouts/')) return batchReply();
    throw new Error(`Unexpected mocked URL: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('payout status route', () => {
  it('is configured as force-dynamic so each status request asks PayPal afresh', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('returns a payout without a PayPal batch unchanged and makes no PayPal request', async () => {
    state.tables.chama_payouts[0] = { ...state.tables.chama_payouts[0], status: 'proposed', paypal_batch_id: undefined, paypal_status: undefined, sent_at: null };
    const response = await status(payoutId);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ id: payoutId, status: 'proposed', amount: 50, cycle_id: cycleId });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.tables.chama_payouts[0].status).toBe('proposed');
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('marks the payout succeeded and the cycle paid out when PayPal reports SUCCESS', async () => {
    batchReply = () => Response.json({ batch_header: { payout_batch_id: 'BATCH-7', batch_status: 'SUCCESS' }, items: [{ payout_item_id: 'ITEM-7', transaction_status: 'SUCCESS' }] });
    const response = await status(payoutId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: payoutId, status: 'succeeded', paypal_status: 'SUCCESS', paypal_item_id: 'ITEM-7' });
    expect(fetchMock.mock.calls.map(call => call[0])).toContain(batchUrl);
    expect(fetchMock.mock.calls.find(call => call[0] === batchUrl)?.[1]).toMatchObject({ method: 'GET' });
    expect(state.tables.chama_payouts[0]).toMatchObject({ status: 'succeeded', paypal_status: 'SUCCESS', paypal_item_id: 'ITEM-7' });
    expect(Date.parse(state.tables.chama_payouts[0].completed_at)).not.toBeNaN();
    expect(state.tables.chama_cycles[0].status).toBe('paid_out');
    expect(state.tables.chama_events).toHaveLength(1);
    expect(state.tables.chama_events[0]).toMatchObject({ kind: 'payout', actor: 'system', summary: 'PayPal payout is success', payload: { payoutId } });
  });

  it('marks the payout failed and leaves the cycle open when PayPal reports RETURNED', async () => {
    batchReply = () => Response.json({ batch_header: { payout_batch_id: 'BATCH-7', batch_status: 'SUCCESS' }, items: [{ payout_item_id: 'ITEM-9', transaction_status: 'RETURNED' }] });
    const response = await status(payoutId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'failed', paypal_status: 'RETURNED', paypal_item_id: 'ITEM-9' });
    expect(state.tables.chama_payouts[0].status).toBe('failed');
    expect(state.tables.chama_cycles[0].status).toBe('ready');
    expect(state.tables.chama_events[0]).toMatchObject({ summary: 'PayPal payout is returned' });
  });

  it('falls back to the batch status when no item status is reported and keeps the payout open', async () => {
    batchReply = () => Response.json({ batch_header: { payout_batch_id: 'BATCH-7', batch_status: 'PENDING' } });
    const response = await status(payoutId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'sent', paypal_status: 'PENDING' });
    expect(state.tables.chama_payouts[0]).toMatchObject({ status: 'sent', paypal_status: 'PENDING' });
    expect(state.tables.chama_cycles[0].status).toBe('ready');
    expect(state.tables.chama_events[0]).toMatchObject({ summary: 'PayPal payout is pending' });
  });

  it('returns a generic 500 and leaves the payout untouched when PayPal reports no status', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    batchReply = () => Response.json({ batch_header: { payout_batch_id: 'BATCH-7' } });
    const response = await status(payoutId);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Money operation failed. Retry safely or check the server logs.' });
    expect(state.tables.chama_payouts[0]).toMatchObject({ status: 'sent', paypal_status: 'PROCESSING' });
    expect(state.tables.chama_cycles[0].status).toBe('ready');
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 502 with the PayPal debug id when PayPal rejects the batch lookup', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    batchReply = () => new Response(JSON.stringify({ name: 'RESOURCE_NOT_FOUND', message: 'Batch not found', debug_id: 'DBG-404' }), { status: 404 });
    const response = await status(payoutId);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'PayPal 404 on /v1/payments/payouts/BATCH-7?page_size=1000: Batch not found', debug_id: 'DBG-404' });
    expect(state.tables.chama_payouts[0]).toMatchObject({ status: 'sent', paypal_status: 'PROCESSING' });
    expect(state.tables.chama_cycles[0].status).toBe('ready');
  });

  it('returns 404 for a payout that does not exist and makes no PayPal request', async () => {
    const response = await status('10000000-0000-4000-8000-0000000000ff');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'payouts record not found' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 400 for a payout id that is not a UUID and makes no PayPal request', async () => {
    const response = await status('not-a-uuid');
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/uuid/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.tables.chama_payouts[0].status).toBe('sent');
  });
});
