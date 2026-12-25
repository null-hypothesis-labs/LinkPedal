// Finds where the rider is along a trip, and the next turn still ahead.
import { project, metresPerUnit } from './geo.js';

// Gives the leg, how far off the route they are in metres, and the miles to the next turn (or to the end of the leg).
export function whereOnRoute(option, spot) {
  const [px, py] = project(spot.lat, spot.lon), unit = metresPerUnit(spot.lat);
  let best = null;
  for (const leg of option.legs) {
    const line = leg.points.map((p) => project(...p));
    let along = 0;
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1], dx = line[i][0] - ax, dy = line[i][1] - ay, length = Math.hypot(dx, dy) * unit;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      const off = Math.hypot(px - ax - t * dx, py - ay - t * dy) * unit;
      const score = off + (leg.kind === 'transit' ? 15 : 0); // beside a station, assume they're still riding
      if (!best || score < best.score) best = { leg, off, score, along: along + t * length };
      along += length;
    }
    if (best?.leg === leg) best.total = along;
  }
  if (!best) return null;
  const { leg, off, along, total } = best;
  if (leg.kind === 'transit') return { leg, off };
  // Turns are listed by the engine's own street lengths, so scale them to the drawn line.
  const listed = leg.steps.reduce((n, s) => n + s.miles, 0) * 1609.34, scale = listed ? total / listed : 1;
  let reached = 0;
  for (const step of leg.steps) {
    const ahead = reached * 1609.34 * scale - along;
    if (ahead > 8) return { leg, off, step, miles: ahead / 1609.34 };
    reached += step.miles;
  }
  return { leg, off, miles: Math.max(0, total - along) / 1609.34 };
}
