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

// The list stays as the text it came as, and an address is read from it when it's asked for. Half a million of them as objects took 500 MB.
export function makeSearch(tsv) {
  const text = Buffer.isBuffer(tsv) ? tsv : Buffer.from(tsv);
  const vocabulary = new Map(); // each word and its number
  const named = [], byNumber = new Map(), starts = [];
  const note = (list) => Int32Array.from(list, (w) => { if (!vocabulary.has(w)) vocabulary.set(w, vocabulary.size); return vocabulary.get(w); });
  const lineAt = (start) => { const end = text.indexOf(10, start); return text.toString('utf8', start, end < 0 ? text.length : end).split('\t'); };
  const toPlace = ([name, detail, kind, lat, lon]) => ({ name, detail, kind, lat: +lat, lon: +lon });
  for (let start = 0, end; start < text.length; start = end + 1) {
    end = text.indexOf(10, start);
    if (end < 0) end = text.length;
    if (end === start) continue;
    const line = lineAt(start), [name, detail, kind, , , rank, alias = ''] = line;
    starts.push(start);
    if (kind === 'Address') {
      const [number, ...street] = words(name);
      note(street); note(words(detail));
      if (byNumber.has(number)) byNumber.get(number).push(start);
      else byNumber.set(number, [start]);
    } else {
      const place = toPlace(line);
      const nameWords = words(name);
      const main = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !['of', 'the', 'and'].includes(w));
      const initials = main.length > 1 ? [main.map((w) => w[0]).join('')] : [];
      named.push({
        place, rank: +rank, name: note(nameWords), joined: nameWords.join(' '), squashed: nameWords.join(''), initials,
        alias: note(words(alias)), kind: note(words(kind)), kindWords: words(kind), rest: note(words(detail)),
      });
    }
  }
  // Where every place is, to name a spot on the map.
  const spots = { length: starts.length, lat: new Float64Array(starts.length), lon: new Float64Array(starts.length), kind: new Uint8Array(starts.length), at: (i) => toPlace(lineAt(starts[i])) };
  starts.forEach((start, i) => { const p = spots.at(i); spots.lat[i] = p.lat; spots.lon[i] = p.lon; spots.kind[i] = naming(p.kind); });
  const all = [...vocabulary.keys()];
  const areas = named.filter((p) => p.place.kind === 'Neighborhood');

  // How well each known word fits one typed word: 1 the same, 0.9 the start of it, 0.6 a likely typo.
  function fits(token) {
    const fit = new Float64Array(all.length); // by the word's number
    const slips = /\d/.test(token) || token.length < 4 ? 0 : token.length < 8 ? 1 : 2;
    for (let i = 0; i < all.length; i++) {
      const w = all[i];
      if (w === token) fit[i] = 1;
      else if (w.startsWith(token)) fit[i] = 0.9;
      else if (slips && w[0] === token[0] && near(token, w, slips)) fit[i] = 0.6;
    }
    return fit;
  }
  const best = (fit, list) => { let m = 0; for (let i = 0; i < list.length; i++) if (fit[list[i]] > m) m = fit[list[i]]; return m; };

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
        else if (!area?.name.includes(vocabulary.get(text))) missed++;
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
      const core = typed.filter((t) => !p.kindWords.includes(t)).join(' '); // "u district station" is the station named U District
      if (core !== joined && p.joined === core) score += 16;
      found.push([score + p.rank - p.name.length * 0.2 + closeness(p.place), p.place, missed]);
    }
    if (/^\d/.test(typed[0]) && tokens.length > 1) {
      const rest = tokens.slice(1);
      for (const start of byNumber.get(typed[0]) ?? []) {
        const place = toPlace(lineAt(start)), street = note(words(place.name).slice(1)), town = note(words(place.detail));
        const hits = rest.map(({ fit }) => Math.max(best(fit, street), best(fit, town)));
        if (hits.every(Boolean)) found.push([14 + hits.reduce((n, h) => n + h, 0) * 4 - street.length * 0.1 + closeness(place), place, 0]);
      }
    }
    const whole = found.filter((f) => !f[2]);
    return (whole.length ? whole : found).sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, place]) => place);
  }
  return Object.assign(search, { nameOf: (at) => nameOf(spots, at) });
}

// An address or a corner names the spot itself. A street or a neighborhood is too big to name one.
const BY = 1, NEAR = 2;
const naming = (kind) => (kind === 'Address' || kind === 'Corner' ? BY : kind === 'Street' || kind === 'Neighborhood' ? 0 : NEAR);

// What to call a spot picked on the map: the address or corner by it, or the closest place.
function nameOf(spots, { lat, lon }) {
  const best = [-1, -1, -1], far = [0, 60, 400]; // metres
  for (let i = 0; i < spots.length; i++) {
    const kind = spots.kind[i], y = (spots.lat[i] - lat) * 111320;
    if (!kind || Math.abs(y) > far[NEAR]) continue;
    const metres = Math.hypot((spots.lon[i] - lon) * LON_M, y);
    if (metres < far[kind]) { best[kind] = i; far[kind] = metres; }
  }
  const by = best[BY] >= 0, found = by ? spots.at(best[BY]) : best[NEAR] >= 0 ? spots.at(best[NEAR]) : null;
  return found ? { name: by ? found.name : `Near ${found.name}`, detail: found.detail } : { name: 'Spot on the map', detail: '' };
}

export const loadSearch = (file) => makeSearch(readFileSync(file));
