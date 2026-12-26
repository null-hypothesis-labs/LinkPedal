// Stands between the page and the engine, so that many riders at once means a short wait and not a failure.
// The engine works on a few searches at a time, as many as it has cores, and only a few trips are open at once: an open trip holds megabytes, one in line next to nothing.
// The trip that was asked for first goes first, so trips finish one after another instead of all of them late. A trip nobody waits for any more is dropped.
import { AsyncLocalStorage } from 'node:async_hooks';
import { availableParallelism } from 'node:os';

export class Busy extends Error { name = 'Busy'; }
export class EngineDown extends Error { name = 'EngineDown'; }
class GaveUp extends Error { name = 'GaveUp'; }

const trips = new AsyncLocalStorage();
const LATER = 1e9; // more than there will ever be trips
const BIG = 100000; // letters: every bus and train found, and not a ride
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
const lost = (e) => (e.name === 'TypeError' && e.cause) || e.name === 'TimeoutError'; // no connection, or no answer

export function makeGate({ atOnce = Number(process.env.ENGINE_AT_ONCE) || availableParallelism(), open = atOnce * 3, most = 150, tripMs = 90000, laterMs = 300000, askMs = 15000, keepMs = 20000, keep = 1000, failures = 3, restMs = 3000, pauseMs = 200 } = {}) {
  const line = [], doors = [], answers = new Map(), same = new Map(), counts = { asked: 0, shared: 0, failed: 0, trips: 0, refused: 0, dropped: 0, slowestMs: 0 };
  let running = 0, inside = 0, going = 0, number = 0, missed = 0, restUntil = 0;

  function next() {
    while (running < atOnce && line.length) {
      let first = 0;
      for (let i = 1; i < line.length; i++) if (line[i].order < line[first].order) first = i;
      const { job, over, done, fail } = line.splice(first, 1)[0];
      if (over()) { fail(new GaveUp('Nobody is waiting for this.')); continue; }
      running++;
      job().then(done, fail).finally(() => { running--; next(); });
    }
  }

  // Lets the next trips in, in the order they came.
  function enter() {
    while (inside < open && doors.length) { inside++; doors.shift().start(); }
  }

  // Asks once, and once more if the connection was lost. When the engine is down, everyone is told at once instead of after a long wait, and it is left in peace to start.
  async function attempt(job) {
    if (Date.now() < restUntil) throw new EngineDown('The engine is down.');
    for (let tries = 1; ; tries++) {
      try {
        const answer = await job(AbortSignal.timeout(askMs));
        missed = 0;
        return answer;
      } catch (error) {
        if (!lost(error)) throw error;
        counts.failed++;
        if (++missed >= failures) restUntil = Date.now() + restMs;
        if (tries > 1 || error.name === 'TimeoutError') throw new EngineDown('The engine isn’t answering.', { cause: error });
        await wait(pauseMs * (1 + Math.random()));
      }
    }
  }

  return {
    counts: () => ({ ...counts, going, waiting: line.length, inLine: doors.length, resting: Date.now() < restUntil }),
    // One question to the engine. Asked again within seconds, it gets the same answer. Kept in memory only.
    ask(question, job, ms = keepMs) {
      counts.asked++;
      const trip = trips.getStore(), old = answers.get(question);
      if (trip?.answers.has(question)) { counts.shared++; return trip.answers.get(question); } // within a trip it never changes
      if (old && Date.now() - old.at < ms) { counts.shared++; old.shared = true; trip?.answers.set(question, old.answer); return old.answer; }
      const mine = { at: Date.now() };
      mine.answer = new Promise((done, fail) => { line.push({ job: () => attempt(job), over: () => trip?.signal.aborted && !mine.shared, order: trip ? trip.order + (trip.later ? LATER : 0) : 0, done, fail }); next(); });
      answers.delete(question);
      answers.set(question, mine);
      trip?.answers.set(question, mine.answer);
      for (const [q, { at }] of answers) { if (answers.size <= keep && Date.now() - at < keepMs) break; answers.delete(q); } // the oldest come first
      mine.answer.then((a) => { if (a?.length > BIG) trip?.answers.delete(question); }, () => {}); // a trip never asks for one of these again
      mine.answer.catch(() => { if (answers.get(question) === mine) answers.delete(question); trip?.answers.delete(question); }); // a failure isn't kept
      return mine.answer;
    },
    // What is asked inside this waits until nobody's main answer is left to do.
    later: (work) => { const trip = trips.getStore(); return trip ? trips.run({ ...trip, later: true }, work) : work(); },
    // How many trips are in line before this one.
    ahead: (key) => Math.max(0, doors.indexOf(same.get(key))),
    // True once the rider has left or the trip has taken too long, so nothing more will be answered.
    over: () => Boolean(trips.getStore()?.signal.aborted),
    // Everything asked inside belongs to one trip. key: the same trip asked for twice, like by a double tap or a page that tries again, is worked out once.
    // first: gets the main answer early, when the work gives one. signal: tells when the rider has left. The trip stops when nobody is waiting for it.
    trip(key, work, { signal, first } = {}) {
      let mine = same.get(key);
      if (!mine) {
        if (going >= most) { counts.refused++; return Promise.reject(new Busy('Too many trips at once.')); }
        const stop = new AbortController(), since = Date.now();
        mine = { waiting: 0, stop, early: [] };
        same.set(key, mine);
        going++; counts.trips++;
        // The time a trip may take counts from when its turn comes. Once its main answer is out, the next trip may come in.
        let clock, held = false;
        const limit = (ms) => { clearTimeout(clock); clock = setTimeout(() => stop.abort(), ms); };
        const leave = () => { if (held) { held = false; inside--; enter(); } };
        const early = (answer) => { limit(laterMs); mine.first = answer; for (const tell of mine.early) tell(answer); leave(); };
        mine.answer = new Promise((done) => { mine.start = done; doors.push(mine); enter(); }).then(() => {
          held = true;
          if (stop.signal.aborted) throw new GaveUp('Nobody is waiting for this.');
          limit(tripMs);
          return trips.run({ order: ++number, answers: new Map(), signal: stop.signal }, async () => work(early));
        }).finally(() => { clearTimeout(clock); leave(); going--; if (same.get(key) === mine) same.delete(key); counts.slowestMs = Math.max(counts.slowestMs, Date.now() - since); });
        mine.answer.catch((error) => { if (error.name === 'GaveUp') counts.dropped++; });
      }
      mine.waiting++;
      if (first) { if (mine.first) first(mine.first); else mine.early.push(first); }
      signal?.addEventListener('abort', () => { if (--mine.waiting === 0) { mine.stop.abort(); if (doors.includes(mine)) { doors.splice(doors.indexOf(mine), 1); inside++; mine.start(); } if (same.get(key) === mine) same.delete(key); } }, { once: true });
      return mine.answer;
    },
  };
}
