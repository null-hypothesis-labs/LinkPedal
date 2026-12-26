// The last check before a trip is shown: on the same bus or train, is another stop better to get on or off at?
// The engine weighs hills, motors and Limes in its own way, so it can carry a rider past the best stop.
import { BALANCED } from './choose.mjs';
import { LON_M } from './city.mjs';
import { walkInstead } from './walks.mjs';

const WORTH = 1; // felt minutes another stop has to save
const EXTRA = 2; // most minutes of riding it may add, so a trip picked for less riding stays one. On a paid Lime it may add none.
const BATCH = 8; // stops looked up at a time, until none of the rest could be better
const FASTEST = 322; // metres a minute, 12 mph. No whole ride is quicker, so a stop too far away can be ruled out without asking.
const apartM = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * LON_M);

// Riding, climbing and walking at one end of a trip, in the same felt minutes the trips are compared by.
const minutes = (legs, kinds = ['bike', 'walk']) => legs.reduce((n, l) => n + (kinds.includes(l.kind) ? l.minutes : 0), 0);
const effort = (legs, w) => legs.reduce((n, l) => n + (l.kind === 'bike' ? w.ride * l.minutes + (w.climbPer100Ft * l.climbFt) / 100 : w.wait * l.minutes), 0);

// Gives back the trip with better stops, or the same trip. usable: is a trip one we would offer, instead of the one we have?
export async function bestStops(trip, { from, to, at, bike, weights = BALANCED, usable = () => true }, { otp, feeds, now }) {
  const extra = bike === 'lime' ? 0 : EXTRA;
  for (const end of ['off', 'on']) {
    const rides = trip.legs.filter((l) => l.kind === 'transit');
    const leg = end === 'off' ? rides.at(-1) : rides[0], i = trip.legs.indexOf(leg);
    const legs = end === 'off' ? trip.legs.slice(i + 1) : trip.legs.slice(0, i), place = end === 'off' ? to : from;
    // Later off costs time on board. So does earlier on.
    const time = (s) => (end === 'off' ? s.arriveAt - leg.arriveAt : leg.departAt - s.departAt) / 60000;
    const asIs = effort(legs, weights);
    const { calls, on, off } = await otp.run(leg);
    // The stop the trip already uses is looked up too: the engine's own way to or from it isn't always the best one.
    const others = calls.filter((s) => (end === 'off' ? s.off && s.at > on : s.on && s.at < off))
      .map((s) => ({ ...s, atLeast: time(s) + (weights.ride * apartM(s, place)) / FASTEST }))
      .filter((s) => s.atLeast <= asIs - WORTH && apartM(s, place) / FASTEST <= minutes(legs) + extra).sort((a, b) => a.atLeast - b.atLeast);
    const look = async (s) => {
      const stop = { stop: s.id }, found = await otp.ways(end === 'off' ? { from: stop, to, at, bike } : { from, to: stop, at, bike });
      const [lime, walk] = found, fair = bike !== 'lime' ? found : [walkInstead(lime, walk) ? walk : lime];
      return fair.map((way) => ({ s, way, cost: time(s) + effort(way, weights) }));
    };
    const fits = (x) => x.cost <= asIs - WORTH && minutes(x.way, ['bike']) <= minutes(legs, ['bike']) + extra;
    const ways = [];
    for (let best = asIs - WORTH; others.length && others[0].atLeast < best;) {
      ways.push(...(await Promise.all(others.splice(0, BATCH).map(look))).flat());
      best = Math.min(best, ...ways.filter(fits).map((x) => x.cost));
    }
    for (const { s, way } of ways.filter(fits).sort((a, b) => a.cost - b.cost)) {
      const hop = await otp.hop(leg, end === 'off' ? { off: s } : { on: s }, feeds, now);
      const next = hop && otp.sumUp(end === 'off' ? [...trip.legs.slice(0, i), hop, ...way] : [...way, hop, ...trip.legs.slice(i + 1)]);
      if (!next || !usable(next, trip)) continue;
      // The one after this passes the new stop about as much earlier or later as this one does.
      const later = trip.next ?? trip.nextAbout;
      if (later) next.nextAbout = { ...later, departAt: later.departAt + (end === 'on' ? hop.departAt - leg.departAt : 0) };
      trip = next;
      break;
    }
  }
  return trip;
}
