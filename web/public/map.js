// Draws our own street map on a canvas, with pan, pinch and wheel zoom.
import { CITY } from './city.js';
import { UNITS, project, unproject, metresPerUnit } from './geo.js';
import { INK, DIRT, rideColor, rideWidth, lineStyle, shortLine } from './dom.js';

const C = { land: '#ffffff', water: '#cde5ee', park: '#e1eed2', road: '#e2e4e7', edge: '#d3d6da', main: '#fbf0cb', mainEdge: '#e3d6a6', freeway: '#f5dc9d', path: '#b3c3f3', foot: '#dedad1' };
const FAR = 0.017, MIN = 0.0016, MAX = 1.6; // screen pixels to one map unit
// Street widths in pixels at three zooms: 0.02, 0.1 and 0.5 pixels a unit
const WIDTH = { 0: [2.6, 6, 18], 1: [2, 6, 18], 2: [1.5, 5, 16], 3: [1, 4, 14], 4: [0.4, 2.6, 12], 5: [0, 1, 6], 6: [0.5, 1.6, 4], 7: [0, 0.7, 2.5], 9: [0.8, 1.4, 2.5] };
const REACH = [75, 150, 300, 500], FEW = 2; // metres around a pickup, and how many Limes are enough
const LIME = '#c3f000', SCOOTER = new Path2D('M17 2h4l3 11.5M21.5 5 24 14M8 16h10l5-6M3.4 16a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0M22.4 16a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0');
const BIKE = new Path2D('M7 14 11 5h9l3 9M11 5l4 9H7M15 14l5-9-1-3h4M8 3h5M2.2 14a4.8 4.8 0 1 0 9.6 0a4.8 4.8 0 1 0-9.6 0M18.2 14a4.8 4.8 0 1 0 9.6 0a4.8 4.8 0 1 0-9.6 0');
const FONT = '"Avenir Next Condensed", "Roboto Condensed", "Arial Narrow", sans-serif-condensed, sans-serif';

const widthAt = (type, scale) => {
  const [a, b, c] = WIDTH[type], t = Math.log(scale / 0.1) / Math.log(5);
  return t < 0 ? Math.max(0, b + (b - a) * Math.max(t, -1)) : b + (c - b) * Math.min(t, 1.3);
};
function trace(path, flat, close) {
  let x = 0, y = 0;
  for (let i = 0; i < flat.length; i += 2) {
    x += flat[i]; y += flat[i + 1];
    if (i) path.lineTo(x, y); else path.moveTo(x, y);
  }
  if (close) path.closePath();
}
function prepare(data) {
  const area = (list) => { const p = new Path2D(); for (const rings of list) for (const r of rings) trace(p, r, true); return p; };
  const roads = {}, names = [];
  for (const [type, , , , name, ...steps] of data.roads) {
    trace(roads[type] ??= new Path2D(), steps);
    if (name && type >= 1 && type <= 6) names.push([data.names[name - 1], type, steps]);
  }
  return { water: area(data.water), park: area(data.park), roads, names };
}

