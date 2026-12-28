/* ==========================================================================
   A conversation keeps working, and outlives everything except an unmatch.

   All four properties here are about the Firebase adapter alone. The demo
   adapter holds every message in one array in one tab, so it has none of the
   first three problems and none could be found by a demo-mode test — which is
   the shape of divergence this repository has been bitten by before. Nor the
   fourth, for a different reason: it looks for the swipe before deleting it,
   and no rules stand between it and localStorage to refuse the delete.

   1. The live stream used to ask for the 500 *oldest* messages
      (`orderBy('createdAt','asc').limit(500)`). Below the window that is
      indistinguishable from correct. At the window it fills with the beginning
      of the conversation and never moves again: every later message is written,
      stored, counted as unread by the other side, and never delivered. The chat
      stops updating, with no error, permanently. `getMessages` twenty lines
      above already took the newest end and reversed it — the two functions
      disagreed about which end of a conversation matters.

   2. A rewind used to delete the match, and the conversation inside it.
      dashboard.js refuses to rewind across a match — "you two already have a
      conversation" — but it decides that from `entry.matched`, stamped when
      the swipe was saved and never revisited. It is true only for the swipe
      that completed the pair. Like somebody who has not liked you back and it
      is false and stays false; when they like you back a minute later the
      match is real, messages can already be in it, and the stale flag still
      says there is nothing there. The refusal now happens in the store, in a
      transaction, against the database — because the reciprocal like arriving
      after the swipe was recorded is precisely the case the caller cannot see.

   3. What may legitimately remove a match is `unmatch`, and it has to take the
      messages with it. The app finds a conversation only through its match, so
      messages left under a deleted match are out of its reach — real message
      content left in the project, still billable — and until round 31 the
      message rules proved membership through the parent as well, so nothing
      could even authorise deleting them. Nothing had ever run `unmatch`
      against a real Firestore.

   4. Rewinding a swipe that is already gone is a no-op, as it is in demo
      mode. The delete rule dereferenced `resource`, which is null for a
      missing document, so the second of two rewinds was refused — and only the
      real ruleset could show it, so that part runs against the real ruleset.

   And an unmatch has to stay ended (section 6, under the real rules too; the
   demo adapter is held to the same in tests/data-store.test.js). It used to
   leave both likes under the deleted match, so a stale deck tab of either
   person's, a note on another device, or the other person at the console
   wrote the conversation back. And it takes the messages or nothing (section
   8): with no connection for its read of the conversation, it took the cache's
   empty answer and deleted the match over them. And nothing of a conversation
   is left that its two people cannot reach (sections 9 and 10): a reply that
   landed while an unmatch was deleting the match, and a match deleted directly
   by one of them, left messages under the deleted match that neither of them
   could read or delete. And an unmatch stands once its match is deleted
   (section 11): with no connection for its look after that delete, it
   rejected over a conversation that had ended. And an unmatch the other
   person's unmatch beats to the delete still ends the conversation (section
   12): of two people ending one conversation at once, the slower was refused
   the delete of a match already gone and rejected, and "Block and unmatch"
   saved no block. And an unmatch takes a long conversation oldest first
   (section 13): taken in id order, it emptied the middle of each open
   window, and the server filled it again with messages the page had never
   drawn, which matches.js announced as new.

   The window in (1) is deliberately exceeded here rather than assumed. A test
   that seeds ten messages passes against both the broken and the fixed
   listener.
   ========================================================================== */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * Past BOTH the current window (LIVE_MESSAGE_WINDOW, 200) and the 500 the
 * listener used to ask for.
 *
 * 230 was the first number here, and it was not enough: it exceeds today's
 * window, so the spec passed and the fix looked proven — but restoring the
 * original `orderBy('asc').limit(500)` left it passing too, because 230
 * messages fit inside 500 and the freeze cannot show itself below the limit.
 * A regression test that does not fail on the code as it actually shipped is
 * not a regression test. Seeding past the old limit as well is what makes the
 * mutation red.
 */
const OVER_WINDOW = 520;

