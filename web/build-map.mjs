// Builds data/map: small street tiles for drawing the map and grading every block of a ride.
// Run once, and again after the map file changes: npm run map
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { features } from './lib/osm.mjs';
import { Z, UNITS, project } from './public/geo.js';
import { CITY, DATA } from './lib/city.mjs';
import { grade } from './lib/streets.mjs';

const OUT = join(DATA, 'map');
const BOX = CITY.box;
const [X0, Y0] = project(BOX.north, BOX.west), [X1, Y1] = project(BOX.south, BOX.east);
const tiles = new Map();
const far = { water: [], park: [], roads: [], places: [] };
const at = (x, y) => {
  const key = `${x}_${y}`;
  if (!tiles.has(key)) tiles.set(key, { water: [], park: [], roads: [], extra: [], names: [], index: new Map() });
  return tiles.get(key);
};
const units = ([lon, lat]) => project(lat, lon).map(Math.round);

function span(points) {
  let [w, n, e, s] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); n = Math.min(n, y); s = Math.max(s, y); }
  return [w, n, e, s];
}
function* touching([w, n, e, s]) {
  for (let y = Math.floor(Math.max(n, Y0) / UNITS); y <= Math.floor(Math.min(s, Y1) / UNITS); y++) {
    for (let x = Math.floor(Math.max(w, X0) / UNITS); x <= Math.floor(Math.min(e, X1) / UNITS); x++) yield [x, y];
  }
}
// Cuts a polygon to a box, one side at a time.
function clip(ring, [w, n, e, s]) {
  const sides = [[0, w, 1], [0, e, -1], [1, n, 1], [1, s, -1]];
  let out = ring;
  for (const [axis, limit, sign] of sides) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const a = input[(i + input.length - 1) % input.length], b = input[i];
      const inA = (a[axis] - limit) * sign >= 0, inB = (b[axis] - limit) * sign >= 0;
      if (inA !== inB) {
        const t = (limit - a[axis]) / (b[axis] - a[axis]);
        const cut = [Math.round(a[0] + t * (b[0] - a[0])), Math.round(a[1] + t * (b[1] - a[1]))];
        cut[axis] = limit;
        out.push(cut);
      }
      if (inB) out.push(b);
    }
    if (!out.length) return out;
  }
  return out;
}
// Drops points that don't change a line's shape by more than `slack`.
function simplify(points, slack) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = points[i], dx = points[j][0] - ax, dy = points[j][1] - ay, len = Math.hypot(dx, dy);
    let worst = slack, k = -1;
    for (let m = i + 1; m < j; m++) {
      const px = points[m][0] - ax, py = points[m][1] - ay;
      const d = len ? Math.abs(px * dy - py * dx) / len : Math.hypot(px, py);
      if (d > worst) [worst, k] = [d, m];
    }
    if (k > 0) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return points.filter((_, i) => keep[i]);
}
// First point as it is, then steps: smaller files.
function pack(points, ox = 0, oy = 0) {
  const out = [];
  let [lx, ly] = [ox, oy];
  for (const [x, y] of points) { out.push(x - lx, y - ly); [lx, ly] = [x, y]; }
  return out;
}
function addArea(layer, polygons) {
  for (const rings of polygons) {
    const outer = span(rings[0]);
    for (const [x, y] of touching(outer)) {
      const box = [x * UNITS, y * UNITS, (x + 1) * UNITS, (y + 1) * UNITS];
      const cut = rings.map((r) => clip(simplify(r, 2), box)).filter((r) => r.length > 2);
      if (cut.length) at(x, y)[layer].push(cut.map((r) => pack(r, x * UNITS, y * UNITS)));
    }
    if ((outer[2] - outer[0]) * (outer[3] - outer[1]) > 700 * 700) {
      const cut = rings.map((r) => clip(simplify(r, 45), [X0, Y0, X1, Y1].map(Math.round))).filter((r) => r.length > 2);
      if (cut.length) far[layer].push(cut.map((r) => pack(r, Math.round(X0), Math.round(Y0))));
    }
  }
}
const polygonsOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []).map((rings) => rings.map((r) => r.map(units)));

