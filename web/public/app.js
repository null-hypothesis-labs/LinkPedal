import { CITY } from './city.js';
import { retime, brokenTransfer, parts, itinerary } from './trip.js';
import { project, metresPerUnit, milesApart } from './geo.js';
import { el, svg, distance, lineStyle, rideLine, isLane, shortLine, INK } from './dom.js';
import { begin, advance, guide, motion, stray, behind, pose, piece, callout, dismount } from './follow.js';
import { createMap } from './map.js';
import { hillChart, tinyHill, heightRange } from './hill.js';
import { playScene } from './scene.js';

const $ = (id) => document.getElementById(id);
const map = createMap($('map'));
const clock = new Intl.DateTimeFormat('en-US', { timeZone: CITY.timeZone, hour: 'numeric', minute: '2-digit' });
const time = (ms) => clock.format(ms);
const short = (ms) => time(ms).replace(/ [AP]M/, '');
const REFRESH_MS = 30000;

// Tries again by itself when the connection drops or the server is busy: after about 1 second, then 2, then 4, and not all phones at the same moment.
// first: gets the main answer when it comes ahead of the rest. waiting: hears how many trips are ahead. Each comes on a line of its own.
async function inParts(res, first, waiting) {
  const lines = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '', main = null;
  try {
    for (let part; !(part = await lines.read()).done;) {
      text += part.value;
      for (let end; (end = text.indexOf('\n')) >= 0; text = text.slice(end + 1)) {
        const data = JSON.parse(text.slice(0, end));
        if (data.ahead !== undefined) waiting(data.ahead);
        else if (data.more) first(main = data);
        else if (Object.keys(data).length) return data;
      }
    }
  } catch (error) { if (!main) throw error; }
  return main && { ...main, more: false }; // cut off: the main answer stands
}
async function post(path, body, { tries = 1, ms = 20000, first, waiting } = {}) {
  for (let turn = 1; ; turn++) {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(first && { Accept: 'application/x-ndjson' }) }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) }).catch(() => null);
    const data = await (first && res?.ok ? inParts(res, first, waiting) : res?.json())?.catch(() => null);
    if (res?.ok && data && !data.failed) return data;
    const code = data?.failed ?? (res?.ok ? 0 : res?.status);
    if (turn >= (res ? tries : Math.min(tries, 4)) || (code && code < 500 && code !== 429)) // no answer at all is most likely the phone's own connection
      throw new Error(data?.problem ?? (res ? 'Something went wrong. Try again.' : 'We can’t reach GLYDE Link. Check your connection.'));
    await new Promise((go) => { setTimeout(go, Math.max((Number(res?.headers.get('Retry-After')) || 0) * 1000, Math.min(8000, 1000 * 2 ** (turn - 1))) * (1 + Math.random() / 2)); });
  }
}
const PLANNING = { tries: 7, ms: 420000 }; // on a busy day a trip waits its turn, and the engine takes 20 seconds to start again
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
const PIN = 'M12 21.5C12 21.5 19 13.7 19 8.7A7 7 0 0 0 5 8.7C5 13.7 12 21.5 12 21.5ZM12 6.3A2.4 2.4 0 1 0 12 11.1A2.4 2.4 0 1 0 12 6.3', MINE = 'M20.5 3.5 13.5 20.5l-2.8-7.2L3.5 10.5Z';
const chosen = { from: null, to: null };
const note = (text) => { $('form-note').textContent = text; };
const onResults = () => !document.body.classList.contains('home');
let here = null; // where the rider is, once they've allowed it
const placed = (p) => (p?.lat === undefined ? null : p); // “My location” can stand in the box before the phone has been asked where that is
const showEnds = () => map.setEnds(placed(chosen.from), placed(chosen.to));

