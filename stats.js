// The numbers behind the "Your stats" page, and the days behind the streaks. The database says how many there were in each quarter of an hour;
// this turns that into days, weeks or months and hours of the day, on the reader's own clock.
import { wall, wallToUtc } from './schedule.js';

export const SLOT = 15 * 60_000; // every timezone is a whole number of these away from UTC
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const plus = (date, days) => iso(Date.parse(date) + days * DAY);
const gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
export const dayOf = (tz, ms) => { const p = wall(tz, ms); return iso(Date.UTC(p.year, p.month - 1, p.day)); };

// "Last 7 days" is today and the six days before it, from midnight.
export const startOf = (tz, days, at) => wallToUtc(tz, plus(dayOf(tz, at), 1 - days), '00:00');

// The newest unbroken run of days. slots: quarters of an hour with something in them, newest first.
export function lastRun(slots, tz) {
  let last = null, first = null, days = 0;
  for (const s of slots) {
    const d = dayOf(tz, s * SLOT); if (d === first) continue;
    if (first && d !== plus(first, -1)) break;
    last = last || d; first = d; days++;
  }
  return last && { days, last };
}

const UNITS = {
  day: { of: (d) => d, next: (d) => plus(d, 1) },
  week: { of: (d) => plus(d, -((new Date(d).getUTCDay() + 6) % 7)), next: (d) => plus(d, 7) }, // from Monday
  month: { of: (d) => `${d.slice(0, 8)}01`, next: (d) => `${plus(d, 32).slice(0, 8)}01` },
};
// rows: [{ slot, c }], oldest first. days = 0 means everything so far.
export function spread(rows, { tz, days, at }) {
  const today = dayOf(tz, at), perDay = new Map(), hours = Array(24).fill(0);
  for (const r of rows) {
    const p = wall(tz, r.slot * SLOT), d = iso(Date.UTC(p.year, p.month - 1, p.day));
    perDay.set(d, (perDay.get(d) || 0) + r.c); hours[p.hour] += r.c;
  }
  const first = days ? plus(today, 1 - days) : [...perDay.keys(), plus(today, -6)].sort()[0]; // at least a week, so it is still a chart
  const long = gap(first, today), unit = long <= 31 ? 'day' : long <= 182 ? 'week' : 'month', { of, next } = UNITS[unit];
  const sums = new Map(); for (const [d, c] of perDay) sums.set(of(d), (sums.get(of(d)) || 0) + c);
  const timeline = []; for (let d = of(first); d <= today; d = next(d)) timeline.push({ date: d, count: sums.get(d) || 0 });
  return { unit, timeline, hours, active_days: perDay.size };
}
