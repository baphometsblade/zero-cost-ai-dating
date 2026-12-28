/* ==========================================================================
   Zero Cost AI Dating — data store tests (demo adapter)
   Loads the real public/js/data-store.js in Node and exercises the demo
   adapter against a Map-backed localStorage shim — no mocks of the store
   itself, so what passes here is exactly what runs in the browser. The real
   public/js/utils.js loads first (its DOM access is all inside functions the
   store never calls from Node), then the bundled seed data, then the store
   with ZC.config.mode forced to 'demo'.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

/* ------------------------------------------------------------------------
   Harness: the browser globals data-store.js expects
   ------------------------------------------------------------------------ */

// A quota-free localStorage stand-in. Values are stored as strings, exactly
// like the real thing, so JSON round-trips behave identically.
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

// data-store.js addresses everything through `window.*`; aliasing window to
// globalThis lets the browser IIFEs run untouched under Node.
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
const M = require('../public/js/matching-engine.js');
const KEYS = store.KEYS;

/* ------------------------------------------------------------------------
   Helpers
   ------------------------------------------------------------------------ */

/** Wipe the shim and seed a pristine demo database. */
async function resetWorld() {
  backing.clear();
  const seeded = await store.seedDemo(false);
  assert.equal(seeded, true, 'a cleared world must reseed');
}

/** Read one storage entry as parsed JSON (null when absent). */
function raw(key) {
  const value = backing.get(key);
  return value === undefined ? null : JSON.parse(value);
}

/** Overwrite one storage entry with a JSON value. */
function writeRaw(key, value) {
  backing.set(key, JSON.stringify(value));
}

/** ISO strings are lexicographically ordered; tiny sleep so stamps differ. */
function tick(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms || 5); });
}

const YOU = 'demo-you';
const DEVIN_MATCH = 'demo-you_devin-alvarez';
const SAM_MATCH = 'demo-you_sam-whitfield';

/* ------------------------------------------------------------------------
   1. Seeding
   ------------------------------------------------------------------------ */

test('seedDemo stores all 32 profiles with converted, stripped timestamps', async function () {
  await resetWorld();
  const users = raw(KEYS.users);
  assert.equal(Object.keys(users).length, 32);
  assert.ok(users[YOU], 'demo-you is seeded');
  assert.equal(users[YOU].displayName, 'You');

  // Every stored user carries a real ISO lastActiveAt and no offset field.
  Object.keys(users).forEach(function (uid) {
    const user = users[uid];
    assert.equal(Object.prototype.hasOwnProperty.call(user, 'lastActiveOffsetHours'), false,
      uid + ' must not keep lastActiveOffsetHours');
    assert.ok(isFinite(Date.parse(user.lastActiveAt)), uid + ' has a parseable lastActiveAt');
  });

  // demo-you's bundled offset is 0.5h — the converted stamp must sit near it.
  const ageMs = Date.now() - Date.parse(users[YOU].lastActiveAt);
  assert.ok(ageMs >= 0 && ageMs < 2 * 3600000, 'demo-you was active about half an hour ago');

  const flag = raw(KEYS.seeded);
  assert.equal(flag.version, 1);
  assert.equal(flag.count, 32);
});

test('seedDemo materialises the inbound likes and both conversations', async function () {
  await resetWorld();
  const swipes = raw(KEYS.swipes);
  const matches = raw(KEYS.matches);
  const messages = raw(KEYS.messages);

  // 9 inbound likes + both directions of the two conversations = 13 swipes.
  assert.equal(Object.keys(swipes).length, 13);
  const inbound = swipes['fatima-bennani_demo-you'];
  assert.equal(inbound.id, 'fatima-bennani_demo-you');
  assert.equal(inbound.from, 'fatima-bennani');
  assert.equal(inbound.to, YOU);
  assert.equal(inbound.action, 'super');
  assert.ok(isFinite(Date.parse(inbound.createdAt)));

  // Both conversation matches exist under the sorted pair id.
  assert.deepEqual(Object.keys(matches).sort(), [DEVIN_MATCH, SAM_MATCH]);
  const devin = matches[DEVIN_MATCH];
  assert.deepEqual(devin.users, [YOU, 'devin-alvarez'].sort());

  // The live conversation: 6 ascending messages, the tail unread for demo-you.
  const thread = messages[DEVIN_MATCH];
  assert.equal(thread.length, 6);
  for (let i = 1; i < thread.length; i += 1) {
    assert.ok(Date.parse(thread[i].createdAt) >= Date.parse(thread[i - 1].createdAt), 'messages ascend');
  }
  const last = thread[thread.length - 1];
  assert.equal(last.from, 'devin-alvarez');
  assert.equal(devin.lastMessage, last.text);
  assert.equal(devin.lastMessageAt, last.createdAt);
  assert.equal(devin.unread[YOU], 1, 'demo-you owes devin one read');
  assert.equal(devin.unread['devin-alvarez'], 0);

  // The empty match: no messages, nothing unread, no preview.
  const sam = matches[SAM_MATCH];
  assert.equal(sam.lastMessage, null);
  assert.equal(sam.lastMessageAt, null);
  assert.equal(sam.unread[YOU], 0);
  assert.equal(sam.unread['sam-whitfield'], 0);
  assert.equal(messages[SAM_MATCH], undefined);
});

test('seedDemo is idempotent and never clobbers an existing account', async function () {
  await resetWorld();
  assert.equal(await store.seedDemo(false), false, 'a seeded world does not reseed');

  // Even with the flag gone, a non-force seed leaves live accounts alone.
  await store.updateUser(YOU, { displayName: 'Renamed' });
  backing.delete(KEYS.seeded);
  assert.equal(await store.seedDemo(false), true);
  const you = await store.getUser(YOU);
  assert.equal(you.displayName, 'Renamed');
  assert.equal(Object.keys(raw(KEYS.swipes)).length, 13, 'relationships are not duplicated');
});

test('seedDemo(force) restores deleted seed data wholesale', async function () {
  await resetWorld();
  await store.deleteAccountData('maya-okonkwo');
  assert.equal(await store.getUser('maya-okonkwo'), null);
  assert.equal(raw(KEYS.swipes)['maya-okonkwo_demo-you'], undefined, 'her inbound like went with her');

  await store.seedDemo(true);
  const maya = await store.getUser('maya-okonkwo');
  assert.ok(maya, 'force reseed brings the profile back');
  assert.equal(Object.keys(raw(KEYS.users)).length, 32);
  assert.equal(raw(KEYS.swipes)['maya-okonkwo_demo-you'].action, 'like');
});

/* ------------------------------------------------------------------------
   2. Users: create, read, update
   ------------------------------------------------------------------------ */

test('createUser fills the full DEFAULT_USER shape and getUser round-trips it', async function () {
  await resetWorld();
  assert.equal(await store.getUser('nobody'), null);
  assert.equal(await store.getUser(''), null);

  const created = await store.createUser('alice', { email: 'alice@example.com', displayName: 'Alice' });
  assert.equal(created.uid, 'alice');
  assert.equal(created.plan, 'free');
  assert.deepEqual(created.preferences.interestedIn, ['woman', 'man', 'nonbinary', 'other']);
  assert.deepEqual(created.profile.personality,
    { openness: 50, conscientiousness: 50, extraversion: 50, agreeableness: 50, stability: 50 });
  assert.deepEqual(created.learning, { interestAffinity: {}, likeCount: 0, passCount: 0 });
  assert.equal(created.usage.date, util.todayKey());
  assert.ok(isFinite(Date.parse(created.createdAt)));

  const loaded = await store.getUser('alice');
  assert.deepEqual(loaded, created);
});

test('updateUser deep-merges, bumps updatedAt and pins uid/createdAt', async function () {
  await resetWorld();
  const created = await store.createUser('alice', { displayName: 'Alice', profile: { bio: 'original', gender: 'woman' } });
  await tick();

  // A nested patch merges: siblings survive, the patched leaf changes,
  // uid cannot be smuggled and createdAt cannot move.
  const updated = await store.updateUser('alice', {
    uid: 'evil',
    profile: { bio: 'rewritten', personality: { openness: 80 } }
  });
  assert.equal(updated.uid, 'alice');
  assert.equal(updated.createdAt, created.createdAt);
  assert.ok(updated.updatedAt > created.updatedAt, 'updatedAt moved forward');
  assert.equal(updated.profile.bio, 'rewritten');
  assert.equal(updated.profile.gender, 'woman', 'unpatched siblings survive');
  assert.equal(updated.profile.personality.openness, 80);
  assert.equal(updated.profile.personality.stability, 50, 'nested maps merge key by key');

  // Arrays replace whole, never merge.
  const replaced = await store.updateUser('alice', { profile: { interests: ['hiking'] } });
  assert.deepEqual(replaced.profile.interests, ['hiking']);
});

// The display name is the one identity field somebody else chooses: Google
// hands over whatever the account is called, and firestore.rules refuses a
// users/{uid} whose name is over 60 characters. The Firestore adapter's create
// was refused for such an account on every page load, while this adapter
// stored the name whole, so demo mode could not show the failure.
test('a display name longer than firestore.rules allows is cut to fit by every writer', async function () {
  await resetWorld();
  const long = 'Maria Fernanda de los Angeles Garcia-Rodriguez Montenegro y Bustamante';
  assert.equal(long.length, 70);

  const created = await store.createUser('alice', { email: 'alice@example.com', displayName: long });
  assert.equal(created.displayName, long.slice(0, 60));
  assert.equal((await store.getUser('alice')).displayName, long.slice(0, 60), 'and it is stored cut');

  const renamed = await store.updateUser('alice', { displayName: long });
  assert.equal(renamed.displayName, long.slice(0, 60));

  // Counted in UTF-16 units, which is what the rules' size() counts: thirty
  // emoji are sixty units and were measured as accepted, thirty-one were
  // refused. The cut never splits a surrogate pair, which would leave half a
  // character behind: one letter ahead of thirty emoji puts the sixtieth unit
  // in the middle of the last one, so that one goes whole.
  const emoji = await store.updateUser('alice', { displayName: '\u{1F600}'.repeat(31) });
  assert.equal(emoji.displayName, '\u{1F600}'.repeat(30));
  const straddling = await store.updateUser('alice', { displayName: 'x' + '\u{1F600}'.repeat(30) });
  assert.equal(straddling.displayName, 'x' + '\u{1F600}'.repeat(29));

  // A name that already fits is left exactly as it was.
  const fits = await store.updateUser('alice', { displayName: 'x'.repeat(60) });
  assert.equal(fits.displayName, 'x'.repeat(60));
});

// A name holding U+2069 then U+202E turned the rest of every line of ours that
// quoted it backwards (see withoutDirectionControls in utils.js).
// normalizeUser keeps the name, the pronouns and the place without the
// controls that set a direction, and both adapters save through it. The bio
// and messages keep them, as written: each is drawn in an element of its own.
test('a name, pronouns and a place are saved without direction controls, and a bio with them', async function () {
  await resetWorld();
  const BREAK_OUT = '\u2069\u202E';

  const created = await store.createUser('alice', { email: 'alice@example.com', displayName: 'Alice' + BREAK_OUT });
  assert.equal(created.displayName, 'Alice');
  assert.equal(raw(KEYS.users).alice.displayName, 'Alice', 'and it is stored without them');

  const saved = await store.updateUser('alice', {
    displayName: '\u202BAli\u2066ce\u2069',
    profile: {
      pronouns: 'she' + BREAK_OUT + '/her',
      bio: 'Hi' + BREAK_OUT + ' there',
      location: { label: 'Berlin' + BREAK_OUT, lat: 52.52, lng: 13.405 }
    }
  });
  assert.equal(saved.displayName, 'Alice');
  assert.equal(saved.profile.pronouns, 'she/her');
  assert.deepEqual(saved.profile.location, { label: 'Berlin', lat: 52.52, lng: 13.405 }, 'the rest of the place is left alone');
  assert.equal(saved.profile.bio, 'Hi' + BREAK_OUT + ' there', 'the bio keeps them, as written');
  const stored = raw(KEYS.users).alice;
  assert.deepEqual([stored.displayName, stored.profile.pronouns, stored.profile.location.label, stored.profile.bio],
    ['Alice', 'she/her', 'Berlin', 'Hi' + BREAK_OUT + ' there'], 'and they are stored so');

  // A place with no label is not given one.
  const unlabelled = await store.createUser('carol', { profile: { location: { lat: 1, lng: 2 } } });
  assert.deepEqual(Object.keys(unlabelled.profile.location), ['lat', 'lng']);

  // The marks stay, wherever they are in the name.
  assert.equal((await store.updateUser('alice', { displayName: '\u200FAlice\u200E\u061C' })).displayName, '\u200FAlice\u200E\u061C');

  // Taken out before the cut to the rules' 60: sixty letters with controls
  // among them keep every letter. A name of nothing but controls is empty,
  // and the pages show an empty name as they always have.
  const sixty = 'x'.repeat(30) + BREAK_OUT + 'y'.repeat(30);
  assert.equal((await store.updateUser('alice', { displayName: sixty })).displayName, 'x'.repeat(30) + 'y'.repeat(30));
  assert.equal((await store.updateUser('alice', { displayName: BREAK_OUT + BREAK_OUT })).displayName, '');
});

// firestore.rules holds a name only to a string of 60, so another account's
// client can store one with those controls in it, and so could this app
// before it took them out. Read through normalizeUser, it comes without them
// wherever the app shows it, a line of ours that quotes it without isolate()
// included, while what is stored stays as it is until its owner saves.
test('a name, pronouns and a place another client stored with direction controls are read without them', async function () {
  await resetWorld();
  const BREAK_OUT = '\u2069\u202E';
  await store.createUser('alice', { email: 'alice@example.com', displayName: 'Alice' });
  const users = raw(KEYS.users);
  users.bob = {
    uid: 'bob', email: 'bob@example.com', displayName: 'Bob' + BREAK_OUT,
    profile: { pronouns: 'he' + BREAK_OUT, location: { label: 'Oslo' + BREAK_OUT, lat: 59.91, lng: 10.75 } }
  };
  writeRaw(KEYS.users, users);

  const own = await store.getUser('bob');
  assert.deepEqual([own.displayName, own.profile.pronouns, own.profile.location.label], ['Bob', 'he', 'Oslo'], 'its own read');
  const face = (await store.getPublicProfiles(['bob'])).bob;
  assert.deepEqual([face.displayName, face.profile.pronouns, face.profile.location.label], ['Bob', 'he', 'Oslo'],
    'the face another account is shown');
  await store.recordSwipe('alice', 'bob', 'like');
  const matchId = (await store.recordSwipe('bob', 'alice', 'like')).matchId;
  assert.equal((await store.getMatch(matchId, 'alice')).other.displayName, 'Bob', 'and a conversation with it');
  assert.equal(raw(KEYS.users).bob.displayName, 'Bob' + BREAK_OUT, 'reading it wrote nothing back');

  // A message keeps them, as written.
  const sent = await store.sendMessage(matchId, 'bob', 'Hi' + BREAK_OUT + ' Alice');
  assert.equal(sent.text, 'Hi' + BREAK_OUT + ' Alice');
  assert.equal((await store.getMatch(matchId, 'alice')).lastMessage, 'Hi' + BREAK_OUT + ' Alice');
});

