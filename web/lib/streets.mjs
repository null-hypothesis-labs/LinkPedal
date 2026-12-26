// Grades streets for riding, and matches a route to the streets it uses.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { UNITS, project, unproject, metresPerUnit } from '../public/geo.js';

// Drawing types: 0 freeway, 1 main, 2 secondary, 3 connector, 4 local, 5 service, 6 bike path, 7 footpath, 9 rail
const TYPES = { motorway: 0, trunk: 0, primary: 1, secondary: 2, tertiary: 3, residential: 4, unclassified: 4, living_street: 4, road: 4, service: 5, track: 5, cycleway: 6, pedestrian: 7, path: 7, footway: 7, bridleway: 7, steps: 7 };
const LOOSE = /unpaved|gravel|dirt|ground|earth|grass|sand|mud|compacted|pebble|woodchip|rock/;
const NONE = 0, SHARED = 1, LANE = 2, PROTECTED = 3;
const LEVEL = { track: PROTECTED, separate: PROTECTED, opposite_track: PROTECTED, lane: LANE, opposite_lane: LANE, shared_lane: SHARED, shared_busway: SHARED, share_busway: SHARED };

// Turns map tags into: type, bike space each way (0 none, 1 shared, 2 lane, 3 protected), paved or not.
export function grade(t) {
  if (t.railway && !t.highway) return t.tunnel === 'yes' && t.railway !== 'light_rail' ? null : { type: 9, forward: 0, back: 0, paved: 1 };
  let type = TYPES[t.highway?.replace('_link', '')];
  if (type === 3 && parseInt(t.maxspeed) <= 20 && /mph/.test(t.maxspeed)) type = 4; // a connector this slow rides like a quiet street
  if (type === undefined || t.area === 'yes' && type !== 7) return null;
  // Paths that engine/seattle/open-paths.sh opened are all paved, whatever it wrote as their surface, and stay foot paths here.
  const paved = t.surface && !t.opened && LOOSE.test(t.surface) ? 0 : 1;
  const forBikes = type === 6 || (type === 7 && !t.opened && (t.bicycle === 'designated' || (t.bicycle === 'yes' && t.footway !== 'sidewalk'))); // a sidewalk with bike signs, like the Fremont Bridge, is a path too
  if (forBikes) return { type: 6, forward: PROTECTED, back: PROTECTED, paved, hidden: t.footway === 'crossing' || t.cycleway === 'crossing' };
  const best = (...keys) => Math.max(NONE, ...keys.map((k) => LEVEL[t[k]] ?? NONE));
  const oneway = t.oneway === 'yes';
  const forward = best('cycleway', 'cycleway:both', 'cycleway:right', ...(oneway ? ['cycleway:left'] : []));
  const back = best('cycleway', 'cycleway:both', 'cycleway:left');
  const hidden = /sidewalk|crossing|traffic_island/.test(t.footway ?? '') || /driveway|parking_aisle|drive-through/.test(t.service ?? '') || t.highway === 'steps';
  return { type, forward, back, paved, hidden };
}

// What the rider meets on a block: path (own space), lane (painted), calm (quiet street), busy, or walk.
export function comfort(type, bike) {
  if (type === 6 || bike === PROTECTED) return 'path';
  if (bike === LANE) return 'lane';
  if (type <= 3) return 'busy';
  return type === 7 ? 'walk' : 'calm';
}

const read = (folder, name) => { const f = join(folder, `${name}.json.gz`); return existsSync(f) ? JSON.parse(gunzipSync(readFileSync(f))) : null; };

