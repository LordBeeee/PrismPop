import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from 'miniflare';
import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import { encrypt, keyedHash } from '../src/lib/crypto';
import { localDay, nextSlot, wallTimes } from '../src/pipeline/schedule';
import { collectStats, statsDay } from '../src/pipeline/stats';
import { scheduledHandler } from '../src/pipeline/worker';
import type { Bindings } from '../src/types';
let mf: Miniflare, db: D1Database, bucket: R2Bucket;
let now = 1800000000;
const secret = 'test-renderer-secret-at-least-32-bytes', sessionSecret = 'session-secret-test-at-least-32-bytes';
const rawCookie = 'A'.repeat(43), origin = 'http://localhost:8787';
let cookieId: string, fixture: Buffer;
async function request(path: string, value?: unknown, renderer = false, method?: string, headers: Record<string, string> = {}, binary?: Buffer) {
  return mf.dispatchFetch(origin + path, { method: method || (value === undefined ? 'GET' : 'POST'), headers: {
    Origin: origin, 'X-Requested-With': 'fetch', Cookie: `__Host-session=${rawCookie}`,
    ...(renderer ? { 'X-Renderer-Secret': secret } : {}), 'Content-Type': 'application/json', ...headers,
  }, ...(binary ? { body: binary } : value !== undefined ? { body: JSON.stringify(value) } : {}) });
}
async function control(action: string, data: unknown = {}) { const r = await request('/__test/' + action, data); if (!r.ok) throw new Error(await r.text()); return await r.json() as Record<string, number>; }
async function sql(query: string, ...args: unknown[]) { return db.prepare(query).bind(...args).run(); }
async function account(id = 'a', approval = 'auto') {
  await sql(`INSERT INTO accounts(id,display_name,timezone,status,connection_mode,auto_post,approval_mode,consent_at,created_at,updated_at,access_expires_at) VALUES(?,?,'UTC','connected','mock',1,?,?,?, ?,?)`, id, id, approval, now, now, now, now + 86400);
  await sql("INSERT INTO time_slots(account_id,local_time) VALUES(?,'19:00')", id);
}
async function uploadJob(id: string) {
  const claimed = await request('/internal/jobs/claim', { worker_id: 'test' }, true);
  expect(claimed.status, await claimed.clone().text()).toBe(200);
  const { job } = await claimed.json() as { job: { id: string; map_id: string; lease: string } };
  expect(job).not.toBeNull();
  const metadata = { schema_version: 2, map_id: job.map_id, effective_seed: 42, ring_limit: 1200, duration_ms: 30000, explode_ms: 28000, size_bytes: fixture.length, sim_params_json: {}, map: { id: job.map_id }, title: id };
  const response = await request(`/internal/jobs/${job.id}/video`, undefined, true, 'PUT', {
    'X-Job-Lease': job.lease, 'Content-Type': 'video/mp4', 'Content-Length': `${fixture.length}`, 'X-Video-Metadata': Buffer.from(JSON.stringify(metadata)).toString('base64'),
  }, fixture);
  expect(response.status, await response.clone().text()).toBe(201);
  return { job, metadata, ...(await response.json() as { video_id: string }) };
}
beforeAll(async () => {
  const result = await build({ entryPoints: [fileURLToPath(new URL('./pipeline-worker.ts', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: result.outputFiles[0].text, compatibilityDate: '2026-07-01', d1Databases: { DB: 'p4' }, r2Buckets: ['VIDEOS'],
    bindings: { APP_ENV: 'test', PUBLIC_BASE_URL: origin, TIKTOK_MODE: 'mock', RENDERER_SECRET: secret, ENCRYPTION_KEY: btoa('12345678901234567890123456789012'), SESSION_SECRET: sessionSecret }, log: new Log(LogLevel.NONE) }));
  db = await mf.getD1Database('DB') as unknown as D1Database;
  bucket = await mf.getR2Bucket('VIDEOS') as unknown as R2Bucket;
  for (const name of ['0001_initial.sql', '0002_pipeline.sql', '0003_maintenance_cursor.sql', '0004_tiktok.sql', '0005_stats.sql']) {
    const migration = await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8');
    for (const s of migration.split(';').map((s) => s.trim()).filter(Boolean)) await sql(s);
  }
  cookieId = await keyedHash(rawCookie, sessionSecret);
  fixture = await readFile(new URL('../../../tests/fixtures/pipeline.mp4', import.meta.url));
}, 60000);
beforeEach(async () => {
  now = 1800000000;
  for (const table of ['pipeline_state', 'mock_faults', 'mock_publications', 'outbox', 'pipeline_alerts', 'stats_snapshots', 'posts', 'videos', 'jobs', 'accounts', 'sessions', 'renderer_maps']) await sql(`DELETE FROM ${table}`);
  const listed = await bucket.list(); if (listed.objects.length) await bucket.delete(listed.objects.map((o) => o.key));
  await sql('INSERT INTO sessions VALUES(?,?,?,?,?)', cookieId, now, now, now + 7 * 86400, now + 3600);
  await control('reset', { now });
  const r = await request('/internal/maps', [{ id: 'windmill', kind: 'windmill', name: 'Windmill' }, { id: 'pinball', kind: 'pinball', name: 'Pinball' }], true);
  expect(r.status).toBe(200);
});
afterAll(async () => { await mf?.dispose(); });

it('alerts on a missing production backup and clears the alert after upload', async () => {
  const env = { DB: db, VIDEOS: bucket, APP_ENV: 'production', TIKTOK_MODE: 'mock' } as Bindings;
  await scheduledHandler('30 0 * * *', env, now);
  const alert = () => db.prepare("SELECT code FROM pipeline_alerts WHERE id='BACKUP_MISSING:global'").first();
  expect(await alert()).toEqual({ code: 'BACKUP_MISSING' });
  const yesterday = new Date((now - 86400) * 1000).toISOString().slice(0, 10);
  await bucket.put(`backups/${yesterday}/d1.sql.gz.enc`, 'backup fixture');
  await scheduledHandler('30 0 * * *', env, now);
  expect(await alert()).toBeNull();
});

it('collects once per UTC day for 100 mock accounts and serves scoped JSON and CSV', async () => {
  await sql(`INSERT INTO accounts(id,display_name,status,connection_mode,created_at,updated_at)
    SELECT value,value,'connected','mock',?,? FROM json_each(?)`, now, now,
  JSON.stringify(Array.from({ length: 100 }, (_, index) => `stats-${index}`)));
  const id = 'stats-0';
  await sql("INSERT INTO jobs(id,account_id,map_kind,seed,params_json,created_at,updated_at) VALUES('stats-job',?,'windmill',1,'{}',?,?)", id, now, now);
  await sql(`INSERT INTO videos(id,job_id,account_id,map_id,effective_seed,ring_limit,duration_ms,size_bytes,title,sim_params_json,created_at)
    VALUES('stats-video','stats-job',?,'windmill',1,1200,30000,100,?,'{}',?)`, id, '=SUM(1,2)', now);
  await sql(`INSERT INTO posts(id,video_id,account_id,scheduled_at,status,publish_id,published_at,created_at,updated_at)
    VALUES('stats-post','stats-video',?,?,'published','mock:stats-post',?,?,?)`, id, now, now, now, now);
  const path = `/api/accounts/${id}/stats`;
  expect((await request(path + '?days=31')).status).toBe(400);
  expect((await request(path)).status).toBe(200);
  const cron = '15 0 * * *';
  await control('scheduled', { cron });
  const measured = await control('drain');
  expect(measured).toMatchObject({ sends: 100, deliveries: 100, acks: 100, retries: 0 });
  expect(measured.writes).toBeLessThan(10000);
  await control('scheduled', { cron });
  const at = Math.floor(now / 86400) * 86400;
  await control('message', { message: { kind: 'stats', id, version: 0, at } });
  expect((await control('drain')).deliveries).toBe(100);
  expect((await db.prepare('SELECT COUNT(*) AS n FROM stats_snapshots').first<{ n: number }>())?.n).toBe(101);
  expect(await (await request(path)).json()).toMatchObject({
    source: 'mock', status: 'ready', daily: [{ taken_at: at, video_count: 1, followers: null }],
    videos: [{ tiktok_video_id: 'mock:stats-post', views: 0 }],
  });
  const csv = await request(path + '.csv?days=1');
  expect(csv.headers.get('content-type')).toContain('text/csv');
  expect(await csv.text()).toContain(`"'=SUM(1,2)"`);
  expect(await (await request('/api/accounts/stats-1/stats')).json()).toMatchObject({ videos: [] });
  expect((await request(path, undefined, false, 'GET', { Cookie: '' })).status).toBe(401);
});

it('reads Display API totals and recent public videos with a millisecond cursor', async () => {
  const key = btoa('12345678901234567890123456789012');
  const token = await encrypt('test-access', key, 'account:display:access');
  await sql(`INSERT INTO accounts(id,display_name,status,connection_mode,tiktok_open_id,scopes,
    access_token_enc,access_iv,access_expires_at,created_at,updated_at)
    VALUES('display','Display','connected','sandbox','creator','user.info.stats,video.list',?,?,?,?,?)`,
  token.enc, token.iv, now + 3600, now, now);
  const env = {
    DB: db, TIKTOK_MODE: 'sandbox', ENCRYPTION_KEY: key, TIKTOK_CLIENT_KEY: 'test-key',
    TIKTOK_CLIENT_SECRET: 'test-secret', PUBLIC_BASE_URL: 'https://studio.example',
    TIKTOK_REDIRECT_URI: 'https://studio.example/oauth/tiktok/callback',
  } as Bindings;
  const cursor = (now - 86400) * 1000;
  const requests: unknown[] = [];
  const http: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer test-access' });
    const error = { code: 'ok' };
    if (url.pathname === '/v2/user/info/') return Response.json({
      error, data: { user: { open_id: 'creator', display_name: 'Creator',
        follower_count: 17, following_count: 2, likes_count: 80, video_count: 8 } },
    });
    expect(url.pathname).toBe('/v2/video/list/');
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    const recent = body.cursor === undefined;
    return Response.json({ error, data: {
      videos: [{ id: recent ? '123' : '456', title: 'Sample', create_time: recent ? now - 86400 : now - 15 * 86400,
        duration: 30, share_url: 'https://www.tiktok.com/', view_count: 12, like_count: 3, comment_count: 1, share_count: 2 }],
      cursor: recent ? cursor : (now - 15 * 86400) * 1000, has_more: true,
    } });
  };
  await collectStats(env, { kind: 'stats', id: 'display', version: 0, at: statsDay(now) }, now, http);
  expect(requests).toEqual([{ max_count: 20 }, { max_count: 20, cursor }]);
  const snapshots = await db.prepare('SELECT source,tiktok_video_id,followers,views,videos_truncated FROM stats_snapshots ORDER BY id').all();
  expect(snapshots.results).toEqual([
    { source: 'sandbox', tiktok_video_id: null, followers: 17, views: null, videos_truncated: 0 },
    { source: 'sandbox', tiktok_video_id: '123', followers: null, views: 12, videos_truncated: 0 },
  ]);
});

describe('P4 pipeline', () => {
  it('resolves DST gaps, repeated hours, Monday masks and daily caps', () => {
    expect(wallTimes('2026-03-08', '02:30', 'America/New_York')).toEqual([]);
    expect(wallTimes('2026-11-01', '01:30', 'America/New_York')).toHaveLength(2);
    const monday = Date.parse('2026-11-23T00:00:00Z') / 1000;
    const slot = nextSlot(monday, 0, 'UTC', [{ local_time: '19:00', days_mask: 1, enabled: 1 }], 1, []);
    expect(localDay(slot!, 'UTC')).toBe('2026-11-23');
    expect(nextSlot(monday, slot!, 'UTC', [{ local_time: '19:00', days_mask: 1, enabled: 1 }], 1, [{ scheduled_at: slot! }])).toBe(slot! + 7 * 86400);
  });
  it('streams a leased upload, serves ranges and makes completion idempotent', async () => {
    await account();
    expect((await request('/jobs', {})).status).toBe(404);
    const jobs = await request('/api/jobs', { account_ids: ['a'] }); expect(jobs.status).toBe(201);
    const item = await uploadJob('first');
    const again = await request(`/internal/jobs/${item.job.id}/video`, undefined, true, 'PUT', { 'X-Job-Lease': item.job.lease, 'Content-Type': 'video/mp4', 'Content-Length': `${fixture.length}`, 'X-Video-Metadata': Buffer.from(JSON.stringify(item.metadata)).toString('base64') }, fixture);
    expect(again.status).toBe(200);
    const range = await request(`/api/videos/${item.video_id}/content`, undefined, false, 'GET', { Range: 'bytes=0-15' });
    expect(range.status).toBe(206); expect(Buffer.from(await range.arrayBuffer())).toEqual(fixture.subarray(0, 16));
    expect((await request(`/api/videos/${item.video_id}/content`, undefined, false, 'GET', { Range: 'bytes=999999999-' })).status).toBe(416);
    expect((await request('/internal/jobs/claim', { worker_id: 'bad' })).status).toBe(401);
  });
  it('fences expired leases and does not repeat a map across concurrent claims', async () => {
    await account(); await request('/api/jobs', { account_ids: ['a'], count: 2 });
    const responses = await Promise.all([request('/internal/jobs/claim', { worker_id: 'one' }, true), request('/internal/jobs/claim', { worker_id: 'two' }, true)]);
    const [a, b] = await Promise.all(responses.map(async (r) => (await r.json() as { job: { id: string; lease: string; map_id: string } }).job));
    expect(a.map_id).not.toBe(b.map_id);
    now += 901; await control('dispatch', { now });
    expect((await request(`/internal/jobs/${a.id}/heartbeat`, {}, true, 'POST', { 'X-Job-Lease': a.lease })).status).toBe(409);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status='pending'").first<{ n: number }>())!.n).toBe(2);
  });
  it('holds manual batches, survives an outbox send failure, and ignores duplicate publish messages', async () => {
    await account('a', 'manual_batch'); await request('/api/jobs', { account_ids: ['a'] }); await uploadJob('manual');
    const p = await db.prepare('SELECT * FROM posts').first<{ id: string; status: string }>(); expect(p!.status).toBe('awaiting_approval');
    now += 86400; await control('dispatch', { now }); expect((await control('drain')).deliveries).toBe(0);
    // Renew only the test session, not application time or production authentication.
    await sql('UPDATE sessions SET last_seen_at=?,stepup_until=?', now, now + 600);
    expect((await request('/api/posts/approve', { ids: [p!.id] })).status).toBe(200);
    await control('drain');
    const scheduled = await db.prepare('SELECT scheduled_at,version FROM posts').first<{ scheduled_at: number; version: number }>(); now = scheduled!.scheduled_at;
    await control('fail-send'); await control('dispatch', { now }); expect((await control('metrics')).pending).toBe(0);
    now += 61; await control('dispatch', { now }); await control('drain');
    await control('message', { message: { kind: 'publish', id: p!.id, version: scheduled!.version } });
    now += 30; await control('drain', { now });
    expect((await db.prepare('SELECT status FROM posts').first<{ status: string }>())!.status).toBe('published');
    expect((await db.prepare('SELECT SUM(init_count) AS n FROM mock_publications').first<{ n: number }>())!.n).toBe(1);
  });
  it('publishes the mock scale workload with injected errors and removes files after three days', async () => {
    const accounts = process.env.PRISMPOP_SCALE_TEST === '1000' ? 1000 : 100;
    const ids = Array.from({ length: accounts }, (_, i) => `account-${i}`);
    for (const id of ids) await account(id);
    for (let offset = 0; offset < ids.length; offset += 100) {
      const response = await request('/api/jobs', { account_ids: ids.slice(offset, offset + 100) });
      expect(response.status).toBe(201);
    }
    for (const id of ids) await uploadJob(id);
    await sql("INSERT INTO mock_faults VALUES('rate','account-0','init','429',1,60)");
    await sql("INSERT INTO mock_faults VALUES('server','account-1','upload','5xx',1,NULL)");
    await sql("INSERT INTO mock_faults VALUES('token','account-2','init','access_token_invalid',1,NULL)");
    await sql("UPDATE accounts SET access_expires_at=0 WHERE id='account-3'");
    const due = await db.prepare('SELECT MAX(scheduled_at) AS n FROM posts').first<{ n: number }>(); now = due!.n;
    for (let offset = 0; offset < accounts; offset += 50) {
      await control('dispatch', { now }); await control('drain');
    }
    for (let i = 0; i < 8; i++) { now += 60; await control('drain', { now }); }
    const count = await db.prepare("SELECT COUNT(*) AS n FROM posts WHERE status='published'").first<{ n: number }>(); expect(count!.n).toBe(accounts);
    expect((await db.prepare('SELECT SUM(init_count) AS n FROM mock_publications').first<{ n: number }>())!.n).toBe(accounts);
    const stored = await bucket.list({ limit: 1000 });
    expect(stored.objects).toHaveLength(accounts);
    expect(stored.truncated).toBe(false);
    const measured = await control('metrics');
    if (accounts === 100) expect(measured.writes).toBeLessThan(20000);
    const last = await db.prepare('SELECT MAX(delete_after) AS n FROM posts').first<{ n: number }>(); now = last!.n + 1;
    for (let offset = 0; offset < accounts; offset += 20) await control('cleanup', { now });
    expect((await bucket.list()).objects).toHaveLength(0);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM videos WHERE status='archived' AND sim_params_json IS NOT NULL").first<{ n: number }>())!.n).toBe(accounts);
    const report = { accounts, published: count!.n, fixture: '30s 1080x1920 H.264/AAC black test video, reused; this is not a renderer throughput benchmark', measured, queue_operations: measured.sends + measured.deliveries + measured.acks + measured.retries, cleanup: `${accounts} objects removed after simulated 3 days; simulation metadata retained`, scope: 'Local D1/R2 through workerd; deterministic queue transport and test-only clock; excludes owner/account provisioning and real TikTok' };
    await mkdir(new URL('../../../docs/', import.meta.url), { recursive: true });
    await writeFile(new URL(accounts === 1000 ? '../../../docs/p8-validation.json' : '../../../docs/p4-validation.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  }, 360000);
  it.each([
    ['scope_not_authorized', 'needs_reconnect'], ['access_token_invalid', 'needs_reconnect'],
    ['spam_risk_user_banned_from_posting', 'paused'], ['unaudited_client_can_only_post_to_private_accounts', 'connected'],
    ['url_ownership_unverified', 'connected'], ['other_4xx', 'connected'], ['file_format_check_failed', 'connected'],
  ])('stops on %s and applies the account action', async (code, state) => {
    await account(); await request('/api/jobs', { account_ids: ['a'] }); await uploadJob('error');
    await sql('INSERT INTO mock_faults VALUES(?,?,?,?,?,NULL)', 'fault', 'a', 'init', code, 2);
    if (code === 'access_token_invalid') await sql("INSERT INTO mock_faults VALUES('refresh','a','refresh','refresh_failed',1,NULL)");
    const p = await db.prepare('SELECT scheduled_at FROM posts').first<{ scheduled_at: number }>(); now = p!.scheduled_at;
    await control('dispatch', { now }); await control('drain');
    expect((await db.prepare('SELECT status FROM posts').first<{ status: string }>())!.status).toBe('failed');
    expect((await db.prepare('SELECT status FROM accounts').first<{ status: string }>())!.status).toBe(state);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM pipeline_alerts').first<{ n: number }>())!.n).toBeGreaterThan(0);
    if (code === 'file_format_check_failed') expect((await db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE replacement_for IS NOT NULL').first<{ n: number }>())!.n).toBe(1);
  });
  it('bounds transient retries and reschedules provider daily limits', async () => {
    await account(); await request('/api/jobs', { account_ids: ['a'] }); await uploadJob('retry');
    await sql("INSERT INTO mock_faults VALUES('rate','a','init','429',20,60)");
    now = (await db.prepare('SELECT scheduled_at FROM posts').first<{ scheduled_at: number }>())!.scheduled_at;
    await control('dispatch', { now });
    for (let i = 0; i < 7; i++) { await control('drain', { now }); now += 61; }
    const failed = await db.prepare('SELECT attempts,status FROM posts').first<{ attempts: number; status: string }>();
    expect(failed).toEqual({ attempts: 6, status: 'failed' });
    await sql("DELETE FROM mock_faults"); await sql("UPDATE posts SET status='queued',attempts=0");
    await sql("INSERT INTO mock_faults VALUES('daily','a','init','reached_active_user_cap',1,NULL)");
    const p = await db.prepare('SELECT id,version FROM posts').first<{ id: string; version: number }>();
    await control('message', { now, message: { kind: 'publish', id: p!.id, version: p!.version } });
    const delayed = await db.prepare('SELECT status,scheduled_at FROM posts').first<{ status: string; scheduled_at: number }>();
    expect(delayed!.status).toBe('scheduled'); expect(delayed!.scheduled_at).toBeGreaterThan(now);
  });
  it('fills a two-video buffer atomically and enforces the daily 200-job cap', async () => {
    await account();
    await Promise.all([control('message', { message: { kind: 'fill', id: 'a' } }), control('message', { message: { kind: 'fill', id: 'a' } })]);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM jobs').first<{ n: number }>())!.n).toBe(2);
    await sql("UPDATE jobs SET status='done'");
    await sql(`INSERT INTO jobs(id,account_id,map_kind,seed,params_json,status,created_at,updated_at) SELECT 'cap-'||key,'a','auto',1,'{}','done',?,? FROM json_each(?)`, now, now, JSON.stringify(Array(197).fill(0)));
    await control('message', { message: { kind: 'fill', id: 'a' } });
    expect((await db.prepare('SELECT COUNT(*) AS n FROM jobs').first<{ n: number }>())!.n).toBe(200);
    await control('message', { message: { kind: 'fill', id: 'a' } });
    expect((await db.prepare('SELECT COUNT(*) AS n FROM jobs').first<{ n: number }>())!.n).toBe(200);
  });
  it('reschedules a missed post once and leaves it missed on a second outage', async () => {
    await account(); await request('/api/jobs', { account_ids: ['a'] }); await uploadJob('missed');
    now = (await db.prepare('SELECT scheduled_at FROM posts').first<{ scheduled_at: number }>())!.scheduled_at + 1801;
    await control('dispatch', { now }); await control('drain');
    const p = await db.prepare('SELECT status,scheduled_at,missed_reschedules FROM posts').first<{ status: string; scheduled_at: number; missed_reschedules: number }>();
    expect(p!.status).toBe('scheduled'); expect(p!.missed_reschedules).toBe(1);
    now = p!.scheduled_at + 1801; await control('dispatch', { now }); await control('drain');
    expect((await db.prepare('SELECT status FROM posts').first<{ status: string }>())!.status).toBe('missed');
  });
  it('sweeps abandoned upload objects without deleting referenced video objects', async () => {
    now = Math.floor(Date.now() / 1000) + 8 * 86400;
    await control('metrics', { now });
    await sql('UPDATE sessions SET last_seen_at=?,expires_at=?,stepup_until=?', now, now + 86400, now + 600);
    await account(); await request('/api/jobs', { account_ids: ['a'] }); await uploadJob('retained');
    await bucket.put('videos/abandoned.mp4', fixture); await bucket.put('other/keep.mp4', fixture);
    // R2 object timestamps use host time; the test clock is deliberately over seven days later.
    await control('scheduled');
    expect(await bucket.head('videos/abandoned.mp4')).toBeNull();
    expect(await bucket.head('other/keep.mp4')).not.toBeNull();
    expect((await bucket.list({ prefix: 'videos/' })).objects).toHaveLength(1);
  });
});
