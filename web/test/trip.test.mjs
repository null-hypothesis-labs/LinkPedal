import { CITIES, CITY } from '../lib/city.mjs';
import { freeLimes, offStations } from '../lib/limes.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimes, retime, brokenTransfer, parts, itinerary } from '../public/trip.js';
import { felt, choose, worthBoarding } from '../lib/choose.mjs';
import { fromCity } from '../lib/time.mjs';
import { headerTime } from '../lib/feeds.mjs';
import { makeSearch, nameOf } from '../lib/places.mjs';
import { climbFeet, dropFeet, hillLine, oneRide, toOption, stopNumber, lineName, rideMinutes, howToRide, makeOtp, readLegId, writeLegId } from '../lib/otp.mjs';
import { parkingSpot, makeParking } from '../lib/parking.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { outages, brokenStations, makeElevators } from '../lib/elevators.mjs';
import { gentler, straighter, loops, easierRides, steepness, goneOver } from '../lib/gentle.mjs';
import { alongTrail, trailsInReach } from '../lib/trail.mjs';
import { bestStops } from '../lib/stops.mjs';
import { grade, comfort } from '../lib/streets.mjs';
import { along, nextTurn, begin, advance, guide, facing, piece, callout, motion, stray, pose, dismount } from '../public/follow.js';
import { readCsv, doorName, doorsByPlatform, addDoors } from '../lib/stations.mjs';
import { project, unproject, decodeLine } from '../public/geo.js';
import { plan } from '../lib/plan.mjs';
import { EBIKE, LIME } from '../lib/choose.mjs';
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

test('leave time counts the ride and a minute and a half to reach the platform or stop', () => {
  const live = setTimes({ legs: [bike(6), train(20, 42), bike(4)] });
  assert.equal(live.leaveAt, at(12.5));
  assert.equal(live.arriveAt, at(46));
  assert.equal(live.minutes, 33.5);
  assert.equal(setTimes({ legs: [bike(6), train(20, 42, { live: false })] }).leaveAt, at(12.5));
});

test('a delay moves the leave time and the arrival', () => {
  const o = setTimes({ legs: [bike(6), train(20, 42), bike(4)] });
  const later = retime(o, { a: { departAt: at(25), arriveAt: at(47), live: true } });
  assert.equal(later.leaveAt, at(17.5));
  assert.equal(later.arriveAt, at(51));
  assert.equal(o.leaveAt, at(12.5), 'the original plan is untouched');
});

