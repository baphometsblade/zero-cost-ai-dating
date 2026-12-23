/* ==========================================================================
   Midnight.

   A counter that resets daily has a second race hiding inside it: the reset
   itself. It used to be its own read-then-write in getUsage, which could
   overwrite a bump that had just landed — or be overwritten by one. Now the
   roll-over is decided inside the same transaction as the bump, so these
   checks seed yesterday's counters and confirm today's view is right whether
   it is reached by reading, by one bump, or by twenty at once.

   The last of them seed tomorrow's instead, as another device of the same
   account files them, and confirm that a device a day behind spends against
   that record rather than rolling it back, while one dated further ahead is
   still rolled back.
   ========================================================================== */
'use strict';

const N = 20;

function range(n) {
  return Array.from({ length: n }, function (_, i) { return i; });
}

module.exports = {
  title: 'The day roll-over happens inside the transaction',

  async run(t, k) {
    const util = k.ctx.ZC.util;
    const today = util.todayKey();
    const yesterday = util.todayKey(new Date(Date.now() - 24 * 60 * 60 * 1000));
    // Yesterday finished at the free plan's ceiling, so anything that leaks
    // across midnight is loud rather than subtle.
    const spent = { date: yesterday, likes: 25, superLikes: 1, rewinds: 3 };
    const freshWithOneLike = { date: today, likes: 1, superLikes: 0, rewinds: 0 };

    /* ---- one bump on a stale day ---------------------------------------- */

    const uid = 'rollover-bump';
    await k.admin.set('users', uid, k.h.userDoc(uid, { usage: Object.assign({}, spent) }));

    const returned = await k.store.bumpUsage(uid, 'likes');
    k.ctx.drainWarnings();
    const stored = (await k.admin.get('users', uid) || {}).usage || {};

    t.check(
      "yesterday's counters reset to zero before today's bump lands",
      k.same({ date: stored.date, likes: stored.likes, superLikes: stored.superLikes, rewinds: stored.rewinds },
        freshWithOneLike),
      k.show(stored)
    );
    t.check(
      'the caller is told the same thing that was stored',
      k.same({ date: returned.date, likes: returned.likes, superLikes: returned.superLikes, rewinds: returned.rewinds },
        freshWithOneLike),
      k.show(returned)
    );

    /* ---- the read path -------------------------------------------------- */

    // getUsage still persists the reset it reports — it is not a pure read —
    // but it now does so through the same transaction a bump takes, so it
    // cannot fight one.
    const readUid = 'rollover-read';
    await k.admin.set('users', readUid, k.h.userDoc(readUid, { usage: Object.assign({}, spent) }));

    const view = await k.store.getUsage(readUid);
    k.ctx.drainWarnings();
    const afterRead = (await k.admin.get('users', readUid) || {}).usage || {};

    t.check(
      'getUsage reports zeros for today when the stored date is stale',
      k.same({ date: view.date, likes: view.likes, superLikes: view.superLikes, rewinds: view.rewinds },
        { date: today, likes: 0, superLikes: 0, rewinds: 0 }),
      k.show(view)
    );
    t.check(
      'and persists that reset rather than leaving yesterday behind',
      afterRead.date === today && afterRead.likes === 0,
      k.show(afterRead)
    );

    /* ---- the gate the UI actually asks ----------------------------------- */

    const gateUid = 'rollover-gate';
    await k.admin.set('users', gateUid, k.h.userDoc(gateUid, { usage: Object.assign({}, spent) }));
    const gate = await k.store.canSpend(gateUid, 'likes');
    k.ctx.drainWarnings();

    t.check(
      'canSpend sees the new day, not yesterday at the limit',
      gate.allowed === true && gate.remaining === 25,
      k.show(gate)
    );

    /* ---- the roll-over under contention ---------------------------------- */

    // The case neither the old reset nor the old bump could survive: the day
    // turns over while several devices are swiping.
    const raceUid = 'rollover-race';
    await k.admin.set('users', raceUid, k.h.userDoc(raceUid, { usage: Object.assign({}, spent) }));
    await Promise.all(range(N).map(function () {
      return k.store.bumpUsage(raceUid, 'likes');
    }));
    const warned = k.ctx.drainWarnings();
    const raced = (await k.admin.get('users', raceUid) || {}).usage || {};

    t.check(
      N + ' concurrent bumps across midnight store exactly ' + N,
      k.same({ date: raced.date, likes: raced.likes, superLikes: raced.superLikes, rewinds: raced.rewinds },
        { date: today, likes: N, superLikes: 0, rewinds: 0 }),
      k.show(raced) + (warned.length ? ', ' + warned.length + ' warning(s)' : '')
    );

    /* ---- two devices of one account, a day apart -------------------------- */

    // The counter is one per account, and the day it is filed under is the
    // local day of the device that last rolled it over. A record dated the day after
    // a device's own is another device's later day, a laptop on UTC while a
    // phone in New York is still on the evening before, and the device behind
    // used to take it for yesterday's and zero it: round 31 measured the two
    // handing each other a fresh day on every deck load, 75 likes stored for a
    // Free account whose day is 25. A device here is the store asked with
    // util.todayKey answering that device's own day, which is the one thing
    // the store asks the clock. The days are counted on from `today` on the
    // calendar, not in 24-hour steps from the clock, which late on the evening
    // before clocks go forward land two days on in a zone that keeps summer time.
    const realKey = util.todayKey;
    const daysOn = function (n) {
      const parts = today.split('-').map(Number);
      return realKey(new Date(parts[0], parts[1] - 1, parts[2] + n, 12));
    };
    const tomorrow = daysOn(1);
    async function onDay(day, fn) {
      util.todayKey = function (dateLike) { return dateLike === undefined ? day : realKey(dateLike); };
      try {
        return await fn();
      } finally {
        util.todayKey = realKey;
      }
    }
    const spentAhead = { date: tomorrow, likes: 25, superLikes: 1, rewinds: 0 };
    const usageOf = async function (id) {
      const u = (await k.admin.get('users', id) || {}).usage || {};
      return { date: u.date, likes: u.likes, superLikes: u.superLikes, rewinds: u.rewinds };
    };

    // A read that wrote the record back would store what was there already, so
    // what is stored afterwards cannot show it; the store's Firestore is
    // swapped for the counting stand-in 20-spend-cost uses, which can. With
    // the read's own check put back to `date === today` and the bump's left as
    // it is, each of the three questions below cost 2 reads and a transaction's
    // write from the day behind, on every deck load and every pass, and the
    // stored record still matched.
    async function measure(fn) {
      const real = k.ctx.ZC.firebase.db;
      const tally = { reads: 0, calls: 0, writes: 0, wrote: [] };
      k.ctx.ZC.firebase.db = k.h.countingDb(real, tally);
      try {
        const value = await fn();
        return { value: value, reads: tally.reads, writes: tally.writes, wrote: tally.wrote };
      } finally {
        k.ctx.ZC.firebase.db = real;
      }
    }
    const costOf = function (name, m) {
      return name + ' ' + m.reads + ' read(s), ' + m.writes + ' write(s)' + (m.wrote.length ? ' ' + k.show(m.wrote) : '');
    };

    const behindUid = 'rollover-behind';
    await k.admin.set('users', behindUid, k.h.userDoc(behindUid, { usage: Object.assign({}, spentAhead) }));
    const meterRead = await onDay(today, function () { return measure(function () { return k.store.getUsage(behindUid); }); });
    const deckRead = await onDay(today, function () { return measure(function () { return k.store.canSpendAll(behindUid); }); });
    const gateRead = await onDay(today, function () { return measure(function () { return k.store.canSpend(behindUid, 'likes'); }); });
    const meter = meterRead.value;
    const behindGate = gateRead.value;
    k.ctx.drainWarnings();
    const behindStored = await usageOf(behindUid);

    t.check(
      'a device a day behind the stored record reads it as it stands, as the plans page meter does, and writes nothing back',
      k.same({ date: meter.date, likes: meter.likes, superLikes: meter.superLikes, rewinds: meter.rewinds }, spentAhead) &&
        deckRead.value.likes.remaining === 0 && deckRead.value.superLikes.remaining === 0 &&
        k.same(behindStored, spentAhead) &&
        [meterRead, deckRead, gateRead].every(function (m) { return m.reads === 1 && m.writes === 0; }),
      'read ' + k.show(meter) + ', stored ' + k.show(behindStored) + '; ' + costOf('getUsage', meterRead) + ', ' +
        costOf('canSpendAll', deckRead) + ' (likes ' + deckRead.value.likes.remaining + ', super likes ' +
        deckRead.value.superLikes.remaining + ' left), ' + costOf('canSpend', gateRead)
    );
    t.check(
      'and canSpend there refuses the like the account has already spent on the later day',
      behindGate.allowed === false && behindGate.remaining === 0,
      k.show(behindGate)
    );

    // Asked, canSpend also says which day its answer is for. The deck asks it
    // before every like, and the banner a refused like raises counts down to
    // the end of that day; kept from the deck's last full read instead, a deck
    // loaded on its own day with likes left, whose next day another device
    // then spent, said they came back in 1h 59m with 1,560 minutes left of it.
    const gateDay = await onDay(today, function () {
      return measure(function () { return k.store.canSpend(behindUid, 'likes', { day: true }); });
    });
    k.ctx.drainWarnings();
    t.check(
      'and asked, canSpend says the later day that refusal is for, from the same one read',
      gateDay.value.day === tomorrow && gateDay.value.allowed === false && gateDay.value.remaining === 0 &&
        gateDay.reads === 1 && gateDay.writes === 0,
      k.show(gateDay.value) + ', ' + costOf('canSpend', gateDay)
    );

    const landUid = 'rollover-behind-bump';
    await k.admin.set('users', landUid, k.h.userDoc(landUid, { usage: { date: tomorrow, likes: 3, superLikes: 0, rewinds: 0 } }));
    await onDay(today, function () { return k.store.bumpUsage(landUid, 'likes'); });
    k.ctx.drainWarnings();
    const landed = await usageOf(landUid);
    t.check(
      'a bump from the device behind lands on the later record, dated as it is',
      k.same(landed, { date: tomorrow, likes: 4, superLikes: 0, rewinds: 0 }),
      k.show(landed)
    );

    // Both devices at once. The store reads the day once per bump, before its
    // transaction, so a todayKey that answers the two days in turn makes every
    // other bump the device behind.
    const pairUid = 'rollover-two-devices';
    await k.admin.set('users', pairUid, k.h.userDoc(pairUid, { usage: { date: tomorrow, likes: 0, superLikes: 0, rewinds: 0 } }));
    let turn = 0;
    util.todayKey = function (dateLike) {
      if (dateLike !== undefined) return realKey(dateLike);
      turn += 1;
      return turn % 2 ? today : tomorrow;
    };
    try {
      await Promise.all(range(N).map(function () {
        return k.store.bumpUsage(pairUid, 'likes');
      }));
    } finally {
      util.todayKey = realKey;
    }
    const pairWarned = k.ctx.drainWarnings();
    const pair = await usageOf(pairUid);
    t.check(
      N + ' bumps at once from two devices a day apart all land on the one record',
      k.same(pair, { date: tomorrow, likes: N, superLikes: 0, rewinds: 0 }) && turn === N,
      k.show(pair) + ', ' + turn + ' days asked for' + (pairWarned.length ? ', ' + pairWarned.length + ' warning(s)' : '')
    );

    // One device whose clock ran two hours fast, spent its day just after the
    // midnight it showed, and was then put back to the evening before.
    const stepUid = 'rollover-clock-back';
    await k.admin.set('users', stepUid, k.h.userDoc(stepUid, { usage: { date: today, likes: 0, superLikes: 0, rewinds: 0 } }));
    await onDay(tomorrow, async function () {
      await k.store.bumpUsage(stepUid, 'likes', 25);
      await k.store.bumpUsage(stepUid, 'superLikes');
    });
    const corrected = await onDay(today, function () { return k.store.canSpendAll(stepUid); });
    const afterCorrection = await usageOf(stepUid);
    const atMidnight = await onDay(tomorrow, function () { return k.store.canSpend(stepUid, 'likes'); });
    const dayAfter = daysOn(2);
    const nextDay = await onDay(dayAfter, function () { return k.store.canSpend(stepUid, 'likes'); });
    k.ctx.drainWarnings();
    t.check(
      'a clock put back across midnight spends against the day it spent, at the real midnight too, until the day after it',
      corrected.likes.allowed === false && corrected.superLikes.allowed === false &&
        k.same(afterCorrection, spentAhead) && atMidnight.allowed === false && nextDay.remaining === 25,
      'put back: likes ' + corrected.likes.remaining + ', super likes ' + corrected.superLikes.remaining +
        ', stored ' + k.show(afterCorrection) + '; at midnight ' + atMidnight.remaining + ' left; the day after ' +
        nextDay.remaining + ' left'
    );

    // Further ahead than a day is not another time zone's day but a clock that
    // ran days fast. Spending against it would hold the account to it until
    // real time caught up, so it is rolled over, and the roll-over persisted.
    const farUid = 'rollover-far-ahead';
    const farAhead = daysOn(3);
    await k.admin.set('users', farUid, k.h.userDoc(farUid, { usage: { date: farAhead, likes: 25, superLikes: 1, rewinds: 0 } }));
    const farView = await onDay(today, function () { return k.store.getUsage(farUid); });
    k.ctx.drainWarnings();
    const farStored = await usageOf(farUid);
    t.check(
      'a record dated more than a day after the device\'s own is rolled over, and the roll-over stored',
      farView.likes === 0 && k.same(farStored, { date: today, likes: 0, superLikes: 0, rewinds: 0 }),
      'record dated ' + farAhead + '; read ' + k.show(farView) + ', stored ' + k.show(farStored)
    );
  }
};
