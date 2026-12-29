/* ==========================================================================
   Zero Cost AI Dating — daily usage counter tests
   Two layers, both against the real public/js/data-store.js. First the pure
   decision `nextUsage(current, field, amount, today)` — no storage, no clock,
   so every roll-over and every piece of corrupt input can be stated exactly.
   Then the demo adapter through the facade, on the same Map-backed
   localStorage shim tests/data-store.test.js uses, to prove the decision is
   actually persisted and that canSpend agrees with it.

   The Firestore half of this (a transaction, N concurrent bumps, the counter
   landing on exactly N) needs a live database and lives in store-tests/ — this
   file stays browser-free and emulator-free so `npm test` does too.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

/* ------------------------------------------------------------------------
   Harness: the browser globals data-store.js expects
   ------------------------------------------------------------------------ */

const backing = new Map();
const localStorageShim = {
  getItem: function (key) {
    return backing.has(String(key)) ? backing.get(String(key)) : null;
  },
  setItem: function (key, value) {
    backing.set(String(key), String(value));
  },
  removeItem: function (key) {
    backing.delete(String(key));
  },
  clear: function () {
    backing.clear();
  },
  key: function (index) {
    const keys = Array.from(backing.keys());
    return index >= 0 && index < keys.length ? keys[index] : null;
  },
  get length() {
    return backing.size;
  }
};

globalThis.window = globalThis;
Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageShim,
  configurable: true,
  writable: true
});

// Load order mirrors the page: utils → seed data → config → store.
require('../public/js/utils.js');
require('../public/js/text-direction.js');
require('../public/js/seed-data.js');
window.ZC.config = {
  mode: 'demo',
  limits: {
    free: { likesPerDay: 25, superLikesPerDay: 1, rewinds: 0, seeLikedYou: false, adaptiveWeights: false },
    premium: { likesPerDay: Infinity, superLikesPerDay: 5, rewinds: Infinity, seeLikedYou: true, adaptiveWeights: true }
  }
};
require('../public/js/data-store.js');

const store = window.ZC.store;
const util = window.ZC.util;
const nextUsage = store._internal.nextUsage;
const KEYS = store.KEYS;

/* ------------------------------------------------------------------------
   Helpers
   ------------------------------------------------------------------------ */

/** Empty the shim and create one account to bump. */
async function freshUser(uid, partial) {
  backing.clear();
  return store.createUser(uid, partial || {});
}

/** Read one storage entry as parsed JSON (null when absent). */
function raw(key) {
  const value = backing.get(key);
  return value === undefined ? null : JSON.parse(value);
}

/** The stored usage record, straight out of storage. */
function storedUsage(uid) {
  const users = raw(KEYS.users) || {};
  return users[uid] ? users[uid].usage : null;
}

/** Yesterday's day key, built the way util.todayKey builds today's. */
function yesterdayKey() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return util.todayKey(d);
}

/** ISO stamps carry milliseconds; a tiny sleep makes a rewrite visible. */
function tick(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms || 5); });
}

/**
 * Run `fn` as a device whose own day is `day`. The store asks util.todayKey
 * for the day every time it needs one, so answering `day` there is that
 * device's clock, and changing the answer between calls is two devices of one
 * account on different local days, or one device whose date stepped.
 * @param {string} day YYYY-MM-DD
 * @param {Function} fn async work done on that day
 * @returns {Promise<*>} what fn returned
 */
async function onDay(day, fn) {
  const real = util.todayKey;
  util.todayKey = function (dateLike) { return dateLike === undefined ? day : real(dateLike); };
  try {
    return await fn();
  } finally {
    util.todayKey = real;
  }
}

/**
 * Run `fn` and count its writes to one storage key. A write of the record
 * that was already there leaves storage exactly as it found it, so what is
 * stored afterwards cannot say whether a read wrote; this count can.
 * @param {string} key the localStorage key to watch
 * @param {Function} fn async work
 * @returns {Promise<{value:*, writes:number}>} what fn returned, and the count
 */
async function writesTo(key, fn) {
  const real = localStorageShim.setItem;
  let writes = 0;
  localStorageShim.setItem = function (name, value) {
    if (String(name) === key) writes += 1;
    return real.call(localStorageShim, name, value);
  };
  try {
    const value = await fn();
    return { value: value, writes: writes };
  } finally {
    localStorageShim.setItem = real;
  }
}

