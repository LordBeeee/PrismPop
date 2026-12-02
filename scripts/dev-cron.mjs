// Local Wrangler does not tick cron automatically. Production uses native Cron Triggers.
const base = process.env.API_URL || 'http://127.0.0.1:8787';
let previous = -1;
async function tick() {
  const now = new Date(), minute = Math.floor(now.getTime() / 60000);
  if (minute === previous) return;
  try {
    const crons = ['* * * * *'];
    if (now.getUTCMinutes() === 0 && now.getUTCHours() % 6 === 0) crons.push('0 */6 * * *');
    if (now.getUTCHours() === 0 && now.getUTCMinutes() === 15) crons.push('15 0 * * *');
    if (now.getUTCHours() === 0 && now.getUTCMinutes() === 30) crons.push('30 0 * * *');
    for (const cron of crons) {
      const response = await fetch(`${base}/cdn-cgi/local/scheduled?cron=${encodeURIComponent(cron)}&format=json`);
      if (!response.ok) throw new Error();
    }
    previous = minute;
  } catch { /* API may still be starting; retry next tick. */ }
}
setInterval(() => void tick(), 5000);
void tick();
