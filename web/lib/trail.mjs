// A ride along a named trail, such as the Burke-Gilman, next to the direct one: a few minutes longer, but mostly away from cars.
// No setting makes the engine leave the short way for a trail, so we send it through the trails near the ride and see what comes back.
import { LON_M } from './city.mjs';
import { goneOver } from './gentle.mjs';

const MORE = 0.5; // miles more on paths than the direct ride has, or it isn't worth a line
const SHARE = 0.12; // and how much more of the ride is on paths, so it isn't just a longer ride
const TRAILS = 3, SPOTS = 6; // how many trails to try, and through how many spots on each at first
const A_MINUTE = 240, STREETS = 1.15; // metres ridden in a minute, and how much longer the streets are than a straight line
const CLOSER = 3; // when none of those is worth it, how many of the best to look around

const apart = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * LON_M);

// The trails a ride could take without going more metres than this, as the crow flies: the ones with most of their length in reach first, each with its spots in order.
export function trailsInReach(trails, { from, to }, reach) {
  return trails.map(({ name, spots }) => ({ name, spots: spots.map(([lat, lon]) => ({ lat, lon })).filter((p) => apart(from, p) + apart(p, to) <= reach) }))
    .filter((t) => t.spots.length > 1).sort((a, b) => b.spots.length - a.spots.length).slice(0, TRAILS)
    .map(({ name, spots }) => ({ name, spots: spots.sort((a, b) => apart(from, a) - apart(a, to) - apart(from, b) + apart(b, to)) })); // from the start's end of the trail to the finish's
}

// Gives back { ride, trail }: trail is null when none is worth a line, and takes the ride's place when it is no longer and no higher.
export async function alongTrail(ride, gentle, { from, to, at, bike }, { otp, streets }) {
  const leg = (o) => o?.legs.length === 1 && o.legs[0].kind === 'bike' ? o.legs[0] : null;
  if (!leg(ride)) return { ride, trail: null };
  const on = (o, kind) => ((o.milesOn ??= streets.describe(leg(o).points).runs.reduce((sum, r) => ({ ...sum, [r.kind]: (sum[r.kind] ?? 0) + r.miles }), {}))[kind] ?? 0);
  const miles = leg(ride).miles;
  if (miles - on(ride, 'path') < MORE) return { ride, trail: null };
  const twice = goneOver(leg(ride).points), most = Math.max(6, ride.minutes * 0.3);
  const fair = (o) => leg(o) && o.minutes <= ride.minutes + most && o.climbFt <= ride.climbFt * 1.1 + 30 && goneOver(leg(o).points) <= twice + 20
    && on(o, 'path') >= on(ride, 'path') + MORE && on(o, 'path') / leg(o).miles >= Math.max(0.5, on(ride, 'path') / miles + SHARE) && on(o, 'busy') <= on(ride, 'busy') + 0.1;
  const cost = (o) => o.minutes + on(o, 'busy') * 3 - on(o, 'path') * 2;
  // How far a ride is from being worth it, in minutes or so.
  const short = (o) => Math.max(0, o.minutes - ride.minutes - most) + Math.max(0, o.climbFt - ride.climbFt * 1.1 - 30) / 20
    + 10 * (Math.max(0, on(ride, 'path') + MORE - on(o, 'path')) + Math.max(0, on(o, 'busy') - on(ride, 'busy') - 0.1));
  const near = trailsInReach(streets.trails(), { from, to }, (miles * 1609 + most * A_MINUTE) / STREETS), tried = new Set();
  const through = (spots) => Promise.all(spots.filter(({ t, i }) => near[t].spots[i] && !tried.has(`${t} ${i}`) && tried.add(`${t} ${i}`)).map(async ({ t, i }) => {
    const o = await otp.rideVia({ stops: [from, streets.toStreet(near[t].spots[i]), to], at, bike }).catch(() => null);
    return leg(o) && { t, i, o: { ...o, trail: near[t].name } };
  })).then((all) => all.filter(Boolean));
  const gap = ({ spots }) => Math.max(1, (spots.length - 1) / (SPOTS - 1));
  let rides = await through(near.flatMap((trail, t) => Array.from({ length: SPOTS }, (_, n) => ({ t, i: Math.round(n * gap(trail)) }))));
  for (let part = 3; part <= 6 && !rides.some(({ o }) => fair(o)); part += 3) {
    const best = [...rides].sort((a, b) => short(a.o) - short(b.o)).slice(0, CLOSER);
    const more = await through(best.flatMap(({ t, i }) => { const by = Math.max(1, Math.round(gap(near[t]) / part)); return [{ t, i: i - by }, { t, i: i + by }]; }));
    if (!more.length) break;
    rides = [...rides, ...more];
  }
  const best = rides.map(({ o }) => o).filter(fair).sort((a, b) => cost(a) - cost(b))[0];
  gentle = await gentle; // still being looked for while this was
  if (!best || (leg(gentle) && on(gentle, 'path') > on(best, 'path') - MORE)) return { ride, trail: null };
  if (best.minutes <= ride.minutes + 0.5 && best.climbFt <= ride.climbFt + 5) return { ride: best, trail: null };
  return { ride, trail: best };
}
