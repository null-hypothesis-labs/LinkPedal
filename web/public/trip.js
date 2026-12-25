// Leave time and arrival, shared by the server and the page.
export const BOARD_MIN = 1; // from the street to the platform or stop

// Fills in leaveAt, arriveAt, minutes and live from the trip's legs. Times are epoch milliseconds.
export function setTimes(option) {
  const rides = option.legs.filter((l) => l.kind === 'transit');
  if (!rides.length) return option;
  const [first, last] = [rides[0], rides.at(-1)];
  const before = option.legs.slice(0, option.legs.indexOf(first));
  const after = option.legs.slice(option.legs.indexOf(last) + 1);
  const total = (legs) => legs.reduce((sum, l) => sum + l.minutes, 0);
  option.live = first.live;
  option.leaveAt = first.departAt - Math.round((total(before) + BOARD_MIN) * 60000);
  option.arriveAt = last.arriveAt + Math.round(total(after) * 60000);
  option.minutes = (option.arriveAt - option.leaveAt) / 60000;
  return option;
}

// Applies fresh times to a plan on screen. updates: { [legId]: {departAt, arriveAt, live} | null }
export function retime(option, updates) {
  const legs = option.legs.map((l) => (updates[l.id] ? { ...l, ...updates[l.id] } : l));
  return setTimes({ ...option, legs });
}

// The trip's legs without the tiny rides between two buses or trains: those are just a change. Picking up a Lime always counts.
const CHANGE_MIN = { stop: 1.5, station: 2 }; // from one bus to another, or where a train or boat is involved
export function mainLegs({ legs }) {
  const out = [];
  let between = [];
  for (const leg of legs) {
    if (leg.kind !== 'transit') { between.push(leg); continue; }
    const change = out.length && out.at(-1).kind === 'transit' && !between.some((l) => l.lime) && between.reduce((n, l) => n + l.minutes, 0) < CHANGE_MIN[[out.at(-1), leg].every((l) => l.service === 'Bus') ? 'stop' : 'station'];
    out.push(...(change ? [] : between), leg);
    between = [];
  }
  return [...out, ...between];
}

// The moving parts of a trip in order, for drawing to scale by time. Waits are left out.
export function parts(option) {
  const out = [];
  for (const leg of mainLegs(option)) {
    if (leg.kind !== 'transit' && leg.miles <= 0.02) continue; // the last few feet inside a station
    const last = out.at(-1);
    if (last && last.kind === leg.kind && leg.kind !== 'transit') { last.minutes += leg.minutes; last.legs.push(leg); } else out.push({ kind: leg.kind, minutes: leg.minutes, leg, legs: [leg] });
  }
  return out;
}

// The trip step by step: the places you stop at, with the ride, walk, train, bus or boat between them.
export function itinerary(option) {
  const legs = mainLegs(option), steps = [{ kind: 'stop', name: legs[0].from, at: option.leaveAt }];
  legs.forEach((leg, i) => {
    const last = steps.at(-1);
    if (leg.kind === 'transit') {
      if (legs[i - 1]?.kind === 'transit') { last.leaves = leg.departAt; if (last.name !== leg.from) last.changeAt = leg.from; } else if (last.kind === 'stop' && last.name === leg.from) { if (last.leg) last.leaves = leg.departAt; else Object.assign(last, { at: leg.departAt, leg }); } else steps.push({ kind: 'stop', name: leg.from, at: leg.departAt, leg });
      steps.push({ kind: 'transit', leg }, { kind: 'stop', name: leg.to, at: leg.arriveAt, leg });
    } else {
      const inside = leg.miles <= 0.02 && [legs[i - 1], legs[i + 1]].some((l) => l && l.kind !== 'transit'); // the last few feet inside a station
      if (!inside) steps.push({ kind: leg.kind, leg });
    }
  });
  if (steps.at(-1).kind !== 'stop') steps.push({ kind: 'stop', name: legs.at(-1).to, at: option.arriveAt });
  return steps;
}

// True when a delay breaks a transfer: the next ride leaves before the rider can reach it.
export function brokenTransfer(option) {
  let ready = null;
  for (const l of option.legs) {
    if (l.kind === 'transit') {
      if (ready !== null && l.departAt < ready) return true;
      ready = l.arriveAt;
    } else if (ready !== null) ready += l.minutes * 60000;
  }
  return false;
}
