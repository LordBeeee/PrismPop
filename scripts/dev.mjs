import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { ensureDev, root } from './setup-dev.mjs';

ensureDev();
const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js');
const vite = join(root, 'node_modules/vite/bin/vite.js');
function run(args, cwd = root) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  if (result.status !== 0) process.exit(result.status || 1);
}
if (!existsSync(join(root, 'apps/web/dist/index.html'))) run([process.env.npm_execpath, 'run', 'build', '--workspace', '@prismpop/web']);
run([wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', '../../.state'], join(root, 'apps/api'));
const children = [
  spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', '8787',
    '--persist-to', '../../.state', '--test-scheduled', '--show-interactive-dev-session=false'], {
    cwd: join(root, 'apps/api'), stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  }),
  spawn(process.execPath, [vite, '--host', 'localhost', '--port', '5173'], {
    cwd: join(root, 'apps/web'), stdio: 'inherit', env: process.env,
  }),
  spawn(process.execPath, [join(root, 'scripts/dev-cron.mjs')], { cwd: root, stdio: 'inherit', env: process.env }),
];
let closing = false;
function stop(code = 0) {
  if (closing) return;
  closing = true;
  for (const child of children) if (child.pid && child.exitCode === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGTERM');
  }
  process.exit(code);
}
process.on('SIGINT', () => stop()); process.on('SIGTERM', () => stop());
for (const child of children) { child.on('error', () => stop(1)); child.on('exit', (code) => stop(code || 0)); }
