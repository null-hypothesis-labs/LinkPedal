// The stage profile: your climbing in solid blue, and the hill a train or bus carries you over in hatching.
import { svg, distance, lineColor, shortLine, STREETS, INK, RIDE } from './dom.js';

export function hillChart(option, skipped, width) {
  const H = 156, top = 34, base = 124;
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
  const area = (p, props) => p.data.length > 1 && svg('path', { d: `M${p.x} ${base}L${shape(p).join('L')}L${p.x + p.w} ${base}Z`, ...props });

  const out = [];
  parts.forEach((p, i) => {
    if (p.l.kind !== 'transit') { out.push(area(p, { fill: '#e3eafc' }), p.data.length > 1 && svg('path', { d: `M${shape(p).join('L')}`, fill: 'none', stroke: RIDE, 'stroke-width': 2.5 })); return; }
    out.push(area(p, { fill: 'url(#hatch)' }));
    const a = y(parts[i - 1]?.data.at(-1)?.[1] ?? p.data[0]?.[1] ?? low), b = y(parts[i + 1]?.data[0]?.[1] ?? p.data.at(-1)?.[1] ?? low);
    const track = { x1: p.x, y1: a, x2: p.x + p.w, y2: b };
    out.push(svg('line', { ...track, stroke: lineColor(option, p.l), 'stroke-width': 8 }), svg('line', { ...track, stroke: '#fff', 'stroke-width': 4, 'stroke-dasharray': '9 9' }));
  });
  const saved = Math.round(parts.reduce((n, p) => n + (p.l.kind === 'transit' ? skipped.get(p.l)?.climbFt ?? 0 : 0), 0));
  const climbed = `${Math.round(option.climbFt)} ft of climbing`;
  out.push(svg('text', { x: 18, y: 17, class: 'skip' }, saved >= 30 ? `${climbed}, ${saved} ft skipped` : climbed));
  // Under the ground line: what each stretch is like to ride.
  for (const p of parts) {
    if (p.l.kind === 'transit') continue;
    let at = p.x;
    const miles = p.l.streets.reduce((n, r) => n + r.miles, 0) || 1;
    for (const r of p.l.streets) {
      const w = (r.miles / miles) * p.w, s = STREETS[r.kind];
      out.push(svg('line', { x1: at, x2: at + w, y1: base + 9, y2: base + 9, stroke: s.color, 'stroke-width': s.width, 'stroke-dasharray': r.paved ? null : `${s.width} 4` }));
      at += w;
    }
  }
  out.push(svg('line', { x1: 0, x2: width, y1: base, y2: base, stroke: '#c4c8ce', 'stroke-width': 1 }));
  for (const p of parts) {
    const text = p.l.kind === 'transit' ? shortLine(p.l) : distance(p.l.miles);
    out.push(svg('text', { x: p.x + p.w / 2, y: H - 6, 'text-anchor': 'middle', class: 'under', style: p.l.kind === 'transit' && `font-weight:700;fill:${lineColor(option, p.l)}` }, text));
  }
  const words = `${Math.round(option.climbFt)} feet of climbing on the bike.${parts.map((p) => (skipped.get(p.l)?.climbFt >= 30 ? ` The ride on ${p.l.line} skips ${Math.round(skipped.get(p.l).climbFt)} feet.` : '')).join('')}`;
  return svg('svg', { viewBox: `0 0 ${width} ${H}`, class: 'hill', role: 'img', 'aria-label': words },
    svg('defs', {}, svg('pattern', { id: 'hatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, svg('rect', { width: 6, height: 6, fill: '#fff' }), svg('line', { x1: 0, x2: 0, y1: 0, y2: 6, stroke: '#c4c8ce', 'stroke-width': 1.4 }))),
    ...out.filter(Boolean));
}
