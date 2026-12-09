/* ==========================================================================
   What a deck load costs, and why it used to cost more every week.

   `listCandidates` is the most expensive read path in the app and, until this
   file, the only major one nothing counted. It walks the public `discovery`
   collection newest-active first and has to exclude everybody the viewer has
   already swiped on — and it answered that by reading the viewer's ENTIRE
   swipe history, on every deck load. Measured against this emulator before the
   change, at the deck size the app actually asks for (60) against a pool of
   300: **122 reads for a fresh account, 221 after a hundred swipes, 321 after
   two hundred**, and 127 flat at all three afterwards. Those are the numbers
   the README and `docs/ARCHITECTURE.md` quote; the checks below use a smaller
   deck and a smaller pool so their arithmetic can be written out term by term,
   so do not expect 122 to appear in this file. One read per swipe ever made,
   spent again every time somebody opens the deck, against 50,000 a day for the
   whole deployment.

   "Flat" held only for where that measurement put the history. Its swipes,
   like check 2's below, were on people outside the pool, which proves the
   history itself is no longer read and proves nothing else. A deck's swipes
   land on the people it dealt, the most recently active, which is where the
   walk starts, and each of them is read again on every load while they stay
   among the newest: once for the swipe the lookup finds, and as part of every
   page more the walk reads to get past them. Measured the same way, a deck of
   60 against 300: **127 fresh, 187 after sixty such swipes, 367 after 120,
   507 after 200**. The README said 127 whatever the history; section 10 pins
   what it does cost.

   This is the same defect `specs/09-read-cost.store.js` exists for, in the
   same file, two functions apart. `getLikesReceived` had it and was fixed;
   `listCandidates` had it and the comment above it argued it could not be —
   that the exclusion "cannot do that one id at a time". It can. Swipe ids are
   derived from the pair, so the ids are known without reading anything, and a
   key query bills the documents it returns with a floor of one: sixty people
   asked about ten at a time costs six reads when none of them are swiped.

   Ten at a time, and not thirty, because the binding limit is not Firestore's.
   The swipes read rule is evaluated once per value in an `in` list and
   `firestore.rules` allows 1000 expressions per request; measured with the real
   ruleset, 20 is allowed and 25 is `permission-denied`, in the same place
   whether none, half or all of the documents exist.
   `rules-tests/specs/08-budget.rules.js` pins that, so a rule that grows more
   expensive fails there rather than in somebody's deck.

   What is checked here, in the order somebody would doubt it:

     1. The deck is still right — self, blocks and swipes all excluded, limit
        honoured. A cost check alone passes against a function returning
        nothing, so the correctness checks come first and the cost checks carry
        a floor.
     2. The bill does not grow with the history behind it, where the walk no
        longer reaches. This is the check the file exists for, and it is a
        scaling property rather than a number because a number ages into a lie.
     3. The lookups are batched — sixty people cost six reads, not sixty.
     4. Only the room the deck has left is asked about.
     5. Somebody the mutual filters exclude is never asked about at all, which
        is what the filter reordering buys.
     6. When the batched query is refused, the deck still loads — and still
        excludes, which is a separate thing and needs its own swipes to prove.
        An SDK with no `FieldPath.documentId` takes the same fallback and now
        says so as well; it used to be the one way in that said nothing.
   7-9. The exclusion through the fallback, and the deck and its fallback
        under the real rules, paging past people already swiped on.
    10. The history where it does land costs, and exactly this much: a read
        for each swipe the walk finds ahead of the deck, a page for every page
        of them, and nothing once those people are behind it.
    11. The deck's places go to people in reach. Distance was left to the
        engine, which drops a hard fail without putting anybody in its place,
        so a page of newer people out of reach used to be the whole deck.
    12. A deck too sparse to fill reads on, and asks about the people in
        reach on each page as it reads it, ten at a time: a page holding more
        than ten of them costs more than one lookup.
   ========================================================================== */
'use strict';

/** How many candidates to ask for. Smaller than the app's 60, to keep the arithmetic legible. */
const LIMIT = 20;

/**
 * The page size the store derives from that limit: `min(200, max(60, limit*2))`.
 * Repeated rather than imported because the store does not export it — and a
 * check whose expected numbers came from the same expression as the code would
 * agree with it however wrong both were.
 */
const PAGE = 60;

/** The store's `in` batch size, likewise repeated on purpose. */
const BATCH = 10;

