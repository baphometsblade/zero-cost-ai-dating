/* ==========================================================================
   Deleting an account actually deletes it.

   This is the most consequential thing the app does and the least reversible.
   docs/DEPLOY.md says the rules are shaped "so unmatch and account deletion
   can purge the conversation before the match goes", and that a report's
   subject may delete it because "that is what lets account deletion purge
   everything the account wrote". Those are promises about a database.

   Until this file, every test of them ran against `localStorage`. The demo
   adapter deletes by looping over three plain objects and cannot really fail;
   the Firebase adapter is a client-side traversal of five collections, done a
   query at a time, from a browser, with no transaction around it and no server
   to finish the job if the tab closes. The two share a name and nothing else,
   and it was the one nobody ran that people's data actually goes through.

   What is checked here is completeness: seed an account with a footprint in
   every place an account can leave one, run the shipped `deleteAccountData`,
   then enumerate whole collections and assert the uid appears in none of them.
   Enumerating matters — asking for the ids the test happens to know about
   would only ever re-prove the traversal the test itself was written from, and
   the whole risk is the document nobody thought to look for.

   The one thing deliberately expected to survive is a report *about* the
   account. That is somebody else's document in an abuse queue, it is what the
   queue is for, and DEPLOY.md says so. A test that demanded its removal would
   be encoding a bug as a requirement. The other is a pass aimed at the
   account: firestore.rules keeps a pass private to its author, so the account
   can neither read, find nor delete one, and it stays with the account that
   made it.
   The sweep seeds none; the first two sections that run the purge under the
   real rules do — the second with a pass its author makes while the purge is
   running. The third takes the connection away for one of the purge's reads,
   which must stop the purge there rather than let it finish past what that
   read could not see. The fourth leaves conversations under matches that have
   already gone, which the purge must find from the likes that name them, and
   refuses the one query that needs an index of its own, which must stop the
   purge before it deletes anything; the fifth stores a message just as the
   purge deletes its match, which must not be left under it; and the sixth has
   the other person end a match just as the purge deletes it, which must not
   stop the purge. The last five sections are what another device still signed
   in to the account can do around a purge: a save after it, which must not
   build it again; one landing while it deletes the account's two documents,
   which must not leave the account in other people's decks, nor may the save
   that finishes a profile, nor that page's next save, nor that save when the
   SDK, or updateUser itself, runs it again; and a swipe from a deck left open
   there, which must not be stored, even when the deck's reads before it
   answer out of order.
   ========================================================================== */
'use strict';

/** Where an account can leave something behind. */
const COLLECTIONS = ['users', 'discovery', 'swipes', 'matches', 'reports'];

