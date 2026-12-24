// When a schedule runs next. The time is kept as a clock time plus a timezone, so "9 AM" stays 9 AM when the clocks change.
const zones = new Map();
export function validTz(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { zone(tz); return true; } catch { return false; }
}
function zone(tz) {
  if (!zones.has(tz)) zones.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
  return zones.get(tz);
}
export const wall = (tz, ms) => Object.fromEntries(zone(tz).formatToParts(new Date(ms)).map((p) => [p.type, Number(p.value)]));
const offset = (tz, ms) => { const p = wall(tz, ms); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000; };
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10); // m counts from 0; overflow rolls on
export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
export const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export function wallToUtc(tz, date, time) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const t = guess - offset(tz, guess);
  return guess - offset(tz, t);
}
// s: { repeat: 'once' | 'days' | 'month', date, days: '135' (0 = Sunday), dom: 1-31, time: 'HH:MM', tz }
export function nextRun(s, after) {
  if (s.repeat === 'once') { const t = wallToUtc(s.tz, s.date, s.time); return t > after ? t : null; }
  const p = wall(s.tz, after);
  if (s.repeat === 'days') {
    for (let i = 0; i <= 8; i++) {
      const date = iso(p.year, p.month - 1, p.day + i);
      if (!s.days.includes(String(new Date(date).getUTCDay()))) continue;
      const t = wallToUtc(s.tz, date, s.time); if (t > after) return t;
    }
    return null;
  }
  for (let i = 0; i <= 2; i++) { // a month without that day uses its last one
    const last = new Date(Date.UTC(p.year, p.month + i, 0)).getUTCDate();
    const t = wallToUtc(s.tz, iso(p.year, p.month - 1 + i, Math.min(s.dom, last)), s.time); if (t > after) return t;
  }
  return null;
}
