// Picks one plan the way the PRD describes: felt minutes, then tie-breaks.
// Every weight here is a starting value to test with riders, not a proven setting.
export const BALANCED = { ride: 1.5, wait: 1.5, climbPer100Ft: 3, transfer: 5 };
export const EBIKE = { ...BALANCED, ride: 1.2, climbPer100Ft: 0.5 }; // the motor takes most of the hill
const NEAR_TIE = 3; // felt minutes
const SHORT_HOP = { onBoard: 5, saveMin: 5, saveFt: 100 };

export function felt(o, w = BALANCED) {
  return w.ride * o.rideMin + w.wait * o.waitMin + o.onBoardMin
    + w.climbPer100Ft * (o.climbFt / 100) + w.transfer * o.transfers + (o.idleMin ?? 0);
}

// Same stations and kind of service: later departures of one plan, not separate choices.
export const signature = (o) => o.legs.filter((l) => l.kind === 'transit').map((l) => `${l.service}:${l.from}>${l.to}`).join('|') || 'ride';

const beats = (a, b) => a.elapsedMin <= b.elapsedMin && a.rideMin <= b.rideMin
  && (a.elapsedMin < b.elapsedMin || a.rideMin < b.rideMin);

// A hop of under 5 minutes has to earn the trouble of loading a bike.
export function worthBoarding(o, ride) {
  if (!ride) return true;
  if (o.legs.every((l) => l.kind !== 'transit' || l.minutes >= SHORT_HOP.onBoard)) return true;
  return ride.elapsedMin - o.elapsedMin >= SHORT_HOP.saveMin || ride.climbFt - o.climbFt >= SHORT_HOP.saveFt;
}

// transit: options in any order. ride: riding all the way, or null.
// liveMatters: true when leaving now, where schedule-only times are a real risk.
export function choose(transit, ride, liveMatters = false, weights = BALANCED) {
  const effort = (o) => felt(o, weights);
  const groups = new Map();
  for (const o of [...transit].sort((a, b) => a.elapsedMin - b.elapsedMin)) {
    const key = signature(o);
    if (!groups.has(key)) groups.set(key, o);
    else groups.get(key).next ??= laterThan(groups.get(key), o);
  }
  const firsts = [...groups.values()];
  const eligible = firsts.filter((o) => worthBoarding(o, ride));
  const all = ride ? [...eligible, ride] : eligible;
  const fair = all.filter((o) => !all.some((p) => p !== o && beats(p, o)));
  if (!fair.length) return { best: null, others: [] };

  const lowest = Math.min(...fair.map(effort));
  const tied = fair.filter((o) => effort(o) <= lowest + NEAR_TIE);
  const rideTied = tied.includes(ride);
  let pool = tied.filter((o) => o !== ride);
  if (rideTied && liveMatters) pool = pool.filter((o) => o.live); // tie with an unsure time: riding is the safer bet
  const best = pool.sort((a, b) => b.rail - a.rail || a.rideMin - b.rideMin || effort(a) - effort(b))[0] ?? ride;

  // Riding all the way is always shown on its own, so the other options are transit.
  const pickFrom = [...fair, ...firsts.filter((o) => !eligible.includes(o))].filter((o) => o !== best && o !== ride);
  const quickest = [...pickFrom].sort((a, b) => a.elapsedMin - b.elapsedMin)[0];
  const easiest = pickFrom.filter((o) => o !== quickest).sort((a, b) => a.rideMin - b.rideMin)[0];
  return { best, others: [quickest, easiest].filter(Boolean) };
}

function laterThan(first, o) {
  const [a, b] = [first, o].map((x) => x.legs.find((l) => l.kind === 'transit'));
  if (b.departAt <= a.departAt) return undefined;
  return { departAt: b.departAt, line: b.line, leaveAt: o.leaveAt, arriveAt: o.arriveAt, live: b.live };
}
