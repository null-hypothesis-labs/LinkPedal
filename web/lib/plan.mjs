// One request in, one recommended plan out.
import { choose } from './choose.mjs';

const AREA = { south: 47.4, north: 47.85, west: -122.46, east: -122.1 }; // the map we loaded
export const inArea = (p) => p.lat >= AREA.south && p.lat <= AREA.north && p.lon >= AREA.west && p.lon <= AREA.east;
const apartM = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 75000);

const WHY_NONE = {
  outsideServicePeriod: 'We don’t have schedules for that date yet.',
  noStopsInRange: 'No stop is within a 15 minute ride of one end of this trip.',
};

// when: { mode: 'now' | 'depart' | 'arrive', at: epochMs }
export async function plan({ from, to, when }, otp, feedTimes, now = Date.now()) {
  if (!inArea(from) || !inArea(to)) return { problem: 'This planner covers Seattle and nearby cities only. One end of this trip is outside that area.' };
  if (apartM(from, to) < 100) return { problem: 'You’re already there. The start and end are less than 100 yards apart.' };

  const arriveBy = when.mode === 'arrive';
  const at = when.mode === 'now' ? now : when.at;
  const feeds = await feedTimes(now);
  const usable = (o) => (arriveBy ? o.arriveAt <= at : o.leaveAt >= at);
  const search = async (windowMin) => {
    const r = await otp.trips({ from, to, at, arriveBy, windowMin }, feeds, now);
    return { ...r, options: r.options.filter(usable) };
  };
  const [ride, near] = await Promise.all([otp.ride({ from, to, at }), search(60)]);
  const found = near.options.length ? near : await search(300); // late at night the next bus can be hours away

  for (const o of found.options) {
    o.elapsedMin = (arriveBy ? at - o.leaveAt : o.arriveAt - at) / 60000;
    o.idleMin = Math.max(0, o.elapsedMin - o.minutes);
  }
  const whole = ride.option;
  if (whole) {
    whole.leaveAt = arriveBy ? at - whole.minutes * 60000 : at;
    whole.arriveAt = whole.leaveAt + whole.minutes * 60000;
    whole.elapsedMin = whole.minutes;
  }
  const { best, others } = choose(found.options, whole, when.mode === 'now');
  if (!best) return { problem: WHY_NONE[found.errors[0]] ?? 'We couldn’t find a way to make this trip.' };
  return {
    best, others, ride: whole, bestIsRide: best === whole, plannedAt: now,
    note: found.options.length ? null : WHY_NONE[found.errors[0]] ?? 'No bus or train fits this trip in the next 5 hours.',
  };
}