module.exports = {
  title: 'A deck load pays for what it walks past, not for the history behind it',

  async run(t, k) {
    const me = 'deck-me';

    /** Run one call with the store's Firestore swapped for a counting stand-in. */
    async function measure(fn) {
      const real = k.ctx.ZC.firebase.db;
      const tally = { reads: 0, calls: 0 };
      k.ctx.ZC.firebase.db = k.h.countingDb(real, tally);
      try {
        const value = await fn();
        return { value: value, reads: tally.reads, calls: tally.calls };
      } finally {
        k.ctx.ZC.firebase.db = real;
      }
    }

    function deck(options) {
      return measure(function () { return k.store.listCandidates(me, options || { limit: LIMIT }); });
    }

    function uidsOf(list) {
      return (list || []).map(function (u) { return u.uid; }).sort();
    }

    await k.admin.set('users', me, k.h.userDoc(me));

    /* ---- a population, all of it eligible ----------------------------- */

    const pool = [];
    const seeded = [];
    for (let i = 0; i < PAGE; i += 1) {
      const them = 'deck-p-' + String(i).padStart(3, '0');
      pool.push(them);
      seeded.push({
        id: them,
        data: k.h.discoveryDoc(them, {
          // Ascending, so the newest-active page is a known slice of the pool.
          lastActiveAt: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()
        })
      });
    }
    await k.admin.setMany('discovery', seeded);

    /* ---- 1. the deck is right before it is cheap ----------------------- */

    const first = await deck();
    k.ctx.drainWarnings();

    t.check('a fresh account gets a full deck',
      first.value.length === LIMIT, first.value.length + ' of ' + LIMIT);

    t.check('and it is the most recently active people, newest first',
      first.value[0] && first.value[0].uid === pool[pool.length - 1] &&
        first.value.every(function (u) { return u.uid !== me; }),
      'top of the deck is ' + (first.value[0] || {}).uid + ', newest seeded is ' + pool[pool.length - 1]);

    /* ---- 2. the bill, and that it does not grow ------------------------ */

    // A history of swipes on people who are NOT in the pool. That is the whole
    // point: the deck it produces is identical, so anything the second
    // measurement costs above the first is the history and nothing else. It is
    // also not where a deck's history goes; section 10 measures that.
    async function addHistory(from, count) {
      const swipes = [];
      for (let i = from; i < from + count; i += 1) {
        const them = 'deck-gone-' + String(i).padStart(4, '0');
        swipes.push({
          id: me + '_' + them,
          data: { from: me, to: them, action: 'pass', createdAt: '2026-01-01T00:00:00.000Z' }
        });
      }
      await k.admin.setMany('swipes', swipes);
    }

    await addHistory(0, 50);
    const short = await deck();
    k.ctx.drainWarnings();

    await addHistory(50, 150);
    const long = await deck();
    k.ctx.drainWarnings();

    t.check('the same deck comes back whatever the history behind it',
      k.same(uidsOf(short.value), uidsOf(long.value)) && long.value.length === LIMIT,
      long.value.length + ' candidates, identical to the run at 50 swipes');

    // The check this file exists for. Not "under N reads" — a number ages into a
    // lie the first time somebody adds a field. Four times the history, the same
    // bill. The floor is not padding: equality between two measurements is
    // satisfied by two measurements of nothing, and reading the whole history
    // was ALSO stable at a fixed history, so without the floor a version that
    // still read it would pass whenever the two runs happened to match.
    t.check('and costs exactly what it cost before, with four times the history',
      short.reads === long.reads && long.reads >= LIMIT,
      short.reads + ' reads at 50 swipes, ' + long.reads + ' at 200 — reading the history ' +
      'itself would have made those 71 and 221');

    /* ---- 3. the lookups are batched ------------------------------------ */

    // Every term named, so a change to any of them is legible rather than a
    // number that moved: one `users/{me}`, one page of the discovery walk, and
    // the swipe lookups for the people the deck actually takes.
    const expected = 1 + PAGE + Math.ceil(LIMIT / BATCH);
    t.check('a deck load is the account, one page, and ' + Math.ceil(LIMIT / BATCH) +
      ' batched swipe lookups',
      long.reads === expected,
      long.reads + ' read(s): 1 for users/' + me + ', ' + PAGE + ' for the page, and ' +
      Math.ceil(LIMIT / BATCH) + ' for ' + LIMIT + ' people asked about ' + BATCH +
      ' at a time. One read each would make it ' + (1 + PAGE + LIMIT));

    /* ---- 4. and only for the room the deck has left -------------------- */

    const half = await deck({ limit: BATCH });
    k.ctx.drainWarnings();

    t.check('asking for ' + BATCH + ' asks about ' + BATCH + ', not about the whole page',
      half.value.length === BATCH && half.reads === 1 + PAGE + 1,
      half.reads + ' read(s) for a deck of ' + half.value.length + ' — one batch, not the ' +
      Math.ceil(PAGE / BATCH) + ' the page would need');

    /* ---- 5. people the filters exclude are never asked about ----------- */

    // Most of the pool re-seeded well outside the viewer's age preferences, so
    // the mutual pre-filter drops them. If the swipe lookup ran before that
    // filter — which is the order this code used to have, because the lookup was
    // free once the whole history was in hand — it would ask about them too.
    //
    // They are re-stamped as the NEWEST people in the pool, and that detail is
    // the whole check. A first pass put them at the oldest end, where the deck
    // fills from the eligible people ahead of them and never reaches them
    // whichever order the filters run in: the check passed against a build with
    // the lookup deliberately moved in front of the filter, which is to say it
    // was measuring nothing. Newest-first is the only arrangement where the
    // wrong order actually costs something.
    const ineligible = pool.slice(0, PAGE - LIMIT);
    await k.admin.setMany('discovery', ineligible.map(function (them, i) {
      return {
        id: them,
        data: k.h.discoveryDoc(them, {
          lastActiveAt: new Date(Date.UTC(2026, 1, 1) + i * 60000).toISOString(),
          profile: Object.assign(k.h.discoveryDoc(them).profile, { age: 71 })
        })
      };
    }));

    const filtered = await deck();
    k.ctx.drainWarnings();

    t.check('the deck skips everybody outside the viewer\'s age range',
      filtered.value.length === LIMIT &&
        filtered.value.every(function (u) { return ineligible.indexOf(u.uid) === -1; }),
      filtered.value.length + ' candidate(s), none of the ' + ineligible.length + ' ineligible');

    t.check('and never spends a read asking whether it had swiped on them',
      filtered.reads === expected,
      filtered.reads + ' read(s), the same as when the whole page was eligible. Asking first ' +
      'and filtering after would make it ' + (1 + PAGE + Math.ceil(PAGE / BATCH)));

    /* ---- 6. and the deck loads even when the batch query is refused ---- */

    const real = k.ctx.ZC.firebase.db;
    const tally = { reads: 0, calls: 0 };
    let refused = 0;
    // A Firestore whose `swipes` collection refuses the batched form. This is
    // the shape of the rules budget running out — the failure the batch size
    // was chosen to stay clear of, injected so the fallback is executed rather
    // than assumed.
    const refusing = new Proxy(k.h.countingDb(real, tally), {
      get: function (obj, prop) {
        const value = obj[prop];
        if (prop !== 'collection') return value;
        return function (name) {
          const col = value.apply(obj, arguments);
          if (name !== 'swipes') return col;
          return new Proxy(col, {
            get: function (c, p) {
              if (p !== 'where') return c[p];
              return function () {
                refused += 1;
                throw new Error('rules expression budget exceeded');
              };
            }
          });
        };
      }
    });

    let fallback;
    k.ctx.ZC.firebase.db = refusing;
    try {
      fallback = await k.store.listCandidates(me, { limit: LIMIT });
    } finally {
      k.ctx.ZC.firebase.db = real;
    }
    const warned = k.ctx.drainWarnings();

    t.check('a refused batch query still produces the deck, one read per person',
      refused > 0 && fallback.length === LIMIT && tally.reads === 1 + PAGE + LIMIT,
      refused + ' refusal(s), ' + fallback.length + ' candidate(s), ' + tally.reads +
      ' read(s) — dearer than ' + expected + ', still bounded by the people considered ' +
      'rather than by the history');

    t.check('and it says so, rather than failing quietly into a cheaper wrong answer',
      warned.some(function (w) { return /Batched swipe lookup unavailable/.test(w); }),
      k.show(warned.slice(0, 2)));

    /* ---- 6b. and when the SDK cannot ask by key at all ----------------- */

    // The other way into the same fallback, and the one that said nothing.
    // The batched query names its field with `FieldPath.documentId()`, and an
    // SDK without it went straight to one read per person with no warning, so
    // the dearest degradation of the dearest read path was also the one nobody
    // could see. The compat SDK the pages load does carry it — context.js
    // installs the real namespace, and check 3's count is the batched one — so
    // it is taken away here for one call rather than trusted to stay.
    const FieldPath = globalThis.firebase.firestore.FieldPath;
    const documentId = FieldPath.documentId;
    const bare = { reads: 0, calls: 0 };
    let unkeyed = [];
    FieldPath.documentId = undefined;
    k.ctx.ZC.firebase.db = k.h.countingDb(real, bare);
    try {
      unkeyed = await k.store.listCandidates(me, { limit: LIMIT });
    } finally {
      FieldPath.documentId = documentId;
      k.ctx.ZC.firebase.db = real;
    }
    const bareWarned = k.ctx.drainWarnings();

    t.check('an SDK with no FieldPath.documentId still produces the deck, one read per person',
      unkeyed.length === LIMIT && bare.reads === 1 + PAGE + LIMIT,
      unkeyed.length + ' candidate(s), ' + bare.reads + ' read(s) — the same bill as a refused ' +
      'batch, against ' + expected + ' when the key query runs');

    t.check('and that degradation says so too, naming what is missing',
      bareWarned.some(function (w) {
        return /Batched swipe lookup unavailable/.test(w) && /FieldPath\.documentId/.test(w);
      }),
      bareWarned.length ? k.show(bareWarned.slice(0, 2)) : 'no warning at all, for ' +
        (bare.reads - expected) + ' extra read(s) on every deck load');

    /* ---- 7. and the exclusion still works through the fallback --------- */

    const taken = fallback.map(function (u) { return u.uid; }).slice(0, 5);
    await k.admin.setMany('swipes', taken.map(function (them) {
      return {
        id: me + '_' + them,
        data: { from: me, to: them, action: 'like', createdAt: '2026-01-02T00:00:00.000Z' }
      };
    }));

    // The fallback again, now that there is something for it to find. The check
    // above proves it produces a deck and what that costs; it could not prove it
    // excludes anybody, because at that point nothing in the pool had been
    // swiped and an exclusion step that found nothing looks identical to one
    // that does not work. This is the path that only runs when something has
    // already gone wrong, so "it returns the right number of cards" is not
    // enough to know about it.
    let excluded;
    k.ctx.ZC.firebase.db = refusing;
    try {
      excluded = await k.store.listCandidates(me, { limit: LIMIT });
    } finally {
      k.ctx.ZC.firebase.db = real;
    }
    k.ctx.drainWarnings();

    t.check('and one read at a time still excludes the people it finds',
      taken.every(function (them) {
        return excluded.map(function (u) { return u.uid; }).indexOf(them) === -1;
      }) && excluded.length === LIMIT - taken.length,
      excluded.length + ' candidate(s) through the fallback, none of them the ' +
      taken.length + ' just swiped on');

    const after = await deck();
    k.ctx.drainWarnings();

    // Exactly five short, not "still full": the step above left the pool with
    // precisely LIMIT eligible people in it, so the deck shrinking by the five
    // that were swiped is the strongest form of this check available — a deck
    // that still came back full would mean the exclusion had not happened.
    t.check('somebody already swiped on does not come back in the next deck',
      taken.every(function (them) { return uidsOf(after.value).indexOf(them) === -1; }) &&
        after.value.length === LIMIT - taken.length,
      'swiped ' + k.show(taken) + ', and none of them are in the ' + after.value.length +
      ' returned — ' + LIMIT + ' eligible people less the ' + taken.length + ' just answered');

    // Both extra terms named. Four of the five are the lookups: the batch that
    // holds all five swiped people now bills five instead of its empty floor of
    // one. The fifth is the walk asking for a second page, which it does because
    // the deck could not be filled — an empty result still bills one read, and
    // that is the cost of a deck the population cannot fill rather than a cost
    // of the change.
    const emptyPage = 1;
    t.check('and the extra reads are the swipes it found, plus the page it went looking on',
      after.reads === expected + (taken.length - 1) + emptyPage,
      after.reads + ' read(s) against ' + expected + ' when nothing was swiped: the batch ' +
      'carrying all ' + taken.length + ' now bills ' + taken.length + ' rather than its floor ' +
      'of 1, and one more for the empty second page the unfilled deck asked for');

    /* ---- 8. the deck the real rules allow, fallback included ----------- */

    // Everything above runs on this suite's open rules. firestore.rules now lets a
    // paused projection — "Show me in other people's decks" turned off — be read
    // only by the accounts that know the person, and the rules are not a filter: a
    // query that could return one is refused whole. The deck's indexed query names
    // `discoverable == true` and is allowed. Its fallback, for a project whose
    // composite index is missing, used to name nothing at all, in two tiers, and
    // under these rules both would only ever be refused: the deck would fail
    // exactly when it was meant to degrade. Both paths, as a signed-in account,
    // against the real ruleset.
    const viewer = 'deck-real-me';
    const shown = ['deck-real-a', 'deck-real-b', 'deck-real-c'];
    const paused = 'deck-real-paused';
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = c.firestore();
      await k.fs.setDoc(k.fs.doc(db, 'users', viewer), k.h.userDoc(viewer));
      for (const uid of shown) await k.fs.setDoc(k.fs.doc(db, 'discovery', uid), k.h.discoveryDoc(uid));
      await k.fs.setDoc(k.fs.doc(db, 'discovery', paused), k.h.discoveryDoc(paused, {
        preferences: Object.assign({}, k.h.discoveryDoc(paused).preferences, { discoverable: false })
      }));
    });
    // The indexed query refused the way a missing index refuses it, so the
    // fallback is executed rather than assumed: every attempt, or from the
    // `from`-th attempt on, for a walk that loses the index part-way.
    let indexAttempts = 0;
    let indexRefusals = 0;
    function withoutIndex(db, from) {
      indexAttempts = 0;
      return new Proxy(db, {
        get: function (obj, prop) {
          const value = obj[prop];
          if (prop !== 'collection') return typeof value === 'function' ? value.bind(obj) : value;
          return function (name) {
            const col = obj.collection.apply(obj, arguments);
            if (name !== 'discovery') return col;
            return new Proxy(col, {
              get: function (c, p) {
                const member = c[p];
                if (p !== 'where') return typeof member === 'function' ? member.bind(c) : member;
                return function (field) {
                  if (field === 'profileComplete' && (indexAttempts += 1) >= (from || 1)) {
                    indexRefusals += 1;
                    const err = new Error('The query requires an index.');
                    err.code = 'failed-precondition';
                    throw err;
                  }
                  return member.apply(c, arguments);
                };
              }
            });
          };
        }
      });
    }
    const rejected = function (err) { return { rejected: (err && err.code) || String(err) }; };
    let indexed = null;
    let degraded = null;
    try {
      const signedIn = k.rulesEnv.authenticatedContext(viewer).firestore();
      k.ctx.ZC.firebase.db = signedIn;
      indexed = await k.store.listCandidates(viewer, { limit: LIMIT }).catch(rejected);
      k.ctx.ZC.firebase.db = withoutIndex(signedIn);
      degraded = await k.store.listCandidates(viewer, { limit: LIMIT }).catch(rejected);
    } finally {
      k.ctx.ZC.firebase.db = real;
    }
    k.ctx.drainWarnings();

    t.check('under the real rules, the deck loads and leaves out the person who paused',
      Array.isArray(indexed) && k.same(uidsOf(indexed), shown.slice().sort()),
      Array.isArray(indexed) ? k.show(uidsOf(indexed)) : k.show(indexed));

    t.check('and so does its fallback when the composite index is missing',
      indexRefusals > 0 && Array.isArray(degraded) && k.same(uidsOf(degraded), shown.slice().sort()),
      indexRefusals + ' indexed attempt(s) refused; ' +
        (Array.isArray(degraded) ? k.show(uidsOf(degraded)) : k.show(degraded)));

    /* ---- 9. the fallback walks the collection, as the indexed deck does - */

    // The fallback above is given one page, and a deck asks for sixty profiles a
    // page and drops everybody already swiped on. So an account that has swiped
    // through the first sixty in the fallback's order needs the page after them,
    // as it does in the indexed walk; a fallback that read only one page handed
    // it an empty deck while unswiped people were a page further on.
    //
    // Seventy more, all newer than the three above and in the reverse of their id
    // order, so the two walks meet them in different orders: newest first, the
    // index sees deck-page-069 first; by document, the fallback sees deck-page-000.
    const walk = [];
    for (let i = 0; i < 70; i += 1) walk.push('deck-page-' + String(i).padStart(3, '0'));
    const pager = 'deck-page-me';
    const switcher = 'deck-switch-me';
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = c.firestore();
      const batch = k.fs.writeBatch(db);
      batch.set(k.fs.doc(db, 'users', pager), k.h.userDoc(pager));
      batch.set(k.fs.doc(db, 'users', switcher), k.h.userDoc(switcher));
      walk.forEach(function (uid, i) {
        batch.set(k.fs.doc(db, 'discovery', uid), k.h.discoveryDoc(uid, {
          lastActiveAt: new Date(Date.UTC(2026, 1, 1) + i * 60000).toISOString()
        }));
        // The pager has passed on the fallback's whole first page, 000 to 059.
        if (i < PAGE) batch.set(k.fs.doc(db, 'swipes', pager + '_' + uid), k.h.swipeDoc(pager, uid, 'pass'));
        // The switcher has passed on 010 to 064. The index's first page, newest
        // first, is 069 down to 010, so it leaves the switcher five.
        if (i >= 10 && i < 65) {
          batch.set(k.fs.doc(db, 'swipes', switcher + '_' + uid), k.h.swipeDoc(switcher, uid, 'pass'));
        }
      });
      await batch.commit();
    });

    let paged = null;
    let switched = null;
    let switchedAfter = 0;
    try {
      k.ctx.ZC.firebase.db = withoutIndex(k.rulesEnv.authenticatedContext(pager).firestore());
      paged = await k.store.listCandidates(pager, { limit: LIMIT }).catch(rejected);
      // The index answers the first page and is gone for the second.
      k.ctx.ZC.firebase.db = withoutIndex(k.rulesEnv.authenticatedContext(switcher).firestore(), 2);
      switched = await k.store.listCandidates(switcher, { limit: LIMIT }).catch(rejected);
      switchedAfter = indexAttempts;
    } finally {
      k.ctx.ZC.firebase.db = real;
    }
    k.ctx.drainWarnings();

    const listed = function (list) {
      return Array.isArray(list) ? list.length + ': ' + k.show(uidsOf(list)) : k.show(list);
    };

    t.check('and the fallback pages past a page of people already swiped on',
      Array.isArray(paged) && k.same(uidsOf(paged), walk.slice(PAGE).concat(shown).sort()),
      listed(paged));

    // The index's five, the ten its first page never reached, and the three at the
    // end: each once. Restarting by document is what reaches the ten — a cursor
    // from the index's order would place the fallback after deck-page-010 and skip
    // them — and remembering what the index already showed is what keeps its five
    // from coming round again.
    t.check('and a walk that loses the index part-way finishes in the fallback, missing and repeating nobody',
      switchedAfter >= 2 && Array.isArray(switched)
        && k.same(uidsOf(switched), walk.slice(0, 10).concat(walk.slice(65), shown).sort()),
      switchedAfter + ' indexed attempt(s); ' + listed(switched));

    /* ---- 10. the history where it does land ---------------------------- */

    // Check 2's history is on people outside the pool, which is what lets it
    // prove the history itself is no longer read; it is not where a deck's
    // history goes. Somebody's swipes land on the people their decks dealt, the
    // most recently active, and that is where the walk starts. Each of them is
    // asked about again on every load while they stay among the newest, and
    // the key query bills the swipe it finds; once they fill a page, that page
    // is read again on every load as well. The README said this bill was flat
    // at 127 whatever the history. At the app's deck of sixty against three
    // hundred it is 127 fresh, then 187, 367 and 507 after sixty, 120 and 200
    // such swipes; here, the same thing in this file's numbers.
    //
    // A collection of its own, two pages of people and nothing else, so every
    // read is a term in the arithmetic. Nothing above uses this project again.
    await k.env.clearFirestore();
    const regular = 'deck-regular';
    const recent = [];
    for (let i = 0; i < 2 * PAGE; i += 1) recent.push('deck-recent-' + String(i).padStart(3, '0'));
    await k.admin.set('users', regular, k.h.userDoc(regular));
    await k.admin.setMany('discovery', recent.map(function (them, i) {
      return {
        id: them,
        data: k.h.discoveryDoc(them, { lastActiveAt: new Date(Date.UTC(2026, 2, 1) + i * 60000).toISOString() })
      };
    }));
    const newest = recent.slice().reverse();
    const dealt = function (list) { return list.map(function (u) { return u.uid; }); };

    // A deck load, then a pass on every card it dealt, as the deck records them,
    // until a page of the newest has been swiped; then one load more.
    const rounds = PAGE / LIMIT;
    const loads = [];
    for (let round = 0; round <= rounds; round += 1) {
      const load = await measure(function () { return k.store.listCandidates(regular, { limit: LIMIT }); });
      k.ctx.drainWarnings();
      loads.push(load);
      if (round === rounds) break;
      await k.admin.setMany('swipes', load.value.map(function (u) {
        return { id: regular + '_' + u.uid, data: k.h.swipeDoc(regular, u.uid, 'pass') };
      }));
    }

    t.check('each deck after one swiped through is the next ' + LIMIT + ' most recently active, none of them seen',
      loads.every(function (load, round) {
        return k.same(dealt(load.value), newest.slice(round * LIMIT, (round + 1) * LIMIT));
      }),
      loads.map(function (load) { return load.value.length + ' from ' + (load.value[0] || {}).uid; }).join(', '));

    const early = loads.slice(0, rounds);
    t.check('each swipe still among the newest costs a read on every load, for the lookup that finds it',
      early.every(function (load, round) { return load.reads === expected + round * LIMIT; }),
      early.map(function (load) { return load.reads; }).join(', ') + ' read(s) after ' +
      early.map(function (load, round) { return round * LIMIT; }).join(', ') + ' swipes: ' + expected +
      ', and one more for each swipe the lookups find');

    t.check('and once they fill a page, the page as well: two reads for each of the ' + PAGE,
      loads[rounds].reads === expected + PAGE + PAGE,
      loads[rounds].reads + ' read(s) after ' + PAGE + ' swipes: ' + expected + ', ' + PAGE +
      ' for the swipes the lookups find, and ' + PAGE + ' for the page the walk reads to get past them');

    // The same history with those people gone quiet: re-stamped as the oldest
    // in the collection, and nothing else changed. The walk now meets the people
    // nobody has swiped on first, and the swipes sit where check 2's do.
    await k.admin.setMany('discovery', newest.slice(0, PAGE).map(function (them, i) {
      return {
        id: them,
        data: k.h.discoveryDoc(them, { lastActiveAt: new Date(Date.UTC(2025, 0, 1) + i * 60000).toISOString() })
      };
    }));
    const quiet = await measure(function () { return k.store.listCandidates(regular, { limit: LIMIT }); });
    k.ctx.drainWarnings();

    t.check('and the same ' + PAGE + ' swipes cost nothing once those people are no longer among the newest',
      quiet.reads === expected && k.same(dealt(quiet.value), newest.slice(PAGE, PAGE + LIMIT)),
      quiet.reads + ' read(s), what a fresh account pays, for a deck starting at ' + (quiet.value[0] || {}).uid);

    /* ---- 11. the deck's places go to people in reach ------------------- */

    // The walk stops at LIMIT, and it counted everybody the mutual gender/age
    // filter let through, wherever they were. Distance was the engine's, and the
    // engine drops a hard fail without putting anybody in its place, so a viewer
    // whose limit ruled out the newest people got a deck made of them, and then
    // nothing. Measured at the app's sixty under the real rules: a viewer in
    // Portland with a 50 km limit, sixty eligible people in New York active more
    // recently than five in Portland, and an empty deck that said "You have seen
    // every profile that fits your filters" with the five on the page the walk
    // had just read. "Check again" dealt the same sixty.
    //
    // Here, twice LIMIT in New York, newest, and five in Portland. And two more
    // for the engine's rule rather than this file's: one 25 km out whose own
    // limit is 10 km, whom the engine drops because the tighter limit counts,
    // and one with no location, whom distance never rules out.
    await k.env.clearFirestore();
    const local = 'deck-local';
    const newYork = { label: 'New York, NY', lat: 40.71, lng: -74.01 };
    const away = [];
    for (let i = 0; i < 2 * LIMIT; i += 1) away.push('deck-away-' + String(i).padStart(2, '0'));
    const around = [0, 1, 2, 3, 4].map(function (i) { return 'deck-around-' + i; });
    const strict = 'deck-strict';
    const unplaced = 'deck-unplaced';
    function placedAt(uid, minute, profile, preferences) {
      const base = k.h.discoveryDoc(uid);
      return {
        id: uid,
        data: k.h.discoveryDoc(uid, {
          lastActiveAt: new Date(Date.UTC(2026, 3, 1) + minute * 60000).toISOString(),
          profile: Object.assign({}, base.profile, profile),
          preferences: Object.assign({}, base.preferences, preferences)
        })
      };
    }
    await k.admin.set('users', local, k.h.userDoc(local, {
      preferences: Object.assign({}, k.h.userDoc(local).preferences, { maxDistanceKm: 50 })
    }));
    await k.admin.setMany('discovery', away.map(function (uid, i) {
      return placedAt(uid, 100 + i, { location: newYork });
    }).concat(around.map(function (uid, i) {
      return placedAt(uid, i);
    }), [
      placedAt(strict, 10, { location: { label: 'Hillsboro, OR', lat: 45.52, lng: -123.0 } }, { maxDistanceKm: 10 }),
      placedAt(unplaced, 11, { location: null })
    ]));

    const localDoc = await k.store.getUser(local);
    const reach = await measure(function () { return k.store.listCandidates(local, { limit: LIMIT }); });
    k.ctx.drainWarnings();
    const inReach = around.concat([unplaced]);

    t.check('a page of newer people out of reach does not take the deck\'s places from the people in it',
      k.same(uidsOf(reach.value), inReach.slice().sort()),
      k.show(uidsOf(reach.value)));

    // What dashboard.js does with the answer.
    const engine = k.ctx.ZC.matching;
    const ranked = engine.rankCandidates(localDoc, reach.value, {
      corpus: engine.buildCorpus(reach.value.concat([localDoc])),
      now: new Date().toISOString()
    });
    t.check('and the engine keeps everybody the walk hands it, so the deck is not the empty one',
      reach.value.length > 0 && ranked.length === reach.value.length,
      ranked.length + ' of the ' + reach.value.length + ' handed over reach the deck');

    const onPage = away.length + around.length + 2;
    t.check('and nobody out of reach is asked about',
      reach.reads === 1 + onPage + Math.ceil(inReach.length / BATCH),
      reach.reads + ' read(s) in ' + reach.calls + ' get(s), where users/' + local + ', the one page of ' +
      onPage + ' and ' + Math.ceil(inReach.length / BATCH) + ' lookup(s) for the ' + inReach.length +
      ' in reach are ' + (1 + onPage + Math.ceil(inReach.length / BATCH)) + ' in ' +
      (2 + Math.ceil(inReach.length / BATCH)) + '. Handing the places to the newest made it ' +
      (1 + onPage + Math.ceil(LIMIT / BATCH)) + ', asking about ' + LIMIT + ' people the engine then dropped');

    /* ---- 12. what a deck too sparse to fill pays ----------------------- */

    // With fewer people in reach than the deck has places, the walk reads on,
    // to the end of the collection or, at the app's sixty, to its scan cap, and
    // asks about the people each page holds in reach as it reads that page, ten
    // at a time. The README said such a load costs the cap "plus a lookup for
    // each page that held anyone in reach". That holds while no page holds more
    // than ten: twenty in reach through 2,000 people, sixteen of them on
    // thirteen of the pages the walk reads, cost 1,574. At the app's sixty,
    // sixteen, twenty-five and fifty-nine in reach, all on the walk's first
    // page, cost 1,563, 1,564 and 1,567, where that gave 1,562 each time, and
    // fifteen on the first page with three on the second cost 1,564.
    //
    // Here, two pages, everybody on them in New York but eleven on the first,
    // of PAGE, and three on the second and last, of fifty. Eleven because it is
    // the fewest that are more than ten: asked about eleven or more at a time,
    // they would cost one lookup, while check 3's twenty people cost two for
    // any batch from ten to nineteen. With the batch at eleven, this is the one
    // check in the store suite that fails.
    await k.env.clearFirestore();
    const sparse = 'deck-sparse';
    await k.admin.set('users', sparse, k.h.userDoc(sparse, {
      preferences: Object.assign({}, k.h.userDoc(sparse).preferences, { maxDistanceKm: 50 })
    }));
    const lastPage = 50;
    const firstNear = [];
    for (let i = 0; i < 11; i += 1) firstNear.push(5 * i);
    const lastNear = [PAGE + 10, PAGE + 25, PAGE + 40];
    const thinNear = [];
    const thinDocs = [];
    // Rank 0 is the newest, so the walk's first page is ranks 0 to PAGE - 1.
    for (let rank = 0; rank < PAGE + lastPage; rank += 1) {
      const uid = 'deck-sparse-' + String(rank).padStart(3, '0');
      const near = firstNear.indexOf(rank) !== -1 || lastNear.indexOf(rank) !== -1;
      if (near) thinNear.push(uid);
      thinDocs.push(placedAt(uid, 1000 - rank, near ? {} : { location: newYork }));
    }
    await k.admin.setMany('discovery', thinDocs);

    const thin = await measure(function () { return k.store.listCandidates(sparse, { limit: LIMIT }); });
    k.ctx.drainWarnings();
    const thinLookups = Math.ceil(firstNear.length / BATCH) + Math.ceil(lastNear.length / BATCH);
    const thinExpected = 1 + PAGE + lastPage + thinLookups;
    t.check('a deck too sparse to fill deals everybody in reach on the pages it reads, for a lookup per ten of them, or part of ten, on each page',
      k.same(uidsOf(thin.value), thinNear.slice().sort()) && thin.reads === thinExpected,
      thin.value.length + ' of the ' + thinNear.length + ' in reach dealt; ' + thin.reads + ' read(s) in ' + thin.calls +
      ' get(s), where users/' + sparse + ', the pages of ' + PAGE + ' and ' + lastPage + ', and ' + thinLookups +
      ' lookups for the ' + firstNear.length + ' and the ' + lastNear.length + ' in reach on them are ' + thinExpected +
      ' in ' + (3 + thinLookups) + '. A lookup for each page that held anyone would make it ' +
      (1 + PAGE + lastPage + 2) + ', and so would one for every ten in reach over the whole walk');
  }
};
