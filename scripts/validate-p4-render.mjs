// Isolated local integration: real Python/P2 render -> HTTP upload -> R2 -> mock publish.
import { build } from 'esbuild';
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from 'miniflare';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { root } from './setup-dev.mjs';
const built = await build({ entryPoints: [join(root, 'apps/api/test/pipeline-worker.ts')], bundle: true, write: false, format: 'esm', target: 'es2022', platform: 'browser' });
const secret = randomBytes(32).toString('base64url'), now = Math.floor(Date.now() / 1000);
const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: built.outputFiles[0].text, compatibilityDate: '2026-07-01', d1Databases: { DB: 'p4-render' }, r2Buckets: ['VIDEOS'],
  bindings: { APP_ENV: 'test', PUBLIC_BASE_URL: 'http://localhost:8787', TIKTOK_MODE: 'mock', RENDERER_SECRET: secret, ENCRYPTION_KEY: randomBytes(32).toString('base64'), SESSION_SECRET: randomBytes(32).toString('base64url') }, log: new Log(LogLevel.ERROR) }));
let child;
try {
  const db = await mf.getD1Database('DB');
  for (const file of ['0001_initial.sql', '0002_pipeline.sql', '0003_maintenance_cursor.sql']) for (const sql of (await readFile(join(root, 'apps/api/migrations', file), 'utf8')).split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(sql).run();
  await mf.dispatchFetch('http://localhost/__test/reset', { method: 'POST', body: JSON.stringify({ now }) });
  await db.prepare(`INSERT INTO accounts(id,display_name,status,connection_mode,auto_post,consent_at,created_at,updated_at,timezone) VALUES('render','Renderer smoke','connected','mock',1,?,?,?,'UTC')`).bind(now, now, now).run();
  await db.prepare("INSERT INTO time_slots(account_id,local_time) VALUES('render','19:00')").run();
  await db.prepare(`INSERT INTO jobs(id,account_id,map_kind,seed,params_json,created_at,updated_at) VALUES('p4-native-render','render','auto',42,?, ?,?)`).bind(JSON.stringify({ map_kinds: ['windmill'] }), now, now).run();
  const url = (await mf.ready).origin;
  const python = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  child = spawn(python, ['-m', 'renderer.worker'], { cwd: join(root, 'apps/renderer'), stdio: 'inherit', env: { ...process.env, API_URL: url, RENDERER_SECRET: secret, RENDERER_ONCE: '1', RENDERER_DATA: join(root, 'out/p4-smoke-cache') } });
  const code = await new Promise((resolve, reject) => { const timer = setTimeout(() => { child.kill(); reject(new Error('Renderer exceeded 5 minutes')); }, 300000); child.on('error', reject); child.on('exit', (value) => { clearTimeout(timer); resolve(value); }); });
  if (code !== 0) throw new Error('Renderer worker failed');
  const video = await db.prepare('SELECT * FROM videos').first();
  if (!video) throw new Error('Renderer produced no committed video');
  const object = await (await mf.getR2Bucket('VIDEOS')).get(video.r2_key);
  if (!object) throw new Error('Uploaded R2 object missing');
  await mkdir(join(root, 'out'), { recursive: true });
  await writeFile(join(root, 'out/p4-render.mp4'), new Uint8Array(await object.arrayBuffer()));
  await writeFile(join(root, 'out/p4-render.json'), video.sim_params_json);
  const post = await db.prepare('SELECT * FROM posts').first();
  for (const [action, at] of [['dispatch', post.scheduled_at], ['drain', post.scheduled_at], ['drain', post.scheduled_at + 30]]) {
    const r = await mf.dispatchFetch(`http://localhost/__test/${action}`, { method: 'POST', body: JSON.stringify({ now: at }) }); if (!r.ok) throw new Error(await r.text());
  }
  const published = await db.prepare('SELECT status,privacy_level FROM posts').first();
  if (published.status !== 'published') throw new Error('Mock publication did not complete');
  const report = { ok: true, map: video.map_id, duration_ms: video.duration_ms, size_bytes: video.size_bytes, ring_limit: video.ring_limit, ...published };
  await writeFile(join(root, 'docs/p4-render-validation.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally { if (child && child.exitCode === null) child.kill(); await mf.dispose(); }