function picker(id) {
  const input = $(id), list = $(`${id}-list`), other = id === 'to' ? 'from' : 'to';
  let rows = [], active = -1, asked = 0, timer; // rows: what a tap on each line of the list does
  const recent = () => saved.read('recent', []).filter((p) => p.name !== chosen[other]?.name || p.detail !== chosen[other].detail);
  // Distances run from the start of the trip, or from where the rider is. Without either there are none.
  const nearTo = () => (id === 'to' ? placed(chosen.from) ?? here : here ?? placed(chosen.to));

  function close() { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function set(place) {
    clearTimeout(timer); asked++;
    chosen[id] = place;
    input.value = place?.name ?? ''; input.parentElement.classList.toggle('mine', Boolean(place?.mine));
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
    if (i >= 0) input.setAttribute('aria-activedescendant', `${id}-${i}`); else input.removeAttribute('aria-activedescendant');
  }
  // Nearest first. The best match is the one marked, so Enter takes it wherever it stands.
  function show(found, mark) {
    const from = nearTo(), far = new Map(from && found.map((p) => [p, milesApart(from, p)]));
    const places = from ? [...found].sort((a, b) => far.get(a) - far.get(b)) : found;
    const more = [!chosen[other]?.mine && ['My location', MINE, pickMine], ['Choose on the map', PIN, () => { input.blur(); chooseOnMap(id); }]].filter(Boolean);
    rows = [...places.map((p) => () => pick(p)), ...more.map(([, , go]) => go)];
    const row = (i, ...parts) => el('li', { role: 'option', id: `${id}-${i}`, 'aria-selected': 'false', onclick: rows[i] }, ...parts);
    list.replaceChildren(...places.map((p, i) => row(i, el('b', {}, p.name), from && el('em', {}, distance(far.get(p))), el('span', {}, !p.detail ? p.kind : !/^\d/.test(p.detail) && places.some((q) => q !== p && q.name === p.name) ? `${p.kind}, ${p.detail}` : p.detail))),
      ...more.map(([name, icon], i) => { const li = row(places.length + i, svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: icon })), el('b', {}, name)); li.className = 'other'; return li; }));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    active = -1;
    if (places.length && mark) highlight(places.indexOf(found[0]));
  }
  async function pickMine() {
    note('');
    if (chosen[id]?.mine) return pick(chosen[id]); // changed their mind: it was set already
    try { pick(await locate()); } catch (error) { note(error.message); }
  }
  async function find(e, takeFirst) {
    const turn = ++asked, text = input.value.trim();
    if (text.length < 2) return show(recent(), false);
    try {
      const found = (await post('/api/search', { text, near: nearTo() && at(nearTo()) })).places;
      if (turn !== asked) return; // a newer search is on its way
      if (takeFirst && found.length) return pick(found[0]);
      show(found, true);
      note(found.length ? '' : `Nothing called “${text}” around ${CITY.name}. Try the street address.`);
    } catch (error) { if (turn === asked) note(error.message); }
  }
  input.addEventListener('input', () => { chosen[id] = null; input.parentElement.classList.remove('mine'); highlight(-1); clearTimeout(timer); timer = setTimeout(find, 120); });
  // “My location” steps aside for typing, and comes back if nothing was typed. Other places stay, selected, so they can be changed or typed over.
  input.addEventListener('focus', () => { if (chosen[id]?.mine) { input.value = ''; input.parentElement.classList.remove('mine'); } input.select(); show(recent(), false); whereAmI(); });
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the typing going, or an iPhone closes the list before the tap lands
  input.addEventListener('blur', () => { close(); if (chosen[id]?.mine) set(chosen[id]); else if (onResults() && !chosen[id]) set(trip[id]); }); // left half typed: put the trip's place back
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !chosen[id] && input.value.trim() && active < 0) { e.preventDefault(); clearTimeout(timer); find(null, true); return; } // Enter always searches
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); highlight((Math.max(active, e.key === 'ArrowDown' ? -1 : 0) + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); rows[active](); }
    else if (e.key === 'Escape') close();
  });
  return { pick, set };
}
// Picking a place on the map: the pin stays in the middle, and the map moves under it.
let choosing = null, naming;
function chooseOnMap(id) {
  choosing = { id, place: null };
  document.body.classList.add('choosing');
  $('this-spot').textContent = id === 'from' ? 'Start here' : 'Go here';
  map.lookAt(placed(chosen[id]) ?? here ?? placed(chosen[id === 'to' ? 'from' : 'to']));
  $('choosing').firstElementChild.textContent = '';
  nameSpot(); $('this-spot').focus({ preventScroll: true });
}
// The spot's name comes once the map stands still.
function nameSpot() {
  const mine = choosing;
  clearTimeout(naming);
  naming = setTimeout(async () => {
    const [lat, lon] = map.view().at, name = await post('/api/near', { at: { lat, lon } }).catch(() => null);
    const now = map.view().at;
    if (choosing !== mine || now[0] !== lat || now[1] !== lon) return;
    mine.place = { lat, lon, kind: '', detail: '', name: 'Spot on the map', ...name };
    $('choosing').firstElementChild.textContent = mine.place.name;
  }, 200);
}
function doneChoosing(take) {
  const { id, place } = choosing, [lat, lon] = map.view().at;
  choosing = null; clearTimeout(naming);
  document.body.classList.remove('choosing');
  if (take) pickers[id].pick(place && place.lat === lat && place.lon === lon ? place : { lat, lon, kind: '', detail: '', name: 'Spot on the map' });
  else if (onResults()) map.showTrip(); else showEnds();
}
$('this-spot').addEventListener('click', () => doneChoosing(true));
$('not-here').addEventListener('click', () => doneChoosing(false));
addEventListener('keydown', (e) => { if (choosing && e.key === 'Escape') doneChoosing(false); });
const pickers = { from: picker('from'), to: picker('to') };
// The page moves only after the tap that ended the typing has landed, so the button under the finger doesn't slide away.
$('form').addEventListener('focusin', (e) => { if (e.target.getAttribute('role') === 'combobox') document.body.classList.add('typing'); });
let pressed = false;
for (const [type, on] of [['pointerdown', true], ['pointerup', false], ['pointercancel', false]]) addEventListener(type, () => { pressed = on; if (!on) settle(); }, true);
$('form').addEventListener('focusout', settle);
function settle() { setTimeout(() => { if (!pressed && document.activeElement?.getAttribute('role') !== 'combobox') document.body.classList.remove('typing'); }, 60); }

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
    navigator.geolocation.getCurrentPosition(({ coords }) => ok(here = { name: 'My location', detail: '', kind: '', lat: coords.latitude, lon: coords.longitude, mine: true, seen: Date.now() }), no, WHERE);
  });
}
// The start is where the rider is, unless they change it. The phone asks for their location only when a trip needs it.
async function startHere() {
  if (!navigator.geolocation) return;
  const allowed = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
  if (allowed?.state === 'denied' || chosen.from || $('from').value) return;
  const mine = { name: 'My location', detail: '', kind: '', mine: true }, { north, south, east, west } = CITY.box;
  pickers.from.set(mine);
  if (allowed?.state !== 'granted') return;
  const found = await locate().catch(() => null);
  if (chosen.from === mine && found) pickers.from.set(found.lat < north && found.lat > south && found.lon < east && found.lon > west ? found : null); // far from this city, it's no help as a start
}
startHere();
// If the rider has allowed their location before, it's read quietly for the distances. This never asks for it.
async function whereAmI() {
  const allowed = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
  if (allowed?.state === 'granted') locate().catch(() => {});
}
$('locate').addEventListener('click', async () => {
  note('');
  $('locate').disabled = true;
  try { await locate(); map.setHere(here); pickers.from.pick(here); } catch (error) { note(error.message); $('from').focus(); }
  $('locate').disabled = false;
});

const form = $('form');
// A city shows only what it has.
if (!CITY.sharedBikes) form.querySelector('[value=lime]').closest('label').remove();
for (const box of form.querySelectorAll('[name=transit]')) CITY.transit[box.value] ? (box.closest('label').title = CITY.transit[box.value]) : box.closest('label').remove();
if (!CITY.sharedBikes) $('sources').replaceChildren(...(CITY.credit ? [' Schedules from ', el('a', { href: CITY.credit.url, rel: 'noopener', target: '_blank' }, CITY.credit.name), '.'] : []));
const choices = () => ({ bike: form.elements.bike.value, transit: [...form.querySelectorAll('[name=transit]:checked')].map((i) => i.value), maxTransfers: form.elements.transfers.value === 'any' ? null : Number(form.elements.transfers.value) });
{
  const last = saved.read('choices', null);
  if (last) {
    form.elements.bike.value = last.bike;
    form.elements.transfers.value = last.maxTransfers ?? 'any';
    for (const i of form.querySelectorAll('[name=transit]')) i.checked = last.transit.includes(i.value);
  }
}
const setScene = playScene($('scene'));
setScene(choices());

