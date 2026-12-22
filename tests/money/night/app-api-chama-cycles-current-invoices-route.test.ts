import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown, currentCycleId: null as string | null, snapshot: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/chama/snapshot', () => ({ getChamaSnapshot: (...args: unknown[]) => state.snapshot(...args) }));

import { POST as invoicesRoute } from '@/app/api/chama/cycles/current/invoices/route';

const groupId = '10000000-0000-4000-8000-000000000001';
const cycleId = '10000000-0000-4000-8000-000000000002';
const contributionId = '10000000-0000-4000-8000-000000000004';

function post(body: string) {
  return invoicesRoute(new Request('https://example.test/api/chama/cycles/current/invoices', { method: 'POST', body }));
}

beforeEach(() => {
  state.tables = {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters', grace_days: 7, late_fine: 5, approvals_required: 2 }],
    chama_cycles: [{ id: cycleId, group_id: groupId, number: 7, label: 'November 2026', due_on: '2026-11-07', recipient_member_id: 'wanjiru', status: 'ready' }],
    chama_members: [
      { id: 'wanjiru', group_id: groupId, handle: 'wanjiru', full_name: 'Wanjiru Kamau', email: 'wanjiru@example.com', role: 'member' },
      { id: 'grace', group_id: groupId, handle: 'grace', full_name: 'Grace Wanjiku', email: 'grace@example.com', role: 'chair' },
    ],
    chama_contributions: [{ id: contributionId, group_id: groupId, cycle_id: cycleId, member_id: 'grace', amount: 50, status: 'paid', paypal_invoice_id: 'INV2-TEST', paypal_invoice_number: 'UMOJA-C7-GRACE', last_reminded_at: null }],
    chama_payouts: [], chama_approvals: [], chama_events: [], chama_webhook_events: [],
  };
  state.db = fakeDb(state.tables);
  state.currentCycleId = cycleId;
  state.snapshot.mockReset().mockImplementation(async () => ({
    group: state.tables.chama_groups[0],
    members: state.tables.chama_members,
    cycles: state.tables.chama_cycles,
    contributions: state.tables.chama_contributions,
    payouts: state.tables.chama_payouts,
    approvals: state.tables.chama_approvals,
    currentCycleId: state.currentCycleId,
  }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected fetch'); }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/chama/cycles/current/invoices', () => {
  it('reads the slug from the JSON body and returns the cycle invoice result as JSON with no-store caching', async () => {
    const response = await post(JSON.stringify({ slug: 'umoja-sisters' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(state.snapshot).toHaveBeenCalledWith('umoja-sisters');
    expect(await response.json()).toEqual({ created: [], skipped: [{ contributionId, reason: 'paid' }] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('creates and sends the invoice for a pending contribution, then skips it on the next request', async () => {
    const c = state.tables.chama_contributions[0];
    Object.assign(c, { status: 'pending', paypal_invoice_id: null });
    vi.stubEnv('PAYPAL_CLIENT_ID', 'test'); vi.stubEnv('PAYPAL_SECRET', 'secret');
    let status = 'DRAFT';
    let creates = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (url.endsWith('/v2/invoicing/invoices') && init?.method === 'POST') { creates++; return Response.json({ id: 'INV2-NEW', status: 'DRAFT' }); }
      if (url.endsWith('/INV2-NEW/send')) { status = 'SENT'; return new Response(null, { status: 202 }); }
      if (url.endsWith('/INV2-NEW')) return Response.json({ id: 'INV2-NEW', status, detail: { invoice_number: 'UMOJA-C7-GRACE', metadata: { recipient_view_url: 'https://www.sandbox.paypal.com/invoice/p/#INV2-NEW' } } });
      throw new Error(`Unexpected mocked URL: ${url}`);
    }));

    const first = await post(JSON.stringify({ slug: 'umoja-sisters' }));
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.created).toEqual([{
      contributionId,
      memberHandle: 'grace',
      invoiceId: 'INV2-NEW',
      invoiceNumber: 'UMOJA-C7-GRACE',
      url: 'https://www.sandbox.paypal.com/invoice/p/#INV2-NEW',
    }]);
    expect(firstBody.skipped).toEqual([]);
    expect(c).toMatchObject({ status: 'invoiced', paypal_invoice_id: 'INV2-NEW', paypal_invoice_url: 'https://www.sandbox.paypal.com/invoice/p/#INV2-NEW' });

    const second = await post(JSON.stringify({ slug: 'umoja-sisters' }));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ created: [], skipped: [{ contributionId, reason: 'already invoiced' }] });
    expect(creates).toBe(1);
  });

  it('returns 409 with the cycle rule message when there is no collecting or ready cycle', async () => {
    state.currentCycleId = null;
    const response = await post(JSON.stringify({ slug: 'umoja-sisters' }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'No collecting or ready cycle' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns 400 for a body that is not valid JSON', async () => {
    const response = await post('{"slug": ');
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
    expect(state.snapshot).not.toHaveBeenCalled();
  });

  it('returns 400 naming the field when the slug is not a valid handle', async () => {
    const response = await post(JSON.stringify({ slug: 'Umoja Sisters' }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('slug:');
    expect(state.snapshot).not.toHaveBeenCalled();
  });

  it('returns 400 when the slug is missing from the body', async () => {
    const response = await post(JSON.stringify({}));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('slug:');
    expect(state.snapshot).not.toHaveBeenCalled();
  });
});
