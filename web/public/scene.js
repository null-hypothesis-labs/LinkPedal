// The home page drawing: a bike rides Seattle's hills, and a bus on its rack takes it up the steep one.
const LENGTH = 1800, BIKE_X = 200, STEPS = 130, WHEEL = 21;
const clamp = (n) => Math.min(1, Math.max(0, n));
const ease = (x, a, b) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const ground = (at) => {
  const x = ((at % LENGTH) + LENGTH) % LENGTH;
  return 230 - 92 * (ease(x, 380, 640) - ease(x, 760, 970)) - 30 * (ease(x, 980, 1090) - ease(x, 1090, 1200));
};
const tilt = (x, half) => Math.atan2(ground(x + half) - ground(x - half), 2 * half);
const middle = (x, half) => (ground(x - half) + ground(x + half)) / 2;

// One trip round the drawing, as keyframes for the ground, the bike, its wheels and the bus.
export function ride(withBus) {
  const pause = (w) => (withBus ? [345, 740].reduce((n, at) => n * (1 - 0.89 * Math.exp(-(((w - at) / 16) ** 2))), 1) : 1);
  const speed = (w) => { // slower uphill, unless the bus is doing the work
    const slope = Math.sin(tilt(w, 42));
    return pause(w) * (withBus && w > 345 && w < 735 ? 1.1 : 1 + (slope < 0 ? 1.15 : 1.5) * slope);
  };
  const path = [];
  let time = 0, rolled = 0;
  for (let scroll = 0; scroll <= LENGTH; scroll += 0.5) {
    const w = scroll + BIKE_X, aboard = withBus ? ease(w, 330, 350) - ease(w, 735, 755) : 0;
    const busX = w < 740 ? -150 + 300 * ease(w, 235, 335) : Math.max(-150, 690 - scroll);
    const busY = middle(scroll + busX, 45), lean = tilt(scroll + busX, 45);
    const riding = [BIKE_X, middle(w, 42), tilt(w, 42), 0.8];
    const rack = [busX + 118 * Math.cos(lean) + 15 * Math.sin(lean), busY + 118 * Math.sin(lean) - 15 * Math.cos(lean), lean, 0.5];
    const bike = riding.map((v, i) => v + (rack[i] - v) * aboard);
    bike[1] -= 30 * Math.sin(Math.PI * aboard); // the hop on and off
    path.push({ time, rolled, scroll, bike, bus: [busX, busY, lean] });
    time += 0.5 / speed(w); rolled += 0.5 * (1 - aboard);
  }
  const quarter = Math.PI / 2, turn = (Math.round(rolled / WHEEL / quarter) * quarter) / rolled; // the wheels end where they began
  const frames = { world: [], bike: [], wheel: [], bus: [] };
  for (let i = 0, j = 0; i <= STEPS; i++) {
    while (j < path.length - 1 && path[j].time < (i / STEPS) * time) j++;
    const p = path[j], [x, y, a, size] = p.bike;
    frames.world.push({ transform: `translateX(${(-p.scroll).toFixed(1)}px)` });
    frames.bike.push({ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${a.toFixed(3)}rad) scale(${size.toFixed(2)})` });
    frames.wheel.push({ transform: `rotate(${(p.rolled * turn).toFixed(2)}rad)` });
    frames.bus.push({ transform: `translate(${p.bus[0].toFixed(1)}px, ${p.bus[1].toFixed(1)}px) rotate(${p.bus[2].toFixed(3)}rad)` });
  }
  return { frames, ms: (time / 72) * 1000 };
}

export function playScene(scene) {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const parts = [['world', '.world'], ['bike', '.rider'], ['bus', '.bus'], ['wheel', '.spokes']];
  const trips = new Map();
  let playing = [], shown = null, last = null;
  function set({ bike, transit }) {
    last = { bike, transit };
    for (const kind of ['train', 'bus', 'boat']) scene.classList.toggle(`no-${kind}`, !transit.includes(kind));
    const withBus = transit.includes('bus');
    if (shown !== withBus || still.matches) {
      playing.forEach((a) => a.cancel()); playing = [];
      shown = still.matches ? null : withBus;
      if (!still.matches) {
        if (!trips.has(withBus)) trips.set(withBus, ride(withBus));
        const { frames, ms } = trips.get(withBus);
        playing = parts.flatMap(([name, part]) => [...scene.querySelectorAll(part)].map((node) => node.animate(frames[name], { duration: ms, iterations: Infinity })));
      }
    }
    for (const a of playing) a.playbackRate = bike === 'ebike' ? 1.6 : 1;
  }
  still.addEventListener('change', () => last && set(last));
  return set;
}