// Free Limes near each pickup on the map, only while Lime is picked and the map can be seen. A list over 5 minutes old is taken off.
let limesAt = 0;
async function showLimes() {
  if (choices().bike !== 'lime') { limesAt = 0; return map.setLimes(null); }
  if (document.hidden || !onResults() || Date.now() - limesAt < 55000) return;
  const was = limesAt, now = limesAt = Date.now();
  try {
    const res = await fetch('/limes', { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('no list');
    const list = await res.json();
    if (choices().bike === 'lime') map.setLimes(list);
  } catch {
    if (limesAt === now) limesAt = was;
    if (now - was > 300000) map.setLimes(null);
  }
}
setInterval(showLimes, 60000);
document.addEventListener('visibilitychange', showLimes);
showLimes();
function showWhen() {
  const later = form.elements.when.value !== 'now';
  $('later').hidden = !later;
  if (later && !($('date').value && $('time').value)) { // an hour from now, in the city
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: CITY.timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(Date.now() + 3600000).map((x) => [x.type, x.value]));
    $('date').value ||= `${p.year}-${p.month}-${p.day}`;
    $('time').value ||= `${p.hour}:${p.minute}`;
  }
}
showWhen(); // the browser may bring back an earlier choice
form.addEventListener('change', (e) => {
  if (e.target.name === 'when') showWhen();
  if (['bike', 'transfers'].includes(e.target.name) || (e.target.name === 'when' && e.target.value === 'now')) openFilter(null);
  if (['bike', 'transit', 'transfers'].includes(e.target.name)) { saved.write('choices', choices()); setScene(choices()); showLimes(); }
  if (!e.target.closest('.ends')) { nameFilters(); replan(); }
});

// The choices sit behind buttons, each showing what's picked. Transfers only show on the results page.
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
  const { bike, transit, maxTransfers } = choices(), mode = form.elements.when.value;
  const rides = transit.length > 1 && transit.length === Object.keys(CITY.transit).length ? 'all transit' : transit.join(', ');
  const [, month, date] = $('date').value.split('-').map(Number), [hour, minute] = $('time').value.split(':');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: CITY.timeZone }).format(Date.now()) === $('date').value;
  const when = `${mode === 'arrive' ? 'By ' : ''}${today ? '' : `${month}/${date}, `}${hour % 12 || 12}${minute === '00' && !today ? '' : `:${minute}`} ${hour < 12 ? 'AM' : 'PM'}`;
  const names = [{ bike: 'My bike', ebike: 'E-bike', lime: 'Lime' }[bike], rides ? rides[0].toUpperCase() + rides.slice(1) : 'No transit', maxTransfers === null ? 'Transfers' : maxTransfers === 1 ? '1 transfer' : `${maxTransfers || 'No'} transfers`, mode === 'now' ? 'Now' : when];
  FILTERS[2].hidden = !transit.length;
  FILTERS.forEach((b, i) => b.replaceChildren(el('span', {}, names[i]), svg('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' }, svg('path', { d: 'M2.5 5 7 9.5 11.5 5' }))));
}
nameFilters();

