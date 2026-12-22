import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientIp, rateLimit, resetRateLimits } from '@/lib/rate-limit';

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-11-07T12:00:00Z');

beforeEach(() => {
  resetRateLimits();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('rateLimit per-key window', () => {
  it('allows the limit inside the window, counts what remains, then refuses with per_ip and a retry time', () => {
    const first = rateLimit('ip-a', { limit: 3, windowMs: 60_000, now: T0 });
    const second = rateLimit('ip-a', { limit: 3, windowMs: 60_000, now: T0 + 5_000 });
    const third = rateLimit('ip-a', { limit: 3, windowMs: 60_000, now: T0 + 10_000 });
    expect(first).toEqual({ ok: true, remaining: 2, retryAfterSeconds: 0 });
    expect(second).toEqual({ ok: true, remaining: 1, retryAfterSeconds: 0 });
    expect(third).toEqual({ ok: true, remaining: 0, retryAfterSeconds: 0 });

    const refused = rateLimit('ip-a', { limit: 3, windowMs: 60_000, now: T0 + 20_000 });
    expect(refused).toEqual({ ok: false, remaining: 0, retryAfterSeconds: 40, reason: 'per_ip' });
  });

  it('does not count refused requests, so retries do not extend the lock-out', () => {
    expect(rateLimit('ip-a', { limit: 1, windowMs: 60_000, now: T0 }).ok).toBe(true);

    const refused = rateLimit('ip-a', { limit: 1, windowMs: 60_000, now: T0 + 30_000 });
    expect(refused).toMatchObject({ ok: false, retryAfterSeconds: 30, reason: 'per_ip' });
    expect(rateLimit('ip-a', { limit: 1, windowMs: 60_000, now: T0 + 45_000 })).toMatchObject({ ok: false, retryAfterSeconds: 15 });

    // The first request ages out exactly at T0 + windowMs; the refused ones never entered the window.
    expect(rateLimit('ip-a', { limit: 1, windowMs: 60_000, now: T0 + 60_000 })).toEqual({ ok: true, remaining: 0, retryAfterSeconds: 0 });
  });

  it('keeps each key separate', () => {
    expect(rateLimit('ip-a', { limit: 1, now: T0 }).ok).toBe(true);
    expect(rateLimit('ip-a', { limit: 1, now: T0 }).ok).toBe(false);
    expect(rateLimit('ip-b', { limit: 1, now: T0 })).toEqual({ ok: true, remaining: 0, retryAfterSeconds: 0 });
  });

  it('uses a one-hour window by default and the real clock when no time is given', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);

    expect(rateLimit('ip-a', { limit: 1 }).ok).toBe(true);
    expect(rateLimit('ip-a', { limit: 1 })).toEqual({ ok: false, remaining: 0, retryAfterSeconds: 3600, reason: 'per_ip' });

    vi.setSystemTime(T0 + HOUR - 1_000);
    expect(rateLimit('ip-a', { limit: 1 })).toMatchObject({ ok: false, retryAfterSeconds: 1 });

    vi.setSystemTime(T0 + HOUR);
    expect(rateLimit('ip-a', { limit: 1 })).toEqual({ ok: true, remaining: 0, retryAfterSeconds: 0 });
  });

  it('evicts the least recently used key once more than 10,000 keys are tracked', () => {
    for (let i = 0; i <= 10_000; i++) {
      expect(rateLimit(`ip-${i}`, { limit: 1, now: T0 }).ok).toBe(true);
    }
    // The newest key is still tracked, so it is refused.
    expect(rateLimit('ip-10000', { limit: 1, now: T0 })).toMatchObject({ ok: false, reason: 'per_ip' });
    // The oldest key was evicted, so it starts fresh.
    expect(rateLimit('ip-0', { limit: 1, now: T0 })).toEqual({ ok: true, remaining: 0, retryAfterSeconds: 0 });
  });
});

describe('rateLimit daily cap', () => {
  it('refuses once the shared daily cap is used up, with the seconds until the next UTC day', () => {
    const opts = { limit: 100, dailyCap: 2, now: T0 };
    expect(rateLimit('ip-a', opts)).toEqual({ ok: true, remaining: 99, retryAfterSeconds: 0 });
    expect(rateLimit('ip-b', opts)).toEqual({ ok: true, remaining: 99, retryAfterSeconds: 0 });
    expect(rateLimit('ip-c', opts)).toEqual({ ok: false, remaining: 0, retryAfterSeconds: 43_200, reason: 'daily_cap' });
  });

  it('reports at least one second before midnight UTC', () => {
    const now = Date.parse('2026-11-07T23:59:59.500Z');
    expect(rateLimit('ip-a', { limit: 5, dailyCap: 1, now }).ok).toBe(true);
    expect(rateLimit('ip-b', { limit: 5, dailyCap: 1, now })).toEqual({ ok: false, remaining: 0, retryAfterSeconds: 1, reason: 'daily_cap' });
  });

  it('resets the count when the UTC day changes', () => {
    expect(rateLimit('ip-a', { limit: 5, dailyCap: 1, now: Date.parse('2026-11-07T20:00:00Z') }).ok).toBe(true);
    expect(rateLimit('ip-b', { limit: 5, dailyCap: 1, now: Date.parse('2026-11-07T21:00:00Z') })).toMatchObject({ ok: false, reason: 'daily_cap' });

    expect(rateLimit('ip-b', { limit: 5, dailyCap: 1, now: Date.parse('2026-11-08T00:00:00Z') })).toEqual({ ok: true, remaining: 4, retryAfterSeconds: 0 });
  });
});

describe('resetRateLimits', () => {
  it('forgets every key window and the daily count', () => {
    expect(rateLimit('ip-a', { limit: 1, dailyCap: 1, now: T0 }).ok).toBe(true);
    expect(rateLimit('ip-a', { limit: 1, dailyCap: 1, now: T0 }).reason).toBe('daily_cap');

    resetRateLimits();

    expect(rateLimit('ip-a', { limit: 1, dailyCap: 1, now: T0 })).toEqual({ ok: true, remaining: 0, retryAfterSeconds: 0 });
  });
});

describe('clientIp', () => {
  it('uses the first x-forwarded-for address, trimmed', () => {
    const request = new Request('https://example.test', { headers: { 'x-forwarded-for': ' 203.0.113.7 , 10.0.0.1' } });
    expect(clientIp(request)).toBe('203.0.113.7');
  });

  it('falls back to x-real-ip when the forwarded header has no usable first entry', () => {
    const request = new Request('https://example.test', { headers: { 'x-forwarded-for': ' , 10.0.0.1', 'x-real-ip': ' 198.51.100.4 ' } });
    expect(clientIp(request)).toBe('198.51.100.4');
  });

  it('uses x-real-ip when there is no forwarded header', () => {
    const request = new Request('https://example.test', { headers: { 'x-real-ip': '198.51.100.9' } });
    expect(clientIp(request)).toBe('198.51.100.9');
  });

  it('returns unknown when neither header carries an address', () => {
    expect(clientIp(new Request('https://example.test'))).toBe('unknown');
    expect(clientIp(new Request('https://example.test', { headers: { 'x-real-ip': '   ' } }))).toBe('unknown');
  });
});
