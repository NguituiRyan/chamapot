import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown, used: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({
  supabaseAdmin: () => { state.used.push('admin'); return state.db; },
  supabasePublicServer: () => { state.used.push('public'); return state.db; },
}));

import { getChamaSnapshot } from '@/lib/chama/snapshot';

const groupId = '10000000-0000-4000-8000-000000000001';

function seed(): Record<string, TestRow[]> {
  return {
    chama_groups: [{ id: groupId, slug: 'umoja-sisters', name: 'Umoja Sisters', contribution_amount: '50', late_fine: '5', kes_per_usd: '129.5', grace_days: 7, approvals_required: 2 }],
    chama_members: [
      { id: 'wanjiru', group_id: groupId, handle: 'wanjiru', rotation_position: 1 },
      { id: 'grace', group_id: groupId, handle: 'grace', rotation_position: 2 },
    ],
    chama_cycles: [
      { id: 'c1', group_id: groupId, number: 1, status: 'paid_out', target_amount: '1200' },
      { id: 'c2', group_id: groupId, number: 2, status: 'collecting', target_amount: '1200' },
    ],
    chama_contributions: [
      { id: 'k1', group_id: groupId, cycle_id: 'c2', member_id: 'grace', amount: '50', fine: '0', status: 'paid' },
      { id: 'k2', group_id: groupId, cycle_id: 'c2', member_id: 'wanjiru', amount: '50', fine: null, status: 'pending' },
    ],
    chama_payouts: [
      { id: 'p1', group_id: groupId, cycle_id: 'c2', recipient_member_id: 'wanjiru', amount: '50', status: 'proposed' },
      { id: 'p2', group_id: groupId, cycle_id: 'c1', recipient_member_id: 'grace', amount: '50', status: 'succeeded' },
    ],
    chama_approvals: [
      { id: 'a1', payout_id: 'p1', member_id: 'grace', decision: 'approve' },
      { id: 'a2', payout_id: 'p-other-chama', member_id: 'grace', decision: 'approve' },
    ],
    chama_rules: [
      { id: 'r1', group_id: groupId, key: 'late', confidence: '0.85' },
      { id: 'r2', group_id: groupId, key: 'grace', confidence: null },
    ],
    chama_events: [{ id: 1, group_id: groupId, kind: 'cycle', summary: 'Cycle 2 opened' }],
  };
}

// A query builder whose awaited result is a PostgREST error, for one table.
function errorQuery(message: string) {
  const query: any = {
    select: () => query, eq: () => query, in: () => query, order: () => query, limit: () => query,
    then(resolve: any, reject: any) { return Promise.resolve({ data: null, error: { message } }).then(resolve, reject); },
  };
  return query;
}

function failingOn(table: string, message: string) {
  const base = fakeDb(state.tables);
  return { from: (name: string) => (name === table ? errorQuery(message) : base.from(name)) };
}

beforeEach(() => {
  state.tables = seed();
  state.db = fakeDb(state.tables);
  state.used = [];
  vi.stubEnv('SUPABASE_SECRET_KEY', '');
});

describe('client selection', () => {
  it('uses the secret-key client when SUPABASE_SECRET_KEY is configured', async () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
    await getChamaSnapshot('umoja-sisters');
    expect(state.used).toEqual(['admin']);
  });

  it('falls back to the publishable-key client when no secret key is set', async () => {
    await getChamaSnapshot('umoja-sisters');
    expect(state.used).toEqual(['public']);
  });
});

