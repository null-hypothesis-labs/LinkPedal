// A Lime costs money and takes finding, unlocking and parking. So on each stretch it has to beat walking by 5 minutes, or the rider walks.
import { LON_M } from './city.mjs';

export const LIME_SAVES = 5; // minutes
export const LONGEST_WALK = 20; // minutes. Past this, a Lime is taken even if it saves less.
const STRIDE = 80; // metres a minute, the engine's walking speed
const apartM = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * LON_M);

export const minutesOf = (legs) => legs.reduce((n, l) => n + l.minutes, 0);
export const walkInstead = (lime, walk) => Boolean(walk) && minutesOf(walk) <= LONGEST_WALK && minutesOf(walk) - minutesOf(lime) < LIME_SAVES;

// Gives back the trips with each Lime that isn't worth it changed to a walk. Every pair of places is looked up once.
export async function usefulLimes(trips, { from, to, at }, otp) {
  const found = new Map();
  const walk = (a, b) => {
    const key = `${a.stop ?? ''}${a.lat},${a.lon}|${b.stop ?? ''}${b.lat},${b.lon}`;
    if (!found.has(key)) found.set(key, otp.walk({ from: a, to: b, at }));
    return found.get(key);
  };
  return Promise.all(trips.map(async (trip) => {
    if (!trip.legs.some((l) => l.lime)) return trip;
    const legs = [];
    let changed = false;
    for (let i = 0; i < trip.legs.length;) {
      if (trip.legs[i].kind === 'transit') { legs.push(trip.legs[i]); i += 1; continue; }
      let j = i;
      while (j < trip.legs.length && trip.legs[j].kind !== 'transit') j += 1;
      const stretch = trip.legs.slice(i, j);
      const a = i ? trip.legs[i - 1].ends?.off : from, b = j < trip.legs.length ? trip.legs[j].ends?.on : to;
      const far = a && b && apartM(a, b) / STRIDE >= minutesOf(stretch) + LIME_SAVES; // even in a straight line, walking takes too long
      const instead = stretch.some((l) => l.lime) && a && b && !far ? await walk(a, b) : null;
      if (walkInstead(stretch, instead)) { legs.push(...instead); changed = true; } else legs.push(...stretch);
      i = j;
    }
    return changed ? otp.sumUp(legs) : trip;
  }));
}
