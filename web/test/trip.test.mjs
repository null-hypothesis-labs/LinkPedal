import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimes, retime, brokenTransfer, uphillSaved, timeline, itinerary } from '../public/trip.js';
import { felt, choose, worthBoarding } from '../lib/choose.mjs';
import { fromSeattle } from '../lib/time.mjs';
import { headerTime } from '../lib/feeds.mjs';
import { makeSearch } from '../lib/places.mjs';
import { climbFeet, dropFeet, hillLine, toOption, stopNumber } from '../lib/otp.mjs';
import { grade, comfort } from '../lib/streets.mjs';
import { whereOnRoute } from '../public/follow.js';
import { project, unproject, decodeLine } from '../public/geo.js';
import { EBIKE } from '../lib/choose.mjs';
import { stretches, heightRange } from '../public/hill.js';
import { ride as sceneRide } from '../public/scene.js';

const MIN = 60000;
const T = Date.parse('2026-12-28T16:00:00Z'); // 8:00 AM in Seattle
const at = (m) => T + m * MIN;
const bike = (minutes) => ({ kind: 'bike', minutes });
const train = (depart, arrive, x = {}) => ({ kind: 'transit', id: 'a', service: 'Link', from: 'A', to: 'B', line: '1 Line', departAt: at(depart), arriveAt: at(arrive), minutes: arrive - depart, live: true, ...x });
// A finished option for the ranking tests, leaving after `idle` minutes.
function option({ ride = 0, onBoard = 0, wait = 0, climb = 0, idle = 0, stop = 'A', rail = true, live = true, transfers = 0 }) {
  const minutes = ride + onBoard + wait;
  const legs = onBoard ? [bike(ride), train(idle + ride + wait, idle + ride + wait + onBoard, { from: stop, service: rail ? 'Link' : 'Bus', live })] : [bike(ride)];
  return { legs, rideMin: ride, onBoardMin: onBoard, waitMin: wait, climbFt: climb, idleMin: idle, transfers, rail: rail && onBoard > 0, live, minutes, elapsedMin: minutes + idle, leaveAt: at(idle), arriveAt: at(idle + minutes) };
}

test('leave time counts the ride and 2 min to load, plus 2 more when only scheduled', () => {
  const live = setTimes({ legs: [bike(6), train(20, 42), bike(4)] });
  assert.equal(live.leaveAt, at(12));
  assert.equal(live.arriveAt, at(46));
  assert.equal(live.minutes, 34);
  assert.equal(setTimes({ legs: [bike(6), train(20, 42, { live: false })] }).leaveAt, at(10));
});

test('a delay moves the leave time and the arrival', () => {
  const o = setTimes({ legs: [bike(6), train(20, 42), bike(4)] });
  const later = retime(o, { a: { departAt: at(25), arriveAt: at(47), live: true } });
  assert.equal(later.leaveAt, at(17));
  assert.equal(later.arriveAt, at(51));
  assert.equal(o.leaveAt, at(12), 'the original plan is untouched');
});

test('live times dropping out makes the plan leave earlier', () => {
  const o = setTimes({ legs: [bike(6), train(20, 42)] });
  assert.equal(retime(o, { a: { departAt: at(20), arriveAt: at(42), live: false } }).leaveAt, at(10));
});

test('a delay that breaks a transfer is caught', () => {
  const legs = [train(0, 10), bike(3), train(15, 25, { id: 'b' })];
  assert.equal(brokenTransfer({ legs }), false);
  assert.equal(brokenTransfer(retime({ legs }, { a: { departAt: at(5), arriveAt: at(15), live: true } })), true);
});

test('felt minutes match the PRD’s worked examples', () => {
  const bus = { rideMin: 0, onBoardMin: 25, waitMin: 5, climbFt: 0, transfers: 0 };
  const ride = (rideMin, climbFt = 0) => ({ rideMin, onBoardMin: 0, waitMin: 0, climbFt, transfers: 0 });
  assert.equal(felt(bus), 32.5);
  assert.equal(felt(ride(30)), 45);
  assert.equal(felt(ride(20)), 30);
  assert.equal(felt(ride(20, 250)), 37.5);
});

