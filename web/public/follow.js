// Live navigation: where the rider is on a trip, what to do next, and when they'll arrive. No page parts here, so it can be tested.
import { project, unproject, metresPerUnit } from './geo.js';

const MILE = 1609.34;
const AT_DOOR = 25, HERE = 30, NEAR_STOP = 60, MOVED_OFF = 150, LOST = 60; // metres
const STALE_MS = 20000; // no location for this long, as in the Link tunnel: go by the clock
const MISSED_MS = 180000;

const limit = (n, low, high) => Math.min(high, Math.max(low, n));
const apart = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))); // between two directions, in radians

// A leg's line in map units, with the metres ridden at each point.
const shapes = new WeakMap();
function shapeOf(leg) {
  if (!shapes.has(leg)) {
    const unit = metresPerUnit(leg.points[0][0]), line = leg.points.map((p) => project(...p)), reached = [0];
    for (let i = 1; i < line.length; i++) reached.push(reached[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]) * unit);
    shapes.set(leg, { unit, line, reached, total: reached.at(-1) });
  }
  return shapes.get(leg);
}
function nearest({ unit, line, reached }, spot, from = -Infinity, to = Infinity, last = null) {
  const [px, py] = project(...spot);
  let best = { off: Infinity, at: 0 }, least = Infinity;
  for (let i = 1; i < line.length; i++) {
    if (reached[i] < from || reached[i - 1] > to) continue;
    const [ax, ay] = line[i - 1], dx = line[i][0] - ax, dy = line[i][1] - ay;
    const t = limit(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1), off = Math.hypot(px - ax - t * dx, py - ay - t * dy) * unit;
    const at = reached[i - 1] + t * (reached[i] - reached[i - 1]), score = off + (last ? Math.abs(at - last.at) * 0.1 + (last.course !== null && apart(last.course, Math.atan2(dx, -dy)) > 2 ? 15 : 0) : 0);
    if (score < least) { least = score; best = { off, at }; }
  }
  return best;
}

// How far off a leg's line the rider is, and how far along it, in metres. Where the line passes the same place twice, `last` (how far along they were, and which way they were going) picks the right one.
export function along(leg, spot, last = null) {
  const shape = shapeOf(leg), any = nearest(shape, spot), close = last ? nearest(shape, spot, last.at - 40, last.at + 200, last) : any;
  const best = close.off <= any.off + 12 ? close : any;
  return { ...best, total: shape.total, left: shape.total - best.at };
}
function pointAt({ line, reached }, metres) {
  let i = 1;
  while (i < line.length - 1 && reached[i] < metres) i++;
  const t = limit((metres - reached[i - 1]) / (reached[i] - reached[i - 1] || 1), 0, 1);
  return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
}
// Which way the route goes at a point: radians clockwise from north.
export function facing(leg, at) {
  const shape = shapeOf(leg), from = Math.min(at, shape.total - 6), [ax, ay] = pointAt(shape, from), [bx, by] = pointAt(shape, from + 6);
  return Math.atan2(bx - ax, ay - by);
}
// The part of the route between two distances, as [lat, lon] pairs.
export function piece(leg, from, to) {
  const shape = shapeOf(leg);
  return [pointAt(shape, from), ...shape.line.filter((_, i) => shape.reached[i] > from && shape.reached[i] < to), pointAt(shape, to)].map((p) => unproject(...p));
}

// The turns of a ride or walk and how far along each one is. Going straight on is left out, even when the street changes its name.
const turnLists = new WeakMap();
function turnsOf(leg) {
  if (turnLists.has(leg)) return turnLists.get(leg);
  const shape = shapeOf(leg), listed = leg.steps.reduce((n, s) => n + s.miles, 0) * MILE, scale = listed ? shape.total / listed : 1, out = [];
  let reached = 0;
  for (const [index, step] of leg.steps.entries()) {
    if (index && step.turn !== 'continue') { // listed by the engine's own street lengths, so find the corner itself on the drawn line
      const guess = reached * MILE * scale, found = step.at ? nearest(shape, step.at, guess - 80, guess + 80) : null;
      const later = leg.steps.slice(index + 1), named = step.street ? null : later.find((s) => s.street);
      const between = named ? later.slice(0, later.indexOf(named)).reduce((n, s) => n + s.miles, step.miles) : 0;
      out.push({ step, index, at: Math.max(out.at(-1)?.at ?? 0, found?.off < 15 ? found.at : guess), toward: named && between < 0.4 ? named.street : '' });
    }
    reached += step.miles;
  }
  // Left and straight back right within a few steps is only a sidestep, as where a path crosses a street. The rider just goes on.
  const straight = (a, b) => apart(facing(leg, Math.max(0, a.at - 14)), facing(leg, b.at + 14)) < 0.45;
  for (let i = 0; i < out.length - 1; i++) if (out[i + 1].at - out[i].at < 9 && straight(out[i], out[i + 1])) out.splice(i--, 2);
  turnLists.set(leg, out);
  return out;
}

