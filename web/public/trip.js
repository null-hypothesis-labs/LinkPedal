// Leave time and arrival, shared by the server and the page.
export const LOAD_BIKE_MIN = 2; // time to get the bike to the platform or on the rack
export const UNSURE_MIN = 2; // extra when the time is only scheduled

// Fills in leaveAt, arriveAt, minutes and live from the trip's legs. Times are epoch milliseconds.
export function setTimes(option) {
  const rides = option.legs.filter((l) => l.kind === 'transit');
  if (!rides.length) return option;
  const [first, last] = [rides[0], rides.at(-1)];
  const before = option.legs.slice(0, option.legs.indexOf(first));
  const after = option.legs.slice(option.legs.indexOf(last) + 1);
  const total = (legs) => legs.reduce((sum, l) => sum + l.minutes, 0);
  const buffer = LOAD_BIKE_MIN + (first.live ? 0 : UNSURE_MIN);
  option.live = first.live;
  option.leaveAt = first.departAt - Math.round((total(before) + buffer) * 60000);
  option.arriveAt = last.arriveAt + Math.round(total(after) * 60000);
  option.minutes = (option.arriveAt - option.leaveAt) / 60000;
  return option;
}

// Applies fresh times to a plan on screen. updates: { [legId]: {departAt, arriveAt, live} | null }
export function retime(option, updates) {
  const legs = option.legs.map((l) => (updates[l.id] ? { ...l, ...updates[l.id] } : l));
  return setTimes({ ...option, legs });
}

// The uphill an option saves next to riding all the way. Going downhill was never work, so it doesn't count.
export function uphillSaved(option, ride) {
  const saved = Math.round((ride.climbFt - option.climbFt) / 10) * 10;
  if (Math.abs(saved) < 30) return { feet: 0, text: 'About as much uphill as riding' };
  return { feet: saved, text: saved > 0 ? 'uphill saved' : 'more uphill than riding' };
}

// The parts of a trip in order, with the waits between them, for drawing to scale.
export function timeline(option) {
  const out = [];
  let clock = option.leaveAt;
  for (const l of option.legs) {
    if (l.kind === 'transit') {
      const wait = (l.departAt - clock) / 60000;
      if (wait >= 1) out.push({ kind: 'wait', minutes: wait });
      out.push({ kind: 'transit', minutes: l.minutes, leg: l });
      clock = l.arriveAt;
    } else {
      clock += l.minutes * 60000;
      if (l.miles <= 0.02) continue; // the last few feet inside a station
      const last = out.at(-1);
      if (last?.kind === l.kind) last.minutes += l.minutes; else out.push({ kind: l.kind, minutes: l.minutes, leg: l });
    }
  }
  return out;
}

// The trip step by step: the places you stop at, with the ride, walk, train, bus or boat between them.
export function itinerary(option) {
  const { legs } = option, steps = [{ kind: 'stop', name: legs[0].from, at: option.leaveAt }];
  legs.forEach((leg, i) => {
    const last = steps.at(-1);
    if (leg.kind === 'transit') {
      if (last.kind === 'stop' && last.name === leg.from) { if (last.leg) last.leaves = leg.departAt; else Object.assign(last, { at: leg.departAt, leg }); } else steps.push({ kind: 'stop', name: leg.from, at: leg.departAt, leg });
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