// A character that ends a paragraph ended the isolate around a quoted name as
// U+2069 did (see withoutDirectionControls in utils.js): "Eve" then U+2029
// and U+200F drew the conversation's header "Eve, 33" as "Eve 33 ,", saved
// through the store or written by another client. In a name, pronouns and a
// place, normalizeUser turns each such character into a space, on a save and
// on a read. A bio keeps its line breaks: it is drawn in an element of its
// own, each line in its own direction.
test('a name, pronouns and a place keep a character that ends a paragraph only as a space, saved or read, and a bio keeps its line breaks', async function () {
  await resetWorld();
  const created = await store.createUser('alice', { email: 'alice@example.com', displayName: 'Eve\u2029\u200F' });
  assert.equal(created.displayName, 'Eve \u200F');
  assert.equal(raw(KEYS.users).alice.displayName, 'Eve \u200F', 'and it is stored so');

  const bio = 'Hi\nthere\u2029friend';
  const saved = await store.updateUser('alice', {
    displayName: 'Eve\n\u200F',
    profile: { pronouns: 'she\u2029her', bio: bio, location: { label: 'Oslo\u0085Norway', lat: 59.91, lng: 10.75 } }
  });
  assert.deepEqual([saved.displayName, saved.profile.pronouns, saved.profile.location.label, saved.profile.bio],
    ['Eve \u200F', 'she her', 'Oslo Norway', bio]);
  const stored = raw(KEYS.users).alice;
  assert.deepEqual([stored.displayName, stored.profile.pronouns, stored.profile.location.label, stored.profile.bio],
    ['Eve \u200F', 'she her', 'Oslo Norway', bio], 'and they are stored so');

  // Written with them by another client, they are read with a space in their
  // place, and the document stays as it was written.
  const users = raw(KEYS.users);
  users.bob = {
    uid: 'bob', email: 'bob@example.com', displayName: 'Bob\u001C\u200F',
    profile: { pronouns: 'he\rhim', location: { label: 'Bergen\u001E', lat: 60.39, lng: 5.32 } }
  };
  writeRaw(KEYS.users, users);
  const own = await store.getUser('bob');
  assert.deepEqual([own.displayName, own.profile.pronouns, own.profile.location.label], ['Bob \u200F', 'he him', 'Bergen '], 'its own read');
  const face = (await store.getPublicProfiles(['bob'])).bob;
  assert.deepEqual([face.displayName, face.profile.pronouns, face.profile.location.label], ['Bob \u200F', 'he him', 'Bergen '],
    'the face another account is shown');
  assert.equal(raw(KEYS.users).bob.displayName, 'Bob\u001C\u200F', 'reading it wrote nothing back');
});

// A character that separates segments of a line, a tab, U+000B or U+001F,
// split a name written right to left in two inside the isolate around it:
// "נועה" then U+000B and " ל." read "ל . נועה" in the profile's header and in
// Settings' list of reports (see withoutDirectionControls in utils.js). In a
// name, pronouns and a place, normalizeUser turns each into a space, on a
// save and on a read, as it does each character that ends a paragraph. A
// bio keeps them, as written.
test('a name, pronouns and a place keep a character that separates segments of a line only as a space, saved or read, and a bio keeps them', async function () {
  await resetWorld();
  const created = await store.createUser('alice', { email: 'alice@example.com', displayName: 'נועה\u000B ל.' });
  assert.equal(created.displayName, 'נועה  ל.');
  assert.equal(raw(KEYS.users).alice.displayName, 'נועה  ל.', 'and it is stored so');

  const bio = 'Hi\tthere\u000Bfriend\u001F';
  const saved = await store.updateUser('alice', {
    displayName: 'Eve\t\u200F',
    profile: { pronouns: 'she\u001Fher', bio: bio, location: { label: 'תל אביב\t, Israel', lat: 32.08, lng: 34.78 } }
  });
  assert.deepEqual([saved.displayName, saved.profile.pronouns, saved.profile.location.label, saved.profile.bio],
    ['Eve \u200F', 'she her', 'תל אביב , Israel', bio]);
  const stored = raw(KEYS.users).alice;
  assert.deepEqual([stored.displayName, stored.profile.pronouns, stored.profile.location.label, stored.profile.bio],
    ['Eve \u200F', 'she her', 'תל אביב , Israel', bio], 'and they are stored so');

  // Written with them by another client, they are read with a space in their
  // place, and the document stays as it was written.
  const users = raw(KEYS.users);
  users.bob = {
    uid: 'bob', email: 'bob@example.com', displayName: 'Bob\u000B\u200F',
    profile: { pronouns: 'he\thim', location: { label: '\u001F', lat: 60.39, lng: 5.32 } }
  };
  writeRaw(KEYS.users, users);
  const own = await store.getUser('bob');
  assert.deepEqual([own.displayName, own.profile.pronouns, own.profile.location.label], ['Bob \u200F', 'he him', ' '], 'its own read');
  const face = (await store.getPublicProfiles(['bob'])).bob;
  assert.deepEqual([face.displayName, face.profile.pronouns, face.profile.location.label], ['Bob \u200F', 'he him', ' '],
    'the face another account is shown');
  assert.deepEqual([raw(KEYS.users).bob.displayName, raw(KEYS.users).bob.profile.location.label], ['Bob\u000B\u200F', '\u001F'],
    'reading it wrote nothing back');
});

// updateUser writes a document that is not there yet: Settings and Plans only
// need a signed-in account, so they save through it while auth.js is holding
// an in-memory stand-in for a document whose create failed. It used to start
// from `{ uid }` alone and store email '' — and firestore.rules freezes email
// on every later update, so auth.js's repair of it was refused for good.
test('updateUser on a missing document starts from the signed-in account\'s identity', async function () {
  await resetWorld();
  const prior = window.ZC.auth;
  window.ZC.auth = { current: { uid: 'uma', email: 'uma@example.com', displayName: 'Uma' } };
  try {
    const made = await store.updateUser('uma', { profileComplete: true });
    assert.equal(made.email, 'uma@example.com');
    assert.equal(made.displayName, 'Uma');
    assert.equal(made.profileComplete, true);
    assert.equal((await store.getUser('uma')).email, 'uma@example.com', 'and it is stored that way');

    // The patch still wins over the seed, as it does over a stored value.
    const named = await store.updateUser('val', { displayName: 'Val' });
    assert.equal(named.displayName, 'Val');

    // Another account's uid takes nothing from the one signed in.
    assert.equal(named.email, '');
    const other = await store.updateUser('vic', { profileComplete: true });
    assert.equal(other.email, '');
    assert.equal(other.displayName, '');

    // And a document that exists keeps the identity it has.
    await store.createUser('wes', { email: 'wes@example.com', displayName: 'Wes' });
    window.ZC.auth = { current: { uid: 'wes', email: 'other@example.com', displayName: 'Other' } };
    const kept = await store.updateUser('wes', { profileComplete: true });
    assert.equal(kept.email, 'wes@example.com');
    assert.equal(kept.displayName, 'Wes');
  } finally {
    window.ZC.auth = prior;
  }
});

// The profile page used to save a birthdate typed with a two-digit year: the
// date box holds 03/14/92 as 0092-03-14, and util.toDate read a year below 100
// as 1900 to 1999, so it was saved with the age of a 1992 birth, and every read
// derived that age again, a year more after each birthday. toDate now takes the
// year as written, which gives no age, and normalizeUser then kept whatever age
// the record held: the one from the year it was saved, until its owner typed the
// year in full.
test('a birthdate stored with a two-digit year is read as the page that saved it read it, up to 120', async function () {
  await resetWorld();
  const users = raw(KEYS.users);
  // Stored a year or more ago, at an age that is no longer the one it gives.
  users.alice = { uid: 'alice', displayName: 'Alice', profile: { birthdate: '0092-03-14', age: 30 } };
  // 1900 to 1908 are where the short-year bug put people born from 2000 to
  // 2008, at 118 to 120. Read that way this one is past 120, an age the rules
  // refuse on every write of the document, so the age it was stored at stands.
  users.bob = { uid: 'bob', displayName: 'Bob', profile: { birthdate: '0005-01-01', age: 120 } };
  writeRaw(KEYS.users, users);

  const alice = await store.getUser('alice');
  assert.equal(alice.profile.age, util.ageFromBirthdate('1992-03-14'), 'read as 1992, as it was saved');
  assert.equal(alice.profile.birthdate, '0092-03-14', 'the year itself is left for its owner to type in full');
  assert.equal(util.ageFromBirthdate('0092-03-14'), null, 'which the page asks for: as written, it gives no age');

  const as1905 = util.ageFromBirthdate('1905-01-01');
  assert.ok(as1905 === null || as1905 > 120, 'the fixture gives no age the rules accept read as 1905: ' + as1905);
  assert.equal((await store.getUser('bob')).profile.age, 120);
});

/* ------------------------------------------------------------------------
   3. learning.interestAffinity is atomic (the pruning regression)
   ------------------------------------------------------------------------ */

test('updateUser replaces learning.interestAffinity wholesale, so pruned keys stay gone', async function () {
  await resetWorld();
  await store.createUser('alice', {
    learning: { interestAffinity: { hiking: 0.5, vinyl: 0.02 }, likeCount: 3, passCount: 1 }
  });

  // The engine prunes decayed tags; a merge would resurrect `vinyl` here.
  const updated = await store.updateUser('alice', { learning: { interestAffinity: { hiking: 0.6 } } });
  assert.deepEqual(updated.learning.interestAffinity, { hiking: 0.6 });
  assert.equal(Object.prototype.hasOwnProperty.call(updated.learning.interestAffinity, 'vinyl'), false,
    'the pruned key must not come back');
  assert.equal(updated.learning.likeCount, 3, 'the rest of learning still merges');
});

/* ------------------------------------------------------------------------
   4. Swipes and matches
   ------------------------------------------------------------------------ */

test('recordSwipe: no reciprocal means no match, pass never matches, mutual like matches', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.createUser('cara', {});

  // A one-sided like is just a swipe.
  const oneWay = await store.recordSwipe('alice', 'bob', 'like');
  assert.deepEqual(oneWay, { matched: false, matchId: null, created: false });

  // A pass over an incoming like still never matches.
  await store.recordSwipe('cara', 'alice', 'like');
  const passed = await store.recordSwipe('alice', 'cara', 'pass');
  assert.equal(passed.matched, false);

  // The reciprocal like creates the match under the sorted pair id,
  // with both unread counters at zero.
  const matched = await store.recordSwipe('bob', 'alice', 'like');
  assert.equal(matched.matched, true);
  assert.equal(matched.matchId, 'alice_bob');
  assert.equal(matched.created, true);
  const doc = raw(KEYS.matches).alice_bob;
  assert.deepEqual(doc.users, ['alice', 'bob']);
  assert.deepEqual(doc.unread, { bob: 0, alice: 0 });
  assert.equal(doc.lastMessage, null);

  // The facade refuses malformed swipes outright.
  await assert.rejects(store.recordSwipe('alice', 'alice', 'like'), /yourself/);
  await assert.rejects(store.recordSwipe('', 'bob', 'like'), /both people/);
});

test('recordSwipe is idempotent and super counts as positive', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});

  // A recorded decision stands: re-recording never overwrites the action.
  await store.recordSwipe('alice', 'bob', 'pass');
  const rerecorded = await store.recordSwipe('alice', 'bob', 'like');
  assert.equal(rerecorded.matched, false, 'the stored pass still wins');
  const mine = await store.getSwipes('alice');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].action, 'pass');

  // A super like is positive on both sides of the reciprocity check.
  await store.recordSwipe('alice', 'cara', 'super');
  await store.createUser('cara', {});
  const matched = await store.recordSwipe('cara', 'alice', 'like');
  assert.equal(matched.matched, true);
  assert.equal(matched.created, true);

  // Re-recording a matched swipe re-reports the match without duplicating it.
  const again = await store.recordSwipe('cara', 'alice', 'super');
  assert.equal(again.matched, true);
  assert.equal(again.created, false, 'no second match document');
  assert.equal((await store.getSwipes('cara'))[0].action, 'like', 'the original action is preserved');
});

test('recordSwipe says when a decision already stood, and which one', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.createUser('cara', {});

  // Writing nothing is only half of standing by a decision. The deck has to be
  // told, or it counts the like it just announced and folds it into the
  // learning map — for a swipe that was never recorded.
  const fresh = await store.recordSwipe('alice', 'bob', 'pass');
  assert.equal(fresh.existing, undefined, 'a swipe that was written is not an earlier one');
  const again = await store.recordSwipe('alice', 'bob', 'like');
  assert.equal(again.existing, true, 'the second swipe found the first');
  assert.equal(again.action, 'pass', 'and says the pass is what stands');
  assert.equal(again.matched, false);

  // The same when the earlier decision made a match: the match is reported,
  // and so is the fact that this swipe added nothing to it.
  await store.recordSwipe('cara', 'alice', 'like');
  const matched = await store.recordSwipe('alice', 'cara', 'super');
  assert.equal(matched.existing, undefined);
  const rematched = await store.recordSwipe('alice', 'cara', 'pass');
  assert.deepEqual(rematched, {
    matched: true, matchId: matched.matchId, created: false, existing: true, action: 'super'
  });
  assert.deepEqual((await store.getSwipes('alice')).map(function (s) { return s.action; }).sort(), ['pass', 'super']);

  // Writing no swipe is not writing nothing. A mutual pair whose match
  // document is missing, which is what a failed match check leaves, gets it
  // from the swipe that finds the pair decided.
  const matches = raw(KEYS.matches);
  delete matches[matched.matchId];
  writeRaw(KEYS.matches, matches);
  const healed = await store.recordSwipe('alice', 'cara', 'pass');
  assert.deepEqual(healed, {
    matched: true, matchId: matched.matchId, created: true, existing: true, action: 'super'
  });
  assert.ok(raw(KEYS.matches)[matched.matchId], 'the match document is back');
});

test('a block outranks a mutual like, and says so as a plain no-match', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.recordSwipe('bob', 'alice', 'like');
  await store.updateUser('bob', { blocked: ['alice'] });

  // Everything except the block says this is a match. The answer is "no match"
  // rather than an error, because the person who was blocked must not be told
  // that they were — an error nobody else gets would tell them.
  const out = await store.recordSwipe('alice', 'bob', 'like');
  assert.deepEqual(out, { matched: false, matchId: null, created: false });
  assert.equal(await store.getMatch(['alice', 'bob'].sort().join('_'), 'alice'), null);

  // The swipe itself is stored: the deck must not put the card back.
  assert.equal((await store.getSwipes('alice')).length, 1);

  // The Firestore adapter cannot make this decision — the block list is private
  // and its client never sees it — so `firestore.rules` refuses the match write
  // and the adapter turns that refusal into the same answer. The two agree by
  // arriving from opposite ends, which is the only agreement available here.
  await store.updateUser('bob', { blocked: [] });
  const now = await store.recordSwipe('alice', 'bob', 'like');
  assert.equal(now.matched, true, 'unblocking lets the same pair match');
});

test('undoSwipe removes a swipe nobody has answered yet', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.recordSwipe('alice', 'bob', 'like');

  const undone = await store.undoSwipe('alice', 'bob');
  assert.deepEqual(undone, { ok: true });
  assert.equal((await store.getSwipes('alice')).length, 0);

  // Undoing again is a clean no-op rather than an error: the deck can ask
  // twice, and there is nothing left to protect.
  assert.deepEqual(await store.undoSwipe('alice', 'bob'), { ok: true });
});

test('undoSwipe refuses once the pair have matched, and deletes nothing', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.recordSwipe('alice', 'bob', 'like');
  const matched = await store.recordSwipe('bob', 'alice', 'like');
  await store.sendMessage(matched.matchId, 'bob', 'hello there');

  // This assertion used to run the other way — the rewind removed the match
  // and the conversation went with it — which was the defect written down as
  // a requirement. A match is two people's, and only one of them is holding
  // the rewind button; the other is not asked and is not told.
  assert.deepEqual(await store.undoSwipe('bob', 'alice'), { ok: false, reason: 'matched' });
  assert.equal((await store.getSwipes('bob')).length, 1, 'the swipe stands');
  assert.notEqual(await store.getMatch(matched.matchId, 'alice'), null, 'the match stands');
  assert.equal(raw(KEYS.messages)[matched.matchId].length, 1, 'and so does what was said in it');
  assert.equal((await store.getSwipes('alice')).length, 1, 'the other side\'s swipe stands');
});