// Fixed days, so the pure tests never consult a clock. NEXT is the day after
// DAY: the day a laptop on UTC is already on while a phone in New York is
// still on DAY, from 19:00 to midnight there.
const DAY = '2026-03-01';
const PRIOR = '2026-02-28';
const NEXT = '2026-03-02';

/* ------------------------------------------------------------------------
   1. nextUsage — the pure decision
   ------------------------------------------------------------------------ */

test('nextUsage moves one counter of the current day and defaults the amount to 1', function () {
  const current = { date: DAY, likes: 4, superLikes: 1, rewinds: 0 };

  assert.deepEqual(nextUsage(current, 'likes', 2, DAY), { date: DAY, likes: 6, superLikes: 1, rewinds: 0 });
  assert.deepEqual(nextUsage(current, 'likes', undefined, DAY), { date: DAY, likes: 5, superLikes: 1, rewinds: 0 });
  assert.deepEqual(nextUsage(current, 'superLikes', undefined, DAY), { date: DAY, likes: 4, superLikes: 2, rewinds: 0 });
  assert.deepEqual(nextUsage(current, 'rewinds', 3, DAY), { date: DAY, likes: 4, superLikes: 1, rewinds: 3 });

  // An amount that is not a number is worth nothing, never NaN.
  assert.deepEqual(nextUsage(current, 'likes', 'lots', DAY), { date: DAY, likes: 4, superLikes: 1, rewinds: 0 });
  assert.deepEqual(nextUsage(current, 'likes', null, DAY), { date: DAY, likes: 4, superLikes: 1, rewinds: 0 });
});

test('nextUsage rolls a stale day over to zeros before the amount lands', function () {
  const spent = { date: PRIOR, likes: 25, superLikes: 1, rewinds: 3 };

  // Yesterday's 25 likes do not survive into today's first like.
  assert.deepEqual(nextUsage(spent, 'likes', 1, DAY), { date: DAY, likes: 1, superLikes: 0, rewinds: 0 });
  assert.deepEqual(nextUsage(spent, 'superLikes', 1, DAY), { date: DAY, likes: 0, superLikes: 1, rewinds: 0 });

  // No field and no amount: the roll-over on its own, which is the shape
  // getUsage persists when it finds a stale date.
  assert.deepEqual(nextUsage(spent, null, 0, DAY), { date: DAY, likes: 0, superLikes: 0, rewinds: 0 });

  // A day that has not turned over yet leaves everything where it is.
  assert.deepEqual(nextUsage(spent, null, 0, PRIOR), spent);
});

test('nextUsage spends against a record dated a day after the device\'s own, date and all', function () {
  // The counter is one per account, and a device a day behind the one that
  // wrote it last used to take the record for yesterday's and zero it. Round
  // 31 measured two devices of one Free account, in New York and on UTC,
  // handing each other a fresh day on every deck load: 75 likes stored where
  // the day allows 25. Spent from the day behind, it is the same record.
  const spent = { date: NEXT, likes: 25, superLikes: 1, rewinds: 0 };

  assert.deepEqual(nextUsage(spent, 'likes', 1, DAY), { date: NEXT, likes: 26, superLikes: 1, rewinds: 0 });
  assert.deepEqual(nextUsage(spent, null, 0, DAY), spent, 'a read from the day behind rolls nothing over');
  assert.deepEqual(nextUsage(spent, 'likes', 1, NEXT), { date: NEXT, likes: 26, superLikes: 1, rewinds: 0 },
    'and on its own day it is just today\'s');

  // One day across a month, a year and a leap day is still one day.
  assert.deepEqual(nextUsage({ date: '2027-01-01', likes: 3, superLikes: 0, rewinds: 0 }, 'likes', 1, '2026-12-31'),
    { date: '2027-01-01', likes: 4, superLikes: 0, rewinds: 0 });
  assert.deepEqual(nextUsage({ date: '2028-03-01', likes: 3, superLikes: 0, rewinds: 0 }, 'likes', 1, '2028-02-29'),
    { date: '2028-03-01', likes: 4, superLikes: 0, rewinds: 0 });
  assert.deepEqual(nextUsage({ date: '2026-03-01', likes: 3, superLikes: 0, rewinds: 0 }, 'likes', 1, '2026-02-28'),
    { date: '2026-03-01', likes: 4, superLikes: 0, rewinds: 0 });
});