form.addEventListener('submit', (e) => { e.preventDefault(); ask(); });
function replan() {
  if (!onResults()) return;
  for (const id of ['from', 'to']) if (!chosen[id]) pickers[id].set(trip[id]); // half typed: keep the trip's place
  ask();
}
async function ask() {
  for (const id of ['from', 'to']) {
    $(id).blur(); // an iPhone keeps the box open when a button is tapped
    const mine = chosen[id];
    if (!mine?.mine || Date.now() - mine.seen < 120000) continue;
    $('go').disabled = true; $('go').textContent = 'Finding you…';
    const found = await locate().catch(() => placed(mine));
    $('go').disabled = false; $('go').textContent = 'Plan the ride';
    if (chosen[id] !== mine) return; // changed meanwhile
    pickers[id].set(found);
    if (!found) { note('We couldn’t get your location. Type it instead.'); return $(id).focus(); }
  }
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

// The pick comes first, then the rest from best to worst. When the pick is to ride, that's the easiest way to ride.
const waysOf = (result) => [result.bestIsRide && result.gentle?.effort < result.best.effort ? result.gentle : result.best, ...[...result.others, result.ride, result.gentle, result.trail].filter(Boolean).sort((a, b) => a.effort - b.effort)].filter((x, i, list) => x && list.findIndex((y) => y === x || (y && key(y) === key(x))) === i);
let asking = 0;
async function findTrip(ask) {
  const turn = ++asking, stay = onResults();
  $('answer').classList.toggle('busy', stay);
  nameFilters();
  $('go').disabled = true;
  $('go').textContent = 'Planning…';
  note('');
  try {
    let early = null;
    const arrive = (result) => {
      if (result.problem) { noAnswer(); return note(result.problem); }
      remember(ask.from); remember(ask.to);
      const ways = waysOf(result);
      trip = { ...ask, result, ways, open: null, updatedAt: result.plannedAt };
      $('answer').dataset.open = ''; // a new trip starts with everything folded
      clearInterval(ticking); clearInterval(refreshing);
      $('answer').hidden = false;
      document.body.classList.remove('home');
      showLimes();
      map.setEnds(ask.from, ask.to);
      show(ways.length === 1 && !result.more ? 0 : null); // with a choice to make, nothing is opened for you
      if (!stay) { scrollTo(0, 0); $('answer').focus({ preventScroll: true }); }
      ticking = setInterval(tick, 1000);
      refreshing = setInterval(refresh, REFRESH_MS);
    };
    const result = await post('/api/plan', { ...ask, from: at(ask.from), to: at(ask.to) }, { ...PLANNING, first: (main) => { if (turn === asking) { early = main; arrive(main); ready(); } }, waiting: (ahead) => { if (turn === asking && !early) $('go').textContent = ahead ? `${ahead} ahead of you…` : 'Planning…'; } });
    if (turn !== asking) return; // a newer search is on its way
    if (!early) arrive(result); else if (trip?.result === early) addWays(result);
  } catch (error) { if (turn === asking) { noAnswer(); note(error.message); } } finally {
    if (turn === asking) ready();
  }
}
function ready() {
  $('answer').classList.remove('busy');
  $('go').disabled = false;
  $('go').textContent = 'Plan the ride';
}
// The flatter ways and trails, a moment after the main answer. What the rider has open stays open, and a route being followed isn't touched.
function addWays(result) {
  const had = shown(), ways = result.problem ? [] : waysOf(result), same = had && ways.findIndex((o) => key(o) === key(had));
  trip.result.more = false;
  if (going || !ways.length || same === -1) { if (!going) draw(); return; }
  const { steps } = trip;
  trip = { ...trip, result, ways, updatedAt: result.plannedAt };
  show(had ? same : ways.length === 1 ? 0 : null);
  if (steps) { trip.steps = true; draw(); }
}
function noAnswer() { // the search stays put, ready to change
  clearInterval(ticking); clearInterval(refreshing);
  stopGoing();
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
  draw(); map.setTrip(o, trip.ways); map.setRacks(o ? racksFor(o) : []);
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

// Racks near the end, when the trip arrives with the rider's own bike.
const racksFor = (o) => (o.legs.some((l) => l.kind === 'bike' && !l.lime) ? trip.result.racks ?? [] : []);
const isRide = (o) => !o.legs.some((l) => l.kind === 'transit');
const leavingNow = () => trip.when.mode === 'now';
const placeName = (name) => (name === 'Origin' ? trip.from.name : name === 'Destination' ? trip.to.name : name);
const lineName = (l) => (l.service === 'Bus' ? (/line/i.test(l.line) ? l.line : `Bus ${l.line}`) : l.service === 'Link' ? `Link ${l.line}` : l.service === 'Water Taxi' ? 'Water Taxi' : l.line || l.service);
const key = (o) => `${o.gentle ? 'gentle ' : ''}${o.trail ? `${o.trail} ` : ''}${o.legs.map((l) => l.id ?? l.kind).join('|')}`;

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
  const { to, when, bike, transit, maxTransfers } = trip;
  await findTrip({ from, to, when, bike, transit, maxTransfers });
}

// Rally "tulip" signs: come in at the dot, go out at the arrow.
const BEND = { left: -90, slightlyLeft: -45, hardLeft: -135, right: 90, slightlyRight: 45, hardRight: 135, uturnLeft: -170, uturnRight: 170, circleClockwise: 90, circleCounterclockwise: -90 };
function tulip(turn, color = INK) {
  const bend = ((BEND[turn] ?? 0) * Math.PI) / 180, top = Math.abs(bend) > 2 ? 9 : 18, x = 17 + Math.sin(bend) * 12, y = top - Math.cos(bend) * 13; // a sharp turn bends higher up, clear of its own tail
  const wing = (a) => `${(x - Math.sin(bend + a) * 7).toFixed(1)} ${(y + Math.cos(bend + a) * 7).toFixed(1)}`;
  return svg('svg', { viewBox: '0 0 34 34', 'aria-hidden': 'true' },
    svg('circle', { cx: 17, cy: 29, r: 3.6, fill: color }),
    svg('path', { d: `M17 29V${top}L${x.toFixed(1)} ${y.toFixed(1)}M${wing(0.6)}L${x.toFixed(1)} ${y.toFixed(1)}L${wing(-0.6)}`, fill: 'none', stroke: color, 'stroke-width': 3 }));
}
const TURNS = {
  depart: 'Start on', left: 'Left on', slightlyLeft: 'Slight left on', hardLeft: 'Sharp left on', right: 'Right on', slightlyRight: 'Slight right on',
  hardRight: 'Sharp right on', continue: 'Straight on', uturnLeft: 'U-turn onto', uturnRight: 'U-turn onto', circleClockwise: 'Round the circle to', circleCounterclockwise: 'Round the circle to',
  enterStation: 'Into the station at', exitStation: 'Out of the station at', elevator: 'Elevator at', followSigns: 'Follow signs to',
};
const cueText = (s) => { const turn = TURNS[s.turn] ?? 'Straight on'; return `${s.stay ? turn.replace(/ on$/, ' to stay on') : turn} ${/^elevator$/i.test(s.street) ? 'the elevator' : s.street || 'the path'}`; };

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
        el('div', {}, el('b', {}, placeName(s.name)), s.leaves && el('p', {}, s.stay ? `Stay on, it becomes ${lineName(steps[i + 1].leg)}` : `Change ${s.changeAt ? `at ${s.changeAt}` : 'here'}, leaves ${short(s.leaves)}`),
          o.elevators?.includes(s.name) && el('p', { class: 'broken' }, 'Elevator out'),
          end && racksFor(o).slice(0, 1).map((r) => el('button', { type: 'button', class: 'rack', onclick: () => { map.showSpot([r.lat, r.lon]); scrollTo({ top: 0, behavior: 'smooth' }); } },
            `Bike racks ${r.metres < 15 ? 'at the door' : `${distance(r.metres / 1609.34)} away`}${r.spaces ? `, room for ${r.spaces}` : ''}`))));
    }
    const { leg } = s, time = duration(leg.minutes), row = (icon, ...inside) => el('li', { class: s.kind, style: `--above:${color(s)};--below:${color(s)}` }, el('span', { class: 'signs' }, icon), el('i', {}), el('div', {}, ...inside));
    if (s.kind !== 'transit') {
      const next = steps[i + 1]?.leg, far = `${time}, ${distance(leg.miles)}`, second = leg.lime && steps.slice(0, i).some((x) => x.leg?.lime);
      return row(sign(leg), fold(i, leg.lime ? `Lime ${leg.lime} ${far}` : s.kind === 'bike' ? `Ride ${far}` : `Walk ${far}${next?.lime ? ` to a Lime ${next.lime}` : ''}`, turns(leg)),
        second && el('p', {}, 'There may not be one here when you arrive.'));
    }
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
SIGNS.scooter = () => svg('svg', { viewBox: '0 0 30 20', role: 'img', 'aria-label': 'Ride a scooter' }, svg('path', { d: 'M17 2h4l3 11.5M21.5 5 24 14M8 16h10l5-6' }), svg('circle', { cx: 6, cy: 16, r: 2.6 }), svg('circle', { cx: 25, cy: 16, r: 2.6 }));
const sign = (leg) => SIGNS[leg.lime === 'scooter' ? 'scooter' : leg.kind]();
const STEPS = () => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: 'M5 20v-8a4 4 0 0 1 4-4h9M14 3.5 18.5 8 14 12.5M12 16h8M12 20h8' }));
const VEHICLE = (service) => (service === 'Water Taxi'
  ? svg('svg', { viewBox: '0 0 20 20', role: 'img', 'aria-label': 'Boat', class: 'vehicle' }, svg('path', { d: 'M2 12h16l-3 5H5zM6 12V7h7l2 5M9 7V3' }))
  : svg('svg', { viewBox: '0 0 20 20', role: 'img', 'aria-label': service === 'Bus' ? 'Bus' : 'Train', class: 'vehicle' }, svg('path', { d: service === 'Bus' ? 'M3 3h14v12H3zM3 10h14M5 15v3M15 15v3M6 12.6h1M13 12.6h1' : 'M5 2h10v13H5zM5 9h10M7 15l-3 4M13 15l3 4M8 12h.5M11.5 12h.5' })));
