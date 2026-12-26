// A second bike route for a ride with a sudden steep hill: a few minutes longer, but without the wall.
// The engine weighs the feet climbed, not how steep they are, so it sends a rider up a 17% block to save a minute.
// So we ask it for other ways: with other settings, and through a street on each side of the steep part.

const STEEP = 0.07; // counted as steep
const WALL = 8; // percent over 300 ft: from here on a rider is offered another way
const ASIDE = [250, 600, 1200]; // metres to each side of the steep part
const OTHER_WAYS = ['time:1,slope:0,safety:0', 'time:0,slope:1,safety:0', 'time:0,slope:0,safety:1'];
const STEP = 15, SPAN = 6; // the slope is measured over 6 steps of 15 metres, about 300 ft

// profile: [{distance, elevation}] in metres. top: the steepest 300 ft in percent. feet: the climb on steep ground. parts: where it is, hardest first.
export function steepness(profile) {
  const p = (profile ?? []).filter((x) => x.elevation !== null), heights = [];
  if (p.length < 2) return { top: 0, feet: 0, parts: [] };
  for (let d = p[0].distance, j = 0; d <= p.at(-1).distance; d += STEP) {
    while (j < p.length - 2 && p[j + 1].distance < d) j++;
    const [a, b] = [p[j], p[j + 1]], share = b.distance > a.distance ? (d - a.distance) / (b.distance - a.distance) : 1;
    heights.push(a.elevation + (b.elevation - a.elevation) * Math.max(0, Math.min(1, share)));
  }
  let top = 0, feet = 0;
  const parts = [];
  for (let i = 0; i + SPAN < heights.length; i++) {
    const slope = (heights[i + SPAN] - heights[i]) / (SPAN * STEP), middle = (i + SPAN / 2) * STEP;
    top = Math.max(top, slope * 100);
    if (slope < STEEP) continue;
    feet += slope * STEP * 3.281;
    const last = parts.at(-1);
    if (last && middle - last.to <= 60) { last.to = middle; last.weight += slope; } else parts.push({ from: middle, to: middle, weight: slope });
  }
  return { top, feet, parts: parts.sort((a, b) => b.weight - a.weight) };
}

const apart = (a, b) => Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 75000);

// Metres of a line that go over ground it has covered already. A way through a street to the side can go in and straight back out.
export function goneOver(points) {
  const seen = new Map();
  let far = 0, twice = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]], length = apart(a, b);
    for (let s = 0; s < length; s += 10, far += 10) {
      const cell = [0, 1].map((k) => Math.round(((a[k] + ((b[k] - a[k]) * s) / length) * (k ? 75000 : 111320)) / 12)).join();
      if (!seen.has(cell)) seen.set(cell, far); else if (far - seen.get(cell) > 60) twice += 10;
    }
  }
  return twice;
}

// The spots to each side of the ride's hardest steep parts.
function aside(ride) {
  const spots = [];
  for (const part of ride.steep.parts.slice(0, 2)) {
    let far = 0, i = 1;
    while (i < ride.points.length - 1 && (far += apart(ride.points[i - 1], ride.points[i])) < (part.from + part.to) / 2) i++;
    const here = ride.points[i], before = ride.points[Math.max(0, i - 4)], after = ride.points[Math.min(ride.points.length - 1, i + 3)];
    const [x, y] = [(after[1] - before[1]) * 75000, (after[0] - before[0]) * 111320], length = Math.hypot(x, y) || 1;
    for (const metres of ASIDE) for (const side of [metres, -metres]) spots.push({ lat: here[0] + (side * x) / length / 111320, lon: here[1] - (side * y) / length / 75000 });
  }
  return spots;
}

// ride: riding all the way. Gives back { ride, gentle }: gentle is null when no other way is worth a line,
// and the ride itself is swapped when another way is no longer, no higher, less steep and no busier.
export async function gentler(ride, { from, to, at }, { otp, streets }) {
  const leg = (o) => o?.legs.length === 1 && o.legs[0].kind === 'bike' ? o.legs[0] : null;
  const first = leg(ride);
  if (!(first?.steep?.top >= WALL)) return { ride, gentle: null };
  const busy = (o) => (o.busyMiles ??= streets.describe(leg(o).points).runs.reduce((n, r) => n + (r.kind === 'busy' ? r.miles : 0), 0));
  const cost = (o) => o.minutes + leg(o).steep.feet * 0.08 + Math.max(0, leg(o).steep.top - 6) * 0.8 + busy(o) * 2;
  const twice = goneOver(first.points);
  const fair = (o) => leg(o) && o.minutes <= ride.minutes + Math.max(6, ride.minutes * 0.3) && o.climbFt <= ride.climbFt * 1.1 + 30
    && busy(o) <= busy(ride) + 0.3 && goneOver(leg(o).points) <= twice + 20;
  const through = async (o) => (await Promise.all(aside(leg(o)).map((spot) => otp.rideVia({ stops: [from, streets.toStreet(spot), to], at }).catch(() => null)))).filter(fair);

  const found = (await Promise.all([through(ride), ...OTHER_WAYS.map((way) => otp.rideVia({ stops: [from, to], at, way }).catch(() => null).then((o) => (fair(o) ? [o] : [])))])).flat();
  const lead = [ride, ...found].sort((a, b) => cost(a) - cost(b))[0];
  if (lead !== ride && leg(lead).steep.top >= WALL) found.push(...await through(lead)); // one wall gone, another left

  // The steepest part has to be clearly easier: that's the number on the page.
  const less = (o) => { const s = leg(o).steep, drop = first.steep.top - s.top; return s.feet <= first.steep.feet * 0.8 && (drop >= 3 || (drop >= 2 && s.feet <= first.steep.feet / 2)); };
  const best = found.filter(less).sort((a, b) => cost(a) - cost(b))[0];
  if (!best) return { ride, gentle: null };
  if (best.minutes <= ride.minutes && best.climbFt <= ride.climbFt && busy(best) <= busy(ride)) return { ride: best, gentle: null };
  best.gentle = true;
  return { ride, gentle: best };
}
