export async function workerProfiler(mf, name) {
  const inspector = new URL(await mf.getInspectorURL());
  inspector.protocol = 'http:';
  const targets = await (await fetch(new URL('/json', inspector))).json();
  const target = targets.find((entry) => entry.id === `core:user:${name}`);
  if (!target) throw new Error('Benchmark Worker isolate not found.');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(String(data));
    const entry = pending.get(reply.id);
    if (!entry) return;
    pending.delete(reply.id); clearTimeout(entry.timer);
    if (reply.error) entry.reject(new Error(`Profiler protocol: ${reply.error.code}`));
    else entry.resolve(reply.result);
  });
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const sequence = ++id;
      const timer = setTimeout(() => { pending.delete(sequence); reject(new Error('Profiler timeout')); }, 10000);
      pending.set(sequence, { resolve, reject, timer });
      socket.send(JSON.stringify({ id: sequence, method, params }));
    });
  }
  await call('Profiler.enable');
  await call('Profiler.setSamplingInterval', { interval: 100 });
  return {
    start: () => call('Profiler.start'),
    async stop() {
      const { profile } = await call('Profiler.stop');
      const names = new Map(profile.nodes.map((node) => [node.id, node.callFrame.functionName]));
      let active = 0, idle = 0;
      for (let index = 0; index < profile.samples.length; index++) {
        const name = names.get(profile.samples[index]);
        const delta = profile.timeDeltas[index] || 0;
        if (name === '(idle)' || name === '(root)') idle += delta;
        else active += delta;
      }
      return { profile, active_ms: active / 1000, idle_ms: idle / 1000,
        samples: profile.samples.length };
    },
    close: () => socket.close(),
  };
}
