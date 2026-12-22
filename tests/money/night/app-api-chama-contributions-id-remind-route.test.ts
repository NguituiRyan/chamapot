import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';
import { dynamic, POST as remindRoute } from '@/app/api/chama/contributions/[id]/remind/route';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown, reminder: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/chama/snapshot', () => ({ getChamaSnapshot: async () => ({ group: state.tables.chama_groups[0], members: state.tables.chama_members, cycles: state.tables.chama_cycles, contributions: state.tables.chama_contributions, payouts: state.tables.chama_payouts, approvals: state.tables.chama_approvals, currentCycleId: cycleId }) }));
vi.mock('@/lib/paypal/invoices', async importOriginal => ({ ...await importOriginal<object>(), remind: (...args: unknown[]) => state.reminder(...args) }));

const groupId = '10000000-0000-4000-8000-000000000001';
const cycleId = '10000000-0000-4000-8000-000000000002';
const contributionId = '10000000-0000-4000-8000-000000000004';

function remind(id: string, body: unknown) {
  const init = { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) };
  return remindRoute(new Request('https://example.test', init), { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  state.tables = {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters', grace_days: 7, late_fine: 5, approvals_required: 2 }],
    chama_cycles: [{ id: cycleId, group_id: groupId, number: 7, label: 'November 2026', due_on: '2026-11-07', recipient_member_id: 'wanjiru', status: 'collecting' }],
    chama_members: [
      { id: 'wanjiru', group_id: groupId, handle: 'wanjiru', full_name: 'Wanjiru Kamau', email: 'wanjiru@example.com', role: 'member' },
      { id: 'grace', group_id: groupId, handle: 'grace', full_name: 'Grace Wanjiku', email: 'grace@example.com', role: 'chair' },
      { id: 'mumbi', group_id: groupId, handle: 'mumbi', full_name: 'Mumbi Njeri', role: 'secretary' },
    ],
    chama_contributions: [{ id: contributionId, group_id: groupId, cycle_id: cycleId, member_id: 'wanjiru', amount: 50, status: 'invoiced', paypal_invoice_id: 'INV2-TEST', paypal_invoice_number: 'UMOJA-C7-WANJIRU', last_reminded_at: null }],
    chama_payouts: [], chama_approvals: [], chama_events: [], chama_webhook_events: [],
  };
  state.db = fakeDb(state.tables);
  state.reminder.mockReset().mockResolvedValue({ path: 'agent-toolkit' });
});

describe('contribution reminder route', () => {
  it('is configured as force-dynamic so each reminder request runs on the server', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('sends one reminder for an invoiced contribution and returns the send time', async () => {
    const response = await remind(contributionId, { actor: 'treasurer-agent' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body).toMatchObject({ reminded: true, path: 'agent-toolkit' });
    expect(Date.parse(body.last_reminded_at)).not.toBeNaN();
    expect(state.reminder).toHaveBeenCalledTimes(1);
    expect(state.reminder).toHaveBeenCalledWith('INV2-TEST', 'Please pay your contribution to Umoja Sisters.', expect.stringMatching(new RegExp(`^chamapot-remind-${contributionId}-\\d+$`)));
    expect(state.tables.chama_contributions[0].last_reminded_at).toBe(body.last_reminded_at);
    expect(state.tables.chama_events).toHaveLength(1);
    expect(state.tables.chama_events[0]).toMatchObject({ kind: 'reminder', actor: 'treasurer-agent', summary: 'Reminded Wanjiru Kamau about her contribution' });
  });

  it('lets an official member send the reminder and records that member as the actor', async () => {
    const response = await remind(contributionId, { actor: 'mumbi' });
    expect(response.status).toBe(200);
    expect(state.reminder).toHaveBeenCalledTimes(1);
    expect(state.tables.chama_events[0]).toMatchObject({ kind: 'reminder', actor: 'mumbi' });
  });

  it('refuses an ordinary member as actor with 403 and sends nothing', async () => {
    const response = await remind(contributionId, { actor: 'wanjiru' });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Only the chair, treasurer or secretary may perform this action' });
    expect(state.reminder).not.toHaveBeenCalled();
    expect(state.tables.chama_events).toHaveLength(0);
    expect(state.tables.chama_contributions[0].last_reminded_at).toBeNull();
  });

  it('refuses a reminder for a contribution that is already paid with 409', async () => {
    state.tables.chama_contributions[0].status = 'paid';
    const response = await remind(contributionId, { actor: 'treasurer-agent' });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Contribution is already paid' });
    expect(state.reminder).not.toHaveBeenCalled();
  });

  it('refuses a reminder before the contribution invoice exists with 409', async () => {
    state.tables.chama_contributions[0].paypal_invoice_id = null;
    const response = await remind(contributionId, { actor: 'treasurer-agent' });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Create the contribution invoice before sending a reminder' });
    expect(state.reminder).not.toHaveBeenCalled();
  });

  it('returns 429 with Retry-After while a reminder was sent within the last 10 minutes', async () => {
    state.tables.chama_contributions[0].last_reminded_at = new Date(Date.now() - 60_000).toISOString();
    const response = await remind(contributionId, { actor: 'treasurer-agent' });
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: 'A reminder was already sent in the last 10 minutes' });
    const retryAfter = Number(response.headers.get('Retry-After'));
    expect(retryAfter).toBeGreaterThan(530);
    expect(retryAfter).toBeLessThanOrEqual(540);
    expect(state.reminder).not.toHaveBeenCalled();
  });

  it('sends again once the previous reminder is more than 10 minutes old', async () => {
    const previous = new Date(Date.now() - 601_000).toISOString();
    state.tables.chama_contributions[0].last_reminded_at = previous;
    const response = await remind(contributionId, { actor: 'treasurer-agent' });
    expect(response.status).toBe(200);
    expect(state.reminder).toHaveBeenCalledTimes(1);
    expect(state.tables.chama_contributions[0].last_reminded_at).not.toBe(previous);
  });

  it('returns 400 for a contribution id that is not a UUID and sends nothing', async () => {
    const response = await remind('not-a-uuid', { actor: 'treasurer-agent' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/uuid/i);
    expect(state.reminder).not.toHaveBeenCalled();
  });

  it('returns 400 for a body that is not valid JSON', async () => {
    const response = await remind(contributionId, '{"actor":');
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
    expect(state.reminder).not.toHaveBeenCalled();
  });

  it('returns 400 naming the field when the actor handle is invalid', async () => {
    const response = await remind(contributionId, { actor: 'Not A Handle!' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('actor:');
    expect(state.reminder).not.toHaveBeenCalled();
  });

  it('returns 404 for a contribution that does not exist', async () => {
    const response = await remind('10000000-0000-4000-8000-0000000000ff', { actor: 'treasurer-agent' });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'contributions record not found' });
    expect(state.reminder).not.toHaveBeenCalled();
  });
});
