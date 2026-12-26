// Place search over the local index. Nothing the rider types leaves this server.
import { readFileSync } from 'node:fs';
import { CITY, LON_M } from './city.mjs';

const SHORT = {
  street: 'st', avenue: 'ave', boulevard: 'blvd', road: 'rd', drive: 'dr', place: 'pl', court: 'ct', lane: 'ln',
  parkway: 'pkwy', highway: 'hwy', terrace: 'ter', square: 'sq', north: 'n', south: 's', east: 'e', west: 'w',
  northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw', saint: 'st', mount: 'mt', university: 'univ',
};
const SMALL = new Set(['of', 'the', 'and', 'at', 'in', 'on', 'a', 'to', 'near', ...CITY.state]);

export function words(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean).map((w) => SHORT[w] ?? w);
}

// True when b is within `max` slips of a: a letter wrong, missing, extra, or two swapped.
export function near(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return false;
  let before = [], last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    if (Math.min(...row) > max) return false;
    [before, last] = [last, row];
  }
  return last[b.length] <= max;
}

export function makeSearch(tsv) {
  const vocabulary = new Set();
  const named = [], byNumber = new Map(), spots = [];
  const note = (list) => { for (const w of list) vocabulary.add(w); return list; };
  for (const line of tsv.split('\n')) {
    if (!line) continue;
    const [name, detail, kind, lat, lon, rank, alias = ''] = line.split('\t');
    const place = { name, detail, kind, lat: +lat, lon: +lon };
    spots.push(place);
    if (kind === 'Address') {
      const [number, ...street] = words(name);
      const entry = { place, name: note(street), rest: note(words(detail)) };
      if (byNumber.has(number)) byNumber.get(number).push(entry);
      else byNumber.set(number, [entry]);
    } else {
      const nameWords = note(words(name));
      const main = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !['of', 'the', 'and'].includes(w));
      const initials = main.length > 1 ? [main.map((w) => w[0]).join('')] : [];
      named.push({
        place, rank: +rank, name: nameWords, joined: nameWords.join(' '), squashed: nameWords.join(''), initials,
        alias: note(words(alias)), kind: note(words(kind)), rest: note(words(detail)),
      });
    }
  }
  const all = [...vocabulary];
  const areas = named.filter((p) => p.place.kind === 'Neighborhood');

  // How well each known word fits one typed word: 1 the same, 0.9 the start of it, 0.6 a likely typo.
  function fits(token) {
    const fit = new Map();
    const slips = /\d/.test(token) || token.length < 4 ? 0 : token.length < 8 ? 1 : 2;
    for (const w of all) {
      if (w === token) fit.set(w, 1);
      else if (w.startsWith(token)) fit.set(w, 0.9);
      else if (slips && w[0] === token[0] && near(token, w, slips)) fit.set(w, 0.6);
    }
    return fit;
  }
  const best = (fit, list) => list.reduce((m, w) => Math.max(m, fit.get(w) ?? 0), 0);

  // from: the other end of the trip, so the closest branch of a chain comes first.
  function search(query, from = CITY.centre, limit = 6) {
    const typed = words(query);
    if (!typed.length) return [];
    const joined = typed.join(' '), squashed = typed.join('');
    // "trader joes ballard": look for Trader Joe's near Ballard.
    const area = areas.filter((a) => joined !== a.joined && ` ${joined} `.includes(` ${a.joined} `)).sort((a, b) => b.joined.length - a.joined.length)[0];
    const [middle, pull] = area ? [area.place, 14] : [from, 6];
    const closeness = (p) => Math.max(0, pull - Math.hypot((p.lat - middle.lat) * 111.32, (p.lon - middle.lon) * 75) * (pull / 12));
    const useful = typed.filter((t) => !SMALL.has(t));
    const tokens = (useful.length ? useful : typed).map((text) => ({ text, fit: fits(text) }));
    const found = [];
    for (const p of named) {
      let score = 0, missed = 0, inName = 0;
      for (const { text, fit } of tokens) {
        const n = Math.max(best(fit, p.name), best(fit, p.alias), p.initials.includes(text) && text.length > 1 ? 0.95 : 0);
        const other = n ? 0 : Math.max(best(fit, p.kind), best(fit, p.rest));
        if (n) { inName++; score += n * 5; } else if (other) score += other * 3;
        else if (!area?.name.includes(text)) missed++;
      }
      if (squashed.length > 4 && p.squashed.startsWith(squashed) && inName < tokens.length) { // "greenlake" is Green Lake
        [missed, inName] = [0, tokens.length];
        score = 5 * tokens.length;
      }
      if (!inName && !score) continue;
      if (missed && (tokens.length < 2 || missed > 1 || !inName)) continue; // one stray word is fine
      if (p.joined === joined || p.squashed === squashed || p.initials.includes(squashed)) score += 14;
      else if (p.joined.startsWith(joined)) score += 7;
      else if (inName === tokens.length) score += 3;
      const core = typed.filter((t) => !p.kind.includes(t)).join(' '); // "u district station" is the station named U District
      if (core !== joined && p.joined === core) score += 16;
      found.push([score + p.rank - p.name.length * 0.2 + closeness(p.place), p.place, missed]);
    }
    if (/^\d/.test(typed[0]) && tokens.length > 1) {
      const rest = tokens.slice(1);
      for (const a of byNumber.get(typed[0]) ?? []) {
        const hits = rest.map(({ fit }) => Math.max(best(fit, a.name), best(fit, a.rest)));
        if (hits.every(Boolean)) found.push([14 + hits.reduce((n, h) => n + h, 0) * 4 - a.name.length * 0.1 + closeness(a.place), a.place, 0]);
      }
    }
    const whole = found.filter((f) => !f[2]);
    return (whole.length ? whole : found).sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, place]) => place);
  }
  return Object.assign(search, { nameOf: (at) => nameOf(spots, at) });
}

// What to call a spot picked on the map: the address or corner by it, or the closest place.
export function nameOf(spots, { lat, lon }) {
  const best = { by: null, near: null }, far = { by: 60, near: 400 }; // metres
  for (const p of spots) {
    const y = (p.lat - lat) * 111320, x = (p.lon - lon) * LON_M;
    if (Math.abs(y) > far.near) continue;
    const metres = Math.hypot(x, y), kind = p.kind === 'Address' || p.kind === 'Corner' ? 'by' : 'near';
    if (metres < far[kind] && p.kind !== 'Street' && p.kind !== 'Neighborhood') { best[kind] = p; far[kind] = metres; }
  }
  const found = best.by ?? best.near;
  return found ? { name: best.by ? found.name : `Near ${found.name}`, detail: found.detail } : { name: 'Spot on the map', detail: '' };
}

export const loadSearch = (file) => makeSearch(readFileSync(file, 'utf8'));
