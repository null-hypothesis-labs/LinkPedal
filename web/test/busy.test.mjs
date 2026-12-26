// What happens when many people plan at once, or something breaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGate } from '../lib/gate.mjs';
import { makeLimit } from '../lib/limits.mjs';
import { makeServer } from '../server.mjs';
import { CITY } from '../lib/city.mjs';

const rest = (ms = 0) => new Promise((done) => { setTimeout(done, ms); });
const lost = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });

test('Only a few searches run at once, and the trip that came first is finished first', async () => {
  const gate = makeGate({ atOnce: 2 }), order = [];
  let running = 0, most = 0;
  const job = (name) => async () => { most = Math.max(most, ++running); await rest(2); running--; return name; };
  const trip = (name) => gate.trip(name, async () => { await Promise.all([1, 2, 3].map((n) => gate.ask(`${name}${n}`, job(name)))); await gate.ask(`${name}last`, job(name)); order.push(name); });
  await Promise.all(['a', 'b', 'c', 'd'].map(trip));
  assert.equal(most, 2);
  assert.deepEqual(order, ['a', 'b', 'c', 'd']);
  assert.deepEqual([gate.counts().going, gate.counts().waiting], [0, 0]);
});

test('The same question is asked once, unless it failed or some time has passed', async () => {
  const gate = makeGate({ keepMs: 20 });
  let asked = 0;
  const job = async () => ++asked;
  assert.deepEqual(await Promise.all([gate.ask('q', job), gate.ask('q', job)]), [1, 1]);
  await rest(30);
  assert.equal(await gate.ask('q', job), 2);
  await assert.rejects(gate.ask('bad', async () => { asked++; throw new Error('no'); }));
  assert.equal(await gate.ask('bad', job), 4, 'a failure is not kept');
});

test('A lost connection is tried once more. When the engine is down, nobody waits, and it recovers', async () => {
  const gate = makeGate({ pauseMs: 1, restMs: 30, failures: 3 });
  let tries = 0;
  assert.equal(await gate.ask('a', async () => { if (++tries === 1) throw lost(); return 'fine'; }), 'fine');
  const down = async () => { tries++; throw lost(); };
  await assert.rejects(gate.ask('b', down), { name: 'EngineDown' });
  await assert.rejects(gate.ask('c', down), { name: 'EngineDown' });
  tries = 0;
  await assert.rejects(gate.ask('d', down), { name: 'EngineDown' });
  assert.equal(tries, 0, 'left in peace');
  await rest(40);
  assert.equal(await gate.ask('e', async () => 'back'), 'back');
  let bug = 0;
  await assert.rejects(gate.ask('f', async () => { bug++; throw new Error('the engine did answer'); }), /did answer/);
  assert.equal(bug, 1, 'only a lost connection is worth a second try');
});

test('A trip asked for twice is worked out once, and stops when everyone has left', async () => {
  const gate = makeGate({ atOnce: 1 }), one = new AbortController(), two = new AbortController();
  let worked = 0, asked = 0;
  const work = async () => { worked++; for (let i = 0; i < 5; i++) await gate.ask(`step ${i}`, async () => { asked++; await rest(5); }); return 'plan'; };
  const both = [gate.trip('same', work, { signal: one.signal }), gate.trip('same', work, { signal: two.signal })];
  one.abort();
  assert.deepEqual(await Promise.all(both), ['plan', 'plan'], 'one left, the other still gets it');
  assert.equal(worked, 1);
  asked = 0;
  const gone = new AbortController(), alone = makeGate({ atOnce: 1 });
  const left = alone.trip('x', async () => { for (let i = 0; i < 5; i++) await alone.ask(`step ${i}`, async () => { asked++; await rest(5); }); }, { signal: gone.signal });
  await rest(7);
  gone.abort();
  await assert.rejects(left, { name: 'GaveUp' });
  assert.ok(asked < 4);
  assert.equal(alone.counts().dropped, 1);
});

test('One visitor can’t take over', () => {
  const limit = makeLimit({ burst: 3, perSecond: 1 });
  assert.deepEqual([1, 2, 3, 4].map(() => limit('a', 0)), [0, 0, 0, 1]);
  assert.equal(limit('b', 0), 0);
  assert.equal(limit('a', 1000), 0);
  assert.equal(limit('a', 1000), 1);
});

