import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimes, retime, brokenTransfer } from '../public/trip.js';
import { felt, choose, worthBoarding } from '../lib/choose.mjs';
import { fromSeattle } from '../lib/time.mjs';
import { headerTime } from '../lib/feeds.mjs';
import { makeSearch } from '../lib/places.mjs';
import { climbFeet } from '../lib/otp.mjs';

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

test('a rejected short hop is still offered as another option', () => {
  const ride = option({ ride: 38, climb: 219 });
  const hop = option({ ride: 28, onBoard: 4, wait: 5, climb: 163 });
  const r = choose([hop], ride);
  assert.equal(r.best, ride);
  assert.deepEqual(r.others, [hop]);
});

test('later trains from the same station become “next”, not other options', () => {
  const [a, b, c] = [0, 8, 16].map((idle) => option({ ride: 6, onBoard: 15, wait: 2, idle }));
  const r = choose([c, a, b], option({ ride: 60, climb: 400 }));
  assert.equal(r.best, a);
  assert.equal(r.best.next.leaveAt, b.leaveAt);
  assert.equal(r.others.length, 0);
});

test('at most two other options, and riding is never one of them', () => {
  const ride = option({ ride: 45, climb: 300 });
  const r = choose([
    option({ ride: 14, onBoard: 10, wait: 2, stop: 'A' }), option({ ride: 8, onBoard: 20, wait: 2, stop: 'B' }),
    option({ ride: 4, onBoard: 30, wait: 2, stop: 'C' }), option({ ride: 1, onBoard: 44, wait: 2, stop: 'D' }),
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
