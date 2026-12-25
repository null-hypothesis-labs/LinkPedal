// The hill chart: your ride in green, darker where you climb. Hatching is the ground a train or bus carries you over, orange where it climbs.
import { svg, distance, lineStyle, shortLine, rideLine, RIDE } from './dom.js';

// Splits a height line into stretches that climb and stretches that don't.
// A climb is steeper than 1% over a block or so, and gains at least 10 ft; smaller bumps join what's around them.
export function stretches(line, reach = 0.04) {
  const out = [];
  let a = 0, b = 0;
  line.forEach(([d], i) => {
    while (line[a][0] < d - reach) a++;
    while (b < line.length - 1 && line[b][0] < d + reach) b++;
    const up = line[b][1] - line[a][1] > (line[b][0] - line[a][0]) * 5280 * 0.01, last = out.at(-1);
    if (!last || last.up !== up) { if (last) last.to = i; out.push({ up, from: i, to: i }); } else last.to = i;
  });
  const joined = [];
  for (const r of out) {
    const up = r.up && line[r.to][1] - line[r.from][1] >= 10, last = joined.at(-1);
    if (last?.up === up) last.to = r.to; else joined.push({ ...r, up });
  }
  return joined.filter((r) => r.to > r.from);
}

// The lowest and highest ground any of these ways rides on, so their tiny hill lines share one scale. A flat trip stays flat.
export function heightRange(ways) {
  const heights = ways.flatMap((o) => o.legs.flatMap((l) => (l.hill ?? []).map(([, h]) => h)));
  if (!heights.length) return { low: 0, high: 150 };
  const low = Math.min(...heights);
  return { low, high: Math.max(...heights, low + 150) };
}
// A trip's hills as a tiny line: green where you ride, grey where a train, bus or boat carries you. As wide as the time each part takes.
export function tinyHill(option, { low, high }, W = 64, H = 22) {
  const y = (h) => (H - 2 - ((h - low) / (high - low)) * (H - 4)).toFixed(1);
  const legs = option.legs.filter((l) => l.kind === 'transit' || l.hill?.length > 1);
  const total = legs.reduce((n, l) => n + l.minutes, 0) || 1, out = [];
  let x = 0;
  legs.forEach((l, i) => {
    const w = (l.minutes / total) * W;
    if (l.kind === 'transit') {
      const before = legs[i - 1]?.hill?.at(-1)?.[1], after = legs[i + 1]?.hill?.[0]?.[1], a = before ?? after ?? low, b = after ?? before ?? low;
      out.push(svg('path', { d: `M${x.toFixed(1)} ${y(a)}L${(x + w).toFixed(1)} ${y(b)}`, class: 'carried' }));
    } else {
      const long = l.hill.at(-1)[0] || 1, line = l.hill.map(([d, h]) => `${(x + (d / long) * w).toFixed(1)} ${y(h)}`).join('L');
      out.push(svg('path', { d: `M${x.toFixed(1)} ${H}L${line}L${(x + w).toFixed(1)} ${H}Z`, class: 'ground' }), svg('path', { d: `M${line}`, class: 'ridden' }));
    }
    x += w;
  });
  return svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'tiny', 'aria-hidden': 'true' }, ...out);
}

export function hillChart(option, skipped, width) {
  const H = 128, top = 8, base = 94;
  const legs = option.legs.filter((l) => l.kind === 'transit' || l.miles > 0.02);
  const ridden = legs.reduce((n, l) => n + (l.miles ?? 0), 0);
  const rides = legs.filter((l) => l.kind === 'transit').length;
  // Rides aboard are often far longer than the bike parts, so they get at most half the width.
  const wide = (l) => (l.kind === 'transit' ? Math.min(skipped.get(l)?.miles || 1, Math.max(ridden, 0.4) / rides) : l.miles);
  const total = legs.reduce((n, l) => n + wide(l), 0) || 1;
  const small = Math.min(56, width / legs.length / 1.6);
  const spare = width - small * legs.length;
  let x = 0;
  const parts = legs.map((l) => {
    const w = small + (wide(l) / total) * spare, data = l.kind === 'transit' ? skipped.get(l)?.hill ?? [] : l.hill;
    const part = { l, x, w, data, miles: data.at(-1)?.[0] || 1 };
    x += w;
    return part;
  });
  const heights = parts.flatMap((p) => p.data.map(([, h]) => h));
  const low = Math.min(...heights, Infinity) === Infinity ? 0 : Math.min(...heights), high = Math.max(...heights, low);
  const range = Math.max(high - low, 150); // so a flat ride looks flat
  const y = (h) => base - ((h - low) / range) * (base - top);
  const shape = (p) => p.data.map(([d, h]) => `${(p.x + (d / p.miles) * p.w).toFixed(1)} ${y(h).toFixed(1)}`);
  const areas = (p, climb, rest) => {
    const at = shape(p), foot = (i) => `${at[i].split(' ')[0]} ${base}`;
    return stretches(p.data).map(({ up, from, to }) => svg('path', { d: `M${foot(from)}L${at.slice(from, to + 1).join('L')}L${foot(to)}Z`, fill: up ? climb : rest }));
  };

  const out = [];
  parts.forEach((p, i) => {
    if (p.l.kind !== 'transit') { out.push(...areas(p, '#a5d6b3', '#e4f3e8'), p.data.length > 1 && svg('path', { d: `M${shape(p).join('L')}`, fill: 'none', stroke: RIDE, 'stroke-width': 2.5 })); return; }
    out.push(...areas(p, 'url(#hatch-up)', 'url(#hatch)'));
    const a = y(parts[i - 1]?.data.at(-1)?.[1] ?? p.data[0]?.[1] ?? low), b = y(parts[i + 1]?.data[0]?.[1] ?? p.data.at(-1)?.[1] ?? low);
    const track = { x1: p.x, y1: a, x2: p.x + p.w, y2: b };
    const { color, text } = lineStyle(p.l);
    out.push(svg('line', { ...track, stroke: color, 'stroke-width': 9 }), svg('line', { ...track, stroke: text, 'stroke-width': 3, 'stroke-dasharray': '9 9' }));
  });
  // Under the ground line: what each stretch is like to ride.
  for (const p of parts) {
    if (p.l.kind === 'transit') continue;
    let at = p.x;
    const miles = p.l.streets.reduce((n, r) => n + r.miles, 0) || 1;
    for (const r of p.l.streets) {
      const w = (r.miles / miles) * p.w;
      out.push(...rideLine(at, at + w, base + 10, r.kind, r.paved));
      at += w;
    }
  }
  out.push(svg('line', { x1: 0, x2: width, y1: base, y2: base, stroke: '#c4c8ce', 'stroke-width': 1 }));
  for (const p of parts) {
    const text = p.l.kind === 'transit' ? shortLine(p.l) : distance(p.l.miles);
    out.push(svg('text', { x: p.x + p.w / 2, y: H - 6, 'text-anchor': 'middle', class: 'under', style: p.l.kind === 'transit' && 'font-weight:700;fill:#0b0b0c' }, text));
  }
  const hatch = (id, color) => svg('pattern', { id, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, svg('rect', { width: 6, height: 6, fill: '#fff' }), svg('line', { x1: 0, x2: 0, y1: 0, y2: 6, stroke: color, 'stroke-width': 1.8 }));
  return svg('svg', { viewBox: `0 0 ${width} ${H}`, class: 'hill', role: 'img', 'aria-label': 'Hills along the trip. The numbers are written above.' },
    svg('defs', {}, hatch('hatch', '#d3d6da'), hatch('hatch-up', '#e14a20')),
    ...out.filter(Boolean));
}