test('the PRD’s four cases all pick the bus', () => {
  for (const ride of [option({ ride: 30 }), option({ ride: 20 }), option({ ride: 20, climb: 250 })]) {
    const bus = option({ onBoard: 25, wait: 5, rail: false });
    assert.equal(choose([bus], ride).best, bus);
  }
});

test('in a tie, riding wins when leaving now and the bus time is only scheduled', () => {
  const ride = option({ ride: 20 });
  const bus = option({ onBoard: 25, wait: 5, rail: false, live: false });
  assert.equal(choose([bus], ride, true).best, ride);
  assert.equal(choose([bus], ride, false).best, bus);
});

test('a clearly faster ride is recommended', () => {
  const ride = option({ ride: 12 });
  assert.equal(choose([option({ ride: 6, onBoard: 10, wait: 6 })], ride).best, ride);
});

test('a hop under 5 minutes must save 5 minutes or 100 feet', () => {
  const ride = option({ ride: 38, climb: 219 });
  assert.equal(worthBoarding(option({ ride: 28, onBoard: 4, wait: 4, climb: 163 }), ride), false);
  assert.equal(worthBoarding(option({ ride: 28, onBoard: 4, wait: 4, climb: 100 }), ride), true);
  assert.equal(worthBoarding(option({ ride: 20, onBoard: 4, wait: 4, climb: 219 }), ride), true);
});

test('a bus that saves no real time, climbing or riding is not offered', () => {
  const ride = option({ ride: 22, climb: 90 });
  const bus = option({ ride: 14, onBoard: 9, wait: 4, climb: 60, rail: false });
  assert.deepEqual(choose([bus], ride), { best: ride, others: [] });
  const fast = option({ ride: 12, onBoard: 8, climb: 66 });
  const slower = option({ ride: 3, onBoard: 25, wait: 4, climb: 10, stop: 'B', rail: false });
  assert.deepEqual(choose([fast, slower], option({ ride: 30, climb: 256 })), { best: fast, others: [] }, 'better than riding, but not than the train');
});

test('a trip with a transfer drops out when one ride is under 3 minutes', () => {
  const o = option({ ride: 20, onBoard: 10, climb: 50 });
  const withHop = (minutes) => ({ ...o, transfers: 1, legs: [train(0, minutes), ...o.legs] });
  const ride = option({ ride: 60, climb: 500 });
  assert.equal(worthBoarding(withHop(1), ride), false);
  assert.equal(worthBoarding(withHop(6), ride), true);
});

test('a slower bus that skips a big hill is offered', () => {
  const fast = option({ ride: 20, onBoard: 10, climb: 260 });
  const flat = option({ ride: 12, onBoard: 30, wait: 4, climb: 20, stop: 'B', rail: false });
  const r = choose([fast, flat], option({ ride: 45, climb: 500 }));
  assert.equal(new Set([r.best, ...r.others]).size, 2);
});

test('later trains from the same station become “next”, not other options', () => {
  const [a, b, c] = [0, 8, 16].map((idle) => option({ ride: 6, onBoard: 15, wait: 2, idle }));
  const r = choose([c, a, b], option({ ride: 60, climb: 400 }));
  assert.equal(r.best, a);
  assert.equal(r.best.next.leaveAt, b.leaveAt);
  assert.equal(r.others.length, 0);
});

test('at most two other options, and riding is never one of them', () => {
  const ride = option({ ride: 90, climb: 900 });
  const r = choose([
    option({ ride: 40, onBoard: 5, climb: 600, stop: 'A' }), option({ ride: 30, onBoard: 25, climb: 450, stop: 'B' }),
    option({ ride: 20, onBoard: 45, climb: 300, stop: 'C' }), option({ ride: 5, onBoard: 70, climb: 100, stop: 'D' }),
  ], ride);
  assert.equal(r.others.length, 2);
  assert.ok(!r.others.includes(r.best) && !r.others.includes(ride));
});

