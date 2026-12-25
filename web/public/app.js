import { retime, brokenTransfer, uphillSaved, timeline, itinerary } from './trip.js';
import { project, metresPerUnit } from './geo.js';
import { el, svg, distance, lineStyle, rideLine, isLane, INK } from './dom.js';
import { whereOnRoute } from './follow.js';
import { createMap } from './map.js';
import { hillChart, tinyHill, heightRange } from './hill.js';
import { playScene } from './scene.js';

const $ = (id) => document.getElementById(id);
const map = createMap($('map'));
const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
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
  const rides = transit.length === 3 ? 'all transit' : transit.join(', ');
  const [, month, date] = $('date').value.split('-').map(Number), [hour, minute] = $('time').value.split(':');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(Date.now()) === $('date').value;
  const when = `${mode === 'arrive' ? 'By ' : ''}${today ? '' : `${month}/${date}, `}${hour % 12 || 12}${minute === '00' && !today ? '' : `:${minute}`} ${hour < 12 ? 'AM' : 'PM'}`;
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
let trip = null; // what was asked, plus { result, ways, open, steps, updatedAt, trouble }. open is the way tapped, or null; steps is true on its own page
const shown = () => (trip && trip.open !== null ? trip.ways[trip.open] : null);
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
    const ways = [result.best, ...result.others, result.ride].filter((x, i, list) => x && list.findIndex((y) => y === x || (y && key(y) === key(x))) === i);
    trip = { ...ask, result, ways, open: null, updatedAt: result.plannedAt };
    $('answer').dataset.open = ''; // a new trip starts with everything folded
    clearInterval(ticking); clearInterval(refreshing);
    $('answer').hidden = false;
    document.body.classList.remove('home');
    map.setEnds(ask.from, ask.to);
    show(ways.length === 1 ? 0 : null); // with a choice to make, nothing is opened for you
    if (!stay) { scrollTo(0, 0); $('answer').focus({ preventScroll: true }); }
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
function show(i) {
  trip.open = i; trip.steps = false; trip.trouble = null;
  const o = shown();
  draw(); map.setTrip(o, trip.ways);
  if (o) getHills(o);
}
// The steps of one way have their own page, so the list stays short. The browser's back button closes it too.
function openSteps() {
  history.pushState({ steps: true }, '');
  trip.steps = true;
  draw(); scrollTo(0, 0); $('close-steps').focus({ preventScroll: true });
}
function closeSteps() {
  if (!trip?.steps) return;
  trip.steps = false;
  draw();
  $('see-steps').scrollIntoView({ block: 'center' }); $('see-steps').focus({ preventScroll: true });
}
$('close-steps').addEventListener('click', () => history.back());
addEventListener('popstate', closeSteps);
function toggle(i) {
  show(trip.open === i ? null : i);
  $(`way-${i}`).scrollIntoView({ block: 'nearest' });
}

const isRide = (o) => !o.legs.some((l) => l.kind === 'transit');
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
  if (wanted.length && $('hill')) drawHill();
}

function leaveText(o, now) {
  if (leavingNow()) {
    const left = Math.floor((o.leaveAt - now) / 60000);
    if (left < -1) return { above: 'This one has gone', big: 'Missed', words: true, missed: true };
    if (left < 1) return { above: 'Time to go', big: 'Leave now', words: true };
    if (left < 60) return { above: 'Leave in', big: String(left), unit: 'min' };
  }
  const [big, unit] = time(o.leaveAt).split(' ');
  return { above: 'Leave at', big, unit };
}
// The clock beside each way: when you arrive, or when to leave if you asked to arrive by a time.
const rowClock = (x, now) => (trip.when.mode === 'arrive' ? `Leave ${short(x.leaveAt)}` : `Arrive ${short(isRide(x) && leavingNow() ? now + x.minutes * 60000 : x.arriveAt)}`);
function tick() {
  const now = Date.now(), o = shown(), fresh = now - trip.updatedAt <= 90000;
  trip.ways.forEach((x, i) => { if ($(`clock-${i}`)) $(`clock-${i}`).textContent = rowClock(x, now); });
  if (!o) return;
  if ($('steps')) {
    $('steps').classList.toggle('fresh', fresh);
    if (isRide(o) && leavingNow()) { $('starts').textContent = short(now); $('ends').textContent = short(now + o.minutes * 60000); }
  }
  if (isRide(o)) return;
  const leave = leaveText(o, now), stamp = JSON.stringify(leave);
  if ($('leave') && $('leave').dataset.stamp !== stamp) {
    $('leave').dataset.stamp = stamp;
    $('leave').replaceChildren(`${leave.above} `, el('b', { class: leave.words && 'words' }, leave.big, leave.unit && el('small', {}, ` ${leave.unit}`)));
  }
  $('live').hidden = !(o.live && fresh);
  $('missed').hidden = !leave.missed;
}