const CELL = 64; // units, about 26 m
export function makeStreets(folder) {
  const tiles = new Map();
  function load(x, y) {
    const key = `${x}_${y}`;
    if (tiles.has(key)) return tiles.get(key);
    const cells = new Map();
    for (const [type, forward, back, paved, , ...steps] of [...(read(folder, key)?.roads ?? []), ...(read(folder, `${key}.extra`) ?? [])]) {
      if (type === 9) continue;
      let px = x * UNITS + steps[0], py = y * UNITS + steps[1];
      for (let i = 2; i < steps.length; i += 2) {
        const seg = [px, py, px + steps[i], py + steps[i + 1], type, forward, back, paved];
        [px, py] = [seg[2], seg[3]];
        for (let cy = Math.floor(Math.min(seg[1], seg[3]) / CELL); cy <= Math.floor(Math.max(seg[1], seg[3]) / CELL); cy++) {
          for (let cx = Math.floor(Math.min(seg[0], seg[2]) / CELL); cx <= Math.floor(Math.max(seg[0], seg[2]) / CELL); cx++) {
            const c = `${cx},${cy}`;
            if (cells.has(c)) cells.get(c).push(seg); else cells.set(c, [seg]);
          }
        }
      }
    }
    if (tiles.size > 60) tiles.delete(tiles.keys().next().value);
    tiles.set(key, cells);
    return cells;
  }
  function closest(ax, ay, bx, by) {
    const mx = (ax + bx) / 2, my = (ay + by) / 2, len = Math.hypot(bx - ax, by - ay) || 1;
    const cells = load(Math.floor(mx / UNITS), Math.floor(my / UNITS));
    let best = null, score = 24; // about 10 m
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const s of cells.get(`${Math.floor(mx / CELL) + dx},${Math.floor(my / CELL) + dy}`) ?? []) {
          const sx = s[2] - s[0], sy = s[3] - s[1], l = Math.hypot(sx, sy);
          if (!l) continue;
          const t = Math.max(0, Math.min(1, ((mx - s[0]) * sx + (my - s[1]) * sy) / (l * l)));
          const way = ((bx - ax) * sx + (by - ay) * sy) / (l * len); // 1 same way, -1 the other way
          const d = Math.hypot(mx - s[0] - t * sx, my - s[1] - t * sy) + (1 - Math.abs(way)) * (len > 6 ? 40 : 5);
          if (d < score) [score, best] = [d, comfortOf(s, way > 0)];
        }
      }
    }
    return best;
  }
  const comfortOf = (s, forward) => ({ kind: comfort(s[4], forward ? s[5] : s[6]), paved: Boolean(s[7]) });

  // The closest street a bike can start from. The middle of a stadium or a big park isn't on one.
  function toStreet(place) {
    const [x, y] = project(place.lat, place.lon), reach = 400 / metresPerUnit(place.lat);
    let best = null, score = reach;
    const seen = new Set();
    for (let ring = 0; ring * CELL < Math.min(score + CELL, reach); ring++) {
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dx = -ring; dx <= ring; dx += Math.abs(dy) === ring ? 1 : 2 * ring || 1) {
          const cx = Math.floor(x / CELL) + dx, cy = Math.floor(y / CELL) + dy;
          for (const s of load(Math.floor((cx * CELL) / UNITS), Math.floor((cy * CELL) / UNITS)).get(`${cx},${cy}`) ?? []) {
            if (seen.has(s) || s[4] === 0 || s[4] === 7) continue;
            seen.add(s);
            const sx = s[2] - s[0], sy = s[3] - s[1];
            const t = Math.max(0, Math.min(1, ((x - s[0]) * sx + (y - s[1]) * sy) / (sx * sx + sy * sy || 1)));
            const px = s[0] + t * sx, py = s[1] + t * sy;
            const d = Math.hypot(x - px, y - py) + (s[4] === 5 || !s[7] ? 60 : 0); // rather a real street than a service road or a dirt path
            if (d < score) [score, best] = [d, [px, py]];
          }
        }
      }
    }
    if (!best) return place;
    const [lat, lon] = unproject(...best);
    return { lat, lon };
  }

  // Splits a line of [lat, lon] points into stretches with the same riding conditions.
  function describe(points) {
    const runs = [];
    let matched = 0, total = 0;
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = project(...points[i - 1]), [bx, by] = project(...points[i]);
      const miles = (Math.hypot(bx - ax, by - ay) * metresPerUnit(points[i][0])) / 1609.34;
      const found = closest(ax, ay, bx, by);
      total += miles;
      if (found) matched += miles;
      const last = runs.at(-1);
      const { kind, paved } = found ?? last ?? { kind: 'calm', paved: true };
      if (last && last.kind === kind && last.paved === paved) { last.to = i; last.miles += miles; } else runs.push({ kind, paved, from: i - 1, to: i, miles });
    }
    return { runs, matched: total ? matched / total : 1 };
  }
  // Named trails with a spot every few hundred feet, from build-map.mjs.
  let trails;
  return { describe, toStreet, trails: () => (trails ??= read(folder, 'trails') ?? []) };
}