test('nothing to choose from gives no plan instead of an error', () => {
  assert.deepEqual(choose([], null), { best: null, others: [] });
});

test('Seattle clock times convert in winter, summer and on the changeover day', () => {
  assert.equal(fromSeattle('2026-12-28T08:00'), Date.parse('2026-12-28T16:00:00Z'));
  assert.equal(fromSeattle('2027-07-01T08:00'), Date.parse('2027-07-01T15:00:00Z'));
  assert.equal(fromSeattle('2027-03-14T08:00'), Date.parse('2027-03-14T15:00:00Z'));
  assert.equal(fromSeattle('tomorrow'), null);
  assert.equal(fromSeattle('2026-99-99T08:00'), null);
});

test('reads the timestamp from both agencies’ real feed headers', () => {
  const hex = (s) => Uint8Array.from(s.split(' ').map((x) => parseInt(x, 16)));
  assert.equal(headerTime(hex('0a 1c 0a 03 32 2e 30 10 00 18 b0 ac b9 d9 06 22 0d 32 30 32 36 31 32 32')), 1798198832000);
  assert.equal(headerTime(hex('0a 0d 0a 03 32 2e 30 10 00 18 a9 ac b9 d9 06 12 ed 09')), 1798198825000);
  assert.equal(headerTime(hex('3c 68 74 6d 6c')), null);
});

test('climb counts only uphill and skips missing heights', () => {
  assert.equal(Math.round(climbFeet([10, 20, null, 15, 25].map((elevation) => ({ elevation })))), 66);
  assert.equal(climbFeet(null), 0);
});

test('search understands street words, station names and the nearest branch', () => {
  const search = makeSearch([
    'U District\tBrooklyn Ave\tStation\t47.660\t-122.314\t9\t', 'U District Station Bakery\t\tCafe\t47.660\t-122.314\t4\t',
    'QFC\tNorth\tSupermarket\t47.70\t-122.32\t4\t', 'QFC\tSouth\tSupermarket\t47.60\t-122.32\t4\t',
    '4311 11th Avenue Northeast\tSeattle\tAddress\t47.6597\t-122.3165\t1\t',
  ].join('\n'));
  assert.equal(search('u district station')[0].kind, 'Station');
  assert.equal(search('qfc', { lat: 47.7, lon: -122.32 })[0].detail, 'North');
  assert.equal(search('4311 11th ave ne')[0].name, '4311 11th Avenue Northeast');
  assert.deepEqual(search('  '), []);
  assert.deepEqual(search('zzz'), []);
});

test('search forgives a typo, a city name, a joined word and initials', () => {
  const search = makeSearch([
    'Maple Court\t12 1st Avenue, Seattle\tHomes\t47.66\t-122.30\t4\t', 'Walmart\t1 Main Street, Lynnwood\tDepartment store\t47.82\t-122.29\t4\t',
    'Walmart\t2 Main Street, Bellevue\tDepartment store\t47.61\t-122.20\t4\t', 'Green Lake\tSeattle\tNeighborhood\t47.68\t-122.33\t7\t',
    'University of Washington\tSeattle\tUniversity\t47.65\t-122.31\t6\t', 'Uwajimaya\tSeattle\tSupermarket\t47.60\t-122.33\t4\t',
  ].join('\n'));
  assert.equal(search('mapel court')[0].name, 'Maple Court');
  assert.match(search('walmart lynwood')[0].detail, /Lynnwood/);
  assert.match(search('walmart bellevue')[0].detail, /Bellevue/);
  assert.equal(search('greenlake')[0].name, 'Green Lake');
  assert.equal(search('uw')[0].name, 'University of Washington');
});

