// Stations where an elevator is out right now, from the agency's public alerts. A bike can't go on an escalator.
const FEED = { id: 'st', url: 'https://s3.amazonaws.com/st-service-alerts-prod/alerts_pb.json' };
const AHEAD = 24 * 3600000; // an outage with no end date says nothing about a trip days from now

const words = (text) => text?.translation?.[0]?.text ?? '';

// [{ stop, start, end }] for each platform an alert names. Alerts about escalators, or an elevator that is back, don't count.
export function outages(feed, id = FEED.id) {
  return (feed.entity ?? []).filter(({ alert }) => {
    const title = words(alert?.header_text);
    return /\belevators?\b/i.test(title) && !/\b(restored|reopened|back in service|now (available|open|working))\b/i.test(title);
  }).flatMap(({ alert }) => {
    const times = alert.active_period?.length ? alert.active_period : [{}];
    const stops = new Set((alert.informed_entity ?? []).map((e) => e.stop_id).filter(Boolean));
    return [...stops].flatMap((stop) => times.map((t) => ({ stop: `${id}:${stop}`, start: (t.start ?? 0) * 1000, end: t.end ? t.end * 1000 : null })));
  });
}

// The stations on a trip where you get on or off by a platform with an elevator out. Staying on board needs none.
export function brokenStations(option, list, now) {
  const rides = option.legs.filter((l) => l.kind === 'transit'), names = new Set();
  const out = (id, at) => list.some((o) => o.stop === id && at >= o.start && (o.end ? at <= o.end : at - now <= AHEAD));
  rides.forEach((l, i) => {
    if (!l.stay && out(l.ends?.on?.stop, l.departAt)) names.add(l.from);
    if (!rides[i + 1]?.stay && out(l.ends?.off?.stop, l.arriveAt)) names.add(l.to);
  });
  return [...names];
}

export function makeElevators({ keepMs = 60000, fetcher = fetch } = {}) {
  let kept = null;
  const read = async () => {
    const res = await fetcher(FEED.url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) throw new Error(`The alerts answered ${res.status}`);
    return outages(await res.json());
  };
  // An empty list when the alerts can't be read: a trip is still worth showing without them.
  return function elevators(now = Date.now()) {
    if (!kept || now - kept.at > keepMs) kept = { at: now, list: read().catch((e) => { console.error('Couldn’t read the elevator alerts:', e.message); return []; }) };
    return kept.list;
  };
}
