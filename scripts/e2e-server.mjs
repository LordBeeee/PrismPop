import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { root } from './setup-dev.mjs';

const folder = join(root, 'out/e2e');
mkdirSync(folder, { recursive: true });
const state = join(folder, `state-${randomUUID()}`);
const secrets = { ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  SESSION_SECRET: randomBytes(32).toString('base64url'), SETUP_TOKEN: randomBytes(32).toString('base64url'), RENDERER_SECRET: randomBytes(32).toString('base64url') };
writeFileSync(join(folder, '.dev.vars'), Object.entries(secrets).map(([k,v]) => `${k}=${JSON.stringify(v)}`).join('\n'), { mode: 0o600 });
writeFileSync(join(folder, 'credentials.json'), JSON.stringify({ setup_token: secrets.SETUP_TOKEN, renderer_secret: secrets.RENDERER_SECRET }), { mode: 0o600 });
writeFileSync(join(folder, 'wrangler.json'), JSON.stringify({
  name: 'prismpop-e2e', main: join(root, 'apps/api/src/index.ts'), compatibility_date: '2026-07-01',
  assets: { directory: join(root, 'apps/web/dist'), binding: 'ASSETS', not_found_handling: 'single-page-application', run_worker_first: true },
  d1_databases: [{ binding: 'DB', database_name: 'prismpop-e2e', database_id: '11111111-1111-1111-1111-111111111111', migrations_dir: join(root, 'apps/api/migrations') }],
  r2_buckets: [{ binding: 'VIDEOS', bucket_name: 'e2e-videos' }],
  queues: {
    producers: [{ binding: 'POST_QUEUE', queue: 'e2e-post' }, { binding: 'STATUS_QUEUE', queue: 'e2e-status' }, { binding: 'MAINTENANCE_QUEUE', queue: 'e2e-maintenance' }],
    consumers: ['e2e-post', 'e2e-status', 'e2e-maintenance'].map((queue) => ({ queue, max_batch_size: 1, max_retries: 5 })),
  },
  vars: { APP_ENV: 'test', PUBLIC_BASE_URL: 'http://localhost:8791', DEFAULT_TZ: 'Asia/Ho_Chi_Minh', TIKTOK_MODE: 'mock' },
}, null, 2));
function run(args, cwd = root) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  if (result.status) process.exit(result.status);
}
run([process.env.npm_execpath || join(root, 'node_modules/npm/bin/npm-cli.js'), 'run', 'build', '--workspace', '@prismpop/web']);
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js');
run([wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state], folder);
const worker = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port',
  '8791', '--persist-to', state, '--test-scheduled', '--show-interactive-dev-session=false'], {
  cwd: folder, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
});
let closing = false;
function stop() {
  if (closing) return; closing = true;
  if (worker.pid) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(worker.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else worker.kill('SIGTERM');
  }
}
process.on('SIGINT', stop); process.on('SIGTERM', stop);
worker.on('exit', (code) => process.exit(code || 0));
