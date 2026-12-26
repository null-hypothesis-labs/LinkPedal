// One request in, one recommended plan out.
import { serialize, deserialize } from 'node:v8';
import { choose, worthBoarding, felt, BALANCED, EBIKE, LIME } from './choose.mjs';
import { CITY, LON_M } from './city.mjs';
import { gentler, straighter, easierRides } from './gentle.mjs';
import { alongTrail } from './trail.mjs';
import { bestStops } from './stops.mjs';
import { brokenStations } from './elevators.mjs';
import { addDoors } from './stations.mjs';
import { usefulLimes, minutesOf, LONGEST_WALK } from './walks.mjs';

const AREA = CITY.box;
export const inArea = (p) => p.lat >= AREA.south && p.lat <= AREA.north && p.lon >= AREA.west && p.lon <= AREA.east;
const apartM = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * LON_M);

const WORDS = (list) => list.join(list.length > 2 ? ', ' : ' or ').replace(/, (\w+)$/, ' or $1');
const CLOSE_M = 1600; // about as far as a 20 minute walk
const SHORT_RIDE = 15; // minutes
// Riding or walking there is so quick and flat that nothing you board could save 5 minutes, 100 ft or 15 minutes of riding, so there's no need to look.
// 2 minutes go into boarding alone. A Lime counts only when it turned into a walk, since a bus can also halve the time on one.
export const settled = (o, w) => Boolean(o) && o.minutes <= 7 && (o.climbFt < 100 || w.saveFt === Infinity) && !(w.halves && o.rideMin);
const LONG_RIDE = 90; // minutes. Few would ride longer than this rather than take a train.
const NO_LIME = 'No Lime is close enough to help on this trip.';
const WHY_NONE = {
  outsideServicePeriod: 'We don’t have schedules for that date yet.',
  noStopsInRange: 'No stop we know of is within an easy ride of one end of this trip.',
};

