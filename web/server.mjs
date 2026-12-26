// The GLYDE Link web server: the page, place search, and trip plans.
// Typed addresses and locations are never logged or stored.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { loadSearch } from './lib/places.mjs';
import { makeFeeds } from './lib/feeds.mjs';
import { makeLimes } from './lib/limes.mjs';
import { makeGate, Busy } from './lib/gate.mjs';
import { makeLimit } from './lib/limits.mjs';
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
const BEAT_MS = 5000;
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

export function makeServer({ search, gate = makeGate(), otp, feedTimes, limes, streets, racks, elevators, stations }) {
  const api = {
    '/api/search': async ({ text, near }) => ({
      places: search(String(text ?? '').slice(0, 100), near && inArea(readPoint(near)) ? readPoint(near) : undefined),
    }),
    '/api/near': async ({ at }) => search.nameOf(readPoint(at)),
    '/api/plan': ({ from, to, when, bike, transit, maxTransfers }, first) => plan({
      from: readPoint(from), to: readPoint(to), when: readWhen(when), bike: readBike(bike), transit: readTransit(transit), transfers: [0, 1, 2, 3].includes(maxTransfers) ? maxTransfers : Infinity,
    }, { otp, feedTimes, streets, racks, elevators, stations, first, later: gate.later, over: gate.over }),
    '/api/hill': ({ from, to, bike }) => skippedHill({ from: readPoint(from), to: readPoint(to), bike: readBike(bike) }, { otp, streets }),
    '/api/refresh': async ({ ids }) => {
      if (!Array.isArray(ids) || !ids.length || ids.length > 6 || !ids.every((id) => /^[\w+/=-]{1,600}$/.test(id))) throw new BadRequest('Nothing to refresh.');
      const now = Date.now();
      return { updates: await otp.refresh(ids, await feedTimes(now), now), at: now };
    },
  };
  // Planning is the heavy one. Looking up places happens on every few letters, so it gets more.
  const heavy = makeLimit({ burst: 60, perSecond: 1 }), light = makeLimit({ burst: 300, perSecond: 30 });
  // Caddy, on the same machine, says who is asking. It doesn't pass on what a visitor claims.
  const visitor = (req) => (/^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress) && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
  const server = createServer(async (req, res) => {
    const send = (code, type, body, more) => res.writeHead(code, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8`, ...more }).end(body);
    const json = (code, data, more) => send(code, 'application/json', JSON.stringify(data), more);
    // Only sent again when it has changed.
    const file = (type, body) => {
      const tag = `"${createHash('sha1').update(body).digest('base64url')}"`;
      return req.headers['if-none-match']?.replace('W/', '') === tag ? res.writeHead(304, { ...HEADERS, ETag: tag }).end() : send(200, type, body, { ETag: tag });
    };
    const path = req.url.split('?')[0];
    let line = null, beat = null, answered = false;
    try {
      if (req.method === 'POST' && Object.hasOwn(api, path)) {
        const plans = path === '/api/plan' || path === '/api/hill', wait = (plans ? heavy : light)(visitor(req));
        if (wait) return json(429, { problem: 'That’s a lot of searches. Wait a moment, then try again.' }, { 'Retry-After': wait });
        const asked = await readBody(req);
        if (!plans) return json(200, await api[path](asked));
        const left = new AbortController();
        res.on('close', () => { if (!res.writableFinished) left.abort(); });
        // A page that can take the answer in two parts gets the main one first, each on a line of its own.
        // Until then it hears every few seconds how many trips are ahead, or a phone hangs up after a minute of silence.
        const key = path + JSON.stringify(asked);
        if (req.headers.accept === 'application/x-ndjson') {
          line = (data) => {
            if (!res.headersSent) res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8' });
            res.write(`${JSON.stringify(data)}\n`);
          };
          beat = setInterval(() => line(answered ? {} : { ahead: gate.ahead(key) }), BEAT_MS);
        }
        const answer = await gate.trip(key, (first) => api[path](asked, first), { signal: left.signal, first: line && ((main) => { answered = true; line(main); }) });
        return line ? (line(answer), res.end()) : json(200, answer);
      }
      if (req.method === 'GET' && Object.hasOwn(FILES, path)) return file(FILES[path][1], await readFile(join(here, 'public', FILES[path][0])));
      // How it's going, in numbers only. Caddy keeps it private.
      if (req.method === 'GET' && path === '/health') return json(gate.counts().resting ? 503 : 200, gate.counts());
      if (req.method === 'GET' && path === '/city.js') return file('text/javascript', `export const CITY = ${JSON.stringify(CITY)};`);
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
      if (res.destroyed) return; // they left
      if (answered) return res.end(); // they have the main answer
      const fail = (code, problem, wait) => (res.headersSent ? res.end(`${JSON.stringify({ problem, failed: code })}\n`) : json(code, { problem }, wait && { 'Retry-After': wait }));
      if (error instanceof BadRequest) return fail(400, error.message);
      if (error instanceof Busy) return fail(503, 'A lot of people are planning trips right now. Try again in a minute.', 5);
      console.error(path, error.name, error.cause?.cause?.code ?? error.cause?.code ?? error.message);
      return fail(503, 'We couldn’t plan that trip. Try again in a minute.', 3);
    } finally { clearInterval(beat); }
  });
  server.requestTimeout = 15000; // to send the question, not to wait for the answer
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 150000; // longer than Caddy keeps a connection, or it could use one that was just closed
  return server;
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
  const gate = makeGate();
  const otp = makeOtp(process.env.OTP_URL ?? `http://localhost:${CITY.ports.engine}/otp/transmodel/v3`, { gate });
  const server = makeServer({ search: loadSearch(index), gate, otp, feedTimes, limes: makeLimes(), streets: makeStreets(join(DATA, 'map')), racks: makeParking(join(DATA, 'parking.json')), elevators: makeElevators(), stations: makeStations(join(DATA, 'stations.json')) }).listen(port, host, () => {
    console.log(`GLYDE Link ${CITY.name} is at http://localhost:${port}/`);
    if (host === '0.0.0.0') console.log(`On a phone on the same Wi-Fi: http://${hostname().replace(/\.local$/, '')}.local:${port}/`);
  });
  // A line in the log every 10 minutes that someone used it: how many trips, and how many failed. Never where.
  let last = '';
  setInterval(() => { const now = JSON.stringify(gate.counts()); if (now !== last) console.log(last = now); }, 600000).unref();
  // Told to stop, as for an update: finish the trips being planned first.
  process.on('SIGTERM', () => { server.close(() => process.exit(0)); server.closeIdleConnections(); setTimeout(() => process.exit(0), 20000).unref(); });
}
