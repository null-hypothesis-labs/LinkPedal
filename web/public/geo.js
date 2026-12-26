// Map positions, shared by the map builder, the server and the page.
// A place is stored in whole units: 8192 to a tile, at zoom 13. One unit is about 40 cm in Seattle.
export const Z = 13;
export const UNITS = 8192;
const WORLD = 2 ** Z * UNITS;

export function project(lat, lon) {
  const s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * WORLD, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD];
}
export function unproject(x, y) {
  return [(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI, (x / WORLD) * 360 - 180];
}
// Miles between two places in a straight line.
export const milesApart = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) * 69.09;
export const metresPerUnit = (lat) => (40075017 * Math.cos((lat * Math.PI) / 180)) / WORLD;

// Reads the engine's packed line format into [lat, lon] pairs.
export function decodeLine(text) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const step = () => {
    let shift = 0, value = 0, c;
    do { c = text.charCodeAt(i++) - 63; value |= (c & 31) << shift; shift += 5; } while (c >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < text.length) { lat += step(); lon += step(); out.push([lat / 1e5, lon / 1e5]); }
  return out;
}