// when: { mode: 'now' | 'depart' | 'arrive', at: epochMs }
// bike: 'bike' | 'ebike' | 'lime'. transit: any of 'train', 'bus', 'boat'; empty means riding only. transfers: the most allowed, or Infinity.
// first: gets the main answer as soon as it's there, while flatter ways and trails are still being looked for. later and over: see gate.mjs.
const AT_DOOR = 90, WALK_M = 80; // metres from the door to a rack that counts as there, and metres walked in a minute
export async function plan({ from, to, when, bike = 'bike', transit = ['train', 'bus', 'boat'], transfers = Infinity }, { otp, feedTimes, streets, racks, elevators, stations, first, later = (work) => work(), over = () => false }, now = Date.now()) {
  if (!inArea(from) || !inArea(to)) return { problem: `This planner covers ${CITY.name} and nearby cities only. One end of this trip is outside that area.` };
  if (apartM(from, to) < 100) return { problem: 'You’re already there. The start and end are less than 100 yards apart.' };

  const asked = [from, to], door = to; // the place itself, not the closest street a bike can reach
  [from, to] = [from, to].map(streets.toStreet);

  const arriveBy = when.mode === 'arrive';
  const at = when.mode === 'now' ? now : when.at;
  // Your own bike ends at the street by a rack. The street closest to the middle of a big building can be a foot path behind it.
  const spots = bike === 'lime' ? [] : racks?.(door) ?? [], byDoor = spots.filter((r) => r.metres <= AT_DOOR);
  if (byDoor.length) {
    const ends = await Promise.all(byDoor.map(async (rack) => {
      const end = streets.toStreet(rack), { option } = apartM(end, rack) > AT_DOOR ? { option: null } : await otp.ride({ from, to: end, at, bike }).catch(() => ({ option: null }));
      return option && { rack, end, minutes: option.minutes + (apartM(end, rack) + rack.metres) / WALK_M };
    }));
    const [best] = ends.filter(Boolean).sort((a, b) => a.minutes - b.minutes);
    if (best) { to = best.end; spots.sort((a, b) => (b === best.rack) - (a === best.rack)); }
  }
  const [feeds, broken] = await Promise.all([feedTimes(now), elevators?.(now) ?? []]);
  // With a Lime, long walks aren't offered.
  const usable = (o) => (bike !== 'lime' || o.legs.every((l) => l.kind !== 'walk' || l.minutes <= LONGEST_WALK)) && (arriveBy ? o.arriveAt <= at : o.leaveAt >= at);
  const search = async (windowMin, rideMin) => {
    if (!transit.length) return { options: [], errors: [] };
    const r = await otp.trips({ from, to, at, arriveBy, windowMin, rideMin, bike, transit, transfers }, feeds, now);
    return { ...r, options: r.options.filter(usable) };
  };
  const weights = { bike: BALANCED, ebike: EBIKE, lime: LIME }[bike];
  // Riding all the way comes first: it's quick to work out, and on a close trip it can settle the answer.
  const straight = (o) => o && straighter(o, { from, to, at, bike }, { otp, streets }).catch((e) => { console.error('Couldn’t look for a straighter ride:', e.message); return o; });
  // The direct ride, a less steep one and one along a trail. Your own bike's direct ride never came out straighter on 40 trips, so that isn't looked for.
  const ways = async (ride) => {
    const eased = bike === 'bike' ? gentler(ride, { from, to, at }, { otp, streets }).then(async (r) => ({ ...r, gentle: await straight(r.gentle) })) : straight(ride).then((o) => ({ ride: o, gentle: null }));
    const [first, way] = await Promise.all([eased, settled(ride, weights) ? { ride, trail: null }
      : alongTrail(ride, eased.then((r) => r.gentle, () => null), { from, to, at, bike }, { otp, streets }).catch((e) => { console.error('Couldn’t look for trails:', e.message); return { ride, trail: null }; })]);
    return { ...first, ride: way.ride !== ride && way.ride.minutes < first.ride.minutes ? way.ride : first.ride, trail: way.trail };
  };
  const look = async () => {
    let { option: ride } = await otp.ride({ from, to, at, bike });
    const limeless = !ride;
    if (bike === 'lime') {
      if (ride) [ride] = await usefulLimes([ride], { from, to, at }, otp);
      else if (apartM(from, to) < CLOSE_M) { // no Lime around, but close enough to walk
        const walk = await otp.walk({ from, to, at });
        if (walk && minutesOf(walk) <= LONGEST_WALK) ride = otp.sumUp(walk);
      }
    }
    // A motor makes light of a steep block, so only a plain bike gets a second way around it.
    const more = ride && bike !== 'lime' ? later(() => ways(ride)) : null;
    more?.catch(() => {}); // looked at below
    return [{ ride, gentle: null, limeless, more }, settled(ride, weights) ? { options: [], errors: [] } : await search(60, 15)];
  };
  let [direct, near] = await look();
  // The closest path can be one that leads nowhere, like a trail that isn't joined to a street on the map. Then the place as it was given may still work.
  if (!direct.ride && !near.options.length) {
    const street = [from, to];
    [from, to] = asked;
    const again = await look();
    if (again[0].ride || again[1].options.length) [direct, near] = again;
    else [from, to] = street;
  }
  const close = direct.ride?.minutes <= SHORT_RIDE; // a bus an hour from now is no help on a ride this short
  let found = near.options.length || !transit.length || close ? near : await search(300, 30); // a longer ride to the stop, or a long wait at night
  // Still nothing, and no fair ride all the way either, as across San Francisco Bay: then a long ride to the station beats no answer.
  if (!found.options.length && transit.length && bike !== 'lime' && !(direct.ride?.minutes <= LONG_RIDE)) {
    const far = await search(120, CITY.longestReach);
    if (far.options.length) found = far;
  }

  const clock = (o) => {
    o.elapsedMin = (arriveBy ? at - o.leaveAt : o.arriveAt - at) / 60000;
    o.idleMin = Math.max(0, o.elapsedMin - o.minutes);
    return o;
  };
  // Several searches find the same trip. Keep one of each, or a trip we replace below could come back.
  // The same bus with a Lime at the end and with a walk at the end are two trips.
  const same = (o) => o.legs.map((l) => l.id ?? `${l.lime ?? l.kind} ${l.minutes.toFixed(1)}`).join();
  const once = (list) => [...new Map(list.map((o) => [same(o), clock(o)])).values()];
  const copy = (o) => ({ ...o, legs: o.legs.map((l) => ({ ...l })) }); // the answer below can be worked out twice from the same finds
  // What was found is packed away until then. With a hundred trips waiting for their other ways, it took most of the memory.
  const packed = serialize(found.options), any = found.options.length > 0, why = WHY_NONE[found.errors[0]];
  near = found = null;
  const answer = async (ridden, easier) => {
    const [whole, gentle, trail] = [ridden.ride, ridden.gentle, ridden.trail].map((o) => (o ? copy(o) : null));
    let options = once(deserialize(packed));
    if (bike === 'lime') {
      options = once((await usefulLimes(options, { from, to, at }, otp)).filter(usable));
      // A bus with a walk at each end has to be quicker, door to door, than walking all the way.
      const onFoot = apartM(from, to) < 3000 && options.some((o) => !o.rideMin) ? await otp.walk({ from, to, at }) : null;
      if (onFoot) options = options.filter((o) => o.rideMin || o.minutes < minutesOf(onFoot));
    }
    for (const o of [whole, gentle, trail]) {
      if (!o) continue;
      o.leaveAt = arriveBy ? at - o.minutes * 60000 : at;
      o.arriveAt = o.leaveAt + o.minutes * 60000;
      o.elapsedMin = o.minutes;
    }
    const pick = () => choose(options, whole, when.mode === 'now', weights);
    let { best, others } = pick();
    // No trip is shown before its stops are compared with the others on the same bus or train. A better stop can change the pick, so pick again.
    // A closer stop on the same bus often means boarding earlier. If the trip gets there no later, that isn't held against it.
    const earnsItsPlace = (o, instead) => {
      if (clock(o).elapsedMin <= instead.elapsedMin) o.doorMin = Math.min(o.minutes, instead.doorMin ?? instead.minutes);
      return usable(o) && worthBoarding(o, whole, weights);
    };
    const checked = new Set([whole, null]);
    for (let round = 0; round < 10; round++) {
      const fresh = [best, ...others].filter((o) => !checked.has(o));
      if (!fresh.length) break;
      await Promise.all(fresh.map(async (o) => {
        const better = await bestStops(o, { from, to, at, bike, weights, usable: earnsItsPlace }, { otp, feeds, now }).catch((e) => { console.error('Couldn’t compare the stops:', e.message); return o; });
        checked.add(better);
        if (better !== o) options = options.filter((x) => x === o || same(x) !== same(better)).map((x) => (x === o ? clock(better) : x)); // it may have been found already
      }));
      ({ best, others } = pick());
    }
    if (bike === 'bike' && easier) {
      [best, ...others] = await Promise.all([best, ...others].map(async (o) => (!o || o === whole ? o
        : clock(await easierRides(o, { at, usable }, { otp, streets }).catch((e) => { console.error('Couldn’t look for easier streets:', e.message); return o; })))));
    }
    for (const o of [best, ...others]) if (o?.nextAbout) o.next ??= o.nextAbout;
    if (!best && bike === 'lime') return { problem: NO_LIME };
    if (!best) return { problem: why ?? 'We couldn’t find a way to make this trip.' };
    for (const o of [best, ...others, whole, gentle, trail]) if (o) o.effort = felt(o, weights); // the page lists the ways from best to worst
    // Grade every block of the rides we show: bike lane, quiet street, busy road, paved or not.
    for (const o of new Set([best, ...others, whole, gentle, trail].filter(Boolean))) {
      for (const l of o.legs) if (l.kind === 'bike') l.streets = streets.describe(l.points).runs;
    }
    const kept = [best, ...others, whole, gentle, trail].filter(Boolean);
    if (bike !== 'lime') for (const o of kept) o.elevators = brokenStations(o, broken, now); // a Lime is left outside
    if (stations) for (const o of new Set(kept)) addDoors(o, stations);
    const lime = bike !== 'lime' ? null : !kept.some((o) => o.legs.some((l) => l.lime)) ? (whole && !ridden.limeless ? 'Walking is about as quick as a Lime here.' : NO_LIME) : when.mode === 'now' ? null : 'Limes move around. This uses where they are now.';
    return {
      best, others, ride: whole, gentle, trail, bestIsRide: best === whole, plannedAt: now, racks: spots,
      note: lime ?? (!transit.length ? null : settled(whole, weights) ? null : any || close ? (best === whole && !others.length ? `No ${WORDS(transit)} helps on this trip.` : null) : why ?? `No ${WORDS(transit)} fits this trip in the next 5 hours${transfers ? '' : ' without a transfer'}.`),
    };
  };
  let early = null, sent = false;
  if (direct.more) {
    let done = false;
    direct.more.then(() => { done = true; }, () => { done = true; });
    if (first) {
      early = await answer(direct, false);
      if (!done && !early.problem) { sent = true; first({ ...early, more: true }); }
    }
  }
  // When there's no time left for the rest, the main answer stands.
  const ridden = direct.more ? await direct.more.catch((e) => { if (!early) throw e; return direct; }) : direct;
  if (early && over()) return early;
  const full = await (sent ? later(() => answer(ridden, true)) : answer(ridden, true)); // a rider with nothing to look at yet doesn't wait for the others
  return early && over() ? early : full;
}

// The hill a train or bus carries you over: what riding between those two stops would climb.
export async function skippedHill({ from, to, bike }, { otp, streets }, now = Date.now()) {
  if (!inArea(from) || !inArea(to)) return { hill: [], miles: 0, climbFt: 0 };
  const { option } = await otp.ride({ from: streets.toStreet(from), to: streets.toStreet(to), at: now, bike });
  const ride = option?.legs.find((l) => l.kind === 'bike');
  return ride ? { hill: ride.hill, miles: ride.miles, climbFt: ride.climbFt } : { hill: [], miles: 0, climbFt: 0 };
}