module.exports = {
  title: 'Deleting an account leaves nothing of it behind',

  async run(t, k) {
    const me = 'purge-me';
    const other = 'purge-other';
    const matchId = [me, other].sort().join('_');

    /* ---- an account with a footprint everywhere one can exist ---------- */

    await k.admin.set('users', me, k.h.userDoc(me));
    await k.admin.set('users', other, k.h.userDoc(other));
    await k.admin.set('discovery', me, k.h.discoveryDoc(me));
    await k.admin.set('discovery', other, k.h.discoveryDoc(other));

    // Both directions. An inbound like is data *about* this account and must
    // not outlive it, which is the half a purge written from the account's own
    // point of view is most likely to miss.
    await k.admin.set('swipes', me + '_' + other, { from: me, to: other, action: 'like', createdAt: new Date().toISOString() });
    await k.admin.set('swipes', other + '_' + me, { from: other, to: me, action: 'like', createdAt: new Date().toISOString() });

    await k.admin.set('matches', matchId, {
      matchId: matchId, users: [me, other].sort(), createdAt: new Date().toISOString()
    });
    // Messages live in a subcollection, so they are reachable only by knowing
    // to look. A match document deleted with its messages left underneath it
    // is the classic orphan.
    await k.admin.set('matches/' + matchId + '/messages', 'm1', { from: me, text: 'mine', createdAt: new Date().toISOString() });
    await k.admin.set('matches/' + matchId + '/messages', 'm2', { from: other, text: 'theirs', createdAt: new Date().toISOString() });

    await k.admin.set('reports', me + '_' + other, { from: me, about: other, reason: 'spam', createdAt: new Date().toISOString() });
    await k.admin.set('reports', other + '_' + me, { from: other, about: me, reason: 'spam', createdAt: new Date().toISOString() });

    const before = {};
    for (const name of COLLECTIONS) before[name] = (await k.admin.list(name)).length;
    const messagesBefore = (await k.admin.list('matches/' + matchId + '/messages')).length;
    t.check('the account has something in every collection before the purge',
      before.users === 2 && before.discovery === 2 && before.swipes === 2 &&
      before.matches === 1 && before.reports === 2 && messagesBefore === 2,
      k.show(Object.assign({ messages: messagesBefore }, before)));

    /* ---- the shipped purge, against a real Firestore -------------------- */

    const returned = await k.store.deleteAccountData(me);
    k.ctx.drainWarnings();
    t.check('deleteAccountData reports success', returned === true, k.show(returned));

    /* ---- nothing of the account survives -------------------------------- */

    const survivors = [];
    for (const name of COLLECTIONS) {
      const docs = await k.admin.list(name);
      docs.forEach(function (doc) {
        // A report *about* the account is the documented exception.
        if (name === 'reports' && doc.data && doc.data.about === me && doc.data.from !== me) return;
        const json = JSON.stringify({ id: doc.id, data: doc.data });
        if (json.indexOf(me) !== -1) survivors.push(name + '/' + doc.id + ' ' + json.slice(0, 90));
      });
    }
    const orphanMessages = await k.admin.list('matches/' + matchId + '/messages');
    orphanMessages.forEach(function (doc) {
      survivors.push('matches/' + matchId + '/messages/' + doc.id + ' ' + k.show(doc.data));
    });

    t.check('no document anywhere still mentions the deleted account',
      survivors.length === 0, survivors.slice(0, 4).join(' | ') || 'checked ' + COLLECTIONS.join(', ') + ' and the match messages');

    // Named separately from the sweep above, because this is the one other people
    // read: every signed-in user can read a discoverable discovery/{uid}, and a
    // match can read it whatever it says, so a projection that outlives its
    // account is a profile still on display for somebody who asked to be gone.
    t.check('the public projection is gone',
      (await k.admin.get('discovery', me)) === null,
      k.show(await k.admin.get('discovery', me)));

    /* ---- and nothing of anybody else's went with it --------------------- */

    // A purge that deleted too much would pass every check above. The other
    // account keeps its own documents; what it loses is the shared ones, which
    // is deliberate and documented — a conversation cannot have one side.
    t.check('the other account is untouched',
      (await k.admin.get('users', other)) !== null && (await k.admin.get('discovery', other)) !== null,
      'users/' + other + ' and discovery/' + other);

    t.check('their report about the deleted account is retained for the queue',
      (await k.admin.get('reports', other + '_' + me)) !== null,
      'reports/' + other + '_' + me);

    /* ---- a purge that fails, fails before it has broken anything -------- */

    // Deletion is a traversal of several collections with no transaction around
    // it — there cannot be one, on the free tier, from a browser — so it is not
    // atomic and `settings.js` tells the user so. What CAN be arranged is the
    // order: the one step with no prior casualty goes first, so the failure mode
    // this file is about leaves the account exactly as it was.
    //
    // The filed-reports purge used to be last AND swallowed. Letting it throw
    // was half the fix; done in its old position it threw only after the swipes
    // and matches had gone, so it reported a failure over an account whose
    // relationships were already irrecoverable. A reviewer caught that the
    // "leaves the account whole" claim did not hold, and it does not — unless
    // the purge runs first, which is what this asserts.
    const victim = 'purge-order';
    const friend = 'purge-order-friend';
    const pairId = [victim, friend].sort().join('_');
    await k.admin.set('users', victim, k.h.userDoc(victim));
    await k.admin.set('discovery', victim, k.h.discoveryDoc(victim));
    await k.admin.set('swipes', victim + '_' + friend, k.h.swipeDoc(victim, friend, 'like'));
    await k.admin.set('matches', pairId, k.h.matchDoc(victim, friend));
    await k.admin.set('reports', victim + '_' + friend, k.h.reportDoc(victim, friend));

    const real = k.ctx.ZC.firebase.db;
    let refused = 0;
    // A Firestore whose `reports` collection cannot be queried — the shape of
    // the failure, injected so the ordering is executed rather than argued.
    k.ctx.ZC.firebase.db = new Proxy(real, {
      get: function (obj, prop) {
        const value = obj[prop];
        if (prop !== 'collection' || typeof value !== 'function') return value;
        return function (name) {
          const col = value.apply(obj, arguments);
          if (name !== 'reports') return col;
          return new Proxy(col, {
            get: function (c, p) {
              if (p !== 'where') return c[p];
              return function () { refused += 1; throw new Error('reports are unreadable'); };
            }
          });
        };
      }
    });
    let threw = false;
    try {
      await k.store.deleteAccountData(victim);
    } catch (err) {
      threw = true;
    } finally {
      k.ctx.ZC.firebase.db = real;
    }
    k.ctx.drainWarnings();

    const survived = {
      user: (await k.admin.get('users', victim)) !== null,
      discovery: (await k.admin.get('discovery', victim)) !== null,
      swipe: (await k.admin.get('swipes', victim + '_' + friend)) !== null,
      match: (await k.admin.get('matches', pairId)) !== null
    };

    t.check('a purge that cannot read the reports says so instead of returning true',
      threw && refused > 0, threw ? refused + ' refusal(s), and it threw' : 'it did NOT throw');

    t.check('and it fails before deleting anything, so a retry has something to finish',
      survived.user && survived.discovery && survived.swipe && survived.match,
      k.show(survived) + ' — with the purge last, the swipe and the match would ' +
      'already be gone and no retry could bring them back');

    /* ---- and under the real rules, as the account itself ---------------- */

    // Everything above runs on this suite's open rules. The purge is the one
    // thing the account does for itself that reads the most of other people's
    // documents, and firestore.rules now keeps a pass private to its author:
    // the account a pass is aimed at may not read it, and a query that could
    // return one — `swipes where to == me`, which the purge used to ask — is
    // refused whole. So the shipped purge is run here as its own account
    // against the real ruleset, where the open rules above could never refuse it.
    const leaving = 'purge-real';
    const liker = 'purge-real-liker';
    const passer = 'purge-real-passer';
    const rdb = function (c) { return c.firestore(); };
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = rdb(c);
      await k.fs.setDoc(k.fs.doc(db, 'users', leaving), k.h.userDoc(leaving));
      await k.fs.setDoc(k.fs.doc(db, 'discovery', leaving), k.h.discoveryDoc(leaving));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', leaving + '_' + liker), k.h.swipeDoc(leaving, liker, 'like'));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', liker + '_' + leaving), k.h.swipeDoc(liker, leaving, 'like'));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', passer + '_' + leaving), k.h.swipeDoc(passer, leaving, 'pass'));
    });
    let realOutcome;
    try {
      k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(leaving).firestore();
      realOutcome = await k.store.deleteAccountData(leaving).catch(function (err) {
        return { rejected: (err && err.code) || String(err) };
      });
    } finally {
      k.ctx.ZC.firebase.db = real;
    }
    k.ctx.drainWarnings();
    const left = {};
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = rdb(c);
      for (const path of ['users/' + leaving, 'discovery/' + leaving, 'swipes/' + leaving + '_' + liker,
                          'swipes/' + liker + '_' + leaving, 'swipes/' + passer + '_' + leaving]) {
        left[path] = (await k.fs.getDoc(k.fs.doc(db, path))).exists();
      }
    });

    t.check('under the real rules, the account can delete itself',
      realOutcome === true, k.show(realOutcome));

    t.check('taking its own swipes, the likes aimed at it, and both of its documents',
      !left['users/' + leaving] && !left['discovery/' + leaving] &&
        !left['swipes/' + leaving + '_' + liker] && !left['swipes/' + liker + '_' + leaving],
      k.show(left));

    // The one inbound swipe it cannot find. It is the passer's own record of a
    // decision, readable by nobody else, and the account it names is gone; the
    // demo adapter leaves it the same way, and tests/data-store.test.js says so.
    t.check('while a pass aimed at it stays with the account that made it',
      left['swipes/' + passer + '_' + leaving] === true, k.show(left));

    /* ---- a like rewound while the purge is deleting it ------------------ */

    // The rules let the account a swipe is aimed at delete it only while it is a
    // like or a super like: the id is `from_to`, so somebody passed on knows it,
    // and a pass they deleted would put them back in its author's deck. A miss
    // aimed at them is refused too, or the refusal would be the pass.
    //
    // That makes one race in the purge matter. It lists the likes aimed at the
    // account and deletes them in a batch, which commits all or nothing; a liker
    // who rewinds in between leaves that batch deleting a miss, or a pass if they
    // swiped again, and the whole batch is refused. Each case below rewinds
    // exactly there, as the liker, under the real rules — between the query and
    // the commit of a batch that holds the like, once per liker — and a super
    // like from somebody who does not rewind shares the batch, to show what the
    // refusal took with it.
    async function raceRewind(leaver, rewinders, again) {
      const bystander = 'swipes/' + leaver + '-bystander_' + leaver;
      const raced = [];
      for (let i = 0; i < rewinders; i += 1) raced.push('swipes/' + leaver + '-rewinder' + i + '_' + leaver);
      const swipeAt = function (path, action) {
        const from = path.slice('swipes/'.length, path.lastIndexOf('_'));
        return k.h.swipeDoc(from, leaver, action);
      };
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const db = rdb(c);
        await k.fs.setDoc(k.fs.doc(db, 'users', leaver), k.h.userDoc(leaver));
        await k.fs.setDoc(k.fs.doc(db, 'discovery', leaver), k.h.discoveryDoc(leaver));
        for (const path of raced) await k.fs.setDoc(k.fs.doc(db, path), swipeAt(path, 'like'));
        await k.fs.setDoc(k.fs.doc(db, bystander), swipeAt(bystander, 'super'));
      });
      const own = k.rulesEnv.authenticatedContext(leaver).firestore();
      const fired = [];
      const racing = new Proxy(own, {
        get: function (obj, prop) {
          const value = obj[prop];
          if (typeof value !== 'function') return value;
          if (prop !== 'batch') return value.bind(obj);
          return function () {
            const batch = value.apply(obj, arguments);
            const paths = [];
            const remove = batch.delete.bind(batch);
            const commit = batch.commit.bind(batch);
            batch.delete = function (ref) { paths.push(ref.path); return remove(ref); };
            batch.commit = async function () {
              const next = raced.find(function (path) {
                return paths.indexOf(path) !== -1 && fired.indexOf(path) === -1;
              });
              if (next) {
                fired.push(next);
                const theirs = k.rulesEnv.authenticatedContext(swipeAt(next).from).firestore();
                await theirs.doc(next).delete();
                if (again) await theirs.doc(next).set(swipeAt(next, again));
              }
              return commit();
            };
            return batch;
          };
        }
      });
      const run = async function (db) {
        try {
          k.ctx.ZC.firebase.db = db;
          return await k.store.deleteAccountData(leaver).catch(function (err) {
            return { rejected: (err && err.code) || String(err) };
          });
        } finally {
          k.ctx.ZC.firebase.db = real;
          k.ctx.drainWarnings();
        }
      };
      const look = async function () {
        const out = {};
        await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
          const db = rdb(c);
          for (const path of ['users/' + leaver, 'discovery/' + leaver].concat(raced, [bystander])) {
            const snap = await k.fs.getDoc(k.fs.doc(db, path));
            out[path] = snap.exists() ? (snap.data().action || 'present') : false;
          }
        });
        return out;
      };
      const outcome = await run(racing);
      return { outcome: outcome, after: await look(), fired: fired.length,
               raced: raced, bystander: bystander, run: run, look: look };
    }

    const gone = await raceRewind('purge-race-gone', 1, null);
    t.check('a like rewound between the purge\'s query and its delete does not stop the purge',
      gone.fired === 1 && gone.outcome === true &&
        !gone.after['users/purge-race-gone'] && !gone.after['discovery/purge-race-gone'],
      'rewound ' + gone.fired + ' time(s); returned ' + k.show(gone.outcome) + '; left ' + k.show(gone.after));

    t.check('and the other like that batch held is purged with the rest',
      gone.after[gone.bystander] === false && gone.after[gone.raced[0]] === false, k.show(gone.after));

    const passed = await raceRewind('purge-race-pass', 1, 'pass');
    t.check('nor does one rewound and swiped again as a pass',
      passed.fired === 1 && passed.outcome === true &&
        !passed.after['users/purge-race-pass'] && !passed.after['discovery/purge-race-pass'] &&
        passed.after[passed.bystander] === false,
      'rewound ' + passed.fired + ' time(s); returned ' + k.show(passed.outcome) + '; left ' + k.show(passed.after));

    t.check('and that pass stays with the account that made it',
      passed.after[passed.raced[0]] === 'pass', k.show(passed.after));

    // The purge asks again once. Refused a second time, it throws like any other
    // failure, with the account's own documents still there, which is what lets
    // the person's retry finish it.
    const twice = await raceRewind('purge-race-twice', 2, null);
    t.check('a purge refused again says so, and keeps the documents a retry starts from',
      twice.fired === 2 && twice.outcome && twice.outcome.rejected === 'permission-denied' &&
        twice.after['users/purge-race-twice'] === 'present' && twice.after['discovery/purge-race-twice'] === 'present',
      'rewound ' + twice.fired + ' time(s); returned ' + k.show(twice.outcome) + '; left ' + k.show(twice.after));

    const retried = await twice.run(k.rulesEnv.authenticatedContext('purge-race-twice').firestore());
    const afterRetry = await twice.look();
    t.check('and the retry does',
      retried === true && Object.keys(afterRetry).every(function (path) { return afterRetry[path] === false; }),
      'returned ' + k.show(retried) + '; left ' + k.show(afterRetry));

    /* ---- a read the server does not answer stops the purge -------------- */

    // With no connection a query does not fail: it answers from the cache,
    // which holds only what a listener on the page happens to hold, and the
    // purge took that answer for everything there was. Measured in a browser
    // against the emulators, with the connection gone (e2e/specs/10-firebase
    // runs it): it found no reports, swipes or likes, and of the matches only
    // the one the nav badge listens to, with none of its messages. Its deletes
    // waited for the connection, and then Settings said the account and its
    // data were deleted over its own swipe, the like aimed at it, its report,
    // and the message, stranded under a match that was gone. Each case here
    // takes the connection away, with the SDK's own switch, for one of the
    // purge's reads alone, and gives it back the moment that read has
    // answered, so whatever the purge does next it does online: that is how
    // an answer from the cache let it finish. Run as the account, under the
    // real rules, with one document in each place the purge reads.
    //
    // The purge's reads, in the order it makes them, each with the name its
    // failure gives and what of the account's documents and its conversation
    // a failure there must leave, exactly. This held the match and its message
    // for every cut, and listed five reads. Since round 31 the purge reads the
    // conversation a like names before any swipe goes, and ends each match as
    // unmatch does, reading its conversation before the match's delete and
    // again after it, because a message left under a match that had gone
    // could be neither found nor deleted again: so the message is gone by the
    // matches' read and the match by the last, and each cut is now held to
    // the documents it leaves rather than to one list for all seven. Whatever
    // a cut leaves, it may never leave the message without the match it
    // belongs to. And it was seven until the purge also looked, last, for the
    // account's own messages wherever they are stored, since the other person
    // can leave nothing else naming their conversation (see "a conversation
    // nothing names any longer" below): an eighth read, held like the seventh
    // to the account's two documents and nothing else. Since round 32 the
    // same look is asked once first, before anything goes, because it is the
    // one read that needs an index of its own (see "a project whose
    // collection-group index is not built" below): a ninth read, the first,
    // held like the reports' to everything.
    const READS = [
      ['own messages first', 'Your messages', ['users', 'discovery', 'match', 'message']],
      ['reports', 'Your reports', ['users', 'discovery', 'match', 'message']],
      ['swipes', 'Your swipes', ['users', 'discovery', 'match', 'message']],
      ['likes', 'The likes aimed at you', ['users', 'discovery', 'match', 'message']],
      ['messages', 'This conversation', ['users', 'discovery', 'match', 'message']],
      ['matches', 'Your matches', ['users', 'discovery', 'match']],
      ['messages before the delete', 'This conversation', ['users', 'discovery', 'match']],
      ['messages after it', 'This conversation', ['users', 'discovery']],
      ['own messages', 'Your messages', ['users', 'discovery']]
    ];
    async function cutOneRead(n) {
      const leaver = 'purge-cut-' + n;
      const other = leaver + '-other';
      const named = {
        users: 'users/' + leaver,
        discovery: 'discovery/' + leaver,
        report: 'reports/' + leaver + '_' + other,
        swipe: 'swipes/' + leaver + '_' + other,
        like: 'swipes/' + other + '_' + leaver,
        match: 'matches/' + k.h.pairId(leaver, other)
      };
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const db = rdb(c);
        await k.fs.setDoc(k.fs.doc(db, named.users), k.h.userDoc(leaver));
        await k.fs.setDoc(k.fs.doc(db, named.discovery), k.h.discoveryDoc(leaver));
        await k.fs.setDoc(k.fs.doc(db, named.report), k.h.reportDoc(leaver, other));
        await k.fs.setDoc(k.fs.doc(db, named.swipe), k.h.swipeDoc(leaver, other, 'like'));
        await k.fs.setDoc(k.fs.doc(db, named.like), k.h.swipeDoc(other, leaver, 'like'));
        await k.fs.setDoc(k.fs.doc(db, named.match), k.h.matchDoc(leaver, other));
        await k.fs.setDoc(k.fs.doc(db, named.match + '/messages/m1'), k.h.messageDoc(other));
      });
      const left = async function () {
        const out = [];
        await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
          const db = rdb(c);
          for (const name of Object.keys(named)) {
            if ((await k.fs.getDoc(k.fs.doc(db, named[name]))).exists()) out.push(name);
          }
          if (!(await k.fs.getDocs(k.fs.collection(db, named.match + '/messages'))).empty) out.push('message');
        });
        return out;
      };
      const own = k.rulesEnv.authenticatedContext(leaver).firestore();
      const run = async function () {
        try {
          k.ctx.ZC.firebase.db = own;
          return await k.store.deleteAccountData(leaver).catch(function (err) {
            return { rejected: (err && err.code) || String(err), said: String((err && err.message) || '') };
          });
        } finally {
          k.ctx.ZC.firebase.db = real;
          k.ctx.drainWarnings();
        }
      };
      // Every read the purge makes is a query's get(), and the compat SDK has
      // one class for every query, a subcollection's included.
      const queryProto = Object.getPrototypeOf(own.collection('swipes').limit(1));
      const realGet = queryProto.get;
      let reads = 0;
      queryProto.get = function () {
        const query = this;
        const args = arguments;
        reads += 1;
        if (reads !== n) return realGet.apply(query, args);
        return own.disableNetwork()
          .then(function () { return realGet.apply(query, args); })
          .finally(function () { return own.enableNetwork(); });
      };
      let outcome;
      try {
        outcome = await run();
      } finally {
        queryProto.get = realGet;
      }
      const kept = await left();
      // And again, as Settings tells the person to, with the connection there.
      const again = await run();
      return { outcome: outcome, kept: kept, again: again, after: await left() };
    }
    const cuts = [];
    for (let n = 1; n <= READS.length; n += 1) cuts.push(await cutOneRead(n));
    const eachCut = function (say) {
      return cuts.map(function (cut, i) { return READS[i][0] + ': ' + say(cut); }).join(' · ');
    };
    const essential = ['users', 'discovery', 'match', 'message'];

    t.check('a purge whose connection goes for any one of its reads fails at that read, its documents still there and never a message without its match',
      cuts.every(function (cut, i) {
        return !!cut.outcome && cut.outcome.rejected === 'unavailable' && cut.outcome.said.indexOf(READS[i][1]) === 0 &&
          essential.every(function (name) { return (cut.kept.indexOf(name) !== -1) === (READS[i][2].indexOf(name) !== -1); }) &&
          !(cut.kept.indexOf('message') !== -1 && cut.kept.indexOf('match') === -1);
      }),
      eachCut(function (cut) {
        const kept = essential.filter(function (name) { return cut.kept.indexOf(name) !== -1; });
        return ((cut.outcome && cut.outcome.rejected) || k.show(cut.outcome)) + ' ' +
          JSON.stringify(((cut.outcome && cut.outcome.said) || '').slice(0, 18)) + ', kept ' + (kept.join(' ') || 'nothing');
      }));

    t.check('and run again with the connection there, each leaves nothing of the account, its message included',
      cuts.every(function (cut) { return cut.again === true && cut.after.length === 0; }),
      eachCut(function (cut) { return (cut.again === true ? 'true' : k.show(cut.again)) + ', left ' + (cut.after.join(' ') || 'nothing'); }));

    /* ---- conversations whose matches have already gone ------------------ */

    // A conversation used to be found only through its match, and a match can
    // go with messages under it: either person may delete it directly,
    // whatever is under it, and a reply that lands while an unmatch is under
    // way can be stored after the unmatch has looked at the conversation and
    // before it deletes the match (08-conversation runs both). Measured with
    // the shipped store under the real rules in round 31: the purge answered
    // true over both, with the account's own message still stored under each
    // deleted match, and since the message rules proved membership through
    // the match, no run could have found or deleted it. The purge now looks
    // under every pair a like names. Each pair below is produced as the
    // shipped calls produce it, under the real rules, by the clients that
    // make them: a message, then the match deleted directly by one side; or
    // an unmatch whose page closed just after it deleted the match, with a
    // reply stored between its look at the conversation and that delete,
    // which leaves the ender's pass where their like was.
    const signedAs = function (uid) { return k.rulesEnv.authenticatedContext(uid).firestore(); };
    const seedMatched = async function (a, b) {
      const pair = k.h.pairId(a, b);
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const db = rdb(c);
        await k.fs.setDoc(k.fs.doc(db, 'users', a), k.h.userDoc(a));
        await k.fs.setDoc(k.fs.doc(db, 'users', b), k.h.userDoc(b));
        await k.fs.setDoc(k.fs.doc(db, 'discovery', a), k.h.discoveryDoc(a));
        await k.fs.setDoc(k.fs.doc(db, 'discovery', b), k.h.discoveryDoc(b));
        await k.fs.setDoc(k.fs.doc(db, 'swipes', a + '_' + b), k.h.swipeDoc(a, b, 'like'));
        await k.fs.setDoc(k.fs.doc(db, 'swipes', b + '_' + a), k.h.swipeDoc(b, a, 'like'));
        await k.fs.setDoc(k.fs.doc(db, 'matches', pair), k.h.matchDoc(a, b));
      });
      return pair;
    };
    const sendAs = async function (uid, pair, text) {
      try {
        k.ctx.ZC.firebase.db = signedAs(uid);
        return await k.store.sendMessage(pair, uid, text).catch(function (err) {
          return { rejected: (err && err.code) || String(err) };
        });
      } finally {
        k.ctx.ZC.firebase.db = real;
      }
    };
    const leftUnder = async function (pair) {
      let out = [];
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const snap = await k.fs.getDocs(k.fs.collection(rdb(c), 'matches', pair, 'messages'));
        out = snap.docs.map(function (doc) { return doc.data().from + ': ' + doc.data().text; });
      });
      return out;
    };
    // Deleted directly by `deleter`, after `writer` has written in it.
    const deletedOver = async function (writer, deleter) {
      const pair = await seedMatched(writer, deleter);
      const sent = await sendAs(writer, pair, 'my number is 555-0100, call me after nine');
      await signedAs(deleter).collection('matches').doc(pair).delete();
      return { pair: pair, sent: !!(sent && sent.id) };
    };
    // Ended by `ender`, whose page closed just after its delete of the match,
    // with a reply from `replier` stored between the unmatch's look at the
    // conversation, which deleted what was there, and that delete.
    const endedOver = async function (ender, replier) {
      const pair = await seedMatched(ender, replier);
      await sendAs(replier, pair, 'see you then');
      const own = signedAs(ender);
      await own.collection('swipes').doc(ender + '_' + replier).set(k.h.swipeDoc(ender, replier, 'pass'));
      const looked = await own.collection('matches').doc(pair).collection('messages').get();
      for (const doc of looked.docs) await doc.ref.delete();
      const sent = await sendAs(replier, pair, 'wait, one more thing');
      await own.collection('matches').doc(pair).delete();
      return { pair: pair, sent: !!(sent && sent.id) };
    };
    const purgeAs = async function (uid) {
      try {
        k.ctx.ZC.firebase.db = signedAs(uid);
        return await k.store.deleteAccountData(uid).catch(function (err) {
          return { rejected: (err && err.code) || String(err) };
        });
      } finally {
        k.ctx.ZC.firebase.db = real;
        k.ctx.drainWarnings();
      }
    };

    // One account, two such conversations: the other person deleted the
    // match directly after it had written, and the other person's unmatch was
    // cut off with its reply stored. Its own like names the first and the
    // second alike, the ender's having become a pass.
    const strander = 'purge-strand-author';
    const directly = await deletedOver(strander, 'purge-strand-deleter');
    const cutOff = await endedOver('purge-strand-ender', strander);
    const strandBefore = { directly: await leftUnder(directly.pair), cutOff: await leftUnder(cutOff.pair) };
    const strandOutcome = await purgeAs(strander);
    const strandAfter = { directly: await leftUnder(directly.pair), cutOff: await leftUnder(cutOff.pair) };

    t.check('under the real rules, an account deletion takes the conversations whose matches had already gone, the one deleted directly over its message and the one an unmatch left its reply in',
      directly.sent && cutOff.sent && strandBefore.directly.length === 1 && strandBefore.cutOff.length === 1 &&
        strandOutcome === true && strandAfter.directly.length === 0 && strandAfter.cutOff.length === 0,
      'before ' + k.show(strandBefore) + '; returned ' + k.show(strandOutcome) + '; after ' + k.show(strandAfter));

    // And either side's deletion does: the account that deleted one match
    // directly, and whose own unmatch of another was cut off, has a like on
    // the first and only a pass on the second, where the other person's like,
    // which an unmatch leaves, names the pair from their side.
    const ender = 'purge-strand-other';
    const deletedByIt = await deletedOver('purge-strand-wrote', ender);
    const endedByIt = await endedOver(ender, 'purge-strand-replied');
    const otherBefore = { directly: await leftUnder(deletedByIt.pair), cutOff: await leftUnder(endedByIt.pair) };
    const otherOutcome = await purgeAs(ender);
    const otherAfter = { directly: await leftUnder(deletedByIt.pair), cutOff: await leftUnder(endedByIt.pair) };

    t.check('and so does the deletion of the account that deleted the one match and ended the other, from the like that still names each',
      deletedByIt.sent && endedByIt.sent && otherBefore.directly.length === 1 && otherBefore.cutOff.length === 1 &&
        otherOutcome === true && otherAfter.directly.length === 0 && otherAfter.cutOff.length === 0,
      'before ' + k.show(otherBefore) + '; returned ' + k.show(otherOutcome) + '; after ' + k.show(otherAfter));

    // Not every like names a pair. One aimed at an id with '_' in it, which a
    // tampered client can write and no sign-in this app offers can make,
    // gives a pair id of three parts, and the rules name a pair by two: the
    // look under it is refused, and with it the purge, so the account could
    // never be deleted. It is not looked under.
    const oddLiker = 'purge-strand-odd';
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = rdb(c);
      await k.fs.setDoc(k.fs.doc(db, 'users', oddLiker), k.h.userDoc(oddLiker));
      await k.fs.setDoc(k.fs.doc(db, 'discovery', oddLiker), k.h.discoveryDoc(oddLiker));
      await k.fs.setDoc(k.fs.doc(db, 'swipes', oddLiker + '_odd_one'), k.h.swipeDoc(oddLiker, 'odd_one', 'like'));
    });
    const oddOutcome = await purgeAs(oddLiker);
    let oddLeft = null;
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = rdb(c);
      oddLeft = {
        user: (await k.fs.getDoc(k.fs.doc(db, 'users', oddLiker))).exists(),
        like: (await k.fs.getDoc(k.fs.doc(db, 'swipes', oddLiker + '_odd_one'))).exists()
      };
    });

    t.check('and a like aimed at an id no pair can be named by does not stop the purge',
      oddOutcome === true && !oddLeft.user && !oddLeft.like,
      'returned ' + k.show(oddOutcome) + '; left ' + k.show(oddLeft));

    // A look under every pair a like names is a round trip each, and likes
    // accumulate for as long as an account is used: one at a time, the wait
    // grew with every like. Measured in round 32 against the emulator under
    // these rules, a purge of an account with 150 likes and no match made 155
    // queries one after another, and with 20 ms added to each it took 4.2 s.
    // It looks under several at once now, each look the one read it was. Here
    // an account with 30 likes, each naming a pair with nothing under it, is
    // purged as itself, and its looks under those pairs are counted as they
    // go out and as they answer, each answer held back 20 ms so that the
    // looks out at once can be seen.
    const likedMany = 'purge-many-likes';
    const MANY = 30;
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = rdb(c);
      await k.fs.setDoc(k.fs.doc(db, 'users', likedMany), k.h.userDoc(likedMany));
      await k.fs.setDoc(k.fs.doc(db, 'discovery', likedMany), k.h.discoveryDoc(likedMany));
      const batch = k.fs.writeBatch(db);
      for (let i = 0; i < MANY; i += 1) {
        batch.set(k.fs.doc(db, 'swipes', likedMany + '_' + likedMany + '-liked-' + i), k.h.swipeDoc(likedMany, likedMany + '-liked-' + i, 'like'));
      }
      await batch.commit();
    });
    // The account's own database, with its looks under a pair counted: each
    // is a query on the messages under a document of `matches` reached by
    // name, which is how the purge reaches a pair a like names. `answer`
    // decides what the nth look's get() does, once it has gone out, and each
    // batch's commit is answered `commitHeld` ms after the server answers it.
    const heldFor = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
    const counted = function (own, answer, commitHeld) {
      const looks = { started: 0, out: 0, most: 0, startedAfterFailure: 0, failed: false, besideFailure: 0, commitsOut: 0 };
      const chain = function (query) {
        return new Proxy(query, {
          get: function (obj, prop) {
            const value = obj[prop];
            if (typeof value !== 'function') return value;
            if (prop === 'orderBy' || prop === 'limit' || prop === 'where') {
              return function () { return chain(value.apply(obj, arguments)); };
            }
            if (prop !== 'get') return value.bind(obj);
            return function () {
              const args = arguments;
              looks.started += 1;
              if (looks.failed) looks.startedAfterFailure += 1;
              looks.out += 1;
              looks.most = Math.max(looks.most, looks.out);
              return Promise.resolve(answer(looks.started, function () { return value.apply(obj, args); }, looks))
                .finally(function () { looks.out -= 1; });
            };
          }
        });
      };
      const pairRef = function (ref) {
        return new Proxy(ref, {
          get: function (obj, prop) {
            const value = obj[prop];
            if (typeof value !== 'function') return value;
            if (prop !== 'collection') return value.bind(obj);
            return function () { return chain(value.apply(obj, arguments)); };
          }
        });
      };
      const db = new Proxy(own, {
        get: function (obj, prop) {
          const value = obj[prop];
          if (typeof value !== 'function') return value;
          if (prop === 'batch') {
            return function () {
              const batch = value.apply(obj, arguments);
              const commit = batch.commit.bind(batch);
              batch.commit = function () {
                looks.commitsOut += 1;
                return commit().then(function (done) { return heldFor(commitHeld || 0).then(function () { return done; }); })
                  .finally(function () { looks.commitsOut -= 1; });
              };
              return batch;
            };
          }
          if (prop !== 'collection') return value.bind(obj);
          return function (name) {
            const col = value.apply(obj, arguments);
            if (name !== 'matches') return col;
            return new Proxy(col, {
              get: function (c, p) {
                const v = c[p];
                if (typeof v !== 'function') return v;
                if (p !== 'doc') return v.bind(c);
                return function () { return pairRef(v.apply(c, arguments)); };
              }
            });
          };
        }
      });
      return { db: db, looks: looks };
    };
    const likedRun = counted(k.rulesEnv.authenticatedContext(likedMany).firestore(), function (n, go) {
      return go().then(function (snap) { return heldFor(20).then(function () { return snap; }); });
    });
    let likedOutcome;
    try {
      k.ctx.ZC.firebase.db = likedRun.db;
      likedOutcome = await k.store.deleteAccountData(likedMany).catch(function (err) {
        return { rejected: (err && err.code) || String(err) };
      });
    } finally {
      k.ctx.ZC.firebase.db = real;
      k.ctx.drainWarnings();
    }
    let likedLeft = null;
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = rdb(c);
      likedLeft = {
        user: (await k.fs.getDoc(k.fs.doc(db, 'users', likedMany))).exists(),
        swipes: (await k.fs.getDocs(k.fs.query(k.fs.collection(db, 'swipes'), k.fs.where('from', '==', likedMany)))).size
      };
    });

    t.check('an account whose likes name many pairs is looked under several at once, never more than eight, and each pair once',
      likedOutcome === true && likedRun.looks.started === MANY && likedRun.looks.most > 1 && likedRun.looks.most <= 8 &&
        !likedLeft.user && likedLeft.swipes === 0,
      'returned ' + k.show(likedOutcome) + '; ' + likedRun.looks.started + ' looks, at most ' + likedRun.looks.most +
        ' out at once; left ' + k.show(likedLeft));

    // And a look that fails stops it: no look starts after it, and the purge
    // rejects only once the looks already out have answered and nothing it
    // started is still writing, before any swipe goes, so a retry finds the
    // same pairs from them. Each pair here has a message under it, so a look
    // that answers goes on to delete it. The fifth look fails as a cut
    // connection fails one, 60 ms after it went out, by when the looks beside
    // it have answered, each answer held back 20 ms, and their deletes are
    // out, each held back 100 ms: a purge that rejected at the failure would
    // do so with those deletes still going, or, on a slower machine, with
    // those looks still out. The check asks that other looks were still going
    // beside the fifth when it failed, looking or deleting, which they never
    // are in a purge that looks one at a time, so that it holds only of a
    // purge that looks several at once.
    const stopped = 'purge-many-stopped';
    const stoppedPairs = [];
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = rdb(c);
      await k.fs.setDoc(k.fs.doc(db, 'users', stopped), k.h.userDoc(stopped));
      await k.fs.setDoc(k.fs.doc(db, 'discovery', stopped), k.h.discoveryDoc(stopped));
      const batch = k.fs.writeBatch(db);
      for (let i = 0; i < MANY; i += 1) {
        const liked = stopped + '-liked-' + i;
        const pair = k.h.pairId(stopped, liked);
        stoppedPairs.push(pair);
        batch.set(k.fs.doc(db, 'swipes', stopped + '_' + liked), k.h.swipeDoc(stopped, liked, 'like'));
        batch.set(k.fs.doc(db, 'matches', pair, 'messages', 'm'), k.h.messageDoc(liked, 'still around?'));
      }
      await batch.commit();
    });
    const stoppedRun = counted(k.rulesEnv.authenticatedContext(stopped).firestore(), function (n, go, looks) {
      if (n === 5) {
        return heldFor(60).then(function () {
          looks.failed = true;
          looks.besideFailure = looks.out - 1 + looks.commitsOut;
          throw Object.assign(new Error('This conversation could not be fetched: the server was not reached.'), { code: 'unavailable' });
        });
      }
      return go().then(function (snap) { return heldFor(20).then(function () { return snap; }); });
    }, 100);
    let stoppedOutcome;
    try {
      k.ctx.ZC.firebase.db = stoppedRun.db;
      stoppedOutcome = await k.store.deleteAccountData(stopped).then(function (value) { return { value: value }; }, function (err) {
        return { rejected: (err && err.code) || String(err) };
      });
      stoppedOutcome.lookingOnReject = stoppedRun.looks.out;
      stoppedOutcome.writingOnReject = stoppedRun.looks.commitsOut;
    } finally {
      k.ctx.ZC.firebase.db = real;
      k.ctx.drainWarnings();
    }
    let stoppedLeft = null;
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const db = rdb(c);
      stoppedLeft = {
        user: (await k.fs.getDoc(k.fs.doc(db, 'users', stopped))).exists(),
        discovery: (await k.fs.getDoc(k.fs.doc(db, 'discovery', stopped))).exists(),
        swipes: (await k.fs.getDocs(k.fs.query(k.fs.collection(db, 'swipes'), k.fs.where('from', '==', stopped)))).size,
        messages: 0
      };
      for (const pair of stoppedPairs) {
        stoppedLeft.messages += (await k.fs.getDocs(k.fs.collection(db, 'matches', pair, 'messages'))).size;
      }
    });

    // Every look started but the one that failed took its pair's message.
    t.check('and a look that fails with others still going beside it starts no more, and the purge rejects with it only once those have answered and their deletes are done, before any swipe goes',
      stoppedOutcome.rejected === 'unavailable' && stoppedRun.looks.besideFailure > 0 && stoppedRun.looks.startedAfterFailure === 0 &&
        stoppedOutcome.lookingOnReject === 0 && stoppedOutcome.writingOnReject === 0 &&
        stoppedLeft.user && stoppedLeft.discovery && stoppedLeft.swipes === MANY &&
        stoppedLeft.messages === MANY - (stoppedRun.looks.started - 1),
      'returned ' + k.show(stoppedOutcome) + '; ' + stoppedRun.looks.started + ' looks started, ' +
        stoppedRun.looks.besideFailure + ' still going beside the one that failed, ' +
        stoppedRun.looks.startedAfterFailure + ' after the failure; left ' + k.show(stoppedLeft));

    /* ---- a conversation nothing names any longer ------------------------ */

    // Everything the purge found a conversation through above, the other
    // person can take away from their own client, as writes the rules allow
    // them: the match, which either of the two may delete; this account's
    // like, which the person it is aimed at may delete; and their own like,
    // which they may delete or turn into a pass. Measured with the shipped
    // store under the real rules in round 31, after those three writes: the
    // purge answered true with this account's message still under the pair,
    // which nothing named any longer, and the other person could still read
    // it; their own account's deletion left it too. The purge now asks, last,
    // for the account's own messages by what they are, wherever they are
    // stored, and sweeps each conversation one is in. Each way of taking their
    // own like away, with a message from each side under the pair, as the
    // shipped sendMessage stores them.
    const unnamed = [];
    for (const own of ['delete', 'pass']) {
      const author = 'purge-unnamed-' + own;
      const taker = author + '-taker';
      const pair = await seedMatched(author, taker);
      const sent = [
        await sendAs(author, pair, 'my number is 555-0100, call me after nine'),
        await sendAs(taker, pair, 'saved it')
      ];
      const theirs = signedAs(taker);
      const tried = async function (write) {
        return write().then(function () { return 'allowed'; }, function (err) { return (err && err.code) || String(err); });
      };
      const steps = {
        match: await tried(function () { return theirs.collection('matches').doc(pair).delete(); }),
        likeAimedAtThem: await tried(function () { return theirs.collection('swipes').doc(author + '_' + taker).delete(); }),
        ownLike: await tried(function () {
          const ref = theirs.collection('swipes').doc(taker + '_' + author);
          return own === 'delete' ? ref.delete() : ref.update({ action: 'pass', createdAt: new Date().toISOString() });
        })
      };
      const before = await leftUnder(pair);
      const outcome = await purgeAs(author);
      const after = await leftUnder(pair);
      const takerReads = await theirs.collection('matches').doc(pair).collection('messages').get()
        .then(function (snap) { return snap.size; }, function (err) { return (err && err.code) || String(err); });
      unnamed.push({ own: own, sent: sent.every(function (one) { return !!(one && one.id); }), steps: steps,
        before: before.length, outcome: outcome, after: after, takerReads: takerReads });
    }

    t.check('nor does it leave its message under a conversation the other person has left nothing naming, their match and both likes deleted or their own like passed: it finds it by what it is, and takes the conversation',
      unnamed.every(function (one) {
        return one.sent && Object.keys(one.steps).every(function (step) { return one.steps[step] === 'allowed'; }) &&
          one.before === 2 && one.outcome === true && one.after.length === 0 && one.takerReads === 0;
      }),
      unnamed.map(function (one) {
        return one.own + ': ' + k.show(one.steps) + ', ' + one.before + ' under it; returned ' + k.show(one.outcome) +
          '; left ' + k.show(one.after) + '; the other person reads ' + k.show(one.takerReads);
      }).join(' · '));

    // And every such conversation, not only the first the look finds: three
    // of them under one account, each with the match and both likes taken
    // away by the other person, swept by one purge. Run with the look stopped
    // after the first conversation it sweeps, the purge answered true and
    // left both messages under each of the other two.
    const manyAuthor = 'purge-unnamed-many';
    const many = [];
    for (let i = 0; i < 3; i += 1) {
      const taker = manyAuthor + '-taker-' + i;
      const pair = await seedMatched(manyAuthor, taker);
      await sendAs(manyAuthor, pair, 'message ' + i + ' from the account');
      await sendAs(taker, pair, 'reply ' + i);
      const theirs = signedAs(taker);
      await theirs.collection('matches').doc(pair).delete();
      await theirs.collection('swipes').doc(manyAuthor + '_' + taker).delete();
      await theirs.collection('swipes').doc(taker + '_' + manyAuthor).delete();
      many.push(pair);
    }
    const manyBefore = [];
    for (const pair of many) manyBefore.push((await leftUnder(pair)).length);
    const manyOutcome = await purgeAs(manyAuthor);
    const manyAfter = [];
    for (const pair of many) manyAfter.push(await leftUnder(pair));

    t.check('and one purge takes every such conversation the account has words in, three of them, not only the first it finds',
      k.same(manyBefore, [2, 2, 2]) && manyOutcome === true && manyAfter.every(function (left) { return left.length === 0; }),
      'before ' + k.show(manyBefore) + '; returned ' + k.show(manyOutcome) + '; left ' + k.show(manyAfter));

    /* ---- a project whose collection-group index is not built ------------ */

    // That look is a collection-group query, the one read here that needs an
    // index of its own, which firestore.indexes.json declares and `npm run
    // deploy` creates. Until the index is built, or on a project it was never
    // deployed to, Firestore refuses the query with failed-precondition, and
    // the emulator, which needs no index, cannot be made to. Asked only last,
    // the refusal came after everything but the account's two documents had
    // gone: measured in round 32 with the refusal put in the query's place,
    // the purge rejected failed-precondition having deleted the account's
    // report, its swipe, the like aimed at it, the match and both messages,
    // which no retry could bring back. It is asked once first now. Here the
    // account's own database refuses every collection-group query as
    // Firestore refuses one without its index, under the real rules, as the
    // account; then, as Settings tells the person to, the purge is run again
    // with the index there.
    const unindexed = 'purge-unindexed';
    const unindexedOther = unindexed + '-other';
    const unindexedPair = await seedMatched(unindexed, unindexedOther);
    await sendAs(unindexed, unindexedPair, 'one from the account');
    await sendAs(unindexedOther, unindexedPair, 'one from the other person');
    const unindexedNamed = {
      users: 'users/' + unindexed,
      discovery: 'discovery/' + unindexed,
      report: 'reports/' + unindexed + '_' + unindexedOther,
      swipe: 'swipes/' + unindexed + '_' + unindexedOther,
      like: 'swipes/' + unindexedOther + '_' + unindexed,
      match: 'matches/' + unindexedPair
    };
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      await k.fs.setDoc(k.fs.doc(rdb(c), unindexedNamed.report), k.h.reportDoc(unindexed, unindexedOther));
    });
    const unindexedLeft = async function () {
      const out = [];
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const db = rdb(c);
        for (const name of Object.keys(unindexedNamed)) {
          if ((await k.fs.getDoc(k.fs.doc(db, unindexedNamed[name]))).exists()) out.push(name);
        }
      });
      return out.concat((await leftUnder(unindexedPair)).map(function () { return 'message'; }));
    };
    const unindexedOwn = signedAs(unindexed);
    let groupAsks = 0;
    const withoutIndex = new Proxy(unindexedOwn, {
      get: function (obj, prop) {
        const value = obj[prop];
        if (typeof value !== 'function') return value;
        if (prop !== 'collectionGroup') return value.bind(obj);
        return function () {
          const refused = {
            where: function () { return refused; },
            limit: function () { return refused; },
            orderBy: function () { return refused; },
            get: function () {
              groupAsks += 1;
              return Promise.reject(Object.assign(new Error('The query requires an index.'), { code: 'failed-precondition' }));
            }
          };
          return refused;
        };
      }
    });
    let unindexedOutcome;
    try {
      k.ctx.ZC.firebase.db = withoutIndex;
      unindexedOutcome = await k.store.deleteAccountData(unindexed).catch(function (err) {
        return { rejected: (err && err.code) || String(err) };
      });
    } finally {
      k.ctx.ZC.firebase.db = real;
      k.ctx.drainWarnings();
    }
    const unindexedKept = await unindexedLeft();
    const unindexedAgain = await purgeAs(unindexed);
    const unindexedAfter = await unindexedLeft();

    t.check('a purge on a project whose collection-group index is not built is refused before it deletes anything, and run again once it is, takes everything',
      !!unindexedOutcome && unindexedOutcome.rejected === 'failed-precondition' && groupAsks === 1 &&
        k.same(unindexedKept.slice().sort(), ['discovery', 'like', 'match', 'message', 'message', 'report', 'swipe', 'users']) &&
        unindexedAgain === true && unindexedAfter.length === 0,
      'returned ' + k.show(unindexedOutcome) + ' after ' + groupAsks + ' collection-group ask(s), kept ' + k.show(unindexedKept) +
        '; again ' + k.show(unindexedAgain) + ', left ' + k.show(unindexedAfter));

    /* ---- a message that lands as the purge deletes a match -------------- */

    // The purge used to read a conversation, delete what it found and then
    // delete the match, and the rules take a message for as long as the match
    // is there. Measured with the shipped store under the real rules, sending
    // 0 to 60 ms into a purge: 6 replies in 42 from the other person, and 7
    // messages in 42 from another device of the same account, were stored in
    // between and left under the deleted match, with the purge answering true
    // each time. Here each lands at exactly that point: the purge's delete of
    // each match waits for one message to be stored first, from the other
    // person in one match and from the account's own other device, a client
    // of its own, in the other.
    const departing = 'purge-landing';
    const partnered = await seedMatched(departing, 'purge-landing-partner');
    const ownDevice = await seedMatched(departing, 'purge-landing-other');
    const landing = {};
    landing['matches/' + partnered] = { from: 'purge-landing-partner', text: 'still there?' };
    landing['matches/' + ownDevice] = { from: departing, text: 'sent from my other phone' };
    const refProto = Object.getPrototypeOf(signedAs(departing).collection('matches').doc('x'));
    const realDelete = refProto.delete;
    const landed = [];
    refProto.delete = function () {
      const ref = this;
      const args = arguments;
      const due = landing[ref.path];
      if (!due) return realDelete.apply(ref, args);
      delete landing[ref.path];
      const deleting = k.ctx.ZC.firebase.db;
      k.ctx.ZC.firebase.db = signedAs(due.from);
      return k.store.sendMessage(ref.id, due.from, due.text)
        .then(function (sent) { landed.push(!!(sent && sent.id)); }, function (err) { landed.push((err && err.code) || String(err)); })
        .then(function () {
          k.ctx.ZC.firebase.db = deleting;
          return realDelete.apply(ref, args);
        });
    };
    let landingOutcome;
    try {
      landingOutcome = await purgeAs(departing);
    } finally {
      refProto.delete = realDelete;
    }
    const landingAfter = { partner: await leftUnder(partnered), ownDevice: await leftUnder(ownDevice) };

    t.check('a message stored after the purge has read a conversation and before it deletes the match, from the other person or the account\'s own other device, is not left under it',
      landed.length === 2 && landed.every(function (one) { return one === true; }) && landingOutcome === true &&
        landingAfter.partner.length === 0 && landingAfter.ownDevice.length === 0,
      'stored ' + k.show(landed) + '; returned ' + k.show(landingOutcome) + '; left ' + k.show(landingAfter));

    /* ---- a match the other person ends as the purge deletes it ---------- */

    // The rules refuse a delete of a match that has gone, to its own two
    // people too, and the other person may end a match at any time: by their
    // unmatch, by their own account's deletion, or by deleting it directly.
    // One that landed between the purge's list of matches and its delete of
    // that match left the delete refused, and the purge rejected
    // permission-denied part-way, the account's two documents still there,
    // which Settings answers by asking for it to be run again. Measured in
    // round 32 with the shipped store under these rules: each of the three,
    // run to its end just before the purge's delete; and 2 purges in 87
    // raced against the other person's unmatch, from two copies of the
    // shipped store started 0 to 140 ms apart, and 6 in 63 started 10 to
    // 50 ms apart, where a purge that reads the match after the refusal
    // rejected in none of those 63. Here each lands at exactly that point:
    // the purge's delete of the match waits for the other person's end to
    // finish first, through the shipped store as them, on a client of their
    // own. Their unmatch and their deletion take what is under the match
    // themselves; a delete of their own takes nothing, so before it they
    // write once more, after the purge's look at the conversation, and only
    // the purge's look after its refused delete can take that.
    const exists = async function (path) {
      let out = false;
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        out = (await k.fs.getDoc(k.fs.doc(rdb(c), path))).exists();
      });
      return out;
    };
    const matchProto = Object.getPrototypeOf(signedAs(departing).collection('matches').doc('x'));
    const realMatchDelete = matchProto.delete;
    const endedAs = async function (how) {
      const leaver = 'purge-ended-' + how;
      const ender = leaver + '-other';
      const pair = await seedMatched(leaver, ender);
      await sendAs(leaver, pair, 'one from the account');
      await sendAs(ender, pair, 'one from the other person');
      const out = { how: how, theirs: null };
      matchProto.delete = function () {
        const ref = this;
        const args = arguments;
        if (out.theirs !== null || ref.path !== 'matches/' + pair) return realMatchDelete.apply(ref, args);
        out.theirs = 'started';
        const deleting = k.ctx.ZC.firebase.db;
        k.ctx.ZC.firebase.db = signedAs(ender);
        const end = how === 'unmatch' ? k.store.unmatch(pair, ender)
          : how === 'deletion' ? k.store.deleteAccountData(ender)
            : k.store.sendMessage(pair, ender, 'one more, then I am gone').then(function (sent) {
              return signedAs(ender).collection('matches').doc(pair).delete().then(function () {
                return (sent && sent.id ? 'wrote, then ' : '') + 'deleted';
              });
            });
        return end.then(function (said) { out.theirs = said; }, function (err) { out.theirs = (err && err.code) || String(err); })
          .then(function () {
            k.ctx.ZC.firebase.db = deleting;
            return realMatchDelete.apply(ref, args);
          });
      };
      try {
        out.outcome = await purgeAs(leaver);
      } finally {
        matchProto.delete = realMatchDelete;
      }
      out.left = {
        users: await exists('users/' + leaver), discovery: await exists('discovery/' + leaver),
        match: await exists('matches/' + pair), messages: (await leftUnder(pair)).length
      };
      return out;
    };
    const ended = [];
    for (const how of ['unmatch', 'deletion', 'direct']) ended.push(await endedAs(how));
    const theirsSaid = { unmatch: { ok: true, removed: true }, deletion: true, direct: 'wrote, then deleted' };

    // And a refusal with the match still there is not an end: the read after
    // it finds the match, and the refusal stands, before the account's two
    // documents go, so a retry has them to start from. The delete is refused
    // here as the rules refuse one, before it reaches the server. One check
    // holds both sides of what a refused delete decides: on 68e3c1e, which
    // read nothing after a refusal, the three ends fail it; with every
    // refusal taken for an end, the refused delete does, the purge answering
    // true with the match still there.
    const refusedLeaver = 'purge-refused';
    const refusedPair = await seedMatched(refusedLeaver, refusedLeaver + '-other');
    matchProto.delete = function () {
      if (this.path !== 'matches/' + refusedPair) return realMatchDelete.apply(this, arguments);
      return Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));
    };
    let refusedOutcome;
    try {
      refusedOutcome = await purgeAs(refusedLeaver);
    } finally {
      matchProto.delete = realMatchDelete;
    }
    const refusedLeft = {
      users: await exists('users/' + refusedLeaver), discovery: await exists('discovery/' + refusedLeaver),
      match: await exists('matches/' + refusedPair)
    };

    t.check('a match the other person ends just before the purge deletes it, by their unmatch, their own deletion or a delete of their own, does not stop the purge, which leaves nothing of the account or the conversation, while a delete refused with the match still there does, the match and the account\'s documents kept',
      ended.every(function (one) {
        return k.same(one.theirs, theirsSaid[one.how]) && one.outcome === true &&
          !one.left.users && !one.left.discovery && !one.left.match && one.left.messages === 0;
      }) && !!refusedOutcome && refusedOutcome.rejected === 'permission-denied' &&
        refusedLeft.users && refusedLeft.discovery && refusedLeft.match,
      ended.map(function (one) {
        return one.how + ': theirs ' + k.show(one.theirs) + ', purge ' + k.show(one.outcome) + ', left ' + k.show(one.left);
      }).join(' · ') + ' · refused with the match there: purge ' + k.show(refusedOutcome) + ', left ' + k.show(refusedLeft));

    /* ---- and a save from another device does not bring it back ---------- */

    // The purge goes before the sign-in, and another device signed in to the
    // account keeps its session after both: its ID token stays good for up to
    // an hour, and the rules let it write its own users/{uid}. A page left
    // open there saved through updateUser, which found the document gone and
    // built it again from the patch and the signed-in account's identity, with
    // discovery/{uid} beside it; e2e/specs/10-firebase.e2e.js runs the two
    // devices. updateUser asks auth.js first now, and each of the three
    // answers auth.js can give is run here as the account, under the real
    // rules, which accept the rebuild: nothing but the shipped code stands
    // between such a save and the account coming back.
    const ghost = 'purge-ghost';
    const ghostEmail = ghost + '@example.com';
    const asked = [];
    const priorAuth = k.ctx.ZC.auth;
    // Each save starts where the other device's purge left the account, with
    // neither document there, unless it is to save into what is stored.
    const saveAnswered = async function (answer, intoStored) {
      if (!intoStored) {
        await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
          await k.fs.deleteDoc(k.fs.doc(rdb(c), 'users', ghost));
          await k.fs.deleteDoc(k.fs.doc(rdb(c), 'discovery', ghost));
        });
      }
      k.ctx.ZC.auth = {
        current: { uid: ghost, email: ghostEmail, displayName: 'Ghost' },
        accountState: async function (uid) { asked.push(uid); return answer; }
      };
      try {
        k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(ghost, { email: ghostEmail }).firestore();
        return await k.store.updateUser(ghost, { preferences: { notifications: false } }).then(
          function () { return 'saved'; },
          function (err) { return (err && err.code) || String(err); });
      } finally {
        k.ctx.ZC.firebase.db = real;
        k.ctx.ZC.auth = priorAuth;
        k.ctx.drainWarnings();
      }
    };
    const ghostDocs = async function () {
      const out = {};
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        out.users = (await k.fs.getDoc(k.fs.doc(rdb(c), 'users', ghost))).exists();
        out.discovery = (await k.fs.getDoc(k.fs.doc(rdb(c), 'discovery', ghost))).exists();
      });
      return out;
    };

    const goneSave = await saveAnswered('gone');
    const afterGone = await ghostDocs();
    t.check('a save from a device still signed in to an account deleted elsewhere builds neither of its documents again',
      goneSave === 'zc/account-gone' && !afterGone.users && !afterGone.discovery,
      'save ' + k.show(goneSave) + '; left ' + k.show(afterGone));

    const unsureSave = await saveAnswered('unknown');
    const afterUnsure = await ghostDocs();
    t.check('nor does one made while Firebase cannot say whether the account still exists, which fails instead',
      unsureSave === 'unavailable' && !afterUnsure.users && !afterUnsure.discovery,
      'save ' + k.show(unsureSave) + '; left ' + k.show(afterUnsure));

    // The counterweight, so neither check above can pass on rules that refuse
    // the rebuild themselves.
    const liveSave = await saveAnswered('live');
    const afterLive = await ghostDocs();
    t.check('while a live account whose documents went missing gets them back, under the same rules',
      liveSave === 'saved' && afterLive.users && afterLive.discovery,
      'save ' + k.show(liveSave) + '; left ' + k.show(afterLive));

    // Asking is an Auth call, so it is made only when there is nothing to save
    // into, or when the save would finish the profile (below): told the
    // account is gone, a Settings save into the document that is there never
    // hears it.
    const askedBefore = asked.length;
    const storedSave = await saveAnswered('gone', true);
    t.check('and a Settings save into a document that is there asks Firebase nothing',
      askedBefore === 3 && asked.every(function (uid) { return uid === ghost; }) &&
        storedSave === 'saved' && asked.length === askedBefore,
      'asked about ' + k.show(asked) + ' over four saves; the last ' + k.show(storedSave));

    /* ---- nor does one that lands while the purge deletes them ----------- */

    // The purge deleted discovery/{uid} and then users/{uid}, one write after
    // the other, and a save from that device landing between the two found
    // users/{uid} still there. So it asked nothing, and wrote the projection
    // back from it, profileComplete and discoverable true; the second delete
    // left that projection with no account behind it, and another account's
    // deck dealt it. The two are deleted in one batch now. Each case holds the
    // purge at one of its writes while the other device saves through
    // updateUser, both as the account under the real rules, with Firebase
    // answering that the account is live, as it does until Settings deletes
    // the sign-in after the purge: just before the write that deletes
    // users/{uid}, and just after the one that deletes discovery/{uid}, which
    // were the same moment while the two went one after the other. Another
    // account's deck is dealt before and after.
    const viewer = 'purge-midway-viewer';
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      await k.fs.setDoc(k.fs.doc(rdb(c), 'users', viewer), k.h.userDoc(viewer));
      await k.fs.setDoc(k.fs.doc(rdb(c), 'discovery', viewer), k.h.discoveryDoc(viewer));
    });
    const dealt = async function (uid) {
      try {
        k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(viewer).firestore();
        const deck = await k.store.listCandidates(viewer, { limit: 60 });
        return deck.some(function (card) { return card.uid === uid; });
      } finally {
        k.ctx.ZC.firebase.db = real;
        k.ctx.drainWarnings();
      }
    };
    // What is left of an account's two documents: whether each says it is
    // complete, and two of the fields a save can carry.
    const leftOf = async function (uid) {
      const out = {};
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        for (const kept of ['users', 'discovery']) {
          const snap = await k.fs.getDoc(k.fs.doc(rdb(c), kept, uid));
          const data = snap.exists() ? snap.data() : null;
          out[kept] = data ? { profileComplete: data.profileComplete, bio: data.profile.bio, age: data.profile.age } : false;
        }
      });
      return out;
    };
    // The purging device's database, which hands each write to `hold` with
    // the documents it deletes, before it is sent and once it has been
    // answered: a document's delete(), or a batch's commit().
    const holding = function (own, hold) {
      const around = async function (paths, write) {
        await hold('before', paths);
        const out = await write();
        await hold('after', paths);
        return out;
      };
      const doc = function (ref) {
        return new Proxy(ref, {
          get: function (obj, prop) {
            const value = obj[prop];
            if (typeof value !== 'function') return value;
            if (prop !== 'delete') return value.bind(obj);
            return function () { return around([obj.path], value.bind(obj)); };
          }
        });
      };
      const collection = function (col) {
        return new Proxy(col, {
          get: function (obj, prop) {
            const value = obj[prop];
            if (typeof value !== 'function') return value;
            if (prop !== 'doc') return value.bind(obj);
            return function () { return doc(value.apply(obj, arguments)); };
          }
        });
      };
      return new Proxy(own, {
        get: function (obj, prop) {
          const value = obj[prop];
          if (typeof value !== 'function') return value;
          if (prop === 'collection') return function () { return collection(value.apply(obj, arguments)); };
          if (prop !== 'batch') return value.bind(obj);
          return function () {
            const batch = value.apply(obj, arguments);
            const paths = [];
            const remove = batch.delete.bind(batch);
            const commit = batch.commit.bind(batch);
            batch.delete = function (ref) { paths.push(ref.path); return remove(ref); };
            batch.commit = function () { return around(paths, commit); };
            return batch;
          };
        }
      });
    };
    // One purge, with the other device's save held to `when` ('before' or
    // 'after') the write that deletes `name`/{uid}: a Settings save unless
    // `patch` is another, into an account stored complete unless `over`
    // says otherwise.
    const midway = async function (leaver, when, name, patch, over) {
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        await k.fs.setDoc(k.fs.doc(rdb(c), 'users', leaver), k.h.userDoc(leaver, over));
        await k.fs.setDoc(k.fs.doc(rdb(c), 'discovery', leaver), k.h.discoveryDoc(leaver, over));
      });
      const out = { dealtBefore: await dealt(leaver), saved: null, asked: 0 };
      const email = leaver + '@example.com';
      k.ctx.ZC.auth = {
        current: { uid: leaver, email: email, displayName: 'Midway' },
        accountState: async function () { out.asked += 1; return 'live'; }
      };
      const purging = holding(k.rulesEnv.authenticatedContext(leaver).firestore(), async function (at, paths) {
        if (out.saved !== null || at !== when || paths.indexOf(name + '/' + leaver) === -1) return;
        k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(leaver, { email: email }).firestore();
        try {
          out.saved = await k.store.updateUser(leaver, patch || { preferences: { notifications: false } }).then(
            function () { return 'saved'; },
            function (err) { return (err && err.code) || String(err); });
        } finally {
          k.ctx.ZC.firebase.db = purging;
        }
      });
      try {
        k.ctx.ZC.firebase.db = purging;
        out.outcome = await k.store.deleteAccountData(leaver).catch(function (err) {
          return { rejected: (err && err.code) || String(err) };
        });
      } finally {
        k.ctx.ZC.firebase.db = real;
        k.ctx.ZC.auth = priorAuth;
        k.ctx.drainWarnings();
      }
      out.left = await leftOf(leaver);
      out.dealtAfter = await dealt(leaver);
      return out;
    };
    const savedBefore = await midway('purge-midway-before', 'before', 'users');
    const savedAfter = await midway('purge-midway-after', 'after', 'discovery');

    t.check('a save from that device landing while the purge deletes the account\'s two documents leaves it in no other account\'s deck',
      [savedBefore, savedAfter].every(function (run) {
        return run.outcome === true && run.saved === 'saved' && run.dealtBefore === true && run.dealtAfter === false &&
          !(run.left.discovery && run.left.discovery.profileComplete);
      }),
      'just before users/{uid} went: ' + k.show(savedBefore) + '; just after discovery/{uid} went: ' + k.show(savedAfter));

    // Before the batch, the save writes into the documents the batch then
    // deletes. After it, the save finds users/{uid} gone and asks, as one made
    // after the purge does, and told the account is live, it builds both
    // again from the bare account, profileComplete false, which no deck
    // deals. Nobody can sign in as the uid to delete those once Settings has
    // deleted the sign-in.
    t.check('landing just before the batch, its writes go with the account; just after, it finds users/{uid} gone and asks Firebase first',
      !savedBefore.left.users && !savedBefore.left.discovery && savedBefore.asked === 0 && savedAfter.asked === 1,
      'before: asked ' + savedBefore.asked + ', left ' + k.show(savedBefore.left) +
        '; after: asked ' + savedAfter.asked + ', left ' + k.show(savedAfter.left));

    /* ---- nor does the save that finishes a profile ---------------------- */

    // Those were Settings saves. profile.js sends profileComplete true with
    // the save that finishes a profile, from an editor whose document was not
    // complete: onboarding, or an editor opened before the profile was
    // finished elsewhere. Settings deletes an account whatever its profile
    // says, so one part-way through onboarding on another device can be
    // deleted under it. Settings asks for the password before the purge and
    // deletes the sign-in straight after the batch, so the window after the
    // batch is that deletion's round trip; it lasts as long as the person
    // takes only when the purge outlasted Firebase's recent-login window and
    // the password is asked for again. Landing there, that save built both
    // documents again complete, and the deck dealt them, the account that
    // had never finished its profile among them. What a save builds again
    // keeps all it sent but the flag now. Each is held just after the batch,
    // with Firebase answering live, as the account under the real rules.
    const finishingBio = 'Finished on the other device.';
    const finishing = {
      displayName: 'Finished Elsewhere',
      profileComplete: true,
      profile: {
        birthdate: '1995-02-19', age: 31, gender: 'woman', pronouns: 'she/her', bio: finishingBio,
        interests: ['hiking', 'coffee'],
        personality: { openness: 70, conscientiousness: 60, extraversion: 50, agreeableness: 65, stability: 55 },
        location: { label: 'Portland, OR', lat: 45.52, lng: -122.68 }
      }
    };
    const finishedOnce = await midway('purge-finished-after', 'after', 'discovery', finishing);
    const finishedNever = await midway('purge-unfinished-after', 'after', 'discovery', finishing, { profileComplete: false });
    t.check('nor does the save that finishes a profile, landing just after the batch for an account that had finished it or never had: it builds both again with all it sent but the flag',
      [finishedOnce, finishedNever].every(function (run) {
        return run.outcome === true && run.saved === 'saved' && run.asked === 1 && run.dealtAfter === false &&
          !!run.left.users && run.left.users.profileComplete === false && run.left.users.bio === finishingBio &&
          !!run.left.discovery && run.left.discovery.profileComplete === false && run.left.discovery.age === 31;
      }) && finishedOnce.dealtBefore === true && finishedNever.dealtBefore === false,
      'had finished it: ' + k.show(finishedOnce) + '; never had: ' + k.show(finishedNever));

    // The page that sent it holds the incomplete document it got back, so its
    // next save sends the flag again, and a save that would finish a document
    // that is there asks first. Once Settings has deleted the sign-in,
    // Firebase answers that the account is gone; that page's session still
    // writes for up to an hour. The counterweight is an account onboarding as
    // usual, its documents there and not complete, with Firebase answering
    // live.
    const finishInto = async function (uid, answer) {
      const out = { asked: 0 };
      k.ctx.ZC.auth = {
        current: { uid: uid, email: uid + '@example.com', displayName: 'Finishing' },
        accountState: async function () { out.asked += 1; return answer; }
      };
      try {
        k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(uid, { email: uid + '@example.com' }).firestore();
        out.saved = await k.store.updateUser(uid, finishing).then(
          function () { return 'saved'; },
          function (err) { return (err && err.code) || String(err); });
      } finally {
        k.ctx.ZC.firebase.db = real;
        k.ctx.ZC.auth = priorAuth;
        k.ctx.drainWarnings();
      }
      out.left = await leftOf(uid);
      out.dealt = await dealt(uid);
      return out;
    };
    const finishedAgain = await finishInto('purge-unfinished-after', 'gone');
    t.check('and the page that sent it, finishing it again once the sign-in has gone, is refused, the account still in no deck',
      finishedAgain.saved === 'zc/account-gone' && finishedAgain.asked === 1 && finishedAgain.dealt === false &&
        !!finishedAgain.left.users && finishedAgain.left.users.profileComplete === false &&
        !!finishedAgain.left.discovery && finishedAgain.left.discovery.profileComplete === false,
      k.show(finishedAgain));

    const onboarding = 'purge-onboarding';
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const fresh = { profileComplete: false, lastActiveAt: new Date().toISOString() };
      await k.fs.setDoc(k.fs.doc(rdb(c), 'users', onboarding), k.h.userDoc(onboarding, fresh));
      await k.fs.setDoc(k.fs.doc(rdb(c), 'discovery', onboarding), k.h.discoveryDoc(onboarding, fresh));
    });
    const onboardingBefore = await dealt(onboarding);
    const onboarded = await finishInto(onboarding, 'live');
    t.check('while a live account finishing its profile in the documents it has asks Firebase once, and the deck deals it',
      onboardingBefore === false && onboarded.saved === 'saved' && onboarded.asked === 1 && onboarded.dealt === true &&
        !!onboarded.left.users && onboarded.left.users.profileComplete === true,
      'dealt before ' + onboardingBefore + '; ' + k.show(onboarded));

    /* ---- nor when the SDK runs that save again -------------------------- */

    // The SDK runs a transaction's callback again when an attempt fails in a
    // way it retries, and each run reads users/{uid} afresh. After an attempt
    // that built the two documents again, the next one found them there and
    // incomplete: built by that attempt, when its commit landed and the
    // answer was lost on the way back, or by a save from another device that
    // landed while it asked Firebase, which refused its commit. So it asked
    // again, was told live, and finished the profile, and another account's
    // deck dealt it. Each case deletes the account first, as itself under the
    // real rules, and then makes the finishing save from a client of the
    // account's own, as another device does, with Firebase answering live.
    //
    // To lose an answer, the client's first Commit request goes to the
    // emulator, which applies it, and the SDK is then handed what its
    // connection raises when an answer does not come back. Whether to run the
    // callback again is the SDK's own transaction runner's decision. A throw
    // from inside the callback, as 22-replayed-save makes, stands for a commit
    // that never landed: the runner throws that attempt's writes away. These
    // clients are @firebase/rules-unit-testing's copy of the SDK, NODE_PATH's
    // firebase 12, whichever SDK the suite is pinned to, and
    // e2e/specs/10-firebase.e2e.js loses the same answer in a browser, on the
    // pages' own.
    const deleteAsItself = async function (uid, over) {
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        await k.fs.setDoc(k.fs.doc(rdb(c), 'users', uid), k.h.userDoc(uid, over));
        await k.fs.setDoc(k.fs.doc(rdb(c), 'discovery', uid), k.h.discoveryDoc(uid, over));
      });
      const out = { dealtBefore: await dealt(uid) };
      try {
        k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(uid).firestore();
        out.purged = await k.store.deleteAccountData(uid).catch(function (err) {
          return { rejected: (err && err.code) || String(err) };
        });
      } finally {
        k.ctx.ZC.firebase.db = real;
        k.ctx.drainWarnings();
      }
      return out;
    };
    // A client of the account's own, which counts the Commit requests it
    // sends and, when `lose` says so, loses the answer to the first. `reached`
    // says whether the SDK's datastore was found to do that with.
    const deviceOf = async function (uid, lose) {
      const db = k.rulesEnv.authenticatedContext(uid, { email: uid + '@example.com' }).firestore();
      // The SDK opens its connection for the first request the client makes.
      await db.collection('users').doc(uid).get().catch(function () {});
      const client = db._delegate && db._delegate._firestoreClient;
      const datastore = client && client._onlineComponents && client._onlineComponents.datastore;
      const commits = { sent: 0, answersLost: 0, reached: !!datastore && typeof datastore.invokeRPC === 'function' };
      if (commits.reached) {
        const invoke = datastore.invokeRPC;
        datastore.invokeRPC = async function (rpc) {
          if (rpc !== 'Commit') return invoke.apply(datastore, arguments);
          commits.sent += 1;
          const answer = await invoke.apply(datastore, arguments);
          if (!lose || commits.answersLost) return answer;
          commits.answersLost += 1;
          const lost = new Error('Connection failed.');
          lost.name = 'FirebaseError';
          lost.code = 'unavailable';
          throw lost;
        };
      }
      return { db: db, commits: commits };
    };
    const said = function (doc) { return doc && doc.profileComplete ? 'saved, complete' : 'saved, incomplete'; };
    const refusal = function (err) { return (err && err.code) || String(err); };
    // The finishing save from `device`, as the account, with Firebase
    // answering live, and `meanwhile` run while it waits on its first answer.
    // What is asked during `meanwhile` is counted apart.
    const finishFrom = async function (uid, device, meanwhile) {
      const out = { asked: 0, askedMeanwhile: 0 };
      let during = false;
      k.ctx.ZC.auth = {
        current: { uid: uid, email: uid + '@example.com', displayName: 'Finishing' },
        accountState: async function () {
          if (during) { out.askedMeanwhile += 1; return 'live'; }
          out.asked += 1;
          if (meanwhile && out.asked === 1) {
            during = true;
            try { out.meanwhile = await meanwhile(); } finally { during = false; }
          }
          return 'live';
        }
      };
      try {
        k.ctx.ZC.firebase.db = device.db;
        out.saved = await k.store.updateUser(uid, finishing).then(said, refusal);
      } finally {
        k.ctx.ZC.firebase.db = real;
        k.ctx.ZC.auth = priorAuth;
        k.ctx.drainWarnings();
      }
      out.commits = device.commits;
      out.left = await leftOf(uid);
      out.dealt = await dealt(uid);
      return out;
    };

    const replayed = [];
    for (const shape of [['purge-replayed-finished'], ['purge-replayed-unfinished', { profileComplete: false }]]) {
      const run = await deleteAsItself(shape[0], shape[1]);
      replayed.push(Object.assign(run, await finishFrom(shape[0], await deviceOf(shape[0], true))));
    }
    t.check('nor does that save when its first commit lands just after the batch with the answer lost, and the SDK runs it again, for an account that had finished its profile or never had: it commits twice, asks once, and leaves both documents incomplete',
      replayed.every(function (run) {
        return run.purged === true && run.commits.reached && run.commits.sent === 2 && run.commits.answersLost === 1 &&
          run.saved === 'saved, incomplete' && run.asked === 1 && run.dealt === false &&
          !!run.left.users && run.left.users.profileComplete === false && run.left.users.bio === finishingBio &&
          !!run.left.discovery && run.left.discovery.profileComplete === false && run.left.discovery.age === 31;
      }) && replayed[0].dealtBefore === true && replayed[1].dealtBefore === false,
      (replayed.every(function (run) { return run.commits.reached; }) ? '' : 'the SDK\'s datastore was not found, so no answer was lost — ') +
        'had finished it: ' + k.show(replayed[0]) + '; never had: ' + k.show(replayed[1]));

    const racedUid = 'purge-raced-finishing';
    const raced = await deleteAsItself(racedUid);
    const racer = await deviceOf(racedUid, false);
    Object.assign(raced, await finishFrom(racedUid, await deviceOf(racedUid, false), async function () {
      const was = k.ctx.ZC.firebase.db;
      k.ctx.ZC.firebase.db = racer.db;
      try {
        return await k.store.updateUser(racedUid, { preferences: { notifications: false } }).then(said, refusal);
      } finally {
        k.ctx.ZC.firebase.db = was;
      }
    }));
    t.check('nor when a Settings save from another client of the account builds them again while it asks, which refuses its commit and has the SDK run it again: each save asks once, and both documents stay incomplete',
      raced.purged === true && raced.dealtBefore === true &&
        raced.meanwhile === 'saved, incomplete' && raced.askedMeanwhile === 1 &&
        raced.commits.reached && raced.commits.sent === 2 &&
        raced.saved === 'saved, incomplete' && raced.asked === 1 && raced.dealt === false &&
        !!raced.left.users && raced.left.users.profileComplete === false && raced.left.users.bio === finishingBio &&
        !!raced.left.discovery && raced.left.discovery.profileComplete === false,
      k.show(raced));

    // The counterweight: the same lost answer for an account onboarding as
    // usual, its documents there and not complete.
    const onboardingLost = 'purge-onboarding-lost';
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const fresh = { profileComplete: false, lastActiveAt: new Date().toISOString() };
      await k.fs.setDoc(k.fs.doc(rdb(c), 'users', onboardingLost), k.h.userDoc(onboardingLost, fresh));
      await k.fs.setDoc(k.fs.doc(rdb(c), 'discovery', onboardingLost), k.h.discoveryDoc(onboardingLost, fresh));
    });
    const lostBefore = await dealt(onboardingLost);
    const onboardedLost = await finishFrom(onboardingLost, await deviceOf(onboardingLost, true));
    t.check('while the same lost answer leaves an account onboarding as usual finished by its one save, which asks once, and the deck deals it',
      lostBefore === false && onboardedLost.commits.reached && onboardedLost.commits.sent === 2 &&
        onboardedLost.commits.answersLost === 1 && onboardedLost.saved === 'saved, complete' && onboardedLost.asked === 1 &&
        onboardedLost.dealt === true && !!onboardedLost.left.users && onboardedLost.left.users.profileComplete === true,
      'dealt before ' + lostBefore + '; ' + k.show(onboardedLost));

    // Nor when updateUser makes the save again itself. A device whose clock
    // runs more than a day fast has every projection it stamps refused by the
    // rules, and updateUser then saves once more, in a transaction of its
    // own, with the projection's stamp left as it is stored (04-rules-accept
    // runs that). That transaction reads users/{uid} afresh too. Here the
    // device's clock is 25 hours fast while its transactions run: the first
    // finds the documents missing, asks, and is refused, and a Settings save
    // from another client of the account, its clock right, builds both again
    // before the second starts, which finds them there and incomplete. With
    // updateUser forgetting between its two transactions that the first had
    // found the documents missing, the second asked again, was told live and
    // finished them, and another account's deck dealt the account.
    const fastUid = 'purge-fast-finishing';
    const fast = await deleteAsItself(fastUid);
    const fastRacer = await deviceOf(fastUid, false);
    const fastDevice = await deviceOf(fastUid, false);
    const RealDate = Date;
    class FastDate extends RealDate {
      constructor(...args) {
        if (args.length) super(...args);
        else super(RealDate.now() + 25 * 3600000);
      }
      static now() { return RealDate.now() + 25 * 3600000; }
    }
    // How each of the device's transactions settled, and what the other
    // client's save said and asked.
    fast.transactions = [];
    fast.racer = { asked: 0 };
    const transact = fastDevice.db.runTransaction;
    fastDevice.db.runTransaction = async function () {
      if (fast.transactions.length === 1) {
        const was = { db: k.ctx.ZC.firebase.db, auth: k.ctx.ZC.auth };
        k.ctx.ZC.firebase.db = fastRacer.db;
        k.ctx.ZC.auth = {
          current: was.auth.current,
          accountState: async function () { fast.racer.asked += 1; return 'live'; }
        };
        try {
          fast.racer.saved = await k.store.updateUser(fastUid, { preferences: { notifications: false } }).then(said, refusal);
        } finally {
          k.ctx.ZC.firebase.db = was.db;
          k.ctx.ZC.auth = was.auth;
        }
      }
      globalThis.Date = FastDate;
      try {
        const done = await transact.apply(this, arguments);
        fast.transactions.push('committed');
        return done;
      } catch (err) {
        fast.transactions.push(refusal(err));
        throw err;
      } finally {
        globalThis.Date = RealDate;
      }
    };
    Object.assign(fast, await finishFrom(fastUid, fastDevice));
    t.check('nor when the device\'s clock is more than a day fast, so the rules refuse the save and updateUser makes it again in a second transaction, with a Settings save from another client building both documents between the two: it asks once, and both stay incomplete',
      fast.purged === true && fast.dealtBefore === true && fast.transactions.length === 2 &&
        /permission-denied$/.test(fast.transactions[0]) && fast.transactions[1] === 'committed' &&
        fast.racer.saved === 'saved, incomplete' && fast.racer.asked === 1 &&
        fast.commits.reached && fast.commits.sent === 2 &&
        fast.saved === 'saved, incomplete' && fast.asked === 1 && fast.dealt === false &&
        !!fast.left.users && fast.left.users.profileComplete === false && fast.left.users.bio === finishingBio &&
        !!fast.left.discovery && fast.left.discovery.profileComplete === false,
      k.show(fast));

    /* ---- nor does a swipe from a deck left open there ------------------- */

    // A deck left open on that device stored a swipe after the purge: the
    // rules let the account create a swipe from itself, and recordSwipe wrote
    // swipes/{uid}_{them} with neither users/{uid} nor discovery/{uid} beside
    // it, a like aimed at somebody from an account nobody can sign in as,
    // which their who-liked-you count goes on counting; 10-firebase runs the
    // devices. The deck reads users/{uid} before every swipe it writes,
    // through canSpend before a like and canSpendAll before a pass, and
    // recordSwipe asks auth.js about an account that read found missing. Each
    // answer is run here as the account, under the real rules, which accept
    // the swipe.
    const swiper = 'purge-ghost-deck';
    const swipedOn = 'purge-ghost-deck-other';
    const swipeAsked = [];
    const today = k.ctx.ZC.util.todayKey();
    // The deck's read first, with users/{uid} where the purge left it, or
    // there when `found`, then the swipe, its reads counted.
    const swipeAnswered = async function (answer, action, found) {
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        const db = rdb(c);
        await k.fs.deleteDoc(k.fs.doc(db, 'swipes', swiper + '_' + swipedOn));
        if (!found) await k.fs.deleteDoc(k.fs.doc(db, 'users', swiper));
        else {
          await k.fs.setDoc(k.fs.doc(db, 'users', swiper),
            k.h.userDoc(swiper, { usage: { date: today, likes: 0, superLikes: 0, rewinds: 0 } }));
        }
      });
      k.ctx.ZC.auth = {
        current: { uid: swiper, email: swiper + '@example.com', displayName: 'Ghost' },
        accountState: async function (uid) { swipeAsked.push(uid); return answer; }
      };
      const tally = { reads: 0, calls: 0, writes: 0, wrote: [] };
      let said;
      try {
        const own = k.rulesEnv.authenticatedContext(swiper, { email: swiper + '@example.com' }).firestore();
        k.ctx.ZC.firebase.db = own;
        if (action === 'pass') await k.store.canSpendAll(swiper, { learning: true });
        else await k.store.canSpend(swiper, 'likes');
        k.ctx.ZC.firebase.db = k.h.countingDb(own, tally);
        said = await k.store.recordSwipe(swiper, swipedOn, action).then(
          function () { return 'stored'; },
          function (err) { return ((err && err.code) || String(err)) + (err && err.swipeStored ? ', marked stored' : ''); });
      } finally {
        k.ctx.ZC.firebase.db = real;
        k.ctx.ZC.auth = priorAuth;
        k.ctx.drainWarnings();
      }
      let stored = false;
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        stored = (await k.fs.getDoc(k.fs.doc(rdb(c), 'swipes', swiper + '_' + swipedOn))).exists();
      });
      return { said: said, stored: stored, reads: tally.reads };
    };

    const likeGone = await swipeAnswered('gone', 'like');
    const passGone = await swipeAnswered('gone', 'pass');
    t.check('a like or a pass from a deck still signed in to an account deleted elsewhere is not stored, once the read before it found the document missing',
      likeGone.said === 'zc/account-gone' && !likeGone.stored && passGone.said === 'zc/account-gone' && !passGone.stored,
      'like ' + k.show(likeGone) + '; pass ' + k.show(passGone));

    const swipeUnsure = await swipeAnswered('unknown', 'like');
    t.check('nor is one made while Firebase cannot say whether the account still exists, which fails instead',
      swipeUnsure.said === 'unavailable' && !swipeUnsure.stored, k.show(swipeUnsure));

    // The counterweight, so neither check above can pass on rules that refuse
    // the swipe themselves.
    const swipeLive = await swipeAnswered('live', 'like');
    t.check('while a live account whose document went missing still swipes, under the same rules',
      swipeLive.said === 'stored' && swipeLive.stored, k.show(swipeLive));

    // A swipe after a read that found the document is what every swipe of a
    // live account is: it asks Firebase nothing, and a pass costs the one
    // read it always has, of the pair's own swipe.
    const swipeAskedBefore = swipeAsked.length;
    const passFound = await swipeAnswered('gone', 'pass', true);
    t.check('and a swipe after a read that found the document asks Firebase nothing, and costs what it did',
      swipeAskedBefore === 4 && swipeAsked.every(function (uid) { return uid === swiper; }) &&
        passFound.said === 'stored' && passFound.stored && passFound.reads === 1 && swipeAsked.length === swipeAskedBefore,
      'asked about ' + k.show(swipeAsked) + ' over five swipes; the last ' + k.show(passFound));

    // Nor when those reads overlap. The refresh after a swipe can still be out
    // when the next like's budget check starts, and getUser noted whichever
    // answered last: a refresh that had found users/{uid} there, answering
    // after the like's check had found it missing, put the note back, and
    // recordSwipe stored the like without asking. The SDK was not seen to
    // answer two reads of one document in that order by itself, so the
    // account's own client holds the refresh's answer here until the like's
    // check has found the document missing. And a read that finds it missing
    // counts as it answers, even with a newer read still out: a pass is
    // written here while the like after it is still being checked, that
    // check's answer held until the pass is written. Nor may two refreshes
    // held that way, both let through after the like's check, the older
    // first, put the note back: weighing the newer one's answer against the
    // last to land, the older one's, counted it, and the like was then
    // stored without asking. Each runs as the account under the real rules,
    // after the read the deck made while the account was there, with
    // Firebase answering that the account is gone.
    const overlapping = async function (uid, action, held, overlap) {
      const other = uid + '-other';
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        await k.fs.setDoc(k.fs.doc(rdb(c), 'users', uid),
          k.h.userDoc(uid, { usage: { date: today, likes: 0, superLikes: 0, rewinds: 0 } }));
      });
      const out = { asked: 0, landed: [] };
      k.ctx.ZC.auth = {
        current: { uid: uid, email: uid + '@example.com', displayName: 'Ghost' },
        accountState: async function () { out.asked += 1; return 'gone'; }
      };
      const own = k.rulesEnv.authenticatedContext(uid, { email: uid + '@example.com' }).firestore();
      // getUser's read is a document's get(), and the compat SDK has one class
      // for every document reference. From here on each read of users/{uid}
      // whose number is in `held` says when its answer has come back from the
      // emulator (`hold[n].fetched`), and that answer waits for
      // `hold[n].release`. What each read found is listed in the order the
      // answers were let through.
      const docProto = Object.getPrototypeOf(own.collection('users').doc(uid));
      const realGet = docProto.get;
      const hold = { later: null };
      held.forEach(function (n) {
        const gate = {};
        gate.fetched = new Promise(function (resolve) {
          // A read to hold that never goes through this get() fails the
          // checks below, after ten seconds at most, instead of hanging the
          // run. One that goes through and is never answered still hangs it.
          const timer = setTimeout(resolve, 10000);
          gate.answered = function () { clearTimeout(timer); resolve(); };
        });
        gate.let = new Promise(function (resolve) { gate.release = resolve; });
        hold[n] = gate;
      });
      let reads = 0;
      try {
        k.ctx.ZC.firebase.db = own;
        await k.store.canSpendAll(uid);
        docProto.get = function () {
          if (this.path !== 'users/' + uid) return realGet.apply(this, arguments);
          reads += 1;
          const read = reads;
          return realGet.apply(this, arguments).then(function (snap) {
            const found = 'read ' + read + ' ' + (snap.exists ? 'there' : 'missing');
            if (held.indexOf(read) === -1) { out.landed.push(found); return snap; }
            hold[read].answered();
            return hold[read].let.then(function () { out.landed.push(found); return snap; });
          });
        };
        await overlap(uid, hold);
        out.atSwipe = out.landed.slice();
        out.said = await k.store.recordSwipe(uid, other, action).then(
          function () { return 'stored'; },
          function (err) { return (err && err.code) || String(err); });
        held.forEach(function (n) { hold[n].release(); });
        await hold.later;
      } finally {
        docProto.get = realGet;
        k.ctx.ZC.firebase.db = real;
        k.ctx.ZC.auth = priorAuth;
        k.ctx.drainWarnings();
      }
      await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        out.stored = (await k.fs.getDoc(k.fs.doc(rdb(c), 'swipes', uid + '_' + other))).exists();
      });
      return out;
    };
    // The other device's purge, as far as the deck's reads can tell.
    const purgedFor = function (uid) {
      return k.rulesEnv.withSecurityRulesDisabled(async function (c) {
        await k.fs.deleteDoc(k.fs.doc(rdb(c), 'users', uid));
      });
    };

    const refreshedLast = await overlapping('purge-ghost-overlap-like', 'like', [1], async function (uid, hold) {
      const refresh = k.store.canSpendAll(uid);
      await hold[1].fetched;
      await purgedFor(uid);
      await k.store.canSpend(uid, 'likes');
      hold[1].release();
      await refresh;
    });
    t.check('nor when the refresh before it, which found the document there, answers after the like\'s own check has found it missing: recordSwipe still asks, and stores nothing',
      k.same(refreshedLast.atSwipe, ['read 2 missing', 'read 1 there']) &&
        refreshedLast.said === 'zc/account-gone' && refreshedLast.asked === 1 && !refreshedLast.stored,
      k.show(refreshedLast));

    const checkedAfter = await overlapping('purge-ghost-overlap-pass', 'pass', [2], async function (uid, hold) {
      await purgedFor(uid);
      const read = k.store.canSpendAll(uid, { learning: true });
      hold.later = k.store.canSpend(uid, 'likes');
      await read;
    });
    t.check('and a read that finds it missing counts as it answers, with a newer read still out: a pass written while the like after it is checked asks, and is not stored',
      k.same(checkedAfter.atSwipe, ['read 1 missing']) &&
        checkedAfter.said === 'zc/account-gone' && checkedAfter.asked === 1 && !checkedAfter.stored,
      k.show(checkedAfter));

    const refreshedTwice = await overlapping('purge-ghost-overlap-two', 'like', [1, 2], async function (uid, hold) {
      const older = k.store.canSpendAll(uid);
      await hold[1].fetched;
      const newer = k.store.canSpendAll(uid);
      await hold[2].fetched;
      await purgedFor(uid);
      await k.store.canSpend(uid, 'likes');
      hold[1].release();
      await older;
      hold[2].release();
      await newer;
    });
    t.check('nor when two refreshes before it, which found the document there, both answer after the like\'s own check has found it missing, the older first: recordSwipe still asks, and stores nothing',
      k.same(refreshedTwice.atSwipe, ['read 3 missing', 'read 1 there', 'read 2 there']) &&
        refreshedTwice.said === 'zc/account-gone' && refreshedTwice.asked === 1 && !refreshedTwice.stored,
      k.show(refreshedTwice));
  }
};
