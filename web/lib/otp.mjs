// Talks to the routing engine and turns its answers into simple trips.
import { setTimes } from '../public/trip.js';
import { decodeLine } from '../public/geo.js';
import { LONGEST_WALK } from './walks.mjs';
import { steepness } from './gentle.mjs';
import { minuteOfDay } from './time.mjs';
import { CITY } from './city.mjs';
import { makeGate } from './gate.mjs';

const SINGLE_REACH = 30; // minutes of riding to or from the stop when there is no transfer
const BIKES = { // speeds are metres a second on the flat: 10 and 15 mph
  bike: ['4.47', 'triangle,triangleFactors:{time:0.2,slope:0.3,safety:0.5}'],
  ebike: ['6.7', 'triangle,triangleFactors:{time:0.1,slope:0,safety:0.9}'],
};
BIKES.lime = BIKES.ebike;
// The Ballard Locks let people walk a bike across from 7 am to 9 pm. The engine doesn't know the hours. But it only walks a bike that far
// when asked the older way, which follows the engine's router-config.json. So near closing time and at night we ask the newer way, and it goes around.
// The older way can also push a bike half a mile along a sidewalk with a trail beside it. So a ride is asked for both ways, and the quicker one is kept.
export function howToRide(bike, at, factors, newer = false) {
  const [speed, usual] = BIKES[bike], way = factors ? `triangle,triangleFactors:{${factors}}` : usual, minute = minuteOfDay(at);
  return !newer && minute >= CITY.walkOnly[0] && minute < CITY.walkOnly[1] ? `bikeSpeed:${speed},bicycleOptimisationMethod:${way}` : `bikePreferences:{speed:${speed},optimisationMethod:${way}}`;
}
const bothWays = (bike, at) => [...new Set([howToRide(bike, at), howToRide(bike, at, undefined, true)])];
// A Lime is picked up on the street and left before boarding. The engine keeps to Lime's no-riding and no-parking areas.
// Scooters come in as bikes named “scooter”, see engine/start.sh.
const LIME = 'bike_rental';
const LIME_REACH = 20; // minutes to or from a stop, by the engine's clock. It overstates hills, so this is about 15 on a hilly ride.
// The engine makes hills too slow: it adds about 4.6 minutes for each 100 ft on a bike, and 3 on an e-bike (measured on 68 and 48 rides).
// Google Maps adds about 1.5 on the same Seattle hills, and a rider at a steady 200 watts needs about 2. So part of it comes off:
// 2.6 on a bike, 2 on an e-bike. No ride averages over 12 mph.
// Bumps in the height map that no road has cost the rider nothing, so all of that time comes off.
const HILLS = { bike: 2.6, ebike: 2, lime: 2 }, ENGINE_HILLS = { bike: 4.6, ebike: 3, lime: 3 }, FASTEST_MPH = 12;
export const rideMinutes = (minutes, miles, climbFt, bike = 'bike', bumpsFt = 0) =>
  Math.min(minutes, Math.max(minutes - (HILLS[bike] * climbFt + ENGINE_HILLS[bike] * bumpsFt) / 100, (miles / FASTEST_MPH) * 60));
// What riders can switch off, and what each covers. Seattle has no subway; Link is light rail.
const TRANSIT = { train: ['rail', 'tram', 'metro'], bus: ['bus'], boat: ['water'] };
const STOPS = 'intermediateEstimatedCalls{expectedArrivalTime quay{name latitude longitude}}';
const LEG = `id mode duration distance realtime expectedStartTime expectedEndTime
  line{id publicCode transportMode} fromEstimatedCall{destinationDisplay{frontText}}
  interchangeFrom{staySeated} rentedBike fromPlace{name quay{id latitude longitude}} toPlace{name quay{id latitude longitude}} ${STOPS} pointsOnLink{points} elevationProfile{distance elevation}
  steps{streetName relativeDirection distance bogusName latitude longitude}`;

const point = (p) => (p.stop ? `{place:${JSON.stringify(p.stop)}}` : `{coordinates:{latitude:${p.lat},longitude:${p.lon}}}`);

