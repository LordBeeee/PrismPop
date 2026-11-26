import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const python = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const [command, ...extra] = process.argv.slice(2);
let executable, args;
if (existsSync(python)) {
  executable = python;
  if (command === 'test') args = ['-m', 'pytest', 'apps/renderer/tests', '-q', ...extra];
  else if (command === 'lint') args = ['-m', 'ruff', 'check', 'apps/renderer', ...extra];
  else if (['contact-sheet', 'validate'].includes(command)) args = ['-m', 'renderer.cli', command, ...extra];
  else args = ['-m', 'renderer.cli', command, '--out', `out/${command === 'bench' ? 'bench' : 'p2'}.mp4`, '--preview-png', ...extra];
} else {
  executable = 'docker';
  if (command === 'test') args = ['compose', 'run', '--rm', 'renderer-test', 'python', '-m', 'pytest', '-q', ...extra];
  else if (command === 'lint') args = ['compose', 'run', '--rm', 'renderer-test', 'ruff', 'check', '.', ...extra];
  else if (command === 'contact-sheet') args = ['compose', 'run', '--rm', 'renderer', command, '--out', '/data/contact-sheet.png', ...extra];
  else if (command === 'validate') args = ['compose', 'run', '--rm', 'renderer', command, '--out', '/data/p2-validation.json', ...extra];
  else args = ['compose', 'run', '--rm', 'renderer', command, '--out', `/data/${command === 'bench' ? 'bench' : 'p2'}.mp4`, '--preview-png', ...extra];
}
const result = spawnSync(executable, args, {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, PYTHONPATH: [join(root, 'apps/renderer'), process.env.PYTHONPATH].filter(Boolean).join(delimiter) },
});
if (result.error) console.error(`Cannot start ${executable}: ${result.error.message}. See README.md for setup.`);
process.exit(result.status ?? 1);
