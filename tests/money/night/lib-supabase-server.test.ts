import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async importOriginal => {
  const actual = await importOriginal<typeof import('@supabase/supabase-js')>();
  return { ...actual, createClient: vi.fn(actual.createClient) };
});

const URL_VALUE = 'https://project.supabase.test';
const SECRET_KEY = 'sb_secret_test_key';
const PUBLISHABLE_KEY = 'sb_publishable_test_key';
const AUTH_OPTIONS = { auth: { persistSession: false, autoRefreshToken: false } };
const ADMIN_ERROR = 'Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local';
const PUBLIC_ERROR = 'Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY';

let supabaseAdmin: typeof import('@/lib/supabase/server').supabaseAdmin;
let supabasePublicServer: typeof import('@/lib/supabase/server').supabasePublicServer;
let createClient: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  // The server module caches the admin client at module level, so each test gets a fresh module instance.
  vi.resetModules();
  ({ supabaseAdmin, supabasePublicServer } = await import('@/lib/supabase/server'));
  ({ createClient } = await import('@supabase/supabase-js') as unknown as { createClient: ReturnType<typeof vi.fn> });
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_VALUE);
  vi.stubEnv('SUPABASE_SECRET_KEY', SECRET_KEY);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', PUBLISHABLE_KEY);
});

describe('supabaseAdmin', () => {
  it('builds a client from the URL and secret key with session persistence and auto-refresh off', () => {
    const client = supabaseAdmin();

    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith(URL_VALUE, SECRET_KEY, AUTH_OPTIONS);
    expect(client).toBeDefined();
    expect(createClient.mock.calls[0][1]).not.toBe(PUBLISHABLE_KEY);
  });

  it('returns the same client on later calls without building another one', () => {
    const first = supabaseAdmin();
    const second = supabaseAdmin();

    expect(second).toBe(first);
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it('refuses to start when the URL is missing, and builds nothing', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');

    expect(() => supabaseAdmin()).toThrow(ADMIN_ERROR);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('refuses to start when the secret key is missing, and builds nothing', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', '');

    expect(() => supabaseAdmin()).toThrow(ADMIN_ERROR);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('does not cache a failed configuration, so a later call succeeds once the settings exist', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', '');
    expect(() => supabaseAdmin()).toThrow(ADMIN_ERROR);

    vi.stubEnv('SUPABASE_SECRET_KEY', SECRET_KEY);
    supabaseAdmin();

    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith(URL_VALUE, SECRET_KEY, AUTH_OPTIONS);
  });
});

describe('supabasePublicServer', () => {
  it('builds a client from the URL and publishable key, never the secret key', () => {
    const client = supabasePublicServer();

    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith(URL_VALUE, PUBLISHABLE_KEY, AUTH_OPTIONS);
    expect(client).toBeDefined();
  });

  it('builds a new client on every call', () => {
    const first = supabasePublicServer();
    const second = supabasePublicServer();

    expect(second).not.toBe(first);
    expect(createClient).toHaveBeenCalledTimes(2);
  });

  it('works without the secret key set', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', '');

    supabasePublicServer();

    expect(createClient).toHaveBeenCalledWith(URL_VALUE, PUBLISHABLE_KEY, AUTH_OPTIONS);
  });

  it('refuses to start when the URL is missing, even with the secret key set', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');

    expect(() => supabasePublicServer()).toThrow(PUBLIC_ERROR);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('refuses to start when the publishable key is missing, and does not fall back to the secret key', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', '');

    expect(() => supabasePublicServer()).toThrow(PUBLIC_ERROR);
    expect(createClient).not.toHaveBeenCalled();
  });
});