// The engine names a ride by packing the trip, the day, and the numbers and ids of the two stops. These read that name and write it with other stops.
export function readLegId(id) {
  const b = Buffer.from(id, 'base64');
  let i = 6; // after Java's own header
  const text = () => { const n = b.readUInt16BE(i); i += 2 + n; return b.toString('utf8', i - n, i); };
  const number = () => { i += 4; return b.readInt32BE(i - 4); };
  try {
    const name = { kind: text(), trip: text(), day: text(), on: number(), off: number(), onId: text(), offId: text(), rest: text() };
    return name.kind === 'SCHEDULED_TRANSIT_LEG_V3' && i === b.length ? name : null;
  } catch { return null; }
}
export function writeLegId(n) {
  const text = (s) => { const b = Buffer.from(s), size = Buffer.alloc(2); size.writeUInt16BE(b.length); return Buffer.concat([size, b]); };
  const number = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
  const body = Buffer.concat([text(n.kind), text(n.trip), text(n.day), number(n.on), number(n.off), text(n.onId), text(n.offId), text(n.rest)]);
  return Buffer.concat([Buffer.from([0xac, 0xed, 0, 5, 0x77, body.length]), body]).toString('base64');
}

export function makeOtp(url, { fetcher = fetch, staleMs = 90000, gate = makeGate() } = {}) {
  // keepMs: how long the same question gets the same answer.
  // Kept as text: unpacked, an answer takes twice the memory, and a trip has up to a hundred.
  const ask = async (query, keepMs) => JSON.parse(await gate.ask(query, async (signal) => {
    const res = await fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }), signal });
    const text = await res.text(), body = JSON.parse(text);
    if (!body.data) throw new Error(body.errors?.[0]?.message ?? `engine answered ${res.status}`);
    return text;
  }, keepMs)).data;
  // Live only when the engine has a live time and that agency's feed is under 90 seconds old.
  const isLive = (leg, feeds, now) => {
    const time = feeds[leg.line?.id.split(':')[0]];
    return Boolean(leg.realtime && time && now - time <= staleMs);
  };

  async function trips({ from, to, at, arriveBy, windowMin, rideMin, bike, transit, transfers = Infinity }, feeds, now) {
    const modes = transit.flatMap((k) => TRANSIT[k]).map((m) => `{transportMode:${m}}`).join(',');
    // The engine’s “maximumTransfers” counts rides, so 2 means one transfer. Allowed more, it can leave out a near-equal trip with fewer, so ask for those too.
    const limits = [transfers + 1, 3, 2].filter((n, i) => i === 0 || n < transfers + 1);
    const search = (name, rides, reach, start = 'bicycle', end = start) => `${name}:trip(from:${point(from)},to:${point(to)},dateTime:"${new Date(at).toISOString()}",
      arriveBy:${arriveBy},numTripPatterns:20,searchWindow:${windowMin},${rides === Infinity ? '' : `maximumTransfers:${rides},`}boardSlackDefault:120,transferSlack:0,itineraryFilters:{debug:listAll},
      ${howToRide(bike, at)},maxAccessEgressDurationForMode:[${[...new Set([start, end])].map((mode) => `{streetMode:${mode},duration:"PT${mode === 'foot' ? LONGEST_WALK : mode === LIME ? Math.max(reach, LIME_REACH) : reach}M"}`)}],
      modes:{accessMode:${start},egressMode:${end},transportModes:[${modes}]})
      {routingErrors{code} tripPatterns{systemNotices{tag} legs{${LEG}}}}`;
    // Of trips on the same bus, the engine keeps only the one that is easiest by its own count, so getting off a stop earlier would never show. It lists all, and we choose.
    // boardSlack leaves 2 minutes at every boarding. The engine would add 2 more at each change, so transferSlack is off.
    // The engine adds a second bus sooner than a longer ride, so also ask for one-ride trips with more riding at each end.
    // With a Lime, each end is either a walk or a Lime. Asking for a walk first and a Lime at the end once gave the same trips as twice. These are the slowest searches, and one limit in between never changed the answer.
    const searches = bike === 'lime' ? limits.filter((_, i) => i === 0 || i === limits.length - 1).flatMap((n, i) => [search(`lime${i}`, n, rideMin, LIME), search(`lime_walk${i}`, n, rideMin, LIME, 'foot'), search(`walk${i}`, n, rideMin, 'foot'), ...(i ? [] : [search('walk_lime', n, rideMin, 'foot', LIME)])])
      : [...limits.map((n, i) => search(`trip${i}`, n, rideMin)), search('single', 1, Math.max(rideMin, SINGLE_REACH))];
    const found = Object.assign({}, ...await Promise.all(searches.map((s) => ask(`{${s}}`))));
    const options = Object.values(found).flatMap((t) => t.tripPatterns).filter((p) => (p.systemNotices ?? []).every((n) => n.tag.startsWith('similar-legs'))).map((p) => toOption(p, (l) => isLive(l, feeds, now), bike))
      .filter((o) => o.legs.some((l) => l.kind === 'transit'));
    return { options, errors: Object.values(found)[0].routingErrors.map((e) => e.code) };
  }
  async function ride({ from, to, at, bike }) {
    const mode = bike === 'lime' ? LIME : 'bicycle';
    const found = Object.values(await ask(`{${bothWays(bike, at).map((how, i) => `way${i}:trip(from:${point(from)},to:${point(to)},dateTime:"${new Date(at).toISOString()}",
      ${how},modes:{directMode:${mode}}){routingErrors{code} tripPatterns{legs{${LEG}}}}`).join(' ')}}`));
    const ways = found.flatMap((t) => t.tripPatterns.slice(0, 1)).map((p) => toOption(p, () => false, bike))
      .filter((o) => bike !== 'lime' || (o.legs.some((l) => l.lime) && onFoot(o) <= LONGEST_WALK)).sort((a, b) => a.minutes - b.minutes);
    return { option: ways[0] ?? null, errors: found[0].routingErrors.map((e) => e.code) };
  }
  // Riding by way of other spots, each part weighed in each of these ways. Comes back as one ride for every mix of parts.
  async function ridesVia({ stops, at, ways = [undefined], bike = 'bike' }) {
    const found = await ask(`{${stops.slice(1).flatMap((to, i) => ways.map((way, w) => `part${i}_${w}:trip(from:${point(stops[i])},to:${point(to)},dateTime:"${new Date(at).toISOString()}",
      ${howToRide(bike, at, way)},modes:{directMode:bicycle}){tripPatterns{legs{${LEG}}}}`)).join(' ')}}`);
    let mixes = [[]];
    for (let i = 0; i < stops.length - 1; i++) {
      const parts = ways.map((_, w) => found[`part${i}_${w}`].tripPatterns[0]?.legs).filter((legs) => legs?.length && legs.every((l) => l.mode === 'bicycle'));
      const different = [...new Map(parts.map((legs) => [legs.map((l) => l.pointsOnLink.points).join(), legs])).values()];
      mixes = mixes.flatMap((mix) => different.map((legs) => [...mix, ...legs]));
    }
    return mixes.map((legs) => sumUp([toLeg(oneRide(structuredClone(legs)), () => false, bike)]));
  }
  const rideVia = async ({ way, ...trip }) => (await ridesVia({ ...trip, ways: [way] }))[0] ?? null;
  // Every stop on this bus or train's whole run, with its times. on and off say where in the list the rider gets on and off.
  async function run(leg) {
    const name = readLegId(leg.id);
    if (!name) return { calls: [] };
    const data = await ask(`{leg(id:${JSON.stringify(leg.id)}){serviceJourneyEstimatedCalls{stopPositionInPattern expectedArrivalTime expectedDepartureTime forBoarding forAlighting cancellation quay{id latitude longitude}}}}`);
    const calls = (data.leg?.serviceJourneyEstimatedCalls ?? []).map((c) => ({
      at: c.stopPositionInPattern, id: c.quay.id, lat: c.quay.latitude, lon: c.quay.longitude, on: c.forBoarding && !c.cancellation, off: c.forAlighting && !c.cancellation,
      arriveAt: Date.parse(c.expectedArrivalTime), departAt: Date.parse(c.expectedDepartureTime),
    }));
    return { calls, on: name.on, off: name.off };
  }
  async function walk({ from, to, at }) {
    const { trip } = await ask(`{trip(from:${point(from)},to:${point(to)},dateTime:"${new Date(at).toISOString()}",modes:{directMode:foot}){tripPatterns{legs{${LEG}}}}}`);
    return trip.tripPatterns[0]?.legs.map((l) => toLeg(l, () => false)) ?? null;
  }
  // The same bus or train between other stops.
  async function hop(leg, { on, off }, feeds, now) {
    const name = readLegId(leg.id);
    const id = writeLegId({ ...name, ...(on && { on: on.at, onId: on.id }), ...(off && { off: off.at, offId: off.id }) });
    const l = (await ask(`{leg(id:${JSON.stringify(id)}){${LEG}}}`)).leg;
    return l && { ...toLeg(l, (x) => isLive(x, feeds, now)), stay: leg.stay }; // asked for on its own, it doesn't say that the rider stayed on
  }
  // How to cover one end of a trip: by bike or, with a Lime, on one or on foot. One end can be a stop.
  async function ways({ from, to, at, bike }) {
    const modes = bike === 'lime' ? [[LIME, howToRide(bike, at)], ['foot', howToRide(bike, at)]] : bothWays(bike, at).map((how) => ['bicycle', how]);
    const found = await ask(`{${modes.map(([mode, how], i) => `way${i}:trip(from:${point(from)},to:${point(to)},dateTime:"${new Date(at).toISOString()}",
      ${how},modes:{directMode:${mode}}){tripPatterns{legs{${LEG}}}}`).join(' ')}}`);
    return Object.values(found).flatMap((t) => t.tripPatterns.slice(0, 1)).map((p) => p.legs.map((l) => toLeg(l, () => false, bike)));
  }
  async function refresh(ids, feeds, now) {
    const data = await ask(`{${ids.map((id, i) => `l${i}:leg(id:${JSON.stringify(id)}){realtime expectedStartTime expectedEndTime line{id} fromEstimatedCall{cancellation} ${STOPS}}`).join(' ')}}`, 5000);
    return Object.fromEntries(ids.map((id, i) => {
      const l = data[`l${i}`];
      return [id, l && {
        departAt: Date.parse(l.expectedStartTime), arriveAt: Date.parse(l.expectedEndTime),
        live: isLive(l, feeds, now), stops: toStops(l), cancelled: Boolean(l.fromEstimatedCall?.cancellation),
      }];
    }));
  }
  return { trips, ride, rideVia, ridesVia, refresh, run, hop, ways, walk, sumUp };
}

