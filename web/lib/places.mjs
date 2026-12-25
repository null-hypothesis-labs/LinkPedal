// Place search over the local index. Nothing the rider types leaves this server.
import { readFileSync } from 'node:fs';

const SHORT = {
  street: 'st', avenue: 'ave', boulevard: 'blvd', road: 'rd', drive: 'dr', place: 'pl', court: 'ct', lane: 'ln',
  parkway: 'pkwy', highway: 'hwy', terrace: 'ter', square: 'sq', north: 'n', south: 's', east: 'e', west: 'w',
  northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw', saint: 'st', mount: 'mt', university: 'univ',
};
const DOWNTOWN = { lat: 47.61, lon: -122.33 };

export function words(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean).map((w) => SHORT[w] ?? w);
}

export function makeSearch(tsv) {
  const named = [];
  const byNumber = new Map();
  for (const line of tsv.split('\n')) {
    if (!line) continue;
    const [name, detail, kind, lat, lon, rank, alias = ''] = line.split('\t');
    const place = { name, detail, kind, lat: +lat, lon: +lon };
    if (kind === 'Address') {
      const [number, ...street] = words(name);
      const entry = { place, hay: [...street, ...words(detail)] };
      if (byNumber.has(number)) byNumber.get(number).push(entry);
      else byNumber.set(number, [entry]);
    } else {
      const nameWords = words(name);
      const kindWords = words(kind);
      const aliasWords = words(alias);
      named.push({ place, rank: +rank, nameWords, kindWords, aliasWords, joined: nameWords.join(' '), hay: [...nameWords, ...kindWords, ...aliasWords, ...words(detail)] });
    }
  }
  const matches = (tokens, hay) => tokens.every((t) => hay.some((w) => w.startsWith(t)));

  // near: the other end of the trip, so the closest branch of a chain comes first.
  return function search(query, near = DOWNTOWN, limit = 6) {
    const closeness = (p) => Math.max(0, 6 - Math.hypot((p.lat - near.lat) * 111.32, (p.lon - near.lon) * 75) * 0.5);
    const tokens = words(query);
    if (!tokens.length) return [];
    const joined = tokens.join(' ');
    const found = [];
    for (const p of named) {
      if (!matches(tokens, p.hay)) continue;
      let score = p.rank;
      const core = tokens.filter((t) => !p.kindWords.includes(t)).join(' '); // "u district station" is the station named U District
      if (p.joined === joined || p.joined === core) score += 20;
      else if (p.joined.startsWith(joined)) score += 10;
      else if (matches(tokens, p.nameWords)) score += 5;
      else if (matches(tokens, [...p.nameWords, ...p.aliasWords])) score += 5;
      found.push([score - p.nameWords.length * 0.2 + closeness(p.place), p.place]);
    }
    if (/^\d/.test(tokens[0]) && tokens.length > 1) {
      const rest = tokens.slice(1);
      for (const a of byNumber.get(tokens[0]) ?? []) {
        if (matches(rest, a.hay)) found.push([12 + (rest.every((t) => a.hay.includes(t)) ? 5 : 0) - a.hay.length * 0.1 + closeness(a.place), a.place]);
      }
    }
    return found.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, place]) => place);
  };
}

export const loadSearch = (file) => makeSearch(readFileSync(file, 'utf8'));
