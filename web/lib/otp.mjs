// Talks to the routing engine and turns its answers into simple trips.
import { setTimes } from '../public/trip.js';
import { decodeLine } from '../public/geo.js';

const MOST_RIDES = 2; // the engine’s “maximumTransfers” counts rides, so 2 means one transfer
const SINGLE_REACH = 30; // minutes of riding to or from the stop when there is no transfer
const BIKES = { // speeds are metres a second on the flat: 10 and 15 mph
  bike: 'bikePreferences:{speed:4.47,optimisationMethod:triangle,triangleFactors:{time:0.4,slope:0.3,safety:0.3}}',
  ebike: 'bikePreferences:{speed:6.7,optimisationMethod:triangle,triangleFactors:{time:0.5,slope:0.1,safety:0.4}}',
};
// What riders can switch off, and what each covers. Seattle has no subway; Link is light rail.
const TRANSIT = { train: ['rail', 'tram', 'metro'], bus: ['bus'], boat: ['water'] };
const STOPS = 'intermediateEstimatedCalls{expectedArrivalTime quay{name}}';
const LEG = `id mode duration distance realtime expectedStartTime expectedEndTime
  line{id publicCode transportMode} fromEstimatedCall{destinationDisplay{frontText}}
  fromPlace{name quay{id}} toPlace{name} ${STOPS} pointsOnLink{points} elevationProfile{distance elevation}
  steps{streetName relativeDirection distance bogusName latitude longitude}`;

const point = (p) => `{coordinates:{latitude:${p.lat},longitude:${p.lon}}}`;

export function makeOtp(url, { fetcher = fetch, staleMs = 90000 } = {}) {
  async function ask(query) {
    const res = await fetcher(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }), signal: AbortSignal.timeout(15000),
    });
    const body = await res.json();
    if (!body.data) throw new Error(body.errors?.[0]?.message ?? `engine answered ${res.status}`);
    return body.data;
  }
  // Live only when the engine has a live time and that agency's feed is under 90 seconds old.
  const isLive = (leg, feeds, now) => {
    const time = feeds[leg.line?.id.split(':')[0]];
    return Boolean(leg.realtime && time && now - time <= staleMs);
  };

  async function trips({ from, to, at, arriveBy, windowMin, rideMin, bike, transit }, feeds, now) {
    const modes = transit.flatMap((k) => TRANSIT[k]).map((m) => `{transportMode:${m}}`).join(',');
    const search = (name, rides, reach) => `${name}:trip(from:${point(from)},to:${point(to)},dateTime:"${new Date(at).toISOString()}",
      arriveBy:${arriveBy},numTripPatterns:20,searchWindow:${windowMin},maximumTransfers:${rides},boardSlackDefault:120,
      ${BIKES[bike]},maxAccessEgressDurationForMode:[{streetMode:bicycle,duration:"PT${reach}M"}],
      modes:{accessMode:bicycle,egressMode:bicycle,transportModes:[${modes}]})
      {routingErrors{code} tripPatterns{legs{${LEG}}}}`;
    // The engine adds a second bus sooner than a longer ride, so also ask for one-ride trips with more riding at each end.
    const { trip, single } = await ask(`{${search('trip', MOST_RIDES, rideMin)} ${search('single', 1, SINGLE_REACH)}}`);
    const options = [...trip.tripPatterns, ...single.tripPatterns].map((p) => toOption(p, (l) => isLive(l, feeds, now)))
      .filter((o) => o.legs.some((l) => l.kind === 'transit'));
    return { options, errors: trip.routingErrors.map((e) => e.code) };
  }
  async function ride({ from, to, at, bike }) {
    const { trip } = await ask(`{trip(from:${point(from)},to:${point(to)},dateTime:"${new Date(at).toISOString()}",
      ${BIKES[bike]},modes:{directMode:bicycle}){routingErrors{code} tripPatterns{legs{${LEG}}}}}`);
    const best = trip.tripPatterns[0];
    return { option: best ? toOption(best, () => false) : null, errors: trip.routingErrors.map((e) => e.code) };
  }
  async function refresh(ids, feeds, now) {
    const data = await ask(`{${ids.map((id, i) => `l${i}:leg(id:${JSON.stringify(id)}){realtime expectedStartTime expectedEndTime line{id} fromEstimatedCall{cancellation} ${STOPS}}`).join(' ')}}`);
    return Object.fromEntries(ids.map((id, i) => {
      const l = data[`l${i}`];
      return [id, l && {
        departAt: Date.parse(l.expectedStartTime), arriveAt: Date.parse(l.expectedEndTime),
        live: isLive(l, feeds, now), stops: toStops(l), cancelled: Boolean(l.fromEstimatedCall?.cancellation),
      }];
    }));
  }
  return { trips, ride, refresh };
}

