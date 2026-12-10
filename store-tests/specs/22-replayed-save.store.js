/* ==========================================================================
   A save the SDK replays cannot land over a later one.

   updateUser is a transaction, and the SDK runs a transaction's callback
   again, after a backoff of a second or so, when an attempt fails in a way it
   retries: the connection lost, or a commit refused because the document
   moved under it. The callback reads the document afresh and merges its patch
   into what it finds, so an earlier save replayed after a later one had
   committed put its own value back over the later one. Measured against the
   emulators, in Settings in firebase mode: the in-app notifications switch
   turned off with no connection and on again three seconds later, the
   connection back two seconds after that, left users/{uid} holding
   notifications off under a switch reading "In-app notifications on.", both
   saves having gone through, the second first, three runs out of three. So
   did two quick clicks with the first one's commit cut off in transit, three
   out of three, and the theme radios, dark then light, left dark stored under
   Light that way, three out of three.

   Here the lost connection is the first attempt's callback failing with
   `unavailable` once the store has built its writes. The SDK retries that as
   it retries a commit lost on the way: the attempt's writes are thrown away,
   and the callback runs again after the backoff. The replay is held until the
   later save has settled, so every run has the order that was measured rather
   than whatever order the backoff gives.
   ========================================================================== */
'use strict';

/**
 * Save `first`, lose its first attempt, save `second`, and let the SDK replay
 * `first` once `second` has settled.
 * @param {Object} k the spec context
 * @param {string} uid the account both saves are for
 * @param {Object} first the earlier save's patch
 * @param {Object} second the later save's patch
 * @returns {Promise<Object>} how often the earlier save's callback ran, the
 *   order the two settled in, what each handed back, and any refusal
 */
async function replayedAfter(k, uid, first, second) {
  const db = k.ctx.db;
  const hadOwn = Object.prototype.hasOwnProperty.call(db, 'runTransaction');
  const realRunTransaction = db.runTransaction;
  const out = { runs: 0, order: [], answers: {}, refused: [] };
  let losing = true;
  let lose;
  const lost = new Promise(function (resolve) { lose = resolve; });
  let settle;
  const laterSettled = new Promise(function (resolve) { settle = resolve; });
  // Only the earlier save's transaction is taken over: the first one the store
  // starts once this is in place. The later save's goes through untouched.
  db.runTransaction = function (update, options) {
    if (!losing) return realRunTransaction.call(this, update, options);
    losing = false;
    return realRunTransaction.call(this, async function (tx) {
      out.runs += 1;
      if (out.runs === 1) {
        await update(tx);
        lose();
        // What the SDK's own connection raises when a request does not come
        // back, and what its transaction runner retries.
        const gone = new Error('Connection failed.');
        gone.name = 'FirebaseError';
        gone.code = 'unavailable';
        throw gone;
      }
      await laterSettled;
      return update(tx);
    }, options);
  };
  const record = function (which) {
    return function (doc) {
      out.order.push(which);
      out.answers[which] = doc;
    };
  };
  const refuse = function (which) {
    return function (err) {
      out.order.push(which);
      out.refused.push(which + ': ' + (err && err.message ? err.message : String(err)));
    };
  };
  try {
    const earlier = k.store.updateUser(uid, first).then(record('first'), refuse('first'));
    await lost;
    const later = k.store.updateUser(uid, second).then(record('second'), refuse('second'));
    await later;
    settle();
    await earlier;
  } finally {
    if (hadOwn) db.runTransaction = realRunTransaction;
    else delete db.runTransaction;
  }
  return out;
}

/**
 * The preferences in a document the store handed back, or null.
 * @param {Object} [doc] a UserDoc
 * @returns {Object|null}
 */
function prefsOf(doc) {
  return doc && doc.preferences ? doc.preferences : null;
}

module.exports = {
  title: 'A save the SDK replays cannot land over a later one',

  async run(t, k) {
    /* ---- the notifications switch, off then on --------------------------- */

    const uid = 'replay-notifications';
    await k.admin.set('users', uid, k.h.userDoc(uid));

    const switched = await replayedAfter(k, uid,
      { preferences: { notifications: false } },
      { preferences: { notifications: true } });
    const stored = (await k.admin.get('users', uid)) || {};
    k.ctx.drainWarnings();

    t.check('the first save lost its commit, and the SDK replayed it after the second had settled: both went through',
      switched.runs === 2 && k.same(switched.order, ['second', 'first']) && switched.refused.length === 0,
      k.show({ runs: switched.runs, order: switched.order, refused: switched.refused }));
    t.check('users/{uid} keeps the second click, notifications on, and the replayed save hands back that document',
      !!stored.preferences && stored.preferences.notifications === true &&
        !!prefsOf(switched.answers.first) && prefsOf(switched.answers.first).notifications === true,
      'stored ' + k.show(stored.preferences && stored.preferences.notifications) +
        ', handed back by the replay ' + k.show(prefsOf(switched.answers.first) && prefsOf(switched.answers.first).notifications));

    /* ---- the theme radios, dark then light ------------------------------- */

    const themed = 'replay-theme';
    await k.admin.set('users', themed, k.h.userDoc(themed));

    const picked = await replayedAfter(k, themed,
      { preferences: { theme: 'dark' } },
      { preferences: { theme: 'light' } });
    const storedTheme = (await k.admin.get('users', themed)) || {};
    k.ctx.drainWarnings();

    t.check('and the theme: dark, replayed after light had settled, leaves light stored and handed back',
      picked.runs === 2 && k.same(picked.order, ['second', 'first']) && picked.refused.length === 0 &&
        !!storedTheme.preferences && storedTheme.preferences.theme === 'light' &&
        !!prefsOf(picked.answers.first) && prefsOf(picked.answers.first).theme === 'light',
      k.show({ runs: picked.runs, order: picked.order, refused: picked.refused,
        stored: storedTheme.preferences && storedTheme.preferences.theme,
        handedBack: prefsOf(picked.answers.first) && prefsOf(picked.answers.first).theme }));

    /* ---- what the later save does not write still lands ------------------ */

    // A theme picked and the notifications switch flipped straight after, the
    // theme's commit lost: the replay is still the only save that writes the
    // theme, so the theme has to land with it. This check passes on dabb5c1 as
    // well: it is here for a fix that leaves out more than a later save
    // writes, and with every field of a save left out once any later save
    // started, the theme stayed at system.
    const both = 'replay-both';
    await k.admin.set('users', both, k.h.userDoc(both));

    const mixed = await replayedAfter(k, both,
      { preferences: { theme: 'dark' } },
      { preferences: { notifications: false } });
    const storedBoth = (await k.admin.get('users', both)) || {};
    k.ctx.drainWarnings();

    t.check('a replay still writes what no later save writes: the theme lands beside the switch saved after it',
      mixed.runs === 2 && k.same(mixed.order, ['second', 'first']) && mixed.refused.length === 0 &&
        !!storedBoth.preferences && storedBoth.preferences.theme === 'dark' &&
        storedBoth.preferences.notifications === false,
      k.show({ runs: mixed.runs, order: mixed.order, refused: mixed.refused,
        stored: storedBoth.preferences && { theme: storedBoth.preferences.theme,
          notifications: storedBoth.preferences.notifications } }));
  }
};
