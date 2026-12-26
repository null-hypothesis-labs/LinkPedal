// Stands between the page and the engine, so that many riders at once means a short wait and not a failure.
// The engine works on a few searches at a time, as many as it has cores. The rest wait here, and the trip that was asked for first goes first,
// so trips finish one after another instead of all of them late. A trip nobody waits for any more is dropped.
import { AsyncLocalStorage } from 'node:async_hooks';
import { availableParallelism } from 'node:os';

export class Busy extends Error { name = 'Busy'; }
export class EngineDown extends Error { name = 'EngineDown'; }
class GaveUp extends Error { name = 'GaveUp'; }

const trips = new AsyncLocalStorage();
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
const lost = (e) => (e.name === 'TypeError' && e.cause) || e.name === 'TimeoutError'; // no connection, or no answer

export function makeGate({ atOnce = Number(process.env.ENGINE_AT_ONCE) || availableParallelism(), most = 150, tripMs = 90000, askMs = 15000, keepMs = 20000, keep = 2000, failures = 3, restMs = 3000, pauseMs = 200 } = {}) {
  const line = [], answers = new Map(), same = new Map(), counts = { asked: 0, shared: 0, failed: 0, trips: 0, refused: 0, dropped: 0, slowestMs: 0 };
  let running = 0, going = 0, number = 0, missed = 0, restUntil = 0;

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
    counts: () => ({ ...counts, going, waiting: line.length, resting: Date.now() < restUntil }),
    // One question to the engine. Asked again within seconds, it gets the same answer. Kept in memory only.
    ask(question, job, ms = keepMs) {
      counts.asked++;
      const old = answers.get(question);
      if (old && Date.now() - old.at < ms) { counts.shared++; old.shared = true; return old.answer; }
      const mine = { at: Date.now() }, trip = trips.getStore();
      mine.answer = new Promise((done, fail) => { line.push({ job: () => attempt(job), over: () => trip?.signal.aborted && !mine.shared, order: trip?.order ?? 0, done, fail }); next(); });
      answers.delete(question);
      answers.set(question, mine);
      if (answers.size > keep) answers.delete(answers.keys().next().value);
      mine.answer.catch(() => { if (answers.get(question) === mine) answers.delete(question); }); // a failure isn't kept
      return mine.answer;
    },
    // Everything asked inside belongs to one trip. key: the same trip asked for twice, like by a double tap or a page that tries again, is worked out once.
    // signal: tells when the rider has left. The trip stops when nobody is waiting for it.
    trip(key, work, signal) {
      let mine = same.get(key);
      if (!mine) {
        if (going >= most) { counts.refused++; return Promise.reject(new Busy('Too many trips at once.')); }
        const stop = new AbortController(), since = Date.now();
        mine = { waiting: 0, stop };
        same.set(key, mine);
        going++; counts.trips++;
        mine.answer = trips.run({ order: ++number, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(tripMs)]) }, async () => work())
          .finally(() => { going--; if (same.get(key) === mine) same.delete(key); counts.slowestMs = Math.max(counts.slowestMs, Date.now() - since); });
        mine.answer.catch((error) => { if (error.name === 'GaveUp') counts.dropped++; });
      }
      mine.waiting++;
      signal?.addEventListener('abort', () => { if (--mine.waiting === 0) { mine.stop.abort(); if (same.get(key) === mine) same.delete(key); } }, { once: true });
      return mine.answer;
    },
  };
}
