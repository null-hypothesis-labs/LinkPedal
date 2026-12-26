// A second bike route that is easier on the legs: less climbing, or without a sudden steep hill, for a few minutes more.
// With one setting the engine misses flatter ways that take no longer, and it weighs the feet climbed, not how steep they are,
// so it sends a rider up a 17% block to save a minute. So we ask it for other ways: with other settings, through streets
// to each side of the steep part, and through spots to each side of the whole ride.
import { LON_M } from './city.mjs';

const STEEP = 0.07; // counted as steep
const WALL = 8; // percent over 300 ft: from here on a rider is offered another way
const ASIDE = [250, 600, 1200]; // metres to each side of the steep part
const CLOSE = [120, 250]; // the same for a short ride to or from a stop
const QUICKEST = 'time:1,slope:0,safety:0';
const OTHER_WAYS = [QUICKEST, 'time:0,slope:1,safety:0', 'time:0,slope:0,safety:1'];
// Picked on 98 Seattle rides: these find nearly all that 24 settings did.
const FLATTER = [...OTHER_WAYS, 'time:0.4,slope:0.4,safety:0.2', 'time:0.4,slope:0.3,safety:0.3', 'time:0.2,slope:0.8,safety:0', 'time:0,slope:0.2,safety:0.8', 'time:0,slope:0.8,safety:0.2'];
const LEVEL = 'time:0,slope:0.7,safety:0.3';
const HILLY = 60, LOWER = [50, 0.85]; // feet: a ride with less climbing has no other way looked for, and how much less another must have: feet, and share
const ALONG = [0.2, 0.4, 0.6, 0.8], OUT = [0.15, 0.3]; // spots beside the whole ride: how far along, and how far out, in shares of its length
const STEP = 15, SPAN = 6; // the slope is measured over 6 steps of 15 metres, about 300 ft

// profile: [{distance, elevation}] in metres. top: the steepest 300 ft in percent. feet: the climb on steep ground. parts: where it is, hardest first.
export function steepness(profile) {
  const p = (profile ?? []).filter((x) => x.elevation !== null), heights = [];
  if (p.length < 2) return { top: 0, feet: 0, parts: [] };
  for (let d = p[0].distance, j = 0; d <= p.at(-1).distance; d += STEP) {
    while (j < p.length - 2 && p[j + 1].distance < d) j++;
    const [a, b] = [p[j], p[j + 1]], share = b.distance > a.distance ? (d - a.distance) / (b.distance - a.distance) : 1;
    heights.push(a.elevation + (b.elevation - a.elevation) * Math.max(0, Math.min(1, share)));
  }
  let top = 0, feet = 0;
  const parts = [];
  for (let i = 0; i + SPAN < heights.length; i++) {
    const slope = (heights[i + SPAN] - heights[i]) / (SPAN * STEP), middle = (i + SPAN / 2) * STEP;
    top = Math.max(top, slope * 100);
    if (slope < STEEP) continue;
    feet += slope * STEP * 3.281;
    const last = parts.at(-1);
    if (last && middle - last.to <= 60) { last.to = middle; last.weight += slope; } else parts.push({ from: middle, to: middle, weight: slope });
  }
  return { top, feet, parts: parts.sort((a, b) => b.weight - a.weight) };
}

const apart = (a, b) => Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * LON_M);

// Metres of a line that go over ground it has covered already. A way through a street to the side can go in and straight back out.
export function goneOver(points) {
  const seen = new Map();
  let far = 0, twice = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]], length = apart(a, b);
    for (let s = 0; s < length; s += 10, far += 10) {
      const cell = [0, 1].map((k) => Math.round(((a[k] + ((b[k] - a[k]) * s) / length) * (k ? LON_M : 111320)) / 12)).join();
      if (!seen.has(cell)) seen.set(cell, far); else if (far - seen.get(cell) > 60) twice += 10;
    }
  }
  return twice;
}

// The spots to each side of the ride's hardest steep parts.
function aside(ride, short) {
  const spots = [];
  for (const part of ride.steep.parts.slice(0, short ? 1 : 2)) {
    let far = 0, i = 1;
    while (i < ride.points.length - 1 && (far += apart(ride.points[i - 1], ride.points[i])) < (part.from + part.to) / 2) i++;
    const here = ride.points[i], before = ride.points[Math.max(0, i - 4)], after = ride.points[Math.min(ride.points.length - 1, i + 3)];
    const [x, y] = [(after[1] - before[1]) * LON_M, (after[0] - before[0]) * 111320], length = Math.hypot(x, y) || 1;
    for (const metres of short ? CLOSE : ASIDE) for (const side of [metres, -metres]) spots.push({ lat: here[0] + (side * x) / length / 111320, lon: here[1] - (side * y) / length / LON_M });
  }
  return spots;
}

