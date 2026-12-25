// Where Limes are parked right now, from Lime's public feed. Kept for a minute, as the feed asks.
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const LIME = 'https://data.lime.bike/api/partners/v2/gbfs/seattle/free_bike_status';
const squeeze = promisify(gzip);

// [[lat, lon, 1 for a scooter or 0 for a bike]], leaving out any that are taken or out of service. Positions are good to about a metre.
export const freeLimes = (feed) => feed.data.bikes.filter((b) => !b.is_reserved && !b.is_disabled && Number.isFinite(b.lat) && Number.isFinite(b.lon))
  .map((b) => [Number(b.lat.toFixed(5)), Number(b.lon.toFixed(5)), b.vehicle_type === 'scooter' ? 1 : 0]);

// The engine leaves out Limes parked at one of Lime's marked spots, and would want them returned to another. Lime doesn't, so they lose the spot's name.
export const offStations = (feed) => ({ ...feed, data: { ...feed.data, bikes: feed.data.bikes.map(({ station_id, ...b }) => b) } });

export function makeLimes({ keepMs = 60000, fetcher = fetch } = {}) {
  let kept = null;
  async function read() {
    const res = await fetcher(LIME, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Lime answered ${res.status}`);
    const feed = await res.json();
    const [map, engine] = await Promise.all([freeLimes(feed), offStations(feed)].map((x) => squeeze(JSON.stringify(x))));
    return { map, engine };
  }
  // Two lists as packed JSON, ready to send: one for the map and one for the engine.
  return function limes(now = Date.now()) {
    if (!kept || now - kept.at > keepMs) {
      const next = { at: now, lists: read() };
      kept = next;
      next.lists.catch(() => { if (kept === next) kept = null; }); // ask again next time
    }
    return kept.lists;
  };
}
