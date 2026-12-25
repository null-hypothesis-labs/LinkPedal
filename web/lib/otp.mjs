// Talks to the routing engine and turns its answers into simple trips.
import { setTimes } from '../public/trip.js';

const BIKE_SPEED = 4.47; // metres a second, 10 mph
const LONGEST_RIDE = 'PT15M'; // to or from a station
const MOST_RIDES = 2; // the engine’s “maximumTransfers” counts rides, so 2 means one transfer
const BIKE = `bikePreferences:{speed:${BIKE_SPEED},optimisationMethod:triangle,triangleFactors:{time:0.4,slope:0.3,safety:0.3}}`;
const LEG = `id mode duration distance realtime expectedStartTime expectedEndTime
  line{id publicCode transportMode} fromEstimatedCall{destinationDisplay{frontText}}
  fromPlace{name quay{publicCode}} toPlace{name} elevationProfile{elevation}
  steps{streetName relativeDirection distance bogusName}`;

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

  async function trips({ from, to, at, arriveBy, windowMin }, feeds, now) {
    const { trip } = await ask(`{trip(from:${point(from)},to:${point(to)},dateTime:"${new Date(at).toISOString()}",
      arriveBy:${arriveBy},numTripPatterns:20,searchWindow:${windowMin},maximumTransfers:${MOST_RIDES},boardSlackDefault:120,
      ${BIKE},maxAccessEgressDurationForMode:[{streetMode:bicycle,duration:"${LONGEST_RIDE}"}],
      modes:{accessMode:bicycle,egressMode:bicycle,transportModes:[{transportMode:rail},{transportMode:tram},{transportMode:metro},{transportMode:bus}]})
      {routingErrors{code} tripPatterns{legs{${LEG}}}}}`);
    const options = trip.tripPatterns.map((p) => toOption(p, (l) => isLive(l, feeds, now)))
      .filter((o) => o.legs.some((l) => l.kind === 'transit'));
    return { options, errors: trip.routingErrors.map((e) => e.code) };
  }
  async function ride({ from, to, at }) {
    const { trip } = await ask(`{trip(from:${point(from)},to:${point(to)},dateTime:"${new Date(at).toISOString()}",
      ${BIKE},modes:{directMode:bicycle}){routingErrors{code} tripPatterns{legs{${LEG}}}}}`);
    const best = trip.tripPatterns[0];
    return { option: best ? toOption(best, () => false) : null, errors: trip.routingErrors.map((e) => e.code) };
  }
  async function refresh(ids, feeds, now) {
    const data = await ask(`{${ids.map((id, i) => `l${i}:leg(id:${JSON.stringify(id)}){realtime expectedStartTime expectedEndTime line{id} fromEstimatedCall{cancellation}}`).join(' ')}}`);
    return Object.fromEntries(ids.map((id, i) => {
      const l = data[`l${i}`];
      return [id, l && {
        departAt: Date.parse(l.expectedStartTime), arriveAt: Date.parse(l.expectedEndTime),
        live: isLive(l, feeds, now), cancelled: Boolean(l.fromEstimatedCall?.cancellation),
      }];
    }));
  }
  return { trips, ride, refresh };
}

function serviceName(line) {
  const soundTransit = line.id.startsWith('st:');
  if (line.transportMode === 'bus') return 'Bus';
  if (line.transportMode === 'rail') return 'Sounder';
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

export function toOption(pattern, isLive) {
  const legs = pattern.legs.map((l) => {
    const minutes = l.duration / 60;
    if (l.line) {
      return {
        kind: 'transit', id: l.id, service: serviceName(l.line), line: l.line.publicCode ?? '',
        toward: l.fromEstimatedCall?.destinationDisplay?.frontText ?? '',
        from: l.fromPlace.name, to: l.toPlace.name, bay: l.fromPlace.quay?.publicCode ?? '',
        departAt: Date.parse(l.expectedStartTime), arriveAt: Date.parse(l.expectedEndTime), minutes, live: isLive(l),
      };
    }
    return {
      kind: l.mode === 'bicycle' ? 'bike' : 'walk', from: l.fromPlace.name, to: l.toPlace.name, minutes,
      miles: l.distance / 1609.34, climbFt: climbFeet(l.elevationProfile), steps: toSteps(l.steps),
    };
  });
  const sum = (kind, f) => legs.filter((l) => l.kind === kind).reduce((n, l) => n + f(l), 0);
  const transit = legs.filter((l) => l.kind === 'transit');
  const option = {
    legs, rideMin: sum('bike', (l) => l.minutes), onBoardMin: sum('transit', (l) => l.minutes),
    miles: sum('bike', (l) => l.miles), climbFt: sum('bike', (l) => l.climbFt),
    transfers: Math.max(0, transit.length - 1), rail: transit.length > 0 && transit.every((l) => l.service !== 'Bus'),
    minutes: legs.reduce((n, l) => n + l.minutes, 0),
  };
  setTimes(option);
  option.waitMin = option.minutes - option.rideMin - option.onBoardMin;
  return option;
}

function toSteps(steps) {
  const out = [];
  for (const s of steps ?? []) {
    const street = s.bogusName ? '' : s.streetName;
    if (out.length && out.at(-1).street === street) out.at(-1).miles += s.distance / 1609.34;
    else out.push({ turn: s.relativeDirection, street, miles: s.distance / 1609.34 });
  }
  return out;
}