test('an unmatch stays ended: no stale swipe or note on either side brings it back', async function () {
  // `unmatch` used to delete the match and leave both likes under it, and every
  // path that finds a mutual pair with no match document writes one: a deck tab
  // that loaded before the like, on any key, a pass included, because the like
  // on record is the decision that stands; the other person's tab doing the
  // same; a pending-match note on a device the unmatch did not run on. The
  // dialog had just said "this cannot be undone".
  await resetWorld();
  const DEVIN = 'devin-alvarez';
  assert.deepEqual(await store.unmatch(DEVIN_MATCH, YOU), { ok: true, removed: true });

  const staleMine = await store.recordSwipe(YOU, DEVIN, 'pass');
  assert.equal(staleMine.matched, false, 'a stale tab of the person who ended it matches nothing: ' +
    JSON.stringify(staleMine));
  assert.equal(raw(KEYS.matches)[DEVIN_MATCH], undefined, 'and writes no match document');

  const staleTheirs = await store.recordSwipe(DEVIN, YOU, 'like');
  assert.equal(staleTheirs.matched, false, 'nor does a stale tab of the other person\'s');
  assert.equal(staleTheirs.action, 'like', 'whose own like still stands');

  // One browser stands in for the other devices, so the notes go down after the
  // unmatch, which spent this device's.
  seedPendingMatch(YOU, DEVIN);
  seedPendingMatch(DEVIN, YOU);
  await store.reconcileMatches(YOU);
  await store.reconcileMatches(DEVIN);
  assert.equal(raw(KEYS.matches)[DEVIN_MATCH], undefined, 'nor a note on another device, on either side');

  // What stops all of them: the decision on record for the person who ended it
  // is a pass now, so the pair is no longer mutual.
  const swipes = raw(KEYS.swipes);
  assert.equal(swipes[YOU + '_' + DEVIN].action, 'pass', 'the ender\'s own decision is now a pass');
  assert.equal(swipes[DEVIN + '_' + YOU].action, 'like', 'and the other person\'s is left as they made it');

  // Neither deck offers the other again, and neither is left waiting for an answer.
  const uidsOf = function (list) { return list.map(function (u) { return u.uid; }); };
  assert.equal(uidsOf(await store.listCandidates(YOU, {})).indexOf(DEVIN), -1, 'not back in the ender\'s deck');
  assert.equal(uidsOf(await store.listCandidates(DEVIN, {})).indexOf(YOU), -1, 'nor in the other deck');
  assert.equal(uidsOf(await store.getLikesReceived(YOU)).indexOf(DEVIN), -1, 'their like is answered');
  assert.equal(uidsOf(await store.getLikesReceived(DEVIN)).indexOf(YOU), -1, 'and there is no like of the ender\'s to answer');

  // Only a fresh decision of the ender's can: the pass rewound, then a like.
  assert.deepEqual(await store.undoSwipe(YOU, DEVIN), { ok: true });
  const fresh = await store.recordSwipe(YOU, DEVIN, 'like');
  assert.equal(fresh.matched && fresh.created, true, 'a like after a rewind matches again');
});

/* ------------------------------------------------------------------------
   5. Discovery
   ------------------------------------------------------------------------ */

test('listCandidates excludes self, swiped and blocks either way, honours limit, sorts by activity', async function () {
  await resetWorld();
  const out = await store.listCandidates(YOU, {});

  // 32 seeded users minus demo-you and the two conversation partners it
  // already swiped right on.
  assert.equal(out.length, 29);
  const uids = out.map(function (u) { return u.uid; });
  assert.equal(uids.indexOf(YOU), -1, 'never yourself');
  assert.equal(uids.indexOf('devin-alvarez'), -1, 'already swiped');
  assert.equal(uids.indexOf('sam-whitfield'), -1, 'already swiped');
  assert.notEqual(uids.indexOf('maya-okonkwo'), -1, 'her inbound like does not hide her');

  // Most recently active first.
  for (let i = 1; i < out.length; i += 1) {
    assert.ok(Date.parse(out[i].lastActiveAt) <= Date.parse(out[i - 1].lastActiveAt), 'activity sort holds');
  }

  // Blocks cut both ways.
  await store.updateUser(YOU, { blocked: ['maya-okonkwo'] });
  await store.updateUser('priya-raghunathan', { blocked: [YOU] });
  const filtered = await store.listCandidates(YOU, {});
  assert.equal(filtered.length, 27);
  assert.equal(filtered.map(function (u) { return u.uid; }).indexOf('maya-okonkwo'), -1);
  assert.equal(filtered.map(function (u) { return u.uid; }).indexOf('priya-raghunathan'), -1);

  // The limit caps the page.
  assert.equal((await store.listCandidates(YOU, { limit: 5 })).length, 5);
});

test('listCandidates leaves eligibility filtering to the engine, which hard-fails those profiles', async function () {
  await resetWorld();
  // The demo adapter deliberately returns non-discoverable, incomplete and
  // mutually ineligible profiles — "ranking is the engine's job" — so the
  // pair store→engine is what actually keeps them off the deck. Prove both
  // halves of that contract.
  await store.createUser('nd-user', {
    profileComplete: true,
    profile: { age: 30, gender: 'woman' },
    preferences: { discoverable: false }
  });
  await store.createUser('inc-user', {});
  await store.createUser('gender-user', {
    profileComplete: true,
    profile: { age: 30, gender: 'man' },
    preferences: { interestedIn: ['man'] } // demo-you is a woman → mutual fail
  });
  await store.createUser('age-user', {
    profileComplete: true,
    profile: { age: 21, gender: 'man' } // below demo-you's ageMin of 25
  });

  const uids = (await store.listCandidates(YOU, {})).map(function (u) { return u.uid; });
  ['nd-user', 'inc-user', 'gender-user', 'age-user'].forEach(function (uid) {
    assert.notEqual(uids.indexOf(uid), -1, uid + ' passes through the adapter untouched');
  });

  const me = await store.getUser(YOU);
  const four = await Promise.all(['nd-user', 'inc-user', 'gender-user', 'age-user'].map(function (uid) {
    return store.getUser(uid);
  }));
  const fails = {};
  M.rankCandidates(me, four, { includeHardFails: true }).forEach(function (result) {
    fails[result.uid] = result.hardFail;
  });
  assert.equal(fails['nd-user'], 'not-discoverable');
  assert.equal(fails['inc-user'], 'incomplete');
  assert.equal(fails['gender-user'], 'gender');
  assert.equal(fails['age-user'], 'age');
});

test('listCandidates gives the places at its limit to people in reach before people out of it', async function () {
  await resetWorld();
  // The Firestore walk's measurement, through this adapter: a viewer in
  // Portland with a 50 km limit, sixty people in New York active more recently
  // than five in Portland. The cut at the limit went to the sixty, and the deck
  // the engine ranked from them held nobody from Portland.
  await store.updateUser(YOU, { preferences: { maxDistanceKm: 50 } });
  const now = Date.now();
  const activeAt = {};
  async function person(uid, location, minutesAgo) {
    await store.createUser(uid, {
      profileComplete: true,
      profile: { age: 30, gender: 'man', location: location },
      preferences: { interestedIn: ['woman'], maxDistanceKm: 500 }
    });
    activeAt[uid] = new Date(now - minutesAgo * 60000).toISOString();
  }
  const far = [];
  const near = [];
  for (let i = 0; i < 60; i += 1) {
    far.push('far-' + i);
    await person('far-' + i, { label: 'New York, NY', lat: 40.71, lng: -74.01 }, i);
  }
  for (let i = 0; i < 5; i += 1) {
    near.push('near-' + i);
    await person('near-' + i, { label: 'Portland, OR', lat: 45.52, lng: -122.68 }, 3 * 24 * 60 + i);
  }
  // createUser stamps everybody as active now; the order is the point here.
  const users = raw(KEYS.users);
  Object.keys(activeAt).forEach(function (uid) { users[uid].lastActiveAt = activeAt[uid]; });
  writeRaw(KEYS.users, users);

  const deck = await store.listCandidates(YOU, { limit: 60 });
  const uids = deck.map(function (u) { return u.uid; });
  assert.equal(deck.length, 60, 'the limit still caps the page');
  near.forEach(function (uid) { assert.notEqual(uids.indexOf(uid), -1, uid + ' is in reach and has a place'); });
  for (let i = 1; i < deck.length; i += 1) {
    assert.ok(Date.parse(deck[i].lastActiveAt) <= Date.parse(deck[i - 1].lastActiveAt), 'activity sort holds');
  }
  const ranked = M.rankCandidates(await store.getUser(YOU), deck, { now: new Date().toISOString() })
    .map(function (result) { return result.uid; });
  near.forEach(function (uid) { assert.notEqual(ranked.indexOf(uid), -1, uid + ' reaches the ranked deck'); });

  // Nobody is dropped here, only placed behind: with room for everyone, the
  // sixty come back too, for the engine to rule out.
  const all = (await store.listCandidates(YOU, { limit: 500 })).map(function (u) { return u.uid; });
  far.concat(near).forEach(function (uid) {
    assert.notEqual(all.indexOf(uid), -1, uid + ' still passes through while there is room');
  });
});

test('getLikesReceived lists unanswered inbound likes and drops answered or blocked ones', async function () {
  await resetWorld();
  const likers = await store.getLikesReceived(YOU);

  // 9 seeded inbound likes; devin and sam were already answered at seed time.
  assert.equal(likers.length, 9);
  const uids = likers.map(function (u) { return u.uid; });
  assert.notEqual(uids.indexOf('fatima-bennani'), -1);
  assert.notEqual(uids.indexOf('maya-okonkwo'), -1);
  assert.equal(uids.indexOf('devin-alvarez'), -1, 'a matched liker is answered');

  // Answering a like removes it — and, being reciprocal, creates the match.
  const answered = await store.recordSwipe(YOU, 'maya-okonkwo', 'like');
  assert.equal(answered.matched, true);
  const after = await store.getLikesReceived(YOU);
  assert.equal(after.length, 8);
  assert.equal(after.map(function (u) { return u.uid; }).indexOf('maya-okonkwo'), -1);

  // Blocking a liker hides them too.
  await store.updateUser(YOU, { blocked: ['fatima-bennani'] });
  assert.equal((await store.getLikesReceived(YOU)).length, 7);
});

/* ------------------------------------------------------------------------
   6. Messaging
   ------------------------------------------------------------------------ */

test('sendMessage appends, denormalises the preview and bumps only the other side\'s unread', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.recordSwipe('alice', 'bob', 'like');
  const matchId = (await store.recordSwipe('bob', 'alice', 'like')).matchId;

  const sent = await store.sendMessage(matchId, 'alice', '  hello bob  ');
  assert.equal(sent.text, 'hello bob', 'text is trimmed');
  assert.equal(sent.from, 'alice');
  await store.sendMessage(matchId, 'alice', 'still there?');

  const bobsView = await store.getMatch(matchId, 'bob');
  assert.equal(bobsView.unread, 2, 'the recipient owes two reads');
  assert.equal(bobsView.lastMessage, 'still there?');
  assert.ok(isFinite(Date.parse(bobsView.lastMessageAt)));
  assert.equal((await store.getMatch(matchId, 'alice')).unread, 0, 'the sender owes none');

  // markRead zeroes the reader's counter and only theirs.
  assert.equal(await store.markRead(matchId, 'bob'), true);
  assert.equal((await store.getMatch(matchId, 'bob')).unread, 0);
  assert.equal(await store.markRead('no-such-match', 'bob'), false);
});

test('getMessages orders ascending and keeps the newest under a limit; input rules hold', async function () {
  await resetWorld();

  // The seeded conversation is the ordering fixture.
  const thread = await store.getMessages(DEVIN_MATCH, {});
  assert.equal(thread.length, 6);
  for (let i = 1; i < thread.length; i += 1) {
    assert.ok(Date.parse(thread[i].createdAt) >= Date.parse(thread[i - 1].createdAt));
  }

  // A limit keeps the newest messages, still ascending.
  const tail = await store.getMessages(DEVIN_MATCH, { limit: 2 });
  assert.equal(tail.length, 2);
  assert.deepEqual(tail.map(function (m) { return m.text; }),
    thread.slice(4).map(function (m) { return m.text; }));

  // Whitespace-only is rejected; oversized text is capped at 1000 chars.
  await assert.rejects(store.sendMessage(DEVIN_MATCH, YOU, '   \n  '), /empty/);
  await assert.rejects(store.sendMessage('no-such-match', YOU, 'hi'), /no longer exists/);
  const long = await store.sendMessage(DEVIN_MATCH, YOU, 'x'.repeat(1200));
  assert.equal(long.text.length, 1000);
});

/* ------------------------------------------------------------------------
   7. Usage and limits
   ------------------------------------------------------------------------ */

test('getUsage resets a stale date and persists the reset', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.updateUser('alice', { usage: { date: '2020-01-01', likes: 9, superLikes: 1, rewinds: 2 } });

  const usage = await store.getUsage('alice');
  assert.deepEqual(usage, { date: util.todayKey(), likes: 0, superLikes: 0, rewinds: 0 });
  const stored = (await store.getUser('alice')).usage;
  assert.equal(stored.date, util.todayKey(), 'the reset was written back');
  assert.equal(stored.likes, 0);
});

test('bumpUsage and canSpend enforce the free plan; premium lifts the limits', async function () {
  await resetWorld();
  await store.createUser('alice', {});

  assert.equal((await store.bumpUsage('alice', 'likes')).likes, 1);
  assert.equal((await store.bumpUsage('alice', 'likes', 3)).likes, 4);
  const likes = await store.canSpend('alice', 'likes');
  assert.deepEqual(likes, { allowed: true, remaining: 21, limit: 25, plan: 'free' });

  // An unknown field is ignored, never a crash.
  assert.equal((await store.bumpUsage('alice', 'bogus')).likes, 4);

  // One super like per day on free; zero rewinds, ever.
  await store.bumpUsage('alice', 'superLikes');
  const supers = await store.canSpend('alice', 'superLikes');
  assert.equal(supers.allowed, false);
  assert.equal(supers.remaining, 0);
  const rewinds = await store.canSpend('alice', 'rewinds');
  assert.equal(rewinds.allowed, false);
  assert.equal(rewinds.limit, 0);

  // Exhaust the daily likes, then upgrade: premium is unlimited.
  await store.updateUser('alice', { usage: { date: util.todayKey(), likes: 25, superLikes: 1, rewinds: 0 } });
  assert.equal((await store.canSpend('alice', 'likes')).allowed, false);
  await store.updateUser('alice', { plan: 'premium' });
  const upgraded = await store.canSpend('alice', 'likes');
  assert.equal(upgraded.allowed, true);
  assert.equal(upgraded.limit, Infinity);
  assert.equal(upgraded.plan, 'premium');
  assert.equal((await store.canSpend('alice', 'rewinds')).allowed, true);
});

test('canSpendAll answers every counter exactly as canSpend does, one field at a time', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.bumpUsage('alice', 'likes', 4);
  await store.bumpUsage('alice', 'superLikes');

  // The deck asks for all three at once so it can paint the hint, the banner
  // and the buttons together. The batch exists to make that one read of
  // `users/{uid}` instead of six — which is only worth having if the cheap
  // answer is the SAME answer, so that is what this pins. `store-tests/specs/
  // 20-spend-cost.store.js` counts the reads; agreement is checkable here,
  // against the demo adapter, with no emulator in the room.
  const fields = ['likes', 'superLikes', 'rewinds'];
  const batch = await store.canSpendAll('alice');
  assert.deepEqual(Object.keys(batch).sort(), fields.slice().sort());
  for (const field of fields) {
    assert.deepEqual(batch[field], await store.canSpend('alice', field), field);
  }

  // And through the plan, because the batch reads it once for all three.
  await store.updateUser('alice', { plan: 'premium' });
  const premium = await store.canSpendAll('alice');
  assert.equal(premium.rewinds.allowed, true, 'premium lifts the rewind limit in the batch too');
  assert.equal(premium.likes.plan, 'premium');
  for (const field of fields) {
    assert.deepEqual(premium[field], await store.canSpend('alice', field), field);
  }
});

