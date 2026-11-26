export type Slot = { local_time: string; days_mask: number; enabled: number | boolean };
export function localDay(at: number, zone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at * 1000));
}
// Resolve wall time using surrounding UTC offsets. Gaps are skipped; overlaps have two candidates.
export function wallTimes(day: string, time: string, zone: string): number[] {
  const nominal = Date.parse(`${day}T${time}:00Z`);
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const offsets = new Set([-86400000, 0, 86400000].map((delta) => {
    const utc = nominal + delta;
    return Date.parse(fmt.format(new Date(utc)).replace(' ', 'T') + 'Z') - utc;
  }));
  return [...offsets].map((offset) => (nominal - offset) / 1000)
    .filter((at) => fmt.format(new Date(at * 1000)).slice(0, 16) === `${day} ${time}`).sort((a, b) => a - b);
}
export function nextSlot(now: number, latest: number, zone: string, slots: Slot[], cap: number,
  occupied: { scheduled_at: number; published_at?: number | null }[]): number | null {
  const after = Math.max(now + 600, latest + 1);
  const start = Date.parse(localDay(after, zone) + 'T00:00:00Z');
  const counts = new Map<string, number>();
  for (const p of occupied) { const day = localDay(p.published_at || p.scheduled_at, zone); counts.set(day, (counts.get(day) || 0) + 1); }
  for (let i = 0; i < 14; i++) {
    const date = new Date(start + i * 86400000), day = date.toISOString().slice(0, 10);
    if ((counts.get(day) || 0) >= cap) continue;
    const mask = 1 << ((date.getUTCDay() + 6) % 7);
    const candidates = slots.filter((s) => s.enabled && (s.days_mask & mask)).flatMap((s) => wallTimes(day, s.local_time, zone)).filter((at) => at >= after);
    if (candidates.length) return Math.min(...candidates);
  }
  return null;
}
