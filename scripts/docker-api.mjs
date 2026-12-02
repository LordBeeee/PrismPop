import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './setup-dev.mjs';

for (const key of ['ENCRYPTION_KEY', 'SESSION_SECRET', 'SETUP_TOKEN']) {
  if (!process.env[key]) throw new Error(`Missing ${key}; run npm run setup:dev before Compose.`);
}
const keys = ['APP_ENV', 'PUBLIC_BASE_URL', 'DEV_WEB_ORIGIN', 'ENCRYPTION_KEY', 'SESSION_SECRET',
  'SETUP_TOKEN', 'OWNER_EMAIL', 'RESEND_API_KEY', 'RESEND_FROM', 'DEFAULT_TZ', 'RENDERER_SECRET',
  'TIKTOK_MODE', 'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_REDIRECT_URI', 'TIKTOK_SCOPES', 'BUFFER_DAYS'];
writeFileSync(join(root, 'apps/api/.dev.vars'), keys.filter((key) => process.env[key])
  .map((key) => `${key}=${JSON.stringify(process.env[key])}`).join('\n') + '\n', { mode: 0o600 });
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js');
const cwd = join(root, 'apps/api');
const migrated = spawnSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB',
  '--local', '--persist-to', '../../.state'], { cwd, stdio: 'inherit' });
if (migrated.status !== 0) process.exit(migrated.status ?? 1);
const worker = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '0.0.0.0', '--port',
  '8787', '--persist-to', '../../.state', '--test-scheduled', '--show-interactive-dev-session=false'],
{ cwd, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => worker.kill(signal));
worker.on('exit', (code) => process.exit(code || 0));
