/* ==========================================================================
   The projection has to agree with the document it projects.

   updateUser writes two documents: the private users/{uid} and the public
   discovery/{uid} that everybody else's deck reads. It used to write them
   separately — the transaction committed, and then a follow-up set published
   the projection.

   Two saves racing that way commit their user documents in one order and can
   publish their projections in the other, because two independent promises
   settle on their own schedule. The loser is the *public* profile: it keeps
   an older name, bio or location than the account it is supposed to mirror,
   and nothing ever corrects it, because the next write publishes from the
   next value rather than reconciling this one.

   Putting the projection inside the same transaction is what makes that
   impossible: both documents commit together, and whichever save commits
   second has read the first. This spec pins the invariant — the two
   documents agree — rather than the mechanism, so it keeps its meaning if
   the implementation changes again.

   Read this check honestly. It is a GUARD, not a reproduction. Reverting the
   fix — publishing the projection after the transaction, the way it used to
   — leaves this spec green: run against the emulator over loopback, twenty
   racing saves settled in commit order every time, three runs out of three.
   Every request here travels the same near-zero distance, so the window the
   bug needs barely exists. It is wider wherever latency varies, which is
   everywhere else. So the fix rests on the ordering argument above, and this
   spec exists to catch a regression that breaks the invariant outright — not
   to prove the race was real. Nothing in this suite proves that.

   The second half is the same invariant with time as the other writer. The
   private document holds a birthdate and `normalizeUser` re-derives the age
   from it on every read; the projection holds only the age, as it was when
   the profile was last saved. Nobody else may see the birthdate, so a
   birthday since that save could only reach other decks through a write, and
   the only `discovery/{uid}` write an ordinary visit makes — the second of
   the presence touch's two — carried `lastActiveAt` alone. A 29-year-old went on being served as 28, and passed
   a 28-and-under filter, until something next saved their document through
   `updateUser` (Profile, Settings, Plans, a block). The demo deck reads whole
   documents, re-derived, so there the same person was 29 the morning of their
   birthday.

   A birthdate the profile page saved with a two-digit year is the same
   invariant once more. The page read 0092 as 1992 and saved that age, so the
   store has to go on reading it that way, or the age of its last save stands
   in every deck until its owner types the year in full. But not past 120,
   where the rules would refuse every later save of the account. */
'use strict';

const path = require('path');

/** Concurrent saves. Enough that an ordering inversion would show up. */
const N = 20;

/** How far back the profile save is made: long enough to cross a birthday. */
const SAVED_DAYS_AGO = 240;

/**
 * Run `fn` with the wall clock moved `offsetMs` into the past — every
 * `new Date()` and `Date.now()` the store makes, which is what stamps the age
 * a save derives.
 * @param {number} offsetMs how far back
 * @param {Function} fn what to run then
 * @returns {Promise<*>} what `fn` resolved to
 */
async function inThePast(offsetMs, fn) {
  const RealDate = Date;
  class ThenDate extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(RealDate.now() - offsetMs);
    }
    static now() { return RealDate.now() - offsetMs; }
  }
  globalThis.Date = ThenDate;
  try {
    return await fn();
  } finally {
    globalThis.Date = RealDate;
  }
}

/**
 * A birthdate whose birthday fell thirty days ago: after a save made
 * SAVED_DAYS_AGO days back, and before today.
 * @param {number} years how old the person turned on it
 * @returns {string} YYYY-MM-DD
 */
function birthdayLastMonth(years) {
  const then = new Date(Date.now() - 30 * 86400000);
  return (then.getFullYear() - years) + '-' + String(then.getMonth() + 1).padStart(2, '0') + '-' +
    String(then.getDate()).padStart(2, '0');
}

/**
 * A birthdate whose birthday is today, by this machine's local date.
 * @param {number} years how old the person turns today; a multiple of four,
 *   so that a run on February 29 names a date that exists
 * @returns {string} YYYY-MM-DD
 */
function birthdayToday(years) {
  const now = new Date();
  return (now.getFullYear() - years) + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' +
    String(now.getDate()).padStart(2, '0');
}

