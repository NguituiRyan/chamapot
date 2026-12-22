import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChamaMember } from '@/lib/chama/types';
import { getActingHandle, getActingMember } from '@/components/acting-as';

const state = vi.hoisted(() => ({ cookie: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'chamapot_as' && state.cookie !== undefined ? { name, value: state.cookie } : undefined),
  }),
}));

const members = [
  { id: 'grace', handle: 'grace', full_name: 'Grace Wanjiku', role: 'chair' },
  { id: 'wanjiru', handle: 'wanjiru', full_name: 'Wanjiru Kamau', role: 'member' },
  { id: 'akinyi', handle: 'akinyi', full_name: 'Akinyi Odhiambo', role: 'treasurer' },
] as unknown as ChamaMember[];

beforeEach(() => {
  state.cookie = undefined;
});

describe('getActingHandle', () => {
  it('returns the handle named by a valid chamapot_as cookie', async () => {
    state.cookie = 'wanjiru';
    expect(await getActingHandle()).toBe('wanjiru');
  });
  it('defaults to the chair handle when the cookie is missing', async () => {
    expect(await getActingHandle()).toBe('grace');
  });
  it('defaults to the chair handle when the cookie is empty or malformed', async () => {
    for (const value of ['', 'x', 'Wanjiru', 'bad handle!']) {
      state.cookie = value;
      expect(await getActingHandle()).toBe('grace');
    }
  });
});

describe('getActingMember', () => {
  it('returns the member whose handle the cookie names', async () => {
    state.cookie = 'akinyi';
    expect(await getActingMember(members)).toBe(members[2]);
  });
  it('falls back to the chair when the cookie names a handle that is not a member', async () => {
    state.cookie = 'jane';
    expect(await getActingMember(members)).toBe(members[0]);
  });
  it('falls back to the chair when no cookie is set', async () => {
    expect(await getActingMember(members)).toEqual(expect.objectContaining({ handle: 'grace', full_name: 'Grace Wanjiku' }));
  });
  it('falls back to the first member when the cookie and the chair are both absent', async () => {
    state.cookie = 'jane';
    const withoutChair = [members[1], members[2]];
    expect(await getActingMember(withoutChair)).toBe(withoutChair[0]);
  });
  it('returns null when there are no members at all', async () => {
    state.cookie = 'wanjiru';
    expect(await getActingMember([])).toBeNull();
  });
});