test('nextUsage rolls over a record further ahead than another time zone\'s day, or not a calendar day', function () {
  // Two time zones' days are at most one apart, but for up to two hours a day
  // between Pacific zones more than 24 hours apart (UTC+14 against UTC-12 is
  // the two hours). Further ahead is a clock that ran days
  // fast, and spending against it would hold every device of the account to it
  // until real time caught up, so it is stale, as a date that is not a day is.
  const fresh = { date: DAY, likes: 1, superLikes: 0, rewinds: 0 };
  ['2026-03-03', '2026-04-01', '2027-03-01', '9999-12-31'].forEach(function (date) {
    assert.deepEqual(nextUsage({ date: date, likes: 25, superLikes: 1, rewinds: 0 }, 'likes', 1, DAY), fresh, date);
  });
  ['2026-02-30', '2026-03-32', '2026-3-2', '2026-03-02T00:00:00.000Z', '0026-03-02', 'tomorrow'].forEach(function (date) {
    assert.deepEqual(nextUsage({ date: date, likes: 25, superLikes: 1, rewinds: 0 }, 'likes', 1, DAY), fresh, date);
  });
});

test('nextUsage leaves the counters alone for a field it does not know', function () {
  const current = { date: DAY, likes: 4, superLikes: 1, rewinds: 0 };

  ['bogus', 'plan', '', null, undefined, 0].forEach(function (field) {
    assert.deepEqual(nextUsage(current, field, 5, DAY), current, String(field) + ' is not a counter');
  });

  // Inherited names are not fields either — membership is an own-property test.
  assert.deepEqual(nextUsage(current, 'constructor', 5, DAY), current);
  assert.deepEqual(nextUsage(current, 'hasOwnProperty', 5, DAY), current);

  // Unknown field, stale day: the roll-over still happens.
  assert.deepEqual(nextUsage({ date: PRIOR, likes: 9, superLikes: 0, rewinds: 0 }, 'bogus', 5, DAY),
    { date: DAY, likes: 0, superLikes: 0, rewinds: 0 });
});

test('nextUsage tolerates a missing or corrupt record', function () {
  const first = { date: DAY, likes: 1, superLikes: 0, rewinds: 0 };

  [null, undefined, {}, [], 'nonsense', 42, true].forEach(function (junk) {
    assert.deepEqual(nextUsage(junk, 'likes', 1, DAY), first, 'recovers from ' + JSON.stringify(junk));
  });

  // Unusable counters read as zero rather than poisoning the record with NaN.
  assert.deepEqual(nextUsage({ date: DAY, likes: 'many', superLikes: null, rewinds: undefined }, 'likes', 1, DAY), first);

  // A record already dated today with negative counters is repaired on the way through.
  assert.deepEqual(nextUsage({ date: DAY, likes: -5, superLikes: -1, rewinds: -2 }, 'likes', 1, DAY), first);
});

test('nextUsage takes the day it is handed, even for a record with no usable date', function () {
  // Every junk fixture above normalises to zeros, so it answers the same
  // whichever day a dateless record is filed under — which is exactly why they
  // could not see this. A dateless record *carrying counters* can tell the
  // difference: filing it under the clock's today rather than the day the
  // caller named made the same arguments answer differently tomorrow, and let
  // a retried transaction disagree with its own first attempt.
  const dateless = { likes: 5, superLikes: 2, rewinds: 1 };

  assert.deepEqual(nextUsage(dateless, 'likes', 1, DAY), { date: DAY, likes: 6, superLikes: 2, rewinds: 1 });
  assert.deepEqual(nextUsage(dateless, 'likes', 1, PRIOR), { date: PRIOR, likes: 6, superLikes: 2, rewinds: 1 });

  // A date that is present but unusable is the same case.
  assert.deepEqual(nextUsage({ date: 42, likes: 5, superLikes: 2, rewinds: 1 }, 'likes', 1, DAY),
    { date: DAY, likes: 6, superLikes: 2, rewinds: 1 });
  assert.deepEqual(nextUsage({ date: '', likes: 5, superLikes: 2, rewinds: 1 }, 'likes', 1, DAY),
    { date: DAY, likes: 6, superLikes: 2, rewinds: 1 });

  // The real clock is not a special case: today is just another argument.
  const today = util.todayKey();
  assert.deepEqual(nextUsage(dateless, 'likes', 1, today), { date: today, likes: 6, superLikes: 2, rewinds: 1 });
});