const sketch = (d) => svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', class: 'vehicle' }, svg('path', { d }));
const LIFT = () => sketch('M3 2h14v16H3zM10 2v16M6.5 11V8.5M5 9.8l1.5-1.6L8 9.8M13.5 8v2.6M12 9.4l1.5 1.6L15 9.4'), LOCK = () => sketch('M4 9h12v9H4zM6.5 9V6a3.5 3.5 0 0 1 7 0v3M10 12.5v2'), KEY = () => sketch('M4 9h12v9H4zM6.5 9V6a3.5 3.5 0 0 1 6.6-1.6M10 12.5v2');
const paint = (leg) => `background:${lineStyle(leg).color};color:${lineStyle(leg).text}`;
const signs = (x) => el('span', { class: 'signs' }, ...parts(x).map(({ kind, leg }) => (kind === 'transit' ? el('b', { style: paint(leg) }, leg.service === 'Link' ? leg.line : lineName(leg)) : sign(leg))));
const slope = (d) => svg('svg', { viewBox: '0 0 20 20', class: 'slope', 'aria-hidden': 'true' }, svg('path', { d }));
const UP = 'M3 16 16 4M7 4h9v9', DOWN = 'M3 4 16 16M16 7v9H7';

// Each part of the trip, as wide as the time it takes. What doesn't fit is left out: the steps have it all.
function drawBar(o) {
  const box = $('bar'), list = parts(o);
  if (!box) return;
  box.replaceChildren(...list.map(({ kind, minutes, leg }) => el('span', { class: kind, style: `flex-grow:${minutes.toFixed(2)}` },
    el('b', { style: kind === 'transit' && paint(leg) }, kind === 'transit' ? el('span', {}, lineName(leg)) : sign(leg)), list.length > 1 && el('small', {}, `${Math.max(1, Math.round(minutes))} min`))));
  let taken = -Infinity;
  if (list.length > 1) [...box.children].forEach((part, i) => {
    const block = part.firstChild, inside = block.firstChild, room = block.clientWidth - 6, label = part.lastChild;
    if (inside.getBoundingClientRect().width > room && list[i].kind === 'transit') inside.textContent = shortLine(list[i].leg);
    if (inside.getBoundingClientRect().width > room) inside.remove();
    const { left, right } = label.getBoundingClientRect();
    if (left < taken + 6) label.style.visibility = 'hidden'; else taken = right;
  });
}
const EASIER = { steep: 'Less steep', climb: 'Less climbing' };
// One row for each way. Tap it and the details open inside it.
function way(x, i) {
  const open = trip.open === i, name = isRide(x) ? `${x.legs.some((l) => l.kind === 'bike') ? 'Ride' : 'Walk'} all the way${x.gentle ? `, ${EASIER[x.gentle].toLowerCase()}` : ''}${x.trail ? `, ${x.trail}` : ''}` : `${x.legs.some((l) => l.kind === 'bike') ? 'Ride' : 'Walk'} and ${x.legs.filter((l) => l.kind === 'transit').map(lineName).join(' and ')}`;
  return el('li', { class: open && 'open' },
    el('button', { type: 'button', id: `way-${i}`, 'aria-expanded': String(open), 'aria-controls': open && 'details', onclick: () => toggle(i) },
      el('span', { class: 'visually-hidden' }, `${name}, `), el('span', { class: 'when' }, el('strong', {}, duration(x.minutes)), ' ', el('span', { id: `clock-${i}`, class: 'clock' }, rowClock(x, Date.now()))), tinyHill(x, heightRange(trip.ways)),
      signs(x), el('span', { class: 'up' }, slope(UP), feet(x.climbFt), el('span', { class: 'visually-hidden' }, ' uphill')),
      (x.gentle || x.trail) && el('span', { class: 'gentle', 'aria-hidden': 'true' }, x.trail ?? EASIER[x.gentle]),
      x.elevators?.length > 0 && el('span', { class: 'broken' }, `Elevator out at ${x.elevators.join(' and ')}`)),
    open && el('div', { id: 'details' }, ...details(x)));
}

// Uphill and downhill on the parts you ride.
const rise = (o) => el('p', { class: 'rise' },
  el('span', {}, slope(UP), el('b', {}, feet(o.climbFt)), 'up'),
  el('span', {}, slope(DOWN), el('b', {}, feet(o.dropFt)), 'down'),
  isRide(o) && (trip.result.gentle || trip.result.trail) && el('span', {}, el('b', {}, `${Math.round(o.legs[0].steep.top)}%`), 'steepest'));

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
  drawBar(o);
  const skipped = new Map(o.legs.filter((l) => l.kind === 'transit').map((l) => [l, hills.get(`${l.from}>${l.to}`)]));
  $('hill').replaceChildren(hillChart(o, skipped, $('hill').clientWidth || 375));
}

