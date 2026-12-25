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

// Each train, bus or boat on a trip gets its own colour, the same on the map, the chart and the turn list.
export const LINES = ['#00705a', '#8a2f9b', '#9a4a00'];
export const lineColor = (option, leg) => LINES[option.legs.filter((l) => l.kind === 'transit').indexOf(leg) % LINES.length];
export const shortLine = (leg) => leg.line.replace(/ Line$/, '');

// How each kind of street is drawn, on the map, the hill chart and the key. Thicker means more room for you.
export const INK = '#0b0b0c', RIDE = '#1040d8', BUSY = '#e1001f';
export const STREETS = {
  path: { label: 'bike path or protected lane', color: RIDE, width: 8 },
  lane: { label: 'painted bike lane', color: RIDE, width: 5 },
  calm: { label: 'quiet street', color: RIDE, width: 2.5 },
  busy: { label: 'busy road, no bike lane', color: BUSY, width: 4 },
  walk: { label: 'footpath or sidewalk', color: INK, width: 2 },
};
