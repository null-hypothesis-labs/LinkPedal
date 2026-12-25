// Builds data/places.tsv, the local place search, from the OpenStreetMap file.
// Run once, and again after the map file changes: npm run places
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);
const here = import.meta.dirname;
const MAP = join(here, '../engine/seattle.osm.pbf');

// Which tag makes a named thing worth finding, its label, and how high it ranks.
const KINDS = [
  ['railway', (v) => (v === 'station' ? ['Station', 9] : null)],
  ['aeroway', (v) => (v === 'aerodrome' ? ['Airport', 8] : null)],
  ['place', (v) => (['neighbourhood', 'suburb', 'quarter', 'city', 'town'].includes(v) ? ['Neighborhood', 7] : null)],
  ['tourism', (v) => [v === 'hotel' ? 'Hotel' : 'Attraction', 5]],
  ['amenity', (v) => (NOT_PLACES.has(v) ? null : [label(v), /university|college|hospital|library|marketplace/.test(v) ? 6 : 4])],
  ['leisure', (v) => [label(v), v === 'park' || v === 'stadium' ? 6 : 3]],
  ['shop', (v) => [v === 'yes' ? 'Shop' : label(v), 4]],
  ['healthcare', (v) => [label(v), 3]],
  ['office', () => ['Office', 3]],
  ['historic', () => ['Landmark', 3]],
  ['natural', (v) => (v === 'beach' || v === 'peak' ? [label(v), 5] : null)],
  ['landuse', (v) => (v === 'retail' || v === 'commercial' ? ['Shopping area', 5] : null)],
  ['craft', (v) => [label(v), 2]],
  ['building', () => ['Building', 2]],
];
const NOT_PLACES = new Set(['parking', 'parking_space', 'parking_entrance', 'bicycle_parking', 'bench', 'waste_basket', 'vending_machine', 'atm', 'letter_box', 'post_box', 'charging_station', 'toilets', 'drinking_water', 'bicycle_rental']);

function label(v) {
  const s = v.split(';')[0].replaceAll('_', ' ');
  return s === 'yes' ? 'Place' : s[0].toUpperCase() + s.slice(1);
}
function kindOf(tags) {
  for (const [key, fn] of KINDS) {
    if (tags[key]) {
      const k = fn(tags[key]);
      if (k) return k;
    }
  }
  return null;
}
function center(geometry) {
  let [w, s, e, n] = [180, 90, -180, -90];
  (function walk(c) {
    if (typeof c[0] === 'number') {
      w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]);
    } else c.forEach(walk);
  })(geometry.coordinates);
  return [(s + n) / 2, (w + e) / 2];
}
const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 75000);
const clean = (s) => s.replace(/\s+/g, ' ').trim();

async function features(tmp, name, filters, onFeature) {
  const file = join(tmp, `${name}.pbf`);
  await run('osmium', ['tags-filter', '--no-progress', MAP, ...filters, '-o', file]);
  const child = spawn('osmium', ['export', '--no-progress', file, '-f', 'geojsonseq'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const done = new Promise((ok, bad) => child.on('close', (code) => (code ? bad(new Error(`osmium export failed (${code})`)) : ok())));
  for await (const line of createInterface({ input: child.stdout })) {
    const json = line.replace('\x1e', '');
    if (json) onFeature(JSON.parse(json));
  }
  await done;
}

const tmp = await mkdtemp(join(tmpdir(), 'linkpedal-'));
const addresses = new Map();
const named = [];
try {
  await Promise.all([
    features(tmp, 'addresses', ['nwr/addr:housenumber'], ({ geometry, properties: t }) => {
      if (!t['addr:housenumber'] || !t['addr:street']) return;
      const name = clean(`${t['addr:housenumber']} ${t['addr:street']}`);
      const city = clean(t['addr:city'] ?? '');
      const at = center(geometry);
      const same = addresses.get(name.toLowerCase()) ?? [];
      const twin = same.find((a) => metres(a.at, at) < 300); // often mapped as both a building and a shop
      if (twin) twin.city ||= city;
      else addresses.set(name.toLowerCase(), [...same, { name, city, at }]);
    }),
    features(tmp, 'named', ['nwr/name'], ({ geometry, properties: t }) => {
      if (!t.name || t.highway || t.public_transport === 'platform' || t.public_transport === 'stop_position') return;
      const kind = kindOf(t);
      if (!kind) return;
      const street = t['addr:street'] ? clean(`${t['addr:housenumber'] ?? ''} ${t['addr:street']}`) : '';
      const alias = clean([t.alt_name, t.short_name, t.old_name, t.iata].filter(Boolean).join(' '));
      named.push({ name: clean(t.name), kind: kind[0], rank: kind[1], street, alias, at: center(geometry) });
    }),
  ]);
} finally {
  await rm(tmp, { recursive: true, force: true });
}

const areas = named.filter((p) => p.kind === 'Neighborhood');
const rows = [];
const kept = new Map();
for (const p of named.sort((a, b) => b.rank - a.rank)) {
  const same = kept.get(p.name.toLowerCase()) ?? [];
  if (same.some((q) => metres(p.at, q.at) < 250)) continue; // the same place mapped twice
  kept.set(p.name.toLowerCase(), [...same, p]);
  let near = '';
  if (p.kind !== 'Neighborhood') {
    let best = 2000;
    for (const a of areas) {
      const d = metres(p.at, a.at);
      if (d < best) [best, near] = [d, a.name];
    }
  }
  rows.push([p.name, [p.street, near].filter(Boolean).join(', '), p.kind, p.at[0].toFixed(5), p.at[1].toFixed(5), p.rank, p.alias]);
}
const places = rows.length;
for (const { name, city, at } of [...addresses.values()].flat()) rows.push([name, city, 'Address', at[0].toFixed(5), at[1].toFixed(5), 1, '']);
await mkdir(join(here, 'data'), { recursive: true });
await writeFile(join(here, 'data/places.tsv'), rows.map((r) => r.join('\t')).join('\n') + '\n');
console.log(`${places} places and ${rows.length - places} addresses saved`);