// What opens inside a way: when to leave, the parts, the hills, the streets, and the way to its steps.
function details(o) {
  const first = !isRide(o);
  return [
    ...alerts(),
    first && el('div', { class: 'lead' }, el('p', { id: 'leave' }), el('span', { id: 'live', hidden: true }, 'Live')),
    el('div', { id: 'bar' }),
    o.legs.some((l) => l.kind === 'bike') && rise(o),
    el('div', { id: 'hill' }),
    streetKey(o),
    el('div', { class: 'acts' }, el('button', { type: 'button', id: 'see-steps', onclick: openSteps, 'aria-label': first ? 'Steps: stops and turns' : 'Steps: turn by turn' }, STEPS(), 'Steps'), startButton(o)),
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
  $('answer').replaceChildren(...(trip.steps ? [...alerts(), stepList(o), startButton(o)].filter(Boolean) : [
    el('h2', { class: 'visually-hidden' }, trip.ways.length === 1 ? 'One way to get there' : `${trip.ways.length} ways to get there`),
    trip.result.note && el('p', { class: 'alert' }, trip.result.note),
    el('ul', { class: 'ways' }, ...trip.ways.map(way), trip.result.more && el('li', { class: 'more', 'aria-label': 'Looking for more ways' }, el('i'), el('i'))),
    el('button', { type: 'button', class: 'again', onclick: planAgain }, 'Plan again'),
  ].filter(Boolean)));
  if (trip.steps && isRide(o) && !unfolded.length) for (const d of $('answer').querySelectorAll('.bike details, .walk details')) d.open = true; // nothing else to see
  for (const id of unfolded) if ($(id)) $(id).open = true;
  if (focus) $(focus)?.focus({ preventScroll: true });
  if (o && !trip.steps) drawHill();
  tick();
}

addEventListener('resize', () => { if ($('hill') && !$('answer').hidden) drawHill(); });

// ---- Live navigation ----
// From the tap on Start until the end: the next turn, the wait, the stops left, and where to get off.
let going = null; // { state, off, spot, spotAt, move, last, watch, said, call, stray }
let awake = null, centred = true, sound = saved.read('sound', true);
// The trip as the guide needs it: its parts, the rack at the end and the door it's for.
const route = () => ({ ...shown(), end: { rack: racksFor(shown()).find((x) => x.metres <= 90), to: trip.to } });
const startButton = (o) => navigator.geolocation && (leavingNow() || (o.leaveAt > Date.now() - 120000 && o.leaveAt - Date.now() < 3600000))
  && el('button', { type: 'button', class: 'start', onclick: start }, 'Start');
$('closer').addEventListener('click', () => map.zoom(1.7));
$('wider').addEventListener('click', () => map.zoom(1 / 1.7));
// The map follows the rider until they slide or twist it. The compass turns it north, or back to the way they're going.
let northUp = saved.read('north', false), movedAt = 0;
const LOOK = 10000; // on the bike, with hands on the bars, the map comes back by itself after this long
map.whenMoved((away) => { if (choosing) nameSpot(); centred = false; movedAt = Date.now(); $('recentre').hidden = !(going || away); }, () => { if (!going) $('recentre').hidden = true; });
function backToMe() { centred = true; $('recentre').hidden = true; drawRider(); }
$('recentre').addEventListener('click', () => { if (!going) { map.showTrip(); return; } if (going.spot) guideNow(); backToMe(); });
function showCompass(turn) {
  $('compass').hidden = !going && Math.abs(Math.sin(turn / 2)) < 0.01;
  $('compass').firstElementChild.style.transform = `rotate(${-turn}rad)`;
  $('compass').setAttribute('aria-label', going && centred && northUp ? 'Turn the map the way I’m going' : 'Turn the map north');
}
map.whenTurned(showCompass);
$('compass').addEventListener('click', () => {
  if (!going || !centred) { map.faceNorth(); return; }
  northUp = !northUp; saved.write('north', northUp);
  showCompass(map.view().turn); drawRider();
});

function start() {
  if (going) return;
  centred = true;
  going = { state: begin(shown(), null), spot: null, spotAt: 0, said: '', rerouted: 0 };
  going.watch = navigator.geolocation.watchPosition(({ coords }) => {
    if (!going) return;
    const first = !going.spot;
    if (!first && coords.accuracy > 100) return; // underground a phone may guess from far-off cell towers
    going.spot = { lat: coords.latitude, lon: coords.longitude }; going.spotAt = Date.now(); going.blocked = false;
    going.move = motion(going.move, coords, going.spotAt); going.fresh = true;
    going.off = dismount(going.off, going.move);
    if (first) going.state = begin(shown(), flatSpot());
    guideNow(); drawRider();
  }, (e) => { if (going) { going.blocked = e.code === 1; guideNow(); } }, { ...WHERE, maximumAge: 2000 });
  going.timer = setInterval(guideNow, 1000);
  document.body.classList.add('going');
  $('going').hidden = false; $('recentre').hidden = true; showCompass(map.view().turn);
  keepAwake(); showSound(); guideNow();
  $('end').focus({ preventScroll: true });
}
const flatSpot = () => going.spot && [going.spot.lat, going.spot.lon];
function stopGoing() {
  if (!going) return;
  navigator.geolocation.clearWatch(going.watch); clearInterval(going.timer);
  going = null; awake?.release().catch(() => {}); awake = null;
  globalThis.speechSynthesis?.cancel();
  document.body.classList.remove('going', 'asking');
  $('going').hidden = $('turn').hidden = $('recentre').hidden = true;
  map.setHere(null); map.showAll(); showCompass(0);
}
$('end').addEventListener('click', stopGoing);
$('did').addEventListener('click', () => {
  if (!going?.did) return;
  if (typeof going.did === 'function') { going.did(); return; }
  going.state = Object.fromEntries(Object.entries({ ...going.state, ...going.did }).filter(([k, v]) => v || k === 'aboard' || k === 'leg'));
  guideNow(); drawRider();
});
function keepAwake() { navigator.wakeLock?.request('screen').then((lock) => { if (going) awake = lock; else lock.release(); }).catch(() => {}); }
document.addEventListener('visibilitychange', () => { if (going && !document.hidden) { keepAwake(); guideNow(); } });
function showSound() { $('sound').textContent = sound ? 'Sound on' : 'Sound off'; $('sound').setAttribute('aria-pressed', String(sound)); }
$('sound').addEventListener('click', () => { sound = !sound; saved.write('sound', sound); if (!sound) globalThis.speechSynthesis?.cancel(); showSound(); });
function speak(stamp, text) { // each thing is said once
  if (!going || going.said === stamp) return;
  going.said = stamp;
  if (!sound || !globalThis.speechSynthesis) return;
  speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance((going.hello ?? '') + text)); going.hello = '';
}
const spoken = (miles) => (miles < 0.19 ? `${Math.max(50, Math.round(miles * 105.6) * 50)} feet` : miles > 0.95 && miles < 1.05 ? '1 mile' : `${miles.toFixed(1)} miles`);