test('nextUsage clamps at zero so a negative bump cannot go under', function () {
  assert.deepEqual(nextUsage({ date: DAY, likes: 1, superLikes: 0, rewinds: 0 }, 'likes', -3, DAY),
    { date: DAY, likes: 0, superLikes: 0, rewinds: 0 });
  assert.deepEqual(nextUsage({ date: DAY, likes: 5, superLikes: 0, rewinds: 0 }, 'likes', -2, DAY),
    { date: DAY, likes: 3, superLikes: 0, rewinds: 0 });
  assert.deepEqual(nextUsage({ date: DAY, likes: 0, superLikes: 0, rewinds: 0 }, 'rewinds', -1, DAY),
    { date: DAY, likes: 0, superLikes: 0, rewinds: 0 });
});

test('nextUsage returns a new record and never edits the one it was handed', function () {
  const current = Object.freeze({ date: PRIOR, likes: 7, superLikes: 1, rewinds: 2 });
  const result = nextUsage(current, 'likes', 1, DAY);

  assert.notEqual(result, current);
  assert.deepEqual(current, { date: PRIOR, likes: 7, superLikes: 1, rewinds: 2 }, 'the input is untouched');
  // Two calls with the same arguments agree — nothing is carried between them.
  assert.deepEqual(nextUsage(current, 'likes', 1, DAY), result);
});

/* ------------------------------------------------------------------------
   2. The demo adapter, through the facade
   ------------------------------------------------------------------------ */

test('a demo bump persists the counter and touches nothing else on the doc', async function () {
  const created = await freshUser('alice', { displayName: 'Alice' });
  await tick();

  const usage = await store.bumpUsage('alice', 'superLikes');
  assert.deepEqual(usage, { date: util.todayKey(), likes: 0, superLikes: 1, rewinds: 0 });
  assert.deepEqual(storedUsage('alice'), usage, 'the returned record is the stored one');

  // A counter is not a profile edit: the rest of the document stays as it was.
  const after = await store.getUser('alice');
  assert.equal(after.updatedAt, created.updatedAt, 'a bump does not restamp updatedAt');
  assert.equal(after.displayName, 'Alice');
});

test('demo bumps fired together all count, and canSpend agrees', async function () {
  await freshUser('alice', {});

  await Promise.all([
    store.bumpUsage('alice', 'likes'),
    store.bumpUsage('alice', 'likes'),
    store.bumpUsage('alice', 'likes'),
    store.bumpUsage('alice', 'likes'),
    store.bumpUsage('alice', 'likes')
  ]);

  assert.equal((await store.getUsage('alice')).likes, 5, 'five bumps, five likes');
  assert.equal(storedUsage('alice').likes, 5);
  assert.equal((await store.canSpend('alice', 'likes')).remaining, 20);
});

test('a bump rolls yesterday over to today inside the same write', async function () {
  await freshUser('alice', {});
  const yesterday = yesterdayKey();
  await store.updateUser('alice', { usage: { date: yesterday, likes: 25, superLikes: 1, rewinds: 2 } });
  assert.equal(storedUsage('alice').date, yesterday, 'the stale day really is stored');

  const usage = await store.bumpUsage('alice', 'likes');
  assert.deepEqual(usage, { date: util.todayKey(), likes: 1, superLikes: 0, rewinds: 0 });
  assert.deepEqual(storedUsage('alice'), usage, 'the roll-over was persisted, not just reported');

  // Yesterday's exhausted budget does not follow the user into today.
  const likes = await store.canSpend('alice', 'likes');
  assert.equal(likes.allowed, true);
  assert.equal(likes.remaining, 24);
});