// The next turn still ahead, and the one right after it when they come close together.
export function nextTurn(leg, { at }) {
  const turns = turnsOf(leg), i = turns.findIndex((t) => t.at - at > 8);
  if (i < 0) return null;
  const { step, index, at: corner, toward } = turns[i], after = turns[i + 1];
  return { step, index, corner, toward, metres: corner - at, miles: (corner - at) / MILE, then: after && after.at - corner < 60 ? after : null };
}

// When to speak: once well ahead, once about 20 seconds before, and once about 6 seconds before, so it ends just as the turn comes.
export function callout(was, { key, metres, speed = 0, walking = false }) {
  const pace = Math.max(speed, walking ? 1.2 : 3.5), now = limit(pace * 6, 15, 70), soon = limit(pace * 20, 40, 220);
  if (was?.key === key) {
    const stage = metres <= now ? 3 : metres <= soon ? 2 : 1;
    return stage > was.stage ? { key, stage, say: true } : { ...was, say: false };
  }
  return { key, stage: metres <= now * 1.5 ? 3 : metres <= soon * 1.8 ? 2 : 1, say: true }; // just after another turn, not twice within a few seconds
}

// How the rider is moving, from one location to the next. A phone gives speed and direction itself; a browser may not.
export function motion(was, { latitude: lat, longitude: lon, accuracy = 10, heading, speed }, time) {
  const spot = [lat, lon], gone = (from) => { const [ax, ay] = project(...from), [bx, by] = project(...spot); return { metres: Math.hypot(bx - ax, by - ay) * metresPerUnit(lat), course: Math.atan2(bx - ax, ay - by) }; };
  const step = was && gone(was.spot), seconds = was ? (time - was.time) / 1000 : 0;
  const fast = speed >= 0 && speed !== null ? speed : seconds > 0.2 ? step.metres / seconds : was?.speed ?? 0;
  let { course = null, anchor = spot } = was ?? {};
  const trail = gone(anchor);
  if (Number.isFinite(heading) && heading !== null && fast > 1) { course = (heading * Math.PI) / 180; anchor = spot; } else if (trail.metres > 7) { course = trail.course; anchor = spot; }
  return { spot, time, accuracy, course, anchor, speed: was ? was.speed * 0.6 + fast * 0.4 : fast };
}

// Whether the route goes back the way the rider came.
export const behind = ({ at }, leg, { course, speed }) => course !== null && speed > 1 && apart(course, facing(leg, at)) > 2.4;

// Whether the rider has left the route or is riding it backwards. Two or three locations have to agree, so one bad one doesn't count.
export function stray(was, { off, at }, leg, { course, speed, accuracy, time }) {
  const turned = course !== null && speed > 1 ? apart(course, facing(leg, at)) : 0;
  const kind = off > LOST || (turned > 0.8 && off > Math.max(12, accuracy)) || (turned > 0.4 && off > Math.max(18, accuracy * 1.6)) || off > Math.max(35, accuracy * 1.5) ? 'off' : behind({ at }, leg, { course, speed }) ? 'back' : null;
  if (!kind) return null;
  const { since, from } = was?.kind === kind ? was : { since: time, from: at }, wait = kind === 'back' ? 4000 : turned > 0.8 ? 1500 : turned > 0.4 ? 2500 : 4000;
  return { kind, since, from, sure: time - since >= wait && (kind === 'off' || from - at > 10) }; // riding backwards means losing ground
}

// Where to draw the rider: on the route while they follow it, and where they really are when they don't.
export function pose(leg, p, { spot, course, speed }) {
  if (p && p.off <= 12) {
    const way = facing(leg, p.at);
    if (course === null || speed < 1 || apart(course, way) < 1.05) { const [lat, lon] = unproject(...pointAt(shapeOf(leg), p.at)); return { lat, lon, heading: way }; }
  }
  return { lat: spot[0], lon: spot[1], heading: course };
}

