// Live navigation: where the rider is on a trip, what to do next, and when they'll arrive. No page parts here, so it can be tested.
import { project, metresPerUnit } from './geo.js';

const MILE = 1609.34;
const HERE = 30, NEAR_STOP = 60, MOVED_OFF = 150, LOST = 60; // metres
const STALE_MS = 20000; // no location for this long, as in the Link tunnel: go by the clock
const MISSED_MS = 180000;

// How far off a leg's line the rider is, and how far along it, in metres.
export function along(leg, spot) {
  const [px, py] = project(...spot), unit = metresPerUnit(spot[0]), line = leg.points.map((p) => project(...p));
  let total = 0, best = { off: Infinity, at: 0 };
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], dx = line[i][0] - ax, dy = line[i][1] - ay, length = Math.hypot(dx, dy) * unit;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    const off = Math.hypot(px - ax - t * dx, py - ay - t * dy) * unit;
    if (off < best.off) best = { off, at: total + t * length };
    total += length;
  }
  return { ...best, total, left: total - best.at };
}

// The next turn still ahead on a ride or walk. Turns are listed by the engine's own street lengths, so scale them to the drawn line.
export function nextTurn(leg, { at, total }) {
  const listed = leg.steps.reduce((n, s) => n + s.miles, 0) * MILE, scale = listed ? total / listed : 1;
  let reached = 0;
  for (const [i, step] of leg.steps.entries()) {
    const ahead = reached * MILE * scale - at;
    if (ahead > 8) return { step, index: i, miles: ahead / MILE };
    reached += step.miles;
  }
  return null;
}

// Where to begin: the ride or walk the rider is standing on, or the start.
export function begin(option, spot) {
  const i = spot ? option.legs.findIndex((l) => l.kind !== 'transit' && l.points.length > 1 && along(l, spot).off < HERE) : -1;
  return { leg: Math.max(0, i), aboard: false };
}

// Moves on to the next part of the trip when the rider reaches it. It never goes back, so crossing your own path can't confuse it.
export function advance(option, state, spot, now, spotAt = now) {
  let { leg: i, aboard } = state;
  const { legs } = option, fresh = spot && now - spotAt < STALE_MS;
  for (; i < legs.length; i++, aboard = Boolean(legs[i]?.stay)) { // still on the same bus when only its number changes
    const leg = legs[i];
    if (leg.points.length < 2 && leg.kind !== 'transit') continue;
    if (leg.kind === 'transit') {
      if (!fresh) {
        if (now > leg.departAt + 60000) aboard = true;
        if (now > leg.arriveAt + 30000) continue;
        break;
      }
      const p = along(leg, spot);
      if (p.off < 100 && p.at > MOVED_OFF && now > leg.departAt - 120000) aboard = true;
      if (aboard && p.left < NEAR_STOP) continue;
      const next = legs[i + 1];
      if (aboard && next?.points.length > 1 && p.off > 100 && along(next, spot).off < HERE) continue;
      break;
    }
    if (!fresh) break;
    const p = along(leg, spot), next = legs[i + 1];
    if (p.left < (next?.kind === 'transit' ? NEAR_STOP : HERE) && p.off < LOST) continue;
    if (next?.kind === 'transit' && p.off > 100 && now > next.departAt - 120000) { // the location dropped out while boarding
      const q = along(next, spot);
      if (q.off < LOST && q.at > MOVED_OFF) { state = { leg: i + 1, aboard: true }; return advance(option, state, spot, now, spotAt); }
    }
    if (next && next.kind !== 'transit' && next.points.length > 1 && along(next, spot).off + HERE < p.off) continue;
    break;
  }
  return { leg: i, aboard };
}

// What to tell the rider now.
export function guide(option, { leg: i, aboard }, spot, now, spotAt = now) {
  const { legs } = option, leg = legs[i];
  if (!leg) return { kind: 'done', arriveAt: now };
  const fresh = spot && now - spotAt < STALE_MS, p = spot && leg.points.length > 1 ? along(leg, spot) : null;
  let at = now, late = null;
  legs.slice(i).forEach((l, n) => {
    if (l.kind !== 'transit') { at += l.minutes * 60000 * (n === 0 && p ? p.left / p.total : 1); return; }
    if (!(n === 0 && aboard) && at > l.departAt + 30000) late ??= l;
    at = Math.max(at, l.arriveAt);
  });
  const base = { leg, arriveAt: at, late: aboard || leg.kind === 'transit' ? null : late };
  if (leg.kind === 'transit') {
    if (!aboard) return { ...base, kind: now > leg.departAt + MISSED_MS ? 'missed' : 'wait', minutes: Math.max(0, Math.ceil((leg.departAt - now) / 60000)) };
    const ahead = fresh && p.off < 150 ? leg.stops.filter((s) => s.spot && along(leg, s.spot).at > p.at + HERE) : leg.stops.filter((s) => s.at > now);
    return { ...base, kind: 'aboard', stops: ahead.length + 1 };
  }
  if (!p) return { ...base, kind: 'move', miles: leg.miles };
  if (p.off > LOST) return { ...base, kind: 'lost', miles: p.off / MILE };
  const turn = nextTurn(leg, p);
  return turn ? { ...base, kind: 'turn', ...turn } : { ...base, kind: 'move', miles: p.left / MILE };
}
