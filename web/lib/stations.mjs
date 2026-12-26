// The ways into each train station, from the agency's own schedule file. Some agencies say which ones are elevators, most don't.
import { existsSync, readFileSync } from 'node:fs';
import { along } from '../public/follow.js';

const TAIL = 300; // metres of the ride next to the station to look along
const STAIRS = 80; // how much farther, in metres, an elevator may be with a bike

// A line of a schedule file: commas inside quotes don't count.
export function readCsv(text) {
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map((line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1]?.replaceAll('""', '"') ?? m[2]).trim()));
  const [head, ...rest] = rows;
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

// “Westlake Station Entrance A2 Elevator” is Entrance A2. BART's “B2 13th St and Broadway Entrance / Exit” is 13th St and Broadway.
export function doorName(name, station = '') {
  const short = name.replace(station, '').replace(/^.*\bStation\s+/, '').replace(/\s*\bEntrance \/ Exit$/, '').replace(/^[A-Z]\d+\s+(?=\S)/, '').replace(/\s*\b(elevators?|escalators?|stairs( and escalator)?)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return /^(entrance)?$/i.test(short) ? '' : short;
}

// { platform: [[lat, lon, name, 1 for an elevator]] } from the rows of stops.txt
export function doorsByPlatform(rows, feed) {
  const doors = new Map(), out = {}, named = new Map(rows.map((r) => [r.stop_id, r.stop_name]));
  for (const r of rows) if (r.location_type === '2' && r.parent_station) doors.set(r.parent_station, [...(doors.get(r.parent_station) ?? []), [Number(r.stop_lat), Number(r.stop_lon), doorName(r.stop_name, named.get(r.parent_station)), /\belevators?\b/i.test(r.stop_name) ? 1 : 0]]);
  for (const r of rows) if (['', '0'].includes(r.location_type) && doors.has(r.parent_station)) out[`${feed}:${r.stop_id}`] = doors.get(r.parent_station);
  return out;
}

export function makeStations(file) {
  const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return (platform) => all[platform] ?? [];
}

// The door closest to the way there, or to the way on from it.
export function pickDoor(doors, points, bike) {
  if (!doors.length || points.length < 2) return null;
  const lifts = bike && doors.some((d) => d[3]), leg = { points };
  const [best] = doors.map((d) => ({ d, off: along(leg, d).off + (lifts && !d[3] ? STAIRS : 0) })).sort((a, b) => a.off - b.off);
  const [lat, lon, name, lift] = best.d;
  return { lat, lon, name, lift: Boolean(lift) };
}
function tail(points, end) { // the part next to the station
  const list = end ? [...points].reverse() : points, near = ([lat, lon]) => Math.hypot((lat - list[0][0]) * 111320, (lon - list[0][1]) * 111320 * Math.cos((lat * Math.PI) / 180)) < TAIL;
  const n = list.findIndex((p) => !near(p));
  return n < 0 ? list : list.slice(0, Math.max(2, n + 1));
}
export function addDoors(option, stations) {
  option.legs.forEach((l, i) => {
    if (l.kind !== 'transit' || !l.ends) return;
    const before = option.legs[i - 1], after = option.legs[i + 1], own = (x) => x.kind === 'bike' && !x.lime;
    if (l.ends.on && before && before.kind !== 'transit') l.ends.on.door = pickDoor(stations(l.ends.on.stop), tail(before.points, true), own(before));
    if (l.ends.off && after && after.kind !== 'transit') l.ends.off.door = pickDoor(stations(l.ends.off.stop), tail(after.points, false), own(after));
  });
}