// Where to begin: the ride or walk the rider is standing on, or the start.
export function begin(option, spot) {
  const i = spot ? option.legs.findIndex((l) => l.kind !== 'transit' && l.points.length > 1 && along(l, spot).off < HERE) : -1;
  return { leg: Math.max(0, i), aboard: false };
}

const metresBetween = (a, b) => { const [ax, ay] = project(...a), [bx, by] = project(...b); return Math.hypot(bx - ax, by - ay) * metresPerUnit(a[0]); };
const placed = (p) => [p.lat, p.lon];
const ownBike = (leg) => leg?.kind === 'bike' && !leg.lime;
const rackAt = (option) => (ownBike(option.legs.at(-1)) ? option.end?.rack : null);

// Getting off a bike: standing still for a few seconds, then going on at a walk. Someone still looking for a spot rides on instead.
export function dismount(was, { spot, speed, time }) {
  if (speed > 2.3) return null;
  if (speed < 0.7 && !was?.walked) return { spot, since: was?.since ?? time, time, walked: 0, parked: false };
  if (!was || was.time - was.since < 4000) return null;
  const walked = was.walked || time, gone = metresBetween(was.spot, spot);
  if (gone > 15 && time - walked < 8000) return null; // too quick for a walk
  return { ...was, walked, parked: was.parked || gone > 15 };
}

// Moves on to the next part of the trip when the rider reaches it. It never goes back, so crossing your own path can't confuse it.
// Besides the part they're on, the state says what a map can't: parked, inside the station, out of it again, on board by the clock only.
export function advance(option, state, spot, now, spotAt = now, { speed = 0, walking = false } = {}) {
  let { leg: i, aboard, ...flags } = state;
  const { legs } = option, fresh = spot && now - spotAt < STALE_MS;
  for (; i < legs.length; i++, aboard = Boolean(legs[i]?.stay), flags = {}) { // still on the same bus when only its number changes
    const leg = legs[i], next = legs[i + 1];
    if (leg.points.length < 2 && leg.kind !== 'transit') continue;
    if (leg.kind === 'transit') {
      const lag = flags.lag ?? 0;
      if (!fresh) {
        if (!aboard && leg.ends?.on?.door) flags.inside = true;
        if (!aboard && !flags.hold && now > leg.departAt + 60000) { aboard = true; flags.clock = true; }
        if (aboard && now > leg.arriveAt + lag + 30000) continue;
        break;
      }
      const p = along(leg, spot), door = leg.ends?.on?.door;
      if (p.off < 100 && p.at > MOVED_OFF && now > leg.departAt - 120000) { aboard = true; delete flags.clock; delete flags.hold; }
      if (door && !aboard && (now > leg.departAt || metresBetween(spot, placed(door)) < AT_DOOR)) flags.inside = true;
      if (aboard && p.left < NEAR_STOP) continue;
      if (aboard && next?.points.length > 1 && p.off > 100 && along(next, spot).off < HERE) continue;
      break;
    }
    const door = next?.kind === 'transit' ? next.ends?.on?.door : null, p = spot && along(leg, spot);
    if (!fresh) {
      if (next?.kind === 'transit' && p && p.left < 150 && p.off < 150) continue; // no location so close to the station: they've gone in
      break;
    }
    if (!flags.out && (i === 0 || legs[i - 1].kind !== 'transit' || outside(legs[i - 1], leg, spot, speed))) flags.out = true;
    if (leg.lime) {
      if (p.at > HERE || speed > 2.5) flags.riding = true;
      if (flags.parked || (walking && p.left < 200)) continue;
      if (p.left < HERE && p.off < LOST) flags.near = true; // then they look for a spot, however long it takes
    } else if ((p.left < (next?.kind === 'transit' && !door ? NEAR_STOP : HERE) && p.off < LOST) || (door && p.left < 200 && metresBetween(spot, placed(door)) < AT_DOOR)) continue;
    if (next?.kind === 'transit' && p.off > 100 && now > next.departAt - 120000) { // the location dropped out while boarding
      const q = along(next, spot);
      if (q.off < LOST && q.at > MOVED_OFF) { state = { leg: i + 1, aboard: true }; return advance(option, state, spot, now, spotAt, { speed, walking }); }
    }
    if (!leg.lime && next && next.kind !== 'transit' && next.points.length > 1 && along(next, spot).off + HERE < p.off) continue;
    break;
  }
  if (i >= legs.length && rackAt(option)) {
    if (walking) flags.parked = true;
    if (flags.parked && (!fresh || metresBetween(spot, placed(option.end.to)) < AT_DOOR)) flags.there = true;
  }
  if (legs[i]?.kind !== 'transit' && i > 0 && legs[i - 1]?.kind !== 'transit') delete flags.out; // only worth keeping after a train or bus
  if (i === 0) delete flags.out;
  return { leg: i, aboard, ...flags };
}
// Off the bus or train and out of the station: at the door, on the way ahead, or well away from the platform.
function outside(ride, leg, spot, speed) {
  if (speed > 7) return false; // still on it
  const { off } = ride.ends ?? {}, r = along(ride, spot);
  if (off?.door && metresBetween(spot, placed(off.door)) < AT_DOOR) return true;
  if (speed > 2.5 && r.off < 30 && r.left > 20) return false; // still rolling to the stop
  return along(leg, spot).off < 20 || Boolean(off && metresBetween(spot, placed(off)) > 120);
}

