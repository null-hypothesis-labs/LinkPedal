// The last check before a trip is shown: on the same bus or train, is another stop better to get on or off at?
// The engine weighs hills, motors and Limes in its own way, so it can carry a rider past the best stop.
import { BALANCED } from './choose.mjs';

const WORTH = 1; // felt minutes another stop has to save
const EXTRA = 2; // most minutes of riding it may add, so a trip picked for less riding, or less time on a paid Lime, stays one
const MOST = 8; // stops looked up at each end, the likeliest first
const FASTEST = 322; // metres a minute, 12 mph. No whole ride is quicker, so a stop too far away can be ruled out without asking.
const DETOUR = 1.4; // streets are about this much longer than a straight line
const apartM = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 75000);

// Riding, climbing and walking at one end of a trip, in the same felt minutes the trips are compared by.
const minutes = (legs, kinds = ['bike', 'walk']) => legs.reduce((n, l) => n + (kinds.includes(l.kind) ? l.minutes : 0), 0);
const effort = (legs, w) => legs.reduce((n, l) => n + (l.kind === 'bike' ? w.ride * l.minutes + (w.climbPer100Ft * l.climbFt) / 100 : w.wait * l.minutes), 0);

// Gives back the trip with better stops, or the same trip. usable: is a trip one we would offer?
export async function bestStops(trip, { from, to, at, bike, weights = BALANCED, usable = () => true }, { otp, feeds, now }) {
  for (const end of ['off', 'on']) {
    const rides = trip.legs.filter((l) => l.kind === 'transit');
    const leg = end === 'off' ? rides.at(-1) : rides[0], i = trip.legs.indexOf(leg);
    const legs = end === 'off' ? trip.legs.slice(i + 1) : trip.legs.slice(0, i), place = end === 'off' ? to : from;
    // Later off costs time on board. So does earlier on.
    const time = (s) => (end === 'off' ? s.arriveAt - leg.arriveAt : leg.departAt - s.departAt) / 60000;
    const asIs = effort(legs, weights);
    const { calls, on, off } = await otp.run(leg);
    const others = calls.filter((s) => (end === 'off' ? s.off && s.at > on && s.at !== off : s.on && s.at < off && s.at !== on))
      .map((s) => ({ ...s, spent: time(s), ride: (weights.ride * apartM(s, place)) / FASTEST }))
      .filter((s) => s.spent + s.ride <= asIs - WORTH && apartM(s, place) / FASTEST <= minutes(legs) + EXTRA).sort((a, b) => a.spent + a.ride * DETOUR - b.spent - b.ride * DETOUR).slice(0, MOST);
    const ways = await Promise.all(others.map(async (s) => {
      const stop = { stop: s.id }, found = await otp.ways(end === 'off' ? { from: stop, to, at, bike } : { from, to: stop, at, bike });
      return found.map((way) => ({ s, way, cost: time(s) + effort(way, weights) }));
    }));
    for (const { s, way } of ways.flat().filter((x) => x.cost <= asIs - WORTH && minutes(x.way, ['bike']) <= minutes(legs, ['bike']) + EXTRA).sort((a, b) => a.cost - b.cost)) {
      const hop = await otp.hop(leg, end === 'off' ? { off: s } : { on: s }, feeds, now);
      const next = hop && otp.sumUp(end === 'off' ? [...trip.legs.slice(0, i), hop, ...way] : [...way, hop, ...trip.legs.slice(i + 1)]);
      if (!next || !usable(next)) continue;
      // The one after this passes the new stop about as much earlier or later as this one does.
      const later = trip.next ?? trip.nextAbout;
      if (later) next.nextAbout = { ...later, departAt: later.departAt + (end === 'on' ? hop.departAt - leg.departAt : 0) };
      trip = next;
      break;
    }
  }
  return trip;
}