const ACCENT = '#d6411a'; // the app's orange
export function createMap(box) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Map of the trip. The same route is written out below.');
  box.prepend(canvas);
  const g = canvas.getContext('2d');
  let [cx, cy] = project(CITY.centre.lat, CITY.centre.lon), scale = 0.0075;
  let turn = 0, cos = 1, sin = 0, eye = 0.5; // how far the map is turned, and how far down the screen its middle sits
  let W = 0, H = 0, far = null, drawing = false, trip = null, here = null, going = false, bend = null, goal = null, limes = null, pickups = [], racks = [], moved = () => {}, settled = () => {}, turned = () => {}, told = 0, following = false;
  const tiles = new Map();
  const redraw = () => { if (!drawing) { drawing = true; requestAnimationFrame(() => { drawing = false; draw(); }); } };

  fetch('/map/far').then((r) => r.json()).then((d) => { far = { ...prepare({ ...d, names: [] }), origin: d.origin, places: d.places }; redraw(); }).catch(() => {});
  function tile(x, y) {
    const key = `${x}_${y}`;
    if (!tiles.has(key)) {
      tiles.set(key, null);
      fetch(`/map/${key}`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) { tiles.set(key, prepare(d)); redraw(); } }).catch(() => tiles.delete(key));
    }
    return tiles.get(key);
  }
  const face = (angle) => { turn = angle; cos = Math.cos(angle); sin = Math.sin(angle); };
  const at = (x, y) => { const a = (x - cx) * scale, b = (y - cy) * scale; return [a * cos + b * sin + W / 2, b * cos - a * sin + H * eye]; };
  const under = (px, py) => { const a = (px - W / 2) / scale, b = (py - H * eye) / scale; return [cx + a * cos - b * sin, cy + b * cos + a * sin]; };

  function layer(parts) { // parts: [[prepared, originX, originY]]
    const each = (fn) => { for (const [p, ox, oy] of parts) { g.save(); g.translate(...at(ox, oy)); g.rotate(-turn); g.scale(scale, scale); fn(p); g.restore(); } };
    each((p) => { g.fillStyle = C.park; g.fill(p.park, 'evenodd'); });
    each((p) => { g.fillStyle = C.water; g.fill(p.water, 'evenodd'); });
    const line = (type, color, extra = 0, dash = []) => {
      const w = widthAt(type, scale);
      if (w < 0.25) return;
      each((p) => { if (!p.roads[type]) return; g.strokeStyle = color; g.lineWidth = (w + extra) / scale; g.setLineDash(dash.map((d) => d / scale)); g.stroke(p.roads[type]); });
      g.setLineDash([]);
    };
    line(7, C.foot, 0, [3, 2]); line(5, C.road);
    if (scale > 0.05) { line(4, C.edge, 1.4); line(4, '#fff'); } else line(4, C.road);
    line(6, C.path);
    for (const t of [3, 2, 1, 0]) line(t, t < 3 ? C.mainEdge : C.edge, 1.4);
    line(3, '#fff'); line(2, C.main); line(1, C.main); line(0, C.freeway);
    line(9, '#a3a7ae');
  }
  const taken = [];
  function label(text, x, y, size, { angle = 0, color = INK, weight = 600, align = 'center' } = {}) {
    g.font = `${weight} ${size}px ${FONT}`;
    const w = g.measureText(text).width, r = Math.abs(Math.cos(angle)) * w / 2 + 5, h = Math.abs(Math.sin(angle)) * w / 2 + size * 0.7;
    const mid = align === 'left' ? x + w / 2 : x;
    if (mid + r < 0 || mid - r > W || y + h < 0 || y - h > H) return false;
    if (taken.some(([a, b, c, d]) => Math.abs(mid - a) < r + c && Math.abs(y - b) < h + d)) return false;
    taken.push([mid, y, r, h]);
    g.save(); g.translate(x, y); g.rotate(angle);
    g.textAlign = align; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.strokeStyle = '#fff'; g.lineWidth = 4; g.strokeText(text, 0, 0);
    g.fillStyle = color; g.fillText(text, 0, 0); g.restore();
    return w;
  }
  function streetNames(parts) {
    const seen = new Map();
    for (const [p, ox, oy] of parts) {
      for (const [name, type, steps] of p.names) {
        if (scale < 0.16 && type > 3) continue;
        let x = ox + steps[0], y = oy + steps[1], long = 0, best = null;
        for (let i = 2; i < steps.length; i += 2) {
          const l = Math.hypot(steps[i], steps[i + 1]);
          if (l > long) { long = l; best = [x + steps[i] / 2, y + steps[i + 1] / 2, Math.atan2(steps[i + 1], steps[i])]; }
          x += steps[i]; y += steps[i + 1];
        }
        if (!best || long * scale < name.length * 3.2) continue;
        const [px, py] = at(best[0], best[1]);
        if (px < 0 || px > W || py < 0 || py > H) continue;
        if (seen.get(name)?.some(([a, b]) => Math.hypot(a - px, b - py) < 260)) continue;
        const lean = best[2] - turn, angle = Math.atan(Math.tan(lean)); // the right way up, however the map is turned
        if (label(name.replace(/\bNortheast\b/, 'NE').replace(/\bNorthwest\b/, 'NW').replace(/\bSoutheast\b/, 'SE').replace(/\bSouthwest\b/, 'SW').replace(/\bAvenue\b/, 'Ave').replace(/\bStreet\b/, 'St'), px, py, 12, { angle, color: '#4a4d52', weight: 500 })) seen.set(name, [...(seen.get(name) ?? []), [px, py]]);
      }
    }
  }
  function route(points, from, to) {
    g.beginPath();
    for (let i = from; i <= to; i++) { const [x, y] = at(...points[i]); if (i === from) g.moveTo(x, y); else g.lineTo(x, y); }
  }
  // Limes to choose from where a trip picks one up. The circle starts small and grows until there are a few in it.
  let circles = [];
  function circleLimes() {
    circles = (limes ? pickups : []).map(([x, y]) => {
      const unit = metresPerUnit(unproject(x, y)[0]), far = (l) => Math.hypot(l[0] - x, l[1] - y) * unit;
      const close = limes.filter((l) => far(l) <= REACH.at(-1)), reach = REACH.find((m) => close.filter((l) => far(l) <= m).length >= FEW) ?? REACH.at(-1);
      return { x, y, r: reach / unit, limes: close.filter((l) => far(l) <= reach) };
    });
  }
  function drawLimes() {
    for (const c of circles) {
      g.beginPath(); g.arc(...at(c.x, c.y), Math.max(14, c.r * scale), 0, 7); g.fillStyle = 'rgba(195, 240, 0, .28)'; g.fill(); g.strokeStyle = '#8fb300'; g.lineWidth = 1.5; g.stroke();
    }
    if (scale < 0.05) return; // too small to tell apart
    const near = scale > 0.2, size = (near ? 20 : 8) / scale, r = near ? 11 : 4.5, seen = new Set();
    for (const [ux, uy, scooter] of circles.flatMap((c) => c.limes)) {
      const [x, y] = at(ux, uy);
      const cell = `${Math.floor(ux / size)}_${Math.floor(uy / size)}`; // tied to the ground, so dots don't jump as the map moves
      if (seen.has(cell)) continue;
      seen.add(cell);
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = LIME; g.fill(); g.strokeStyle = near ? INK : '#5c7a00'; g.lineWidth = near ? 1.5 : 1; g.stroke();
      if (near) { g.save(); g.translate(x - 8.4, y - 5.6); g.scale(0.56, 0.56); g.strokeStyle = INK; g.lineWidth = 2.4; g.stroke(scooter ? SCOOTER : BIKE); g.restore(); }
    }
  }
  // Places to lock a bike near the end: a blue P, as on the street signs. Left out when the map is too small to tell them from the end.
  function drawRacks() {
    if (scale < 0.12) return;
    g.font = '700 12px "Avenir Next", Avenir, "Segoe UI", Roboto, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [ux, uy] of racks) {
      const [x, y] = at(ux, uy);
      g.beginPath(); g.roundRect(x - 8.5, y - 8.5, 17, 17, 3); g.fillStyle = '#1040d8'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke();
      g.fillStyle = '#fff'; g.fillText('P', x, y + 0.5);
    }
  }
  function drawChoices() { // every way in grey, until one is picked
    for (const [color, width] of [['#fff', 8], ['#6b7178', 4]]) for (const line of choices) { route(line, 0, line.length - 1); g.strokeStyle = color; g.lineWidth = width; g.stroke(); }
  }
  function drawTrip() {
    g.lineJoin = 'round';
    for (const l of trip.legs) {
      if (l.kind !== 'transit' || !l.line.length) continue;
      route(l.line, 0, l.line.length - 1);
      g.lineCap = 'round'; g.strokeStyle = '#fff'; g.lineWidth = 9; g.stroke();
      g.strokeStyle = INK; g.lineWidth = 7; g.stroke(); // a dark edge, so yellow stands out on the map
      g.strokeStyle = l.color; g.lineWidth = 4.5; g.stroke();
    }
    for (const l of trip.legs) {
      if (l.kind === 'transit' || !l.line.length) continue;
      g.lineCap = 'round'; route(l.line, 0, l.line.length - 1); g.strokeStyle = '#fff'; g.lineWidth = 12; g.stroke();
      if (l.kind === 'walk') { g.setLineDash([0.1, 9]); g.strokeStyle = INK; g.lineWidth = 5; g.stroke(); g.setLineDash([]); continue; }
      for (const r of l.streets ?? [{ kind: 'calm', paved: true, from: 0, to: l.line.length - 1 }]) {
        const stroke = (color, width) => { g.strokeStyle = color; g.lineWidth = width; g.stroke(); };
        route(l.line, r.from, r.to);
        if (!r.paved) stroke(DIRT, rideWidth(r.kind) + 6);
        stroke(rideColor(r.kind), rideWidth(r.kind));
      }
    }
    for (const { at: [x, y], name } of trip.stops) {
      g.beginPath(); g.arc(...at(x, y), 6.5, 0, 7); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = INK; g.lineWidth = 3; g.stroke();
    }
  }
  function marks(from, to) { // a triangle to start and two rings to finish, as on an orienteering map
    if (from) { const [x, y] = at(...from); g.beginPath(); g.moveTo(x, y - 12); g.lineTo(x + 11, y + 8); g.lineTo(x - 11, y + 8); g.closePath(); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = INK; g.lineWidth = 3; g.lineJoin = 'miter'; g.stroke(); }
    if (to) { const [x, y] = at(...to); g.beginPath(); g.arc(x, y, 12, 0, 7); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = INK; g.lineWidth = 3; g.stroke(); g.beginPath(); g.arc(x, y, 5.5, 0, 7); g.stroke(); }
  }
  function lineSigns() { // the line's number, halfway along it
    for (const l of trip.legs) {
      if (l.kind !== 'transit' || l.line.length < 2) continue;
      const seen = l.line.map((p) => at(...p)), long = seen.reduce((n, p, i) => n + (i ? Math.hypot(p[0] - seen[i - 1][0], p[1] - seen[i - 1][1]) : 0), 0);
      let left = long / 2, i = 1;
      for (; i < seen.length - 1; i++) { const d = Math.hypot(seen[i][0] - seen[i - 1][0], seen[i][1] - seen[i - 1][1]); if (d > left) break; left -= d; }
      const [x, y] = seen[i];
      g.font = `700 14px ${FONT}`;
      const w = g.measureText(l.sign).width / 2 + 6;
      if (long < w * 2 + 24 || taken.some(([a, b, c, d]) => Math.abs(x - a) < w + c && Math.abs(y - b) < 11 + d)) continue;
      taken.push([x, y, w, 11]);
      g.fillStyle = l.color; g.fillRect(x - w, y - 10, w * 2, 20);
      g.fillStyle = l.text; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(l.sign, x, y + 1);
    }
  }
  // Stop names go beside, above or below the stop, wherever there's room.
  function stopNames() {
    const spots = [...ends.filter(Boolean).map((p) => [...at(...p), 14, 14]), ...trip.stops.map((s) => [...at(...s.at), 8, 8])];
    taken.push(...spots);
    lineSigns();
    const done = new Set();
    for (const { at: [ux, uy], name } of trip.stops) {
      if (done.has(name)) continue;
      const [x, y] = at(ux, uy);
      g.font = `700 14px ${FONT}`;
      const w = g.measureText(name).width / 2;
      if ([[x + w + 15, y], [x - w - 15, y], [x, y - 20], [x, y + 20], [x + w * 0.7, y - 20], [x - w * 0.7, y + 20]].some(([a, b]) => a - w > 4 && a + w < W - 4 && b > 10 && b < H - 10 && label(name, a, b, 14, { weight: 700 }))) done.add(name);
    }
  }
  // The next turn, drawn on the street: a white arrow that follows the corner.
  function drawBend() {
    const seen = bend.map((p) => at(...p)), [x, y] = seen.at(-1);
    let i = seen.length - 2;
    while (i > 0 && Math.hypot(x - seen[i][0], y - seen[i][1]) < 8) i--;
    const lean = Math.atan2(y - seen[i][1], x - seen[i][0]);
    const head = (size, on) => { g.beginPath(); for (const [a, b] of [[on, 0], [-size, size], [-size, -size]]) g.lineTo(x + a * Math.cos(lean) - b * Math.sin(lean), y + a * Math.sin(lean) + b * Math.cos(lean)); g.closePath(); };
    const shaft = () => { g.beginPath(); for (const [a, b] of seen) g.lineTo(a, b); };
    g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = g.fillStyle = INK;
    shaft(); g.lineWidth = 12; g.stroke(); head(10, 14); g.lineWidth = 6; g.stroke(); g.fill();
    g.strokeStyle = g.fillStyle = '#fff'; shaft(); g.lineWidth = 6; g.stroke(); head(10, 14); g.fill();
  }
  // The rider: an arrow pointing the way they're going, or a dot when that isn't known.
  function drawGoal() { // a dotted line to it, straight, and a pin
    const [x, y] = at(...goal), [hx, hy] = at(here.x, here.y);
    if (Math.hypot(x - hx, y - hy) > 34) { g.beginPath(); g.moveTo(hx, hy); g.lineTo(x, y); g.lineCap = 'round'; g.setLineDash([0.1, 11]); g.strokeStyle = '#fff'; g.lineWidth = 9; g.stroke(); g.strokeStyle = ACCENT; g.lineWidth = 6; g.stroke(); g.setLineDash([]); }
    g.beginPath(); g.arc(x, y, 13, 0, 7); g.fillStyle = ACCENT; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 4; g.stroke();
    g.beginPath(); g.arc(x, y, 4, 0, 7); g.fillStyle = '#fff'; g.fill();
  }
  function drawHere() {
    g.save(); g.translate(...at(here.x, here.y)); g.beginPath();
    if (here.heading === null) g.arc(0, 0, 7.5, 0, 7);
    else { g.rotate(here.heading - turn); g.moveTo(0, -17); g.lineTo(13, 14); g.lineTo(0, 7); g.lineTo(-13, 14); g.closePath(); }
    g.lineJoin = 'round'; g.strokeStyle = '#fff'; g.lineWidth = 7; g.stroke(); g.fillStyle = INK; g.fill(); g.restore();
  }
  let ends = [null, null], choices = [];

  function draw() {
    if (turn !== told) turned(told = turn);
    const ratio = Math.min(devicePixelRatio || 1, 2);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.fillStyle = C.land; g.fillRect(0, 0, W, H);
    g.lineCap = 'round'; g.lineJoin = 'round';
    taken.length = 0;
    const parts = [];
    if (scale >= FAR) {
      const corners = [under(0, 0), under(W, 0), under(0, H), under(W, H)], reach = (i, pick) => Math.floor(pick(...corners.map((c) => c[i])) / UNITS);
      const x0 = reach(0, Math.min), x1 = reach(0, Math.max), y0 = reach(1, Math.min), y1 = reach(1, Math.max);
      let ready = true;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const t = tile(x, y); if (t) parts.push([t, x * UNITS, y * UNITS]); else ready = false; }
      if (!ready && far) layer([[far, ...far.origin]]);
      layer(parts);
    } else if (far) layer([[far, ...far.origin]]);
    if (limes) drawLimes();
    drawRacks();
    if (trip) drawTrip(); else drawChoices();
    if (goal && here) drawGoal();
    if (bend) drawBend();
    marks(going ? null : ends[0], ends[1]);
    if (here) drawHere();
    if (trip) stopNames();
    if (scale > 0.09) streetNames(parts);
    if (far) for (const [name, rank, x, y] of far.places) if (rank === 0 ? scale < 0.05 : rank === 1 ? scale > 0.007 && scale < 0.2 : scale > 0.014 && scale < 0.2) label(name, ...at(x, y), rank ? 13 : 17, { weight: rank ? 500 : 700, color: rank ? '#4a4d52' : INK });
  }

  function clampView() {
    scale = Math.min(MAX, Math.max(MIN, scale));
    const { north, south, east, west } = CITY.box, [x0, y0] = project(north, west), [x1, y1] = project(south, east);
    const hold = (c, a, b, half) => (b - a < half * 2 ? (a + b) / 2 : Math.min(b - half, Math.max(a + half, c))); // stay on the map we have
    cx = hold(cx, x0, x1, W / 2 / scale); cy = hold(cy, y0, y1, H / 2 / scale);
  }
  const flatten = () => { glide = null; going = following = false; swinging++; own = 1; face(0); eye = 0.5; }; // north up again
  function zoom(by, px, py) {
    const [ux, uy] = under(px, py);
    scale = Math.min(MAX, Math.max(MIN, scale * by));
    const [nx, ny] = under(px, py);
    cx += ux - nx; cy += uy - ny;
    if (!going) clampView();
    redraw();
  }
  const slide = (dx, dy) => { cx -= (dx * cos - dy * sin) / scale; cy -= (dy * cos + dx * sin) / scale; if (!going) clampView(); };
  // Turns the map by this much around a spot on the screen, which stays where it is.
  function spin(by, px, py) {
    const [ux, uy] = under(px, py);
    face(turn + by);
    const [nx, ny] = under(px, py);
    cx += ux - nx; cy += uy - ny;
    if (!going) clampView();
    redraw();
  }
  let swinging = 0;
  function faceNorth() { // swings round, so it's clear what moved
    const mine = ++swinging, began = performance.now(), from = Math.atan2(sin, cos);
    glide = null;
    const step = () => {
      if (mine !== swinging) return;
      const t = calm.matches ? 1 : Math.min(1, (performance.now() - began) / 250);
      spin(from * (1 - t) - turn, W / 2, H / 2);
      if (t < 1) requestAnimationFrame(step);
    };
    step();
  }
  // While the map follows a rider, a pinch only changes how close it is. Sliding or twisting it lets go of the rider.
  function nearer(by, px, py) {
    if (!following) { zoom(by, px, py); return; }
    const was = own;
    own = Math.min(3, Math.max(0.2, own * by)); glide = null;
    zoom(own / was, ...at(here.x, here.y));
  }
  const letGo = () => { glide = null; following = false; swinging++; moved(); };
  const TWIST = 0.2, SLIDE = 36; // how far two fingers go before a pinch counts as a twist or a slide: radians and pixels
  const fingers = new Map();
  let down = [0, 0], grip = null; // where the last finger landed, and two fingers down: how far they've twisted and moved since
  const spot = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, down = spot(e)); grip = null; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    const was = [...fingers.values()], now = spot(e);
    const old = fingers.get(e.pointerId);
    fingers.set(e.pointerId, now);
    if (fingers.size === 1) {
      if (following && Math.hypot(now[0] - down[0], now[1] - down[1]) < 10) return; // a touch, or the first finger of a pinch
      letGo();
      if (e.buttons === 2 || e.ctrlKey) spin((old[0] - now[0]) / 150, W / 2, H / 2); // a mouse turns the map with the right button
      else { slide(now[0] - old[0], now[1] - old[1]); redraw(); }
    } else if (fingers.size === 2) {
      const next = [...fingers.values()], gap = ([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid = ([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const lean = ([a, b]) => Math.atan2(b[1] - a[1], b[0] - a[0]), by = swing(0, lean(next) - lean(was), 1);
      const [mx, my] = mid(next), [ox, oy] = mid(was);
      grip ??= { twist: 0, x: ox, y: oy, turning: false, free: !following };
      grip.twist += by; grip.turning ||= Math.abs(grip.twist) > TWIST;
      grip.free ||= grip.turning || Math.hypot(mx - grip.x, my - grip.y) > SLIDE;
      if (!grip.free) { nearer(gap(next) / gap(was), mx, my); return; }
      letGo(); slide(mx - ox, my - oy);
      if (grip.turning) spin(-by, mx, my);
      zoom(gap(next) / gap(was), mx, my);
    }
  });
  for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, (e) => {
    fingers.delete(e.pointerId);
    if (grip?.turning && Math.abs(Math.atan2(sin, cos)) < 0.12) faceNorth(); // so close to north that it's meant to be
    grip = null;
  });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (!following) moved(); nearer(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), ...spot(e)); }, { passive: false });
  canvas.addEventListener('dblclick', (e) => nearer(2, ...spot(e)));

  let framed = null, home = null, sized = false; // home: what was last shown whole, to come back to
  function frame(points, pad = 34, above = 26, below = 50) { // leaves room for the buttons
    if (!points.length || !W) return;
    swinging++; face(0); eye = 0.5; // the whole trip is shown with north up
    let [w, n, e, s] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); n = Math.min(n, y); s = Math.max(s, y); }
    scale = Math.min(0.3, (W - pad * 2) / Math.max(1, e - w), (H - above - below) / Math.max(1, s - n));
    cx = (w + e) / 2; cy = (n + s) / 2 + (below - above) / 2 / scale;
    clampView(); redraw(); home = points; settled();
  }
  new ResizeObserver(() => {
    if (!box.clientWidth) return; // the home page hides the map on a phone
    const ratio = Math.min(devicePixelRatio || 1, 2);
    [W, H] = [box.clientWidth, box.clientHeight];
    canvas.width = W * ratio; canvas.height = H * ratio;
    if (!sized) { sized = true; scale = Math.max(scale, W / (project(0, CITY.box.east)[0] - project(0, CITY.box.west)[0])); clampView(); } // fill a wide screen
    if (framed) frame(framed); else redraw();
  }).observe(box);

  const flat = (p) => project(p.lat, p.lon);
  // Following a rider: each new place is reached with a short slide, so the map doesn't jump once a second.
  let glide = null, own = 1; // own: the rider's own zoom, from the + and - buttons
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const mix = (a, b, t) => a + (b - a) * t, swing = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
  function glideOn() {
    if (!glide) return;
    const { from, to, began, follow } = glide, t = calm.matches || from.far ? 1 : Math.min(1, (performance.now() - began) / 600);
    if (t < 1 && performance.now() - glide.drawn < 30) { requestAnimationFrame(glideOn); return; } // 30 pictures a second is smooth enough, and kinder to the battery
    glide.drawn = performance.now();
    here = { x: mix(from.x, to.x, t), y: mix(from.y, to.y, t), heading: to.heading === null ? null : swing(from.heading ?? to.heading, to.heading, t) };
    if (follow) { [cx, cy] = [mix(from.cx, to.x, t), mix(from.cy, to.y, t)]; face(swing(from.turn, to.turn, t)); scale = mix(from.scale, to.scale, t); eye = mix(from.eye, to.eye, t); }
    draw();
    if (t < 1) requestAnimationFrame(glideOn); else glide = null;
  }
  return {
    zoom: (by) => nearer(by, W / 2, H * eye),
    faceNorth,
    whenTurned(fn) { turned = fn; },
    // away: the map is moved by hand, and there's a trip to come back to. back: the whole trip is in view again.
    whenMoved(away, back) { moved = () => { framed = null; away(Boolean(home)); }; settled = back; },
    showTrip() { if (home) { flatten(); frame(framed = home); } },
    setEnds(from, to) {
      ends = [from && flat(from), to && flat(to)];
      const both = going ? [] : ends.filter(Boolean);
      if (both.length === 2) frame(framed = both); else if (both.length) { framed = home = null; [cx, cy] = both[0]; scale = 0.05; clampView(); }
      redraw();
    },
    setTrip(option, ways = []) {
      choices = ways.flatMap((o) => o.legs).filter((l) => l.points.length > 1).map((l) => l.points.map((p) => project(...p)));
      pickups = (option ? [option] : ways).flatMap((o) => o.legs).filter((l) => l.lime && l.points.length).map((l) => project(...l.points[0]))
        .filter(([x, y], i, all) => all.findIndex(([a, b]) => Math.hypot(a - x, b - y) < 100) === i);
      circleLimes();
      trip = option && {
        legs: option.legs.map((l) => ({ kind: l.kind, streets: l.streets, ...lineStyle(l), sign: l.kind === 'transit' ? shortLine(l) : '', line: l.points.map((p) => project(...p)) })),
        stops: option.legs.filter((l) => (l.kind === 'transit' || l.lime) && l.points.length).flatMap((l) => (l.lime ? [{ name: `Lime ${l.lime}`, at: project(...l.points[0]) }]
          : [{ name: l.from, at: project(...l.points[0]) }, { name: l.to, at: project(...l.points.at(-1)) }])),
      };
      const seen = trip ? trip.legs.flatMap((l) => l.line) : choices.flat();
      if (seen.length && !going) frame(framed = [...seen, ...ends.filter(Boolean)]);
      redraw();
    },
    // One place on the map, with north up.
    setHere(position) { flatten(); bend = goal = null; here = position && { x: flat(position)[0], y: flat(position)[1], heading: null }; redraw(); },
    // goal is a place to walk to, like a station door.
    // A rider on the move. heading is in radians clockwise from north, turn the corner ahead as [lat, lon] pairs, near when it's close.
    // north keeps the map still under them. Otherwise it turns so that the way they're going is up.
    ride({ lat, lon, heading = null, near = false, corner = null, goal: place = null, follow, north = false }) {
      const [x, y] = project(lat, lon), first = !going || !here;
      going = true; goal = place && project(place.lat, place.lon); bend = corner?.length > 1 ? corner.map((p) => project(...p)) : null;
      following = follow;
      if (follow) { framed = null; swinging++; }
      const now = here ?? { x, y, heading };
      glide = { from: { ...now, cx, cy, turn, scale, eye, far: first || Math.hypot(now.x - x, now.y - y) > 500 }, to: { x, y, heading, turn: north ? 0 : heading ?? 0, eye: north || heading === null ? 0.5 : 0.68, scale: Math.min(MAX, (near ? 0.75 : 0.45) * own) }, began: performance.now(), drawn: 0, follow };
      glideOn();
    },
    setLimes(list) { limes = list && list.map(([lat, lon, scooter]) => [...project(lat, lon), scooter]); circleLimes(); redraw(); },
    setRacks(list) { racks = list.map((s) => project(s.lat, s.lon)); redraw(); },
    showSpot([lat, lon]) { flatten(); framed = null; [cx, cy] = project(lat, lon); scale = 0.42; clampView(); redraw(); moved(); },
    showAll() { flatten(); if (trip) frame(framed = [...trip.legs.flatMap((l) => l.line), ...ends.filter(Boolean)]); },
    // One spot in the middle of the screen, for picking a place.
    lookAt(place) { flatten(); framed = null; if (place) [cx, cy] = flat(place); scale = place ? 0.42 : Math.max(scale, 0.05); clampView(); redraw(); },
    view: () => ({ at: unproject(cx, cy), scale, turn }),
  };
}
