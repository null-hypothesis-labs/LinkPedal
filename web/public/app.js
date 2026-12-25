import { retime, brokenTransfer, uphillSaved, timeline, LOAD_BIKE_MIN, UNSURE_MIN } from './trip.js';
import { project, metresPerUnit } from './geo.js';
import { el, svg, distance, lineColor, STREETS, INK } from './dom.js';
import { whereOnRoute } from './follow.js';
import { createMap } from './map.js';
import { hillChart } from './hill.js';
import { playScene } from './scene.js';

const $ = (id) => document.getElementById(id);
const map = createMap($('map'));
const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'long', month: 'long', day: 'numeric' });
const time = (ms) => clock.format(ms);
const short = (ms) => time(ms).replace(/ [AP]M/, '');
const REFRESH_MS = 30000;

async function post(path, body) {
  let res;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  } catch { throw new Error('This page can’t reach LinkPedal. Check your connection, and that npm start is still running.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.problem ?? 'Something went wrong. Try again.');
  return data;
}
function duration(minutes) {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m / 60} hr`;
}
const feet = (n) => `${Math.round(n)} ft`;
const at = ({ lat, lon }) => ({ lat, lon });

// Kept on this device only.
const saved = {
  read(key, other) { try { return JSON.parse(localStorage.getItem(key)) ?? other; } catch { return other; } },
  write(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window */ } },
};
function remember(place) {
  if (place.mine) return;
  saved.write('recent', [place, ...saved.read('recent', []).filter((p) => p.name !== place.name || p.detail !== place.detail)].slice(0, 5));
}

// ---- Where from, where to ----
const chosen = { from: null, to: null };
const note = (text) => { $('form-note').textContent = text; };
const onResults = () => !document.body.classList.contains('home');
const showEnds = () => map.setEnds(chosen.from, chosen.to);

function picker(id) {
  const input = $(id), list = $(`${id}-list`), other = id === 'to' ? 'from' : 'to';
  let places = [], active = -1, asked = 0, timer;

  function close() { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function set(place) {
    clearTimeout(timer); asked++;
    chosen[id] = place;
    input.value = place?.name ?? '';
    close(); showEnds();
  }
  function pick(place) {
    set(place); note('');
    if (chosen[other]) input.blur(); else $(other).focus();
    replan();
  }
  function highlight(i) {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    if (i >= 0) input.setAttribute('aria-activedescendant', `${id}-${i}`);
  }
  function show(found, first) {
    places = found;
    list.replaceChildren(...places.map((p, i) => el('li', { role: 'option', id: `${id}-${i}`, 'aria-selected': 'false', onpointerdown: (e) => e.preventDefault(), onclick: () => pick(p) },
      p.name, el('span', {}, p.detail || p.kind))));
    list.hidden = !places.length;
    input.setAttribute('aria-expanded', String(places.length > 0));
    active = -1;
    if (places.length && first) highlight(0);
  }
  async function find(e, takeFirst) {
    const turn = ++asked, text = input.value.trim();
    if (text.length < 2) return show(saved.read('recent', []), false);
    try {
      const found = (await post('/api/search', { text, near: chosen[other] && at(chosen[other]) })).places;
      if (turn !== asked) return; // a newer search is on its way
      if (takeFirst && found.length) return pick(found[0]);
      show(found, true);
      note(found.length ? '' : `Nothing called “${text}” around Seattle. Try the street address.`);
    } catch (error) { if (turn === asked) note(error.message); }
  }
  input.addEventListener('input', () => { chosen[id] = null; clearTimeout(timer); timer = setTimeout(find, 120); });
  input.addEventListener('focus', () => { input.select(); if (!input.value) show(saved.read('recent', []), false); });
  input.addEventListener('blur', () => { close(); if (onResults() && !chosen[id]) set(trip[id]); }); // left half typed: put the trip's place back
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !chosen[id] && input.value.trim() && active < 0) { e.preventDefault(); clearTimeout(timer); find(null, true); return; } // Enter always searches
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + places.length) % places.length); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(places[active]); }
    else if (e.key === 'Escape') close();
  });
  return { pick, set };
}
const pickers = { from: picker('from'), to: picker('to') };

$('swap').addEventListener('click', () => {
  const { from, to } = chosen;
  pickers.from.set(to); pickers.to.set(from);
  note(''); replan();
});

const WHERE = { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 };
function locate() {
  return new Promise((ok, bad) => {
    const no = () => bad(new Error('We couldn’t get your location. Type your start instead.'));
    if (!navigator.geolocation) return no();
    navigator.geolocation.getCurrentPosition(({ coords }) => ok({ name: 'My location', detail: '', kind: '', lat: coords.latitude, lon: coords.longitude, mine: true }), no, WHERE);
  });
}
$('locate').addEventListener('click', async () => {
  note('');
  $('locate').disabled = true;
  try { const here = await locate(); map.setHere(here); pickers.from.pick(here); } catch (error) { note(error.message); $('from').focus(); }
  $('locate').disabled = false;
});

const form = $('form');
const choices = () => ({ bike: form.elements.bike.value, transit: [...form.querySelectorAll('[name=transit]:checked')].map((i) => i.value) });
{
  const last = saved.read('choices', null);
  if (last) {
    form.elements.bike.value = last.bike;
    for (const i of form.querySelectorAll('[name=transit]')) i.checked = last.transit.includes(i.value);
  }
}
const setScene = playScene($('scene'));
setScene(choices());
function showWhen() {
  const later = form.elements.when.value !== 'now';
  $('later').hidden = !later;
  if (later && !($('date').value && $('time').value)) { // an hour from now, in Seattle
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(Date.now() + 3600000).map((x) => [x.type, x.value]));
    $('date').value ||= `${p.year}-${p.month}-${p.day}`;
    $('time').value ||= `${p.hour}:${p.minute}`;
  }
}
showWhen(); // the browser may bring back an earlier choice
form.addEventListener('change', (e) => {
  if (e.target.name === 'when') showWhen();
  if (['bike', 'when'].includes(e.target.name) && form.elements.when.value === 'now') openFilter(null);
  if (['bike', 'transit'].includes(e.target.name)) { saved.write('choices', choices()); setScene(choices()); }
  if (!e.target.closest('.ends')) { nameFilters(); replan(); }
});

// On the results page the same choices sit behind three buttons, each showing what's picked.
const FILTERS = [...$('filters').children];
function openFilter(button) {
  for (const b of FILTERS) {
    const open = b === button && b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', String(open));
    $(b.getAttribute('aria-controls')).classList.toggle('open', open);
  }
}
for (const b of FILTERS) b.addEventListener('click', () => openFilter(b));
function nameFilters() {
  const { bike, transit } = choices(), mode = form.elements.when.value;
  const rides = transit.join(', ');
  const [hour, minute] = $('time').value.split(':'); // the day is written under the first instruction
  const when = `${mode === 'arrive' ? 'By ' : ''}${hour % 12 || 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`;
  const names = [bike === 'ebike' ? 'E-bike' : 'My bike', rides ? rides[0].toUpperCase() + rides.slice(1) : 'No transit', mode === 'now' ? 'Now' : when];
  FILTERS.forEach((b, i) => b.replaceChildren(el('span', {}, names[i]), svg('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' }, svg('path', { d: 'M2.5 5 7 9.5 11.5 5' }))));
}
nameFilters();

form.addEventListener('submit', (e) => { e.preventDefault(); ask(); });
function replan() {
  if (!onResults()) return;
  for (const id of ['from', 'to']) if (!chosen[id]) pickers[id].set(trip[id]); // half typed: keep the trip's place
  ask();
}
function ask() {
  if (!chosen.from) { note('Pick where you’re starting from the list.'); return $('from').focus(); }
  if (!chosen.to) { note('Pick where you’re going from the list.'); return $('to').focus(); }
  const mode = form.elements.when.value;
  for (const part of ['date', 'time']) if (mode !== 'now' && !$(part).value) { note(`Pick a ${part}.`); return $(part).focus(); }
  findTrip({ from: chosen.from, to: chosen.to, when: { mode, time: `${$('date').value}T${$('time').value}` }, ...choices() });
}

// ---- The answer ----
let trip = null; // what was asked, plus { result, shown, updatedAt, trouble }
let ticking, refreshing;
const hills = new Map(); // the hills skipped, by station pair

let asking = 0;
async function findTrip(ask) {
  const turn = ++asking, stay = onResults();
  $('answer').classList.toggle('busy', stay);
  nameFilters();
  $('go').disabled = true;
  $('go').textContent = 'Planning…';
  note('');
  try {
    const result = await post('/api/plan', { ...ask, from: at(ask.from), to: at(ask.to) });
    if (turn !== asking) return; // a newer search is on its way
    if (result.problem) { noAnswer(); return note(result.problem); }
    remember(ask.from); remember(ask.to);
    trip = { ...ask, result, shown: result.best, updatedAt: result.plannedAt };
    clearInterval(ticking); clearInterval(refreshing);
    $('answer').hidden = false;
    document.body.classList.remove('home');
    map.setEnds(ask.from, ask.to);
    show(result.best, stay);
    ticking = setInterval(tick, 1000);
    refreshing = setInterval(refresh, REFRESH_MS);
  } catch (error) { if (turn === asking) { noAnswer(); note(error.message); } } finally {
    if (turn === asking) {
      $('answer').classList.remove('busy');
      $('go').disabled = false;
      $('go').textContent = 'Plan the ride';
    }
  }
}
function noAnswer() { // the search stays put, ready to change
  clearInterval(ticking); clearInterval(refreshing);
  stopFollowing();
  $('answer').hidden = true;
  map.setTrip(null); showEnds();
}
$('back').addEventListener('click', () => {
  asking++; // drop any search still running
  $('go').disabled = false; $('go').textContent = 'Plan the ride';
  noAnswer(); note(''); openFilter(null);
  document.body.classList.add('home');
  scrollTo(0, 0);
});
function show(o, stay = false) {
  trip.shown = o; trip.trouble = null;
  draw(); map.setTrip(o); getHills(o);
  if (stay) return; // changing the search in place keeps your spot
  scrollTo(0, 0); document.querySelector('main').scrollTo(0, 0);
  $('leave').focus({ preventScroll: true });
}

const isRide = (o) => !o.legs.some((l) => l.kind === 'transit');
const worthShowing = (o) => o.legs.filter((l) => l.kind === 'transit' || l.miles > 0.02); // not the last few feet inside a station
const leavingNow = () => trip.when.mode === 'now';
const placeName = (name) => (name === 'Origin' ? trip.from.name : name === 'Destination' ? trip.to.name : name);
const lineName = (l) => (l.service === 'Bus' ? (/line/i.test(l.line) ? l.line : `Bus ${l.line}`) : l.service === 'Link' ? `Link ${l.line}` : l.service === 'Water Taxi' ? 'Water Taxi' : l.line || l.service);
const key = (o) => o.legs.map((l) => l.id ?? l.kind).join('|');

// The hill between two stops, measured from the street just outside each one.
function outside(leg, fromEnd) {
  const points = fromEnd ? [...leg.points].reverse() : leg.points;
  const [a, b] = project(...points[0]);
  const far = points.find((p) => { const [x, y] = project(...p); return Math.hypot(x - a, y - b) * metresPerUnit(p[0]) > 60; }) ?? points.at(-1);
  return { lat: far[0], lon: far[1] };
}
async function getHills(o) {
  const wanted = o.legs.flatMap((l, i) => {
    if (l.kind !== 'transit' || hills.has(`${l.from}>${l.to}`)) return [];
    const [before, after] = [o.legs[i - 1], o.legs[i + 1]];
    const end = (leg, fromEnd, stop) => (leg?.points?.length > 1 && leg.kind !== 'transit' ? outside(leg, fromEnd) : { lat: stop[0], lon: stop[1] });
    return [[`${l.from}>${l.to}`, { from: end(before, true, l.points[0]), to: end(after, false, l.points.at(-1)), bike: trip.bike }]];
  });
  await Promise.all(wanted.map(async ([name, ask]) => { try { hills.set(name, await post('/api/hill', ask)); } catch { /* the chart still works without it */ } }));
  if (wanted.length && trip.shown === o) drawHill();
}

function leaveText(o, now) {
  if (leavingNow()) {
    if (isRide(o)) return { above: 'No waiting', big: isRide(trip.result.best) ? 'Just ride' : 'Ride now', words: true };
    const left = Math.floor((o.leaveAt - now) / 60000);
    if (left < -1) return { above: 'This one has gone', big: 'Missed', words: true, missed: true };
    if (left < 1) return { above: 'Time to go', big: 'Leave now', words: true };
    if (left < 60) return { above: 'Leave in', big: String(left), unit: 'min' };
  }
  const [big, unit] = time(o.leaveAt).split(' ');
  return { above: 'Leave at', big, unit };
}
function statusText(o, now) {
  if (isRide(o)) return { text: leavingNow() ? 'Go when you like.' : day.format(o.leaveAt) };
  const age = Math.round((now - trip.updatedAt) / 1000);
  if (o.live && age <= 90) return { text: `Live time, checked ${age < 5 ? 'just now' : `${age} s ago`}`, live: true };
  return { text: leavingNow() ? `Scheduled time only, so we added ${UNSURE_MIN} min` : `Scheduled, ${day.format(o.leaveAt)}` };
}
function tick() {
  const now = Date.now(), o = trip.shown, leave = leaveText(o, now), status = statusText(o, now);
  const stamp = JSON.stringify(leave);
  if ($('leave').dataset.stamp !== stamp) {
    $('leave').dataset.stamp = stamp;
    $('leave').replaceChildren(`${leave.above} `, el('b', { class: leave.words && 'words' }, leave.big, leave.unit && el('small', {}, ` ${leave.unit}`)));
  }
  $('status').textContent = status.text;
  $('status').classList.toggle('live', Boolean(status.live));
  if ($('arrive')) $('arrive').textContent = short(isRide(o) && leavingNow() ? now + o.minutes * 60000 : o.arriveAt);
  $('missed').hidden = !leave.missed;
}

let busy = false;
async function refresh() {
  const o = trip.shown, ids = o.legs.filter((l) => l.id).map((l) => l.id);
  if (busy || !ids.length || !leavingNow() || document.hidden) return;
  busy = true;
  try {
    const { updates, at: checked } = await post('/api/refresh', { ids });
    if (trip.shown !== o) return;
    trip.shown = retime(o, updates);
    if (trip.result.best === o) trip.result.best = trip.shown;
    trip.result.others = trip.result.others.map((x) => (x === o ? trip.shown : x));
    trip.updatedAt = checked;
    trip.trouble = ids.some((id) => updates[id]?.cancelled) ? 'This trip was cancelled. Plan again for the next best way.' : brokenTransfer(trip.shown) ? 'A delay means you’d miss the transfer. Plan again for the next best way.' : null;
    draw();
  } catch { /* keep the last times; the label falls back to Scheduled after 90 seconds */ } finally { busy = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && trip && !$('answer').hidden) { tick(); refresh(); } });

async function planAgain(e) {
  e.target.disabled = true; e.target.textContent = 'Planning…';
  let { from } = trip;
  if (from.mine) { try { from = await locate(); } catch { /* use the last known spot */ } }
  chosen.from = from;
  const { to, when, bike, transit } = trip;
  await findTrip({ from, to, when, bike, transit });
}

// Which stop to ride to first: the one instruction that matters most.
function goTo(o) {
  const legs = worthShowing(o), i = legs.findIndex((l) => l.kind === 'transit');
  if (i < 0) return `Ride ${distance(o.miles)} all the way`;
  if (!i) return `Board at ${legs[0].from}`;
  const before = legs.slice(0, i);
  return `${before.some((l) => l.kind === 'bike') ? 'Ride' : 'Walk'} ${duration(before.reduce((n, l) => n + l.minutes, 0))} to ${legs[i].from}`;
}

// Rally "tulip" signs: come in at the dot, go out at the arrow.
const BEND = { left: -90, slightlyLeft: -45, hardLeft: -135, right: 90, slightlyRight: 45, hardRight: 135, uturnLeft: -170, uturnRight: 170, circleClockwise: 90, circleCounterclockwise: -90 };
function tulip(turn, color = INK) {
  const bend = ((BEND[turn] ?? 0) * Math.PI) / 180, x = 17 + Math.sin(bend) * 12, y = 18 - Math.cos(bend) * 13;
  const wing = (a) => `${(x - Math.sin(bend + a) * 7).toFixed(1)} ${(y + Math.cos(bend + a) * 7).toFixed(1)}`;
  return svg('svg', { viewBox: '0 0 34 34', 'aria-hidden': 'true' },
    svg('circle', { cx: 17, cy: 29, r: 3.6, fill: color }),
    svg('path', { d: `M17 29V18L${x.toFixed(1)} ${y.toFixed(1)}M${wing(0.6)}L${x.toFixed(1)} ${y.toFixed(1)}L${wing(-0.6)}`, fill: 'none', stroke: color, 'stroke-width': 3 }));
}
const TURNS = {
  depart: 'Start on', left: 'Left on', slightlyLeft: 'Slight left on', hardLeft: 'Sharp left on', right: 'Right on', slightlyRight: 'Slight right on',
  hardRight: 'Sharp right on', continue: 'Straight on', uturnLeft: 'U-turn onto', uturnRight: 'U-turn onto', circleClockwise: 'Round the circle to', circleCounterclockwise: 'Round the circle to',
  enterStation: 'Into the station at', exitStation: 'Out of the station at', elevator: 'Elevator at', followSigns: 'Follow signs to',
};
const cueText = (s) => `${TURNS[s.turn] ?? 'Straight on'} ${s.street || 'the path'}`;

function cueSheet(o) {
  const rows = [];
  for (const l of worthShowing(o)) {
    if (l.kind === 'transit') {
      rows.push(el('tr', { class: 'aboard', style: `--line:${lineColor(o, l)}` }, el('td', {}, short(l.departAt)), el('td', { colspan: 2 }, el('b', {}, `${lineName(l)}${l.toward ? ` to ${l.toward}` : ''}`),
        el('p', {}, `Board at ${l.from}`), el('p', {}, `Off at ${l.to}, ${time(l.arriveAt)}`))));
      continue;
    }
    let ridden = 0;
    for (const s of l.steps) {
      rows.push(el('tr', {}, el('td', {}, ridden ? distance(ridden) : '0'), el('td', { class: 'sign' }, tulip(s.turn)),
        el('td', {}, el('button', { type: 'button', onclick: () => { map.showSpot(s.at); scrollTo({ top: 0, behavior: 'smooth' }); } }, cueText(s), el('span', { class: 'note' }, `for ${distance(s.miles)}`)))));
      ridden += s.miles;
    }
    rows.push(el('tr', {}, el('td', {}, distance(l.miles)), el('td', { class: 'sign' }, svg('svg', { viewBox: '0 0 34 34', 'aria-hidden': 'true' }, svg('circle', { cx: 17, cy: 17, r: 11, fill: 'none', stroke: INK, 'stroke-width': 3 }), svg('circle', { cx: 17, cy: 17, r: 4.5, fill: INK }))), el('td', {}, placeName(l.to))));
  }
  return el('table', { class: 'cues' }, el('tbody', {}, ...rows));
}

// Each way as a row to pick: what you ride, what you board, when you get there, and what it saves.
const SIGNS = {
  bike: () => svg('svg', { viewBox: '0 0 30 20', role: 'img', 'aria-label': 'Ride' }, svg('path', { d: 'M7 14 11 5h9l3 9M11 5l4 9H7M15 14l5-9-1-3h4M8 3h5' }), svg('circle', { cx: 7, cy: 14, r: 4.8 }), svg('circle', { cx: 23, cy: 14, r: 4.8 })),
  walk: () => svg('svg', { viewBox: '0 0 16 20', role: 'img', 'aria-label': 'Walk', class: 'walk' }, svg('path', { d: 'M8 7v5l-3 6M8 12l4 6M4 11l4-4 4 3' }), svg('circle', { cx: 8.5, cy: 3, r: 1.6 })),
};
// One bar per way, all drawn to the same scale: a longer bar is a longer trip.
function bar(x, longest) {
  return el('span', { class: 'bar', style: `width:${((x.minutes / longest) * 100).toFixed(1)}%` }, ...timeline(x).map(({ kind, minutes, leg }) => el('span', { class: kind, style: `flex-grow:${minutes.toFixed(1)}` },
    el('b', { style: kind === 'transit' && `background:${lineColor(x, leg)}` }, kind === 'transit' ? lineName(leg) : SIGNS[kind]?.()), kind !== 'wait' && `${Math.max(1, Math.round(minutes))} min`)));
}
function ways(o) {
  const { best, others, ride } = trip.result, now = Date.now(), byArrival = trip.when.mode === 'arrive';
  const all = [best, ...others, ride].filter((x, i, list) => x && list.findIndex((y) => y === x || key(y) === key(x)) === i);
  if (all.length < 2) return [];
  const longest = Math.max(...all.map((x) => x.minutes)), head = byArrival ? 'Leave' : 'Arrive';
  return [el('h2', {}, `${all.length} ways to get there`),
    el('div', { class: 'way-head', 'aria-hidden': 'true' }, el('span', {}, 'Total'), el('span', {}, head), el('span', {}, 'Uphill')),
    el('ul', { class: 'ways' }, ...all.map((x) => {
      const rides = isRide(x), on = key(x) === key(o);
      const clock = short(byArrival ? x.leaveAt : rides && leavingNow() ? now + x.minutes * 60000 : x.arriveAt);
      const name = rides ? 'Ride all the way' : `Ride and ${x.legs.filter((l) => l.kind === 'transit').map(lineName).join(' and ')}`;
      return el('li', {}, el('button', { type: 'button', 'aria-pressed': String(on), 'aria-label': `${name}. ${duration(x.minutes)}, ${head.toLowerCase()} ${clock}, ${feet(x.climbFt)} uphill`, onclick: () => show(x) },
        el('strong', {}, duration(x.minutes)), el('strong', { id: on && !byArrival && 'arrive' }, clock), el('strong', {}, feet(x.climbFt)), bar(x, longest)));
    }))];
}

// Uphill, downhill, and what this way saves next to riding.
function rise(o) {
  const arrow = (d) => svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' }, svg('path', { d }));
  const { ride } = trip.result, saves = ride && !isRide(o) && uphillSaved(o, ride);
  return el('p', { class: 'rise' },
    el('span', {}, arrow('M3 16 16 4M7 4h9v9'), el('b', {}, feet(o.climbFt)), 'up'),
    el('span', {}, arrow('M3 4 16 16M16 7v9H7'), el('b', {}, feet(o.dropFt)), 'down'),
    saves && el('span', { class: saves.feet > 0 ? 'saved' : 'same' }, saves.feet !== 0 && el('b', {}, feet(Math.abs(saves.feet))), saves.text));
}

// What the ride is like, in one line that also explains the strip under the chart.
function streetKey(o) {
  const sums = { lanes: 0, calm: 0, busy: 0, walk: 0, loose: 0 };
  for (const l of o.legs) for (const r of l.streets ?? []) { sums[r.kind === 'path' || r.kind === 'lane' ? 'lanes' : r.kind] += r.miles; if (!r.paved) sums.loose += r.miles; }
  const kinds = [['lanes', 'bike lane', STREETS.path], ['calm', 'quiet', STREETS.calm], ['busy', 'busy road', STREETS.busy], ['walk', 'footpath', STREETS.walk], ['loose', 'unpaved', { color: INK, width: 5, dash: '5 4' }]].filter(([k]) => sums[k] > 0.03);
  return kinds.length > 0 && el('ul', { class: 'key' }, ...kinds.map(([k, label, s]) => el('li', {},
    svg('svg', { viewBox: '0 0 18 10', 'aria-hidden': 'true' }, svg('line', { x1: 0, x2: 18, y1: 5, y2: 5, stroke: s.color, 'stroke-width': s.width, 'stroke-dasharray': s.dash })), `${distance(sums[k])} ${label}`)));
}
function drawHill() {
  const o = trip.shown;
  const skipped = new Map(o.legs.filter((l) => l.kind === 'transit').map((l) => [l, hills.get(`${l.from}>${l.to}`)]));
  $('hill').replaceChildren(hillChart(o, skipped, $('hill').clientWidth || 375));
}

function draw() {
  const { result, shown: o } = trip;
  const first = o.legs.find((l) => l.kind === 'transit');
  const next = o.next && `${lineName({ ...first, line: o.next.line })} at ${time(o.next.departAt)}, arriving ${time(o.next.arriveAt)}`;
  const list = ways(o);
  const parts = [
    el('div', { class: 'plate' }, el('h1', { id: 'leave', tabindex: '-1' }),
      !list.length && el('dl', {}, el('dt', {}, 'Arrive'), el('dd', { id: 'arrive' }), el('dt', {}, 'In all'), el('dd', {}, duration(o.minutes)))),
    el('p', { class: 'first' }, goTo(o), el('span', { id: 'status' })),
    trip.trouble && el('p', { class: 'alert bad', role: 'alert' }, trip.trouble),
    el('p', { id: 'missed', class: 'alert bad', hidden: true }, 'Plan again to get the next one.'),
    result.note && isRide(o) && el('p', { class: 'alert' }, result.note),
    ...list,
    el('h2', {}, 'The hills'),
    rise(o),
    el('div', { id: 'hill' }),
    streetKey(o),
    next && el('p', { class: 'alert' }, el('b', {}, 'If you miss it: '), next),
    el('details', { class: 'turns' }, el('summary', {}, 'Turn by turn'), cueSheet(o),
      first && el('p', { class: 'credit' }, `The leave time includes ${LOAD_BIKE_MIN + (first.live ? 0 : UNSURE_MIN)} min to get your bike on board.`)),
    el('button', { type: 'button', class: 'again', onclick: planAgain }, 'Plan again'),
  ];
  const open = [...$('answer').querySelectorAll('details[open]')].map((d) => d.className);
  $('answer').replaceChildren(...parts.filter(Boolean));
  for (const d of $('answer').querySelectorAll('details')) d.open = open.includes(d.className);
  drawHill(); tick();
}

addEventListener('resize', () => { if (trip && !$('answer').hidden) drawHill(); });

// ---- Following along ----
let watching = null, awake = null, centred = true;
$('closer').addEventListener('click', () => map.zoom(1.7));
$('wider').addEventListener('click', () => map.zoom(1 / 1.7));
map.whenMoved(() => { centred = false; if (watching !== null) $('follow').textContent = 'Back to me'; });
$('follow').addEventListener('click', () => {
  if (watching !== null) {
    if (centred) { stopFollowing(); map.showAll(); } else { centred = true; $('follow').textContent = 'Stop'; if (lastSpot) onSpot(lastSpot); }
    return;
  }
  if (!navigator.geolocation) return say('This browser can’t share your location.');
  centred = true;
  watching = navigator.geolocation.watchPosition(({ coords }) => onSpot({ lat: coords.latitude, lon: coords.longitude }), () => { stopFollowing(); say('We couldn’t get your location.'); setTimeout(() => { $('turn').hidden = true; }, 5000); }, { ...WHERE, maximumAge: 2000 });
  $('follow').setAttribute('aria-pressed', 'true'); $('follow').textContent = 'Stop';
  navigator.wakeLock?.request('screen').then((lock) => { awake = lock; }).catch(() => {}); // keeps the screen on while riding
});
function stopFollowing() {
  if (watching !== null) navigator.geolocation.clearWatch(watching);
  watching = null; lastSpot = null; awake?.release().catch(() => {}); awake = null;
  $('follow').setAttribute('aria-pressed', 'false'); $('follow').textContent = 'Follow me';
  $('turn').hidden = true; map.setHere(null);
}
function say(text, sign, far) { $('turn').hidden = false; $('turn').replaceChildren(...[sign, far && el('b', {}, far), el('span', {}, text)].filter(Boolean)); }

let lastSpot = null;
function onSpot(spot) {
  lastSpot = spot;
  map.setHere(spot, centred);
  if (!trip || $('answer').hidden) return;
  const now = whereOnRoute(trip.shown, spot);
  if (!now) $('turn').hidden = true;
  else if (now.off > 80) say('You’re off the route. Plan again from here if you’re lost.');
  else if (now.leg.kind === 'transit') say(`Stay on until ${now.leg.to}`);
  else if (now.step) say(cueText(now.step), tulip(now.step.turn, '#fff'), distance(now.miles));
  else say(`to ${placeName(now.leg.to)}`, null, distance(now.miles));
}
