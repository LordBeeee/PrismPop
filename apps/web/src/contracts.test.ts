import { describe, expect, it, vi, afterEach } from 'vitest';
import { AccountInput, AccountPatch, SlotsInput, Timezone } from '@prismpop/shared';
import { api, json, RequestError } from './api';

afterEach(() => vi.unstubAllGlobals());
describe('shared account and schedule contracts', () => {
  it('defaults new accounts but never resets omitted PATCH fields', () => {
    const account = AccountInput.parse({ display_name: 'Studio' });
    expect(account.timezone).toBe('Asia/Ho_Chi_Minh');
    expect(account.tags).toEqual([]);
    expect(account.disable_duet).toBe(true);
    expect(AccountPatch.parse({ display_name: 'Renamed' })).toEqual({ display_name: 'Renamed' });
    expect(AccountPatch.parse({})).toEqual({});
    expect(AccountPatch.safeParse({ access_token: 'not-allowed' }).success).toBe(false);
  });
  it('validates real IANA zones and schedule boundaries', () => {
    expect(Timezone.safeParse('America/New_York').success).toBe(true);
    expect(Timezone.safeParse('Mars/Space').success).toBe(false);
    expect(SlotsInput.safeParse([{ local_time: '23:59', days_mask: 127 }]).success).toBe(true);
    expect(SlotsInput.safeParse([{ local_time: '24:00' }]).success).toBe(false);
    expect(SlotsInput.safeParse([{ local_time: '19:00', days_mask: 0 }]).success).toBe(false);
    expect(SlotsInput.safeParse([{ local_time: '19:00' }, { local_time: '19:00' }]).success).toBe(false);
  });
});
describe('same-origin API client', () => {
  it('sets custom headers and cookie policy on mutations', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    await api('/auth/login', json('POST', { example: 'test' }));
    const [, options] = fetcher.mock.calls[0];
    expect(options.credentials).toBe('same-origin');
    expect(options.cache).toBe('no-store');
    expect(options.headers.get('X-Requested-With')).toBe('fetch');
    expect(options.headers.get('Content-Type')).toBe('application/json');
  });
  it('preserves structured auth failures for the gate', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'STEPUP_REQUIRED', message: 'Xác thực bổ sung' },
    }), { status: 403 })));
    const result = await api<never>('/api/accounts/id').catch((e) => e as RequestError);
    expect(result).toBeInstanceOf(RequestError);
    expect(result.code).toBe('STEPUP_REQUIRED');
  });
  it('reports an unavailable server without rendering its HTML', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>internal data</html>', { status: 502 })));
    const result = await api<never>('/api/me').catch((e) => e as RequestError);
    expect(result.code).toBe('INVALID_RESPONSE');
    expect(result.message.includes('internal data')).toBe(false);
  });
});