let busy = false;
async function refresh() {
  const was = trip, ids = trip.ways.flatMap((o) => o.legs.filter((l) => l.id).map((l) => l.id));
  if (busy || !ids.length || !leavingNow() || document.hidden) return;
  busy = true;
  try {
    const { updates, at: checked } = await post('/api/refresh', { ids: [...new Set(ids)] });
    if (trip !== was) return;
    trip.ways = trip.ways.map((o) => (isRide(o) ? o : retime(o, updates)));
    trip.updatedAt = checked;
    const o = shown();
    trip.trouble = !o ? null : o.legs.some((l) => updates[l.id]?.cancelled) ? 'This trip was cancelled. Plan again.' : brokenTransfer(o) ? 'A delay means you’d miss the transfer. Plan again.' : null;
    draw();
  } catch { /* keep the last times; the Live label goes away after 90 seconds */ } finally { busy = false; }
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
  const legs = o.legs.filter((l) => l.kind === 'transit' || l.miles > 0.02), i = legs.findIndex((l) => l.kind === 'transit');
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

// The turns of one ride, each a button that shows it on the map.
const turns = (leg) => el('ol', { class: 'cues' }, ...leg.steps.map((s) => el('li', {},
  el('button', { type: 'button', onclick: () => { map.showSpot(s.at); scrollTo({ top: 0, behavior: 'smooth' }); } }, tulip(s.turn), el('span', {}, cueText(s)), el('span', { class: 'note' }, distance(s.miles))))));

// The whole trip down one line: where you start, get on, get off and arrive, and what happens in between.
function stepList(o) {
  const steps = itinerary(o), color = (s) => (!s ? 'transparent' : s.kind === 'transit' ? lineStyle(s.leg).color : s.kind === 'bike' ? 'var(--ride)' : 'var(--ink)');
  const fold = (i, text, inside) => el('details', { id: `more-${i}` }, el('summary', { id: `fold-${i}` }, text), inside);
  return el('ol', { id: 'steps' }, ...steps.map((s, i) => {
    if (s.kind === 'stop') {
      const end = i === steps.length - 1;
      return el('li', { class: 'stop', style: `--above:${color(steps[i - 1])};--below:${color(steps[i + 1])}` },
        el('span', { id: i === 0 ? 'starts' : end && 'ends', class: `at${s.leg?.live ? ' live' : ''}` }, short(s.at)), el('i', {}),
        el('div', {}, el('b', {}, placeName(s.name)), s.leaves && el('p', {}, `Change here, leaves ${short(s.leaves)}`)));
    }
    const { leg } = s, time = duration(leg.minutes), row = (icon, ...inside) => el('li', { class: s.kind, style: `--above:${color(s)};--below:${color(s)}` }, el('span', { class: 'signs' }, icon), el('i', {}), el('div', {}, ...inside));
    if (s.kind !== 'transit') return row(SIGNS[s.kind](), fold(i, `${s.kind === 'bike' ? 'Ride' : 'Walk'} ${time}, ${distance(leg.miles)}`, turns(leg)));
    const count = leg.stops.length + 1, facts = `${time}, ${count} ${count === 1 ? 'stop' : 'stops'}`;
    return row(VEHICLE(leg.service), el('p', { class: 'line' }, el('b', { class: 'plate', style: paint(leg) }, leg.service === 'Bus' ? leg.line : lineName(leg)), leg.toward && ` ${leg.toward}`),
      leg.stops.length ? fold(i, facts, el('ol', { class: 'passed' }, ...leg.stops.map((x) => el('li', {}, el('span', {}, x.name), el('span', {}, short(x.at)))))) : el('p', { class: 'facts' }, facts),
      leg.stopId && el('p', {}, `Stop ID ${leg.stopId}`),
      o.next && leg === o.legs.find((l) => l.kind === 'transit') && el('p', {}, `Next one at ${short(o.next.departAt)}`));
  }));
}

// The parts of a trip as small signs.
const SIGNS = {
  bike: () => svg('svg', { viewBox: '0 0 30 20', role: 'img', 'aria-label': 'Ride' }, svg('path', { d: 'M7 14 11 5h9l3 9M11 5l4 9H7M15 14l5-9-1-3h4M8 3h5' }), svg('circle', { cx: 7, cy: 14, r: 4.8 }), svg('circle', { cx: 23, cy: 14, r: 4.8 })),
  walk: () => svg('svg', { viewBox: '0 0 16 20', role: 'img', 'aria-label': 'Walk', class: 'walk' }, svg('path', { d: 'M8 7v5l-3 6M8 12l4 6M4 11l4-4 4 3' }), svg('circle', { cx: 8.5, cy: 3, r: 1.6 })),
};
const VEHICLE = (service) => (service === 'Water Taxi'
  ? svg('svg', { viewBox: '0 0 20 20', role: 'img', 'aria-label': 'Boat', class: 'vehicle' }, svg('path', { d: 'M2 12h16l-3 5H5zM6 12V7h7l2 5M9 7V3' }))
  : svg('svg', { viewBox: '0 0 20 20', role: 'img', 'aria-label': service === 'Bus' ? 'Bus' : 'Train', class: 'vehicle' }, svg('path', { d: service === 'Bus' ? 'M3 3h14v12H3zM3 10h14M5 15v3M15 15v3M6 12.6h1M13 12.6h1' : 'M5 2h10v13H5zM5 9h10M7 15l-3 4M13 15l3 4M8 12h.5M11.5 12h.5' })));
const paint = (leg) => `background:${lineStyle(leg).color};color:${lineStyle(leg).text}`;
const signs = (x) => el('span', { class: 'signs' }, ...timeline(x).filter((t) => t.kind !== 'wait').map(({ kind, leg }) => (kind === 'transit' ? el('b', { style: paint(leg) }, leg.service === 'Link' ? leg.line : lineName(leg)) : SIGNS[kind]())));
const slope = (d) => svg('svg', { viewBox: '0 0 20 20', class: 'slope', 'aria-hidden': 'true' }, svg('path', { d }));
const UP = 'M3 16 16 4M7 4h9v9', DOWN = 'M3 4 16 16M16 7v9H7';

// Each part of the trip, as wide as the time it takes.
function bar(x) {
  return el('div', { class: 'bar' }, ...timeline(x).map(({ kind, minutes, leg }) => el('span', { class: kind, style: `flex-grow:${minutes.toFixed(1)}` },
    el('b', { style: kind === 'transit' && paint(leg) }, kind === 'transit' ? lineName(leg) : SIGNS[kind]?.()), kind !== 'wait' && `${Math.max(1, Math.round(minutes))} min`)));
}
// One row for each way. Tap it and the details open inside it.
function way(x, i) {
  const open = trip.open === i, name = isRide(x) ? 'Ride all the way' : `Ride and ${x.legs.filter((l) => l.kind === 'transit').map(lineName).join(' and ')}`;
  return el('li', { class: open && 'open' },
    el('button', { type: 'button', id: `way-${i}`, 'aria-expanded': String(open), 'aria-controls': open && 'details', onclick: () => toggle(i) },
      el('span', { class: 'visually-hidden' }, `${name}, `), el('span', { class: 'when' }, el('strong', {}, duration(x.minutes)), ' ', el('span', { id: `clock-${i}`, class: 'clock' }, rowClock(x, Date.now()))), tinyHill(x, heightRange(trip.ways)),
      signs(x), el('span', { class: 'up' }, slope(UP), feet(x.climbFt), el('span', { class: 'visually-hidden' }, ' uphill'))),
    open && el('div', { id: 'details' }, ...details(x)));
}

// Uphill, downhill, and what this way saves next to riding.
function rise(o) {
  const { ride } = trip.result, saves = ride && !isRide(o) && uphillSaved(o, ride);
  return el('p', { class: 'rise' },
    el('span', {}, slope(UP), el('b', {}, feet(o.climbFt)), 'up'),
    el('span', {}, slope(DOWN), el('b', {}, feet(o.dropFt)), 'down'),
    saves && el('span', { class: saves.feet > 0 ? 'saved' : 'same' }, saves.feet !== 0 && el('b', {}, feet(Math.abs(saves.feet))), saves.text));
}

// What the ride is like, in one line that also explains the strip under the chart.
function streetKey(o) {
  const sums = { lane: 0, quiet: 0, busy: 0, loose: 0 };
  for (const l of o.legs) for (const r of l.streets ?? []) { sums[isLane(r.kind) ? 'lane' : r.kind === 'busy' ? 'busy' : 'quiet'] += r.miles; if (!r.paved) sums.loose += r.miles; }
  const kinds = [['lane', 'bike lane', 'lane', true], ['quiet', 'quiet', 'calm', true], ['busy', 'busy', 'busy', true], ['loose', 'unpaved', 'calm', false]].filter(([k]) => sums[k] > 0.03);
  return kinds.length > 0 && el('ul', { class: 'key' }, ...kinds.map(([k, label, kind, paved]) => el('li', {},
    svg('svg', { viewBox: '0 0 26 12', 'aria-hidden': 'true' }, ...rideLine(0, 26, 6, kind, paved)), `${distance(sums[k])} ${label}`)));
}
function drawHill() {
  const o = shown();
  const skipped = new Map(o.legs.filter((l) => l.kind === 'transit').map((l) => [l, hills.get(`${l.from}>${l.to}`)]));
  $('hill').replaceChildren(hillChart(o, skipped, $('hill').clientWidth || 375));
}

// What opens inside a way: when to leave, the parts, the hills, the streets, and the way to its steps.
function details(o) {
  const first = o.legs.find((l) => l.kind === 'transit');
  return [
    ...alerts(),
    first && el('p', { id: 'leave' }),
    first && el('p', { class: 'first' }, goTo(o), el('span', { id: 'live', hidden: true }, 'Live')),
    first && bar(o),
    rise(o),
    el('div', { id: 'hill' }),
    streetKey(o),
    o.next && el('p', { class: 'next' }, `Next: ${lineName({ ...first, line: o.next.line })} at ${short(o.next.departAt)}, arrive ${short(o.next.arriveAt)}`),
    el('button', { type: 'button', id: 'see-steps', onclick: openSteps }, first ? 'Stops and turns' : 'Turn by turn'),
  ].filter(Boolean);
}
const alerts = () => [
  trip.trouble && el('p', { class: 'alert bad', role: 'alert' }, trip.trouble),
  el('p', { id: 'missed', class: 'alert bad', hidden: true }, 'Plan again to get the next one.'),
].filter(Boolean);
function draw() {
  const o = shown(), page = `${trip.open} ${trip.steps}`, focus = $('answer').contains(document.activeElement) && document.activeElement.id;
  const unfolded = $('answer').dataset.open === page ? [...$('answer').querySelectorAll('details[open]')].map((d) => d.id) : [];
  $('answer').dataset.open = page;
  document.body.classList.toggle('steps', Boolean(trip.steps));
  $('trip-name').replaceChildren(...(trip.steps ? [el('b', {}, `${trip.from.name} to ${trip.to.name}`),
    el('span', {}, `${duration(o.minutes)} · `, el('span', { id: `clock-${trip.open}` }), !isRide(o) && el('span', { id: 'live', hidden: true }, 'Live'))] : []));
  $('answer').replaceChildren(...(trip.steps ? [...alerts(), stepList(o)] : [
    el('h2', { class: 'visually-hidden' }, trip.ways.length === 1 ? 'One way to get there' : `${trip.ways.length} ways to get there`),
    trip.result.note && el('p', { class: 'alert' }, trip.result.note),
    el('ul', { class: 'ways' }, ...trip.ways.map(way)),
    el('button', { type: 'button', class: 'again', onclick: planAgain }, 'Plan again'),
  ].filter(Boolean)));
  if (trip.steps && isRide(o) && !unfolded.length) $('answer').querySelector('details').open = true; // nothing else to see on a ride
  for (const id of unfolded) if ($(id)) $(id).open = true;
  if (focus) $(focus)?.focus({ preventScroll: true });
  if (o && !trip.steps) drawHill();
  tick();
}

addEventListener('resize', () => { if ($('hill') && !$('answer').hidden) drawHill(); });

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
  if (!shown() || $('answer').hidden) { $('turn').hidden = true; return; }
  const now = whereOnRoute(shown(), spot);
  if (!now) $('turn').hidden = true;
  else if (now.off > 80) say('You’re off the route. Plan again from here if you’re lost.');
  else if (now.leg.kind === 'transit') say(`Stay on until ${now.leg.to}`);
  else if (now.step) say(cueText(now.step), tulip(now.step.turn, '#fff'), distance(now.miles));
  else say(`to ${placeName(now.leg.to)}`, null, distance(now.miles));
}