// The stops passed between getting on and getting off.
const toStops = (l) => (l.intermediateEstimatedCalls ?? []).map((c) => ({ name: c.quay.name, at: Date.parse(c.expectedArrivalTime) }));
// King County Metro prints this number on its bus stop signs. Other agencies' ids mean nothing to a rider.
export const stopNumber = (id) => /^kcm:(\d+)$/.exec(id ?? '')?.[1] ?? '';

function serviceName(line) {
  const soundTransit = line.id.startsWith('st:');
  if (line.transportMode === 'bus') return 'Bus';
  if (line.transportMode === 'rail') return 'Sounder';
  if (line.transportMode === 'water') return 'Water Taxi';
  return soundTransit ? 'Link' : 'Streetcar';
}

export function climbFeet(profile) {
  let up = 0, last = null;
  for (const { elevation } of profile ?? []) {
    if (elevation === null) continue;
    if (last !== null && elevation > last) up += elevation - last;
    last = elevation;
  }
  return up * 3.281;
}

export const dropFeet = (profile) => climbFeet([...(profile ?? [])].reverse());

export function toOption(pattern, isLive) {
  const legs = pattern.legs.map((l) => {
    const minutes = l.duration / 60;
    const points = decodeLine(l.pointsOnLink?.points ?? '');
    if (l.line) {
      return {
        kind: 'transit', id: l.id, service: serviceName(l.line), line: l.line.publicCode ?? '',
        toward: l.fromEstimatedCall?.destinationDisplay?.frontText ?? '',
        from: l.fromPlace.name, to: l.toPlace.name, stopId: stopNumber(l.fromPlace.quay?.id), stops: toStops(l),
        departAt: Date.parse(l.expectedStartTime), arriveAt: Date.parse(l.expectedEndTime), minutes, live: isLive(l), points,
      };
    }
    return {
      kind: l.mode === 'bicycle' ? 'bike' : 'walk', from: l.fromPlace.name, to: l.toPlace.name, minutes,
      miles: l.distance / 1609.34, climbFt: climbFeet(l.elevationProfile), dropFt: dropFeet(l.elevationProfile), steps: toSteps(l.steps),
      points, hill: hillLine(l.elevationProfile),
    };
  });
  const sum = (kind, f) => legs.filter((l) => l.kind === kind).reduce((n, l) => n + f(l), 0);
  const transit = legs.filter((l) => l.kind === 'transit');
  const option = {
    legs, rideMin: sum('bike', (l) => l.minutes), onBoardMin: sum('transit', (l) => l.minutes),
    miles: sum('bike', (l) => l.miles), climbFt: sum('bike', (l) => l.climbFt), dropFt: sum('bike', (l) => l.dropFt),
    transfers: Math.max(0, transit.length - 1), rail: transit.length > 0 && transit.every((l) => l.service !== 'Bus'),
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
    if (out.length && out.at(-1).street === street) out.at(-1).miles += s.distance / 1609.34;
    else out.push({ turn: s.relativeDirection, street, miles: s.distance / 1609.34, at: [s.latitude, s.longitude] });
  }
  return out;
}
