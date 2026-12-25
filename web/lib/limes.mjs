// Where Limes are parked right now, from Lime's public feed. Kept for a minute, as the feed asks.
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const squeeze = promisify(gzip);

// [[lat, lon, 1 for a scooter or 0 for a bike]], leaving out any that are taken or out of service. Positions are good to about a metre.
export const freeLimes = (feed) => feed.data.bikes.filter((b) => !b.is_reserved && !b.is_disabled && Number.isFinite(b.lat) && Number.isFinite(b.lon))
  .map((b) => [Number(b.lat.toFixed(5)), Number(b.lon.toFixed(5)), b.vehicle_type === 'scooter' ? 1 : 0]);

export function makeLimes(routerConfig, { keepMs = 60000, fetcher = fetch } = {}) {
  const { url } = JSON.parse(readFileSync(routerConfig, 'utf8')).updaters.find((u) => u.network === 'lime_seattle');
  let kept = null;
  async function read() {
    const res = await fetcher(url.replace('gbfs.json', 'free_bike_status'), { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Lime answered ${res.status}`);
    return squeeze(JSON.stringify(freeLimes(await res.json())));
  }
  // The list as packed JSON, ready to send.
  return function limes(now = Date.now()) {
    if (!kept || now - kept.at > keepMs) {
      const next = { at: now, list: read() };
      kept = next;
      next.list.catch(() => { if (kept === next) kept = null; }); // ask again next time
    }
    return kept.list;
  };
}
