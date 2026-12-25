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