test('when live times drop out, the plan keeps its time but stops saying Live', () => {
  const o = setTimes({ legs: [bike(6), train(20, 42)] });
  const later = retime(o, { a: { departAt: at(20), arriveAt: at(42), live: false } });
  assert.deepEqual([later.leaveAt, later.live], [at(12.5), false]);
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

test('from the second on, each transfer has to earn its place', () => {
  const one = option({ ride: 10, onBoard: 50, stop: 'A', transfers: 1 });
  const two = (onBoard) => option({ ride: 9, onBoard, stop: 'B', transfers: 2 });
  assert.equal(choose([one, two(49)], null).best, one);
  assert.equal(choose([one, two(25)], null).best.transfers, 2);
  const four = (onBoard) => option({ ride: 9, onBoard, stop: 'C', transfers: 4 });
  assert.deepEqual(choose([one, four(40)], null), { best: one, others: [] }, 'three more transfers to save 11 minutes');
  assert.equal(choose([one, four(20)], null).best.transfers, 4);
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

test('a long walk to a bus that arrives barely sooner doesn’t hide the easy one', () => {
  const [far, near] = [option({ wait: 16, onBoard: 2, stop: 'F', rail: false }), option({ wait: 9, onBoard: 2, idle: 8, stop: 'N', rail: false })];
  const r = choose([far, near], option({ ride: 30 }), false, LIME);
  assert.equal(r.best, near);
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

test('another line that is only a little worse stays on the list, a much worse one doesn’t', () => {
  const bus = (line, x) => { const o = option({ onBoard: 15, rail: false, ...x }); o.legs.find((l) => l.kind === 'transit').line = line; return o; };
  const ride = option({ ride: 60, climb: 500 });
  const [good, close, far] = [bus('72', { ride: 5, wait: 3, stop: 'A' }), bus('77', { ride: 8, wait: 4, stop: 'B' }), bus('67', { ride: 14, wait: 12, stop: 'C' })];
  assert.deepEqual(choose([far, close, good], ride).others, [close]);
  assert.deepEqual(choose([far, good], ride).others, []);
  // The same line from another stop is no backup: when it runs late, it's late at both.
  assert.deepEqual(choose([good, bus('72', { ride: 8, wait: 4, stop: 'B' })], ride).others, []);
});

test('nothing to choose from gives no plan instead of an error', () => {
  assert.deepEqual(choose([], null), { best: null, others: [] });
});

test('Seattle clock times convert in winter, summer and on the changeover day', () => {
  assert.equal(fromCity('2026-12-28T08:00'), Date.parse('2026-12-28T16:00:00Z'));
  assert.equal(fromCity('2027-07-01T08:00'), Date.parse('2027-07-01T15:00:00Z'));
  assert.equal(fromCity('2027-03-14T08:00'), Date.parse('2027-03-14T15:00:00Z'));
  assert.equal(fromCity('tomorrow'), null);
  assert.equal(fromCity('2026-99-99T08:00'), null);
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

test('small bumps in the height map are no climb and cost no time', () => {
  const flat = Array.from({ length: 40 }, (_, i) => ({ elevation: 5 + (i % 2) }));
  assert.equal(climbFeet(flat), 0);
  assert.equal(Math.round(climbFeet(flat, 0)), 66);
  assert.equal(Math.round(climbFeet([5, 6, 5.5, 9, 8.5, 12, 4].map((elevation) => ({ elevation })))), 23, 'a dip on the way up doesn’t split the climb');
  assert.equal(rideMinutes(50, 7, 0, 'bike', 100).toFixed(1), '45.4');
});

test('a ride is asked for both ways by day, and the quicker one is kept', async () => {
  let asked;
  const trip = (duration) => ({ routingErrors: [], tripPatterns: [{ legs: [{ mode: 'bicycle', duration, distance: 2000, steps: [], fromPlace: { name: 'a' }, toPlace: { name: 'b' }, pointsOnLink: { points: '' }, expectedStartTime: '2026-12-28T18:00:00Z', expectedEndTime: '2026-12-28T18:20:00Z' }] }] });
  const otp = makeOtp('x', { fetcher: async (_, { body }) => { asked = JSON.parse(body).query; return { json: async () => ({ data: { way0: trip(1200), way1: trip(600) } }) }; } });
  const place = { lat: 47.6, lon: -122.3 };
  const { option: ride } = await otp.ride({ from: place, to: place, at: Date.parse('2026-12-28T18:00:00Z'), bike: 'bike' });
  assert.equal(ride.minutes, 10);
  assert.match(asked, /way0:trip.*bikeSpeed:4\.47.*way1:trip.*bikePreferences/s);
  await otp.ride({ from: place, to: place, at: Date.parse('2026-12-29T06:00:00Z'), bike: 'bike' });
  assert.doesNotMatch(asked, /way1/, 'at night there is only one way to ask');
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
  assert.equal(kind({ highway: 'footway', footway: 'sidewalk', bicycle: 'designated' }), 'path'); // the Fremont Bridge
  assert.equal(kind({ highway: 'footway', footway: 'sidewalk', bicycle: 'yes' }), 'walk');
  assert.equal(kind({ highway: 'footway', bicycle: 'yes' }), 'path');
  assert.equal(kind({ highway: 'footway', bicycle: 'yes', opened: 'yes' }), 'walk', 'opened for the engine, but still a foot path');
});

test('the next turn and the way left are measured along the route', () => {
  const points = Array.from({ length: 11 }, (_, i) => [47.6 + i * 0.001, -122.3]);
  const leg = { kind: 'bike', to: 'B', points, steps: [{ turn: 'depart', miles: 0.345 }, { turn: 'left', miles: 0.346 }] };
  const early = nextTurn(leg, along(leg, [47.602, -122.3]));
  assert.equal(early.step.turn, 'left');
  assert.ok(Math.abs(early.miles - 0.207) < 0.01, String(early.miles));
  const late = along(leg, [47.607, -122.3]);
  assert.equal(nextTurn(leg, late), null);
  assert.ok(late.left > 300 && late.left < 355);
  assert.ok(along(leg, [47.605, -122.29]).off > 500);
});

// Ride north to a stop, take a bus with two stops on the way, then ride to the end.
const road = (from, to) => Array.from({ length: 21 }, (_, i) => [from + ((to - from) * i) / 20, -122.3]);
const journey = () => setTimes({ legs: [
  { ...bike(5), miles: 0.69, from: 'Origin', to: 'A', points: road(47.6, 47.61), steps: [{ turn: 'depart', street: 'Pine', miles: 0.35 }, { turn: 'left', street: 'Oak', miles: 0.34 }] },
  train(10, 20, { points: road(47.61, 47.64), stops: [{ name: 'M', at: at(13), spot: [47.62, -122.3] }, { name: 'N', at: at(16), spot: [47.63, -122.3] }] }),
  { ...bike(5), miles: 0.69, from: 'B', to: 'Destination', points: road(47.64, 47.65), steps: [{ turn: 'depart', street: 'Elm', miles: 0.69 }] },
] });

test('navigation goes from the ride, to the wait, to the stops left, to the end', () => {
  const o = journey();
  let state = begin(o, null);
  const seen = (lat, minute) => { state = advance(o, state, [lat, -122.3], at(minute)); return guide(o, state, [lat, -122.3], at(minute)); };
  assert.deepEqual([seen(47.601, 4.5).kind, seen(47.601, 4.5).step.street], ['turn', 'Oak']);
  assert.equal(seen(47.608, 8).kind, 'move');
  const wait = seen(47.6099, 9);
  assert.deepEqual([wait.kind, wait.minutes, wait.arriveAt], ['wait', 1, at(25)]);
  assert.deepEqual([seen(47.615, 11).kind, seen(47.615, 11).stops], ['aboard', 3]);
  assert.equal(seen(47.632, 17).stops, 1);
  assert.equal(seen(47.6398, 20).leg.to, 'Destination');
  assert.equal(seen(47.6499, 25).kind, 'done');
});

test('in a tunnel with no location, navigation goes by the clock', () => {
  const o = journey(), stuck = [47.6099, -122.3], heard = at(9);
  let state = { leg: 1, aboard: false };
  const later = (minute) => { state = advance(o, state, stuck, at(minute), heard); return guide(o, state, stuck, at(minute), heard); };
  assert.deepEqual([later(12).kind, later(12).stops, later(14).stops, later(17).stops], ['aboard', 3, 2, 1]);
  assert.equal(later(21).leg.to, 'Destination');
});

test('navigation catches up when the location dropped out while boarding', () => {
  const o = journey(), spot = [47.625, -122.3];
  assert.deepEqual(advance(o, { leg: 0, aboard: false }, spot, at(14)), { leg: 1, aboard: true });
  assert.deepEqual(advance(o, { leg: 0, aboard: false }, spot, at(2)), { leg: 0, aboard: false }, 'the bus hasn’t come yet');
});

test('a bus that changes its number while you stay on is not a transfer', () => {
  const iso = (m) => new Date(at(m)).toISOString();
  const bus = (code, from, to, stay) => ({ id: code, mode: 'bus', duration: (to - from) * 60, line: { id: 'kcm:1', publicCode: code, transportMode: 'bus' }, fromPlace: { name: `S${from}` }, toPlace: { name: `S${to}` }, expectedStartTime: iso(from), expectedEndTime: iso(to), interchangeFrom: stay ? { staySeated: true } : null });
  const o = toOption({ legs: [bus('131', 10, 20), bus('28', 20, 22, true)] }, () => false);
  assert.equal(o.transfers, 0);
  assert.deepEqual(o.legs.map((l) => [l.service, l.line]), [['Bus', '131'], ['Bus', '28']]);
  assert.equal(itinerary(o).find((s) => s.leaves).stay, true);
  assert.equal(brokenTransfer({ legs: [o.legs[0], { ...o.legs[1], departAt: at(19) }] }), false);
  assert.equal(toOption({ legs: [bus('131', 10, 20), bus('28', 22, 30)] }, () => false).transfers, 1);
  assert.deepEqual(advance(o, { leg: 0, aboard: true }, null, at(20.8)), { leg: 1, aboard: true }, 'still on board, not waiting again');
});

test('navigation says when a bus is missed, will be missed, or the rider is off the route', () => {
  const o = journey();
  assert.equal(guide(o, { leg: 1, aboard: false }, [47.6099, -122.3], at(14)).kind, 'missed');
  assert.equal(guide(o, { leg: 0, aboard: false }, [47.601, -122.3], at(8)).late.line, '1 Line');
  assert.equal(guide(o, { leg: 0, aboard: false }, [47.601, -122.3], at(4)).late, null);
  assert.equal(guide(o, { leg: 0, aboard: false }, [47.605, -122.29], at(4)).kind, 'lost');
});

// North for 1 km, then east for 1 km, with a quick left 40 metres after the corner.
const EAST = 0.001 / Math.cos((47.61 * Math.PI) / 180);
const corner = () => ({ kind: 'bike', to: 'B', minutes: 6, points: [...Array.from({ length: 10 }, (_, i) => [47.601 + i * 0.001, -122.3]), ...Array.from({ length: 9 }, (_, i) => [47.61, -122.3 + (i + 1) * EAST])], steps: [
  { turn: 'depart', street: 'Pine', miles: 0.3, at: [47.601, -122.3] }, { turn: 'continue', street: 'Pine North', miles: 0.322, at: [47.605, -122.3] },
  { turn: 'right', street: '', miles: 0.025, at: [47.61, -122.3] }, { turn: 'left', street: 'Oak', miles: 0.55, at: [47.61, -122.3 + 0.4 * EAST] }] });

test('going straight on isn’t a turn, and two quick turns are told together', () => {
  const leg = corner(), turn = nextTurn(leg, along(leg, [47.603, -122.3]));
  assert.deepEqual([turn.step.turn, turn.toward, turn.then.step.street], ['right', 'Oak', 'Oak']);
  assert.ok(Math.abs(turn.metres - 779) < 5, String(turn.metres));
  assert.ok(Math.abs(facing(leg, 500)) < 0.01 && Math.abs(facing(leg, 1200) - Math.PI / 2) < 0.02);
  const bend = piece(leg, turn.corner - 20, turn.corner + 20);
  assert.ok(bend[0][0] < 47.61 && bend.at(-1)[1] > -122.3 && bend.length >= 3);
});

test('each turn is called far off, soon, and just before it, and once each', () => {
  let call = null;
  const said = [];
  for (let metres = 600; metres > 8; metres -= 5) { call = callout(call, { key: 'a', metres, speed: 5 }); if (call.say) said.push(metres); }
  assert.deepEqual(said, [600, 100, 30]);
  assert.deepEqual([callout(call, { key: 'b', metres: 40, speed: 5 }).stage, callout(call, { key: 'b', metres: 150, speed: 5 }).stage], [3, 2]);
});

test('a missed turn is noticed in about five seconds, and one bad location isn’t', () => {
  const leg = corner();
  const ride = (spots) => { let move = null, away = null, last = null; return spots.map((spot, i) => {
    move = motion(move, { latitude: spot[0], longitude: spot[1], accuracy: 6, heading: null, speed: null }, i * 1000);
    const p = along(leg, spot, last); last = { at: p.at, course: move.course }; away = stray(away, p, leg, move);
    return { ...away, p, move };
  }); };
  const north = (from, n) => Array.from({ length: n }, (_, i) => [from + i * 0.000045, -122.3]); // 5 metres a second
  const missed = ride(north(47.609, 40)), corners = missed.findIndex((m) => m.move.spot[0] >= 47.61), noticed = missed.findIndex((m) => m.sure);
  assert.ok(noticed > corners && noticed - corners <= 7, `${noticed - corners} seconds`);
  assert.equal(missed[noticed].kind, 'off');
  const jumpy = north(47.603, 20); jumpy[10] = [47.6035, -122.2994];
  assert.ok(!ride(jumpy).some((m) => m.sure));
  const back = ride(north(47.603, 20).reverse());
  assert.equal(back.find((m) => m.sure).kind, 'back');
  const [lat, lon] = [47.605, -122.29993], shown = pose(leg, along(leg, [lat, lon]), { spot: [lat, lon], course: 0, speed: 5 });
  assert.ok(Math.abs(shown.lon + 122.3) < 1e-6 && Math.abs(shown.heading) < 0.01, 'drawn on the route while following it');
});

// A Lime 500 metres north to the station, a short walk, a train that runs underground, and a walk at the far end.
const line = (from, to, n = 6) => Array.from({ length: n + 1 }, (_, i) => [from + ((to - from) * i) / n, -122.3]);
const limeTrip = () => ({ legs: [
  { kind: 'bike', lime: 'bike', from: 'Origin', to: 'Rack', minutes: 2, miles: 0.31, points: line(47.6, 47.6045), steps: [] },
  { kind: 'walk', from: 'Rack', to: 'Pine', minutes: 1, miles: 0.05, points: line(47.6045, 47.6052, 2), steps: [] },
  { kind: 'transit', service: 'Link', line: '1 Line', from: 'Pine', to: 'Oak', departAt: at(10), arriveAt: at(20), stops: [], points: line(47.6052, 47.64), ends: { on: { stop: 'a', lat: 47.6052, lon: -122.3, door: { lat: 47.6056, lon: -122.3, name: 'Entrance A', lift: true } }, off: { stop: 'b', lat: 47.64, lon: -122.3, door: { lat: 47.6405, lon: -122.3, name: 'North Entrance', lift: false } } } },
  { kind: 'walk', from: 'Oak', to: 'Destination', minutes: 5, miles: 0.25, points: line(47.6405, 47.644), steps: [] },
] });

test('a Lime counts as parked after getting off, not while looking for a spot', () => {
  const o = limeTrip();
  let state = begin(o, null), off = null, move = null, clock = at(0);
  const go = (lat, speed, seconds = 1) => {
    clock += seconds * 1000; move = motion(move, { latitude: lat, longitude: -122.3, accuracy: 5, heading: null, speed }, clock); off = dismount(off, move);
    const was = state.leg; state = advance(o, state, [lat, -122.3], clock, clock, { speed: move.speed, walking: Boolean(off?.parked) }); if (state.leg !== was) off = null;
    return guide(o, state, [lat, -122.3], clock).kind;
  };
  assert.equal(go(47.6, 0), 'unlock');
  let lat = 47.6;
  while (lat < 47.6044) go(lat += 0.00004, 4.5);
  assert.equal(go(lat, 4), 'park');
  for (let i = 0; i < 20; i++) assert.equal(go(lat += i < 10 ? 0.00003 : -0.00003, 3.2), 'park', 'riding around, still looking');
  for (let i = 0; i < 8; i++) assert.equal(go(lat, 0), 'park', 'stopped, but still at the bike');
  const kinds = [];
  for (let i = 0; i < 100; i++) kinds.push(go(lat += 0.000012, 1.3));
  assert.deepEqual([...new Set(kinds)], ['park', 'move', 'enter', 'wait'], 'then a walk, the door, and the wait');
});

test('underground it goes by the clock, a tap puts it right, and it says which way out', () => {
  const o = limeTrip(), street = [47.6056, -122.3], lost = at(9);
  let state = { leg: 2, aboard: false };
  const later = (minute) => { state = advance(o, state, street, at(minute), lost); return guide(o, state, street, at(minute), lost); };
  assert.equal(later(9.5).kind, 'wait');
  assert.deepEqual([later(11.5).kind, state.clock], ['aboard', true]);
  state = { leg: 2, aboard: false, inside: true, hold: true }; // tapped “Still waiting”
  assert.equal(later(12).kind, 'wait');
  assert.equal(later(14).kind, 'wait', 'not called missed while they say they’re waiting');
  state = { leg: 2, aboard: true, inside: true, lag: 4 * 60000 }; // tapped “On board” four minutes late
  assert.deepEqual([later(21).kind, later(21).arriveAt >= at(24)], ['aboard', true]);
  const out = later(24.6);
  assert.deepEqual([out.kind, out.goal.name], ['exit', 'North Entrance']);
  state = advance(o, state, [47.6405, -122.3], at(27), at(27), { speed: 1 });
  assert.equal(guide(o, state, [47.6405, -122.3], at(27)).kind, 'move');
});

test('your own bike ends at the rack, then a walk to the door', () => {
  const o = { legs: [{ kind: 'bike', from: 'Origin', to: 'Destination', minutes: 3, miles: 0.3, points: line(47.6, 47.6045), steps: [] }], end: { rack: { lat: 47.6046, lon: -122.3, metres: 80 }, to: { lat: 47.6053, lon: -122.3 } } };
  const see = (lat, more, walking = false) => { const state = advance(o, { leg: 0, aboard: false, ...more }, [lat, -122.3], at(3), at(3), { speed: 1, walking }); return guide(o, state, [lat, -122.3], at(3)).kind; };
  assert.equal(see(47.602), 'move');
  assert.equal(see(47.6044), 'lock');
  assert.equal(see(47.6047, { leg: 1 }, true), 'foot');
  assert.equal(see(47.6052, { leg: 1, parked: true }), 'done');
  assert.equal(guide({ legs: o.legs }, { leg: 1 }, [47.6044, -122.3], at(3)).kind, 'done', 'no rack known');
});

test('station doors come from the schedule file, and a bike gets the elevator', () => {
  const rows = readCsv('stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\nS,"Pine, Main",47.6,-122.3,1,\nP,Pine,47.6,-122.3,,S\nE1,Pine Station Entrance A,47.6001,-122.3,2,S\nE2,Pine Station Entrance A Elevator,47.6005,-122.3,2,S\n');
  assert.equal(rows[0].stop_name, 'Pine, Main');
  const doors = doorsByPlatform(rows, 'st');
  assert.deepEqual(doors['st:P'].map((d) => [d[2], d[3]]), [['Entrance A', 0], ['Entrance A', 1]]);
  assert.deepEqual(['B2 13th St and Broadway Entrance / Exit', 'Oak Station Entrance', 'Oak Station Elevator Entrance'].map((n) => doorName(n)), ['13th St and Broadway', '', '']);
  const trip = (lime) => ({ legs: [{ kind: 'bike', lime, points: line(47.59, 47.6) }, { kind: 'transit', ends: { on: { stop: 'st:P' }, off: null } }] });
  const own = trip(), lime = trip('bike');
  addDoors(own, (id) => doors[id] ?? []); addDoors(lime, (id) => doors[id] ?? []);
  assert.deepEqual([own.legs[1].ends.on.door.lift, lime.legs[1].ends.on.door.lift], [true, false]);
});

test('a turn that keeps the street’s name is still a turn', () => {
  const step = (relativeDirection, streetName, distance, bogusName = false) => ({ relativeDirection, streetName, distance, bogusName, latitude: 47.6, longitude: -122.3 });
  const o = toOption({ legs: [{ mode: 'bicycle', duration: 600, distance: 900, fromPlace: { name: 'Origin' }, toPlace: { name: 'Destination' }, expectedStartTime: new Date(at(0)).toISOString(), expectedEndTime: new Date(at(10)).toISOString(),
    steps: [step('depart', 'Trail', 100), step('continue', 'Trail', 100), step('right', 'Trail', 300), step('slightlyLeft', 'Trail', 8), step('left', 'path', 50, true), step('left', 'path', 342, true)] }] }, () => false);
  assert.deepEqual(o.legs[0].steps.map((s) => [s.turn, s.street, Boolean(s.stay)]), [['depart', 'Trail', false], ['right', 'Trail', true], ['left', '', false], ['left', '', false]]);
});

test('a motor makes climbs quicker, but no ride averages over 12 mph or gets slower', () => {
  assert.equal(rideMinutes(25, 2.7, 480, 'ebike'), 15.4);
  assert.equal(rideMinutes(14, 2, 400, 'ebike'), 10);
  assert.equal(rideMinutes(5, 2, 100, 'ebike'), 5);
  assert.equal(rideMinutes(37, 3, 400), 26.6);
});

test('a bike is walked across the Ballard Locks by day, never when they are closed', () => {
  const day = (time) => howToRide('bike', fromCity(`2026-12-28T${time}`)).startsWith('bikeSpeed:4.47');
  assert.deepEqual(['06:59', '07:00', '20:29', '20:30', '23:59', '00:00'].map(day), [false, true, true, false, false, false]);
});

test('an e-bike is never sent to a train just to skip a hill', () => {
  const ride = option({ ride: 14, climb: 250 }), rail = option({ ride: 10, onBoard: 5, wait: 3, climb: 80 });
  assert.equal(worthBoarding(rail, ride), true);
  assert.equal(worthBoarding(rail, ride, EBIKE), false);
  const slow = option({ ride: 2, onBoard: 30, wait: 5 });
  assert.equal(worthBoarding(slow, option({ ride: 20 }), EBIKE), false, 'over 1.75 times as long');
});

test('a bus that halves the time on a Lime is offered, even on a short hop', () => {
  const lime = (o) => { o.legs[0].lime = 'scooter'; return o; };
  const whole = lime(option({ ride: 6, wait: 3 }));
  const less = (more) => lime(option({ ride: 2, onBoard: 4, wait: 7, ...more }));
  assert.equal(choose([less()], whole, false, LIME).others.length, 1);
  assert.equal(choose([less({ idle: 20 })], whole, false, LIME).others.length, 1, 'the bus comes a bit later');
  assert.equal(choose([less({ idle: 30 })], whole, false, LIME).others.length, 0, 'too long until the bus');
  assert.equal(choose([less({ wait: 20 })], whole, false, LIME).others.length, 0, 'too slow door to door');
  assert.equal(choose([less({ ride: 4 })], whole, false, LIME).others.length, 0, 'hardly less riding');
  assert.equal(choose([less()], whole, false, EBIKE).others.length, 0, 'your own e-bike costs nothing to ride');
});

// A walk to the bus, the bus, then a last stretch by Lime or on foot. The Lime all the way takes 12 minutes.
const lastStretch = (limeMin, walkMin) => {
  const walk = (minutes) => ({ kind: 'walk', minutes }), lime = (minutes) => ({ ...bike(minutes), miles: minutes / 5, climbFt: 0, lime: 'bike' });
  const sumUp = (legs) => {
    const on = (kind) => legs.filter((l) => l.kind === kind).reduce((n, l) => n + l.minutes, 0);
    const o = setTimes({ legs, rideMin: on('bike'), onBoardMin: 4, climbFt: 0, transfers: 0, rail: false, minutes: on('bike') + on('walk') });
    return { ...o, waitMin: o.minutes - o.rideMin - 4 };
  };
  const ends = { on: { stop: 's1', lat: 47.661, lon: -122.3 }, off: { stop: 's2', lat: 47.652, lon: -122.31 } };
  const trip = sumUp([walk(2), { ...train(5, 9, { service: 'Bus' }), ends }, walk(1), lime(limeMin)]);
  const all = { legs: [walk(1), lime(11)], rideMin: 11, onBoardMin: 0, waitMin: 1, climbFt: 0, transfers: 0, minutes: 12 };
  return plan({ from: { lat: 47.66, lon: -122.3 }, to: { lat: 47.65, lon: -122.31 }, when: { mode: 'now' }, bike: 'lime' }, {
    otp: { sumUp, run: async () => ({ calls: [] }), walk: async ({ from }) => [walk(from.stop ? walkMin : 30)], trips: async () => ({ options: [trip], errors: [] }), ride: async () => ({ option: all }) },
    feedTimes: async () => ({}), streets: { toStreet: (p) => p, describe: () => ({ runs: [] }) },
  }, T).then((r) => [r.best, ...r.others].find((o) => o.legs.some((l) => l.kind === 'transit')).legs.at(-1));
};

test('a Lime has to beat walking the same stretch by 5 minutes, or the rider walks it', async () => {
  assert.equal((await lastStretch(1.5, 6.5)).kind, 'walk'); // 4 minutes saved
  assert.equal((await lastStretch(1.5, 7.5)).lime, 'bike'); // 5 minutes saved
  assert.equal((await lastStretch(5.5, 21)).lime, 'bike'); // too far to walk
});

test('Lime tells scooters from bikes, keeps rides near a Lime, and can leave out transfers', async () => {
  const asked = [], leg = (mode, seconds, rentedBike = false, from = 'X') => ({ mode, duration: seconds, distance: 1000, rentedBike, fromPlace: { name: from }, toPlace: { name: 'Y' }, elevationProfile: [], steps: [] });
  const reply = { routingErrors: [], tripPatterns: [] };
  let walking = 240;
  const fetcher = async (_, { body }) => {
    const { query } = JSON.parse(body); asked.push(query);
    const data = Object.fromEntries([...query.matchAll(/(\w+):trip\(/g)].map(([, k]) => [k, reply]));
    if (query.includes('directMode')) data.bike_rental = { ...reply, tripPatterns: [{ legs: [leg('foot', walking), leg('bicycle', 600, true, 'scooter')] }] };
    return { json: async () => ({ data }) };
  };
  const otp = makeOtp('x', { fetcher }), place = { lat: 47.6, lon: -122.3 };
  const { option: found } = await otp.ride({ from: place, to: place, at: T, bike: 'lime' });
  assert.deepEqual(found.legs.map((l) => [l.kind, l.lime]), [['walk', undefined], ['bike', 'scooter']]);
  walking = 6000;
  assert.equal((await otp.ride({ from: place, to: place, at: T + 60000, bike: 'lime' })).option, null, 'too far to walk to it');
  asked.length = 0;
  await otp.trips({ from: place, to: place, at: T, arriveBy: false, windowMin: 60, rideMin: 15, bike: 'lime', transit: ['bus'], transfers: 0 }, {}, T);
  assert.ok(asked.every((q) => q.includes('maximumTransfers:1')));
  assert.ok(asked.every((q) => [...q.matchAll(/(?:access|egress)Mode:(\w+)/g)].every(([, mode]) => q.includes(`{streetMode:${mode},duration:`))), 'both ends have a limit');
  const ends = asked.map((q) => /accessMode:(\w+),egressMode:(\w+)/.exec(q).slice(1).join(' to '));
  assert.deepEqual(ends.sort(), ['bike_rental to bike_rental', 'bike_rental to foot', 'foot to bike_rental', 'foot to foot']);
});

test('Limes at a parking spot reach the engine as ordinary ones', () => {
  assert.deepEqual(offStations({ ttl: 60, data: { bikes: [{ bike_id: 'a', lat: 1, station_id: 's' }, { bike_id: 'b', lat: 2 }] } }), { ttl: 60, data: { bikes: [{ bike_id: 'a', lat: 1 }, { bike_id: 'b', lat: 2 }] } });
});

test('a stop the engine calls too similar is still ours to choose, one outside the search isn’t', async () => {
  const at0 = (m) => new Date(at(m)).toISOString();
  const trip = (stop, ...tags) => ({ systemNotices: tags.map((tag) => ({ tag })), legs: [{ id: stop, mode: 'bus', duration: 300, distance: 1000, line: { id: 'kcm:1', publicCode: '72', transportMode: 'bus' }, fromPlace: { name: 'A' }, toPlace: { name: stop }, expectedStartTime: at0(5), expectedEndTime: at0(10) }] });
  const fetcher = async (_, { body }) => ({ json: async () => ({ data: { [JSON.parse(body).query.match(/(\w+):trip\(/)[1]]: { routingErrors: [], tripPatterns: [trip('far'), trip('near', 'similar-legs-filter-85p-1x'), trip('late', 'similar-legs-filter-85p-1x', 'outside-search-window')] } } }) });
  const place = { lat: 47.6, lon: -122.3 };
  const { options } = await makeOtp('x', { fetcher }).trips({ from: place, to: place, at: T, arriveBy: false, windowMin: 60, rideMin: 15, bike: 'bike', transit: ['bus'], transfers: 0 }, {}, T);
  assert.deepEqual([...new Set(options.map((o) => o.legs[0].to))], ['far', 'near']);
});

test('the same bus ending with a Lime isn’t lost to the one ending with a walk', async () => {
  const lime = (minutes) => ({ ...bike(minutes), miles: minutes / 5, climbFt: 0, lime: 'scooter' });
  const trip = (last) => setTimes({ legs: [{ kind: 'walk', minutes: 2 }, train(5, 9, { service: 'Bus' }), last], rideMin: last.lime ? last.minutes : 0, onBoardMin: 4, waitMin: 4, climbFt: 0, transfers: 0, rail: false });
  const ways = [trip(lime(1.5)), trip({ kind: 'walk', minutes: 9 })];
  for (const options of [ways, [...ways].reverse()]) {
    const r = await plan({ from: { lat: 47.66, lon: -122.3 }, to: { lat: 47.65, lon: -122.31 }, when: { mode: 'now' }, bike: 'lime' }, {
      otp: { run: async () => ({ calls: [] }), walk: async () => [{ kind: 'walk', minutes: 30 }], trips: async () => ({ options, errors: [] }), ride: async () => ({ option: { legs: [lime(7)], rideMin: 7, onBoardMin: 0, waitMin: 0, climbFt: 0, transfers: 0, minutes: 7 } }) },
      feedTimes: async () => ({}), streets: { toStreet: (p) => p, describe: () => ({ runs: [] }) },
    }, T);
    assert.ok([r.best, ...r.others].some((o) => o.legs.at(-1).lime && o.legs.length === 3));
  }
});

test('the engine’s name for a ride can be read and written with another stop', () => {
  const id = writeLegId({ kind: 'SCHEDULED_TRANSIT_LEG_V3', trip: 'kcm:1', day: '2026-12-28', on: 78, off: 83, onId: 'kcm:10', offId: 'kcm:20', rest: '' });
  assert.equal(Buffer.from(id, 'base64').subarray(0, 5).toString('hex'), 'aced000577');
  assert.deepEqual(readLegId(writeLegId({ ...readLegId(id), off: 84, offId: 'kcm:21' })), { ...readLegId(id), off: 84, offId: 'kcm:21' });
  assert.equal(readLegId('a'), null);
});

// A bus along one street, a stop every half mile, a stop a minute. The ride from the end of the street is long, from the middle short.
const oneStreet = (rideFrom) => {
  const calls = [...Array(8)].map((_, i) => ({ at: i, id: `s${i}`, lat: 47.6 + i * 0.002, lon: -122.3, on: true, off: true, arriveAt: at(10 + i), departAt: at(10 + i) }));
  const ride = (minutes) => ({ ...bike(minutes), climbFt: 0, miles: minutes / 6 });
  const bus = (on, off) => ({ ...train(10 + on, 10 + off, { service: 'Bus' }), id: `${on}-${off}` });
  const sumUp = (legs) => setTimes({ legs, rideMin: legs.filter((l) => l.kind === 'bike').reduce((n, l) => n + l.minutes, 0) });
  const otp = {
    sumUp, run: async (l) => ({ calls, on: Number(l.id[0]), off: Number(l.id[2]) }),
    hop: async (l, { on, off }) => bus(on?.at ?? Number(l.id[0]), off?.at ?? Number(l.id[2])),
    ways: async ({ from, to }) => [[ride(rideFrom(Number((from.stop ?? to.stop)[1]), Boolean(from.stop)))]],
  };
  return { otp, trip: (on, off) => sumUp([ride(rideFrom(on, false)), bus(on, off), ride(rideFrom(off, true))]) };
};
const middle = { from: { lat: 47.602, lon: -122.3 }, to: { lat: 47.608, lon: -122.3 }, at: T, bike: 'bike' };

test('a trip never rides past the best stop, gets off too soon, or boards at a worse one', async () => {
  const { otp, trip } = oneStreet((stop, leaving) => 2 + 3 * Math.abs(stop - (leaving ? 4 : 1)));
  const stops = async (on, off, more = {}) => (await bestStops(trip(on, off), { ...middle, ...more }, { otp })).legs[1].id;
  assert.equal(await stops(1, 6), '1-4'); // past it, and back
  assert.equal(await stops(1, 2), '1-4'); // too soon
  assert.equal(await stops(0, 4), '1-4'); // on too early
  assert.equal(await stops(1, 4), '1-4'); // already right
  assert.equal(await stops(1, 6, { usable: () => false }), '1-6'); // nothing we wouldn’t offer
});

test('a longer way from the right stop is swapped for the best one from that same stop', async () => {
  const { otp, trip } = oneStreet((stop, leaving) => 2 + 3 * Math.abs(stop - (leaving ? 4 : 1)));
  const slow = trip(1, 4);
  slow.legs[2] = { ...slow.legs[2], minutes: 6 };
  const better = await bestStops(slow, middle, { otp });
  assert.equal(better.legs[1].id, '1-4');
  assert.equal(better.legs[2].minutes, 2);
});

test('a trip moved to a closer stop isn’t dropped for boarding earlier when it gets there as soon', () => {
  const ride = option({ ride: 30 }), far = option({ wait: 14, onBoard: 30, idle: 10, rail: false });
  const near = option({ wait: 6, onBoard: 40, idle: 8, rail: false }); // 2 minutes longer door to door, the same arrival
  assert.equal(worthBoarding(far, ride, LIME), true);
  assert.equal(worthBoarding(near, ride, LIME), false);
  assert.equal(worthBoarding({ ...near, doorMin: far.minutes }, ride, LIME), true);
});

test('when the stops can’t be compared, the trip is still shown', async () => {
  const { otp, trip } = oneStreet(() => 5);
  const r = await plan({ ...middle, to: { lat: 47.64, lon: -122.3 }, when: { mode: 'now' } }, {
    otp: { ...otp, run: async () => { throw new Error('busy'); }, trips: async () => ({ options: [{ ...trip(1, 6), onBoardMin: 5, waitMin: 2, climbFt: 0, transfers: 0 }], errors: [] }), ride: async () => ({ option: null, errors: [] }) },
    feedTimes: async () => ({}), streets: { toStreet: (p) => p, describe: () => ({ runs: [] }) },
  }, T);
  assert.equal(r.best.legs[1].id, '1-6');
});

test('only Limes that are free right now go on the map', () => {
  const lime = (more) => ({ lat: 47.6123456, lon: -122.3, is_reserved: false, is_disabled: false, vehicle_type: 'scooter', ...more });
  assert.deepEqual(freeLimes({ data: { bikes: [lime(), lime({ is_reserved: true }), lime({ is_disabled: true }), lime({ vehicle_type: 'e-bike' })] } }), [[47.61235, -122.3, 1], [47.61235, -122.3, 0]]);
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

test('a trip’s bar has only the moving parts, sized by their real minutes', () => {
  const o = setTimes({ legs: [{ ...bike(3), miles: 0.3 }, train(20, 42), { kind: 'walk', minutes: 0.2, miles: 0.01 }, { ...bike(4), miles: 0.5 }, { ...bike(2), miles: 0.2 }] });
  assert.deepEqual(parts(o).map((p) => [p.kind, p.minutes]), [['bike', 3], ['transit', 22], ['bike', 6]]);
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

test('changing is one step with both times, and names the next stop when it differs', () => {
  const same = itinerary(setTimes({ legs: [bike(6), train(20, 42), train(50, 60, { from: 'B', to: 'D' })] }));
  const change = same.find((s) => s.name === 'B');
  assert.deepEqual([change.at, change.leaves], [at(42), at(50)]);
  const cross = itinerary(setTimes({ legs: [bike(6), train(20, 42), { kind: 'walk', from: 'B', to: 'C', minutes: 1, miles: 0.01 }, train(50, 60, { from: 'C', to: 'D' })] }));
  assert.deepEqual([cross.some((s) => s.kind === 'walk'), cross.find((s) => s.name === 'B').changeAt], [false, 'C']);
});

test('a ride under 2 minutes between two buses is left out, but not at either end or on a Lime', () => {
  const trip = (minutes, lime) => setTimes({ legs: [{ ...bike(1), miles: 0.2 }, train(20, 42), { ...bike(minutes), miles: 0.2, lime }, train(50, 60, { from: 'C', to: 'D' }), { ...bike(1), miles: 0.2 }] });
  const kinds = (o) => parts(o).map((p) => p.kind).join(' ');
  assert.equal(kinds(trip(1.9)), 'bike transit transit bike');
  assert.equal(kinds(trip(2)), 'bike transit bike transit bike');
  assert.equal(kinds(trip(1, 'bike')), 'bike transit bike transit bike');
  assert.equal(brokenTransfer(setTimes({ legs: [train(20, 42), bike(1.5), train(43, 60)] })), true, 'the time still counts');
});

test('a trip keeps the stops along the way, and only the stop numbers that are on signs', () => {
  const iso = (m) => new Date(at(m)).toISOString();
  const o = toOption({ legs: [{ id: 'x', mode: 'bus', duration: 600, line: { id: 'kcm:1', publicCode: '44', transportMode: 'bus' }, fromPlace: { name: 'A', quay: { id: 'kcm:468' } }, toPlace: { name: 'B' }, expectedStartTime: iso(10), expectedEndTime: iso(20), intermediateEstimatedCalls: [{ expectedArrivalTime: iso(15), quay: { name: 'M', latitude: 47.6, longitude: -122.3 } }] }] }, () => false);
  assert.deepEqual(o.legs[0].stops, [{ name: 'M', at: at(15), spot: [47.6, -122.3] }]);
  assert.equal(o.legs[0].stopId, '468');
  assert.equal(stopNumber('st:990003'), '');
});

test('tiny hill lines share one height scale, and a flat trip stays flat', () => {
  const way = (...hill) => ({ legs: [{ kind: 'bike', hill }, { kind: 'transit' }] });
  assert.deepEqual(heightRange([way([0, 20], [1, 320]), way([0, 10], [1, 40])]), { low: 10, high: 320 });
  assert.deepEqual(heightRange([way([0, 20], [1, 30])]), { low: 20, high: 170 });
  assert.deepEqual(heightRange([{ legs: [{ kind: 'transit' }] }]), { low: 0, high: 150 });
});

test('bike parking: only what anyone can use, racks together count as one, closest first', () => {
  const at = (coordinates, properties = {}, type = 'Point') => ({ geometry: { type, coordinates }, properties });
  assert.deepEqual(parkingSpot(at([-122.3, 47.6], { capacity: '8' })), [47.6, -122.3, 8]);
  assert.equal(parkingSpot(at([-122.3, 47.6], { access: 'private' })), null);
  assert.deepEqual(parkingSpot(at([[[-122.3, 47.6], [-122.2, 47.6], [-122.2, 47.7], [-122.3, 47.6]]], {}, 'Polygon')).slice(0, 2).map((x) => x.toFixed(3)), ['47.633', '-122.233']);
  const folder = mkdtempSync(join(tmpdir(), 'racks-')), file = join(folder, 'parking.json');
  writeFileSync(file, JSON.stringify([[47.602, -122.3, 4], [47.601, -122.3, 2], [47.60105, -122.3, 6], [47.62, -122.3, 50]]));
  try {
    assert.deepEqual(makeParking(file)({ lat: 47.6, lon: -122.3 }).map((s) => [s.spaces, s.metres]), [[8, 111], [4, 223]]);
    assert.deepEqual(makeParking(join(folder, 'none.json'))({ lat: 47.6, lon: -122.3 }), []);
  } finally { rmSync(folder, { recursive: true }); }
});

test('elevators: a warning only at a platform you use, while it is out', async () => {
  const say = (text, stops, times) => ({ alert: { header_text: { translation: [{ text }] }, active_period: times, informed_entity: stops.map((stop_id) => ({ stop_id })) } });
  const now = 1_000_000_000_000, s = now / 1000, H = 3600000;
  const list = outages({ entity: [
    say('Mount Baker Station - Elevator 2 unavailable until further notice', ['1', '1'], [{ start: s - 60 }]),
    say('Beacon Hill Station - Elevator closed for work', ['2'], [{ start: s + 7200, end: s + 10800 }]),
    say('Westlake Station - Escalator 4 out of service', ['3'], [{ start: s - 60 }]),
    say('Roosevelt Station - Elevator 1 is back in service', ['4'], [{ start: s - 60 }]),
  ] });
  assert.deepEqual(list.map((o) => o.stop), ['st:1', 'st:2']);
  const ride = (on, off, at, stay) => ({ kind: 'transit', from: `on ${on}`, to: `off ${off}`, departAt: at, arriveAt: at + 60000, stay, ends: { on: { stop: `st:${on}` }, off: { stop: `st:${off}` } } });
  const at = (...legs) => brokenStations({ legs }, list, now);
  assert.deepEqual(at(ride(1, 9, now)), ['on 1']);
  assert.deepEqual(at(ride(9, 1, now)), ['off 1']);
  assert.deepEqual(at(ride(8, 9, now)), []); // the other platform
  assert.deepEqual(at(ride(2, 9, now)), []); // not yet
  assert.deepEqual(at(ride(2, 9, now + 2.5 * H)), ['on 2']);
  assert.deepEqual(at(ride(1, 9, now + 72 * H)), []); // no end date, days away
  assert.deepEqual(at(ride(9, 1, now), ride(1, 9, now + 60000, true)), []); // stays on board
  const failing = makeElevators({ fetcher: async () => { throw new Error('no answer'); } });
  assert.deepEqual(await failing(), []);
});

test('a wall on a ride is found, a long gentle climb isn’t one', () => {
  const profile = (heights) => heights.map((elevation, i) => ({ distance: i * 30, elevation }));
  const wall = steepness(profile([...Array(20).fill(0), 0, 5, 10, 15, ...Array(20).fill(15)]));
  assert.ok(wall.top > 15 && wall.top < 17.5);
  assert.ok(wall.parts[0].from > 500 && wall.parts[0].to < 800, 'and where it is');
  const long = steepness(profile(Array.from({ length: 60 }, (_, i) => i * 1.2)));
  assert.ok(Math.abs(long.top - 4) < 0.1);
  assert.equal(long.feet, 0);
  assert.deepEqual(steepness([]).parts, []);
});

test('a ride with a wall gets a second way, unless it’s much longer, much busier or doubles back', async () => {
  const line = (north) => Array.from({ length: 41 }, (_, i) => [47.6 + north * Math.sin((i / 40) * Math.PI), -122.35 + i * 0.001]);
  const way = (minutes, top, { feet = top * 8, climbFt = 300, points = line(0.002) } = {}) => ({ minutes, climbFt, legs: [{ kind: 'bike', points, steep: { top, feet, parts: [{ from: 1500, to: 1600, weight: 1 }] } }] });
  const ask = (ride, other, busy = 0) => gentler(ride, { from: { lat: 47.6, lon: -122.35 }, to: { lat: 47.6, lon: -122.31 }, at: T }, {
    otp: { rideVia: async () => other && { ...other } }, streets: { toStreet: (p) => p, describe: (points) => ({ runs: points === ride.legs[0].points ? [] : [{ kind: 'busy', miles: busy }] }) } });
  const steep = way(40, 17, { points: line(0) });
  assert.equal((await ask(steep, way(44, 8))).gentle.minutes, 44);
  assert.equal((await ask(steep, way(60, 4))).gentle, null, 'much longer');
  assert.equal((await ask(steep, way(44, 16))).gentle, null, 'hardly less steep');
  assert.equal((await ask(steep, way(44, 8), 1)).gentle, null, 'a mile on busy roads instead');
  assert.equal((await ask(steep, null)).gentle, null);
  const back = [...line(0.002).slice(0, 25), ...line(0.002).slice(15, 25).reverse(), ...line(0.002).slice(15)];
  assert.ok(goneOver(back) > 500);
  assert.equal((await ask(steep, way(44, 8, { points: back }))).gentle, null, 'in and straight back out');
  const swapped = await ask(steep, way(39, 8));
  assert.deepEqual([swapped.ride.minutes, swapped.gentle], [39, null], 'better in every way, so it takes the ride’s place');
  const flat = way(40, 5, { points: line(0) });
  assert.deepEqual(await ask(flat, way(41, 1)), { ride: flat, gentle: null }, 'no wall, no second way');
  const long = way(40, 6, { points: line(0) }), lower = (climbFt, minutes = 44, top = 6) => ask(long, way(minutes, top, { climbFt }));
  assert.equal((await lower(200)).gentle.gentle, 'climb', '100 ft less, for 4 minutes');
  assert.equal((await ask(steep, way(44, 8))).gentle.gentle, 'steep');
  assert.equal((await lower(270)).gentle, null, 'hardly less climbing');
  assert.equal((await lower(200, 44, 9)).gentle, null, 'less climbing, but on a much steeper street');
  assert.equal((await lower(200, 40)).ride.climbFt, 200, 'no longer and lower, so it takes the ride’s place');
});

test('a spot on the map is named after the address or corner by it, or the closest place', () => {
  const spot = (name, kind, lat, lon) => ({ name, kind, lat, lon, detail: 'Seattle' });
  const spots = [spot('100 Pine Street', 'Address', 47.6, -122.3), spot('Pine Street', 'Street', 47.6002, -122.3), spot('Big Park', 'Park', 47.602, -122.3)];
  assert.equal(nameOf(spots, { lat: 47.6003, lon: -122.3 }).name, '100 Pine Street');
  assert.equal(nameOf(spots, { lat: 47.6015, lon: -122.3 }).name, 'Near Big Park');
  assert.equal(nameOf(spots, { lat: 47.7, lon: -122.3 }).name, 'Spot on the map');
});

// Goes east, then around a block to the north, and on east. Or straight on.
const M = 1 / 111320, E = M / Math.cos((47.6 * Math.PI) / 180);
const streetLine = (...corners) => corners.flatMap(([x, y], i) => {
  const [px, py] = corners[i - 1] ?? [x, y], n = Math.max(1, Math.round(Math.hypot(x - px, y - py) / 20));
  return Array.from({ length: n }, (_, k) => [47.6 + (py + ((y - py) * (k + 1)) / n) * M, -122.35 + (px + ((x - px) * (k + 1)) / n) * E]);
});

test('a ride that goes around the block goes straight on, unless that is a long way on a busy street', async () => {
  const round = streetLine([0, 0], [500, 0], [500, 300], [800, 300], [800, 0], [1300, 0]), direct = streetLine([0, 0], [1300, 0]);
  const found = loops(round);
  assert.ok(found.length >= 1 && found.length <= 3);
  assert.deepEqual(loops(direct), []);
  assert.deepEqual(loops(streetLine([0, 0], [600, 0], [600, 600])), [], 'turning one corner isn’t going around');
  const ride = (minutes, points, more = {}) => ({ minutes, climbFt: 50, legs: [{ kind: 'bike', points, steep: { top: 4, feet: 0, parts: [] } }], ...more });
  const ask = (other, busy = 0.1) => straighter(ride(10, round, { gentle: true }), { from: {}, to: {}, at: T }, {
    otp: { ridesVia: async () => [other] }, streets: { describe: (points) => ({ runs: points === direct ? [{ kind: 'busy', miles: busy }] : [] }) } });
  const straight = await ask(ride(8, direct));
  assert.deepEqual([straight.minutes, straight.gentle], [8, true], 'and it is still the less steep one');
  assert.equal((await ask(ride(8, direct), 0.5)).minutes, 10, 'half a mile on a busy street');
  // Through both ends of the loop it steps back at the finish, through one alone it doesn't.
  const past = await straighter(ride(10, round), { from: {}, to: {}, at: T }, { otp: { ridesVia: async ({ stops }) => [ride(8, stops.length === 3 ? direct : [...direct, ...direct.slice(-10).reverse()])] }, streets: { describe: () => ({ runs: [] }) } });
  assert.equal(past.legs[0].points, direct);
  assert.equal((await ask(ride(9.8, direct))).minutes, 10, 'saves next to nothing');
  assert.equal((await ask(ride(8, direct, { climbFt: 90 }))).minutes, 10, 'climbs more');
});

test('a trail gets its own line when it adds half a mile away from cars for a few minutes', async () => {
  const from = { lat: 47.6, lon: -122.35 }, to = { lat: 47.6, lon: -122.31 }, points = streetLine([0, 0], [3000, 0]), trailPoints = streetLine([0, 0], [1500, 200], [3000, 0]);
  const trails = [{ name: 'Lake Trail', spots: Array.from({ length: 12 }, (_, i) => [47.602, -122.345 + i * 0.002]) }, { name: 'Far Trail', spots: [[47.7, -122.35], [47.7, -122.33]] }];
  assert.deepEqual(trailsInReach(trails, { from, to }, 4000).map((t) => [t.name, t.spots.length]), [['Lake Trail', 12]]);
  const ride = (minutes, line, climbFt = 50) => ({ minutes, climbFt, legs: [{ kind: 'bike', miles: 2, points: line, steep: { top: 3, feet: 0, parts: [] } }] });
  const direct = ride(14, points), ask = (other, path = 1.5, gentle = null) => alongTrail(direct, gentle, { from, to, at: T, bike: 'bike' }, {
    otp: { rideVia: async () => other }, streets: { trails: () => trails, toStreet: (p) => p, describe: (l) => ({ runs: l === trailPoints ? [{ kind: 'path', miles: path }] : [{ kind: 'busy', miles: 1 }] }) } });
  const { ride: same, trail } = await ask(ride(18, trailPoints));
  assert.deepEqual([same, trail.trail, trail.minutes], [direct, 'Lake Trail', 18]);
  assert.equal((await ask(ride(18, trailPoints), 0.3)).trail, null, 'hardly any trail');
  // Only one spot, between the ones tried first, leads onto the trail.
  const spot = { lat: 47.602, lon: -122.3295 }, many = [{ name: 'Lake Trail', spots: Array.from({ length: 41 }, (_, i) => [47.602, -122.35 + i * 0.001]) }];
  const hidden = await alongTrail(direct, null, { from, to, at: T, bike: 'bike' }, { otp: { rideVia: async ({ stops }) => ride(Math.abs(stops[1].lon - spot.lon) < 0.0016 ? 18 : 18.6 + 200 * Math.abs(stops[1].lon - spot.lon), Math.abs(stops[1].lon - spot.lon) < 0.0016 ? trailPoints : points) },
    streets: { trails: () => many, toStreet: (p) => p, describe: (l) => ({ runs: l === trailPoints ? [{ kind: 'path', miles: 1.5 }] : [{ kind: 'quiet', miles: 2 }] }) } });
  assert.equal(hidden.trail?.minutes, 18, 'looks closer around the best ones');
  assert.equal((await ask(ride(30, trailPoints))).trail, null, 'much longer');
  assert.equal((await ask(ride(18, trailPoints, 300))).trail, null, 'a big hill');
  assert.equal((await ask(ride(18, trailPoints), 1.5, ride(17, trailPoints))).trail, null, 'the less steep ride takes the trail already');
  assert.equal((await ask(ride(13, trailPoints))).ride.minutes, 13, 'quicker, so it takes the ride’s place');
});

test('two rides through a street to the side become one, with no turn where they meet', () => {
  const part = (street, from) => ({ mode: 'bicycle', duration: 300, distance: 1000, pointsOnLink: { points: '_p~iF~ps|U_ulLnnqC' }, elevationProfile: [{ distance: 0, elevation: from }, { distance: 1000, elevation: from + 10 }], steps: [{ streetName: street, relativeDirection: 'depart', distance: 1000 }], toPlace: { name: street } });
  const one = oneRide([part('Pine Street', 0), part('Bell Street', 10)]);
  assert.deepEqual([one.duration, one.distance, one.toPlace.name], [600, 2000, 'Bell Street']);
  assert.deepEqual(one.elevationProfile.map((e) => e.distance), [0, 1000, 1000, 2000]);
  assert.deepEqual(one.steps.map((s) => s.relativeDirection), ['depart', 'continue']);
});

test('a short ride to a stop moves to easier streets, if it still meets the bus', async () => {
  const line = (north) => Array.from({ length: 21 }, (_, i) => [47.6 + north * Math.sin((i / 20) * Math.PI), -122.35 + i * 0.001]);
  const ride = (minutes, top, north = 0, more = {}) => ({ kind: 'bike', from: 'Origin', to: 'A', minutes, miles: 1, climbFt: 100, dropFt: 0, points: line(north), steep: { top, feet: top * 8, parts: [{ from: 700, to: 800, weight: 1 }] }, ...more });
  const { sumUp } = makeOtp('');
  const trip = (...legs) => ({ ...sumUp(legs), next: 'kept' });
  const ask = (t, other, usable) => easierRides(t, { at: T, usable }, { otp: { sumUp, rideVia: async () => ({ legs: [other], minutes: other.minutes, climbFt: other.climbFt }) }, streets: { toStreet: (p) => p, describe: () => ({ runs: [] }) } });
  const wall = ride(8, 14, 0), easy = ride(9.5, 6, 0.002, { from: 'Origin', to: 'Destination' });

  const before = await ask(trip(wall, train(20, 40)), easy);
  assert.deepEqual([before.legs[0].steep.top, before.legs[0].to, before.leaveAt, before.arriveAt, before.next], [6, 'A', at(9), at(40), 'kept'], 'it leaves earlier and still gets on');
  assert.equal((await ask(trip(wall, train(20, 40)), easy, (o) => o.leaveAt >= at(10))).legs[0], wall, 'too late to leave that early');
  const after = await ask(trip(train(20, 40), wall), easy);
  assert.equal(after.arriveAt, at(49.5));
  assert.equal((await ask(trip(wall, train(20, 40)), ride(11, 6, 0.002))).legs[0], wall, '3 minutes more is too much');
  assert.equal((await ask(trip(train(20, 40), wall, train(51, 60, { id: 'b' })), easy)).legs[1], wall, 'it would miss the change');
  assert.equal((await ask(trip(train(20, 40), wall, train(52, 60, { id: 'b' })), easy)).legs[1].steep.top, 6);
  assert.equal((await ask(trip(wall, train(20, 40)), { ...easy, points: easy.points.map(([a, b]) => [a + 0.001, b]) })).legs[0], wall, 'it ends 100 yards from the stop');
});

// A ride and a train that are only found from some places, or only by looking far enough.
const findable = ({ ride = () => null, trips = () => [] }) => ({
  otp: { ...oneStreet(() => 5).otp, run: async () => { throw new Error('busy'); }, ride: async (q) => ({ option: ride(q) }), trips: async (q) => ({ options: trips(q), errors: [] }) },
  feedTimes: async () => ({}), streets: { toStreet: (p) => ({ ...p, moved: true }), describe: () => ({ runs: [] }) },
});
const allTheWay = (minutes) => ({ legs: [bike(minutes)], rideMin: minutes, onBoardMin: 0, waitMin: 0, climbFt: 0, transfers: 0, minutes, leaveAt: T, arriveAt: T + minutes * 60000 });
const ends = { ...middle, to: { lat: 47.64, lon: -122.3 }, when: { mode: 'now' } };

test('a place moved onto a path that leads nowhere still gets a trip from where it is', async () => {
  const r = await plan(ends, findable({ ride: ({ from }) => (from.moved ? null : allTheWay(20)) }), T);
  assert.equal(r.best.minutes, 20);
});

test('a far station is looked for only when nothing closer works and the ride all the way is too long', async () => {
  const reach = async (rideAll) => {
    const asked = [];
    await plan(ends, findable({ ride: () => rideAll && allTheWay(rideAll), trips: ({ rideMin }) => { asked.push(rideMin); return []; } }), T);
    return Math.max(...asked);
  };
  assert.equal(await reach(60), 30);
  assert.equal(await reach(200), CITY.longestReach);
  assert.equal(await reach(null), CITY.longestReach);
});

test('a close, flat trip is answered without looking for a bus, a longer or hilly one isn’t', async () => {
  const searches = async (minutes, climbFt = 0) => {
    let n = 0;
    const r = await plan(ends, findable({ ride: () => ({ ...allTheWay(minutes), climbFt }), trips: () => { n += 1; return []; } }), T);
    assert.equal(r.best.minutes, minutes);
    return n;
  };
  assert.equal(await searches(6), 0);
  assert.equal(await searches(6, 150), 1, 'a bus could save the climb');
  assert.equal(await searches(12), 1, 'only the next hour');
  assert.equal(await searches(30), 2, 'then the next five');
});

test('your own bike ends at a rack by the door, not behind the building', async () => {
  const front = { lat: 47.6402, lon: -122.3, metres: 40, spots: 4 }, back = { lat: 47.6398, lon: -122.3, metres: 20, spots: 4 }, far = { lat: 47.642, lon: -122.3, metres: 220, spots: 40 };
  const asked = [], found = findable({ ride: ({ to }) => { asked.push(to.lat); return allTheWay(to.lat === back.lat ? 24 : 20); } });
  const go = (racks, bike = 'bike') => plan({ ...ends, bike }, { ...found, streets: { ...found.streets, toStreet: (p) => p }, racks: () => racks }, T);
  const r = await go([back, front, far]);
  assert.equal(asked.at(-1), front.lat);
  assert.equal(r.racks[0], front, 'and that rack comes first');
  assert.ok(!asked.includes(far.lat), 'too far to be the door’s');
  asked.length = 0;
  await go([]);
  assert.deepEqual([...new Set(asked)], [ends.to.lat], 'no rack: the street by the door');
});

test('with no Lime around, a close trip is a walk instead of no answer', async () => {
  const near = { ...ends, to: { lat: 47.608, lon: -122.3 }, bike: 'lime' }, walk = [{ kind: 'walk', minutes: 9, miles: 0.4, climbFt: 0 }];
  const found = findable({}), otp = { ...found.otp, walk: async () => walk, sumUp: (legs) => ({ ...allTheWay(9), legs, rideMin: 0 }) };
  const r = await plan(near, { ...found, otp }, T);
  assert.equal(r.best.legs[0].kind, 'walk');
  assert.match(r.note, /No Lime/);
});

test('every city has what the app needs, and its middle is on its map', () => {
  const ports = Object.values(CITIES).flatMap((c) => Object.values(c.ports));
  assert.equal(new Set(ports).size, ports.length, 'two cities can run side by side');
  for (const c of Object.values(CITIES)) {
    assert.ok(c.name && c.state.length && c.timeZone && c.walkOnly.length === 2 && Object.keys(c.transit).length && Object.keys(c.services).length, c.name);
    assert.ok(c.centre.lat > c.box.south && c.centre.lat < c.box.north && c.centre.lon > c.box.west && c.centre.lon < c.box.east, c.name);
  }
});

test('BART lines go by the name on the signs, and other lines keep theirs', () => {
  assert.deepEqual(['Yellow-S', 'Red-N', '1 Line', '72', 'C Line', undefined].map(lineName), ['Yellow Line', 'Red Line', '1 Line', '72', 'C Line', '']);
});
