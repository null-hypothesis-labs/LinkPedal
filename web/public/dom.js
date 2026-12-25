// Builds page parts. Text always goes in as text, never as HTML.
function build(node, props, children) {
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'style') node.style.cssText = value; // set this way, the page's security rules allow it
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}
export const el = (tag, props = {}, ...children) => build(document.createElement(tag), props, children);
export const svg = (tag, props = {}, ...children) => build(document.createElementNS('http://www.w3.org/2000/svg', tag), props, children);

export const distance = (miles) => (miles < 0.095 ? `${Math.max(10, Math.round(miles * 528) * 10)} ft` : `${miles.toFixed(1)} mi`);

// Buses are yellow, trains blue and boats purple: the same on the map, the chart and the turn list.
export const INK = '#0b0b0c';
const BUS = { color: '#ffc61a', text: INK }, BOAT = { color: '#7b3fa8', text: '#fff' }, TRAIN = { color: '#1a56c4', text: '#fff' };
export const lineStyle = (leg) => (leg.service === 'Bus' ? BUS : leg.service === 'Water Taxi' ? BOAT : TRAIN);
export const shortLine = (leg) => leg.line.replace(/ Line$/, '');

// How a ride is drawn, on the map, the hill chart and the key: dark green on a bike lane or path, light green on a quiet
// street, red on a busy road. Where it isn't paved, the line sits on a brown band.
export const RIDE = '#0b7a3e', DIRT = '#8f6234';
export const isLane = (kind) => kind === 'path' || kind === 'lane';
export const rideColor = (kind) => (isLane(kind) ? RIDE : kind === 'busy' ? '#d9281e' : '#6cc77a');
export const rideWidth = (kind) => (isLane(kind) ? 7 : 5);
export function rideLine(x1, x2, y, kind, paved) {
  const line = (stroke, width) => svg('line', { x1, x2, y1: y, y2: y, stroke, 'stroke-width': width });
  return [!paved && line(DIRT, rideWidth(kind) + 5), line(rideColor(kind), rideWidth(kind))].filter(Boolean);
}
