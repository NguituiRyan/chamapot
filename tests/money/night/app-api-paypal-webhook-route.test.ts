import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { fakeDb } from '../fake-db';
import type { TestRow } from '../fake-db';

const state = vi.hoisted(() => ({ tables: {} as Record<string, TestRow[]>, db: undefined as unknown }));
vi.mock('@/lib/supabase/server', () => ({ supabaseAdmin: () => state.db }));

import { POST } from '@/app/api/paypal/webhook/route';
import { crc32 } from '@/lib/paypal/webhooks';

const webhookId = 'WH-ROUTE-TEST';
const certUrl = 'https://api.sandbox.paypal.com/v1/notifications/certs/ROUTE-TEST';
const endpoint = 'https://example.test/api/paypal/webhook';
const time = '2026-11-05T12:00:00Z';
const transmissionId = 'transmission-route-1';

let pem: string;
let privateKey: string;
let directory: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'chamapot-route-cert-'));
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { format: 'pem', type: 'spki' }, privateKeyEncoding: { format: 'pem', type: 'pkcs8' } });
  privateKey = pair.privateKey;
  const keyPath = join(directory, 'key.pem');
  const certPath = join(directory, 'cert.pem');
  writeFileSync(keyPath, privateKey);
  // Git for Windows supplies OpenSSL in the task environment; other hosts normally expose it on PATH.
  const openssl = process.platform === 'win32' ? 'C:/Program Files/Git/mingw64/bin/openssl.exe' : 'openssl';
  execFileSync(openssl, ['req', '-new', '-x509', '-key', keyPath, '-out', certPath, '-subj', '/CN=chamapot-route-test', '-days', '1'], { windowsHide: true, stdio: 'pipe' });
  pem = readFileSync(certPath, 'utf8');
});

afterAll(() => {
  if (directory && resolve(directory).startsWith(`${resolve(tmpdir())}${sep}`) && basename(directory).startsWith('chamapot-route-cert-')) rmSync(directory, { recursive: true, force: true });
});

beforeEach(() => {
  state.tables = { chama_webhook_events: [], chama_events: [] };
  state.db = fakeDb(state.tables);
  vi.stubEnv('PAYPAL_WEBHOOK_ID', webhookId);
});

function signedHeaders(signedRaw: string): Headers {
  const signature = sign('sha256', Buffer.from(`${transmissionId}|${time}|${webhookId}|${crc32(signedRaw)}`), privateKey).toString('base64');
  return new Headers({ 'paypal-transmission-id': transmissionId, 'paypal-transmission-time': time, 'paypal-transmission-sig': signature, 'paypal-cert-url': certUrl, 'paypal-auth-algo': 'SHA256withRSA' });
}

function post(raw: string, headers?: Headers) {
  return POST(new Request(endpoint, { method: 'POST', headers, body: raw }));
}

function event(id: string) {
  return JSON.stringify({ id, event_type: 'SOMETHING.NEW', resource: { id: 'x' } });
}

// Serves the certificate download and, when given, PayPal's fallback verification API; anything else is a test failure.
function stubPayPal(verification?: 'SUCCESS' | 'FAILURE') {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubEnv('PAYPAL_CLIENT_ID', 'test-id'); vi.stubEnv('PAYPAL_SECRET', 'test-secret');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === certUrl) return new Response(pem);
    if (url.endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
    if (url.endsWith('/v1/notifications/verify-webhook-signature') && verification) return Response.json({ verification_status: verification });
    throw new Error(`Unexpected URL: ${url}`);
  }));
  return calls;
}

describe('PayPal webhook route', () => {
  it('answers 413 for a body over 1 MB before any verification', async () => {
    const calls = stubPayPal();
    const response = await post('x'.repeat(1_000_001), signedHeaders('x'.repeat(1_000_001)));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: 'Webhook body exceeds 1 MB' });
    expect(calls).toHaveLength(0);
    expect(state.tables.chama_webhook_events).toHaveLength(0);
  });

  it('accepts a body of exactly 1 MB and continues to signature verification', async () => {
    const calls = stubPayPal();
    const response = await post('x'.repeat(1_000_000));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Invalid PayPal webhook signature' });
    expect(calls).toHaveLength(0);
  });

  it('answers 401 without any PayPal call when signature headers are missing', async () => {
    const calls = stubPayPal();
    const response = await post(event('WH-ROUTE-NOHEADERS'));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Invalid PayPal webhook signature' });
    expect(calls).toHaveLength(0);
    expect(state.tables.chama_webhook_events).toHaveLength(0);
  });

  it('answers 500 with the setup message when PAYPAL_WEBHOOK_ID is not configured', async () => {
    vi.stubEnv('PAYPAL_WEBHOOK_ID', '');
    const raw = event('WH-ROUTE-UNCONFIGURED');
    const response = await post(raw, signedHeaders(raw));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'PayPal webhook is not configured: set PAYPAL_WEBHOOK_ID in .env.local' });
    expect(state.tables.chama_webhook_events).toHaveLength(0);
  });

  it('verifies a locally signed event, processes it once and reports the replay as a duplicate', async () => {
    const calls = stubPayPal();
    const raw = event('WH-ROUTE-LOCAL');
    const first = await post(raw, signedHeaders(raw));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: 'processed' });
    const second = await post(raw, signedHeaders(raw));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ status: 'duplicate' });
    expect(state.tables.chama_webhook_events).toHaveLength(1);
    expect(state.tables.chama_webhook_events[0]).toMatchObject({ id: 'WH-ROUTE-LOCAL', event_type: 'SOMETHING.NEW', verified: true });
    expect(state.tables.chama_events).toHaveLength(1);
    expect(calls.some(c => c.url.endsWith('/v1/notifications/verify-webhook-signature'))).toBe(false);
  });

  it('answers 400 "Invalid JSON body" for a verified body that is not JSON', async () => {
    stubPayPal();
    const raw = 'not json';
    const response = await post(raw, signedHeaders(raw));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON body' });
    expect(state.tables.chama_webhook_events).toHaveLength(0);
  });

  it('answers 400 naming the field for a verified event without an id', async () => {
    stubPayPal();
    const raw = JSON.stringify({ event_type: 'SOMETHING.NEW', resource: { id: 'x' } });
    const response = await post(raw, signedHeaders(raw));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/^id: /) });
    expect(state.tables.chama_webhook_events).toHaveLength(0);
    expect(state.tables.chama_events).toHaveLength(0);
  });

  it('accepts an event PayPal confirms when the local signature does not match', async () => {
    const calls = stubPayPal('SUCCESS');
    const raw = event('WH-ROUTE-FALLBACK');
    const response = await post(raw, signedHeaders(event('WH-ROUTE-OTHER')));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'processed' });
    const verifyCall = calls.find(c => c.url.endsWith('/v1/notifications/verify-webhook-signature'));
    expect(JSON.parse(String(verifyCall?.init?.body))).toMatchObject({ webhook_id: webhookId, transmission_id: transmissionId, transmission_time: time, webhook_event: JSON.parse(raw) });
    expect(state.tables.chama_webhook_events).toHaveLength(1);
  });

  it('answers 401 and records nothing when PayPal reports the signature as failed', async () => {
    stubPayPal('FAILURE');
    const raw = event('WH-ROUTE-REJECTED');
    const response = await post(raw, signedHeaders(event('WH-ROUTE-OTHER')));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Invalid PayPal webhook signature' });
    expect(state.tables.chama_webhook_events).toHaveLength(0);
    expect(state.tables.chama_events).toHaveLength(0);
  });
});