// Spots to each side of the straight line from start to end, for a ride with hills all along.
function beside(from, to) {
  const x = (to.lon - from.lon) * LON_M, y = (to.lat - from.lat) * 111320;
  return ALONG.flatMap((t) => OUT.flatMap((out) => [out, -out].map((side) => ({ lat: from.lat + (y * t + x * side) / 111320, lon: from.lon + (x * t - y * side) / LON_M }))));
}

// ride: riding all the way. Gives back { ride, gentle }: gentle is null when no other way is worth a line, or 'steep' or 'climb' for what it has less of,
// and the ride itself is swapped when another way is hardly longer, no higher, no steeper and no busier.
// most: the most minutes it may add. short: a ride to or from a stop. It gets fewer tries, so a trip with several stays quick to plan.
export async function gentler(ride, { from, to, at, most = Math.max(6, ride.minutes * 0.3), short = false }, { otp, streets }) {
  const leg = (o) => o?.legs.length === 1 && o.legs[0].kind === 'bike' ? o.legs[0] : null;
  const wall = leg(ride)?.steep?.top >= WALL;
  if (!leg(ride)?.steep || !(wall || (!short && ride.climbFt >= HILLY))) return { ride, gentle: null };
  const seen = new Map(); // many settings find the same ride, so each is measured once
  const measure = (o) => {
    const { points } = leg(o), key = points.join();
    if (!seen.has(key)) seen.set(key, { twice: goneOver(points), busy: streets.describe(points).runs.reduce((n, r) => n + (r.kind === 'busy' ? r.miles : 0), 0) });
    return seen.get(key);
  };
  const busy = (o) => measure(o).busy;
  const cost = (o) => o.minutes + o.climbFt * 0.05 + leg(o).steep.feet * 0.08 + Math.max(0, leg(o).steep.top - 6) * 0.8 + busy(o) * 2;
  const { twice } = measure(ride), latest = ride.minutes + most;
  const fair = (o) => leg(o) && o.minutes <= latest && o.climbFt <= ride.climbFt * 1.1 + 30
    && busy(o) <= busy(ride) + 0.3 && measure(o).twice <= twice + 20;
  const via = async (spots, way) => (await Promise.all(spots.map((spot) => otp.rideVia({ stops: [from, streets.toStreet(spot), to], at, way }).catch(() => null)))).filter(fair);
  const through = (o) => via(aside(leg(o), short));

  // Asked for on its own, the engine can pick another street for a short ride than it did inside the trip.
  const found = (await Promise.all([wall ? through(ride) : [], ...(short ? [undefined, ...OTHER_WAYS] : FLATTER).map((way) => otp.rideVia({ stops: [from, to], at, way }).catch(() => null).then((o) => (fair(o) ? [o] : [])))])).flat();
  const lead = [ride, ...found].sort((a, b) => cost(a) - cost(b))[0];
  if (!short && lead !== ride && leg(lead).steep.top >= WALL) found.push(...await through(lead)); // one wall gone, another left

  const easiest = (list) => list.sort((a, b) => cost(a) - cost(b))[0];
  // Another way that is as quick and as calm but easier is simply the better ride.
  const better = (o, than) => o.minutes <= than.minutes + 0.5 && o.climbFt <= than.climbFt && busy(o) <= busy(than) + 0.05 && leg(o).steep.top <= leg(than).steep.top + 0.5 && cost(o) <= cost(than) - 1;
  const swap = () => { const next = easiest(found.filter((o) => better(o, ride))); if (next) ride = next; };
  // It has to be clearly easier in one of the numbers on the page: the steepest part, or the feet climbed.
  const less = (o) => {
    const [s, was] = [leg(o).steep, leg(ride).steep], drop = was.top - s.top;
    if (was.top >= WALL && s.feet <= was.feet * 0.8 && (drop >= 3 || (drop >= 2 && s.feet <= was.feet * 0.6))) return 'steep';
    return ride.climbFt - o.climbFt >= LOWER[0] && o.climbFt <= ride.climbFt * LOWER[1] && drop >= -1 ? 'climb' : null;
  };
  const pick = () => easiest(found.filter((o) => o !== ride && fair(o) && less(o)));
  swap();
  if (!short && !pick()) { found.push(...await via(beside(from, to), LEVEL)); swap(); }
  const best = pick();
  if (!best) return { ride, gentle: null };
  best.gentle = less(best);
  return { ride, gentle: best };
}

