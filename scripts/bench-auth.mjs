import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from 'miniflare';
import { root } from './setup-dev.mjs';
import { workerProfiler } from './worker-profiler.mjs';

async function cpuMicroseconds() {
  if (process.platform === 'win32') {
    const command = `$children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${process.pid}" | Where-Object { $_.Name -eq 'workerd.exe' }); if ($children.Count -ne 1) { throw 'Expected one benchmark workerd child' }; (Get-Process -Id $children[0].ProcessId).TotalProcessorTime.Ticks`;
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true });
    if (result.status !== 0 || !/^\d+$/.test(result.stdout.trim())) throw new Error('Unable to read benchmark workerd CPU counter.');
    const node = process.cpuUsage();
    return Number(result.stdout.trim()) / 10 + node.user + node.system;
  }
  const stat = await readFile('/sys/fs/cgroup/cpu.stat', 'utf8');
  const value = stat.match(/^usage_usec (\d+)$/m)?.[1];
  if (!value) throw new Error('Benchmark requires a dedicated Linux cgroup v2 container.');
  return Number(value);
}
const folder = join(root, 'out/bench-auth');
await mkdir(folder, { recursive: true });
const entry = join(folder, 'worker.mjs');
await build({ entryPoints: [join(root, 'apps/api/test/cpu-worker.ts')], outfile: entry,
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
const mf = new Miniflare(convertV4MiniflareOptions({ name: 'auth-benchmark', inspectorPort: 0,
  modules: true, scriptPath: entry,
  compatibilityDate: '2026-07-01', log: new Log(LogLevel.NONE), d1Databases: { DB: 'cpu-bench' },
  bindings: { APP_ENV: 'test', PUBLIC_BASE_URL: 'http://benchmark.local',
    ENCRYPTION_KEY: randomBytes(32).toString('base64'), SESSION_SECRET: randomBytes(32).toString('base64url'),
    SETUP_TOKEN: randomBytes(32).toString('base64url') },
}));
try {
  const db = await mf.getD1Database('DB');
  const sql = await readFile(join(root, 'apps/api/migrations/0001_initial.sql'), 'utf8');
  for (const statement of sql.split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(statement).run();
  if (!(await mf.dispatchFetch('http://benchmark.local/init')).ok) throw new Error('Benchmark setup failed.');
  const profiler = await workerProfiler(mf, 'auth-benchmark');
  const results = [];
  try {
  for (const kind of ['crypto', 'login', 'stepup']) {
    // Warm the route once; measured operations still include request construction and D1 CPU.
    const warm = await mf.dispatchFetch(`http://benchmark.local/run?kind=${kind}&count=1`);
    if (!warm.ok) throw new Error('Benchmark warmup failed.');
    await warm.arrayBuffer();
    const before = await cpuMicroseconds(), started = performance.now();
    await profiler.start();
    const response = await mf.dispatchFetch(`http://benchmark.local/run?kind=${kind}&count=200`);
    if (!response.ok) throw new Error('Benchmark request failed.');
    await response.arrayBuffer();
    const sampled = await profiler.stop();
    const cpu = (await cpuMicroseconds()) - before;
    await writeFile(join(folder, `${kind}.cpuprofile`), JSON.stringify(sampled.profile));
    results.push({ kind, count: 200, total_process_cpu_ms: cpu / 1000,
      mean_process_cpu_ms: cpu / 1000 / 200, sampled_worker_cpu_ms: sampled.active_ms,
      mean_worker_cpu_ms: sampled.active_ms / 200, idle_ms: sampled.idle_ms,
      samples: sampled.samples, wall_ms: performance.now() - started });
  }
  } finally { profiler.close(); }
  const report = { method: 'V8 CPU profiler attached only to the app Worker isolate; excludes idle and separate D1 isolate samples',
    sampling_interval_us: 100, process_counter_method: process.platform === 'win32'
    ? 'Windows process CPU counters: Node harness plus its dedicated workerd child, including D1'
    : 'Dedicated cgroup v2 CPU counter delta, including Node client, workerd, crypto and D1',
    warmup_operations_per_kind: 1, results,
    below_10ms_mean: results.every((r) => r.mean_worker_cpu_ms < 10) };
  await writeFile(join(root, 'docs/p3-cpu-benchmark.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (!report.below_10ms_mean) process.exitCode = 1;
} finally { await mf.dispose(); }
