import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async importOriginal => {
  const actual = await importOriginal<typeof import('@supabase/supabase-js')>();
  return { ...actual, createClient: vi.fn(actual.createClient) };
});

const URL_VALUE = 'https://project.supabase.test';
const PUBLISHABLE_KEY = 'sb_publishable_test_key';
const SECRET_KEY = 'sb_secret_test_key';
const AUTH_OPTIONS = { auth: { persistSession: false } };
const CONFIG_ERROR = 'Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY';

let supabaseBrowser: typeof import('@/lib/supabase/browser').supabaseBrowser;
let createClient: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  // The browser module caches its client at module level, so each test gets a fresh module instance.
  vi.resetModules();
  ({ supabaseBrowser } = await import('@/lib/supabase/browser'));
  ({ createClient } = await import('@supabase/supabase-js') as unknown as { createClient: ReturnType<typeof vi.fn> });
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_VALUE);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', PUBLISHABLE_KEY);
  vi.stubEnv('SUPABASE_SECRET_KEY', SECRET_KEY);
});

describe('supabaseBrowser', () => {
  it('builds a client from the public URL and publishable key, with session persistence off', () => {
    const client = supabaseBrowser();

    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith(URL_VALUE, PUBLISHABLE_KEY, AUTH_OPTIONS);
    expect(client).toBe(createClient.mock.results[0].value);
  });

  it('never uses the secret key, even when it is set in the environment', () => {
    supabaseBrowser();

    expect(createClient.mock.calls[0][1]).toBe(PUBLISHABLE_KEY);
    expect(createClient.mock.calls[0][1]).not.toBe(SECRET_KEY);
  });

  it('returns the same client on later calls without building another one', () => {
    const first = supabaseBrowser();
    const second = supabaseBrowser();

    expect(second).toBe(first);
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it('refuses to start when the URL is missing, and builds nothing', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');

    expect(() => supabaseBrowser()).toThrow(CONFIG_ERROR);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('refuses to start when the publishable key is missing, and does not fall back to the secret key', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', '');

    expect(() => supabaseBrowser()).toThrow(CONFIG_ERROR);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('does not cache a failed configuration, so a later call succeeds once the settings exist', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', '');
    expect(() => supabaseBrowser()).toThrow(CONFIG_ERROR);

    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', PUBLISHABLE_KEY);
    const client = supabaseBrowser();

    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith(URL_VALUE, PUBLISHABLE_KEY, AUTH_OPTIONS);
    expect(client).toBe(createClient.mock.results[0].value);
  });
});