// Where a ride goes round and comes back: the spots with the longest way between them for how close they are.
// A city block has at most 1.4 times the straight line, so more than that is a way round something.
const ROUND = 1.6, LOOP = [250, 1600], EXTRA = 150; // times the straight line, how many metres long the part in between may be, and the least it adds
export function loops(points, most = 3) {
  const spots = [], found = [];
  let far = 0, last = -100;
  points.forEach((p, i) => {
    if (i) far += apart(points[i - 1], p);
    if (far - last >= 60) { spots.push({ p, far }); last = far; }
  });
  for (let a = 0; a < spots.length; a++) {
    for (let b = a + 1; b < spots.length && spots[b].far - spots[a].far <= LOOP[1]; b++) {
      const length = spots[b].far - spots[a].far, straight = apart(spots[a].p, spots[b].p);
      if (length >= LOOP[0] && length >= straight * ROUND && length - straight >= EXTRA) found.push({ from: spots[a], to: spots[b], round: length / (straight + 50) });
    }
  }
  const kept = [];
  for (const l of found.sort((a, b) => b.round - a.round)) if (kept.length < most && kept.every((k) => l.to.far <= k.from.far || l.from.far >= k.to.far)) kept.push(l);
  return kept.map((l) => [l.from.p, l.to.p].map(([lat, lon]) => ({ lat, lon })));
}

// The engine shies away from a busy street so much that it can go four blocks around to miss one. So each way round is
// also asked for the quickest way, and that one is taken when it saves time for at most a block or two of busy street.
const SAVES = 0.5, BLOCKS = 0.15; // minutes, and miles more on busy streets
export async function straighter(ride, { from, to, at, bike = 'bike' }, { otp, streets }) {
  const busy = (l) => streets.describe(l.points).runs.reduce((n, r) => n + (r.kind === 'busy' ? r.miles : 0), 0);
  for (let round = 0; round < 2; round++) {
    const now = ride.legs[0];
    if (ride.legs.length !== 1 || now.kind !== 'bike') return ride;
    const tries = (await Promise.all(loops(now.points).flatMap((spots) => [
      otp.ridesVia({ stops: [from, ...spots, to], at, bike, ways: [undefined, QUICKEST] }),
      ...spots.map((spot) => otp.ridesVia({ stops: [from, spot, to], at, bike, ways: [undefined] })), // one of the two can be a few steps off the way, which looks like doubling back
    ]).map((found) => found.catch(() => [])))).flat();
    const [best] = tries.filter((o) => o.minutes <= ride.minutes - SAVES && o.climbFt <= ride.climbFt + 10 && o.legs[0].steep.top <= Math.max(WALL - 1, now.steep.top)
      && goneOver(o.legs[0].points) <= goneOver(now.points) + 20 && busy(o.legs[0]) <= busy(now) + BLOCKS).sort((a, b) => a.minutes - b.minutes);
    if (!best) return ride;
    ride = { ...ride, ...best };
  }
  return ride;
}

const LITTLE = 2; // minutes. A short ride to or from a stop is swapped without a word, so it may only add this much.
const CHANGE = 2; // minutes to spare at a change, as in the search

// The short rides of a bus or train trip, each on easier streets where that costs next to nothing. No extra line on the page.
// usable: is the trip still one we would offer, now that it may leave earlier or arrive later?
export async function easierRides(trip, { at, usable = () => true }, { otp, streets }) {
  const first = trip.legs.findIndex((l) => l.kind === 'transit'), last = trip.legs.findLastIndex((l) => l.kind === 'transit');
  if (first < 0) return trip;
  // At a change, only the time left over can go to a longer ride.
  const spare = (i) => {
    if (i < first || i > last) return LITTLE;
    let a = i, b = i;
    while (trip.legs[a].kind !== 'transit') a--;
    while (trip.legs[b].kind !== 'transit') b++;
    const between = trip.legs.slice(a + 1, b).reduce((n, l) => n + l.minutes, 0);
    return Math.min(LITTLE, (trip.legs[b].departAt - trip.legs[a].arriveAt) / 60000 - between - CHANGE);
  };
  const legs = await Promise.all(trip.legs.map(async (l, i) => {
    if (l.kind !== 'bike' || !(l.steep?.top >= WALL)) return l;
    const [from, to] = [l.points[0], l.points.at(-1)], most = spare(i);
    if (most < 0) return l;
    const { ride, gentle } = await gentler({ legs: [l], minutes: l.minutes, climbFt: l.climbFt }, { from: { lat: from[0], lon: from[1] }, to: { lat: to[0], lon: to[1] }, at, most, short: true }, { otp, streets });
    const other = (gentle ?? ride).legs[0];
    // It has to start and end where the old one did, or it doesn't meet the stop.
    if (other === l || apart(other.points[0], from) > 30 || apart(other.points.at(-1), to) > 30) return l;
    return { ...other, from: l.from, to: l.to };
  }));
  // Each ride counts on its own: one that would make the trip too long doesn't take the others with it.
  for (const i of legs.keys()) {
    if (legs[i] === trip.legs[i]) continue;
    const next = { ...trip, ...otp.sumUp(trip.legs.map((l, k) => (k === i ? legs[i] : l))) };
    if (usable(next)) trip = next;
  }
  return trip;
}
