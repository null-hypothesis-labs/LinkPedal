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

// What an option gains or costs next to riding all the way, in words. mode: 'now', 'depart' or 'arrive'.
export function compared(option, ride, mode, now) {
  const rideEnds = mode === 'now' ? now + ride.minutes * 60000 : ride.arriveAt;
  const later = Math.round((mode === 'arrive' ? ride.leaveAt - option.leaveAt : option.arriveAt - rideEnds) / 60000);
  const time = Math.abs(later) < 2 ? 'Same time as riding' : mode === 'arrive' ? `Leave ${Math.abs(later)} min ${later > 0 ? 'earlier' : 'later'} than riding` : `${Math.abs(later)} min ${later > 0 ? 'later' : 'sooner'} than riding`;
  const flatter = Math.round((ride.climbFt - option.climbFt) / 10) * 10;
  return Math.abs(flatter) < 20 ? time : `${time}, ${Math.abs(flatter)} ft ${flatter > 0 ? 'less' : 'more'} climbing`;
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