test('two devices a day apart spend one day\'s budget between them, and neither wipes the other', async function () {
  await freshUser('alice', {});
  // A is a phone in New York on Friday evening; B a laptop on UTC, on Saturday
  // at the same instant. A spends its whole Free day.
  await onDay(DAY, async function () {
    await store.bumpUsage('alice', 'likes', 25);
    await store.bumpUsage('alice', 'superLikes');
  });
  // B's own day is later than the record's, so it is a new day, as it should be.
  const fresh = await onDay(NEXT, async function () {
    const answer = await store.canSpendAll('alice');
    await store.bumpUsage('alice', 'likes', 25);
    await store.bumpUsage('alice', 'superLikes');
    return answer;
  });
  assert.equal(fresh.likes.remaining, 25, 'Saturday is a new day for B');

  // Back on A, still Friday. Before, this read zeroed Saturday under Friday's
  // date and handed A 25 more likes and a super like; B's next read did the same back.
  const read = await writesTo(KEYS.users, function () {
    return onDay(DAY, function () { return store.canSpendAll('alice'); });
  });
  const behind = read.value;
  assert.deepEqual([behind.likes.allowed, behind.likes.remaining, behind.superLikes.remaining], [false, 0, 0],
    'A spends against B\'s Saturday, which is spent');
  assert.deepEqual(storedUsage('alice'), { date: NEXT, likes: 25, superLikes: 1, rewinds: 0 },
    'and its read left that record as it was');
  // The deck asks this after every swipe and on every load. Writing the same
  // record back would leave it looking just as it was, so the writes are counted.
  assert.equal(read.writes, 0, 'and wrote nothing to find that out');
  const again = await onDay(NEXT, function () { return store.canSpend('alice', 'likes'); });
  assert.equal(again.allowed, false, 'so B, reloaded on the same Saturday, finds it spent too');
});

test('a bump from the device a day behind lands on the later record, dated as it is', async function () {
  await freshUser('alice', {});
  await onDay(NEXT, function () { return store.bumpUsage('alice', 'likes', 3); });

  const usage = await onDay(DAY, function () { return store.bumpUsage('alice', 'likes'); });
  assert.deepEqual(usage, { date: NEXT, likes: 4, superLikes: 0, rewinds: 0 });
  assert.deepEqual(storedUsage('alice'), usage, 'the fourth like was stored on the same record');
});

test('a clock put back across midnight spends against the day it has spent, until the day after it', async function () {
  await freshUser('alice', {});
  // 00:30 on NEXT by a clock running two hours fast, with the day spent.
  await onDay(NEXT, async function () {
    await store.bumpUsage('alice', 'likes', 25);
    await store.bumpUsage('alice', 'superLikes');
  });
  // The clock is corrected to 22:31 on DAY. Before, that was a new day, and
  // the real midnight two hours later was another.
  const corrected = await onDay(DAY, function () { return store.canSpendAll('alice'); });
  assert.deepEqual([corrected.likes.allowed, corrected.superLikes.allowed], [false, false], 'still spent after the correction');
  const midnight = await onDay(NEXT, function () { return store.canSpend('alice', 'likes'); });
  assert.equal(midnight.allowed, false, 'and still spent at the real midnight, the record\'s own day');
  const dayAfter = await onDay('2026-03-03', function () { return store.canSpend('alice', 'likes'); });
  assert.equal(dayAfter.remaining, 25, 'the day after it is a new day');
});

test('the plans page meter on the device a day behind reads the account\'s day as spent', async function () {
  // subscription.js paints exactly what getUsage answers. Round 31 measured it
  // reading "0 of 25 used" on the device behind, after 50 likes on its own day.
  await freshUser('alice', {});
  await onDay(NEXT, async function () {
    await store.bumpUsage('alice', 'likes', 25);
    await store.bumpUsage('alice', 'superLikes');
  });

  const read = await writesTo(KEYS.users, function () {
    return onDay(DAY, function () { return store.getUsage('alice'); });
  });
  const meter = read.value;
  assert.deepEqual(meter, { date: NEXT, likes: 25, superLikes: 1, rewinds: 0 });
  assert.deepEqual(storedUsage('alice'), meter, 'and reading it left the record as it was');
  // A read that wrote the record back would store exactly what was there, and
  // the line above would pass all the same: with the read's own check put back
  // to `date === today` and the bump's left as it is, every read from the day
  // behind wrote the record back, and this file still passed 19 of 19.
  assert.equal(read.writes, 0, 'and reading it wrote nothing back');
});