module.exports = {
  title: 'A conversation stays live, survives a rewind, and dies with an unmatch',

  async run(t, k) {
    const a = 'convo-a';
    const b = 'convo-b';
    const matchId = [a, b].sort().join('_');

    await k.admin.set('users', a, k.h.userDoc(a));
    await k.admin.set('users', b, k.h.userDoc(b));
    await k.admin.set('matches', matchId, {
      matchId: matchId, users: [a, b].sort(), createdAt: '2026-01-01T00:00:00.000Z'
    });

    /* ---- 1. the live stream follows the newest end -------------------- */

    // Timestamps are lexicographically ordered ISO strings, so message N is
    // strictly newer than message N-1 however the emulator sorts ties.
    const messages = [];
    for (let i = 0; i < OVER_WINDOW; i += 1) {
      const stamp = '2026-01-01T00:00:00.' + String(i).padStart(4, '0') + 'Z';
      messages.push({ id: 'm' + String(i).padStart(4, '0'), data: { from: i % 2 ? b : a, text: 'message ' + i, createdAt: stamp } });
    }
    await k.admin.setMany('matches/' + matchId + '/messages', messages);
    t.check('the conversation is longer than the live window', messages.length > 200, String(messages.length));

    const delivered = await new Promise(function (resolve) {
      let stop = null;
      let timer = null;
      let settled = false;
      const done = function (value) {
        if (settled) return;
        settled = true;
        if (typeof stop === 'function') stop();
        // Cleared on the happy path too: a pending timer keeps the event loop
        // alive, so leaving it would stall every passing run for the full
        // fifteen seconds after the work was already done.
        if (timer !== null) clearTimeout(timer);
        resolve(value);
      };
      stop = k.store.listenMessages(matchId, function (list) { done(list); });
      // A listener that never fires must fail as a timeout with a name, not
      // hang the suite until the runner is killed.
      timer = setTimeout(function () { done(null); }, 15000);
    });
    k.ctx.drainWarnings();

    t.check('the live listener delivered something at all', Array.isArray(delivered),
      delivered === null ? 'timed out after 15s' : typeof delivered);

    if (Array.isArray(delivered)) {
      const last = messages[messages.length - 1].data.text;
      const first = messages[0].data.text;
      const texts = delivered.map(function (m) { return m.text; });

      // The check that fails on the old code: the newest message must be in
      // view. Ordering ascending with a limit put the window at the other end.
      t.check('the newest message is in the live window',
        texts.indexOf(last) !== -1,
        'last delivered: ' + k.show(texts[texts.length - 1]) + ' of ' + texts.length);

      t.check('the oldest message has fallen out of the window, as a window implies',
        texts.indexOf(first) === -1, 'window holds ' + texts.length + ' of ' + messages.length);

      // Reversed back to reading order: the UI appends in array order, so a
      // newest-first array would render the conversation upside down.
      const ascending = delivered.every(function (m, i) {
        return i === 0 || String(delivered[i - 1].createdAt) <= String(m.createdAt);
      });
      t.check('the window is handed over oldest-first, the order a chat log reads in',
        ascending, k.show(texts.slice(0, 2).concat(['…']).concat(texts.slice(-1))));
    }

    /* ---- 2. a rewind cannot take a match down -------------------------- */

    // The swipe that made the match, so undoSwipe has something to undo. The
    // rewind is asked for by `a`, who at swipe time had no match: this is the
    // reciprocal-like-arrived-later case, the one the dashboard's own flag
    // cannot see, and the one that used to delete everything below.
    await k.admin.set('swipes', a + '_' + b, {
      from: a, to: b, action: 'like', createdAt: '2026-01-01T00:00:00.000Z'
    });

    const rewind = await k.store.undoSwipe(a, b);
    k.ctx.drainWarnings();
    t.check('the rewind is refused, and says why',
      !!rewind && rewind.ok === false && rewind.reason === 'matched', k.show(rewind));

    t.check('the swipe it would have deleted is still there',
      (await k.admin.get('swipes', a + '_' + b)) !== null, 'swipes/' + a + '_' + b);

    t.check('the match is still there', (await k.admin.get('matches', matchId)) !== null,
      'matches/' + matchId);

    // The half that matters to the other person: not one word of the
    // conversation may go because somebody pressed rewind on their own swipe.
    const stillThere = await k.admin.list('matches/' + matchId + '/messages');
    t.check('and every message in it survived',
      stillThere.length === messages.length, stillThere.length + ' of ' + messages.length);

    /* ---- 3. unmatching does take the conversation with it -------------- */

    const ended = await k.store.unmatch(matchId, a);
    k.ctx.drainWarnings();
    t.check('the unmatch reports that it removed the match',
      !!ended && ended.removed === true, k.show(ended));

    t.check('the match document is gone', (await k.admin.get('matches', matchId)) === null,
      'matches/' + matchId);

    const leftBehind = await k.admin.list('matches/' + matchId + '/messages');
    // The whole point. These documents would be unreachable by the app once
    // their parent was deleted, and unreachable is not the same as gone: still
    // in the project, still billable, and nothing in the app looks under a
    // match that has gone but account deletion. All 520 have to go, which is
    // more than one batch.
    t.check('no message survived the match it belonged to',
      leftBehind.length === 0,
      leftBehind.length + ' orphaned message(s), e.g. ' + k.show((leftBehind[0] || {}).data));

    /* ---- 4. a second rewind of the same swipe is a no-op --------------- */

    // Against the REAL ruleset, signed in as the swiper, because the open rules the
    // rest of this suite runs on could not see this. undoSwipe deletes without
    // reading the swipe first, and firestore.rules dereferenced `resource` on a
    // swipe delete — null for a document that is already gone — so asking twice
    // (a second tab on the same deck, or a retry) came back permission-denied in
    // Firebase mode, where the demo adapter answers `{ ok: true }` and
    // tests/data-store.test.js pins that as the contract. The shipped function is
    // pointed at that project for these two calls only.
    const from = 'conv-rewinder';
    const to = 'conv-rewound';
    const swipeId = from + '_' + to;
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      await k.fs.setDoc(k.fs.doc(c.firestore(), 'swipes', swipeId),
        { id: swipeId, from: from, to: to, action: 'like', createdAt: '2026-01-01T00:00:00.000Z' });
    });
    const openDb = k.ctx.ZC.firebase.db;
    const answer = function (err) { return { rejected: (err && err.code) || String(err) }; };
    let first = null;
    let second = null;
    try {
      k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(from).firestore();
      first = await k.store.undoSwipe(from, to).catch(answer);
      second = await k.store.undoSwipe(from, to).catch(answer);
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    let gone = false;
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      gone = !(await k.fs.getDoc(k.fs.doc(c.firestore(), 'swipes', swipeId))).exists();
    });

    t.check('under the real rules, a rewind removes the swipe',
      !!first && first.ok === true && gone, k.show(first) + (gone ? '' : ', and the swipe is still there'));

    t.check('and asking again once it is gone answers ok, as the demo adapter does, rather than being refused',
      !!second && second.ok === true, k.show(second));

    /* ---- 5. a match who pauses keeps their face in the conversation ---- */

    // settings.html says of "Show me in other people's decks": "Turn this off to
    // disappear from discovery. Your existing matches and conversations stay
    // exactly where they are." firestore.rules now hides a paused projection from
    // everybody who does not already know the person, so this is the read that
    // promise rests on: the list and the open conversation draw the other side
    // from `discovery/{uid}`, and a refusal there is a nameless placeholder.
    const viewer = 'conv-real-viewer';
    const pausedMatch = 'conv-real-paused';
    const pausedPair = [viewer, pausedMatch].sort().join('_');
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = c.firestore();
      await k.fs.setDoc(k.fs.doc(db, 'discovery', pausedMatch), k.h.discoveryDoc(pausedMatch, {
        preferences: Object.assign({}, k.h.discoveryDoc(pausedMatch).preferences, { discoverable: false })
      }));
      await k.fs.setDoc(k.fs.doc(db, 'matches', pausedPair), k.h.matchDoc(viewer, pausedMatch));
    });
    let listed = null;
    let opened = null;
    try {
      k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(viewer).firestore();
      listed = await k.store.getMatches(viewer).catch(answer);
      opened = await k.store.getMatch(pausedPair, viewer).catch(answer);
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const named = 'Test ' + pausedMatch;

    t.check('under the real rules, the conversation list still names a match who paused',
      Array.isArray(listed) && listed.length === 1 && listed[0].other.displayName === named,
      Array.isArray(listed) ? k.show(listed.map(function (m) { return m.other.displayName; })) : k.show(listed));

    t.check('and so does the open conversation',
      !!opened && !!opened.other && opened.other.displayName === named,
      k.show(opened && opened.other ? opened.other.displayName : opened));

    /* ---- 6. and an unmatch stays ended ---------------------------------- */

    // `unmatch` used to delete the match and leave both likes under it, and a
    // mutual pair with no match document is what three things here write one
    // for: a deck tab of either person's that still shows the card, on any key,
    // because the like on record is the decision that stands; a pending-match
    // note on a device the unmatch did not run on; and the other person writing
    // the document themselves, which the create rule allows on the proof that
    // the caller was liked. Each is tried, signed in, under the real rules,
    // after a real unmatch, and anything one lets through is removed again so
    // the next starts from the ended state.
    const ender = 'conv-ender';
    const leftUid = 'conv-left';
    const endedPair = k.h.pairId(ender, leftUid);
    const KEY = k.ctx.ZC.store.KEYS.pendingMatch;
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = c.firestore();
      await k.fs.setDoc(k.fs.doc(db, 'users', ender), k.h.userDoc(ender));
      await k.fs.setDoc(k.fs.doc(db, 'users', leftUid), k.h.userDoc(leftUid));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', ender + '_' + leftUid), k.h.swipeDoc(ender, leftUid, 'like'));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', leftUid + '_' + ender), k.h.swipeDoc(leftUid, ender, 'like'));
      await k.fs.setDoc(k.fs.doc(db, 'matches', endedPair), k.h.matchDoc(ender, leftUid));
      await k.fs.setDoc(k.fs.doc(db, 'matches', endedPair, 'messages', 'm1'), k.h.messageDoc(leftUid));
    });
    const signedIn = function (uid) { return k.rulesEnv.authenticatedContext(uid).firestore(); };
    const stored = async function (path) {
      let data = null;
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const snap = await k.fs.getDoc(k.fs.doc(c.firestore(), path));
        data = snap.exists() ? snap.data() : null;
      });
      return data;
    };
    const comeBack = async function () {
      const back = (await stored('matches/' + endedPair)) !== null;
      if (back) {
        await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
          await k.fs.deleteDoc(k.fs.doc(c.firestore(), 'matches', endedPair));
        });
      }
      return back;
    };
    const owe = function (fromUid, toUid) {
      const map = {};
      map[fromUid] = {};
      map[fromUid][toUid] = { at: new Date().toISOString(), last: null };
      globalThis.localStorage.setItem(KEY, JSON.stringify(map));
    };
    const tried = {};
    try {
      k.ctx.ZC.firebase.db = signedIn(ender);
      tried.unmatch = await k.store.unmatch(endedPair, ender).catch(answer);
      tried.unmatchLeft = await stored('matches/' + endedPair);
      k.ctx.ZC.firebase.db = signedIn(leftUid);
      tried.theirTab = await k.store.recordSwipe(leftUid, ender, 'pass').catch(answer);
      tried.theirTabBack = await comeBack();
      tried.console = await k.fs.setDoc(k.fs.doc(signedIn(leftUid), 'matches', endedPair),
        k.h.matchDoc(ender, leftUid)).then(function () { return 'written'; }, function (err) { return err.code; });
      tried.consoleBack = await comeBack();
      owe(leftUid, ender);
      tried.theirNote = await k.store.reconcileMatches(leftUid).catch(answer);
      tried.theirNoteBack = await comeBack();
      k.ctx.ZC.firebase.db = signedIn(ender);
      tried.myTab = await k.store.recordSwipe(ender, leftUid, 'like').catch(answer);
      tried.myTabBack = await comeBack();
      owe(ender, leftUid);
      tried.myNote = await k.store.reconcileMatches(ender).catch(answer);
      tried.myNoteBack = await comeBack();
    } finally {
      k.ctx.ZC.firebase.db = openDb;
      globalThis.localStorage.removeItem(KEY);
    }
    k.ctx.drainWarnings();

    t.check('under the real rules, an unmatch removes the match',
      !!tried.unmatch && tried.unmatch.removed === true && tried.unmatchLeft === null,
      k.show(tried.unmatch) + (tried.unmatchLeft === null ? '' : ', and the match is still there'));

    t.check('and a stale deck tab of the other person\'s does not bring it back, on a pass or any key',
      !!tried.theirTab && tried.theirTab.matched === false && !tried.theirTabBack,
      k.show(tried.theirTab) + (tried.theirTabBack ? ', and the match document was written again' : ''));

    t.check('nor can the other person write the match document again themselves',
      tried.console === 'permission-denied' && !tried.consoleBack, k.show(tried.console));

    t.check('nor does a check still owed on another device, on either side',
      !!tried.theirNote && !tried.theirNote.rejected && !tried.theirNoteBack &&
        !!tried.myNote && !tried.myNote.rejected && !tried.myNoteBack,
      k.show({ theirs: tried.theirNote, reopened: tried.theirNoteBack, mine: tried.myNote, reopenedMine: tried.myNoteBack }));

    t.check('nor a stale deck tab of the person who ended it, which finds their pass on record',
      !!tried.myTab && tried.myTab.matched === false && tried.myTab.existing === true &&
        tried.myTab.action === 'pass' && !tried.myTabBack,
      k.show(tried.myTab) + (tried.myTabBack ? ', and the match document was written again' : ''));

    const enderSwipe = await stored('swipes/' + ender + '_' + leftUid);
    const leftSwipe = await stored('swipes/' + leftUid + '_' + ender);
    t.check('because the unmatch recorded the ender\'s pass in place of their like, and left the other like alone',
      !!enderSwipe && enderSwipe.action === 'pass' && !!leftSwipe && leftSwipe.action === 'like',
      k.show({ ender: enderSwipe && enderSwipe.action, other: leftSwipe && leftSwipe.action }));

    /* ---- 7. an unmatch cut short does not undo itself ----------------- */

    // The ender's like used to become a pass as a delete and then a create,
    // two writes. A page closed, or a connection lost, between them left no
    // swipe under a live match, and the ender's next page load was told the
    // person they were still matched with was a candidate again, and a waiting
    // liker; liking that card then played "It's a match!" for a conversation
    // that already existed. It is one write now: the rules let the author turn
    // their own swipe into a pass. Every write after the unmatch's first is
    // held here for good, as a write queued in a page that closes before it is
    // sent, and the ender's next load reads on a database of its own.
    const cutE = 'conv-cut-e';
    const cutO = 'conv-cut-o';
    const cutPair = k.h.pairId(cutE, cutO);
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = c.firestore();
      await k.fs.setDoc(k.fs.doc(db, 'users', cutE), k.h.userDoc(cutE));
      await k.fs.setDoc(k.fs.doc(db, 'users', cutO), k.h.userDoc(cutO));
      await k.fs.setDoc(k.fs.doc(db, 'discovery', cutE), k.h.discoveryDoc(cutE));
      await k.fs.setDoc(k.fs.doc(db, 'discovery', cutO), k.h.discoveryDoc(cutO));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', cutE + '_' + cutO), k.h.swipeDoc(cutE, cutO, 'like'));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', cutO + '_' + cutE), k.h.swipeDoc(cutO, cutE, 'like'));
      await k.fs.setDoc(k.fs.doc(db, 'matches', cutPair), k.h.matchDoc(cutE, cutO));
      await k.fs.setDoc(k.fs.doc(db, 'matches', cutPair, 'messages', 'm1'), k.h.messageDoc(cutO));
    });
    const cutWrites = [];
    let firstSettled = null;
    const settledFirst = new Promise(function (resolve) { firstSettled = resolve; });
    // The first write goes through; every later one is held, never sent.
    const throughFirst = function (what, write) {
      cutWrites.push(what);
      if (cutWrites.length > 1) return new Promise(function () {});
      return write().then(function (value) { firstSettled(); return value; },
        function (err) { firstSettled(); throw err; });
    };
    const cutRef = function (ref) {
      return new Proxy(ref, {
        get: function (target, prop) {
          const value = target[prop];
          if (typeof value !== 'function') return value;
          if (prop === 'set' || prop === 'update' || prop === 'delete') {
            return function () {
              const args = arguments;
              return throughFirst(target.path + ':' + prop, function () { return value.apply(target, args); });
            };
          }
          if (prop === 'collection') return function () { return cutCollection(value.apply(target, arguments)); };
          return value.bind(target);
        }
      });
    };
    const cutCollection = function (coll) {
      return new Proxy(coll, {
        get: function (target, prop) {
          const value = target[prop];
          if (typeof value !== 'function') return value;
          if (prop === 'doc') return function () { return cutRef(value.apply(target, arguments)); };
          return value.bind(target);
        }
      });
    };
    const cutDb = function (real) {
      return new Proxy(real, {
        get: function (target, prop) {
          const value = target[prop];
          if (typeof value !== 'function') return value;
          if (prop === 'collection') return function () { return cutCollection(value.apply(target, arguments)); };
          if (prop === 'batch') {
            return function () {
              const batch = value.apply(target, arguments);
              const commit = batch.commit.bind(batch);
              batch.commit = function () { return throughFirst('batch:commit', commit); };
              return batch;
            };
          }
          return value.bind(target);
        }
      });
    };
    const cut = {};
    try {
      k.ctx.ZC.firebase.db = cutDb(signedIn(cutE));
      k.store.unmatch(cutPair, cutE).catch(function () {});
      await Promise.race([settledFirst, new Promise(function (resolve) { setTimeout(resolve, 5000).unref(); })]);
      k.ctx.ZC.firebase.db = signedIn(cutE);
      const uidsOf = function (list) {
        return Array.isArray(list) ? list.map(function (one) { return one.uid; }) : list;
      };
      cut.deck = uidsOf(await k.store.listCandidates(cutE, { limit: 60 }).catch(answer));
      cut.likedYou = uidsOf(await k.store.getLikesReceived(cutE).catch(answer));
      cut.likedYouCount = await k.store.countLikesReceived(cutE).catch(answer);
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const cutSwipe = await stored('swipes/' + cutE + '_' + cutO);
    t.check('an unmatch cut off after its first write keeps the person out of the ender\'s deck and likes, with the pass on record',
      cutWrites.length >= 1 && /^swipes\//.test(cutWrites[0]) &&
        Array.isArray(cut.deck) && cut.deck.indexOf(cutO) === -1 &&
        Array.isArray(cut.likedYou) && cut.likedYou.indexOf(cutO) === -1 && cut.likedYouCount === 0 &&
        !!cutSwipe && cutSwipe.action === 'pass',
      k.show({ writes: cutWrites, deck: cut.deck, likedYou: cut.likedYou, count: cut.likedYouCount,
        swipe: cutSwipe && cutSwipe.action }));

    /* ---- 8. an unmatch whose read of the conversation is not answered -- */

    // Before it deletes the match, unmatch reads the conversation's messages
    // to delete them first (deleteMatchMessages), and with no connection that
    // query does not fail: it answers from the cache, which holds none of the
    // messages of a conversation the page never read. The match was then
    // deleted over its messages, which the rules leave unreadable and
    // undeletable once it is gone. Measured in a browser against the
    // emulators, with the connection taken away for that read alone: unmatch
    // resolved { ok: true, removed: true }, the match gone and its message
    // left, and run again online it answered removed: false with the message
    // still there. The read now refuses an answer from the cache (fromServer),
    // as account deletion's reads do, which 07-deletion cuts one at a time the
    // same way: the SDK's own switch, for this read alone, given back the
    // moment it has answered. Run as the ender, under the real rules.
    const unreadE = 'conv-unread-e';
    const unreadO = 'conv-unread-o';
    const unreadPair = k.h.pairId(unreadE, unreadO);
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = c.firestore();
      await k.fs.setDoc(k.fs.doc(db, 'users', unreadE), k.h.userDoc(unreadE));
      await k.fs.setDoc(k.fs.doc(db, 'users', unreadO), k.h.userDoc(unreadO));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', unreadE + '_' + unreadO), k.h.swipeDoc(unreadE, unreadO, 'like'));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', unreadO + '_' + unreadE), k.h.swipeDoc(unreadO, unreadE, 'like'));
      await k.fs.setDoc(k.fs.doc(db, 'matches', unreadPair), k.h.matchDoc(unreadE, unreadO));
      await k.fs.setDoc(k.fs.doc(db, 'matches', unreadPair, 'messages', 'm1'), k.h.messageDoc(unreadO));
    });
    const unreadLeft = async function () {
      let messages = 0;
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        messages = (await k.fs.getDocs(k.fs.collection(c.firestore(), 'matches/' + unreadPair + '/messages'))).size;
      });
      const swipe = await stored('swipes/' + unreadE + '_' + unreadO);
      return { match: (await stored('matches/' + unreadPair)) !== null, messages: messages, swipe: swipe && swipe.action };
    };
    const ending = signedIn(unreadE);
    const unmatchAs = function () {
      return k.store.unmatch(unreadPair, unreadE).catch(function (err) {
        return { rejected: (err && err.code) || String(err), said: String((err && err.message) || '') };
      });
    };
    // The match itself is a document's get(), and the pass a write; the one
    // query unmatch makes is the conversation's, the compat SDK's Query.get.
    const queryProto = Object.getPrototypeOf(ending.collection('swipes').limit(1));
    const realGet = queryProto.get;
    let queries = 0;
    queryProto.get = function () {
      const query = this;
      const args = arguments;
      queries += 1;
      if (queries !== 1) return realGet.apply(query, args);
      return ending.disableNetwork()
        .then(function () { return realGet.apply(query, args); })
        .finally(function () { return ending.enableNetwork(); });
    };
    const unread = {};
    try {
      k.ctx.ZC.firebase.db = ending;
      unread.outcome = await unmatchAs();
    } finally {
      queryProto.get = realGet;
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    unread.kept = await unreadLeft();
    // And again, with the connection there, as the person would.
    try {
      k.ctx.ZC.firebase.db = ending;
      unread.again = await unmatchAs();
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    unread.after = await unreadLeft();

    t.check('an unmatch whose read of the conversation the server does not answer fails there, its match and message still there, with the pass on record',
      queries >= 1 && !!unread.outcome && unread.outcome.rejected === 'unavailable' &&
        unread.outcome.said.indexOf('This conversation') === 0 &&
        unread.kept.match && unread.kept.messages === 1 && unread.kept.swipe === 'pass',
      'unmatch ' + k.show(unread.outcome && unread.outcome.rejected ? unread.outcome.rejected : unread.outcome) +
        '; left ' + k.show(unread.kept));

    t.check('and run again with the connection there, it removes the match and the message',
      !!unread.again && unread.again.ok === true && unread.again.removed === true &&
        !unread.after.match && unread.after.messages === 0,
      'unmatch ' + k.show(unread.again) + '; left ' + k.show(unread.after));

    /* ---- 9. a reply that lands while the conversation is being ended -- */

    // unmatch reads the conversation, deletes what it found, and then deletes
    // the match, and the rules take a message for as long as the match is
    // there. A reply stored after that read and before the delete was left
    // under the deleted match, where the message rules, which proved
    // membership through the match, let nobody read or delete it again.
    // Measured with the shipped store under these rules, with the other
    // person's sendMessage started 13 to 27 ms into an unmatch: 14 replies in
    // 42 were left, and sendMessage resolved for each of them, which the page
    // says as "Message sent." Each pair here is a pair of mutual likes with a
    // match and one message, from the person who replies.
    const seedMatched = async function (a, b) {
      const pair = k.h.pairId(a, b);
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const db = c.firestore();
        await k.fs.setDoc(k.fs.doc(db, 'users', a), k.h.userDoc(a));
        await k.fs.setDoc(k.fs.doc(db, 'users', b), k.h.userDoc(b));
        await k.fs.setDoc(k.fs.doc(db, 'swipes', a + '_' + b), k.h.swipeDoc(a, b, 'like'));
        await k.fs.setDoc(k.fs.doc(db, 'swipes', b + '_' + a), k.h.swipeDoc(b, a, 'like'));
        await k.fs.setDoc(k.fs.doc(db, 'matches', pair), k.h.matchDoc(a, b));
        await k.fs.setDoc(k.fs.doc(db, 'matches', pair, 'messages', 'm1'), k.h.messageDoc(b, 'see you then'));
      });
      return pair;
    };
    const leftUnder = async function (pair) {
      let out = [];
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const snap = await k.fs.getDocs(k.fs.collection(c.firestore(), 'matches', pair, 'messages'));
        out = snap.docs.map(function (doc) { return doc.data().from + ': ' + doc.data().text; });
      });
      return out;
    };
    // A signed-in client, unchanged but for one call on one document: the
    // first `op` made on `path` runs `first`, and waits for it, before it is
    // made.
    const holdOnce = function (client, path, op, first) {
      let fired = false;
      const onRef = function (ref) {
        if (ref.path !== path) return ref;
        return new Proxy(ref, {
          get: function (target, prop) {
            const value = target[prop];
            if (typeof value !== 'function') return value;
            if (prop !== op || fired) return value.bind(target);
            return function () {
              const args = arguments;
              fired = true;
              return Promise.resolve(first()).then(function () { return value.apply(target, args); });
            };
          }
        });
      };
      return new Proxy(client, {
        get: function (target, prop) {
          const value = target[prop];
          if (typeof value !== 'function') return value;
          if (prop !== 'collection') return value.bind(target);
          return function () {
            const col = value.apply(target, arguments);
            return new Proxy(col, {
              get: function (c, p) {
                const v = c[p];
                if (typeof v !== 'function') return v;
                if (p !== 'doc') return v.bind(c);
                return function () { return onRef(v.apply(c, arguments)); };
              }
            });
          };
        }
      });
    };

    // The reply is sent at exactly that point, through the shipped
    // sendMessage as the other person on a client of their own, by holding
    // the ender's delete of the match until the reply is stored. The ender's
    // Firestore is otherwise its own, unchanged.
    const raceEnder = 'conv-race-ender';
    const raceReplier = 'conv-race-replier';
    const racePair = await seedMatched(raceEnder, raceReplier);
    const REPLY = 'wait, one more thing';
    let reply = null;
    const enderHeld = holdOnce(signedIn(raceEnder), 'matches/' + racePair, 'delete', async function () {
      k.ctx.ZC.firebase.db = signedIn(raceReplier);
      try {
        reply = await k.store.sendMessage(racePair, raceReplier, REPLY).catch(answer);
      } finally {
        k.ctx.ZC.firebase.db = enderHeld;
      }
    });
    let raceEnded = null;
    try {
      k.ctx.ZC.firebase.db = enderHeld;
      raceEnded = await k.store.unmatch(racePair, raceEnder).catch(answer);
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const raceLeft = await leftUnder(racePair);
    const raceMatch = await stored('matches/' + racePair);

    t.check('a reply stored after an unmatch has read the conversation and before it deletes the match is not left under it',
      !!reply && !!reply.id && !!raceEnded && raceEnded.removed === true && raceMatch === null && raceLeft.length === 0,
      'reply ' + (reply && reply.id ? 'stored' : k.show(reply)) + '; unmatch ' + k.show(raceEnded) +
        '; match ' + (raceMatch === null ? 'gone' : 'still there') + '; left ' + k.show(raceLeft));

    // And from the sender's side. sendMessage stores the message and then
    // reads the match to move its preview, and a match gone by then used to
    // leave the message there and resolve all the same. The match goes at
    // that point here, deleted directly by the other person's own client
    // with nothing looked at after it, so whatever becomes of the reply is
    // the sender's doing.
    const takeEnder = 'conv-take-ender';
    const takeReplier = 'conv-take-replier';
    const takePair = await seedMatched(takeEnder, takeReplier);
    const TAKEN = 'are you still there?';
    const replierHeld = holdOnce(signedIn(takeReplier), 'matches/' + takePair, 'get', function () {
      return signedIn(takeEnder).collection('matches').doc(takePair).delete();
    });
    let taken = null;
    try {
      k.ctx.ZC.firebase.db = replierHeld;
      taken = await k.store.sendMessage(takePair, takeReplier, TAKEN).catch(function (err) {
        return { rejected: (err && err.code) || '', said: String((err && err.message) || '') };
      });
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const takeLeft = await leftUnder(takePair);
    const takeMatch = await stored('matches/' + takePair);

    t.check('and a reply whose match goes after it is stored and before its sender reads the match is taken back, and the send refused',
      !!taken && taken.said === 'That conversation no longer exists.' && takeMatch === null &&
        takeLeft.every(function (line) { return line.indexOf(TAKEN) === -1; }),
      'send ' + (taken && taken.id ? 'resolved' : k.show(taken)) + '; match ' + (takeMatch === null ? 'gone' : 'still there') +
        '; left ' + k.show(takeLeft));

    /* ---- 10. a match deleted directly leaves its conversation to both -- */

    // Either person may delete the match document from their own client,
    // whatever is under it: it is the write unmatch makes, and the rules
    // cannot tell one that followed a purge from one that did not. Every
    // message rule proved membership through that document, so the delete
    // took the conversation from both of them: measured in round 31 with the
    // shipped store under these rules, the author could neither read nor
    // delete their own message once the other person had deleted the match.
    // The rules prove it from the match id now. Run as each of them.
    const keptDeleter = 'conv-kept-deleter';
    const keptAuthor = 'conv-kept-author';
    const keptPair = await seedMatched(keptDeleter, keptAuthor);
    const KEPT = 'my number is 555-0100, call me after nine';
    const kept = {};
    try {
      k.ctx.ZC.firebase.db = signedIn(keptAuthor);
      kept.sent = await k.store.sendMessage(keptPair, keptAuthor, KEPT).catch(answer);
      kept.deleted = await signedIn(keptDeleter).collection('matches').doc(keptPair).delete()
        .then(function () { return 'deleted'; }, function (err) { return err.code; });
      kept.author = await k.store.getMessages(keptPair).catch(answer);
      k.ctx.ZC.firebase.db = signedIn(keptDeleter);
      kept.deleter = await k.store.getMessages(keptPair).catch(answer);
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const textsOf = function (list) {
      return Array.isArray(list) ? list.map(function (one) { return one.text; }) : list;
    };

    t.check('a match one of them deletes directly leaves the conversation readable by both, through the shipped getMessages',
      !!kept.sent && !!kept.sent.id && kept.deleted === 'deleted' &&
        Array.isArray(kept.author) && textsOf(kept.author).indexOf(KEPT) !== -1 &&
        Array.isArray(kept.deleter) && textsOf(kept.deleter).indexOf(KEPT) !== -1,
      k.show({ deleted: kept.deleted, author: textsOf(kept.author), deleter: textsOf(kept.deleter) }));

    /* ---- 11. an unmatch whose look after the delete is not answered ---- */

    // The look an unmatch makes once it has deleted the match (section 9)
    // used to fail it as the look before does (section 8), with the match
    // already gone. Measured with the shipped store under these rules in
    // round 31, with a reply stored between the first look and the delete
    // and the connection taken away for the one query after it: unmatch
    // rejected with `unavailable`, and asked again it answered removed: false
    // without looking, the reply still there. In a page, matches.js said
    // "That did not go through. Please try again." over a conversation that
    // had ended, and saved no block for "Block and unmatch" (measured in a
    // page of its own against the emulators; e2e/specs/10-firebase runs that
    // page, but its "Block and unmatch" only as the other person's end lands,
    // never with this look cut). The end stands now, whatever that look
    // answers, and an end asked for again looks once more. The reply lands as
    // in section 9, and the cut is made as in section 8, on the ender's client
    // alone: its first query is the look before the delete, and its second the
    // look after.
    const afterEnder = 'conv-after-ender';
    const afterReplier = 'conv-after-replier';
    const afterPair = await seedMatched(afterEnder, afterReplier);
    const AFTER_REPLY = 'one more thing before you go';
    const afterClient = signedIn(afterEnder);
    let afterReply = null;
    const afterHeld = holdOnce(afterClient, 'matches/' + afterPair, 'delete', async function () {
      k.ctx.ZC.firebase.db = signedIn(afterReplier);
      try {
        afterReply = await k.store.sendMessage(afterPair, afterReplier, AFTER_REPLY).catch(answer);
      } finally {
        k.ctx.ZC.firebase.db = afterHeld;
      }
    });
    const afterProto = Object.getPrototypeOf(afterClient.collection('swipes').limit(1));
    const afterGet = afterProto.get;
    let afterQueries = 0;
    let afterCuts = 0;
    afterProto.get = function () {
      const query = this;
      const args = arguments;
      if (query.firestore !== afterClient) return afterGet.apply(query, args);
      afterQueries += 1;
      if (afterQueries !== 2) return afterGet.apply(query, args);
      afterCuts += 1;
      return afterClient.disableNetwork()
        .then(function () { return afterGet.apply(query, args); })
        .finally(function () { return afterClient.enableNetwork(); });
    };
    let afterEnded = null;
    try {
      k.ctx.ZC.firebase.db = afterHeld;
      afterEnded = await k.store.unmatch(afterPair, afterEnder).catch(function (err) {
        return { rejected: (err && err.code) || String(err), said: String((err && err.message) || '') };
      });
    } finally {
      afterProto.get = afterGet;
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const afterState = {
      match: (await stored('matches/' + afterPair)) !== null,
      pass: ((await stored('swipes/' + afterEnder + '_' + afterReplier)) || {}).action,
      left: await leftUnder(afterPair)
    };

    t.check('an unmatch whose look after the match\'s delete the server does not answer still ends the conversation: it resolves as removed, the match gone and the pass on record',
      afterCuts === 1 && !!afterReply && !!afterReply.id && !!afterEnded && afterEnded.ok === true && afterEnded.removed === true &&
        !afterState.match && afterState.pass === 'pass',
      'reply ' + (afterReply && afterReply.id ? 'stored' : k.show(afterReply)) + '; cut ' + afterCuts + '; unmatch ' + k.show(afterEnded) +
        '; left ' + k.show(afterState));

    // And an end asked for again whose look the server does not answer still
    // answers that it removed nothing, rather than failing: the match was gone
    // before it asked. Its one query, that look, is cut as the one above was,
    // and the reply stays for the next look.
    const cutProto = Object.getPrototypeOf(afterClient.collection('swipes').limit(1));
    const cutGet = cutProto.get;
    let cutAgain = 0;
    cutProto.get = function () {
      const query = this;
      const args = arguments;
      if (query.firestore !== afterClient) return cutGet.apply(query, args);
      cutAgain += 1;
      return afterClient.disableNetwork()
        .then(function () { return cutGet.apply(query, args); })
        .finally(function () { return afterClient.enableNetwork(); });
    };
    let cutEnded = null;
    try {
      k.ctx.ZC.firebase.db = afterClient;
      cutEnded = await k.store.unmatch(afterPair, afterEnder).catch(function (err) {
        return { rejected: (err && err.code) || String(err), said: String((err && err.message) || '') };
      });
    } finally {
      cutProto.get = cutGet;
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const cutLeft = await leftUnder(afterPair);

    t.check('and one asked again whose look the server does not answer answers that it removed nothing, and leaves the reply for the next look',
      cutAgain === 1 && !!cutEnded && cutEnded.ok === true && cutEnded.removed === false && cutLeft.length === 1,
      'cut ' + cutAgain + '; unmatch ' + k.show(cutEnded) + '; left ' + k.show(cutLeft));

    // And what that look could not take is taken by an end asked for again,
    // as a page that still shows the conversation asks it: here the other
    // person's, under the real rules, which let either of the two the id
    // names look under it with the match gone.
    let askedAgain = null;
    try {
      k.ctx.ZC.firebase.db = signedIn(afterReplier);
      askedAgain = await k.store.unmatch(afterPair, afterReplier).catch(answer);
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const againLeft = await leftUnder(afterPair);

    t.check('and an unmatch asked again once the match has gone answers that it removed nothing, and leaves nothing under the pair',
      afterState.left.length === 1 && !!askedAgain && askedAgain.ok === true && askedAgain.removed === false &&
        againLeft.length === 0,
      'unmatch ' + k.show(askedAgain) + '; before it ' + k.show(afterState.left) + '; left ' + k.show(againLeft));

    /* ---- 12. both people end it at once -------------------------------- */

    // Each of two people ending the same conversation reads the match, records
    // their pass and looks at the conversation before deleting the match, so
    // the slower delete lands on a match the faster one has deleted, and the
    // rules refuse a delete of a match that is gone. unmatch rejected with
    // that refusal over a conversation that had ended. Measured in round 31
    // with two copies of the shipped store, one per person, under these rules:
    // started 0 to 30 ms apart, the slower rejected permission-denied in each
    // of 22 tries, the match gone. In a page, matches.js said "That did not go
    // through. Please try again." and returned before the block "Block and
    // unmatch" had asked for (e2e/specs/10-firebase runs that page). The
    // slower now answers as an unmatch asked for once the match has gone
    // does: { ok: true, removed: false }.
    //
    // First at exactly that point, as section 9 lands its reply: the slower
    // person's pass is held until the other person's unmatch, through the
    // shipped store on a client of their own, has run to its end.
    const passOf = async function (from, to) {
      return ((await stored('swipes/' + from + '_' + to)) || {}).action || null;
    };
    const firstUid = 'conv-both-first';
    const slowUid = 'conv-both-slow';
    const bothPair = await seedMatched(firstUid, slowUid);
    let firstEnd = null;
    const slowHeld = holdOnce(signedIn(slowUid), 'swipes/' + slowUid + '_' + firstUid, 'set', async function () {
      k.ctx.ZC.firebase.db = signedIn(firstUid);
      try {
        firstEnd = await k.store.unmatch(bothPair, firstUid).catch(answer);
      } finally {
        k.ctx.ZC.firebase.db = slowHeld;
      }
    });
    let slowEnd = null;
    try {
      k.ctx.ZC.firebase.db = slowHeld;
      slowEnd = await k.store.unmatch(bothPair, slowUid).catch(answer);
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const bothAfter = {
      match: (await stored('matches/' + bothPair)) !== null,
      left: await leftUnder(bothPair),
      first: await passOf(firstUid, slowUid),
      slow: await passOf(slowUid, firstUid)
    };

    t.check('an unmatch whose match the other person\'s unmatch deletes first answers as one asked for once the match has gone, and leaves nothing, both passes on record',
      !!firstEnd && firstEnd.removed === true && !!slowEnd && slowEnd.ok === true && slowEnd.removed === false &&
        !bothAfter.match && bothAfter.left.length === 0 && bothAfter.first === 'pass' && bothAfter.slow === 'pass',
      'first ' + k.show(firstEnd) + '; then ' + k.show(slowEnd) + '; left ' + k.show(bothAfter));

    // And at no chosen point: both unmatches started together, a few
    // milliseconds apart at most, each from a copy of the shipped store of its
    // own over a signed-in client of its own, as two people's pages run them.
    // A copy is evaluated as a page evaluates the store, with a ZC of its own,
    // so the two share no state of the store's own, only the emulator, the
    // config and this process's localStorage. Whichever is slower, both
    // resolve, and one of the two answers that it removed the match.
    const pageStore = function (client) {
      const kept = globalThis.window.ZC;
      const zc = {};
      globalThis.window.ZC = zc;
      try {
        const load = function (file) {
          const full = path.join(k.h.ROOT, 'public', 'js', file);
          vm.runInThisContext(fs.readFileSync(full, 'utf8'), { filename: full });
        };
        load('utils.js');
        load('text-direction.js');
        load('seed-data.js');
        zc.config = k.ctx.ZC.config;
        zc.firebase = { db: client };
        load('data-store.js');
        return zc.store;
      } finally {
        globalThis.window.ZC = kept;
      }
    };
    const raceA = 'conv-both-a';
    const raceB = 'conv-both-b';
    const pageA = pageStore(signedIn(raceA));
    const pageB = pageStore(signedIn(raceB));
    const apart = [0, 0, 0, 0, 0, 5, 10, 20];
    const raced = [];
    for (let i = 0; i < apart.length; i += 1) {
      const pair = await seedMatched(raceA, raceB);
      const endA = pageA.unmatch(pair, raceA).catch(answer);
      if (apart[i]) await new Promise(function (resolve) { setTimeout(resolve, apart[i]); });
      const endB = pageB.unmatch(pair, raceB).catch(answer);
      const ends = await Promise.all([endA, endB]);
      raced.push({
        apart: apart[i], a: ends[0], b: ends[1],
        match: (await stored('matches/' + pair)) !== null,
        left: (await leftUnder(pair)).length
      });
    }
    k.ctx.drainWarnings();
    const unclean = raced.filter(function (one) {
      const ends = [one.a, one.b];
      return !ends.every(function (end) { return !!end && end.ok === true; }) ||
        ends.filter(function (end) { return end.removed === true; }).length !== 1 ||
        one.match || one.left !== 0;
    });

    t.check('and two unmatches of one conversation started together from two copies of the shipped store both resolve, one of them as the end that removed it, and leave nothing',
      raced.length === apart.length && unclean.length === 0,
      (raced.length - unclean.length) + ' of ' + raced.length + ' clean' + (unclean.length ? ', e.g. ' + k.show(unclean[0]) : ''));

    // And "Block and unmatch" against the other person's plain unmatch, held
    // the same way. matches.js saves the block once the unmatch has answered,
    // and only then, so that a block never lands on its own; with the unmatch
    // rejected, the block that person had asked for was not saved by that try.
    // Done here as matches.js does it, as the account blocking, under these
    // rules: the unmatch, then its own document read again and its list saved
    // with the other person on it.
    const blockerUid = 'conv-both-blocker';
    const enderUid = 'conv-both-ender';
    const blockPair = await seedMatched(blockerUid, enderUid);
    let enderEnd = null;
    const blockerHeld = holdOnce(signedIn(blockerUid), 'swipes/' + blockerUid + '_' + enderUid, 'set', async function () {
      k.ctx.ZC.firebase.db = signedIn(enderUid);
      try {
        enderEnd = await k.store.unmatch(blockPair, enderUid).catch(answer);
      } finally {
        k.ctx.ZC.firebase.db = blockerHeld;
      }
    });
    const blocking = {};
    try {
      k.ctx.ZC.firebase.db = blockerHeld;
      blocking.end = await k.store.unmatch(blockPair, blockerUid).catch(answer);
      if (blocking.end && !blocking.end.rejected) {
        const me = await k.store.getUser(blockerUid);
        const list = me && Array.isArray(me.blocked) ? me.blocked.slice() : [];
        if (list.indexOf(enderUid) === -1) list.push(enderUid);
        blocking.saved = await k.store.updateUser(blockerUid, { blocked: list })
          .then(function () { return 'saved'; }, answer);
      }
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const blockerDoc = await stored('users/' + blockerUid);
    const blockMatch = await stored('matches/' + blockPair);

    t.check('and a "Block and unmatch" whose match the other person\'s unmatch deletes first resolves as that end, and its block is saved',
      !!enderEnd && enderEnd.removed === true && !!blocking.end && blocking.end.ok === true && blocking.end.removed === false &&
        blocking.saved === 'saved' && blockMatch === null &&
        !!blockerDoc && Array.isArray(blockerDoc.blocked) && blockerDoc.blocked.indexOf(enderUid) !== -1,
      'other ' + k.show(enderEnd) + '; unmatch ' + k.show(blocking.end) + '; block ' + k.show(blocking.saved || null) +
        '; stored ' + k.show(blockerDoc && blockerDoc.blocked) + '; match ' + (blockMatch === null ? 'gone' : 'still there'));

    // And a refusal of the delete with the match still there is not an end:
    // the read after it finds the match, and the refusal stands. The delete is
    // refused here as the rules refuse one, before it reaches the server, so
    // the match stays in place.
    const refusedUid = 'conv-refused-ender';
    const refusedOther = 'conv-refused-other';
    const refusedPair = await seedMatched(refusedUid, refusedOther);
    const refusing = holdOnce(signedIn(refusedUid), 'matches/' + refusedPair, 'delete', function () {
      return Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));
    });
    let refusedEnd = null;
    try {
      k.ctx.ZC.firebase.db = refusing;
      refusedEnd = await k.store.unmatch(refusedPair, refusedUid).catch(answer);
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    const refusedMatch = await stored('matches/' + refusedPair);

    t.check('and an unmatch whose delete is refused while the match is still there rejects with that refusal, rather than answering as an end',
      !!refusedEnd && refusedEnd.rejected === 'permission-denied' && refusedMatch !== null,
      'unmatch ' + k.show(refusedEnd) + '; match ' + (refusedMatch === null ? 'gone' : 'still there'));

    /* ---- 13. an unmatch never fills an open window from further back ---- */

    // A page with the conversation open listens to its newest
    // LIVE_MESSAGE_WINDOW (200) messages, and a message deleted out of that
    // window lets the next older one in. unmatch read the conversation in id
    // order, 200 at a time, and the ids the SDK makes are random, so each
    // batch took messages out of the middle of an open window and the server
    // filled it again from further back, with messages the page had never
    // drawn, which matches.js announced as new. Measured in round 31 against
    // the emulators, ending a conversation of 450 messages with it open on
    // both people's pages: the page ending it was handed 96 such messages and
    // the other page 88. It reads oldest first now. Here, under the real
    // rules, with 450 messages under ids made the way the SDK makes them,
    // each person listens through a copy of the shipped store of their own:
    // the person ending it, whose listener hears its own deletes first, and
    // the other person, whose listener hears the server's. Neither may be
    // handed a message it was not holding when the unmatch began, and
    // nothing may be left under the pair. Run with the purge read in id
    // order again, each listener here was handed 87.
    const until = async function (done, ms) {
      const deadline = Date.now() + ms;
      while (!done() && Date.now() < deadline) {
        await new Promise(function (resolve) { setTimeout(resolve, 50); });
      }
      return done();
    };
    const windowEnder = 'conv-window-ender';
    const windowOther = 'conv-window-other';
    const windowPair = await seedMatched(windowEnder, windowOther);
    const AUTO_ID = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = c.firestore();
      const batch = k.fs.writeBatch(db);
      for (let i = 0; i < 450; i += 1) {
        let id = '';
        for (let j = 0; j < 20; j += 1) id += AUTO_ID.charAt(crypto.randomInt(AUTO_ID.length));
        batch.set(k.fs.doc(db, 'matches', windowPair, 'messages', id), {
          id: id, from: i % 2 ? windowOther : windowEnder, text: 'window ' + i,
          createdAt: new Date(Date.parse('2026-01-02T00:00:00.000Z') + i * 1000).toISOString()
        });
      }
      await batch.commit();
    });
    const watchWindow = function (store) {
      const held = {};
      const watched = { holding: 0, ending: false, deliveries: 0, fresh: [], emptied: false };
      watched.stop = store.listenMessages(windowPair, function (list) {
        if (!watched.ending) {
          list.forEach(function (message) { held[message.id] = true; });
          watched.holding = list.length;
          return;
        }
        watched.deliveries += 1;
        list.forEach(function (message) {
          if (held[message.id]) return;
          held[message.id] = true;
          watched.fresh.push(message.text);
        });
        if (!list.length) watched.emptied = true;
      });
      return watched;
    };
    const enderPage = pageStore(signedIn(windowEnder));
    const endingWindow = watchWindow(enderPage);
    const otherWindow = watchWindow(pageStore(signedIn(windowOther)));
    await until(function () { return endingWindow.holding === 200 && otherWindow.holding === 200; }, 15000);
    endingWindow.ending = true;
    otherWindow.ending = true;
    const windowEnd = await enderPage.unmatch(windowPair, windowEnder).catch(answer);
    await until(function () { return endingWindow.emptied && otherWindow.emptied; }, 15000);
    endingWindow.stop();
    otherWindow.stop();
    k.ctx.drainWarnings();
    const windowLeft = await leftUnder(windowPair);
    const handed = function (watched) {
      return watched.fresh.length + ' it was not holding in ' + watched.deliveries + ' deliveries' +
        (watched.fresh.length ? ', e.g. ' + k.show(watched.fresh.slice(0, 3)) : '') + (watched.emptied ? '' : ', never emptied');
    };

    t.check('an unmatch of a conversation longer than the live window hands neither person\'s open window a message it was not holding, and leaves nothing',
      !!windowEnd && windowEnd.removed === true && endingWindow.holding === 200 && otherWindow.holding === 200 &&
        endingWindow.fresh.length === 0 && otherWindow.fresh.length === 0 &&
        endingWindow.emptied && otherWindow.emptied && windowLeft.length === 0,
      'unmatch ' + k.show(windowEnd) + '; holding ' + endingWindow.holding + ' and ' + otherWindow.holding +
        '; the ending client handed ' + handed(endingWindow) + '; the other person\'s ' + handed(otherWindow) +
        '; left ' + windowLeft.length);
  }
};
