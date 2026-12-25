// Reads things out of the OpenStreetMap file with osmium, one at a time.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const MAP = join(import.meta.dirname, '../../engine/seattle.osm.pbf');

export async function features(tmp, name, filters, onFeature) {
  const file = join(tmp, `${name}.pbf`);
  await promisify(execFile)('osmium', ['tags-filter', '--no-progress', MAP, ...filters, '-o', file]);
  const child = spawn('osmium', ['export', '--no-progress', file, '-f', 'geojsonseq'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const done = new Promise((ok, bad) => child.on('close', (code) => (code ? bad(new Error(`osmium export failed (${code})`)) : ok())));
  for await (const line of createInterface({ input: child.stdout })) {
    const json = line.replace('\x1e', '');
    if (json) onFeature(JSON.parse(json));
  }
  await done;
}
