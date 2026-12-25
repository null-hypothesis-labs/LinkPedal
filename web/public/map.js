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

export function createMap(box) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Map of the trip. The same route is written out below.');
  box.prepend(canvas);
  const g = canvas.getContext('2d');
  let [cx, cy] = project(CITY.centre.lat, CITY.centre.lon), scale = 0.0075;
  let W = 0, H = 0, far = null, drawing = false, trip = null, here = null, limes = null, pickups = [], racks = [], moved = () => {};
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
  const sx = (x) => (x - cx) * scale + W / 2, sy = (y) => (y - cy) * scale + H / 2;

  function layer(parts) { // parts: [[prepared, originX, originY]]
    const each = (fn) => { for (const [p, ox, oy] of parts) { g.save(); g.translate(sx(ox), sy(oy)); g.scale(scale, scale); fn(p); g.restore(); } };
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
        const px = best && sx(best[0]), py = best && sy(best[1]);
        if (!best || long * scale < name.length * 3.2 || px < 0 || px > W || py < 0 || py > H) continue;
        if (seen.get(name)?.some(([a, b]) => Math.hypot(a - px, b - py) < 260)) continue;
        let angle = best[2];
        if (angle > Math.PI / 2) angle -= Math.PI; else if (angle < -Math.PI / 2) angle += Math.PI;
        if (label(name.replace(/\bNortheast\b/, 'NE').replace(/\bNorthwest\b/, 'NW').replace(/\bSoutheast\b/, 'SE').replace(/\bSouthwest\b/, 'SW').replace(/\bAvenue\b/, 'Ave').replace(/\bStreet\b/, 'St'), px, py, 12, { angle, color: '#4a4d52', weight: 500 })) seen.set(name, [...(seen.get(name) ?? []), [px, py]]);
      }
    }
  }
  function route(points, from, to) {
    g.beginPath();
    for (let i = from; i <= to; i++) { const x = sx(points[i][0]), y = sy(points[i][1]); if (i === from) g.moveTo(x, y); else g.lineTo(x, y); }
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
      g.beginPath(); g.arc(sx(c.x), sy(c.y), Math.max(14, c.r * scale), 0, 7); g.fillStyle = 'rgba(195, 240, 0, .28)'; g.fill(); g.strokeStyle = '#8fb300'; g.lineWidth = 1.5; g.stroke();
    }
    if (scale < 0.05) return; // too small to tell apart
    const near = scale > 0.2, size = (near ? 20 : 8) / scale, r = near ? 11 : 4.5, seen = new Set();
    for (const [ux, uy, scooter] of circles.flatMap((c) => c.limes)) {
      const x = sx(ux), y = sy(uy);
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
      const x = sx(ux), y = sy(uy);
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
      g.beginPath(); g.arc(sx(x), sy(y), 6.5, 0, 7); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = INK; g.lineWidth = 3; g.stroke();
    }
  }
  function marks(from, to) { // a triangle to start and two rings to finish, as on an orienteering map
    if (from) { const x = sx(from[0]), y = sy(from[1]); g.beginPath(); g.moveTo(x, y - 12); g.lineTo(x + 11, y + 8); g.lineTo(x - 11, y + 8); g.closePath(); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = INK; g.lineWidth = 3; g.lineJoin = 'miter'; g.stroke(); }
    if (to) { const x = sx(to[0]), y = sy(to[1]); g.beginPath(); g.arc(x, y, 12, 0, 7); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = INK; g.lineWidth = 3; g.stroke(); g.beginPath(); g.arc(x, y, 5.5, 0, 7); g.stroke(); }
  }
  function lineSigns() { // the line's number, halfway along it
    for (const l of trip.legs) {
      if (l.kind !== 'transit' || l.line.length < 2) continue;
      const seen = l.line.map(([x, y]) => [sx(x), sy(y)]), long = seen.reduce((n, p, i) => n + (i ? Math.hypot(p[0] - seen[i - 1][0], p[1] - seen[i - 1][1]) : 0), 0);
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
    const spots = [...ends.filter(Boolean).map(([x, y]) => [sx(x), sy(y), 14, 14]), ...trip.stops.map(({ at: [x, y] }) => [sx(x), sy(y), 8, 8])];
    taken.push(...spots);
    lineSigns();
    const done = new Set();
    for (const { at: [ux, uy], name } of trip.stops) {
      if (done.has(name)) continue;
      const x = sx(ux), y = sy(uy);
      g.font = `700 14px ${FONT}`;
      const w = g.measureText(name).width / 2;
      if ([[x + w + 15, y], [x - w - 15, y], [x, y - 20], [x, y + 20], [x + w * 0.7, y - 20], [x - w * 0.7, y + 20]].some(([a, b]) => a - w > 4 && a + w < W - 4 && b > 10 && b < H - 10 && label(name, a, b, 14, { weight: 700 }))) done.add(name);
    }
  }
  let ends = [null, null], choices = [];

  function draw() {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.fillStyle = C.land; g.fillRect(0, 0, W, H);
    g.lineCap = 'round'; g.lineJoin = 'round';
    taken.length = 0;
    const parts = [];
    if (scale >= FAR) {
      const x0 = Math.floor((cx - W / 2 / scale) / UNITS), x1 = Math.floor((cx + W / 2 / scale) / UNITS);
      const y0 = Math.floor((cy - H / 2 / scale) / UNITS), y1 = Math.floor((cy + H / 2 / scale) / UNITS);
      let ready = true;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const t = tile(x, y); if (t) parts.push([t, x * UNITS, y * UNITS]); else ready = false; }
      if (!ready && far) layer([[far, ...far.origin]]);
      layer(parts);
    } else if (far) layer([[far, ...far.origin]]);
    if (limes) drawLimes();
    drawRacks();
    if (trip) drawTrip(); else drawChoices();
    marks(...ends);
    if (here) {
      const x = sx(here[0]), y = sy(here[1]);
      g.beginPath(); g.arc(x, y, 9, 0, 7); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(x, y, 6, 0, 7); g.fillStyle = INK; g.fill();
    }
    if (trip) stopNames();
    if (scale > 0.09) streetNames(parts);
    if (far) for (const [name, rank, x, y] of far.places) if (rank === 0 ? scale < 0.05 : rank === 1 ? scale > 0.007 && scale < 0.2 : scale > 0.014 && scale < 0.2) label(name, sx(x), sy(y), rank ? 13 : 17, { weight: rank ? 500 : 700, color: rank ? '#4a4d52' : INK });
  }

  function clampView() {
    scale = Math.min(MAX, Math.max(MIN, scale));
    const { north, south, east, west } = CITY.box, [x0, y0] = project(north, west), [x1, y1] = project(south, east);
    const hold = (c, a, b, half) => (b - a < half * 2 ? (a + b) / 2 : Math.min(b - half, Math.max(a + half, c))); // stay on the map we have
    cx = hold(cx, x0, x1, W / 2 / scale); cy = hold(cy, y0, y1, H / 2 / scale);
  }
  function zoom(by, px, py) {
    const ux = cx + (px - W / 2) / scale, uy = cy + (py - H / 2) / scale;
    scale = Math.min(MAX, Math.max(MIN, scale * by));
    cx = ux - (px - W / 2) / scale; cy = uy - (py - H / 2) / scale;
    clampView(); redraw();
  }
  const fingers = new Map();
  const spot = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, spot(e)); });
  canvas.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    const was = [...fingers.values()], now = spot(e);
    const old = fingers.get(e.pointerId);
    fingers.set(e.pointerId, now);
    if (fingers.size === 1) { cx -= (now[0] - old[0]) / scale; cy -= (now[1] - old[1]) / scale; clampView(); redraw(); } else if (fingers.size === 2) {
      const next = [...fingers.values()], gap = ([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid = ([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const [mx, my] = mid(next), [ox, oy] = mid(was);
      cx -= (mx - ox) / scale; cy -= (my - oy) / scale;
      zoom(gap(next) / gap(was), mx, my);
    }
    moved();
  });
  for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, (e) => fingers.delete(e.pointerId));
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); moved(); zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), ...spot(e)); }, { passive: false });
  canvas.addEventListener('dblclick', (e) => zoom(2, ...spot(e)));

  let framed = null, sized = false;
  function frame(points, pad = 34, above = 26, below = 50) { // leaves room for the buttons
    if (!points.length || !W) return;
    let [w, n, e, s] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); n = Math.min(n, y); s = Math.max(s, y); }
    scale = Math.min(0.3, (W - pad * 2) / Math.max(1, e - w), (H - above - below) / Math.max(1, s - n));
    cx = (w + e) / 2; cy = (n + s) / 2 + (below - above) / 2 / scale;
    clampView(); redraw();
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
  return {
    zoom: (by) => zoom(by, W / 2, H / 2),
    whenMoved(fn) { moved = () => { framed = null; fn(); }; },
    setEnds(from, to) {
      ends = [from && flat(from), to && flat(to)];
      const both = ends.filter(Boolean);
      if (both.length === 2) frame(framed = both); else if (both.length) { framed = null; [cx, cy] = both[0]; scale = 0.05; clampView(); }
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
      if (seen.length) frame(framed = [...seen, ...ends.filter(Boolean)]);
      redraw();
    },
    setHere(position, follow) {
      here = position && flat(position);
      if (here && follow) { framed = null; [cx, cy] = here; scale = Math.max(scale, 0.28); clampView(); }
      redraw();
    },
    setLimes(list) { limes = list && list.map(([lat, lon, scooter]) => [...project(lat, lon), scooter]); circleLimes(); redraw(); },
    setRacks(list) { racks = list.map((s) => project(s.lat, s.lon)); redraw(); },
    showSpot([lat, lon]) { framed = null; [cx, cy] = project(lat, lon); scale = 0.42; clampView(); redraw(); },
    showAll() { if (trip) frame(framed = [...trip.legs.flatMap((l) => l.line), ...ends.filter(Boolean)]); },
    view: () => ({ at: unproject(cx, cy), scale }),
  };
}