test('streets are graded by the space a bike gets, in the direction of travel', () => {
  const kind = (tags, way = 'forward') => { const g = grade(tags); return comfort(g.type, g[way]); };
  assert.equal(kind({ highway: 'cycleway' }), 'path');
  assert.equal(kind({ highway: 'primary', 'cycleway:right': 'track' }), 'path');
  assert.equal(kind({ highway: 'primary', 'cycleway:right': 'lane' }), 'lane');
  assert.equal(kind({ highway: 'primary', 'cycleway:right': 'lane' }, 'back'), 'busy');
  assert.equal(kind({ highway: 'secondary', cycleway: 'shared_lane' }), 'busy');
  assert.equal(kind({ highway: 'residential' }), 'calm');
  assert.equal(kind({ highway: 'footway' }), 'walk');
  assert.equal(grade({ highway: 'path', bicycle: 'yes', surface: 'fine_gravel' }).paved, 0);
  assert.equal(grade({ highway: 'residential' }).paved, 1);
});

test('the next turn is the first one still ahead', () => {
  const north = Array.from({ length: 11 }, (_, i) => [47.6 + i * 0.001, -122.3]);
  const leg = { kind: 'bike', to: 'B', points: north, steps: [{ turn: 'depart', miles: 0.345 }, { turn: 'left', miles: 0.346 }] };
  const early = whereOnRoute({ legs: [leg] }, { lat: 47.602, lon: -122.3 });
  assert.equal(early.step.turn, 'left');
  assert.ok(Math.abs(early.miles - 0.207) < 0.01, String(early.miles));
  const late = whereOnRoute({ legs: [leg] }, { lat: 47.607, lon: -122.3 });
  assert.equal(late.step, undefined);
  assert.ok(late.miles > 0.19 && late.miles < 0.22);
  assert.ok(whereOnRoute({ legs: [leg] }, { lat: 47.605, lon: -122.29 }).off > 500);
});

test('an e-bike makes a hill count for less', () => {
  const hilly = option({ ride: 20, climb: 400 });
  assert.equal(felt(hilly), 42);
  assert.equal(felt(hilly, EBIKE), 26);
});

