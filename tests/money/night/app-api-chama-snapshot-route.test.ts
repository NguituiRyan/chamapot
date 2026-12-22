import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as snapshotGet, dynamic } from '@/app/api/chama/snapshot/route';

const state = vi.hoisted(() => ({ getChamaSnapshot: vi.fn() }));
vi.mock('@/lib/chama/snapshot', () => ({ getChamaSnapshot: (...args: unknown[]) => state.getChamaSnapshot(...args) }));

const snapshot = { group: { slug: 'umoja-sisters', name: 'Umoja Sisters' }, members: [], cycles: [], contributions: [], payouts: [], approvals: [], rules: [], events: [], currentCycleId: null };
const url = (query = '') => new Request(`https://example.test/api/chama/snapshot${query}`);

beforeEach(() => {
  state.getChamaSnapshot.mockReset().mockResolvedValue(snapshot);
});

describe('GET /api/chama/snapshot', () => {
  it('is always rendered dynamically so balances are never served stale', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('loads the named chama and returns its snapshot as JSON without caching', async () => {
    const response = await snapshotGet(url('?slug=umoja-sisters'));
    expect(response.status).toBe(200);
    expect(state.getChamaSnapshot).toHaveBeenCalledWith('umoja-sisters');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual(snapshot);
  });

  it('defaults to the umoja-sisters chama when no slug is given', async () => {
    const response = await snapshotGet(url());
    expect(response.status).toBe(200);
    expect(state.getChamaSnapshot).toHaveBeenCalledWith('umoja-sisters');
  });

  it('rejects a slug that is not lowercase letters, digits and hyphens with 400 before loading anything', async () => {
    const response = await snapshotGet(url('?slug=Umoja%20Sisters'));
    expect(response.status).toBe(400);
    expect(String((await response.json()).error)).toMatch(/^: /);
    expect(state.getChamaSnapshot).not.toHaveBeenCalled();
  });

  it('rejects an empty slug with 400 before loading anything', async () => {
    const response = await snapshotGet(url('?slug='));
    expect(response.status).toBe(400);
    expect(state.getChamaSnapshot).not.toHaveBeenCalled();
  });

  it('answers 500 with a generic message when the chama is not found and logs the failure', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    state.getChamaSnapshot.mockRejectedValue(new Error('Chama "ghost" not found: no row'));
    const response = await snapshotGet(url('?slug=ghost'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Money operation failed. Retry safely or check the server logs.' });
    expect(consoleError).toHaveBeenCalledWith('[chamapot.money]', { error: 'Chama "ghost" not found: no row' });
  });

  it('passes a missing-configuration message through so the operator can see what to set', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    state.getChamaSnapshot.mockRejectedValue(new Error('SUPABASE_URL is not configured'));
    const response = await snapshotGet(url('?slug=umoja-sisters'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'SUPABASE_URL is not configured' });
    expect(consoleError).toHaveBeenCalledTimes(1);
  });
});