describe('error paths', () => {
  it('throws naming the slug when no chama has that slug', async () => {
    await expect(getChamaSnapshot('no-such-chama')).rejects.toThrow('Chama "no-such-chama" not found');
  });

  it('throws naming the slug and the database message when a member query fails', async () => {
    state.db = failingOn('chama_members', 'permission denied for table chama_members');
    await expect(getChamaSnapshot('umoja-sisters')).rejects.toThrow(
      'Loading chama "umoja-sisters": permission denied for table chama_members',
    );
  });

  it('throws when the approvals query fails for existing payouts', async () => {
    state.db = failingOn('chama_approvals', 'approvals unavailable');
    await expect(getChamaSnapshot('umoja-sisters')).rejects.toThrow('Loading approvals: approvals unavailable');
  });

  it('skips the approvals query entirely when the chama has no payouts', async () => {
    state.tables.chama_payouts = [];
    state.db = failingOn('chama_approvals', 'must not be queried');
    const snapshot = await getChamaSnapshot('umoja-sisters');
    expect(snapshot.approvals).toEqual([]);
  });
});

describe('row shaping', () => {
  it('converts numeric columns of the group from strings to numbers', async () => {
    const { group } = await getChamaSnapshot('umoja-sisters');
    expect(group.contribution_amount).toBe(50);
    expect(group.late_fine).toBe(5);
    expect(group.kes_per_usd).toBe(129.5);
    expect(group.name).toBe('Umoja Sisters');
  });

  it('converts cycle, contribution, payout and rule amounts, keeping null where the column is null', async () => {
    const snapshot = await getChamaSnapshot('umoja-sisters');
    expect(snapshot.cycles.map((c) => c.target_amount)).toEqual([1200, 1200]);
    expect(snapshot.contributions.map((c) => [c.amount, c.fine])).toEqual([[50, 0], [50, null]]);
    expect(snapshot.payouts.map((p) => p.amount)).toEqual([50, 50]);
    expect(snapshot.rules.map((r) => r.confidence)).toEqual([0.85, null]);
  });

  it('returns members and events as stored', async () => {
    const snapshot = await getChamaSnapshot('umoja-sisters');
    expect(snapshot.members.map((m) => m.handle)).toEqual(['wanjiru', 'grace']);
    expect(snapshot.events).toEqual([{ id: 1, group_id: groupId, kind: 'cycle', summary: 'Cycle 2 opened' }]);
  });

  it('returns only approvals for this chama payouts', async () => {
    const snapshot = await getChamaSnapshot('umoja-sisters');
    expect(snapshot.approvals.map((a) => a.id)).toEqual(['a1']);
  });

  it('caps the event log at the 100 most recent rows', async () => {
    state.tables.chama_events = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, group_id: groupId, kind: 'agent', summary: `event ${i + 1}` }));
    const snapshot = await getChamaSnapshot('umoja-sisters');
    expect(snapshot.events).toHaveLength(100);
  });
});

describe('current cycle', () => {
  it('prefers the collecting cycle over an earlier ready one', async () => {
    state.tables.chama_cycles = [
      { id: 'c1', group_id: groupId, number: 1, status: 'ready', target_amount: '1200' },
      { id: 'c2', group_id: groupId, number: 2, status: 'collecting', target_amount: '1200' },
    ];
    expect((await getChamaSnapshot('umoja-sisters')).currentCycleId).toBe('c2');
  });

  it('falls back to the first ready cycle when none is collecting', async () => {
    state.tables.chama_cycles = [
      { id: 'c1', group_id: groupId, number: 1, status: 'upcoming', target_amount: '1200' },
      { id: 'c2', group_id: groupId, number: 2, status: 'ready', target_amount: '1200' },
      { id: 'c3', group_id: groupId, number: 3, status: 'ready', target_amount: '1200' },
    ];
    expect((await getChamaSnapshot('umoja-sisters')).currentCycleId).toBe('c2');
  });

  it('is null when no cycle is collecting or ready', async () => {
    state.tables.chama_cycles = [
      { id: 'c1', group_id: groupId, number: 1, status: 'upcoming', target_amount: '1200' },
      { id: 'c2', group_id: groupId, number: 2, status: 'paid_out', target_amount: '1200' },
    ];
    expect((await getChamaSnapshot('umoja-sisters')).currentCycleId).toBeNull();
  });
});