module.exports = {
  title: 'A racing save cannot leave the public projection behind',

  async run(t, k) {
    const uid = 'projection-order';
    await k.admin.set('users', uid, k.h.userDoc(uid));

    // All at once, deliberately: these are not sequenced the way the deck
    // sequences a swipe, because the point is the ordering between two
    // independent saves rather than the deck's own pattern. Each one leaves
    // the name to the saves this page started after it (see updateUser and
    // specs/22-replayed-save), so the twentieth name is the one stored; the
    // twenty still race, each writing both documents from what it read.
    // Between them they now publish two names, not twenty: in one run of the
    // same twenty saves, twelve handed back the fixture's name and eight
    // "Name 20", so an inversion between two saves that read the same name
    // would not show here.
    const names = [];
    const saves = [];
    for (let i = 1; i <= N; i++) {
      const displayName = 'Name ' + i;
      names.push(displayName);
      saves.push(k.store.updateUser(uid, { displayName: displayName }));
    }
    const rejected = [];
    await Promise.all(saves.map(function (p) {
      return p.catch(function (err) { rejected.push(err && err.message ? err.message : String(err)); });
    }));

    const user = (await k.admin.get('users', uid)) || {};
    const shadow = (await k.admin.get('discovery', uid)) || {};
    const userName = user.displayName;
    const shadowName = shadow.displayName;

    t.check(
      'every save committed',
      rejected.length === 0,
      rejected.length + ' rejection(s)' + (rejected.length ? ': ' + rejected[0] : '')
    );
    t.check(
      'the winning name is one of the names actually written',
      names.indexOf(userName) !== -1,
      'stored ' + k.show(userName)
    );
    t.check(
      'the public projection shows the same name as the private document',
      shadowName === userName,
      'users/' + uid + ' says ' + k.show(userName) +
        ', discovery/' + uid + ' says ' + k.show(shadowName)
    );
    t.check(
      'the projection still carries only the public shape',
      shadow.email === undefined && shadow.blocked === undefined &&
        shadow.usage === undefined && shadow.learning === undefined,
      k.show(Object.keys(shadow).sort())
    );

    /* ---- a birthday since the last save -------------------------------- */

    const util = k.ctx.ZC.util;
    const engine = require(path.join(k.h.ROOT, 'public', 'js', 'matching-engine.js'));
    const aged = 'projection-birthday';
    const viewer = 'projection-birthday-viewer';
    const birthdate = birthdayLastMonth(29);
    const ageThen = await inThePast(SAVED_DAYS_AGO * 86400000, async function () {
      await k.store.createUser(aged, { email: aged + '@example.com', displayName: 'Xavi' });
      await k.store.updateUser(aged, {
        profileComplete: true,
        profile: { birthdate: birthdate, gender: 'man', bio: 'Saved a while ago.', interests: ['hiking'] },
        preferences: { interestedIn: ['woman'], ageMin: 18, ageMax: 100 }
      });
      return util.ageFromBirthdate(birthdate);
    });
    const ageNow = util.ageFromBirthdate(birthdate);
    const projectedThen = ((await k.admin.get('discovery', aged)) || { profile: {} }).profile.age;

    // A page load months later, as every page makes one: auth.js reads the
    // account, then the presence touch. Counted, because this is the write
    // budget's most frequent entry.
    const real = k.ctx.ZC.firebase.db;
    const tally = { reads: 0, calls: 0, writes: 0, wrote: [] };
    let loaded = null;
    let touched = null;
    k.ctx.ZC.firebase.db = k.h.countingDb(real, tally);
    try {
      loaded = await k.store.getUser(aged);
      tally.reads = 0;
      tally.writes = 0;
      tally.wrote = [];
      touched = await k.store.touchActive(aged);
    } finally {
      k.ctx.ZC.firebase.db = real;
    }
    k.ctx.drainWarnings();
    const projectedNow = ((await k.admin.get('discovery', aged)) || { profile: {} }).profile.age;

    t.check('the fixture crossed a birthday: saved at ' + (ageNow - 1) + ', ' + ageNow + ' today',
      ageThen === ageNow - 1 && projectedThen === ageThen && loaded && loaded.profile.age === ageNow,
      k.show({ birthdate: birthdate, ageThen: ageThen, projectedThen: projectedThen, ownAge: loaded && loaded.profile.age }));
    t.check('after a birthday, the next visit\'s touch brings the public age up to the private one',
      touched === true && projectedNow === ageNow,
      'discovery says ' + k.show(projectedNow) + ', the account says ' + ageNow);
    t.check('and the touch carries it without costing anything more: two writes, no read',
      tally.writes === 2 && tally.reads === 0,
      tally.writes + ' write(s), ' + tally.reads + ' read(s): ' + k.show(tally.wrote));

    // What it was for: somebody whose upper bound is the old age is not shown
    // the person they no longer match, as the demo deck already does not.
    await k.store.createUser(viewer, { email: viewer + '@example.com', displayName: 'Yara' });
    const me = await k.store.updateUser(viewer, {
      profileComplete: true,
      profile: { birthdate: '1997-01-01', gender: 'woman', bio: 'Looking.', interests: ['hiking'] },
      preferences: { interestedIn: ['man'], ageMin: 18, ageMax: ageThen }
    });
    const deck = await k.store.listCandidates(viewer, { limit: 60 });
    k.ctx.drainWarnings();
    const card = deck.filter(function (c) { return c.uid === aged; })[0] || null;
    const verdict = card ? engine.scoreCandidate(me, card, { now: Date.now() }) : null;
    // And with the bound raised to today's age the same deck does offer them,
    // at that age, so the absence above is about the age and not about a deck
    // that came back without them for some other reason.
    const wider = await k.store.updateUser(viewer, { preferences: { ageMax: ageNow } });
    const shown = (await k.store.listCandidates(viewer, { limit: 60 })).filter(function (c) { return c.uid === aged; })[0] || null;
    k.ctx.drainWarnings();
    const shownVerdict = shown ? engine.scoreCandidate(wider, shown, { now: Date.now() }) : null;
    t.check('so a deck limited to ' + ageThen + ' and under no longer offers them, and one limited to ' + ageNow +
        ' offers them at ' + ageNow,
      (!card || (!!verdict && verdict.hardFail === 'age')) &&
        !!shown && shown.profile.age === ageNow && !!shownVerdict && !shownVerdict.hardFail,
      k.show({
        under: card ? { age: card.profile.age, hardFail: verdict && verdict.hardFail } : 'not in the deck',
        upTo: shown ? { age: shown.profile.age, hardFail: shownVerdict && shownVerdict.hardFail } : 'not in the deck'
      }));

    /* ---- a touch from a device whose date is behind the save's ---------- */

    // The touch used to send an age only when it differed from the one the
    // private document stored, and a touch never rewrites that copy. A touch
    // from a device whose date was behind the last save's (a clock running
    // slow, or a second device in a time zone where the birthday has not come
    // yet) published the year before's age; after it, every visit from a device
    // with the right date derived the age the private copy already held, sent
    // none, and the wrong one stood until the next save through `updateUser`.
    // Two days slow rather than one, so that no daylight-saving change can put
    // the slow device's date back on the birthday itself.
    const behind = 'projection-behind';
    const turned = 28;
    await k.store.createUser(behind, { email: behind + '@example.com', displayName: 'Zia' });
    await k.store.updateUser(behind, {
      profileComplete: true,
      profile: { birthdate: birthdayToday(turned), gender: 'woman', bio: 'Saved today.', interests: ['hiking'] },
      preferences: { interestedIn: ['man'], ageMin: 18, ageMax: 100 }
    });
    const published = async function () {
      return ((await k.admin.get('discovery', behind)) || { profile: {} }).profile.age;
    };
    const savedAs = await published();
    const slowTouch = await inThePast(2 * 86400000, async function () {
      await k.store.getUser(behind);
      return k.store.touchActive(behind);
    });
    const slowAs = await published();
    await k.store.getUser(behind);
    const rightTouch = await k.store.touchActive(behind);
    const rightAs = await published();
    k.ctx.drainWarnings();
    t.check('a touch from a device two days slow publishes ' + (turned - 1) + ', and the next visit from a device ' +
        'with the right date puts ' + turned + ' back',
      savedAs === turned && slowTouch === true && slowAs === turned - 1 && rightTouch === true && rightAs === turned,
      k.show({ saved: savedAs, slow: { touched: slowTouch, published: slowAs },
        right: { touched: rightTouch, published: rightAs } }));

    /* ---- a birthdate the profile page saved with a two-digit year ------- */

    // The date box holds a year typed short as 0092, and the profile page read
    // that through the Date constructor, which makes it 1992: the birthdate was
    // saved with a 1992 birth's age, and every read and every touch derived it
    // again, a year more after each birthday. util.toDate now takes the year as
    // written, which gives no age, and the page refuses a year typed short. Read
    // that way in the store too, an account saved like this kept the age of its
    // last save, in its own reads and in every deck, because the touch sent none.
    // 1992 is a leap year, so a run thirty days after a 29 February, which
    // names 02-29, names a date that exists.
    const short = 'projection-short-year';
    const monthDay = birthdayLastMonth(29).slice(4);
    const typedShort = '0092' + monthDay;
    const savedAge = await inThePast(SAVED_DAYS_AGO * 86400000, async function () {
      // As the page sent it: the birthdate, and the age it read in it.
      const age = util.ageFromBirthdate('1992' + monthDay);
      await k.store.createUser(short, { email: short + '@example.com', displayName: 'Wren' });
      await k.store.updateUser(short, {
        profileComplete: true,
        profile: { birthdate: typedShort, age: age, gender: 'woman', bio: 'Saved with the year typed short.', interests: ['hiking'] },
        preferences: { interestedIn: ['man'], ageMin: 18, ageMax: 100 }
      });
      return age;
    });
    const shortNow = util.ageFromBirthdate('1992' + monthDay);
    const shortStored = (await k.admin.get('users', short)) || { profile: {} };
    const shortThen = ((await k.admin.get('discovery', short)) || { profile: {} }).profile.age;
    const shortRead = await k.store.getUser(short);
    const shortTouched = await k.store.touchActive(short);
    k.ctx.drainWarnings();
    const shortPublished = ((await k.admin.get('discovery', short)) || { profile: {} }).profile.age;
    t.check('a birthdate the profile page saved with a two-digit year is read as it was saved: after a birthday ' +
        'the account reads ' + shortNow + ', and the next visit publishes it',
      shortStored.profile.birthdate === typedShort && savedAge === shortNow - 1 && shortThen === savedAge &&
        !!shortRead && shortRead.profile.age === shortNow && shortTouched === true && shortPublished === shortNow,
      k.show({ stored: shortStored.profile.birthdate, savedAt: savedAge, publishedThen: shortThen,
        reads: shortRead && shortRead.profile.age, touched: shortTouched, publishedNow: shortPublished }));

    // Only while that is an age the rules accept. Read that way, 0000 to 0008
    // are 1900 to 1908, where the short-year bug put people born from 2000 to
    // 2008, at 118 to 120, and their birthdays take them past 120. updateUser
    // writes the whole document, the age with it, so an age past 120 would have
    // the rules refuse every save such an account made, a block or a Settings
    // change among them. Saved here as the account itself, at the real rules.
    const past = 'projection-short-past';
    const pastEmail = past + '@example.com';
    const as1905 = util.ageFromBirthdate('1905-01-01');
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const ownDoc = k.h.userDoc(past);
      ownDoc.profile = Object.assign({}, ownDoc.profile, { birthdate: '0005-01-01', age: 120 });
      const publicDoc = k.h.discoveryDoc(past);
      publicDoc.profile = Object.assign({}, publicDoc.profile, { age: 120 });
      await k.fs.setDoc(k.fs.doc(c.firestore(), 'users', past), ownDoc);
      await k.fs.setDoc(k.fs.doc(c.firestore(), 'discovery', past), publicDoc);
    });
    const openDb = k.ctx.ZC.firebase.db;
    let pastSaved = null;
    try {
      k.ctx.ZC.firebase.db = k.rulesEnv.authenticatedContext(past, { email: pastEmail }).firestore();
      pastSaved = await k.store.updateUser(past, { preferences: { ageMax: 40 } }).catch(function (err) {
        return { rejected: (err && err.code) || String(err) };
      });
    } finally {
      k.ctx.ZC.firebase.db = openDb;
    }
    k.ctx.drainWarnings();
    let pastStored = null;
    await k.rulesEnv.withSecurityRulesDisabled(async function (c) {
      const snap = await k.fs.getDoc(k.fs.doc(c.firestore(), 'users', past));
      pastStored = snap.exists() ? snap.data() : null;
    });
    t.check('one that is past 120 read that way keeps the age it was stored at, and the account\'s Settings save ' +
        'is accepted under the real rules',
      (as1905 === null || as1905 > 120) && !!pastSaved && !pastSaved.rejected && !!pastStored &&
        pastStored.profile.age === 120 && pastStored.preferences.ageMax === 40,
      k.show({ readAs1905: as1905, save: pastSaved && (pastSaved.rejected ? pastSaved : 'accepted'),
        stored: pastStored && { age: pastStored.profile.age, ageMax: pastStored.preferences.ageMax } }));
  }
};
