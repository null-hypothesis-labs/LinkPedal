// The GLYDE Link web server: the page, place search, and trip plans.
// Typed addresses and locations are never logged or stored.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { loadSearch } from './lib/places.mjs';
import { makeFeeds } from './lib/feeds.mjs';
import { makeLimes } from './lib/limes.mjs';
import { makeOtp } from './lib/otp.mjs';
import { makeParking } from './lib/parking.mjs';
import { makeElevators } from './lib/elevators.mjs';
import { makeStations } from './lib/stations.mjs';
import { plan, skippedHill, inArea } from './lib/plan.mjs';
import { makeStreets } from './lib/streets.mjs';
import { fromCity } from './lib/time.mjs';
import { CITY, DATA, ENGINE } from './lib/city.mjs';

const here = import.meta.dirname;
const FILES = { '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/icon.png': ['icon.png', 'image/png'] };
for (const f of ['app.js', 'dom.js', 'follow.js', 'geo.js', 'hill.js', 'map.js', 'scene.js', 'trip.js']) FILES[`/${f}`] = [f, 'text/javascript'];
const HEADERS = {
  'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
class BadRequest extends Error {}

function readPoint(p) {
  if (typeof p?.lat !== 'number' || typeof p?.lon !== 'number' || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) throw new BadRequest('Pick a start and an end.');
  return { lat: p.lat, lon: p.lon };
}
function readWhen(w) {
  if (w?.mode === 'depart' || w?.mode === 'arrive') {
    const at = fromCity(String(w.time ?? ''));
    if (at === null) throw new BadRequest('Pick a date and time.');
    return { mode: w.mode, at };
  }
  return { mode: 'now' };
}
const readBike = (b) => (b === 'ebike' || (b === 'lime' && CITY.sharedBikes) ? b : 'bike');
const KINDS = Object.keys(CITY.transit);
const readTransit = (t) => (Array.isArray(t) ? KINDS.filter((k) => t.includes(k)) : KINDS);
async function readBody(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 20000) throw new BadRequest('That request is too large.');
  }
  try { return JSON.parse(text) ?? {}; } catch { throw new BadRequest('That request isn’t readable.'); }
}

export function makeServer({ search, otp, feedTimes, limes, streets, racks, elevators, stations }) {
  const api = {
    '/api/search': async ({ text, near }) => ({
      places: search(String(text ?? '').slice(0, 100), near && inArea(readPoint(near)) ? readPoint(near) : undefined),
    }),
    '/api/near': async ({ at }) => search.nameOf(readPoint(at)),
    '/api/plan': ({ from, to, when, bike, transit, maxTransfers }) => plan({
      from: readPoint(from), to: readPoint(to), when: readWhen(when), bike: readBike(bike), transit: readTransit(transit), transfers: [0, 1, 2, 3].includes(maxTransfers) ? maxTransfers : Infinity,
    }, { otp, feedTimes, streets, racks, elevators, stations }),
    '/api/hill': ({ from, to, bike }) => skippedHill({ from: readPoint(from), to: readPoint(to), bike: readBike(bike) }, { otp, streets }),
    '/api/refresh': async ({ ids }) => {
      if (!Array.isArray(ids) || !ids.length || ids.length > 6 || !ids.every((id) => /^[\w+/=-]{1,600}$/.test(id))) throw new BadRequest('Nothing to refresh.');
      const now = Date.now();
      return { updates: await otp.refresh(ids, await feedTimes(now), now), at: now };
    },
  };
  return createServer(async (req, res) => {
    const send = (code, type, body) => res.writeHead(code, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` }).end(body);
    const json = (code, data) => send(code, 'application/json', JSON.stringify(data));
    const path = req.url.split('?')[0];
    try {
      if (req.method === 'POST' && Object.hasOwn(api, path)) return json(200, await api[path](await readBody(req)));
      if (req.method === 'GET' && Object.hasOwn(FILES, path)) return send(200, FILES[path][1], await readFile(join(here, 'public', FILES[path][0])));
      if (req.method === 'GET' && path === '/city.js') return send(200, 'text/javascript', `export const CITY = ${JSON.stringify(CITY)};`);
      if (req.method === 'GET' && CITY.sharedBikes && (path === '/limes' || path === '/limes/engine')) {
        const lists = await limes().catch(() => null);
        if (!lists) return json(503, { problem: 'Lime isn’t answering.' });
        return res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }).end(path === '/limes' ? lists.map : lists.engine);
      }
      const tile = req.method === 'GET' && path.match(/^\/map\/(far|\d{1,5}_\d{1,5})$/);
      if (tile) {
        const data = await readFile(join(DATA, 'map', `${tile[1]}.json.gz`)).catch(() => null);
        if (!data) return json(404, { problem: 'Outside the map.' });
        return res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'max-age=3600' }).end(data);
      }
      return json(404, { problem: 'Not found.' });
    } catch (error) {
      if (error instanceof BadRequest) return json(400, { problem: error.message });
      console.error(path, error.cause?.code ?? error.name, error.cause ? '' : error.message);
      return json(503, { problem: 'The trip engine isn’t answering. Check that it’s running, then try again.' });
    }
  });
}

if (import.meta.main) {
  const index = join(DATA, 'places.tsv');
  if (!existsSync(index) || !existsSync(join(DATA, 'map/far.json.gz'))) {
    console.error('The map data is missing. Run: npm run places, then npm run map');
    process.exit(1);
  }
  const port = Number(process.env.PORT ?? CITY.ports.page);
  const host = process.env.HOST ?? '127.0.0.1'; // only this computer, unless HOST says otherwise
  const config = join(ENGINE, 'router-config.json');
  const feedTimes = makeFeeds(config);
  const otp = makeOtp(process.env.OTP_URL ?? `http://localhost:${CITY.ports.engine}/otp/transmodel/v3`);
  makeServer({ search: loadSearch(index), otp, feedTimes, limes: makeLimes(), streets: makeStreets(join(DATA, 'map')), racks: makeParking(join(DATA, 'parking.json')), elevators: makeElevators(), stations: makeStations(join(DATA, 'stations.json')) }).listen(port, host, () => {
    console.log(`GLYDE Link ${CITY.name} is at http://localhost:${port}/`);
    if (host === '0.0.0.0') console.log(`On a phone on the same Wi-Fi: http://${hostname().replace(/\.local$/, '')}.local:${port}/`);
  });
}
