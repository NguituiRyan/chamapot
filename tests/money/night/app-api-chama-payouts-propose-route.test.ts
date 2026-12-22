import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';
import { dynamic, POST as proposeRoute } from '@/app/api/chama/payouts/propose/route';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({
  supabaseAdmin: () => state.db,
  supabasePublicServer: () => state.db,
}));

const groupId = '10000000-0000-4000-8000-000000000001';
const cycleId = '10000000-0000-4000-8000-000000000002';
const payoutId = '10000000-0000-4000-8000-000000000003';
const unknownCycleId = '10000000-0000-4000-8000-0000000000ff';

function seed(): Record<string, TestRow[]> {
  return {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters', grace_days: 7, late_fine: 5, approvals_required: 2 }],
    chama_cycles: [{ id: cycleId, group_id: groupId, number: 7, label: 'November 2026', due_on: '2026-11-07', recipient_member_id: 'wanjiru', status: 'ready' }],
    chama_members: [
      { id: 'wanjiru', group_id: groupId, handle: 'wanjiru', full_name: 'Wanjiru Kamau', role: 'member' },
      { id: 'grace', group_id: groupId, handle: 'grace', full_name: 'Grace Wanjiku', role: 'chair' },
      { id: 'akinyi', group_id: groupId, handle: 'akinyi', full_name: 'Akinyi Odhiambo', role: 'treasurer' },
    ],
    chama_contributions: [
      { id: 'k1', group_id: groupId, cycle_id: cycleId, member_id: 'grace', amount: 50, status: 'paid' },
      { id: 'k2', group_id: groupId, cycle_id: cycleId, member_id: 'akinyi', amount: 25.5, status: 'paid' },
    ],
    chama_payouts: [],
    chama_approvals: [], chama_events: [], chama_webhook_events: [],
  };
}

function propose(body: unknown) {
  return proposeRoute(new Request('https://example.test', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
}

beforeEach(() => {
  state.tables = seed();
  state.db = fakeDb(state.tables);
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('propose payout route', () => {
  it('is configured as force-dynamic so each proposal reads the current ledger', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('proposes the whole pot for the current cycle and returns it as a no-store JSON payout', async () => {
    const response = await propose({ slug: 'umoja-sisters', reason: 'November pot' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      group_id: groupId,
      cycle_id: cycleId,
      recipient_member_id: 'wanjiru',
      amount: 75.5,
      currency: 'USD',
      proposed_by: 'treasurer-agent',
      reason: 'November pot',
      status: 'proposed',
      sender_batch_id: 'chamapot-payout-umoja-sisters-c7',
    });
    expect(state.tables.chama_payouts).toHaveLength(1);
    expect(state.tables.chama_events).toHaveLength(1);
    expect(state.tables.chama_events[0]).toMatchObject({
      kind: 'payout',
      actor: 'treasurer-agent',
      summary: 'Proposed $75.50 pot for Wanjiru Kamau; officials must approve',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('accepts an explicit recipient handle when it is the scheduled member', async () => {
    const response = await propose({ slug: 'umoja-sisters', recipientHandle: 'wanjiru', cycleId });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ recipient_member_id: 'wanjiru', amount: 75.5, reason: null });
    expect(state.tables.chama_payouts).toHaveLength(1);
  });

  it('refuses an unscheduled member with HTTP 409, the payout_recipient rule, and a logged refusal', async () => {
    const response = await propose({ slug: 'umoja-sisters', recipientHandle: 'grace' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      rule: 'payout_recipient',
      error: expect.stringContaining('Grace Wanjiku is not scheduled to receive cycle 7'),
    });
    expect(state.tables.chama_payouts).toHaveLength(0);
    expect(state.tables.chama_events).toHaveLength(1);
    expect(state.tables.chama_events[0].summary).toBe('Refused payout to Grace Wanjiku for cycle 7');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a non-member recipient with the same 409 rotation rule and names the scheduled member', async () => {
    const response = await propose({ slug: 'umoja-sisters', recipientHandle: 'jane' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      rule: 'payout_recipient',
      error: expect.stringContaining('"jane" is not a member of Umoja Sisters. The constitution\'s rotation rule (Article 3.2) gives cycle 7\'s pot only to Wanjiru Kamau.'),
    });
    expect(state.tables.chama_payouts).toHaveLength(0);
    expect(state.tables.chama_events[0].summary).toContain('not a member');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses until every contribution is paid, with the pot_complete rule and no payout row', async () => {
    state.tables.chama_contributions[1].status = 'pending';
    const response = await propose({ slug: 'umoja-sisters' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      rule: 'pot_complete',
      error: 'Payout refused: every contribution must be paid before proposing or sending the pot',
    });
    expect(state.tables.chama_payouts).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns the existing payout for the cycle instead of proposing a second one', async () => {
    state.tables.chama_payouts.push({ id: payoutId, group_id: groupId, cycle_id: cycleId, recipient_member_id: 'wanjiru', amount: 75.5, status: 'proposed', sent_at: null, sender_batch_id: 'chamapot-payout-umoja-sisters-c7' });
    const response = await propose({ slug: 'umoja-sisters' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: payoutId, cycle_id: cycleId, status: 'proposed' });
    expect(state.tables.chama_payouts).toHaveLength(1);
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('returns 404 for a cycle id that does not belong to the chama', async () => {
    const response = await propose({ slug: 'umoja-sisters', cycleId: unknownCycleId });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Cycle not found' });
    expect(state.tables.chama_payouts).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns 400 for a body that is not JSON', async () => {
    const response = await propose('{not json');
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
    expect(state.tables.chama_payouts).toHaveLength(0);
  });

  it('returns 400 naming the field when the slug is malformed or missing', async () => {
    const malformed = await propose({ slug: 'Umoja Sisters' });
    expect(malformed.status).toBe(400);
    expect((await malformed.json()).error).toMatch(/^slug: /);
    const missing = await propose({});
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toMatch(/^slug: /);
    expect(state.tables.chama_payouts).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns 400 naming the field when the cycle id is not a UUID', async () => {
    const response = await propose({ slug: 'umoja-sisters', cycleId: 'not-a-uuid' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/^cycleId: /);
    expect(state.tables.chama_payouts).toHaveLength(0);
  });

  it('returns a generic 500 and proposes nothing when the chama slug does not exist', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await propose({ slug: 'no-such-chama' });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Money operation failed. Retry safely or check the server logs.' });
    expect(consoleError).toHaveBeenCalledWith('[chamapot.money]', { error: expect.stringContaining('Chama "no-such-chama" not found') });
    expect(state.tables.chama_payouts).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});
