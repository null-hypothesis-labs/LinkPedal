// Builds data/stations.json: the ways into each train station.
// Run once, and again after new schedules arrive: npm run stations
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doorsByPlatform, readCsv } from './lib/stations.mjs';
import { DATA, ENGINE } from './lib/city.mjs';

const all = {};
for (const { feedId, source } of JSON.parse(readFileSync(join(ENGINE, 'build-config.json'), 'utf8')).transitFeeds) {
  const text = execFileSync('unzip', ['-p', join(ENGINE, source), 'stops.txt'], { encoding: 'utf8', maxBuffer: 1e8 });
  Object.assign(all, doorsByPlatform(readCsv(text), feedId));
}
mkdirSync(DATA, { recursive: true });
writeFileSync(join(DATA, 'stations.json'), JSON.stringify(all));
console.log(`Ways in for ${Object.keys(all).length} platforms`);
