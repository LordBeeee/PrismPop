import { readFile } from 'node:fs/promises';
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src';
import type { Bindings } from '../src/types';
import { totp } from '../src/lib/totp';

let mf: Miniflare, env: Bindings, now = 1_700_000_010;
const sent: { to: string; code: string }[] = [];
const app = createApp({ now: () => now, sendMail: async (to, code) => { sent.push({ to, code }); } });
const origin = 'http://localhost:8787';
const config = {
  APP_ENV: 'test', PUBLIC_BASE_URL: origin, ENCRYPTION_KEY: btoa('12345678901234567890123456789012'),
  SESSION_SECRET: 'test-session-secret-32-bytes-minimum', SETUP_TOKEN: 'test-setup-token',
  DEFAULT_TZ: 'Asia/Ho_Chi_Minh',
} as const;

async function request(path: string, method = 'GET', value?: unknown, cookie?: string,
  extra: Record<string, string> = {}) {
  const headers = { Origin: origin, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json',
    ...(cookie ? { Cookie: cookie } : {}), ...extra };
  return app.request(origin + path, { method, headers,
    ...(value !== undefined ? { body: JSON.stringify(value) } : {}) }, env);
}
async function setup() {
  const response = await request('/auth/setup', 'POST', { email: 'owner@example.com' }, undefined,
    { 'X-Setup-Token': config.SETUP_TOKEN });
  expect(response.status).toBe(201);
  const result = await response.json() as { access_key: string; otpauth_uri: string };
  return { key: result.access_key, secret: new URL(result.otpauth_uri).searchParams.get('secret')! };
}
async function login(credentials: Awaited<ReturnType<typeof setup>>) {
  const response = await request('/auth/login', 'POST', {
    access_key: credentials.key, code: await totp(credentials.secret, Math.floor(now / 30)),
  });
  expect(response.status).toBe(200);
  return response.headers.get('set-cookie')!.split(';')[0];
}
async function unlock(cookie: string, secret: string) {
  now += 30;
  const response = await request('/auth/stepup', 'POST', {
    method: 'totp', code: await totp(secret, Math.floor(now / 30)),
  }, cookie);
  expect(response.status).toBe(200);
}
beforeAll(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    compatibilityDate: '2026-07-01', d1Databases: { DB: 'p3-test' }, log: new Log(LogLevel.NONE) }));
  const db = await mf.getD1Database('DB');
  const migration = await readFile(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
  for (const sql of migration.split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(sql).run();
  env = { ...config, DB: db as unknown as D1Database };
});
beforeEach(async () => {
  now = 1_700_000_010; sent.length = 0;
  for (const table of ['posts', 'videos', 'jobs', 'stats_snapshots', 'accounts', 'sessions',
    'owner', 'auth_attempts', 'auth_locks', 'audit_log']) await env.DB.prepare(`DELETE FROM ${table}`).run();
});
afterAll(async () => { await mf?.dispose(); });