test('canSpendAll rolls a stale day over, and persists the reset it reports', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.updateUser('alice', { usage: { date: '2020-01-01', likes: 25, superLikes: 1, rewinds: 0 } });

  const batch = await store.canSpendAll('alice');
  assert.equal(batch.likes.remaining, 25, 'yesterday at the ceiling does not survive midnight');
  assert.equal(batch.superLikes.remaining, 1);

  // The reset is persisted, not just reported — the same promise getUsage makes.
  const stored = (await store.getUser('alice')).usage;
  assert.equal(stored.date, util.todayKey());
  assert.equal(stored.likes, 0);
});

test('canSpendAll answers for an account that does not exist, as canSpend does', async function () {
  await resetWorld();
  const batch = await store.canSpendAll('nobody');
  assert.deepEqual(batch.likes, await store.canSpend('nobody', 'likes'));
  assert.equal(batch.likes.plan, 'free');
  assert.equal(batch.likes.remaining, 25);
  assert.equal(await store.getUser('nobody'), null, 'and invents no account on the way');
});

// The deck builds a swipe's learning on the table as stored, read by the same
// call it makes for its budgets after every swipe, rather than on the copy it
// loaded with, which another tab or device may have saved over since.
test('canSpendAll hands back the stored affinity table from the same read, only when asked', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.saveLearning('alice', { interestAffinity: { hiking: 0.25 }, likeCount: 3, passCount: 1 });
  const plain = await store.canSpendAll('alice');
  assert.equal('learning' in plain, false, 'not asked for, not there');
  const asked = await store.canSpendAll('alice', { learning: true });
  assert.equal(asked.learning.likeCount, 3);
  assert.equal(asked.learning.passCount, 1);
  assert.equal(asked.learning.interestAffinity.hiking, 0.25);
  assert.deepEqual(asked.likes, plain.likes, 'beside the same budgets');
  asked.learning.likeCount = 99;
  assert.equal((await store.getUser('alice')).learning.likeCount, 3, 'a copy, not the stored table');
  assert.equal((await store.canSpendAll('nobody', { learning: true })).learning, null, 'no account, no table');
});

/* ------------------------------------------------------------------------
   8. Reports
   ------------------------------------------------------------------------ */

test('reportUser writes a deterministic doc, keeps the first filing, rejects bad input', async function () {
  await resetWorld();
  const filed = await store.reportUser(YOU, 'maya-okonkwo', 'harassment', '  first filing  ');
  assert.deepEqual(filed, { ok: true, id: 'demo-you_maya-okonkwo', duplicate: false });

  const doc = raw(KEYS.reports)['demo-you_maya-okonkwo'];
  assert.equal(doc.from, YOU);
  assert.equal(doc.about, 'maya-okonkwo');
  assert.equal(doc.reason, 'harassment');
  assert.equal(doc.details, 'first filing', 'details are trimmed');
  assert.ok(isFinite(Date.parse(doc.createdAt)));

  // Re-reporting the same person flags the duplicate and changes nothing.
  const dup = await store.reportUser(YOU, 'maya-okonkwo', 'other', 'second attempt');
  assert.equal(dup.duplicate, true);
  const kept = raw(KEYS.reports)['demo-you_maya-okonkwo'];
  assert.equal(kept.reason, 'harassment');
  assert.equal(kept.details, 'first filing');

  // Details cap at 500 chars; bad reason and self-reports never land.
  await store.reportUser(YOU, 'theo-lindqvist', 'other', 'd'.repeat(600));
  assert.equal(raw(KEYS.reports)['demo-you_theo-lindqvist'].details.length, 500);
  await assert.rejects(store.reportUser(YOU, 'rin-matsuda', 'not-a-reason', ''), /reason/);
  await assert.rejects(store.reportUser(YOU, YOU, 'harassment', ''), /yourself/);
  assert.equal(Object.keys(raw(KEYS.reports)).length, 2);
});

test('getMyReports sorts newest first and returns copies; retractReport removes exactly once', async function () {
  await resetWorld();
  await store.reportUser(YOU, 'maya-okonkwo', 'harassment', 'older');
  await store.reportUser(YOU, 'theo-lindqvist', 'other', 'newer');
  await store.reportUser('maya-okonkwo', 'theo-lindqvist', 'other', 'not mine');

  // Pin the stamps so the sort is deterministic rather than same-millisecond.
  const reports = raw(KEYS.reports);
  reports['demo-you_maya-okonkwo'].createdAt = '2026-01-01T00:00:00.000Z';
  reports['demo-you_theo-lindqvist'].createdAt = '2026-02-01T00:00:00.000Z';
  writeRaw(KEYS.reports, reports);

  const mine = await store.getMyReports(YOU);
  assert.equal(mine.length, 2, 'only my own filings');
  assert.deepEqual(mine.map(function (r) { return r.about; }), ['theo-lindqvist', 'maya-okonkwo']);
  assert.deepEqual(await store.getMyReports(''), [], 'no uid, no reports');

  // The returned docs are clones — mutating one never reaches storage.
  mine[0].details = 'vandalised';
  assert.equal((await store.getMyReports(YOU))[0].details, 'newer');

  // Retract once: removed. Retract again: a clean miss, not an error.
  assert.deepEqual(await store.retractReport(YOU, 'maya-okonkwo'), { ok: true, removed: true });
  assert.deepEqual(await store.retractReport(YOU, 'maya-okonkwo'), { ok: true, removed: false });
  assert.equal((await store.getMyReports(YOU)).length, 1);
  await assert.rejects(store.retractReport(YOU, ''), /both accounts/);
});

test('reports that cannot be read are reported as a failure, not listed as none filed', async function () {
  // The settings page draws an empty list as "You have not reported anyone." —
  // on the one panel that is also the only way to retract a report. Reading the
  // store through the forgiving helper turned an unreadable entry into exactly
  // that list. Both ways storage fails are tried: a read that throws, and an
  // entry that is not JSON.
  await resetWorld();
  await store.reportUser(YOU, 'maya-okonkwo', 'harassment', 'filed');
  assert.equal((await store.getMyReports(YOU)).length, 1, 'healthy, to begin with');

  const realGetItem = localStorageShim.getItem;
  localStorageShim.getItem = function (key) {
    if (key === KEYS.reports) throw new Error('storage is unavailable');
    return realGetItem.apply(this, arguments);
  };
  try {
    await assert.rejects(store.getMyReports(YOU), /storage is unavailable/, 'a read that throws rejects');
  } finally {
    localStorageShim.getItem = realGetItem;
  }
  assert.equal((await store.getMyReports(YOU)).length, 1, 'and the report was there all along');

  backing.set(KEYS.reports, '{not json at all');
  await assert.rejects(store.getMyReports(YOU), 'a corrupt entry rejects');
});

test('retracting a report from a store that cannot be read fails, rather than calling it gone', async function () {
  // settings.js shows {removed: false} as "That report had already been
  // removed." Through the forgiving helper an unreadable store answered exactly
  // that while the report was still filed — the claim 14-reports forbids the
  // Firestore adapter to make.
  await resetWorld();
  await store.reportUser(YOU, 'maya-okonkwo', 'harassment', 'filed');
  const realGetItem = localStorageShim.getItem;
  localStorageShim.getItem = function (key) {
    if (key === KEYS.reports) throw new Error('storage is unavailable');
    return realGetItem.apply(this, arguments);
  };
  try {
    await assert.rejects(store.retractReport(YOU, 'maya-okonkwo'), /storage is unavailable/);
  } finally {
    localStorageShim.getItem = realGetItem;
  }
  assert.equal((await store.getMyReports(YOU)).length, 1, 'the report is still filed');
  assert.deepEqual(await store.retractReport(YOU, 'maya-okonkwo'), { ok: true, removed: true },
    'and withdrawing it works once storage is back');
});

test('the export\'s three reads reject on a store they cannot read, rather than answer with nothing', async function () {
  // settings.js writes what getSwipes, getMatches and getMessages return into a
  // file as the whole record, and says whether it is complete. Through the
  // forgiving helpers an unreadable entry came back as no swipes, no matches or
  // an empty conversation: an export missing all of it, saying nothing.
  await resetWorld();
  await store.recordSwipe(YOU, 'theo-lindqvist', 'pass');
  assert.ok((await store.getSwipes(YOU)).length > 0, 'swipes, to begin with');
  assert.ok((await store.getMatches(YOU)).length > 0, 'matches, to begin with');
  assert.ok((await store.getMessages(DEVIN_MATCH, {})).length > 0, 'messages, to begin with');

  const reads = [
    [KEYS.swipes, function () { return store.getSwipes(YOU); }],
    [KEYS.matches, function () { return store.getMatches(YOU); }],
    [KEYS.messages, function () { return store.getMessages(DEVIN_MATCH, {}); }]
  ];
  for (const [key, read] of reads) {
    backing.set(key, '{not json at all');
    await assert.rejects(read(), key + ' that cannot be read must reject');
  }
});

test('a store holding JSON that is not a map is a failed read, not an empty one', async function () {
  // `[]` or a string parses, so it passed the strict reads' only check and came
  // back as `{}`: the reports panel then said nobody had been reported, and an
  // export with no swipes, matches or messages called itself complete. It is
  // reset on the way past, as unparseable JSON is, so the fault is not sticky.
  const reads = [
    [KEYS.reports, function () { return store.getMyReports(YOU); }],
    [KEYS.reports, function () { return store.retractReport(YOU, 'maya-okonkwo'); }],
    [KEYS.swipes, function () { return store.getSwipes(YOU); }],
    [KEYS.matches, function () { return store.getMatches(YOU); }],
    [KEYS.messages, function () { return store.getMessages(DEVIN_MATCH, {}); }]
  ];
  for (const stored of ['[]', '"x"', '7']) {
    for (const [key, read] of reads) {
      await resetWorld();
      backing.set(key, stored);
      await assert.rejects(read(), /could not be read/, key + ' holding ' + stored + ' must reject');
      await read();
    }
  }
});

/* ------------------------------------------------------------------------
   9. Account deletion
   ------------------------------------------------------------------------ */

test('deleteAccountData purges the account\'s footprint but keeps reports about it', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.createUser('cara', {});
  await store.recordSwipe('alice', 'bob', 'like');
  const matchId = (await store.recordSwipe('bob', 'alice', 'like')).matchId;
  await store.sendMessage(matchId, 'alice', 'soon to vanish');
  await store.recordSwipe('cara', 'alice', 'like');
  await store.reportUser('alice', 'bob', 'other', 'filed by alice');
  await store.reportUser('bob', 'alice', 'harassment', 'about alice');

  await store.deleteAccountData('alice');

  // Swipes in both directions are gone — including cara's inbound like.
  const swipeDocs = raw(KEYS.swipes);
  Object.keys(swipeDocs).forEach(function (id) {
    assert.notEqual(swipeDocs[id].from, 'alice');
    assert.notEqual(swipeDocs[id].to, 'alice');
  });
  assert.equal((await store.getSwipes('cara')).length, 0);

  // The match and its conversation went with the account.
  assert.equal(await store.getMatch(matchId, 'bob'), null);
  assert.equal(raw(KEYS.messages)[matchId], undefined);

  // Filed reports are purged; the report about the account stays queued.
  const reports = raw(KEYS.reports);
  assert.equal(reports.alice_bob, undefined);
  assert.equal(reports.bob_alice.details, 'about alice');

  // The account doc is gone; bystanders and the seed cast are untouched.
  assert.equal(await store.getUser('alice'), null);
  assert.ok(await store.getUser('bob'));
  assert.ok(await store.getUser('cara'));
  assert.ok(await store.getUser(YOU));
});

test('deleteAccountData leaves a pass aimed at the account with whoever made it, as firebase mode must', async function () {
  // firestore.rules keeps a pass private to its author: the account it is aimed
  // at can neither read it nor list it, so the Firestore adapter's purge cannot
  // find one and takes only the likes aimed at the account. Both adapters
  // leave the pass where it is, as its author's own record.
  await resetWorld();
  await store.createUser('gone', {});
  await store.createUser('liker', {});
  await store.createUser('passer', {});
  await store.recordSwipe('liker', 'gone', 'like');
  await store.recordSwipe('passer', 'gone', 'pass');

  await store.deleteAccountData('gone');

  const swipes = raw(KEYS.swipes);
  assert.equal(swipes.liker_gone, undefined, 'the like aimed at the account went with it');
  assert.equal(swipes.passer_gone && swipes.passer_gone.action, 'pass', 'the pass stayed with its author');
  assert.deepEqual((await store.getSwipes('passer')).map(function (s) { return s.to; }), ['gone'],
    'and is still in its author\'s history');
});

/* ------------------------------------------------------------------------
   10. Export, import, reset
   ------------------------------------------------------------------------ */

test('exportDemo/importDemo round-trip the whole database, reports included', async function () {
  await resetWorld();
  await store.reportUser(YOU, 'maya-okonkwo', 'other', 'travels with the export');
  const snapshot = await store.exportDemo();
  assert.equal(snapshot.mode, 'demo');
  assert.ok(snapshot.users[YOU]);
  assert.ok(snapshot.reports['demo-you_maya-okonkwo']);

  // Wreck the world, then restore it from the snapshot (object form).
  await store.deleteAccountData(YOU);
  assert.equal(await store.getUser(YOU), null);
  assert.equal(await store.importDemo(snapshot), true);
  assert.ok(await store.getUser(YOU), 'the account came back');
  assert.ok(await store.getMatch(DEVIN_MATCH, YOU), 'the match came back');
  assert.equal((await store.getMyReports(YOU))[0].details, 'travels with the export');

  // The JSON-string form restores too; garbage is rejected loudly.
  await store.deleteAccountData(YOU);
  assert.equal(await store.importDemo(JSON.stringify(snapshot)), true);
  assert.ok(await store.getUser(YOU));
  await assert.rejects(store.importDemo('{not json'), /valid JSON/);
  await assert.rejects(store.importDemo({ nothing: true }), /users/);
});

test('resetDemo wipes every demo key and restores the pristine seed', async function () {
  await resetWorld();
  await store.createUser('squatter', { displayName: 'Squatter' });
  await store.reportUser(YOU, 'maya-okonkwo', 'other', 'gone after reset');
  await store.recordSwipe(YOU, 'maya-okonkwo', 'like');

  assert.equal(await store.resetDemo(), true);
  const users = raw(KEYS.users);
  assert.equal(Object.keys(users).length, 32, 'exactly the seed cast');
  assert.equal(users.squatter, undefined);
  assert.equal((await store.getMyReports(YOU)).length, 0);
  assert.equal(Object.keys(raw(KEYS.swipes)).length, 13, 'only the seeded relationships');
  assert.deepEqual(Object.keys(raw(KEYS.matches)).sort(), [DEVIN_MATCH, SAM_MATCH]);
  assert.equal(raw(KEYS.seeded).version, 1);
});

