// Builds data/parking.json: the bike parking on the map that anyone can use.
// Run once, and again after the map file changes: npm run parking
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { features } from './lib/osm.mjs';
import { parkingSpot } from './lib/parking.mjs';
import { DATA } from './lib/city.mjs';

const tmp = await mkdtemp(join(tmpdir(), 'linkpedal-')), spots = [];
try {
  await features(tmp, 'parking', ['nwr/amenity=bicycle_parking'], (f) => { const s = parkingSpot(f); if (s) spots.push(s); });
} finally { await rm(tmp, { recursive: true, force: true }); }
await mkdir(DATA, { recursive: true });
await writeFile(join(DATA, 'parking.json'), JSON.stringify(spots));
console.log(`${spots.length} places to lock a bike`);
