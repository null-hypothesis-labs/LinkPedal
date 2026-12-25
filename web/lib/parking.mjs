// Where to lock a bike near the end of a trip. From OpenStreetMap: it knows where the racks are, not whether one is free.
import { existsSync, readFileSync } from 'node:fs';

const CLOSED = /^(private|no|customers|permit|employees|residents|students)$/;
const NEAR = 400, MOST = 3, TOGETHER = 15; // metres from the door, how many to show, and how close racks count as one place
const metres = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));

// A map feature as [lat, lon, spaces or 0], or null if it isn't for everyone.
export function parkingSpot({ geometry, properties: t }) {
  if (CLOSED.test(t.access ?? '')) return null;
  let at = geometry.coordinates;
  while (Array.isArray(at[0])) at = Array.isArray(at[0][0]) ? at[0] : at.slice(0, -1).reduce(([x, y], p, _, all) => [x + p[0] / all.length, y + p[1] / all.length], [0, 0]);
  const spaces = Number.parseInt(t.capacity, 10);
  return [Number(at[1].toFixed(5)), Number(at[0].toFixed(5)), spaces > 0 ? spaces : 0];
}

export function makeParking(file) {
  const spots = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  return (place) => {
    const places = [];
    for (const [lat, lon, spaces] of spots) {
      const spot = { lat, lon, spaces, metres: Math.round(metres(place, { lat, lon })) };
      if (spot.metres <= NEAR) places.push(spot);
    }
    const kept = [];
    for (const spot of places.sort((a, b) => a.metres - b.metres)) {
      const same = kept.find((k) => metres(k, spot) <= TOGETHER);
      if (same) same.spaces += spot.spaces; else if (kept.length < MOST) kept.push(spot);
    }
    return kept;
  };
}