// Puget Sound is mapped only as shorelines with water on the right. Joins them into areas.
function sea(lines) {
  const box = [X0, Y0, X1, Y1].map(Math.round), [w, n, e, s] = box;
  const starts = new Map(lines.map((l) => [String(l[0]), l]));
  const joined = [];
  const used = new Set();
  const ends = new Set(lines.map((l) => String(l.at(-1))));
  for (const first of [...lines.filter((l) => !ends.has(String(l[0]))), ...lines]) {
    if (used.has(first)) continue;
    let chain = [...first], next = first;
    used.add(first);
    while ((next = starts.get(String(chain.at(-1)))) && !used.has(next)) { used.add(next); chain = chain.concat(next.slice(1)); }
    joined.push(chain);
  }
  const islands = joined.filter((c) => String(c[0]) === String(c.at(-1)));
  const pieces = [];
  const inside = ([x, y]) => x > w && x < e && y > n && y < s;
  const edge = (a, b) => { // where the line from a to b crosses the box
    let [lo, hi] = [0, 1];
    for (let i = 0; i < 40; i++) { const t = (lo + hi) / 2; inside([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]) === inside(a) ? (lo = t) : (hi = t); }
    return [Math.round(a[0] + lo * (b[0] - a[0])), Math.round(a[1] + lo * (b[1] - a[1]))];
  };
  for (const c of joined.filter((l) => !islands.includes(l))) {
    let part = inside(c[0]) ? [c[0]] : null;
    for (let i = 1; i < c.length; i++) {
      if (inside(c[i]) && !part) part = [edge(c[i - 1], c[i])];
      if (part) part.push(inside(c[i]) ? c[i] : edge(c[i - 1], c[i]));
      if (part && !inside(c[i])) { pieces.push(part); part = null; }
    }
    if (part) pieces.push(part);
  }
  // Position along the box's edge, clockwise from the top left as drawn on screen.
  const W = e - w, H = s - n, round = 2 * (W + H);
  const along = ([x, y]) => [[Math.abs(y - n), x - w], [Math.abs(x - e), W + y - n], [Math.abs(y - s), W + H + e - x], [Math.abs(x - w), 2 * W + H + s - y]].sort((a, b) => a[0] - b[0])[0][1];
  const corners = [[0, [w, n]], [W, [e, n]], [W + H, [e, s]], [2 * W + H, [w, s]]];
  const rings = [], left = new Set(pieces);
  while (left.size) {
    const first = left.values().next().value;
    let piece = first;
    const ring = [];
    do {
      left.delete(piece);
      ring.push(...piece);
      const from = along(piece.at(-1));
      const ahead = (p) => (p - from + round) % round;
      const next = [first, ...left].sort((a, b) => ahead(along(a[0])) - ahead(along(b[0])))[0];
      const stop = ahead(along(next[0]));
      ring.push(...corners.filter(([p]) => ahead(p) < stop).sort((a, b) => ahead(a[0]) - ahead(b[0])).map(([, c]) => c));
      piece = next;
    } while (piece !== first);
    rings.push(ring);
  }
  return { rings, islands };
}

const trails = new Map(); // name → its metres, and a spot about every 200 metres
function addTrail(name, line) {
  if (!trails.has(name)) trails.set(name, { name, metres: 0, spots: [] });
  const trail = trails.get(name), far = (a, b) => Math.hypot((a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111320);
  line.forEach((p, i) => {
    if (i) trail.metres += far(line[i - 1], p);
    if (trail.spots.every((s) => far(s, p) > 200)) trail.spots.push(p);
  });
}

const tmp = await mkdtemp(join(tmpdir(), 'linkpedal-'));
const shore = [];
let blocks = 0;
try {
  await Promise.all([
    features(tmp, 'roads', ['w/highway', 'w/railway=rail,light_rail,tram'], ({ geometry, properties: t }) => {
      const g = t.highway || t.railway ? grade(t) : null;
      if (!g) return;
      const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates.map((p) => p[0]) : [];
      for (const line of lines) {
        if (g.type === 6 && t.name && !g.hidden && g.paved) addTrail(t.name, line);
        const points = line.map(units);
        blocks++;
        for (const [x, y] of touching(span(points))) {
          const tile = at(x, y);
          let name = 0;
          if (t.name && !g.hidden) {
            if (!tile.index.has(t.name)) tile.index.set(t.name, tile.names.push(t.name));
            name = tile.index.get(t.name);
          }
          tile[g.hidden ? 'extra' : 'roads'].push([g.type, g.forward, g.back, g.paved, name, ...pack(points, x * UNITS, y * UNITS)]);
        }
        if (g.type <= 2 || (g.type === 9 && !t.service)) far.roads.push([g.type, 0, 0, 1, 0, ...pack(simplify(points, 20), Math.round(X0), Math.round(Y0))]);
      }
    }),
    features(tmp, 'water', ['nwr/natural=water', 'nwr/waterway=riverbank,dock'], ({ geometry }) => addArea('water', polygonsOf(geometry))),
    features(tmp, 'parks', ['nwr/leisure=park,golf_course,nature_reserve,garden', 'nwr/landuse=cemetery,forest,recreation_ground', 'nwr/natural=wood'], ({ geometry }) => addArea('park', polygonsOf(geometry))),
    features(tmp, 'names', ['n/place=city,town,suburb,neighbourhood'], ({ geometry, properties: t }) => {
      const [x, y] = units(geometry.coordinates);
      if (t.name && x > X0 && x < X1 && y > Y0 && y < Y1) far.places.push([t.name, { city: 0, town: 0, suburb: 1 }[t.place] ?? 2, x, y]);
    }),
    features(tmp, 'shore', ['w/natural=coastline'], ({ geometry }) => { if (geometry.type === 'LineString') shore.push(geometry.coordinates.map(units)); else shore.push(...polygonsOf(geometry).map((r) => r[0])); }),
  ]);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
far.places.sort((a, b) => a[1] - b[1]);
const { rings, islands } = sea(shore);
addArea('water', rings.map((r) => [r]));

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
let bytes = 0;
const save = (name, data) => { const z = gzipSync(JSON.stringify(data)); bytes += z.length; return writeFile(join(OUT, `${name}.json.gz`), z); };
for (const [key, { water, park, roads, extra, names }] of tiles) {
  await save(key, { water, park, roads, names });
  await save(`${key}.extra`, extra);
}
await save('trails', [...trails.values()].filter((t) => t.metres > 800).map(({ name, spots }) => ({ name, spots: spots.map(([lon, lat]) => [+lat.toFixed(5), +lon.toFixed(5)]) })));
await save('far', { origin: [Math.round(X0), Math.round(Y0)], ...far });
console.log(`${blocks} streets and paths in ${tiles.size} tiles, ${Math.round(bytes / 1e6)} MB; ${rings.length} sea areas, ${islands.length} islands`);
