import { describe, expect, it } from 'vitest';
import { ACTING_AS_COOKIE, ACTING_AS_EVENT, DEFAULT_ACTING_HANDLE, isValidHandle } from '@/components/acting-as-shared';

describe('acting-as shared constants', () => {
  it('names the cookie and the change event the server and switcher agree on', () => {
    expect(ACTING_AS_COOKIE).toBe('chamapot_as');
    expect(ACTING_AS_EVENT).toBe('chamapot:acting-as');
  });
  it('defaults to Grace, the chair, and that default is itself a valid handle', () => {
    expect(DEFAULT_ACTING_HANDLE).toBe('grace');
    expect(isValidHandle(DEFAULT_ACTING_HANDLE)).toBe(true);
  });
});

describe('isValidHandle', () => {
  it('accepts lowercase letters, digits and hyphens between 2 and 32 characters', () => {
    expect(isValidHandle('gr')).toBe(true);
    expect(isValidHandle('grace')).toBe(true);
    expect(isValidHandle('umoja-sisters')).toBe(true);
    expect(isValidHandle('a1-b2')).toBe(true);
    expect(isValidHandle('x'.repeat(32))).toBe(true);
  });
  it('rejects handles shorter than 2 or longer than 32 characters', () => {
    expect(isValidHandle('g')).toBe(false);
    expect(isValidHandle('x'.repeat(33))).toBe(false);
  });
  it('rejects uppercase, spaces, underscores, punctuation and a trailing newline', () => {
    expect(isValidHandle('Grace')).toBe(false);
    expect(isValidHandle('grace kamau')).toBe(false);
    expect(isValidHandle('grace_k')).toBe(false);
    expect(isValidHandle('grace@example')).toBe(false);
    expect(isValidHandle('grace\n')).toBe(false);
  });
  it('rejects missing values: empty string, null and undefined', () => {
    expect(isValidHandle('')).toBe(false);
    expect(isValidHandle(null)).toBe(false);
    expect(isValidHandle(undefined)).toBe(false);
  });
});
