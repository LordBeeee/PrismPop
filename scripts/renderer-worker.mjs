import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDev, root } from './setup-dev.mjs';
const config = ensureDev();
const python = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
if (!existsSync(python)) throw new Error('Thiếu .venv Python. Dùng docker compose up renderer-worker hoặc cài dependencies renderer trước.');
const worker = spawn(python, ['-m', 'renderer.worker'], { cwd: join(root, 'apps/renderer'), stdio: 'inherit', env: {
  ...process.env, RENDERER_SECRET: config.RENDERER_SECRET, API_URL: process.env.API_URL || 'http://127.0.0.1:8787', RENDERER_DATA: join(root, 'out/worker-cache'),
} });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (process.platform === 'win32' && worker.pid) spawnSync('taskkill', ['/PID', String(worker.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else worker.kill(signal);
});
worker.on('exit', (code) => process.exit(code || 0));
