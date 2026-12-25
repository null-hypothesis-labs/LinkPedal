// One request in, one recommended plan out.
import { choose, BALANCED, EBIKE } from './choose.mjs';

const AREA = { south: 47.4, north: 47.85, west: -122.46, east: -122.1 }; // the map we loaded
export const inArea = (p) => p.lat >= AREA.south && p.lat <= AREA.north && p.lon >= AREA.west && p.lon <= AREA.east;
const apartM = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 75000);

const WORDS = (list) => list.join(list.length > 2 ? ', ' : ' or ').replace(/, (\w+)$/, ' or $1');
const NO_LIME = 'No Lime is close enough to help on this trip.';
const WHY_NONE = {
  outsideServicePeriod: 'We don’t have schedules for that date yet.',
  noStopsInRange: 'No stop we know of is within a 30 minute ride of one end of this trip.',
};

// when: { mode: 'now' | 'depart' | 'arrive', at: epochMs }
// bike: 'bike' | 'ebike' | 'lime'. transit: any of 'train', 'bus', 'boat'; empty means riding only. transfers: the most allowed, 0 to 2.
export async function plan({ from, to, when, bike = 'bike', transit = ['train', 'bus', 'boat'], transfers = 1 }, { otp, feedTimes, streets }, now = Date.now()) {
  if (!inArea(from) || !inArea(to)) return { problem: 'This planner covers Seattle and nearby cities only. One end of this trip is outside that area.' };
  if (apartM(from, to) < 100) return { problem: 'You’re already there. The start and end are less than 100 yards apart.' };

  [from, to] = [from, to].map(streets.toStreet);

  const arriveBy = when.mode === 'arrive';
  const at = when.mode === 'now' ? now : when.at;
  const feeds = await feedTimes(now);
  const usable = (o) => (bike !== 'lime' || o.legs.every((l) => l.kind !== 'walk' || l.minutes <= 20)) && (arriveBy ? o.arriveAt <= at : o.leaveAt >= at);
  const search = async (windowMin, rideMin) => {
    if (!transit.length) return { options: [], errors: [] };
    // Allowed two transfers, the engine can leave out a near-equal trip with one, so ask for those too.
    const limits = transfers === 2 ? [2, 1] : [transfers];
    const all = await Promise.all(limits.map((n) => otp.trips({ from, to, at, arriveBy, windowMin, rideMin, bike, transit, transfers: n }, feeds, now)));
    return { ...all[0], options: all.flatMap((r) => r.options).filter(usable) };
  };
  const [ride, near] = await Promise.all([otp.ride({ from, to, at, bike }), search(60, 15)]);
  const found = near.options.length || !transit.length ? near : await search(300, 30); // a longer ride to the stop, or a long wait at night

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
  const { best, others } = choose(found.options, whole, when.mode === 'now', bike === 'bike' ? BALANCED : EBIKE);
  if (!best && bike === 'lime') return { problem: NO_LIME };
  if (!best) return { problem: WHY_NONE[found.errors[0]] ?? 'We couldn’t find a way to make this trip.' };
  // Grade every block of the rides we show: bike lane, quiet street, busy road, paved or not.
  for (const o of new Set([best, ...others, whole].filter(Boolean))) {
    for (const l of o.legs) if (l.kind === 'bike') l.streets = streets.describe(l.points).runs;
  }
  const kept = [best, ...others, whole].filter(Boolean);
  const lime = bike !== 'lime' ? null : !kept.some((o) => o.legs.some((l) => l.lime)) ? NO_LIME : when.mode === 'now' ? null : 'Limes move around. This uses where they are now.';
  return {
    best, others, ride: whole, bestIsRide: best === whole, plannedAt: now,
    note: lime ?? (!transit.length ? null : found.options.length ? (best === whole && !others.length ? `No ${WORDS(transit)} helps on this trip.` : null) : WHY_NONE[found.errors[0]] ?? `No ${WORDS(transit)} fits this trip in the next 5 hours${transfers ? '' : ' without a transfer'}.`),
  };
}

// The hill a train or bus carries you over: what riding between those two stops would climb.
export async function skippedHill({ from, to, bike }, { otp, streets }, now = Date.now()) {
  if (!inArea(from) || !inArea(to)) return { hill: [], miles: 0, climbFt: 0 };
  const { option } = await otp.ride({ from: streets.toStreet(from), to: streets.toStreet(to), at: now, bike });
  const ride = option?.legs.find((l) => l.kind === 'bike');
  return ride ? { hill: ride.hill, miles: ride.miles, climbFt: ride.climbFt } : { hill: [], miles: 0, climbFt: 0 };
}