test('canSpendAll says which day its answers are for when asked: the later day, from the device behind', async function () {
  // The deck's limit banner counts down to the end of that day. Counted to the
  // device's own midnight, a deck put back to 22:31 with the next day's likes
  // spent said they came back in 1h 28m, and three minutes past that midnight,
  // with still none, said 23h 56m.
  await freshUser('alice', {});
  await onDay(NEXT, function () { return store.bumpUsage('alice', 'likes', 25); });

  const plain = await onDay(DAY, function () { return store.canSpendAll('alice'); });
  assert.equal('day' in plain, false, 'not asked for, not there, so the answer keeps its shape');
  const behind = await onDay(DAY, function () { return store.canSpendAll('alice', { day: true }); });
  assert.deepEqual([behind.day, behind.likes.remaining], [NEXT, 0], 'the device behind is told the later day it spends against');
  assert.deepEqual(behind.likes, plain.likes, 'beside the same budgets');
  const own = await onDay(NEXT, function () { return store.canSpendAll('alice', { day: true, learning: true }); });
  assert.equal(own.day, NEXT, 'the device on that day is told its own');
  assert.equal(typeof own.learning, 'object', 'and the day comes with the learning when both are asked for');
  const after = await onDay('2026-03-03', function () { return store.canSpendAll('alice', { day: true }); });
  assert.deepEqual([after.day, after.likes.remaining], ['2026-03-03', 25], 'the day after it is the new day the read rolled over to');
  assert.equal((await store.canSpendAll('nobody', { day: true })).day, util.todayKey(), 'no account: the device\'s own day');
});

test('canSpend says which day its answer is for when asked, as canSpendAll does', async function () {
  // The deck asks it before every like, and the answer replaces the budget
  // on screen, so the banner a refused like raises counts down to the end of
  // that day. With the day kept from the deck's last full read, a deck loaded
  // on its own day with likes left, whose next day another device of the
  // account then spent, said they came back in 1h 59m, with 1,560 minutes
  // left of that day.
  await freshUser('alice', {});
  await onDay(NEXT, async function () {
    await store.bumpUsage('alice', 'likes', 25);
    await store.bumpUsage('alice', 'superLikes');
  });

  const plain = await onDay(DAY, function () { return store.canSpend('alice', 'likes'); });
  assert.equal('day' in plain, false, 'not asked for, not there, so the answer keeps its shape');
  const read = await writesTo(KEYS.users, function () {
    return onDay(DAY, function () { return store.canSpend('alice', 'likes', { day: true }); });
  });
  const behind = read.value;
  assert.deepEqual([behind.day, behind.allowed, behind.remaining], [NEXT, false, 0],
    'the device behind is told the later day its refusal is for');
  const rest = Object.assign({}, behind);
  delete rest.day;
  assert.deepEqual(rest, plain, 'beside the same answer');
  assert.equal(read.writes, 0, 'and wrote nothing to find that out');
  const supers = await onDay(DAY, function () { return store.canSpend('alice', 'superLikes', { day: true }); });
  assert.deepEqual([supers.day, supers.allowed], [NEXT, false], 'and so is a super like\'s');
  const own = await onDay(NEXT, function () { return store.canSpend('alice', 'likes', { day: true }); });
  assert.equal(own.day, NEXT, 'the device on that day is told its own');
  const after = await onDay('2026-03-03', function () { return store.canSpend('alice', 'likes', { day: true }); });
  assert.deepEqual([after.day, after.remaining], ['2026-03-03', 25], 'the day after it is the new day the read rolled over to');
  assert.equal((await store.canSpend('nobody', 'likes', { day: true })).day, util.todayKey(), 'no account: the device\'s own day');
});

test('a record dated more than a day after the device\'s own is not spent against', async function () {
  // Not another time zone's day: a clock that ran days fast wrote it. Spending
  // against it would hold the account to it until real time caught up, so it
  // rolls over, and the roll-over is persisted.
  await freshUser('alice', {});
  await store.updateUser('alice', { usage: { date: '2026-03-03', likes: 25, superLikes: 1, rewinds: 0 } });

  const usage = await onDay(DAY, function () { return store.getUsage('alice'); });
  assert.deepEqual(usage, { date: DAY, likes: 0, superLikes: 0, rewinds: 0 });
  assert.deepEqual(storedUsage('alice'), usage);
});

test('a negative bump clamps at zero on the way to storage', async function () {
  await freshUser('alice', {});
  await store.bumpUsage('alice', 'likes', 2);

  assert.equal((await store.bumpUsage('alice', 'likes', -5)).likes, 0);
  assert.equal(storedUsage('alice').likes, 0, 'storage never holds a negative counter');
});

test('bumping an account that does not exist writes nothing', async function () {
  await freshUser('alice', {});

  // The caller still gets an honest answer for the swipe it just made; there
  // is simply no document to record it against, so none is invented.
  assert.equal((await store.bumpUsage('ghost', 'likes')).likes, 1);
  assert.equal(await store.getUser('ghost'), null);
  assert.deepEqual(Object.keys(raw(KEYS.users)), ['alice']);
});
