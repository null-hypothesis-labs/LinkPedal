import { retime, brokenTransfer, LOAD_BIKE_MIN, UNSURE_MIN } from '/trip.js';

const $ = (id) => document.getElementById(id);
const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric' });
const time = (ms) => clock.format(ms);
const REFRESH_MS = 30000;

// Builds an element. Text always goes in as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
}
async function post(path, body) {
  let res;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  } catch { throw new Error('No connection. Check your signal and try again.'); }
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

// Recent places, kept on this device only.
const recents = {
  read() { try { return JSON.parse(localStorage.getItem('recent')) ?? []; } catch { return []; } },
  add(place) {
    if (place.mine) return;
    const rest = this.read().filter((p) => p.name !== place.name || p.detail !== place.detail);
    try { localStorage.setItem('recent', JSON.stringify([place, ...rest].slice(0, 5))); } catch { /* private window */ }
  },
};

// ---- Search boxes ----
const chosen = { to: null, from: null };

function picker(id) {
  const input = $(id), list = $(`${id}-list`);
  const other = id === 'to' ? 'from' : 'to';
  let places = [], active = -1, asked = 0, timer;

  function close() { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function pick(place) {
    clearTimeout(timer); asked++;
    chosen[id] = place;
    input.value = place.name;
    close();
    note('');
    if (!chosen[other]) $(other).focus();
  }
  function highlight(i) {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    if (i >= 0) input.setAttribute('aria-activedescendant', `${id}-${i}`);
  }
  function show() {
    list.replaceChildren(...places.map((p, i) => el('li', { role: 'option', id: `${id}-${i}`, 'aria-selected': 'false', onpointerdown: (e) => { e.preventDefault(); pick(p); } },
      p.name, el('span', {}, [p.kind, p.detail].filter(Boolean).join(' · ')))));
    list.hidden = !places.length;
    input.setAttribute('aria-expanded', String(places.length > 0));
    if (places.length) highlight(0);
  }
  async function find() {
    const turn = ++asked;
    const text = input.value.trim();
    if (text.length < 2) { places = []; return close(); }
    try {
      const near = chosen[other] && { lat: chosen[other].lat, lon: chosen[other].lon };
      const found = (await post('/api/search', { text, near })).places;
      if (turn !== asked) return; // a newer search is on its way
      places = found;
      show();
      note(places.length ? '' : `No place called “${text}” around Seattle. Try a street address.`);
    } catch (error) { if (turn === asked) note(error.message); }
  }
  input.addEventListener('input', () => { chosen[id] = null; clearTimeout(timer); timer = setTimeout(find, 120); });
  input.addEventListener('focus', () => input.select());
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + places.length) % places.length); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(places[active]); }
    else if (e.key === 'Escape') close();
  });
  return { pick };
}
const pickers = { to: picker('to'), from: picker('from') };
const note = (text) => { $('form-note').textContent = text; };