describe('owner and session security against real D1', () => {
  it('adds security headers to immutable asset binding responses', async () => {
    const response = await app.request(origin + '/', {}, { ...env,
      ASSETS: { fetch: async () => Response.redirect('https://example.com', 302) } as unknown as Fetcher,
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });
  it('initializes once and stores no plaintext key or TOTP secret', async () => {
    expect((await (await request('/auth/status')).json() as { setup_required: boolean }).setup_required).toBe(true);
    const credentials = await setup();
    const owner = JSON.stringify(await env.DB.prepare('SELECT * FROM owner').first());
    expect(owner.includes(credentials.key) || owner.includes(credentials.secret)).toBe(false);
    const repeated = await request('/auth/setup', 'POST', { email: 'owner@example.com' }, undefined,
      { 'X-Setup-Token': config.SETUP_TOKEN });
    expect(repeated.status).toBe(409);
    expect((await (await request('/auth/status')).json() as { setup_required: boolean }).setup_required).toBe(false);
  });
  it('rejects wrong setup credentials and races safely', async () => {
    expect((await request('/auth/setup', 'POST', { email: 'owner@example.com' })).status).toBe(403);
    const replies = await Promise.all([1, 2].map(() => request('/auth/setup', 'POST',
      { email: 'owner@example.com' }, undefined, { 'X-Setup-Token': config.SETUP_TOKEN })));
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
  });
  it('requires session, sets protected cookies and does not grant step-up at login', async () => {
    expect((await request('/api/accounts')).status).toBe(401);
    const credentials = await setup();
    const response = await request('/auth/login', 'POST', { access_key: credentials.key,
      code: await totp(credentials.secret, Math.floor(now / 30)) });
    const header = response.headers.get('set-cookie')!;
    for (const flag of ['__Host-session=', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) expect(header).toContain(flag);
    const cookie = header.split(';')[0];
    const session = JSON.stringify(await env.DB.prepare('SELECT * FROM sessions').first());
    expect(session.includes(cookie.split('=')[1])).toBe(false);
    expect((await request('/api/accounts/not-real', 'GET', undefined, cookie)).status).toBe(403);
    const me = await (await request('/api/me', 'GET', undefined, cookie)).json() as { session: { stepup_until: number } };
    expect(me.session.stepup_until).toBe(0);
  });
  it('checks Origin plus custom header and sends security/cache headers', async () => {
    const c = await setup(), cookie = await login(c);
    const cross = await request('/api/accounts', 'POST', { display_name: 'A' }, cookie, { Origin: 'https://evil.example' });
    expect(cross.status).toBe(403);
    const missing = await request('/api/accounts', 'POST', { display_name: 'A' }, cookie, { 'X-Requested-With': '' });
    expect(missing.status).toBe(403);
    const response = await request('/api/me', 'GET', undefined, cookie);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.has('access-control-allow-origin')).toBe(false);
  });
  it('expires idle and absolute sessions and revokes logout', async () => {
    const c = await setup(), cookie = await login(c);
    now += 12 * 3600;
    expect((await request('/api/me', 'GET', undefined, cookie)).status).toBe(401);
    const cookie2 = await login(c);
    now += 7 * 86400;
    await env.DB.prepare('UPDATE sessions SET last_seen_at=?').bind(now).run();
    expect((await request('/api/me', 'GET', undefined, cookie2)).status).toBe(401);
    const cookie3 = await login(c);
    expect((await request('/auth/logout', 'POST', {}, cookie3)).status).toBe(200);
    expect((await request('/api/me', 'GET', undefined, cookie3)).status).toBe(401);
  });
  it('enforces TOTP single use and the 10-minute step-up boundary', async () => {
    const c = await setup(), cookie = await login(c);
    const reused = await request('/auth/stepup', 'POST', { method: 'totp',
      code: await totp(c.secret, Math.floor(now / 30)) }, cookie);
    expect(reused.status).toBe(401);
    await unlock(cookie, c.secret);
    const created = await request('/api/accounts', 'POST', { display_name: 'A' }, cookie);
    const { id } = await created.json() as { id: string };
    expect((await request(`/api/accounts/${id}`, 'GET', undefined, cookie)).status).toBe(200);
    now += 600;
    expect((await request(`/api/accounts/${id}`, 'GET', undefined, cookie)).status).toBe(403);
  });
  it('binds one-time email codes to sessions and limits owner-wide delivery', async () => {
    const c = await setup(), cookie = await login(c);
    expect((await request('/auth/email-code', 'POST', {}, cookie)).status).toBe(200);
    expect(sent[0].to).toBe('owner@example.com');
    const code = sent[0].code;
    expect(JSON.stringify(await env.DB.prepare('SELECT * FROM email_codes').all()).includes(code)).toBe(false);
    const used = await request('/auth/stepup', 'POST', { method: 'email', code }, cookie);
    expect(used.status).toBe(200);
    expect((await request('/auth/stepup', 'POST', { method: 'email', code }, cookie)).status).toBe(401);
    await request('/auth/email-code', 'POST', {}, cookie);
    await request('/auth/email-code', 'POST', {}, cookie);
    expect((await request('/auth/email-code', 'POST', {}, cookie)).status).toBe(429);
  });
  it('expires email codes without exposing the code', async () => {
    const c = await setup(), cookie = await login(c);
    const response = await request('/auth/email-code', 'POST', {}, cookie);
    expect((await response.text()).includes(sent[0].code)).toBe(false);
    now += 600;
    expect((await request('/auth/stepup', 'POST', { method: 'email', code: sent[0].code }, cookie)).status).toBe(401);
  });
  it('does not accept another session\'s email code and limits step-up guessing', async () => {
    const c = await setup(), cookie = await login(c);
    await request('/auth/email-code', 'POST', {}, cookie);
    const code = sent[0].code;
    now += 30;
    const other = await login(c);
    expect((await request('/auth/stepup', 'POST', { method: 'email', code }, other)).status).toBe(401);
    expect((await request('/auth/stepup', 'POST', { method: 'email', code }, cookie)).status).toBe(200);
    for (let n = 0; n < 4; n++) expect((await request('/auth/stepup', 'POST', { method: 'totp', code: 'invalid' }, other)).status).toBe(401);
    expect((await request('/auth/stepup', 'POST', { method: 'totp', code: 'invalid' }, other)).status).toBe(429);
  });
  it('reports email unavailable without sending or reserving a code', async () => {
    const c = await setup(), cookie = await login(c);
    const noMail = createApp({ now: () => now });
    const response = await noMail.request(origin + '/auth/email-code', { method: 'POST',
      headers: { Origin: origin, 'X-Requested-With': 'fetch', Cookie: cookie } }, env);
    expect(response.status).toBe(503);
    expect(sent.length).toBe(0);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM email_codes').first<{ n: number }>())!.n).toBe(0);
  });
});

describe('rate limiting and protected account data', () => {
  it('locks per IP then globally for 15 minutes', async () => {
    const c = await setup();
    for (const ip of ['192.0.2.1', '192.0.2.2']) {
      for (let n = 0; n < 5; n++) expect((await request('/auth/login', 'POST', {
        access_key: 'wrong', code: '000000' }, undefined, { 'CF-Connecting-IP': ip })).status).toBe(401);
      expect((await request('/auth/login', 'POST', { access_key: 'wrong', code: '000000' },
        undefined, { 'CF-Connecting-IP': ip })).status).toBe(429);
    }
    expect((await request('/auth/login', 'POST', { access_key: c.key,
      code: await totp(c.secret, Math.floor(now / 30)) }, undefined, { 'CF-Connecting-IP': '192.0.2.3' })).status).toBe(429);
    now += 901;
    await login(c);
  });
  it('atomically caps concurrent login attempts', async () => {
    await setup();
    const responses = await Promise.all(Array.from({ length: 15 }, (_, n) => request('/auth/login',
      'POST', { access_key: 'wrong', code: '000000' }, undefined, { 'CF-Connecting-IP': `192.0.2.${n}` })));
    expect(responses.filter((r) => r.status === 401).length).toBeLessThanOrEqual(10);
    expect(responses.some((r) => r.status === 429)).toBe(true);
  });
  it('encrypts passwords, filters all responses, and audits reveal/delete', async () => {
    const c = await setup(), cookie = await login(c), password = 'test-only-password';
    const created = await request('/api/accounts', 'POST', { display_name: 'Rainbow Lab',
      password, tags: ['studio'] }, cookie);
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const stored = JSON.stringify(await env.DB.prepare('SELECT * FROM accounts').all());
    expect(stored.includes(password)).toBe(false);
    for (const [path, method] of [[`/api/accounts/${id}`, 'GET'], [`/api/accounts/${id}`, 'PATCH'],
      [`/api/accounts/${id}`, 'DELETE'], [`/api/accounts/${id}/reveal`, 'POST']] as const) {
      expect((await request(path, method, method === 'GET' ? undefined : {}, cookie)).status).toBe(403);
    }
    const list = await (await request('/api/accounts', 'GET', undefined, cookie)).text();
    expect(list.includes(password) || list.includes('password_enc') || list.includes('access_token')).toBe(false);
    await unlock(cookie, c.secret);
    const detail = await (await request(`/api/accounts/${id}`, 'GET', undefined, cookie)).text();
    expect(detail.includes(password) || detail.includes('password_enc')).toBe(false);
    const reveal = await request(`/api/accounts/${id}/reveal`, 'POST', {}, cookie);
    expect(reveal.headers.get('cache-control')).toBe('no-store');
    expect((await reveal.json() as { password: string }).password === password).toBe(true);
    expect((await request(`/api/accounts/${id}`, 'PATCH', { display_name: 'New name', password: null }, cookie)).status).toBe(200);
    expect((await request(`/api/accounts/${id}`, 'DELETE', {}, cookie)).status).toBe(200);
    const audit = await (await request('/api/audit-log', 'GET', undefined, cookie)).text();
    expect(audit.includes(password)).toBe(false);
    expect(audit).toContain('password_revealed');
    expect(audit).toContain('account_deleted');
  });
  it('validates and atomically replaces slots with a 19:00 default', async () => {
    const c = await setup(), cookie = await login(c);
    const { id } = await (await request('/api/accounts', 'POST', { display_name: 'Slots' }, cookie)).json() as { id: string };
    const get = () => request(`/api/accounts/${id}/slots`, 'GET', undefined, cookie);
    expect((await (await get()).json() as { slots: { local_time: string }[] }).slots[0].local_time).toBe('19:00');
    expect((await request(`/api/accounts/${id}/slots`, 'PUT', [{ local_time: '25:99' }], cookie)).status).toBe(400);
    expect((await request(`/api/accounts/${id}/slots`, 'PUT', [{ local_time: '08:30', days_mask: 31 }], cookie)).status).toBe(200);
    expect((await (await get()).json() as { slots: { local_time: string }[] }).slots[0].local_time).toBe('08:30');
    expect((await request('/api/accounts', 'POST', { display_name: 'Bad', timezone: 'Mars/Space' }, cookie)).status).toBe(400);
    expect((await request('/api/accounts', 'POST', { display_name: 'Bad', auto_post: true }, cookie)).status).toBe(400);
  });
  it('preserves omitted account fields on a partial update', async () => {
    const c = await setup(), cookie = await login(c);
    const { id } = await (await request('/api/accounts', 'POST', { display_name: 'Keep fields',
      timezone: 'UTC', tags: ['original'], caption_template: 'custom {title}' }, cookie)).json() as { id: string };
    await unlock(cookie, c.secret);
    expect((await request(`/api/accounts/${id}`, 'PATCH', { display_name: 'Renamed' }, cookie)).status).toBe(200);
    const account = await env.DB.prepare('SELECT timezone,tags,caption_template FROM accounts WHERE id=?').bind(id).first();
    expect(account).toEqual({ timezone: 'UTC', tags: '["original"]', caption_template: 'custom {title}' });
  });
});
