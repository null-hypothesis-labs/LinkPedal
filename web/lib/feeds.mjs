// How old each agency's live feed is. Reads only the header at the start of the feed.
import { readFileSync } from 'node:fs';

export function headerTime(bytes) {
  let i = 0;
  const varint = () => {
    let value = 0, shift = 1, b;
    do { b = bytes[i++]; value += (b & 127) * shift; shift *= 128; } while (b & 128 && i < bytes.length);
    return value;
  };
  if (bytes[i++] !== 0x0a) return null; // field 1, the header
  const end = varint() + i;
  while (i < end && i < bytes.length) {
    const tag = varint();
    if (tag === 0x18) return varint() * 1000; // header field 3, the timestamp
    if ((tag & 7) === 0) varint();
    else if ((tag & 7) === 2) { const n = varint(); i += n; } else return null;
  }
  return null;
}

export function makeFeeds(routerConfig, { keepMs = 20000, fetcher = fetch } = {}) {
  const urls = Object.fromEntries(JSON.parse(readFileSync(routerConfig, 'utf8')).updaters
    .filter((u) => u.type === 'stop-time-updater').map((u) => [u.feedId, u.url]));
  const cache = {};
  async function read(id) {
    try {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 2500);
      const reader = (await fetcher(urls[id], { signal: stop.signal })).body.getReader();
      const { value } = await reader.read();
      clearTimeout(timer);
      stop.abort();
      return headerTime(value);
    } catch { return null; }
  }
  // Returns { st: epochMs|null, kcm: epochMs|null }
  return async function feedTimes(now = Date.now()) {
    const entries = Object.keys(urls).map(async (id) => {
      if (!cache[id] || now - cache[id].at > keepMs) cache[id] = { at: now, time: read(id) };
      return [id, await cache[id].time];
    });
    return Object.fromEntries(await Promise.all(entries));
  };
}