const doorWords = (door) => `${door.lift ? 'the elevator' : ''}${door.lift && door.name ? ', ' : ''}${door.name}`;
const inTo = (door, station) => (door.lift ? `the ${station} elevator${door.name ? `, ${door.name}` : ''}` : `${station}${door.name ? `, ${door.name}` : ''}`);
const nearWhat = (i) => { const next = shown().legs.slice(i + 1).find((l) => l.kind === 'transit'); return next ? next.from : trip.to.name; };
// What to show for each moment of the trip: a sign, one big thing, a line under it, and what to say aloud.
function moment(now, view) {
  const { leg } = view, i = going.state.leg, stopName = leg && placeName(leg.to);
  const o = shown(), after = o.legs[i + 1];
  if (view.kind === 'done') return { big: 'You’re there', text: trip.to.name, stamp: 'done', say: 'You have arrived.' };
  if (going.blocked) return { big: 'No location', text: 'Allow location for this page to follow the trip.', bad: true };
  if (trip.trouble) return { big: 'Plan again', text: trip.trouble, bad: true, stamp: trip.trouble, say: trip.trouble };
  if (view.kind === 'missed') return { big: 'Missed it?', text: `${lineName(leg)} left at ${short(leg.departAt)}`, bad: true, did: ['Find the next one', () => reroute(true)], stamp: `missed ${i}`, say: `${lineName(leg)} has left.` };
  const feet = distance(view.miles ?? 0), bikeToo = view.bike ? 'your bike ' : '';
  if (view.kind === 'unlock') return { sign: KEY(), big: 'Unlock', text: `the Lime ${leg.lime}`, stamp: `unlock ${i}`, say: `Unlock the Lime ${leg.lime}.` };
  if (view.kind === 'park') return { sign: LOCK(), big: 'Park', text: `the Lime ${leg.lime}, near ${nearWhat(i)}`, stamp: `park ${i}`, say: `Park the Lime near ${nearWhat(i)}.`, did: ['Parked', { parked: true }] };
  if (view.kind === 'lock') return { sign: LOCK(), big: 'Lock up', text: view.miles > 0.01 ? `Bike racks ${feet} away` : 'at the bike racks', stamp: 'lock', say: 'Lock your bike at the racks.', did: ['Locked', { parked: true }] };
  if (view.kind === 'foot') { const to = view.door ? inTo(view.goal, view.door.from) : i < o.legs.length ? placeName(leg.to) : trip.to.name; return { sign: SIGNS.walk(), big: feet, text: `Walk to ${to}`, stamp: `foot ${i}`, say: `Walk to ${to}.` }; }
  if (view.kind === 'enter') return { sign: view.goal.lift ? LIFT() : SIGNS.walk(), big: feet, text: inTo(view.goal, leg.from), note: `${lineName(leg)} leaves ${view.minutes ? `in ${view.minutes} min` : 'now'}`, stamp: `enter ${i}`, say: `Walk ${bikeToo}to ${inTo(view.goal, leg.from)}. ${lineName(leg)} leaves in ${view.minutes} minute${view.minutes === 1 ? '' : 's'}.`, did: ['I’m inside', { inside: true }] };
  if (view.kind === 'exit') return { sign: view.goal?.lift ? LIFT() : SIGNS.walk(), big: 'Get off', text: view.goal?.name ? `Leave by ${doorWords(view.goal)}` : `at ${view.from.to}`, stamp: `exit ${i}`, say: `Get off at ${view.from.to}.${view.goal?.name ? ` Leave by ${doorWords(view.goal)}.` : ''}`, did: ['I’m outside', { out: true }] };
  if (view.kind === 'wait') return { did: ['On board', { aboard: true, lag: Math.max(0, now - leg.departAt), hold: false, clock: false }], sign: VEHICLE(leg.service), big: view.minutes ? `${view.minutes} min` : 'Now', text: `Wait for ${lineName(leg)}${leg.toward ? ` to ${leg.toward}` : ''}`, stamp: `wait ${i}`, say: `${leg.ends?.on?.door && i ? 'Go in here. ' : ''}Wait for ${lineName(leg)}${leg.toward ? ` to ${leg.toward}` : ''}. It leaves at ${short(leg.departAt)}.` };
  if (view.kind === 'aboard') {
    const last = view.stops === 1;
    if (after?.stay) return { sign: VEHICLE(leg.service), big: 'Stay on', text: `It becomes ${lineName(after)} at ${leg.to}`, stamp: `stay ${i}`, say: `Stay on. It becomes ${lineName(after)}.` };
    return { did: view.clock && !last && now < leg.departAt + 600000 ? ['Still waiting', { aboard: false, clock: false, hold: true }] : null, sign: VEHICLE(leg.service), big: last ? 'Next stop' : `${view.stops} stops`, text: `Get off at ${leg.to}`, stamp: `aboard ${i} ${last}`, say: last ? `Get off at the next stop, ${leg.to}.` : `Stay on for ${view.stops} stops. Get off at ${leg.to}.` };
  }
  if (going.finding) return { big: 'New route', text: trip.to.name };
  if (going.around || (going.stray?.kind === 'back' && going.stray.sure)) return { sign: tulip('uturnLeft', '#fff'), big: 'Turn around', text: `to ${trip.to.name}`, stamp: `back ${i} ${going.around ? going.rerouted : going.stray.since}`, say: 'Turn around when it’s safe.' };
  if (view.kind === 'lost') return { big: distance(view.miles), text: 'Off the route', bad: true, stamp: `lost ${i}`, say: 'You are off the route.' };
  if (view.kind === 'turn') {
    const lift = /^elevator$/i.test(view.toward), cue = lift ? `${TURNS[view.step.turn]?.replace(/ (on|onto|to|at)$/, '') ?? 'On'} to the elevator` : cueText(view.step) + (view.toward ? ` toward ${view.toward}` : ''), after = !lift && view.then && TURNS[view.then.step.turn]?.replace(/ (on|onto|to|at)$/, '').toLowerCase();
    going.call = callout(going.call, { key: `turn ${i} ${view.index}`, metres: view.metres, speed: going.move?.speed, walking: leg.kind === 'walk' });
    const { key, stage, say } = going.call;
    return { sign: tulip(view.step.turn, '#fff'), big: distance(view.miles), text: cue, then: after && tulip(view.then.step.turn, '#fff'), stamp: `${key} ${stage}`, say: say && (stage === 3 ? cue : `In ${spoken(view.miles)}, ${cue}`) + (after ? `, then ${after}` : '') };
  }
  const goal = after?.lime ? `the Lime ${after.lime}` : after?.kind === 'transit' ? (view.door ? inTo(view.door, after.from) : after.from) : stopName;
  return { big: distance(view.miles), text: leg.lime && after ? `Park the Lime near ${after.kind === 'transit' ? after.from : 'here'}` : `to ${goal && !/^(Default vehicle type|Origin)$/.test(goal) ? goal : trip.to.name}`, stamp: `move ${i}`, say: '' };
}
function guideNow() {
  if (!going || !shown()) return;
  const now = Date.now(), o = route(), spot = flatSpot(), was = going.state.leg;
  going.state = advance(o, going.state, spot, now, going.spotAt, { speed: going.move?.speed, walking: Boolean(going.off?.parked) });
  if (going.state.leg !== was) going.off = null;
  const view = guide(o, going.state, spot, now, going.spotAt, { at: going.last?.leg === going.state.leg ? going.last.at : 0, course: going.move?.course ?? null });
  const riding = ['turn', 'move', 'lost'].includes(view.kind) && Boolean(view.p);
  if (riding && view.p.off < 40) going.last = { leg: going.state.leg, at: view.p.at };
  if (going.fresh) { going.stray = riding ? stray(going.stray, view.p, view.leg, going.move) : null; going.fresh = false; going.around &&= riding && behind(view.p, view.leg, going.move); }
  const turned = view.kind !== going.view?.kind;
  going.view = view;
  const m = !spot && !going.blocked && view.kind !== 'done' ? { big: 'Finding you…', text: trip.to.name } : moment(now, view);
  $('turn').hidden = false;
  $('turn').classList.toggle('bad', Boolean(m.bad));
  $('turn').replaceChildren(...[m.sign, el('div', {}, el('b', {}, m.big), el('span', {}, m.text), !m.bad && (view.late ? el('em', {}, `You may miss the ${short(view.late.departAt)} ${lineName(view.late)}`) : m.note && el('em', {}, m.note))), m.then && el('div', { class: 'then' }, 'then', m.then)].filter(Boolean));
  $('eta').replaceChildren(el('b', {}, short(view.arriveAt)), `${duration((view.arriveAt - now) / 60000)} left`);
  if (view.kind === 'done') { $('eta').replaceChildren(el('b', {}, short(now))); $('end').textContent = 'Done'; } else $('end').textContent = 'End';
  // One button for what a phone can't tell by itself. It stays in place, so a tap is never lost.
  going.did = m.did?.[1]; $('did').hidden = !m.did; $('did').textContent = m.did?.[0] ?? '';
  document.body.classList.toggle('asking', Boolean(m.did));
  if (m.stamp && m.say) speak(m.stamp, m.say); else if (m.stamp) going.said = m.stamp;
  if (!centred && view.leg?.kind === 'bike' && going.move?.speed > 2 && now - movedAt > LOOK) backToMe();
  if (turned) drawRider(); // a new part of the trip can begin with no new location, as underground
  // Off the route: find a new way from here. A rider already on a Lime is left to steer back, since a new plan would start with a walk to another one.
  if (going.stray?.kind === 'off' && going.stray.sure && now - going.rerouted > 12000 && !view.leg.lime) reroute();
}
// The rider on the map, with the corner ahead of them. On a bus or train it's a dot, with north up.
function drawRider() {
  if (!going?.move || !going.view) return;
  const { leg, p, kind, metres, corner, goal } = going.view, turning = kind === 'turn' && metres < 400 && !going.finding;
  const inTunnel = kind === 'exit' && goal && Date.now() - going.spotAt > 20000;
  const here = inTunnel ? { ...goal, heading: null } : goal && kind !== 'move' ? { ...going.spot, heading: going.move.course } : !leg || leg.kind === 'transit' ? { ...going.spot, heading: null } : pose(leg, p, going.move);
  map.ride({ ...here, follow: centred, north: northUp, near: Boolean(goal) || kind === 'park' || (turning && metres < 110), goal, corner: turning ? piece(leg, corner - 20, corner + 20) : null });
}
async function reroute(asked = false) {
  const mine = going;
  going.rerouted = Date.now(); going.finding = true;
  const had = shown(), lines = (o) => o.legs.filter((l) => l.kind === 'transit').map((l) => l.line).join('|');
  const from = { name: 'My location', detail: '', kind: '', ...ahead(going.move), mine: true };
  const { to, bike, transit, maxTransfers } = trip;
  try {
    const result = await post('/api/plan', { from: at(from), to: at(to), when: { mode: 'now' }, bike, transit, maxTransfers }, PLANNING);
    if (going !== mine || result.problem || (!asked && !going.stray)) return; // back on the route by themselves
    const ways = waysOf(result), alike = ways.filter((o) => lines(o) === lines(had)), same = ways.indexOf(alike.find((o) => o.gentle === had.gentle && o.trail === had.trail) ?? alike[0]);
    trip = { ...trip, from, when: { mode: 'now' }, result, ways, updatedAt: result.plannedAt };
    pickers.from.set(from); form.elements.when.value = 'now'; showWhen(); nameFilters();
    show(Math.max(0, same));
    going.state = begin(shown(), flatSpot()); going.stray = going.call = going.last = going.off = null; going.said = ''; going.fresh = false; going.hello = 'New route. ';
    const { leg } = going.state, first = shown().legs[leg];
    going.around = first.kind !== 'transit' && first.points.length > 1 && behind({ at: 0 }, first, going.move); // the way there starts behind them
  } catch { /* keep the old route and try again later */ } finally { mine.finding = false; }
  if (going === mine) { guideNow(); drawRider(); }
}
// A new route starts a little ahead of the rider, where they'll be when it arrives.
function ahead({ spot: [lat, lon], course, speed }) {
  const metres = course === null ? 0 : Math.min(25, speed * 2);
  return { lat: lat + (metres * Math.cos(course)) / 111320, lon: lon + (metres * Math.sin(course)) / (111320 * Math.cos((lat * Math.PI) / 180)) };
}