test('resetDemo keeps the accounts made in this browser, and only what counted their swipes starts again', async function () {
  // Settings promises "Accounts you created stay signed up". The seed has no
  // record of an account made here, so wiping `users` erased it: the session
  // was dropped on the next load, and signing back in made an empty document
  // with no name in its place. auth.js's credential vault is what says which
  // accounts were made here; the squatter in the test above has no entry in it.
  await resetWorld();
  const MINE = 'local-made-here';
  // The second entry names an account the seed has a record of. auth.js mints
  // every uid it vaults as 'local-…', so it never writes one, but a vault is
  // only localStorage: the seed's record must still be the one that wins.
  writeRaw('zc.demo.credentials', {
    'made-here@example.com': { uid: MINE, salt: 'aa', hash: 'bb' },
    'planted@example.com': { uid: YOU, salt: 'cc', hash: 'dd' }
  });
  await store.updateUser(YOU, { displayName: 'Renamed before the reset' });
  await store.createUser(MINE, { email: 'made-here@example.com', displayName: 'Made Here' });
  await store.updateUser(MINE, {
    profileComplete: true,
    profile: { bio: 'A bio I wrote myself and would like to keep.', birthdate: '1990-03-03' },
    blocked: ['maya-okonkwo']
  });
  await store.recordSwipe(MINE, 'devin-alvarez', 'like');
  await store.bumpUsage(MINE, 'likes', 3);
  await store.saveLearning(MINE, { interestAffinity: { hiking: 2 }, likeCount: 1, passCount: 0 });

  assert.equal(await store.resetDemo(), true);
  const kept = await store.getUser(MINE);
  assert.ok(kept, 'the account made here is still there');
  assert.equal(kept.displayName, 'Made Here');
  assert.equal(kept.email, 'made-here@example.com');
  assert.equal(kept.profileComplete, true);
  assert.equal(kept.profile.bio, 'A bio I wrote myself and would like to keep.');
  assert.equal(kept.profile.birthdate, '1990-03-03');
  assert.deepEqual(kept.blocked, ['maya-okonkwo'], 'a block is about a person, and the person is still here');
  assert.deepEqual(await store.getSwipes(MINE), [], 'its swipes went with everyone else\'s');
  assert.equal(kept.usage.likes, 0, 'so today\'s count of them starts again');
  assert.deepEqual(kept.learning, { interestAffinity: {}, likeCount: 0, passCount: 0 },
    'and so does what the deck learned from them');
  assert.equal(Object.keys(raw(KEYS.users)).length, 33, 'the seed cast, plus the account made here');
  assert.equal((await store.getUser(YOU)).displayName, 'You', 'the demo account is rebuilt from the seed');
});

/* ------------------------------------------------------------------------
   9. Live badge subscriptions (demo mode)
   ------------------------------------------------------------------------ */

test('listenMatches delivers this account\'s unread counts and follows a message', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.recordSwipe('alice', 'bob', 'like');
  const matched = await store.recordSwipe('bob', 'alice', 'like');

  const seen = [];
  const stop = store.listenMatches('alice', function (rows) { seen.push(rows); });
  try {
    await settle();
    assert.equal(seen.length, 1, 'the first delivery is the current state');
    assert.equal(seen[0].length, 1);
    assert.equal(seen[0][0].id, matched.matchId);
    assert.equal(seen[0][0].unread, 0, 'nothing said yet');

    // Rows carry no profile. The badge draws a number, and fetching a name per
    // match on a timer is what made the poll this replaced expensive.
    assert.deepEqual(Object.keys(seen[0][0]).sort(),
      ['createdAt', 'id', 'lastMessage', 'lastMessageAt', 'unread', 'users']);

    await store.sendMessage(matched.matchId, 'bob', 'hello there');
    await settle();
    assert.equal(seen.length, 2, 'a message is delivered without waiting for a poll');
    assert.equal(seen[1][0].unread, 1, 'and it is alice who has not read it');
  } finally {
    stop();
  }
});

test('a swipe that browser storage refuses is reported as lost, not as stored', async function () {
  // The Firestore adapter's contract: a failure BEFORE the swipe is written must
  // reach the deck unmarked, so dashboard.js puts the card back; a failure after it
  // must be marked `swipeStored`, so the deck keeps the card gone. The demo adapter
  // is supposed to answer a storage failure the same way, and did not.
  //
  // `writeJson` catches its own errors — it detects a full quota, warns, and returns
  // false. Nothing throws. `recordSwipe` ignored that boolean, so a full profile
  // resolved normally and `demoMatchFor` went on to read the in-memory map, find the
  // reciprocal like, and answer `{matched: true, created: true}` for a match no more
  // written than the swipe was. Adapter divergence, on the one path where the two
  // adapters had just been made to agree.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';

  const realSetItem = localStorageShim.setItem;
  let failed = null;
  try {
    localStorageShim.setItem = function () {
      const err = new Error('The quota has been exceeded.');
      err.name = 'QuotaExceededError';
      throw err;
    };
    await store.recordSwipe(me, them, 'like');
  } catch (err) {
    failed = err;
  } finally {
    localStorageShim.setItem = realSetItem;
  }

  assert.ok(failed, 'a swipe whose write was refused must not resolve as if it were stored');
  assert.notEqual(failed.swipeStored, true,
    'the rejection must NOT be marked swipeStored: the swipe was never written, so the ' +
    'deck has to put the card back — marking it would strand a card over a decision ' +
    'that does not exist');
  const stored = JSON.parse(backing.get(KEYS.swipes) || '{}');
  assert.equal(stored[me + '_' + them], undefined,
    'and nothing was persisted, which is what the rejection is reporting');
});

/**
 * Run `fn` with `localStorage.setItem` refusing the named keys — or every key when
 * none are named — the way a browser at its quota does.
 *
 * Selective, because "fail every write" is the wrong model for half this file: a
 * write that only removes entries shrinks the stored value and lands even on a full
 * origin, so a shim that fails unconditionally invents failures the browser cannot
 * produce. See the note above `writeUsers` in data-store.js. These checks each name
 * the one key whose write genuinely grows.
 */
async function withStorageRefusing(keys, fn) {
  const realSetItem = localStorageShim.setItem;
  const refuse = keys ? keys.map(String) : null;
  localStorageShim.setItem = function (key, value) {
    if (!refuse || refuse.indexOf(String(key)) !== -1) {
      const err = new Error('The quota has been exceeded.');
      err.name = 'QuotaExceededError';
      throw err;
    }
    return realSetItem.call(localStorageShim, key, value);
  };
  try {
    return await fn();
  } finally {
    localStorageShim.setItem = realSetItem;
  }
}

test('a match whose write is refused is never announced as a match', async function () {
  // The swipe fix stopped one write short. With the reciprocal like already stored,
  // `recordSwipe`'s own write is guarded — but `demoMatchFor` then wrote the match
  // and discarded the boolean, so a refused write still answered
  // `{matched: true, created: true}`. The deck fires its burst, the person is told
  // they matched, and the conversation is not there on reload. Nothing retries: both
  // clients have spent their swipe, so no later call reaches this branch again.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');

  let failed = null;
  await withStorageRefusing([KEYS.matches], async function () {
    try {
      await store.recordSwipe(me, them, 'like');
    } catch (err) {
      failed = err;
    }
  });

  assert.ok(failed, 'a match whose write was refused must not resolve as `matched: true`');
  assert.equal(failed.swipeStored, true,
    'and it must be marked swipeStored: the swipe itself DID land, so the card stays ' +
    'gone and the deck shows "we could not check for a match just then" rather than ' +
    'putting a decided card back');
  const swipes = JSON.parse(backing.get(KEYS.swipes) || '{}');
  assert.ok(swipes[me + '_' + them], 'the swipe is stored, which is what swipeStored says');
  const matches = JSON.parse(backing.get(KEYS.matches) || '{}');
  assert.equal(matches[[me, them].sort().join('_')], undefined,
    'and the match is not, which is what the rejection is reporting');
});

test('a match check that fails on a pair decided earlier still says which decision stands', async function () {
  // A swipe on a pair that already has a decision writes nothing and runs the
  // match check on the decision on record. When that check succeeds, the answer
  // says so through `existing` and `action`, and the deck neither counts the
  // swipe nor teaches it. When it failed, the rejection said only that the swipe
  // was stored, so the deck counted and taught a swipe that was never recorded,
  // and said "Saved" of it, even when it was not the decision that stands.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');

  let first = null;
  let again = null;
  await withStorageRefusing([KEYS.matches], async function () {
    try {
      await store.recordSwipe(me, them, 'like');
    } catch (err) {
      first = err;
    }
    try {
      await store.recordSwipe(me, them, 'pass');
    } catch (err) {
      again = err;
    }
  });

  assert.ok(first && first.swipeStored, 'the like landed and its match check did not');
  assert.equal(first.existing, undefined, 'a swipe that was written is not an earlier one');
  assert.ok(again && again.swipeStored, 'the pass found the like and its match check failed too');
  assert.equal(again.existing, true, 'and the rejection says the pair was decided already');
  assert.equal(again.action, 'like', 'and that the like is what stands, not the pass');
  assert.deepEqual((await store.getSwipes(me)).filter(function (s) { return s.to === them; })
    .map(function (s) { return s.action; }), ['like'], 'which it is: no pass was written');
});

test('and the note it leaves is for the decision that stands, not the one pressed', async function () {
  // The facade notes the pair before the adapter runs. It used to take the
  // note from the action it was handed and never note a pass, because a pass
  // can never match; but a pass on a pair whose like already stands is a match
  // check all the same, and when it failed this device noted nothing, although
  // the deck says "We will try again next time you open the app". The like is written straight into storage, as
  // another device's would arrive, so this one holds no note of its own for it.
  // Notes outlive a cleared storage in memory, as they do on a page, so any an
  // earlier test left are spent first, against a world with no swipes to finish.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.reconcileMatches(me);
  await store.recordSwipe(them, me, 'like');
  const swipes = raw(KEYS.swipes);
  swipes[me + '_' + them] = { id: me + '_' + them, from: me, to: them, action: 'like', createdAt: new Date().toISOString() };
  writeRaw(KEYS.swipes, swipes);
  assert.deepEqual(await store.reconcileMatches(me), { checked: 0, repaired: 0, pending: 0 },
    'nothing is owed on this device before the pass');

  let failed = null;
  await withStorageRefusing([KEYS.matches], async function () {
    try {
      await store.recordSwipe(me, them, 'pass');
    } catch (err) {
      failed = err;
    }
  });
  assert.ok(failed && failed.swipeStored, 'the pass found the like and could not check it');

  const result = await store.reconcileMatches(me);
  assert.deepEqual({ checked: result.checked, repaired: result.repaired, pending: result.pending },
    { checked: 1, repaired: 1, pending: 0 },
    'the next page load finishes the check, because the like on record is owed one');
  assert.ok((await store.getMatches(me)).some(function (m) { return m.otherUid === them; }),
    'and the conversation is there');
});

test('and the note is down before the match check runs, whatever key was pressed', async function () {
  // The facade notes a pair before calling the adapter because the likeliest
  // way to lose a match check is a tab that leaves while it runs, and a note
  // written once the check has failed never exists for that tab. A pass was
  // the exception: it was never noted up front, so a pass on a pair whose like
  // stands ran a match check this device had no note of until the check had
  // failed. Looked at the moment the check writes the match, the note has to
  // be there already.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.reconcileMatches(me);
  await store.recordSwipe(them, me, 'like');
  const swipes = raw(KEYS.swipes);
  swipes[me + '_' + them] = { id: me + '_' + them, from: me, to: them, action: 'like', createdAt: new Date().toISOString() };
  writeRaw(KEYS.swipes, swipes);

  let notedWhenChecked = null;
  const realSetItem = localStorageShim.setItem;
  localStorageShim.setItem = function (key, value) {
    if (String(key) === KEYS.matches && notedWhenChecked === null) {
      const notes = JSON.parse(backing.get(KEYS.pendingMatch) || '{}');
      notedWhenChecked = !!(notes[me] && notes[me][them]);
    }
    return realSetItem.call(localStorageShim, key, value);
  };
  let outcome = null;
  try {
    outcome = await store.recordSwipe(me, them, 'pass');
  } finally {
    localStorageShim.setItem = realSetItem;
  }
  assert.ok(outcome && outcome.existing && outcome.action === 'like' && outcome.created,
    'the pass found the like, and its match check wrote the missing match');
  assert.equal(notedWhenChecked, true, 'the pair was noted before the match was written');
  assert.deepEqual(await store.reconcileMatches(me), { checked: 0, repaired: 0, pending: 0 },
    'and the answered check spent the note');
});

test('a message whose write is refused is reported as lost, not as sent', async function () {
  // matches.js gives the user their typed text back from its catch and nowhere else.
  // Resolving normally cleared the composer and destroyed the message.
  await resetWorld();
  const before = await store.getMessages(DEVIN_MATCH, { limit: 500 });
  const TEXT = 'a sentence the store must not claim to have kept';

  let failed = null;
  await withStorageRefusing([KEYS.messages], async function () {
    try {
      await store.sendMessage(DEVIN_MATCH, YOU, TEXT);
    } catch (err) {
      failed = err;
    }
  });

  assert.ok(failed, 'a message whose write was refused must not resolve as if it were sent');
  const after = await store.getMessages(DEVIN_MATCH, { limit: 500 });
  assert.equal(after.length, before.length, 'and the thread is unchanged');
  const match = await store.getMatch(DEVIN_MATCH, YOU);
  assert.notEqual(match.lastMessage, TEXT,
    'nor may the preview carry a message the thread does not hold — the guard sits ' +
    'BEFORE the denormalisation for exactly this reason');
});

test('a user write that is refused is reported as failed, not as saved', async function () {
  // updateUser is how a block, a profile save and a plan change are stored. Every
  // caller already has a failure branch; returning the object anyway made them dead
  // code in demo mode and told the user the change had been kept.
  await resetWorld();
  await store.createUser('alice', {});

  let updateFailed = null;
  let createFailed = null;
  await withStorageRefusing([KEYS.users], async function () {
    try {
      await store.updateUser('alice', { blocked: ['bob'] });
    } catch (err) {
      updateFailed = err;
    }
    try {
      await store.createUser('zed', {});
    } catch (err) {
      createFailed = err;
    }
  });

  assert.ok(updateFailed, 'a refused update must not resolve with the merged document');
  assert.ok(createFailed, 'nor a refused create');
  assert.deepEqual((await store.getUser('alice')).blocked, [],
    'and the block was not stored, which is what the rejection is reporting');
  assert.equal(await store.getUser('zed'), null, 'nor the account');
});

test('a report whose write is refused is reported as failed, not as filed', async function () {
  // The worst thing in this file to confirm falsely: the modal says the report has
  // been filed and the queue is empty.
  await resetWorld();

  let failed = null;
  await withStorageRefusing([KEYS.reports], async function () {
    try {
      await store.reportUser(YOU, 'ava-nakamura', 'harassment', 'Said something vile.');
    } catch (err) {
      failed = err;
    }
  });

  assert.ok(failed, 'a refused filing must not answer { ok: true }');
  assert.deepEqual(await store.getMyReports(YOU), [],
    'and nothing is in the queue, which is what the rejection is reporting');
});

test('a backwards clock correction releases the presence throttle instead of latching it', async function () {
  // `now - last < TOUCH_THROTTLE_MS` is true for every NEGATIVE elapsed time, and a
  // stamp lands in the future whenever the device clock is fast — a dead RTC battery,
  // a resumed VM, a phone that has not reached an NTP server yet. The account then
  // stops refreshing lastActiveAt until real time catches up to the bad stamp, while
  // the projection every other deck ranks it by reads as maximally fresh. The map is
  // never cleared, so the wedge outlives the correction that caused it.
  await resetWorld();
  const realNow = Date.now;
  const DAY = 24 * 60 * 60 * 1000;
  try {
    Date.now = function () { return realNow() + 60 * DAY; };
    assert.equal(await store.touchActive(YOU), true, 'the skewed load writes');
    const skewed = (await store.getUser(YOU)).lastActiveAt;
    assert.ok(Date.parse(skewed) > realNow(), 'and stores a lastActiveAt in the future');

    Date.now = realNow;
    assert.equal(await store.touchActive(YOU), true,
      'the touch after the correction must write — a future stamp is not "inside the window"');
    const healed = (await store.getUser(YOU)).lastActiveAt;
    assert.ok(Date.parse(healed) <= realNow() + 1000,
      'and lastActiveAt is back to real time rather than left dated forward: ' + healed);
  } finally {
    Date.now = realNow;
  }
});