test('map positions convert both ways, and the engine’s packed lines unpack', () => {
  const [lat, lon] = unproject(...project(47.6097, -122.3331));
  assert.ok(Math.abs(lat - 47.6097) < 1e-7 && Math.abs(lon + 122.3331) < 1e-7);
  assert.deepEqual(decodeLine('_p~iF~ps|U_ulLnnqC_mqNvxq`@'), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
});

test('a hill line keeps its ends and stays short enough to draw', () => {
  const line = hillLine(Array.from({ length: 1000 }, (_, i) => ({ distance: i, elevation: i / 10 })));
  assert.ok(line.length <= 161);
  assert.deepEqual([line[0], line.at(-1)], [[0, 0], [0.621, 328]]);
});

test('a street on its own, or a corner, beats a shop on that street', () => {
  const search = makeSearch([
    "Burger Shop\t100 25th Avenue Northeast, Seattle\tCafe\t47.61\t-122.33\t4\t", '25th Avenue Northeast\tSeattle\tStreet\t47.68\t-122.30\t5\t',
    '25th Avenue Northeast & Northeast 55th Street\tSeattle\tCorner\t47.668\t-122.301\t1\t',
  ].join('\n'));
  assert.equal(search('25th ave')[0].kind, 'Street');
  assert.equal(search('25th and 55th')[0].kind, 'Corner');
});

test('uphill saved counts only the climb, never the downhill', () => {
  const ride = { climbFt: 400 };
  assert.deepEqual(uphillSaved({ climbFt: 62 }, ride), { feet: 340, text: 'uphill saved' });
  assert.equal(uphillSaved({ climbFt: 390 }, ride).feet, 0);
  assert.equal(uphillSaved({ climbFt: 500 }, ride).text, 'more uphill than riding');
});

test('downhill is measured apart from uphill', () => {
  const profile = [100, 60, null, 70].map((elevation) => ({ elevation }));
  assert.equal(Math.round(dropFeet(profile)), 131);
  assert.equal(Math.round(climbFeet(profile)), 33);
});

test('the hill chart tells climbs from descents', () => {
  const line = Array.from({ length: 101 }, (_, i) => [i / 100, i <= 50 ? i * 2 : 200 - i * 2]);
  assert.deepEqual(stretches(line).map((r) => r.up), [true, false]);
  assert.deepEqual(stretches([[0, 10], [0.5, 10], [1, 10]]).map((r) => r.up), [false]);
});

test('a trip’s bar has every part and the wait, and adds up to the total', () => {
  const o = setTimes({ legs: [{ ...bike(6), miles: 1 }, train(20, 42), { ...bike(4), miles: 0.5 }] });
  const parts = timeline(o);
  assert.deepEqual(parts.map((p) => p.kind), ['bike', 'wait', 'transit', 'bike']);
  assert.equal(parts.reduce((n, p) => n + p.minutes, 0), o.minutes);
});

test('the home page drawing ends where it began, so the loop has no jump', () => {
  for (const withBus of [true, false]) {
    const { frames, ms } = sceneRide(withBus);
    assert.equal(frames.bike[0].transform, frames.bike.at(-1).transform);
    assert.equal(frames.world.at(-1).transform, 'translateX(-1800.0px)');
    assert.ok(ms > 15000 && ms < 40000);
  }
});

test('the steps run from the start, on and off each ride, to the end', () => {
  const go = (from, to, minutes, miles = 1) => ({ kind: 'bike', from, to, minutes, miles });
  const o = setTimes({ legs: [go('Origin', 'A', 6), go('A', 'A', 0.2, 0.01), train(20, 42), go('B', 'C', 3), train(50, 60, { from: 'C', to: 'D' }), go('D', 'Destination', 4)] });
  const steps = itinerary(o);
  assert.deepEqual(steps.map((s) => s.kind), ['stop', 'bike', 'stop', 'transit', 'stop', 'bike', 'stop', 'transit', 'stop', 'bike', 'stop']);
  assert.deepEqual(steps.filter((s) => s.kind === 'stop').map((s) => [s.name, s.at]), [['Origin', o.leaveAt], ['A', at(20)], ['B', at(42)], ['C', at(50)], ['D', at(60)], ['Destination', o.arriveAt]]);
});

test('changing at the same stop is one step with both times, and crossing the street is its own step', () => {
  const same = itinerary(setTimes({ legs: [bike(6), train(20, 42), train(50, 60, { from: 'B', to: 'D' })] }));
  const change = same.find((s) => s.name === 'B');
  assert.deepEqual([change.at, change.leaves], [at(42), at(50)]);
  const cross = itinerary(setTimes({ legs: [bike(6), train(20, 42), { kind: 'walk', from: 'B', to: 'C', minutes: 1, miles: 0.01 }, train(50, 60, { from: 'C', to: 'D' })] }));
  assert.ok(cross.some((s) => s.kind === 'walk'));
});

test('a trip keeps the stops along the way, and only the stop numbers that are on signs', () => {
  const iso = (m) => new Date(at(m)).toISOString();
  const o = toOption({ legs: [{ id: 'x', mode: 'bus', duration: 600, line: { id: 'kcm:1', publicCode: '44', transportMode: 'bus' }, fromPlace: { name: 'A', quay: { id: 'kcm:468' } }, toPlace: { name: 'B' }, expectedStartTime: iso(10), expectedEndTime: iso(20), intermediateEstimatedCalls: [{ expectedArrivalTime: iso(15), quay: { name: 'M' } }] }] }, () => false);
  assert.deepEqual(o.legs[0].stops, [{ name: 'M', at: at(15) }]);
  assert.equal(o.legs[0].stopId, '468');
  assert.equal(stopNumber('st:990003'), '');
});

test('tiny hill lines share one height scale, and a flat trip stays flat', () => {
  const way = (...hill) => ({ legs: [{ kind: 'bike', hill }, { kind: 'transit' }] });
  assert.deepEqual(heightRange([way([0, 20], [1, 320]), way([0, 10], [1, 40])]), { low: 10, high: 320 });
  assert.deepEqual(heightRange([way([0, 20], [1, 30])]), { low: 20, high: 170 });
  assert.deepEqual(heightRange([{ legs: [{ kind: 'transit' }] }]), { low: 0, high: 150 });
});
