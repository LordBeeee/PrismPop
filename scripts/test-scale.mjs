import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const requireFromApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
const vitest = join(dirname(requireFromApi.resolve('vitest/package.json')), 'vitest.mjs');
const cwd = fileURLToPath(new URL('../apps/api', import.meta.url));
const result = spawnSync(process.execPath, [vitest, 'run', 'test/pipeline.test.ts', '-t', 'publishes the mock scale workload'], {
  cwd, stdio: 'inherit', env: { ...process.env, PRISMPOP_SCALE_TEST: '1000' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