// The stops passed between getting on and getting off.
const toStops = (l) => (l.intermediateEstimatedCalls ?? []).map((c) => ({ name: c.quay.name, at: Date.parse(c.expectedArrivalTime), spot: [c.quay.latitude, c.quay.longitude] }));
const spot = (q) => q && { stop: q.id, lat: q.latitude, lon: q.longitude };
const onFoot = (o) => o.legs.reduce((n, l) => n + (l.kind === 'walk' ? l.minutes : 0), 0);
// King County Metro prints this number on its bus stop signs. Other agencies' ids mean nothing to a rider.
export const stopNumber = (id) => (id?.startsWith(`${CITY.stopSigns}:`) ? /:(\d+)$/.exec(id)?.[1] ?? '' : '');

const serviceName = ({ id, transportMode: mode }) => (mode === 'bus' ? 'Bus' : CITY.services[`${id.split(':')[0]}:${mode}`] ?? CITY.services[mode] ?? 'Train');
// BART gives each direction a name of its own, “Yellow-S” and “Yellow-N”. Its signs say “Yellow Line”.
export const lineName = (code) => (code ?? '').replace(/^([A-Z][a-z]+)-[NS]$/, '$1 Line');

// The height map has small bumps that no road has. A rise counts once it adds up to this many feet, so a flat trail stays flat.
const BUMP_FT = 6;
export function climbFeet(profile, bump = BUMP_FT) {
  let up = 0, low = null, high = null;
  const rise = () => (high - low >= bump ? high - low : 0);
  for (const { elevation } of profile ?? []) {
    if (elevation === null) continue;
    const ft = elevation * 3.281;
    if (low === null) low = high = ft;
    else if (ft > high) high = ft;
    else if (high - ft >= bump) { up += rise(); low = high = ft; } // down for real, so that rise is over
    else if (ft < low) { up += rise(); low = high = ft; }
  }
  return up + (low === null ? 0 : rise());
}

