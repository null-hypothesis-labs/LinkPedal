// Picks one plan the way the PRD describes: felt minutes, then tie-breaks.
// Every weight here is a starting value to test with riders, not a proven setting.
export const BALANCED = { ride: 1.5, wait: 1.5, climbPer100Ft: 3, transfer: 5, saveFt: 100, slowest: Infinity };
export const EBIKE = { ...BALANCED, ride: 1.2, climbPer100Ft: 0.5, saveFt: Infinity, slowest: 1.75 }; // the motor takes most of the hill, so a hill alone is no reason to board
// A Lime is paid for while you ride and never loaded on a bus. So halving the time on it is worth boarding for, even on a short hop, if the trip is at most 15 minutes longer
// door to door and gets there at most 30 minutes later: time to spare at home isn't time on the way.
// A minute on a paid Lime counts as much as a minute on foot.
export const LIME = { ...EBIKE, ride: 1.5, halves: true };
// doorMin: the length to go by when a trip was moved to a closer stop and still gets there as soon.
const soonEnough = (o, than) => (o.doorMin ?? o.minutes) <= than.minutes + 15 && o.elapsedMin <= than.elapsedMin + 30;
const NEAR_TIE = 3; // felt minutes
const BACKUP = 10; // minutes a second bus or train may be behind the best one, in effort and in arrival, and still be worth a line on the page
const WORTH = { saveMin: 5, saveRideMin: 15, onBoard: 5, transferLeg: 3 };

export function felt(o, w = BALANCED) {
  return w.ride * o.rideMin + w.wait * o.waitMin + o.onBoardMin
    + w.climbPer100Ft * (o.climbFt / 100) + w.transfer * o.transfers + (o.idleMin ?? 0);
}

// Same stations and kind of service: later departures of one plan, not separate choices.
export const signature = (o) => o.legs.filter((l) => l.kind === 'transit').map((l) => `${l.service}:${l.from}>${l.to}`).join('|') || 'ride';

const linesOf = (o) => o.legs.filter((l) => l.kind === 'transit').map((l) => l.line).join('|');

const beats = (a, b) => a.elapsedMin <= b.elapsedMin && a.rideMin <= b.rideMin
  && (a.elapsedMin < b.elapsedMin || a.rideMin < b.rideMin);
// Sooner with no more riding isn't better if it takes a longer walk or more climbing to get there.

// An option has to be clearly better than another at something: sooner, flatter or less riding. times raises the bar.
export const helps = (o, than, w = BALANCED, times = 1) => than.elapsedMin - o.elapsedMin >= WORTH.saveMin * times
  || than.climbFt - o.climbFt >= w.saveFt * times
  || than.rideMin - o.rideMin >= WORTH.saveRideMin * times
  || Boolean(w.halves && times === 1 && o.rideMin < than.rideMin && o.rideMin <= than.rideMin / 2 && soonEnough(o, than));

// Minutes on board each time you get on. A bus that changes its number while you stay on is one ride.
function onBoard(o) {
  const out = [];
  for (const l of o.legs) if (l.kind === 'transit') { if (l.stay && out.length) out[out.length - 1] += l.minutes; else out.push(l.minutes); }
  return out;
}

// Boarding has to beat riding all the way. On a hop of under 5 minutes, less riding alone isn't enough.
export function worthBoarding(o, ride, w = BALANCED) {
  // Loading a bike twice, once for a minute or two on board, is never worth it.
  if (o.transfers && onBoard(o).some((m) => m < WORTH.transferLeg)) return false;
  if (!ride) return true;
  if (o.elapsedMin > ride.elapsedMin * w.slowest && !(w.halves && soonEnough(o, ride))) return false;
  if (w.halves || onBoard(o).every((m) => m >= WORTH.onBoard)) return helps(o, ride, w);
  return helps({ ...o, rideMin: ride.rideMin }, ride, w);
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
  const eligible = firsts.filter((o) => worthBoarding(o, ride, weights))
    // From the second transfer on, each one means loading the bike yet again, so each has to earn its place next to every trip with fewer.
    .filter((o, _, list) => o.transfers < 2 || list.every((p) => p.transfers >= o.transfers || helps(o, p, weights, o.transfers - p.transfers)));
  const all = ride ? [...eligible, ride] : eligible;
  const fair = all.filter((o) => !all.some((p) => p !== o && beats(p, o) && effort(p) <= effort(o)));
  if (!fair.length) return { best: null, others: [] };

  const lowest = Math.min(...fair.map(effort));
  const tied = fair.filter((o) => effort(o) <= lowest + NEAR_TIE);
  const rideTied = tied.includes(ride);
  let pool = tied.filter((o) => o !== ride);
  if (rideTied && liveMatters) pool = pool.filter((o) => o.live); // tie with an unsure time: riding is the safer bet
  const best = pool.sort((a, b) => b.rail - a.rail || a.rideMin - b.rideMin || effort(a) - effort(b))[0] ?? ride;

  // Riding all the way is always shown on its own, so the other options are transit.
  const better = (o, list) => list.every((p) => helps(o, p, weights));
  const pickFrom = fair.filter((o) => o !== best && o !== ride && better(o, [best]));
  // The quickest, or an easier one that arrives within 3 minutes of it.
  const soonest = Math.min(...pickFrom.map((o) => o.elapsedMin));
  const quickest = pickFrom.filter((o) => o.elapsedMin <= soonest + NEAR_TIE).sort((a, b) => effort(a) - effort(b) || a.elapsedMin - b.elapsedMin)[0];
  const easiest = pickFrom.filter((o) => o !== quickest && better(o, [quickest])).sort((a, b) => a.climbFt - b.climbFt || a.rideMin - b.rideMin)[0];
  // Then the easiest trip on another line that's only a little worse, for the day the best one runs late or never comes.
  const shown = [best, quickest, easiest].filter(Boolean), lines = shown.map(linesOf);
  const backup = eligible.filter((o) => !lines.includes(linesOf(o)) && o.elapsedMin <= best.elapsedMin + BACKUP && effort(o) <= effort(best) + BACKUP)
    .sort((a, b) => effort(a) - effort(b))[0];
  return { best, others: [quickest, easiest, backup].filter(Boolean).sort((a, b) => effort(a) - effort(b)) };
}

function laterThan(first, o) {
  const [a, b] = [first, o].map((x) => x.legs.find((l) => l.kind === 'transit'));
  if (b.departAt <= a.departAt) return undefined;
  return { departAt: b.departAt, line: b.line, leaveAt: o.leaveAt, arriveAt: o.arriveAt, live: b.live };
}