test('a match check that never ran is finished on the next page load', async function () {
  // `recordSwipe` writes the swipe and THEN looks for a reciprocal like. When the
  // swipe lands and the match step does not, nothing anywhere retried: my swipe
  // exists so that person leaves my deck for good, their like is answered so I
  // leave their who-liked-you list, and neither client calls `recordSwipe` for
  // the pair again. The two were matched and neither would ever be told.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');

  let failed = null;
  await withStorageRefusing([KEYS.matches], async function () {
    try {
      await store.recordSwipe(me, them, 'like');
    } catch (err) {
      failed = err;
    }
  });
  assert.ok(failed && failed.swipeStored, 'the swipe landed and the match did not');
  assert.equal(JSON.parse(backing.get(KEYS.matches) || '{}')[[me, them].sort().join('_')],
    undefined, 'so there is no match document — which is the state being repaired');

  const result = await store.reconcileMatches(me);
  assert.deepEqual({ checked: result.checked, repaired: result.repaired, pending: result.pending },
    { checked: 1, repaired: 1, pending: 0 },
    'the next page load finishes the one check it knows it started');
  const matches = await store.getMatches(me);
  assert.ok(matches.some(function (m) { return m.otherUid === them; }),
    'and the conversation is there');
});

test('and a page load with nothing owed does no work at all', async function () {
  // The reason this can run on every page: the log is empty for anyone who has
  // never lost a check, and an empty log is an early return before any read.
  await resetWorld();
  const before = await store.reconcileMatches('demo-you');
  assert.deepEqual(before, { checked: 0, repaired: 0, pending: 0 }, 'nothing owed, nothing done');

  await store.recordSwipe('demo-you', 'ava-nakamura', 'like');
  const after = await store.reconcileMatches('demo-you');
  assert.deepEqual(after, { checked: 0, repaired: 0, pending: 0 },
    'and an ordinary swipe that succeeded leaves nothing behind either');
});

/**
 * Put a note in the log by hand, as a device that failed mid-check would have.
 *
 * Staged rather than produced, and for a reason worth writing down: the failures
 * that leave a note behind are narrow, so a check that tries to provoke one
 * usually gets a run where the note was written and then cleared on success —
 * and then passes whatever the code does. Three checks below were exactly that
 * until the note was injected instead. Seeding it directly is the only way to
 * exercise what happens to a note that is genuinely stale.
 */
function seedPendingMatch(fromUid, toUid, lastOffsetMs) {
  const map = JSON.parse(backing.get(KEYS.pendingMatch) || '{}');
  if (!map[fromUid]) map[fromUid] = {};
  map[fromUid][toUid] = {
    at: new Date(Date.now() - 60000).toISOString(),
    // `last` is when the repair was last ATTEMPTED, and it is what the retry
    // window is measured from. Offsetting it is how the clock-skew check below
    // reaches a branch no ordinary run can: a note only carries a `last` at all
    // when an attempt was made and failed.
    last: lastOffsetMs === undefined ? null : new Date(Date.now() + lastOffsetMs).toISOString()
  };
  backing.set(KEYS.pendingMatch, JSON.stringify(map));
}

test('a repair owed by a device whose clock ran fast is still owed', async function () {
  // The third and last place this file compares a stored stamp to `Date.now()`,
  // and the only one that had no guard. `now - last` for a stamp in the FUTURE
  // is negative, and a negative number is inside the retry window, so the note
  // was filtered out of `due` and the repair never ran — leaving exactly the
  // state the whole note-and-repair subsystem exists to eliminate: a mutual like
  // with no match document, on the one device that knows it owes the check.
  //
  // `touchActive` and `cachedFaces` both guard this and both say why in a
  // comment; this one did neither, and nothing executed it.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');
  await withStorageRefusing([KEYS.matches], async function () {
    await store.recordSwipe(me, them, 'like').catch(function () { /* the match write is what failed */ });
  });
  // An hour into the future: a resumed VM or a dead RTC battery, which is also
  // the moment a device is offline, which is how the note kept its `last`.
  seedPendingMatch(me, them, 60 * 60 * 1000);

  const result = await store.reconcileMatches(me);
  assert.equal(result.repaired, 1, 'the repair ran despite the future stamp');
  const matches = await store.getMatches(me);
  assert.equal(matches.filter(function (m) { return m.otherUid === them; }).length, 1,
    'and the conversation exists');
});

test('but a repair genuinely tried a moment ago still waits its turn', async function () {
  // The other half, so the guard above cannot be satisfied by removing the retry
  // window altogether: a note stamped thirty seconds ago is inside the minute and
  // must stay there.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');
  await withStorageRefusing([KEYS.matches], async function () {
    await store.recordSwipe(me, them, 'like').catch(function () { /* as above */ });
  });
  seedPendingMatch(me, them, -30 * 1000);

  const result = await store.reconcileMatches(me);
  assert.equal(result.checked, 0, 'nothing was re-checked inside the retry window');
  assert.equal(result.pending, 1, 'and the note is still owed');
});

test('a stored pass never becomes a match, whatever the note says', async function () {
  // The repair reads the swipe rather than trusting the note, so an action that
  // cannot produce a match does not produce one here either. This is the half of
  // that rule a stale note can actually reach: a `pass` write never calls the
  // match path at all, so a note for one can only ever arrive by being wrong.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');
  await store.recordSwipe(me, them, 'pass');
  seedPendingMatch(me, them);

  const result = await store.reconcileMatches(me);
  assert.equal(result.repaired, 0, 'nothing was repaired');
  const matches = await store.getMatches(me);
  assert.equal(matches.filter(function (m) { return m.otherUid === them; }).length, 0,
    'and a stored pass must never become a match');
});

test('a rewind takes the unfinished check with it', async function () {
  // Otherwise the next page load re-creates the match the rewind just removed
  // the swipe for.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');
  await withStorageRefusing([KEYS.matches], async function () {
    try { await store.recordSwipe(me, them, 'like'); } catch (err) { /* expected */ }
  });
  const undone = await store.undoSwipe(me, them);
  assert.ok(undone && undone.ok, 'the rewind went through');

  const result = await store.reconcileMatches(me);
  assert.equal(result.checked, 0, 'nothing is owed for a swipe that no longer exists');
  const matches = await store.getMatches(me);
  assert.equal(matches.filter(function (m) { return m.otherUid === them; }).length, 0,
    'and no match was conjured from the note');
});

test('and so does ending the conversation', async function () {
  // This was the failure a sweep could never avoid, and the reason there is a
  // note rather than a sweep: `unmatch` deleted the match and left BOTH swipes,
  // so "mutual like with no match document" was byte-for-byte what a
  // deliberately ended conversation looked like, and a note left behind after an
  // unmatch would have reopened it on the person's next page load. The pass it
  // now records stops that repair on its own (see "an unmatch stays ended"), so
  // "stays ended" below no longer tells whether the note was spent; the note and
  // the run that finds nothing to check are asserted for that.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');
  await store.recordSwipe(me, them, 'like');
  const matchId = [me, them].sort().join('_');
  seedPendingMatch(me, them);
  await store.unmatch(matchId, me);
  const owed = JSON.parse(backing.get(KEYS.pendingMatch) || '{}');
  assert.equal(!!(owed[me] && owed[me][them]), false, 'the note for that pair is spent by the unmatch');

  const result = await store.reconcileMatches(me);
  assert.equal(result.checked, 0, 'so the next load has nothing to check: ' + JSON.stringify(result));
  assert.equal(result.repaired, 0, 'nothing is owed for a conversation that was ended');
  const matches = await store.getMatches(me);
  assert.equal(matches.filter(function (m) { return m.otherUid === them; }).length, 0,
    'and it stays ended');
});

test('a note whose swipe was never written creates nothing', async function () {
  // The note is written before the adapter is called, because a swipe write whose
  // acknowledgement never arrives may still have committed — so a note written
  // afterwards would not exist for the case that matters most. The price is a
  // note that sometimes points at a swipe that never landed, and the repair reads
  // the swipe rather than trusting the note for exactly that reason: the rules
  // prove the other person liked me and never look at my side.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');
  seedPendingMatch(me, them);

  const result = await store.reconcileMatches(me);
  const matches = await store.getMatches(me);
  assert.equal(matches.filter(function (m) { return m.otherUid === them; }).length, 0,
    'no swipe of mine, no match — whatever the note says');
  assert.equal(result.repaired, 0, 'and nothing is reported as repaired');
  assert.equal(JSON.parse(backing.get(KEYS.swipes) || '{}')[me + '_' + them], undefined,
    'and no swipe was invented to justify it either');
});

test('two page loads at once finish each check once', async function () {
  // `applyAuthState` fires twice on an ordinary sign-in, and two runs racing over
  // the same notes would each read the same swipes.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  await store.recordSwipe(them, me, 'like');
  await withStorageRefusing([KEYS.matches], async function () {
    try { await store.recordSwipe(me, them, 'like'); } catch (err) { /* expected */ }
  });

  const both = await Promise.all([store.reconcileMatches(me), store.reconcileMatches(me)]);
  assert.deepEqual(both[0], both[1], 'the second caller joins the first run rather than starting another');
  assert.equal(both[0].checked, 1, 'one check, not two');
});

/**
 * Leave a swipe in the log by hand, as a deck on another page would have
 * noted it and gone before storing it. Through `noteSwipe` it would be this
 * page's own, which this page's own run leaves to its deck.
 */
function seedOwedSwipe(fromUid, toUid, action, count, day) {
  const map = JSON.parse(backing.get(KEYS.owedSwipes) || '{}');
  if (!map[fromUid]) map[fromUid] = {};
  map[fromUid][toUid] = {
    action: action, count: count || null, day: day || util.todayKey(),
    at: new Date(Date.now() - 1000).toISOString(), last: null
  };
  backing.set(KEYS.owedSwipes, JSON.stringify(map));
}

/** The day's likes as stored, once a read has rolled the record onto today. */
async function storedLikes(uid) {
  await store.getUsage(uid);
  return raw(KEYS.users)[uid].usage.likes;
}

test('a like stored with its count moves the counter in the same write, and one found on record is not counted again', async function () {
  // The deck used to store the swipe and bump the counter after it, and a page
  // left between the two kept the swipe and lost the count: round 31 measured
  // a like at 24 of 25 stored and never counted, and a deck that then offered
  // one like more than the plan allows.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  const before = await storedLikes(me);
  await store.recordSwipe(me, them, 'like', { count: 'likes' });
  const counted = raw(KEYS.users)[me].usage.likes;
  const again = await store.recordSwipe(me, them, 'like', { count: 'likes' });
  assert.equal(raw(KEYS.swipes)[me + '_' + them].action, 'like', 'the like is stored');
  assert.equal(counted, before + 1, 'and counted by the same call');
  assert.equal(again.existing, true, 'the second call finds it on record');
  assert.equal(raw(KEYS.users)[me].usage.likes, counted, 'and counts nothing more');
});

test('a swipe a deck noted and did not live to store is stored and counted by the next page load', async function () {
  // Five likes at 20 of 25 and the nav's Matches link followed straight after
  // the fifth: the deck had said "Liked" for all five and stored one.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  const before = await storedLikes(me);
  seedOwedSwipe(me, them, 'like', 'likes');
  await store.reconcileMatches(me);
  const swipe = raw(KEYS.swipes)[me + '_' + them];
  assert.equal(swipe && swipe.action, 'like', 'the page that loaded next stored it, through the run app.js makes on every page');
  assert.equal(raw(KEYS.users)[me].usage.likes, before + 1, 'and counted it, as the deck would have');
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'and the note is spent');
});

test('and one noted on an earlier day is stored without spending today\'s budget', async function () {
  // A like spends the day it was made on, and that budget is over by the next.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  const before = await storedLikes(me);
  seedOwedSwipe(me, them, 'like', 'likes', util.todayKey(new Date(Date.now() - 86400000)));
  await store.reconcileMatches(me);
  const swipe = raw(KEYS.swipes)[me + '_' + them];
  assert.equal(swipe && swipe.action, 'like', 'the like is stored');
  assert.equal(raw(KEYS.users)[me].usage.likes, before, 'and today\'s count is left as it was');
});

test('the deck is not dealt anybody a swipe is still owed for', async function () {
  // Before the next page could store them, the deck loaded again dealt three
  // of the four lost likes back on top.
  await resetWorld();
  const me = 'demo-you';
  const first = await store.listCandidates(me);
  assert.ok(first.length > 1, 'the deck has candidates to begin with');
  const them = first[0].uid;
  seedOwedSwipe(me, them, 'like', 'likes');
  const after = await store.listCandidates(me);
  assert.equal(after.some(function (doc) { return doc.uid === them; }), false, them + ' is left out while the like is owed');
  assert.equal(after.length, first.length - 1, 'and nobody else is');
});

test('a page leaves its own deck\'s swipes to that deck', async function () {
  // A run on the page that noted them would race the deck's own writes.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  store.noteSwipe(me, them, 'like', { count: 'likes' });
  const run = await store.finishOwedSwipes(me);
  assert.equal(raw(KEYS.swipes)[me + '_' + them], undefined, 'this page\'s run stores nothing of its own: ' + JSON.stringify(run));
  // Nor counts it as owed: the note is the deck's, so to this page nothing is
  // owed, and its run ends where a run with nothing owed ends.
  assert.deepEqual(run, { settled: 0, pending: 0 }, 'and owes nothing');
  assert.ok(raw(KEYS.owedSwipes)[me][them], 'and leaves the note');
  await store.recordSwipe(me, them, 'like', { count: 'likes' });
  store.forgetSwipe(me, them);
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'which the deck forgets once its swipe is answered');
});

test('a swipe another page stored from this page\'s note is told as this page\'s own', async function () {
  // A conversation opened in a new tab stores what the deck behind it still
  // had waiting, and the deck's own write then finds it on record: without the
  // word, it told the person they had already liked somebody they had just liked.
  await resetWorld();
  const me = 'demo-you';
  const taken = 'ava-nakamura';
  const twin = 'kofi-mensah';
  const writeSwipe = function (to) {
    const swipes = raw(KEYS.swipes);
    swipes[me + '_' + to] = { id: me + '_' + to, from: me, to: to, action: 'like', createdAt: new Date().toISOString() };
    writeRaw(KEYS.swipes, swipes);
  };
  store.noteSwipe(me, taken, 'like', { count: 'likes' });
  store.noteSwipe(me, twin, 'like', { count: 'likes' });
  // The other page stamps the note it takes before it writes; the twin like is
  // another tab's own, made without this page's note.
  const notes = raw(KEYS.owedSwipes);
  notes[me][taken].last = new Date().toISOString();
  writeRaw(KEYS.owedSwipes, notes);
  writeSwipe(taken);
  writeSwipe(twin);
  const answer = await store.recordSwipe(me, taken, 'like', { count: 'likes' });
  const other = await store.recordSwipe(me, twin, 'like', { count: 'likes' });
  store.forgetSwipe(me, taken);
  store.forgetSwipe(me, twin);
  assert.equal(answer.existing, true, 'the like is found on record');
  assert.equal(answer.replayed, true, 'and said to be this page\'s, stored from its note');
  assert.equal(other.existing, true, 'an identical like made in another tab is found on record too');
  assert.equal(other.replayed, undefined, 'and told as a decision made elsewhere');
});

/**
 * Another page of this device: a second copy of the store, loaded as a page
 * loads it, over the same storage, with none of this page's notes as its own.
 * The copy under test stays `window.ZC.store`.
 * @returns {Object} the other page's ZC.store
 */
function anotherPage() {
  const here = window.ZC.store;
  delete window.ZC.store;
  delete require.cache[require.resolve('../public/js/data-store.js')];
  require('../public/js/data-store.js');
  const there = window.ZC.store;
  window.ZC.store = here;
  return there;
}