export const dropFeet = (profile) => climbFeet([...(profile ?? [])].reverse());

function toLeg(l, isLive, bike = 'bike') {
  const minutes = l.duration / 60;
  const points = l.points ?? decodeLine(l.pointsOnLink?.points ?? '');
  if (l.line) {
    return {
      stay: l.interchangeFrom?.staySeated || undefined, // the same bus, going on under a new number
      kind: 'transit', id: l.id, service: serviceName(l.line), line: lineName(l.line.publicCode),
      toward: l.fromEstimatedCall?.destinationDisplay?.frontText ?? '',
      from: l.fromPlace.name, to: l.toPlace.name, stopId: stopNumber(l.fromPlace.quay?.id), stops: toStops(l), ends: { on: spot(l.fromPlace.quay), off: spot(l.toPlace?.quay) },
      departAt: Date.parse(l.expectedStartTime), arriveAt: Date.parse(l.expectedEndTime), minutes, live: isLive(l), points,
    };
  }
  const riding = l.mode === 'bicycle', miles = l.distance / 1609.34, climbFt = climbFeet(l.elevationProfile);
  return {
    kind: riding ? 'bike' : 'walk', lime: l.rentedBike ? (l.fromPlace.name === 'scooter' ? 'scooter' : 'bike') : undefined, from: l.fromPlace.name, to: l.toPlace.name,
    minutes: riding ? rideMinutes(minutes, miles, climbFt, bike, climbFeet(l.elevationProfile, 0) - climbFt) : minutes, miles, climbFt, dropFt: dropFeet(l.elevationProfile), steps: toSteps(l.steps),
    points, hill: hillLine(l.elevationProfile), steep: riding ? steepness(l.elevationProfile) : undefined,
  };
}