test('The server says when it’s too busy, sends files once, and shows its numbers', async (t) => {
  const gate = makeGate({ most: 1 }), middle = { lat: (CITY.box.south + CITY.box.north) / 2, lon: (CITY.box.west + CITY.box.east) / 2 };
  let go; const held = new Promise((done) => { go = done; });
  const server = makeServer({ gate, search: () => [], otp: {}, streets: { toStreet: () => { throw new Error('broken'); } }, feedTimes: async () => ({}) });
  await new Promise((up) => { server.listen(0, '127.0.0.1', up); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const at = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(at + path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
  const page = await fetch(at + '/app.js'), again = await fetch(at + '/app.js', { headers: { 'If-None-Match': page.headers.get('etag') } });
  assert.deepEqual([page.status, again.status, await again.text()], [200, 304, '']);
  const busy = gate.trip('held', () => held);
  const ask = { from: middle, to: { ...middle, lat: middle.lat + 0.02 }, when: { mode: 'now' } };
  const refused = await post('/api/plan', ask);
  assert.deepEqual([refused.status, refused.headers.get('retry-after')], [503, '5']);
  assert.equal((await (await fetch(at + '/health')).json()).refused, 1);
  go(); await busy;
  const log = t.mock.method(console, 'error', () => {});
  const broke = await post('/api/plan', ask);
  assert.equal(broke.status, 503);
  assert.ok(!JSON.stringify(log.mock.calls.map((c) => c.arguments)).includes(String(middle.lat)), 'the log never says where');
  assert.equal((await post('/api/plan', 'not json')).status, 400);
  const many = await Promise.all(Array.from({ length: 80 }, () => post('/api/plan', {}))), slow = many.filter((r) => r.status === 429);
  assert.ok(slow.length >= 15 && slow.every((r) => Number(r.headers.get('retry-after')) >= 1));
});

test('What is looked for later waits for everyone’s main answer', async () => {
  const gate = makeGate({ atOnce: 1 }), order = [];
  const trip = (name) => gate.trip(name, async (first) => {
    const more = gate.later(() => gate.ask(`${name} more`, async () => { await rest(1); order.push(`${name} more`); }));
    await gate.ask(`${name} main`, async () => { await rest(1); order.push(`${name} main`); });
    first(name);
    await more;
    return `${name} all`;
  }, { first: (x) => order.push(`${x} shown`) });
  await gate.trip('warm', () => rest()); // so nothing starts alone
  const hold = gate.ask('hold', () => rest(5));
  assert.deepEqual(await Promise.all([trip('a'), trip('b')]), ['a all', 'b all']);
  await hold;
  assert.deepEqual(order.filter((x) => !x.endsWith('shown')), ['a main', 'b main', 'a more', 'b more']);
});

test('Only a few trips are open at once. The rest wait in line, and their time starts when their turn comes', async () => {
  const gate = makeGate({ atOnce: 1, open: 2, tripMs: 60 });
  let inside = 0, most = 0;
  const trip = (name, signal) => gate.trip(name, async (first) => { most = Math.max(most, ++inside); await rest(30); inside--; first(name); return name; }, { signal });
  const gone = new AbortController(), all = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => trip(name, name === 'd' ? gone.signal : undefined));
  assert.deepEqual([gate.ahead('a'), gate.ahead('c'), gate.ahead('g'), gate.counts().inLine], [0, 0, 4, 5]);
  gone.abort();
  assert.equal(gate.ahead('g'), 3, 'one in line left');
  const done = await Promise.allSettled(all);
  assert.deepEqual(done.map((d) => d.value), ['a', 'b', 'c', undefined, 'e', 'f', 'g']);
  assert.equal(done[3].reason.name, 'GaveUp');
  assert.equal(most, 2);
  assert.deepEqual([gate.counts().inLine, gate.counts().going], [0, 0]);
});

test('A page that asks for parts hears of a failure too, with nothing private in it', async (t) => {
  const server = makeServer({ gate: makeGate(), search: () => [], otp: {}, streets: { toStreet: () => { throw new Error('broken'); } }, feedTimes: async () => ({}) });
  await new Promise((up) => { server.listen(0, '127.0.0.1', up); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  t.mock.method(console, 'error', () => {});
  const middle = { lat: (CITY.box.south + CITY.box.north) / 2, lon: (CITY.box.west + CITY.box.east) / 2 };
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/plan`, { method: 'POST', headers: { Accept: 'application/x-ndjson' }, body: JSON.stringify({ from: middle, to: { ...middle, lat: middle.lat + 0.02 }, when: { mode: 'now' } }) });
  assert.equal(res.status, 503);
  assert.match((await res.json()).problem, /couldn’t plan/);
});