test('and so it is once the page that stored it has forgotten the note, as it does when its write is answered', async function () {
  // The page that stores a note forgets it as soon as its own write is
  // answered, so the deck's write, still waiting its turn, finds no note at
  // all. Round 31's review measured that case: ten likes from 15 of 25 with
  // each of the deck's writes 400 ms late and matches.html open in a second
  // tab, and with the word said only while a note was still there, every like
  // was stored and counted once, and the deck told the person they had
  // already liked nine of the ten they had just liked.
  await resetWorld();
  const me = 'demo-you';
  const taken = 'ava-nakamura';
  const other = anotherPage();
  store.noteSwipe(me, taken, 'like', { count: 'likes' });
  const before = await storedLikes(me);
  const run = await other.finishOwedSwipes(me);
  assert.equal(run.settled, 1, 'the other page stored it: ' + JSON.stringify(run));
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'and forgot the note');
  const answer = await store.recordSwipe(me, taken, 'like', { count: 'likes' });
  store.forgetSwipe(me, taken);
  assert.equal(answer.existing, true, 'the deck\'s own write finds the like on record');
  assert.equal(answer.replayed, true, 'and is told it is its own, stored from its note');
  assert.equal(raw(KEYS.users)[me].usage.likes, before + 1, 'counted once, by the page that stored it');
});

test('and so it is while the page storing it has yet to forget the note, which it stamps before it writes', async function () {
  // In firebase mode the page storing a note forgets it only once its write
  // and the match check after it are answered, a round trip or more after the
  // swipe is on record, and never when that page goes first. The deck's own
  // write can be answered in between, and the stamp is what tells it the
  // swipe on record is its own. The demo adapter answers in the same task, so
  // the window is made here by dropping the other page's writes to the notes
  // once its swipe is stored, as a page gone at that moment leaves them.
  await resetWorld();
  const me = 'demo-you';
  const taken = 'ava-nakamura';
  const other = anotherPage();
  store.noteSwipe(me, taken, 'like', { count: 'likes' });
  const before = await storedLikes(me);
  const setItem = localStorageShim.setItem;
  let stored = false;
  localStorageShim.setItem = function (key, value) {
    if (stored && key === KEYS.owedSwipes) return;
    setItem.call(this, key, value);
    if (key === KEYS.swipes && JSON.parse(value)[me + '_' + taken]) stored = true;
  };
  try {
    await other.finishOwedSwipes(me);
  } finally {
    localStorageShim.setItem = setItem;
  }
  const left = ((raw(KEYS.owedSwipes) || {})[me] || {})[taken] || null;
  const answer = await store.recordSwipe(me, taken, 'like', { count: 'likes' });
  store.forgetSwipe(me, taken);
  assert.equal(raw(KEYS.swipes)[me + '_' + taken].action, 'like', 'the other page stored the like');
  assert.ok(left && left.last, 'and stamped the note before it wrote, which it left: ' + JSON.stringify(left));
  assert.equal(answer.existing, true, 'the deck\'s own write finds the like on record');
  assert.equal(answer.replayed, true, 'and is told it is its own, stored from its note');
  assert.equal(raw(KEYS.users)[me].usage.likes, before + 1, 'counted once, by the page that stored it');
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'and the deck forgets the note the other page left');
});

test('a page forgets only the note it made: one another page put in its place is that page\'s', async function () {
  // Two decks of this device deciding on the same card: the second one's note
  // takes the first one's place, holding it under it, and the first, its own
  // swipe answered, must forget its own note and leave the second's (clearOwed
  // reads the stamp).
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  const other = anotherPage();
  store.noteSwipe(me, them, 'like', { count: 'likes' });
  await tick();
  other.noteSwipe(me, them, 'like', { count: 'likes' });
  const theirs = raw(KEYS.owedSwipes)[me][them].at;
  store.forgetSwipe(me, them);
  const left = ((raw(KEYS.owedSwipes) || {})[me] || {})[them] || null;
  assert.ok(left, 'the other page\'s note is still there');
  assert.equal(left.at, theirs, 'as that page noted it');
  other.forgetSwipe(me, them);
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'and that page forgets it once its own swipe is answered');
});

test('a deck whose note another deck\'s took the place of is told that deck\'s like as a decision made elsewhere', async function () {
  // Two decks of this device liking the same card: the second deck's note
  // takes the place of the first's, its write stores the like with its count
  // and it forgets its note, and then the first deck's write, still waiting
  // its turn, finds the like on record. That like is the second deck's,
  // counted and taught there. With nothing noted left once the second deck
  // forgot its note, round 32 measured the first deck told `replayed`: it
  // said nothing where it used to say the like stood, and taught the like a
  // second time.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  const other = anotherPage();
  store.noteSwipe(me, them, 'like', { count: 'likes' });
  const mine = raw(KEYS.owedSwipes)[me][them].at;
  await tick();
  other.noteSwipe(me, them, 'like', { count: 'likes' });
  const before = await storedLikes(me);
  const theirs = await other.recordSwipe(me, them, 'like', { count: 'likes' });
  other.forgetSwipe(me, them);
  const left = ((raw(KEYS.owedSwipes) || {})[me] || {})[them] || null;
  const answer = await store.recordSwipe(me, them, 'like', { count: 'likes' });
  store.forgetSwipe(me, them);
  assert.notEqual(theirs.existing, true, 'the other deck stored the like');
  assert.equal(answer.existing, true, 'this deck\'s write finds it on record');
  assert.equal(answer.action, 'like', 'as a like');
  assert.equal(answer.replayed, undefined, 'and is told it as a decision made elsewhere');
  assert.equal(raw(KEYS.users)[me].usage.likes, before + 1, 'counted once, by the deck that stored it');
  assert.ok(left && left.at === mine && !left.last,
    'once the other deck forgot its note, this deck\'s was back in its place, untaken: ' + JSON.stringify(left));
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'and each deck forgets its own note');
});

test('and so is one whose write is answered while the other deck\'s note still holds its own', async function () {
  // The same two decks, the first deck's write answered once the second
  // deck's has stored the like and before the second deck forgets its note:
  // the first deck's note is still under the second's, untaken, so the like
  // on record is the second deck's. Round 32's review of the fix tried one
  // that looked at the latest note alone: it took the first deck's note for
  // gone here and answered `replayed`, and passed every other check in this
  // file and in 01-deck.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  const other = anotherPage();
  store.noteSwipe(me, them, 'like', { count: 'likes' });
  const mine = raw(KEYS.owedSwipes)[me][them].at;
  await tick();
  other.noteSwipe(me, them, 'like', { count: 'likes' });
  const before = await storedLikes(me);
  const theirs = await other.recordSwipe(me, them, 'like', { count: 'likes' });
  const held = ((raw(KEYS.owedSwipes) || {})[me] || {})[them] || null;
  const answer = await store.recordSwipe(me, them, 'like', { count: 'likes' });
  other.forgetSwipe(me, them);
  store.forgetSwipe(me, them);
  assert.notEqual(theirs.existing, true, 'the other deck stored the like');
  assert.ok(held && held.under && held.under.at === mine && !held.under.last,
    'as this deck\'s write went out, the other deck\'s note held this one\'s under it, untaken: ' + JSON.stringify(held));
  assert.equal(answer.existing, true, 'this deck\'s write finds it on record');
  assert.equal(answer.replayed, undefined, 'and is told it as a decision made elsewhere');
  assert.equal(raw(KEYS.users)[me].usage.likes, before + 1, 'counted once, by the deck that stored it');
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'and each deck forgets its own note');
});

test('and a note another page took before a second deck\'s note took its place is still told as its own', async function () {
  // The page storing a note stamps it before it writes, and a second deck
  // noting the same card meanwhile puts its note in that one's place. The
  // first deck's write, answered before the storing page forgets the note,
  // finds its own like on record: told as a decision made elsewhere, it said
  // the like stood and taught it nowhere, as the page storing a note teaches
  // nothing. The window is made as the stamp's own test makes it, by
  // dropping the storing page's writes to the notes once its swipe is stored.
  await resetWorld();
  const me = 'demo-you';
  const them = 'ava-nakamura';
  const storing = anotherPage();
  const second = anotherPage();
  store.noteSwipe(me, them, 'like', { count: 'likes' });
  const before = await storedLikes(me);
  const setItem = localStorageShim.setItem;
  let stored = false;
  localStorageShim.setItem = function (key, value) {
    if (stored && key === KEYS.owedSwipes) return;
    setItem.call(this, key, value);
    if (key === KEYS.swipes && JSON.parse(value)[me + '_' + them]) stored = true;
  };
  try {
    await storing.finishOwedSwipes(me);
  } finally {
    localStorageShim.setItem = setItem;
  }
  await tick();
  second.noteSwipe(me, them, 'like', { count: 'likes' });
  const answer = await store.recordSwipe(me, them, 'like', { count: 'likes' });
  const theirs = await second.recordSwipe(me, them, 'like', { count: 'likes' });
  store.forgetSwipe(me, them);
  second.forgetSwipe(me, them);
  assert.equal(raw(KEYS.swipes)[me + '_' + them].action, 'like', 'the storing page stored the like');
  assert.equal(answer.existing, true, 'the first deck\'s write finds it on record');
  assert.equal(answer.replayed, true, 'and is told it is its own, stored from its note');
  assert.equal(theirs.existing, true, 'the second deck\'s write finds it too');
  assert.equal(theirs.replayed, undefined, 'and is told it as a decision made elsewhere');
  assert.equal(raw(KEYS.users)[me].usage.likes, before + 1, 'counted once, by the page that stored it');
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'and the decks forget the notes');
});

test('a swipe left owed that cannot be stored yet keeps its note, and every note behind it, for the next page', async function () {
  // A failure that is neither a refusal nor the swipe found stored, here
  // browser storage refusing the write, as offline or a dropped connection
  // does in firebase mode: the run stops there, and the next page takes the
  // notes up again in the order they were made.
  await resetWorld();
  const me = 'demo-you';
  const first = 'ava-nakamura';
  const second = 'kofi-mensah';
  seedOwedSwipe(me, first, 'like', 'likes');
  await tick();
  seedOwedSwipe(me, second, 'like', 'likes');
  const setItem = localStorageShim.setItem;
  localStorageShim.setItem = function (key, value) {
    if (key === KEYS.swipes && JSON.parse(value)[me + '_' + first]) {
      const err = new Error('The quota has been exceeded.');
      err.name = 'QuotaExceededError';
      throw err;
    }
    return setItem.call(this, key, value);
  };
  let run;
  try {
    run = await store.finishOwedSwipes(me);
  } finally {
    localStorageShim.setItem = setItem;
  }
  assert.deepEqual(run, { settled: 0, pending: 2 }, 'nothing settled, both still owed');
  assert.equal(raw(KEYS.swipes)[me + '_' + first], undefined, 'the first swipe is not stored');
  assert.equal(raw(KEYS.swipes)[me + '_' + second], undefined, 'nor the one behind it, which waits its turn');
  assert.deepEqual(Object.keys(raw(KEYS.owedSwipes)[me]).sort(), [first, second].sort(), 'and both notes are kept');
  const later = await store.finishOwedSwipes(me);
  assert.deepEqual(later, { settled: 2, pending: 0 }, 'the next page stores both');
  assert.equal(raw(KEYS.swipes)[me + '_' + second].action, 'like', 'the second among them');
});

/**
 * Run `fn` with the store refusing for good, before anything of it is stored,
 * the swipe from `fromUid` to `toUid`, as firestore.rules refuse a write
 * (`permission-denied`). The demo adapter refuses nothing that way: what it
 * cannot store it reports with no code (see withStorageRefusing). So the
 * refusal is made where its swipe write begins, by the map of stored swipes
 * it has just read, which refuses that one swipe being put in it.
 */
async function withSwipeRefused(fromUid, toUid, fn) {
  const id = fromUid + '_' + toUid;
  const parse = JSON.parse;
  JSON.parse = function (text) {
    const value = parse.apply(JSON, arguments);
    if (text !== backing.get(KEYS.swipes) || !value || typeof value !== 'object') return value;
    return new Proxy(value, {
      set: function (target, key, next) {
        if (key === id) {
          const err = new Error('Missing or insufficient permissions.');
          err.code = 'permission-denied';
          throw err;
        }
        target[key] = next;
        return true;
      }
    });
  };
  try {
    return await fn();
  } finally {
    JSON.parse = parse;
  }
}

test('and one the store refuses for good is dropped, and the notes behind it are stored', async function () {
  // A refusal will be a refusal on the next page too, and a note kept for it
  // would hold every note behind it back on every page load after.
  await resetWorld();
  const me = 'demo-you';
  const refused = 'ava-nakamura';
  const next = 'kofi-mensah';
  seedOwedSwipe(me, refused, 'like', 'likes');
  await tick();
  seedOwedSwipe(me, next, 'like', 'likes');
  const run = await withSwipeRefused(me, refused, function () { return store.finishOwedSwipes(me); });
  assert.deepEqual(run, { settled: 2, pending: 0 }, 'both settled, nothing still owed');
  assert.equal(raw(KEYS.swipes)[me + '_' + refused], undefined, 'the refused swipe is not stored');
  assert.equal((raw(KEYS.owedSwipes) || {})[me], undefined, 'and its note is dropped with the other');
  assert.equal(raw(KEYS.swipes)[me + '_' + next].action, 'like', 'which was stored');
});

test('deleting an account forgets the swipes it left owed on this device, and only its own', async function () {
  // As it forgets the match checks the account still owed: a swipe from a
  // person who no longer exists is one nobody should store.
  await resetWorld();
  await store.createUser('gone', {});
  seedOwedSwipe('gone', 'ava-nakamura', 'like', 'likes');
  seedOwedSwipe('demo-you', 'kofi-mensah', 'like', 'likes');
  await store.deleteAccountData('gone');
  const owed = raw(KEYS.owedSwipes) || {};
  assert.equal(owed.gone, undefined, 'the deleted account\'s note is gone');
  assert.ok(owed['demo-you'] && owed['demo-you']['kofi-mensah'], 'and another account\'s note on this device stays');
});

test('the notes are bounded, oldest first, as the match notes are', async function () {
  // 120, two whole decks (OWED_SWIPES_MAX): a device that never gets to store
  // them does not keep a growing entry nobody reads.
  await resetWorld();
  const me = 'demo-you';
  const map = {};
  map[me] = {};
  const start = Date.now() - 200000;
  for (let i = 0; i < 120; i += 1) {
    map[me]['owed-' + String(i).padStart(3, '0')] = {
      action: 'pass', count: null, day: util.todayKey(), at: new Date(start + i * 1000).toISOString(), last: null
    };
  }
  writeRaw(KEYS.owedSwipes, map);
  store.noteSwipe(me, 'ava-nakamura', 'like', { count: 'likes' });
  const kept = raw(KEYS.owedSwipes)[me];
  store.forgetSwipe(me, 'ava-nakamura');
  assert.equal(Object.keys(kept).length, 120, 'no more than 120 are kept');
  assert.equal(kept['owed-000'], undefined, 'the oldest is the one let go');
  assert.ok(kept['owed-001'] && kept['owed-119'] && kept['ava-nakamura'], 'and the rest stay, the newest among them');
});

/** Resolve on a listener's first delivery, then unsubscribe. */
function firstDelivery(subscribe) {
  return new Promise(function (resolve, reject) {
    const timer = setTimeout(function () { reject(new Error('nothing was delivered')); }, 2000);
    const stop = subscribe(function (value) {
      clearTimeout(timer);
      // Deferred, because `stop` is not assigned yet when a synchronous
      // delivery calls back — which is itself something a check below pins.
      Promise.resolve().then(function () { if (typeof stop === 'function') stop(); });
      resolve(value);
    });
  });
}