// What to tell the rider now. A goal is a place to walk to: a station door, a rack or the end.
export function guide(option, state, spot, now, spotAt = now, last = null) {
  const { leg: i, aboard } = state, { legs } = option, leg = legs[i];
  const toward = (kind, goal, more) => ({ kind, goal, miles: spot && goal ? metresBetween(spot, placed(goal)) / MILE : 0, ...more });
  if (!leg) {
    const rack = rackAt(option);
    if (!rack || state.there) return { kind: 'done', arriveAt: now };
    return state.parked ? toward('foot', option.end.to, { arriveAt: now + 60000 }) : toward('lock', rack, { arriveAt: now + 60000 });
  }
  const fresh = spot && now - spotAt < STALE_MS, p = spot && leg.points.length > 1 ? along(leg, spot, last) : null, lag = state.lag ?? 0;
  let at = now, late = null;
  legs.slice(i).forEach((l, n) => {
    if (l.kind !== 'transit') { at += l.minutes * 60000 * (n === 0 && p ? p.left / p.total : 1); return; }
    if (!(n === 0 && aboard) && at > l.departAt + 30000) late ??= l;
    at = Math.max(at, l.arriveAt + (n === 0 ? lag : 0));
  });
  const base = { leg, p, arriveAt: at, late: aboard || leg.kind === 'transit' ? null : late }, before = legs[i - 1], next = legs[i + 1];
  if (leg.kind === 'transit') {
    const minutes = Math.max(0, Math.ceil((leg.departAt - now) / 60000)), door = leg.ends?.on?.door;
    if (!aboard && now > leg.departAt + MISSED_MS && !state.hold) return { ...base, kind: 'missed' };
    if (!aboard && fresh && door && !state.inside && metresBetween(spot, placed(door)) >= AT_DOOR && before && now <= leg.departAt) return toward('enter', door, { ...base, minutes, bike: ownBike(before) });
    if (!aboard) return { ...base, kind: 'wait', minutes };
    const ahead = fresh && p.off < 150 ? leg.stops.filter((s) => s.spot && along(leg, s.spot).at > p.at + HERE) : leg.stops.filter((s) => s.at + lag > now);
    return { ...base, kind: 'aboard', stops: ahead.length + 1, clock: Boolean(state.clock) };
  }
  if (!p) return { ...base, kind: 'move', miles: leg.miles };
  if (before?.kind === 'transit' && !leg.stay && !state.out) return toward('exit', before.ends?.off?.door, { ...base, from: before, bike: ownBike(leg) });
  if (leg.lime && state.near) return { ...base, kind: 'park', next };
  if (leg.lime && !state.riding && p.at < HERE && p.off < LOST) return { ...base, kind: 'unlock' };
  if (leg.kind === 'walk' && before?.lime && p.off > HERE && p.off < 300) { // a Lime is seldom left just where the map says
    const goal = next?.ends?.on?.door ?? { lat: leg.points.at(-1)[0], lon: leg.points.at(-1)[1] };
    return toward('foot', goal, { ...base, door: next?.ends?.on?.door ? next : null });
  }
  if (p.off > LOST) return { ...base, kind: 'lost', miles: p.off / MILE };
  const turn = nextTurn(leg, p), door = next?.kind === 'transit' ? next.ends?.on?.door : null;
  return turn ? { ...base, kind: 'turn', ...turn } : { ...base, kind: 'move', miles: p.left / MILE, door, goal: door && p.left < 250 ? door : undefined };
}
