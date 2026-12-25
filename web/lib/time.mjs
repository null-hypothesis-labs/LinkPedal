import { CITY } from '../public/city.js';

// The city's own clock time, whatever time zone the server or phone is in.
const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: CITY.timeZone, hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});
function offset(ms) {
  const p = Object.fromEntries(parts.formatToParts(ms).map((x) => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
// "2026-12-28T08:00" in the city, as epoch milliseconds. null if it isn't a date.
export function fromCity(text) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(text)) return null;
  const asUtc = Date.parse(`${text}:00Z`);
  if (Number.isNaN(asUtc)) return null;
  return asUtc - offset(asUtc - offset(asUtc));
}

export const minuteOfDay = (ms) => Math.floor(((ms + offset(ms)) / 60000) % 1440);