test('listenMatchViews delivers the same conversations getMatches does', async function () {
  // The page it replaces called `getMatches` on a twenty-second timer. The live
  // method has to answer the same question or the page is not the same page:
  // same conversations, same order, same fields — everything except the profile,
  // which the next check is about.
  await resetWorld();
  const polled = await store.getMatches(YOU);
  const pushed = await firstDelivery(function (cb) { return store.listenMatchViews(YOU, cb); });

  assert.deepEqual(pushed.map(function (v) { return v.matchId; }),
    polled.map(function (v) { return v.matchId; }),
    'the same conversations, in the same order');
  pushed.forEach(function (view, i) {
    const was = polled[i];
    assert.deepStrictEqual(
      { matchId: view.matchId, otherUid: view.otherUid, createdAt: view.createdAt,
        lastMessage: view.lastMessage, lastMessageAt: view.lastMessageAt, unread: view.unread },
      { matchId: was.matchId, otherUid: was.otherUid, createdAt: was.createdAt,
        lastMessage: was.lastMessage, lastMessageAt: was.lastMessageAt, unread: was.unread },
      'every non-profile field matches for ' + view.matchId);
  });
});

test('and its views are built by the one builder, so even the key order matches', async function () {
  // Key ORDER, not just values, and that is the whole point of the check.
  // Composing a view by hand from a row is two lines shorter than round-tripping
  // through `rowAsMatch` -> `toMatchView`, and an object literal with the same
  // fields in a different order passes `deepStrictEqual` while being a different
  // object to anything that iterates keys. This is the assertion that notices.
  await resetWorld();
  const polled = await store.getMatches(YOU);
  const pushed = await firstDelivery(function (cb) { return store.listenMatchViews(YOU, cb); });

  assert.deepEqual(Object.keys(pushed[0]), Object.keys(polled[0]),
    'the MatchView keys, in the order toMatchView writes them');
  assert.deepEqual(Object.keys(pushed[0].other), Object.keys(polled[0].other),
    'and the same for the user document inside it');
});

test('and it never delivers synchronously', async function () {
  // The Firestore side cannot deliver inline and the demo side must not either,
  // or a caller that subscribes before it has finished wiring up gets a delivery
  // it cannot handle — and only in one of the two modes.
  await resetWorld();
  let syncCalls = 0;
  const stop = store.listenMatchViews(YOU, function () { syncCalls += 1; });
  const during = syncCalls;
  await settle();
  stop();
  assert.equal(during, 0, 'nothing may be delivered before the subscribe call returns');
  assert.ok(syncCalls > 0, 'but something must arrive shortly after, or the check is vacuous');
});

test('the live views carry the public projection, not the private user document', async function () {
  // Demo mode stores whole user documents, so composing a view from one hands
  // the page the other person's email and block list — where firebase mode hands
  // it `discovery/{uid}`, which has neither. Adapter divergence, in the direction
  // that leaks. The stored document is checked for an address first, so the
  // empty one below is the projection at work rather than a fixture with nothing
  // to leak. That used to be shown by asserting `getMatches` in this mode still
  // handed the address over; it was the same leak, and the next check holds it
  // closed.
  await resetWorld();
  const pushed = await firstDelivery(function (cb) { return store.listenMatchViews(YOU, cb); });

  assert.ok(raw(KEYS.users)[pushed[0].otherUid].email, 'the stored document has an address to leak');
  assert.equal(pushed[0].other.email, '', 'the live view does not');
  assert.deepEqual(pushed[0].other.blocked, [], 'nor the block list');
  assert.equal(pushed[0].other.profile.birthdate, null, 'nor the birthdate');
});

test('getMatches and getMatch hand over the same projection, as the Firestore adapter does', async function () {
  // The Firestore adapter builds every MatchView from `discovery/{uid}`, which
  // never held an address, a birthdate or a block list. This adapter built them
  // from the whole stored document, so one facade method returned the other
  // person's private fields in one mode and not in the other: the divergence the
  // live list was fixed for, left standing on the polled path beside it.
  await resetWorld();
  // Two accounts nothing else here subscribes to. The live list's memo of faces
  // lasts as long as the page — in this file, as long as the process — so a
  // face it kept from an earlier test's world would differ from this one's by
  // its `lastActiveAt` alone. And a block list to leak, because an empty one
  // satisfies "no block list" whether or not anything was projected.
  await store.createUser('projected-a', { email: 'a@example.com' });
  await store.createUser('projected-b', {
    email: 'b@example.com', blocked: ['somebody-else'], profile: { birthdate: '1990-04-01' }
  });
  await store.recordSwipe('projected-a', 'projected-b', 'like');
  const matchId = (await store.recordSwipe('projected-b', 'projected-a', 'like')).matchId;
  const stored = raw(KEYS.users)['projected-b'];

  const polled = await store.getMatches('projected-a');
  const single = await store.getMatch(matchId, 'projected-a');
  const pushed = await firstDelivery(function (cb) { return store.listenMatchViews('projected-a', cb); });

  assert.ok(stored.email && stored.profile.birthdate && stored.blocked.length,
    'the stored document has an address, a birthdate and a block list to leak');
  assert.equal(polled.length, 1, 'the one conversation');
  [polled[0], single].forEach(function (view, i) {
    const via = i ? 'getMatch' : 'getMatches';
    assert.equal(view.other.email, '', via + ' hands over no address');
    assert.equal(view.other.profile.birthdate, null, via + ' hands over no birthdate');
    assert.deepEqual(view.other.blocked, [], via + ' hands over no block list');
  });
  // Not merely scrubbed of three fields: the very document the live list
  // delivers, so the two paths cannot drift apart again one key at a time.
  assert.deepStrictEqual(polled[0].other, pushed[0].other, 'getMatches and the live list agree');
  assert.deepStrictEqual(single.other, polled[0].other, 'and so does getMatch');
});

test('getPublicProfiles answers a list with the public projection, in both modes\' shape', async function () {
  // The settings page names the accounts it has reported through this. The demo
  // adapter's list read hands back stored documents, so the facade projects
  // them, as the live list does: an address, a birthdate or a block list must
  // not reach the page in one mode when `discovery/{uid}` never holds them in
  // the other.
  await resetWorld();
  await store.createUser('listed-a', { email: 'a@example.com', displayName: 'Listed A' });
  await store.createUser('listed-b', {
    email: 'b@example.com', blocked: ['somebody-else'], profile: { birthdate: '1990-04-01' }
  });
  const faces = await store.getPublicProfiles(['listed-a', 'listed-b', 'listed-a', 'nobody', '']);
  assert.deepEqual(Object.keys(faces).sort(), ['listed-a', 'listed-b'], 'one entry per account found, duplicates and blanks dropped');
  assert.equal(faces['listed-a'].displayName, 'Listed A');
  ['listed-a', 'listed-b'].forEach(function (uid) {
    assert.equal(faces[uid].email, '', uid + ': no address');
    assert.equal(faces[uid].profile.birthdate, null, uid + ': no birthdate');
    assert.deepEqual(faces[uid].blocked, [], uid + ': no block list');
  });
  assert.deepEqual(await store.getPublicProfiles([]), {}, 'nothing asked, nothing answered');
});

test('a paused profile\'s face is shown only to the accounts firestore.rules shows it to', async function () {
  // In firebase mode a projection with "Show me in other people's decks" turned
  // off is readable only by its owner, a match and somebody it liked, so
  // getPublicProfile(s) answer null to everybody else — a reporter included,
  // since anybody can file a report. This adapter has no rules, and answered
  // with the profile whoever asked.
  await resetWorld();
  await store.createUser('paused-p', {
    displayName: 'Paused', profileComplete: true, preferences: { discoverable: false }
  });
  for (const uid of ['match-m', 'liked-l', 'passed-x', 'reporter-r', 'stranger-s']) {
    await store.createUser(uid, { displayName: uid });
  }
  await store.recordSwipe('match-m', 'paused-p', 'like');
  await store.recordSwipe('paused-p', 'match-m', 'like');
  await store.recordSwipe('paused-p', 'liked-l', 'like');
  await store.recordSwipe('paused-p', 'passed-x', 'pass');
  await store.reportUser('reporter-r', 'paused-p', 'other', 'for the settings list');
  await store.reportUser('liked-l', 'paused-p', 'other', 'a reporter it liked');

  const seen = {};
  try {
    for (const viewer of ['paused-p', 'match-m', 'liked-l', 'passed-x', 'reporter-r', 'stranger-s']) {
      writeRaw(KEYS.session, { uid: viewer });
      const one = await store.getPublicProfile('paused-p');
      const list = await store.getPublicProfiles(['paused-p']);
      assert.equal(!!one, !!list['paused-p'], viewer + ': the single and the list form agree');
      seen[viewer] = !!one;
    }
  } finally {
    backing.delete(KEYS.session);
  }
  assert.deepEqual(seen, {
    'paused-p': true,
    'match-m': true,
    'liked-l': true,
    'passed-x': false,
    'reporter-r': false,
    'stranger-s': false
  });

  // And a discoverable profile is still everybody's to see.
  writeRaw(KEYS.session, { uid: 'stranger-s' });
  try {
    assert.ok(await store.getPublicProfile('match-m'), 'a discoverable face is shown to a stranger');
  } finally {
    backing.delete(KEYS.session);
  }
});

test('and the projection keeps everything the conversation list scores on', async function () {
  // The cheap version of the memo would hold a name and a photo. That would
  // silently degrade the matches page's TF-IDF corpus to empty bios with no
  // error anywhere — the icebreakers would just get worse.
  await resetWorld();
  const pushed = await firstDelivery(function (cb) { return store.listenMatchViews(YOU, cb); });
  const p = pushed[0].other.profile;
  assert.ok(p.bio.length > 0, 'a bio to score');
  assert.ok(p.interests.length > 0, 'interests to overlap');
  assert.equal(Object.keys(p.personality).length, 5, 'all five personality axes');
  assert.ok(Number(p.age) > 0, 'and an age, which is what the row prints');
});

test('a match list that cannot be read is reported, not delivered as an empty one', async function () {
  // What this replaces: `readJson` swallowed the failure and returned `{}`, so
  // the demo adapter told a user with two conversations that they had none,
  // while the Firestore adapter said nothing at all and left a skeleton. Same
  // fault, opposite lies. A page cannot draw a retry button for either.
  await resetWorld();
  backing.set(KEYS.matches, '{not json at all');

  const seen = [];
  const errors = [];
  const stop = store.listenMatchViews(YOU, function (v) { seen.push(v); }, function (err) { errors.push(err); });
  await settle();
  stop();

  assert.equal(seen.length, 0, 'nothing may be delivered for a list that was not read');
  assert.equal(errors.length, 1, 'and the failure is reported exactly once');
});

test('one subscriber leaving does not take the other one down with it', async function () {
  // The page holds two: the nav badge and the conversation list. They share one
  // underlying stream so a change costs one read rather than two, which is only
  // safe if the refcount is right — otherwise navigating one component away
  // silently kills the other.
  await resetWorld();
  const rows = [];
  const views = [];
  const stopRows = store.listenMatches(YOU, function (r) { rows.push(r); });
  const stopViews = store.listenMatchViews(YOU, function (v) { views.push(v); });
  await settle();
  const rowsBefore = rows.length;
  assert.ok(rowsBefore > 0 && views.length > 0, 'both are receiving to begin with');

  stopViews();
  await store.sendMessage(DEVIN_MATCH, 'devin-alvarez', 'still listening?');
  await settle();
  stopRows();

  assert.ok(rows.length > rowsBefore, 'the badge kept receiving after the list unsubscribed');
});

test('listenLikesReceived counts only the likes still waiting for an answer', async function () {
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.createUser('cara', {});
  await store.recordSwipe('bob', 'alice', 'like');

  const seen = [];
  const stop = store.listenLikesReceived('alice', function (count) { seen.push(count); });
  try {
    await settle();
    assert.deepEqual(seen, [1], 'bob is waiting');

    await store.recordSwipe('cara', 'alice', 'super');
    await settle();
    assert.deepEqual(seen, [1, 2], 'a super like counts too');

    // Answering one takes it off the badge — which is the half a count that
    // only watched inbound swipes would get wrong.
    await store.recordSwipe('alice', 'bob', 'pass');
    await settle();
    assert.deepEqual(seen, [1, 2, 1], 'answered likes stop counting');
  } finally {
    stop();
  }
});

test('countLikesReceived agrees with getLikesReceived, through every way a like stops waiting', async function () {
  // The free plan's panel asks for this number instead of the list, so the two
  // must never disagree — about an answer, a block, or anything else that takes
  // somebody off the list.
  await resetWorld();
  for (const uid of ['alice', 'bob', 'cara', 'dev', 'eli']) await store.createUser(uid, {});
  await store.recordSwipe('bob', 'alice', 'like');
  await store.recordSwipe('cara', 'alice', 'super');
  await store.recordSwipe('dev', 'alice', 'like');
  await store.recordSwipe('eli', 'alice', 'pass');

  async function agree(note) {
    const list = await store.getLikesReceived('alice');
    const count = await store.countLikesReceived('alice');
    assert.equal(count, list.length, note + ': count ' + count + ', list ' + list.length);
    return count;
  }
  assert.equal(await agree('two likes and a super, a pass does not count'), 3);
  await store.recordSwipe('alice', 'bob', 'pass');
  assert.equal(await agree('an answered like stops waiting'), 2);
  await store.updateUser('alice', { blocked: ['cara'] });
  assert.equal(await agree('a blocked liker stops waiting'), 1);
  assert.equal(await store.countLikesReceived(''), 0, 'no account, nobody waiting');
});

test('a like count that cannot be read is reported, not delivered as nobody waiting', async function () {
  // The sibling of the match-list test above, and the same two lies. The demo
  // likes listener read through the forgiving helpers, so an unreadable store
  // arrived as a count of 0 — a badge saying "nobody liked you" because it could
  // not look — while the Firestore listener took no error handler at all, so its
  // death was never reported to anyone.
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.recordSwipe('bob', 'alice', 'like');
  backing.set(KEYS.swipes, '{not json at all');

  const seen = [];
  const errors = [];
  const stop = store.listenLikesReceived('alice', function (count) { seen.push(count); },
    function (err) { errors.push(err); });
  await settle();
  stop();

  assert.deepEqual(seen, [], 'no count may be delivered for likes that were not read');
  assert.equal(errors.length, 1, 'and the failure is reported exactly once');
});

test('an unreadable ACCOUNTS store is reported by every likes reader, not counted as nobody', async function () {
  // Found in review on the change that added the test above: the listener
  // checked the swipes store and read accounts through the forgiving helper,
  // which turns a corrupt entry into `{}` — so every liker vanished and the
  // count, the list and the live badge all said nobody was waiting. Each reader
  // is given a freshly corrupted store, because a read that reports the fault
  // also clears it so that the next attempt can succeed.
  await resetWorld();
  await store.createUser('alice', {});
  await store.createUser('bob', {});
  await store.recordSwipe('bob', 'alice', 'like');
  assert.equal(await store.countLikesReceived('alice'), 1, 'healthy, to begin with');

  backing.set(KEYS.users, '{not json at all');
  await assert.rejects(store.countLikesReceived('alice'), 'the free count rejects');
  backing.set(KEYS.users, '{not json at all');
  await assert.rejects(store.getLikesReceived('alice'), 'the premium list rejects');

  backing.set(KEYS.users, '{not json at all');
  const seen = [];
  const errors = [];
  const stop = store.listenLikesReceived('alice', function (count) { seen.push(count); },
    function (err) { errors.push(err); });
  await settle();
  stop();
  assert.deepEqual(seen, [], 'the live count delivers nothing for accounts it could not read');
  assert.equal(errors.length, 1, 'and reports the failure exactly once');
});

/** Let the store's async first delivery and any same-tick nudges run. */
function settle() {
  return new Promise(function (resolve) { setTimeout(resolve, 20); });
}