// Rides that follow on from each other, as one. The spot between them isn't a stop, so it isn't a turn either.
export function oneRide(legs) {
  const out = { ...legs[0], points: [], elevationProfile: [], steps: [], duration: 0, distance: 0, toPlace: legs.at(-1).toPlace };
  for (const l of legs) {
    out.points.push(...decodeLine(l.pointsOnLink?.points ?? ''));
    out.elevationProfile.push(...(l.elevationProfile ?? []).map((e) => ({ ...e, distance: e.distance + out.distance })));
    out.steps.push(...(l.steps ?? []).map((s, i) => (i || !out.steps.length ? s : { ...s, relativeDirection: 'continue' })));
    out.duration += l.duration; out.distance += l.distance;
  }
  return out;
}

export const toOption = (pattern, isLive, bike) => sumUp(pattern.legs.map((l) => toLeg(l, isLive, bike)));

// The totals and times of a trip made of these legs.
function sumUp(legs) {
  const sum = (kind, f) => legs.filter((l) => l.kind === kind).reduce((n, l) => n + f(l), 0);
  const transit = legs.filter((l) => l.kind === 'transit');
  const option = {
    legs, rideMin: sum('bike', (l) => l.minutes), onBoardMin: sum('transit', (l) => l.minutes),
    miles: sum('bike', (l) => l.miles), climbFt: sum('bike', (l) => l.climbFt), dropFt: sum('bike', (l) => l.dropFt),
    transfers: Math.max(0, transit.filter((l) => !l.stay).length - 1), rail: transit.length > 0 && transit.every((l) => l.service !== 'Bus'),
    minutes: legs.reduce((n, l) => n + l.minutes, 0),
  };
  setTimes(option);
  option.waitMin = option.minutes - option.rideMin - option.onBoardMin;
  return option;
}

// Height along a ride as [miles, feet], thinned to what a phone screen can show.
export function hillLine(profile, most = 160) {
  const all = (profile ?? []).filter((p) => p.elevation !== null).map((p) => [p.distance / 1609.34, p.elevation * 3.281]);
  const every = Math.max(1, (all.length - 1) / (most - 1));
  const out = [];
  for (let i = 0; i < all.length - 1; i += every) out.push(all[Math.floor(i)]);
  if (all.length) out.push(all.at(-1));
  return out.map(([d, h]) => [Math.round(d * 1000) / 1000, Math.round(h)]);
}

function toSteps(steps) {
  const out = [];
  for (const s of steps ?? []) {
    const street = s.bogusName ? '' : s.streetName;
    const same = out.length > 0 && out.at(-1).street === street;
    // A turn that keeps the same name is still a turn: trails bend, and one unnamed path leads to another. Only a slight one of a few steps is left out.
    if (same && (s.relativeDirection === 'continue' || (/^slightly/.test(s.relativeDirection) && s.distance < 15))) out.at(-1).miles += s.distance / 1609.34;
    else out.push({ turn: s.relativeDirection, street, ...(same && street && { stay: true }), miles: s.distance / 1609.34, at: [s.latitude, s.longitude] });
  }
  return out;
}
