import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { MoneyError, route } from '@/lib/chama/server/errors';
import { PayPalApiError } from '@/lib/paypal/rest';

const GENERIC = 'Money operation failed. Retry safely or check the server logs.';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('route success path', () => {
  it('returns the action result as JSON with HTTP 200 and no-store caching', async () => {
    const response = await route(async () => ({ ok: true, count: 2 }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true, count: 2 });
  });
});

describe('route error mapping', () => {
  it('maps a ZodError to HTTP 400 with each issue path and message joined by "; "', async () => {
    const schema = z.object({ items: z.array(z.object({ amount: z.number() })), handle: z.string().min(1) });
    const response = await route(async () => schema.parse({ items: [{ amount: 'x' }], handle: '' }));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error.startsWith('items.0.amount: ')).toBe(true);
    expect(body.error).toContain('; handle: ');
  });

  it('maps a SyntaxError from a malformed JSON body to HTTP 400 with a fixed message', async () => {
    const response = await route(async () => JSON.parse('{"amount": '));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
  });

  it('maps a MoneyError to its status, message and rule, with Retry-After when set', async () => {
    const response = await route(async () => {
      throw new MoneyError(409, 'Grace Wanjiku is not scheduled', 'payout_recipient');
    });
    expect(response.status).toBe(409);
    expect(response.headers.get('Retry-After')).toBeNull();
    expect(await response.json()).toEqual({ error: 'Grace Wanjiku is not scheduled', rule: 'payout_recipient' });
  });

  it('adds Retry-After from a MoneyError retryAfter value and omits rule when it is absent', async () => {
    const response = await route(async () => {
      throw new MoneyError(429, 'Reminder sent recently', undefined, 530);
    });
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('530');
    expect(await response.json()).toEqual({ error: 'Reminder sent recently' });
  });

  it('passes a PayPal 429 through as HTTP 429 with the debug id', async () => {
    const response = await route(async () => {
      throw new PayPalApiError(429, '/v2/invoicing/invoices', { name: 'RATE_LIMIT', message: 'Too many requests', debug_id: 'DBG-429' });
    });
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: 'PayPal 429 on /v2/invoicing/invoices: Too many requests',
      debug_id: 'DBG-429',
    });
  });

  it('maps any other PayPal failure to HTTP 502 with the debug id', async () => {
    const response = await route(async () => {
      throw new PayPalApiError(500, '/v1/payments/payouts', { name: 'INTERNAL', message: 'Upstream down', debug_id: 'DBG-500' });
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: 'PayPal 500 on /v1/payments/payouts: Upstream down',
      debug_id: 'DBG-500',
    });
  });

  it('hides an unexpected error behind a generic HTTP 500 and logs its message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await route(async () => {
      throw new Error('database connection reset');
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: GENERIC });
    expect(log).toHaveBeenCalledWith('[chamapot.money]', { error: 'database connection reset' });
  });

  it('returns a configuration error message unchanged for HTTP 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await route(async () => {
      throw new Error('PAYPAL_SECRET is not configured');
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'PAYPAL_SECRET is not configured' });
  });

  it('logs an unknown failure and returns the generic message when a non-Error is thrown', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await route(async () => {
      throw 'plain string';
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: GENERIC });
    expect(log).toHaveBeenCalledWith('[chamapot.money]', { error: 'Unknown failure' });
  });
});