function locate() {
  return new Promise((ok, bad) => {
    if (!navigator.geolocation) return bad(new Error('This browser can’t share your location. Type your start instead.'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => ok({ name: 'My location', detail: '', kind: '', lat: coords.latitude, lon: coords.longitude, mine: true }),
      () => bad(new Error('We couldn’t get your location. Type your start instead.')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 },
    );
  });
}
$('locate').addEventListener('click', async () => {
  note('');
  $('locate').disabled = true;
  try { pickers.from.pick(await locate()); } catch (error) { note(error.message); $('from').focus(); }
  $('locate').disabled = false;
});

$('when').addEventListener('change', () => {
  const later = $('when').value !== 'now';
  $('time').hidden = !later;
  if (later && !$('time').value) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(Date.now() + 3600000).map((x) => [x.type, x.value]));
    $('time').value = `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  }
});

function showRecents() {
  const places = recents.read();
  $('recent').hidden = !places.length;
  $('recent-list').replaceChildren(...places.map((p) => el('li', {}, el('button', { type: 'button', onclick: () => pickers.to.pick(p) }, p.name, el('span', {}, p.detail || p.kind)))));
}

// ---- The answer ----
let trip = null; // { from, to, when, result, shown }
let ticking, refreshing;

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!chosen.to) { note('Pick where you’re going from the list.'); return $('to').focus(); }
  if (!chosen.from) { note('Pick where you’re starting, or use your location.'); return $('from').focus(); }
  const mode = $('when').value;
  if (mode !== 'now' && !$('time').value) { note('Pick a date and time.'); return $('time').focus(); }
  findTrip({ from: chosen.from, to: chosen.to, when: { mode, time: $('time').value } });
});

async function findTrip({ from, to, when }) {
  $('go').disabled = true;
  $('go').textContent = 'Finding your way…';
  note('');
  try {
    const at = ({ lat, lon }) => ({ lat, lon });
    const result = await post('/api/plan', { from: at(from), to: at(to), when });
    if (result.problem) { goHome(); return note(result.problem); }
    recents.add(to);
    trip = { from, to, when, result, shown: result.best, updatedAt: result.plannedAt };
    openAnswer();
  } catch (error) { goHome(); note(error.message); } finally {
    $('go').disabled = false;
    $('go').textContent = 'Find my way';
  }
}

function openAnswer() {
  clearInterval(ticking); clearInterval(refreshing);
  $('home').hidden = true;
  $('answer').hidden = false;
  draw();
  scrollTo(0, 0);
  $('leave').focus({ preventScroll: true });
  ticking = setInterval(tick, 1000);
  refreshing = setInterval(refresh, REFRESH_MS);
}
function goHome() {
  clearInterval(ticking); clearInterval(refreshing);
  $('answer').hidden = true;
  $('home').hidden = false;
  showRecents();
}

const isRide = (o) => !o.legs.some((l) => l.kind === 'transit');
const placeName = (name) => (name === 'Origin' ? trip.from.name : name === 'Destination' ? trip.to.name : name);
const lineName = (l) => (l.service === 'Bus' ? (/line/i.test(l.line) ? l.line : `Bus ${l.line}`) : l.service === 'Link' ? `Link ${l.line}` : l.line || l.service);
const planner = (when) => (when.mode === 'now' ? 'now' : 'later');

function leaveText(o, now) {
  if (planner(trip.when) === 'now') {
    if (isRide(o)) return { text: isRide(trip.result.best) ? 'Just ride' : 'Leave now', go: true };
    const left = Math.floor((o.leaveAt - now) / 60000);
    if (left < -1) return { text: 'You missed it', missed: true };
    if (left < 1) return { text: 'Leave now', go: true };
    if (left < 60) return { text: `Leave in ${left} min` };
  }
  return { text: `Leave at ${time(o.leaveAt)}` };
}
function statusText(o, now) {
  if (isRide(o)) return { text: 'No waiting. Go when you like.' };
  const age = Math.round((now - trip.updatedAt) / 1000);
  if (o.live && age <= 90) return { text: `Live · updated ${age < 5 ? 'just now' : `${age} s ago`}`, live: true };
  if (planner(trip.when) === 'now') return { text: `Scheduled · no live time, so we added ${UNSURE_MIN} min` };
  return { text: `Scheduled · ${day.format(o.leaveAt)}` };
}

function tick() {
  const now = Date.now(), o = trip.shown;
  const leave = leaveText(o, now), status = statusText(o, now);
  const h = $('leave');
  if (h.textContent !== leave.text) h.textContent = leave.text;
  h.classList.toggle('go', Boolean(leave.go));
  $('status').textContent = status.text;
  $('status').classList.toggle('live', Boolean(status.live));
  const arriveAt = isRide(o) && planner(trip.when) === 'now' ? now + o.minutes * 60000 : o.arriveAt;
  $('arrive').textContent = `Arrive ${time(arriveAt)} · ${duration(o.minutes)} ${o.minutes < 60 ? 'door to door' : 'total'}`;
  $('missed').hidden = !leave.missed;
}

let busy = false;
async function refresh() {
  const o = trip.shown;
  const ids = o.legs.filter((l) => l.id).map((l) => l.id);
  if (busy || !ids.length || planner(trip.when) !== 'now' || document.hidden) return;
  busy = true;
  try {
    const { updates, at } = await post('/api/refresh', { ids });
    if (trip.shown !== o) return;
    const cancelled = ids.some((id) => updates[id]?.cancelled);
    trip.shown = retime(o, updates);
    trip.updatedAt = at;
    trip.trouble = cancelled ? 'This trip was cancelled.' : brokenTransfer(trip.shown) ? 'A delay means you’d miss the transfer.' : null;
    draw();
  } catch { /* keep the last times; the label falls back to Scheduled after 90 seconds */ } finally { busy = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && trip && !$('answer').hidden) { tick(); refresh(); } });

async function planAgain() {
  let { from } = trip;
  if (from.mine) { try { from = await locate(); } catch { /* use the last known spot */ } }
  $('answer').querySelectorAll('.again').forEach((b) => { b.disabled = true; b.textContent = 'Finding your way…'; });
  await findTrip({ ...trip, from });
}

// Skips rides too short to matter, such as the last few feet inside a station.
const worthShowing = (o) => o.legs.filter((l) => l.kind === 'transit' || l.miles > 0.02);

function strip(o) {
  const legs = worthShowing(o), tight = legs.length > 3;
  return el('ol', { class: tight ? 'strip tight' : 'strip', 'aria-label': 'Your trip in order' }, ...legs.map((l) => {
    const at = l.kind === 'transit' ? time(l.departAt).replace(/ [AP]M/, '') : '';
    const name = l.kind === 'transit' ? lineName(l) : l.kind === 'bike' ? 'Bike' : 'Walk';
    const li = el('li', { class: l.kind }, el('small', {}, tight ? name.replace(/^(Link|Bus) /, '') : [name, at].filter(Boolean).join(' · ')), duration(l.minutes), tight && at ? el('small', {}, at) : null);
    li.style.flexGrow = String(Math.max(1, Math.round(l.minutes)));
    return li;
  }));
}
const TURNS = {
  depart: 'Start on', left: 'Left on', slightlyLeft: 'Slight left on', hardLeft: 'Sharp left on', right: 'Right on', slightlyRight: 'Slight right on',
  hardRight: 'Sharp right on', continue: 'Continue on', uturnLeft: 'U-turn onto', uturnRight: 'U-turn onto', circleClockwise: 'Take the circle to', circleCounterclockwise: 'Take the circle to',
  enterStation: 'Enter the station at', exitStation: 'Leave the station at', elevator: 'Take the elevator at', followSigns: 'Follow signs to',
};
const distance = (miles) => (miles < 0.095 ? `${Math.max(10, Math.round(miles * 528) * 10)} ft` : `${miles.toFixed(1)} mi`);

function legList(o) {
  return el('ol', { class: 'legs' }, ...worthShowing(o).map((l) => {
    if (l.kind === 'transit') {
      return el('li', {}, el('h3', { class: 'transit' }, `${lineName(l)}${l.toward ? ` toward ${l.toward}` : ''}`),
        el('p', { class: 'quiet' }, `${time(l.departAt)} from ${l.from}`), el('p', { class: 'quiet' }, `${time(l.arriveAt)} at ${l.to}`));
    }
    return el('li', {}, el('h3', { class: l.kind }, `${l.kind === 'bike' ? 'Ride' : 'Walk'} to ${placeName(l.to)}`),
      el('p', { class: 'quiet' }, `${duration(l.minutes)} · ${distance(l.miles)} · ${feet(l.climbFt)} of climbing`),
      el('ol', {}, ...l.steps.map((s) => el('li', {}, `${TURNS[s.turn] ?? 'Continue on'} ${s.street || 'the path'}, ${distance(s.miles)}`))));
  }));
}

function compareRide(o, ride) {
  if (!ride || isRide(o)) return null;
  const later = Math.round(ride.elapsedMin - o.elapsedMin), climb = Math.round(ride.climbFt - o.climbFt);
  const byArrival = trip.when.mode === 'arrive';
  const timing = later === 0 ? (byArrival ? 'Leaves at the same time' : 'Arrives at the same time')
    : `${byArrival ? 'You’d leave' : 'Arrives'} ${duration(Math.abs(later))} ${byArrival === later > 0 ? 'earlier' : 'later'}`;
  const effort = climb === 0 ? '' : `, with ${feet(Math.abs(climb))} ${climb > 0 ? 'more' : 'less'} climbing`;
  return el('button', { type: 'button', class: 'card option', onclick: () => show(ride) }, el('b', {}, `Ride all the way: ${duration(ride.minutes)}`), el('span', {}, `${timing}${effort}.`));
}
// The one instruction that matters first: which stop to ride to.
function goTo(o) {
  const legs = worthShowing(o), i = legs.findIndex((l) => l.kind === 'transit');
  if (i < 0) return `Ride ${distance(o.miles)} all the way`;
  const before = legs.slice(0, i);
  if (!before.length) return `Board at ${legs[i].from}`;
  return `${before.some((l) => l.kind === 'bike') ? 'Ride' : 'Walk'} ${duration(before.reduce((n, l) => n + l.minutes, 0))} to ${legs[i].from}`;
}
function optionButton(o) {
  const rides = o.legs.filter((l) => l.kind === 'transit');
  return el('button', { type: 'button', class: 'card option', onclick: () => show(o) },
    el('b', {}, `${rides.map(lineName).join(', then ')} from ${rides[0].from}`),
    el('span', {}, `Leave ${time(o.leaveAt)}, arrive ${time(o.arriveAt)} · ${duration(o.rideMin)} of riding · ${feet(o.climbFt)} of climbing`));
}
function show(o) { trip.shown = o; trip.trouble = null; draw(); scrollTo(0, 0); $('leave').focus({ preventScroll: true }); refresh(); }

function draw() {
  const { result, shown: o } = trip;
  const openSteps = $('answer').querySelector('details')?.open && $('answer').dataset.key === key(o);
  const others = [result.best, ...result.others].filter((x) => key(x) !== key(o) && !isRide(x));
  const first = o.legs.find((l) => l.kind === 'transit');
  const nodes = [
    el('button', { type: 'button', class: 'back', onclick: goHome }, '‹ New trip'),
    el('p', { class: 'eyebrow' }, `To ${trip.to.name}`),
    el('h1', { id: 'leave', class: 'leave', tabindex: '-1' }),
    el('p', { class: 'go-to' }, goTo(o)),
    el('p', { id: 'status', class: 'status' }),
    trip.trouble ? el('div', { class: 'warn', role: 'alert' }, el('b', {}, trip.trouble), 'Plan again for the next best way.') : null,
    el('div', { id: 'missed', class: 'warn', hidden: '' }, el('b', {}, 'This one has probably gone'), 'Plan again to get the next one.'),
    result.note && isRide(o) ? el('p', { class: 'warn' }, result.note) : null,
    el('div', { class: 'card plan' }, strip(o),
      el('p', { id: 'arrive', class: 'arrive' }),
      el('p', { class: 'quiet' }, `${duration(o.rideMin)} of riding, ${feet(o.climbFt)} of climbing${first ? `. Includes ${LOAD_BIKE_MIN + (first.live ? 0 : UNSURE_MIN)} min to get your bike on board.` : '.'}`)),
    o.next ? el('div', { class: 'warn' }, el('b', {}, 'If you miss it'), `Next is ${nextName(o)} at ${time(o.next.departAt)}. You’d arrive ${time(o.next.arriveAt)}.`) : null,
    el('details', { class: 'card' }, el('summary', {}, 'Step by step'), legList(o)),
    el('button', { type: 'button', class: 'secondary again', onclick: planAgain }, 'Plan again'),
  ];
  const ride = compareRide(o, result.ride);
  if (ride || others.length) nodes.push(el('h2', {}, 'Other ways'), ...others.map(optionButton), ride);
  $('answer').replaceChildren(...nodes.filter(Boolean));
  $('answer').dataset.key = key(o);
  if (openSteps) $('answer').querySelector('details').open = true;
  tick();
}
const key = (o) => o.legs.map((l) => l.id ?? l.kind).join('|');
const nextName = (o) => lineName({ ...o.legs.find((l) => l.kind === 'transit'), line: o.next.line });

showRecents();
