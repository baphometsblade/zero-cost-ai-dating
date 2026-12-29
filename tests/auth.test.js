/* ==========================================================================
   Zero Cost AI Dating — authentication tests (demo backend)
   Loads the real public/js/auth.js in Node, on top of the real utils, seed
   data and data store, and exercises the demo backend end to end: the
   credential vault, sign-up and sign-in, the session record, onChange and the
   three route guards. Nothing in auth.js is mocked — the harness only supplies
   the browser globals it reaches for (localStorage, location, document and
   window events), so what passes here is what runs in the browser.

   Two things are worth knowing about the harness:
     • auth.js runs its boot as a side effect of loading, so "reloading the
       page" is modelled by dropping ZC.auth plus the require cache entry and
       requiring the file again — see loadAuth().
     • Every Node package.json admits (20 and later) has a global
       crypto.subtle, so the real SHA-256 path is the one under test; the
       documented weak fallback is covered separately by hiding window.crypto
       for one test. Node 18 has no global crypto at all, and there the vault
       tests fail, which is one reason package.json no longer admits it.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const nodeCrypto = require('node:crypto');

/* ------------------------------------------------------------------------
   Harness: the browser globals auth.js expects
   ------------------------------------------------------------------------ */

// A quota-free localStorage stand-in. `failWrites` lets one test simulate the
// storage-blocked browser auth.js apologises for.
const backing = new Map();
let failWrites = null;
const localStorageShim = {
  getItem: function (key) {
    return backing.has(String(key)) ? backing.get(String(key)) : null;
  },
  setItem: function (key, value) {
    if (failWrites && failWrites.test(String(key))) throw new Error('QuotaExceededError');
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

// The guards read pathname/search and leave through replace(); recording the
// calls is how a navigation is asserted.
const locationShim = {
  pathname: '/dashboard.html',
  search: '',
  replaced: [],
  replace: function (url) {
    this.replaced.push(String(url));
  }
};

// Section 12 of auth.js only wakes up on a document carrying [data-auth-page];
// a document without one exercises the "every other page pays nothing" branch.
const documentShim = {
  readyState: 'complete',
  querySelector: function () { return null; },
  addEventListener: function () { /* never reached: readyState is not 'loading' */ }
};

// window-level listeners, so the cross-tab 'storage' handler can be fired and
// what auth.js says on window (`zc:leaving`) can be heard.
const windowListeners = {};

// Whether the browser says it has a connection. Node 20 has no navigator at
// all, and Node 22's has no onLine.
const navigatorShim = { onLine: true };

globalThis.window = globalThis;
Object.defineProperty(globalThis, 'localStorage', { value: localStorageShim, configurable: true, writable: true });
Object.defineProperty(globalThis, 'location', { value: locationShim, configurable: true, writable: true });
Object.defineProperty(globalThis, 'navigator', { value: navigatorShim, configurable: true, writable: true });
globalThis.document = documentShim;
globalThis.addEventListener = function (type, cb) {
  windowListeners[type] = (windowListeners[type] || []).concat(cb);
};
globalThis.removeEventListener = function (type, cb) {
  windowListeners[type] = (windowListeners[type] || []).filter(function (fn) { return fn !== cb; });
};
globalThis.dispatchEvent = function (event) {
  (windowListeners[event.type] || []).slice().forEach(function (cb) { cb(event); });
  return true;
};

// Load order mirrors the page: utils → seed data → config → store. auth.js
// itself is loaded per test by loadAuth().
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
const AUTH_PATH = require.resolve('../public/js/auth.js');
const SESSION_KEY = store.KEYS.session;
const CREDENTIALS_KEY = 'zc.demo.credentials';
const DEMO_UID = 'demo-you';

/* ------------------------------------------------------------------------
   Helpers
   ------------------------------------------------------------------------ */

/**
 * Load a fresh copy of auth.js, the way a page load would run it.
 * Its 8-second ready backstop is unref'd so it cannot hold the process open.
 * @returns {Object} the new ZC.auth
 */
function loadAuth() {
  delete require.cache[AUTH_PATH];
  delete window.ZC.auth;
  // Only the listeners of the instance under test may see a storage event, a
  // page being shown again or the browser coming back online.
  windowListeners.storage = [];
  windowListeners.pageshow = [];
  windowListeners.online = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = function (fn, ms) {
    const timer = realSetTimeout(fn, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return timer;
  };
  try {
    require('../public/js/auth.js');
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  return window.ZC.auth;
}

/**
 * Wipe storage, reseed the demo database and boot a fresh signed-out auth.
 * @returns {Promise<Object>} the booted ZC.auth
 */
async function resetWorld() {
  backing.clear();
  failWrites = null;
  navigatorShim.onLine = true;
  locationShim.pathname = '/dashboard.html';
  locationShim.search = '';
  locationShim.replaced.length = 0;
  assert.equal(await store.seedDemo(false), true, 'a cleared world must reseed');
  const auth = loadAuth();
  await auth.ready;
  return auth;
}

/** Let queued microtasks and the odd timer callback run. */
function tick(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms || 10); });
}

/**
 * Run a guard that is expected to navigate. Those never resolve on purpose,
 * so race the promise against a short wait.
 * @param {Promise} promise the guard's return value
 * @returns {Promise<string>} 'pending' when it correctly never settled
 */
function navigates(promise) {
  return Promise.race([
    promise.then(function () { return 'resolved'; }),
    tick(25).then(function () { return 'pending'; })
  ]);
}

/** Run work with the console muted — for paths that warn on purpose. */
async function quiet(fn) {
  const warn = console.warn;
  const error = console.error;
  console.warn = function () { /* expected */ };
  console.error = function () { /* expected */ };
  try {
    return await fn();
  } finally {
    console.warn = warn;
    console.error = error;
  }
}

/** Read one storage entry as parsed JSON (null when absent). */
function raw(key) {
  const value = backing.get(key);
  return value === undefined ? null : JSON.parse(value);
}

/** The stored credential record for an email, or undefined. */
function credential(email) {
  return (raw(CREDENTIALS_KEY) || {})[email];
}

/** SHA-256 of salt+password, hex — the hash auth.js must have produced. */
function sha256Hex(salt, password) {
  return nodeCrypto.createHash('sha256').update(String(salt) + String(password)).digest('hex');
}

/** Fire the window 'storage' event the way another tab would. */
function fireStorage(key) {
  (windowListeners.storage || []).forEach(function (cb) { cb({ key: key }); });
}

/**
 * Fire the window 'pageshow' event: `persisted` true is the back-forward
 * cache handing a page back, false is an ordinary load ending.
 * @param {boolean} persisted whether the page is being restored
 * @returns {boolean} whether a listener stopped the event reaching the rest
 */
function showPage(persisted) {
  let stopped = false;
  window.dispatchEvent({
    type: 'pageshow',
    persisted: persisted,
    stopImmediatePropagation: function () { stopped = true; }
  });
  return stopped;
}

/* ------------------------------------------------------------------------
   1. Backend selection and the first auth state
   ------------------------------------------------------------------------ */

test('a clean world boots into the demo backend, signed out, and settles ready', async function () {
  const auth = await resetWorld();
  assert.equal(auth.mode, 'demo', 'no Firebase config means the demo backend');
  assert.equal(await auth.ready, null, 'ready resolves with the doc, which is nothing yet');
  assert.equal(auth.current, null);
  assert.equal(auth.doc, null);
  assert.equal(backing.has(SESSION_KEY), false, 'no session was invented');
});

/* ------------------------------------------------------------------------
   2. Sign-up
   ------------------------------------------------------------------------ */

test('signUp mints a local account, a credential record, a UserDoc and a session', async function () {
  const auth = await resetWorld();
  const result = await auth.signUp('  Alice@Example.COM ', 'correct horse', '  Alice  ');
  assert.equal(result.ok, true);
  assert.equal(result.error, undefined);

  // The uid is namespaced so it can never collide with a bundled seed profile.
  const uid = result.user.uid;
  assert.ok(/^local-/.test(uid), 'demo accounts get a local- uid');

  // The vault key is the trimmed, lowercased address — and so is the doc.
  const record = credential('alice@example.com');
  assert.ok(record, 'the credential record is keyed by the normalised email');
  assert.equal(record.uid, uid);
  assert.equal(result.user.email, 'alice@example.com');
  assert.equal(result.user.displayName, 'Alice', 'the display name is trimmed');
  assert.equal(result.user.profileComplete, false, 'a new account still owes us onboarding');

  // The UserDoc really landed in the store, not just in memory.
  const stored = await store.getUser(uid);
  assert.equal(stored.email, 'alice@example.com');
  assert.equal(stored.displayName, 'Alice');

  // The live surface and the session record agree with each other.
  assert.deepEqual(auth.current, { uid: uid, email: 'alice@example.com', displayName: 'Alice' });
  assert.equal(auth.doc.uid, uid);
  const session = raw(SESSION_KEY);
  assert.equal(session.uid, uid);
  assert.equal(session.email, 'alice@example.com');
  assert.ok(isFinite(Date.parse(session.at)), 'the session is stamped');
});

test('signUp validates the email, the password length and the display name', async function () {
  const auth = await resetWorld();

  assert.equal((await auth.signUp('not-an-email', 'longenough', 'Alice')).error,
    'That email address does not look right.');
  assert.equal((await auth.signUp('alice@example', 'longenough', 'Alice')).error,
    'That email address does not look right.', 'a missing TLD is not an address');
  assert.equal((await auth.signUp('alice@example.com', 'sevench', 'Alice')).error,
    'Please pick a password with at least 8 characters.');
  assert.equal((await auth.signUp('alice@example.com', '', 'Alice')).error,
    'Please pick a password with at least 8 characters.');
  assert.equal((await auth.signUp('alice@example.com', 'longenough', 'A')).error,
    'Please use a display name between 2 and 40 characters.');
  assert.equal((await auth.signUp('alice@example.com', 'longenough', 'x'.repeat(41))).error,
    'Please use a display name between 2 and 40 characters.');

  assert.equal((await auth.signUp('alice@example.12', 'longenough', 'Alice')).error,
    'That email address does not look right.', 'a numeric TLD is not one');

  // Internationalised domains, as a browser's email field hands them over
  // (punycode) and as typed. Both are addresses Firebase Auth accepts.
  assert.equal((await auth.signUp('ivan@xn--80a1acny.xn--p1ai', 'longenough', 'Ivan')).ok, true,
    'a punycode TLD is a TLD');
  assert.equal((await auth.signUp('li@例子.中国', 'longenough', 'Li')).ok, true,
    'a TLD in another script is a TLD');
  // The vowel signs and viramas of Devanagari, Tamil and Sinhala are combining
  // marks, not letters, and a browser hands these over as typed whenever it
  // is not the one punycoding the field: a password manager filling it, or a
  // browser that does not convert type=email values.
  assert.equal((await auth.signUp('raj@example.भारत', 'longenough', 'Raj')).ok, true,
    'a Devanagari TLD is a TLD');
  assert.equal((await auth.signUp('kumar@example.இந்தியா', 'longenough', 'Kumar')).ok, true,
    'a Tamil TLD is a TLD');
  assert.equal((await auth.signUp('nimal@example.ලංකා', 'longenough', 'Nimal')).ok, true,
    'a Sinhala TLD is a TLD');
  // Marks ride on letters; they are not letters of their own.
  assert.equal((await auth.signUp('mark@example.\u093E\u0947', 'longenough', 'Mark')).error,
    'That email address does not look right.', 'a TLD of marks alone is not one');
  assert.equal((await auth.signUp('one@example.\u092D\u093E', 'longenough', 'One')).error,
    'That email address does not look right.', 'nor is one letter wearing a mark');

  // An 8-character password is exactly on the allowed side of the boundary.
  assert.equal((await auth.signUp('alice@example.com', 'eightchr', 'Al')).ok, true);

  // Nothing that failed validation left a trace.
  assert.deepEqual(Object.keys(raw(CREDENTIALS_KEY)).sort(),
    ['alice@example.com', 'ivan@xn--80a1acny.xn--p1ai', 'li@例子.中国',
      'raj@example.भारत', 'kumar@example.இந்தியா', 'nimal@example.ලංකා'].sort());
  assert.equal(auth.current.email, 'alice@example.com');
});

// The least a display name may be is counted on what of it can be seen
// (ZC.util.visibleText). Counted as typed, a name of U+2069 and U+202E, two
// characters, made an account in the sign-up form, and the store kept it
// empty, as it keeps a name without the controls that set a direction; two
// U+200F, or U+001C and U+0085, made one with a name drawn as nothing. The
// most is counted as typed, as the box's maxlength counts.
test('signUp counts the least a display name may be on what of it can be seen', async function () {
  const auth = await resetWorld();
  const SHOWS_NOTHING = {
    'two controls': '\u2069\u202E',
    'two RIGHT-TO-LEFT MARKs': '\u200F\u200F',
    'two characters that end a paragraph': '\u001C\u0085',
    'two zero-width spaces': '\u200B\u200B',
    'a mark beside a control': '\u200F\u2069'
  };
  for (const label of Object.keys(SHOWS_NOTHING)) {
    assert.equal(SHOWS_NOTHING[label].length, 2, label + ' is two characters as typed');
    assert.equal((await auth.signUp('nobody@example.com', 'longenough', SHOWS_NOTHING[label])).error,
      'Please use a display name between 2 and 40 characters.', label);
  }
  assert.equal((await auth.signUp('nobody@example.com', 'longenough', 'A\u200F\u200F')).error,
    'Please use a display name between 2 and 40 characters.', 'one letter with two marks is one');
  assert.deepEqual(Object.keys(raw(CREDENTIALS_KEY) || {}), [], 'and none of them made an account');

  // Two letters with a mark or a control between them are two, and the name
  // is kept as the store keeps it: the mark stays, the control goes.
  const marked = await auth.signUp('al@example.com', 'longenough', 'A\u200Fl');
  assert.equal(marked.ok, true);
  assert.equal(marked.user.displayName, 'A\u200Fl');
  const controlled = await auth.signUp('bo@example.com', 'longenough', 'B\u2069o');
  assert.equal(controlled.ok, true);
  assert.equal(controlled.user.displayName, 'Bo');

  // The most is still counted as typed: forty letters with a mark among them
  // are forty-one, one more than the box takes.
  assert.equal((await auth.signUp('long@example.com', 'longenough', 'x'.repeat(20) + '\u200F' + 'x'.repeat(20))).error,
    'Please use a display name between 2 and 40 characters.');
});

test('signUp rejects a duplicate email case-insensitively and keeps the first account', async function () {
  const auth = await resetWorld();
  const first = await auth.signUp('alice@example.com', 'correct horse', 'Alice');
  await auth.signOut();

  const again = await auth.signUp('  ALICE@Example.com  ', 'a different password', 'Impostor');
  assert.equal(again.ok, false);
  assert.equal(again.error, 'That email already has an account. Try signing in instead.');
  assert.equal(again.user, undefined);

  // The vault still holds exactly one record, still pointing at Alice.
  const map = raw(CREDENTIALS_KEY);
  assert.equal(Object.keys(map).length, 1);
  assert.equal(map['alice@example.com'].uid, first.user.uid);
  assert.equal(auth.current, null, 'a rejected sign-up signs nobody in');

  // And the original password still works.
  assert.equal((await auth.signIn('alice@example.com', 'correct horse')).ok, true);
});

test('signUp reports a browser that refuses to store the account, and creates nothing', async function () {
  const auth = await resetWorld();
  failWrites = /credentials/;
  const result = await quiet(function () { return auth.signUp('bob@example.com', 'longenough1', 'Bob'); });
  failWrites = null;

  assert.equal(result.ok, false);
  assert.equal(result.error,
    'This browser refused to save the account. Check that storage is not full or blocked.');
  assert.equal(backing.has(CREDENTIALS_KEY), false, 'nothing was written');
  assert.equal(backing.has(SESSION_KEY), false, 'and nobody was signed in');
  assert.equal(auth.current, null);
});

/* ------------------------------------------------------------------------
   3. The demo credential vault
   ------------------------------------------------------------------------ */

test('passwords are stored as salted SHA-256 and never in plain text', async function () {
  const auth = await resetWorld();
  await auth.signUp('alice@example.com', 'correct horse battery', 'Alice');
  const record = credential('alice@example.com');

  // Real crypto.subtle output: 16 salt bytes and a 32-byte digest, both hex.
  assert.match(record.salt, /^[0-9a-f]{32}$/);
  assert.match(record.hash, /^[0-9a-f]{64}$/);
  assert.equal(record.hash, sha256Hex(record.salt, 'correct horse battery'),
    'the stored hash is SHA-256(salt + password) — the subtle path really ran');

  // The record carries nothing else, and the plaintext appears nowhere in
  // the whole demo database.
  assert.deepEqual(Object.keys(record).sort(), ['hash', 'salt', 'uid']);
  const everything = Array.from(backing.values()).join('\n');
  assert.equal(everything.indexOf('correct horse battery'), -1, 'no plaintext password anywhere');
});

test('two accounts sharing a password get different salts and different hashes', async function () {
  const auth = await resetWorld();
  await auth.signUp('alice@example.com', 'the same password', 'Alice');
  await auth.signOut();
  await auth.signUp('bob@example.com', 'the same password', 'Bob');

  const alice = credential('alice@example.com');
  const bob = credential('bob@example.com');
  assert.notEqual(alice.salt, bob.salt, 'each account gets a fresh salt');
  assert.notEqual(alice.hash, bob.hash, 'so identical passwords do not collide');
  assert.notEqual(alice.uid, bob.uid);
  assert.equal(bob.hash, sha256Hex(bob.salt, 'the same password'));
});

test('without crypto.subtle the documented weak fallback still round-trips', async function () {
  const auth = await resetWorld();
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  // A non-secure origin (file://, plain http) has no crypto at all.
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
  try {
    await quiet(function () { return auth.signUp('weak@example.com', 'longenough1', 'Weak'); });
    const record = credential('weak@example.com');
    assert.match(record.hash, /^weak-[0-9a-f]+$/, 'the fallback hash is marked as such');
    assert.match(record.salt, /^[0-9a-f]{32}$/, 'Math.random still produces a full-width salt');
    assert.equal(record.hash.indexOf('longenough1'), -1, 'still no plaintext');

    await auth.signOut();
    assert.equal((await auth.signIn('weak@example.com', 'longenough1')).ok, true, 'the fallback verifies');
    assert.equal((await auth.signIn('weak@example.com', 'longenough2')).ok, false, 'and still rejects');
  } finally {
    Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
  }
  assert.equal(typeof globalThis.crypto.subtle, 'object', 'the real crypto is back for later tests');
});

/* ------------------------------------------------------------------------
   4. Sign-in
   ------------------------------------------------------------------------ */

test('signIn accepts the right password, normalising the address on the way in', async function () {
  const auth = await resetWorld();
  const created = await auth.signUp('alice@example.com', 'correct horse', 'Alice');
  await auth.signOut();

  const result = await auth.signIn('  ALICE@Example.COM  ', 'correct horse');
  assert.equal(result.ok, true);
  assert.equal(result.user.uid, created.user.uid);
  assert.equal(result.user.displayName, 'Alice', 'the existing doc keeps its name');
  assert.equal(auth.current.uid, created.user.uid);
  assert.equal(auth.doc.uid, created.user.uid);
  assert.equal(raw(SESSION_KEY).uid, created.user.uid, 'the session was rewritten');
  assert.equal(raw(SESSION_KEY).displayName, 'Alice');
});

test('signIn fails identically for a wrong password and an unknown email, leaking no codes', async function () {
  const auth = await resetWorld();
  await auth.signUp('alice@example.com', 'correct horse', 'Alice');
  await auth.signOut();

  const wrong = await auth.signIn('alice@example.com', 'correct hoarse');
  const unknown = await auth.signIn('ghost@example.com', 'correct horse');
  assert.equal(wrong.ok, false);
  assert.equal(unknown.ok, false);
  assert.equal(wrong.error, 'That email and password do not match an account.');
  assert.equal(unknown.error, wrong.error, 'the two are indistinguishable, so nothing is enumerable');
  assert.equal(wrong.error.indexOf('auth/'), -1, 'no raw Firebase code reaches the screen');
  assert.equal(wrong.error.indexOf('Firebase'), -1);
  assert.equal(wrong.user, undefined);
  assert.equal(auth.current, null, 'a failed sign-in signs nobody in');
  assert.equal(backing.has(SESSION_KEY), false, 'and writes no session');

  // The password is case-sensitive, as the page copy promises.
  assert.equal((await auth.signIn('alice@example.com', 'Correct Horse')).ok, false);
});

test('signIn checks its inputs before touching the vault', async function () {
  const auth = await resetWorld();
  assert.equal((await auth.signIn('nonsense', 'correct horse')).error,
    'That email address does not look right.');
  assert.equal((await auth.signIn('alice@example.com', '')).error, 'Please enter your password.');
  assert.equal((await auth.signIn('alice@example.com', null)).error, 'Please enter your password.');
  assert.equal(auth.current, null);
});

/* ------------------------------------------------------------------------
   5. Sign-out
   ------------------------------------------------------------------------ */

test('signOut clears the session, the cached doc and the identity', async function () {
  const auth = await resetWorld();
  await auth.signUp('alice@example.com', 'correct horse', 'Alice');
  assert.ok(backing.has(SESSION_KEY));

  const result = await auth.signOut();
  assert.deepEqual(result, { ok: true });
  assert.equal(auth.current, null);
  assert.equal(auth.doc, null);
  assert.equal(backing.has(SESSION_KEY), false, 'the session record is gone');
  assert.ok(backing.has(CREDENTIALS_KEY), 'but the account itself survives a sign-out');

  // Signing out twice is a clean no-op, not an error.
  assert.deepEqual(await auth.signOut(), { ok: true });
  assert.equal(auth.current, null);
});

/* ------------------------------------------------------------------------
   6. Session persistence, reloads and other tabs
   ------------------------------------------------------------------------ */

test('a reload adopts the stored session and re-resolves ready with the doc', async function () {
  const auth = await resetWorld();
  const created = await auth.signUp('alice@example.com', 'correct horse', 'Alice');

  // "Reload the page": a brand-new module instance reading the same storage.
  const reloaded = loadAuth();
  const doc = await reloaded.ready;
  assert.notEqual(reloaded, auth, 'this really is a second instance');
  assert.equal(doc.uid, created.user.uid, 'ready resolves with the restored doc');
  assert.equal(reloaded.current.uid, created.user.uid);
  assert.equal(reloaded.current.email, 'alice@example.com');
  assert.equal(reloaded.doc.displayName, 'Alice');

  // A bare-string session (the older shape) is still understood.
  backing.set(SESSION_KEY, JSON.stringify(DEMO_UID));
  const legacy = loadAuth();
  await legacy.ready;
  assert.equal(legacy.current.uid, DEMO_UID, 'a string session names the uid');
  assert.equal(legacy.doc.displayName, 'You');
});

test('a session pointing at a deleted account is dropped, not adopted', async function () {
  const auth = await resetWorld();
  await auth.signInAsDemoUser();
  assert.equal(raw(SESSION_KEY).uid, DEMO_UID);

  // Another page (or another tab) deleted the account under us.
  await store.deleteAccountData(DEMO_UID);
  const reloaded = loadAuth();
  assert.equal(await reloaded.ready, null, 'ready settles signed out');
  assert.equal(reloaded.current, null);
  assert.equal(backing.has(SESSION_KEY), false, 'the stale session was cleared');

  // A corrupt session value is ignored the same way.
  backing.set(SESSION_KEY, 'not json{');
  const afterCorrupt = await quiet(async function () {
    const instance = loadAuth();
    await instance.ready;
    return instance;
  });
  assert.equal(afterCorrupt.current, null);
});

test('a demo reset keeps an account made in this browser signed in, under its own name', async function () {
  // Settings' "Reset demo data" says the accounts made here stay signed up.
  // The reset wiped every user document and the seed rebuilds only its own,
  // so after the reload Settings does, the session named an account with no
  // document: it was dropped as deleted, and signing in again with the same
  // password made a blank document, with no name, in place of the old one.
  const auth = await resetWorld();
  const made = await auth.signUp('alice@example.com', 'correct horse', 'Alice');
  assert.equal(made.ok, true);
  await store.updateUser(made.user.uid, { profile: { bio: 'Written before the reset.' } });
  assert.equal(await store.resetDemo(), true);

  const reloaded = loadAuth();
  const doc = await reloaded.ready;
  assert.equal(doc && doc.uid, made.user.uid, 'the session outlives the reset');
  assert.equal(reloaded.doc.displayName, 'Alice');
  assert.equal(reloaded.doc.profile.bio, 'Written before the reset.');

  await reloaded.signOut();
  const again = await reloaded.signIn('alice@example.com', 'correct horse');
  assert.equal(again.ok, true);
  assert.equal(again.user.displayName, 'Alice', 'signing in again finds the same document');
});

test('a storage event from another tab signs out, switches account, or is ignored', async function () {
  const auth = await resetWorld();
  await auth.signInAsDemoUser();

  // Another tab signed out: the session key is gone.
  backing.delete(SESSION_KEY);
  fireStorage(SESSION_KEY);
  assert.equal(auth.current, null, 'sign-out in one tab is sign-out in all of them');

  // Another tab signed in as somebody else.
  await store.createUser('other-tab', { email: 'other@example.com', displayName: 'Other' });
  backing.set(SESSION_KEY, JSON.stringify({ uid: 'other-tab' }));
  fireStorage(SESSION_KEY);
  await tick();
  assert.equal(auth.current.uid, 'other-tab');
  assert.equal(auth.doc.displayName, 'Other');

  // An unrelated key changing is none of auth.js's business.
  backing.set('zc.demo.users', backing.get('zc.demo.users'));
  fireStorage('zc.demo.users');
  assert.equal(auth.current.uid, 'other-tab', 'still signed in');
});

test('refresh re-reads the document for the signed-in account only', async function () {
  const auth = await resetWorld();
  await auth.signInAsDemoUser();
  assert.equal(auth.doc.plan, 'free');

  // Another page upgraded the plan behind our back.
  await store.updateUser(DEMO_UID, { plan: 'premium' });
  assert.equal(auth.doc.plan, 'free', 'the cached doc is stale until asked');
  const refreshed = await auth.refresh();
  assert.equal(refreshed.plan, 'premium');
  assert.equal(auth.doc.plan, 'premium', 'the cache was replaced');

  await auth.signOut();
  assert.equal(await auth.refresh(), null, 'nothing to refresh when signed out');
});

// Refreshes overlap: a re-read that a ping from another tab starts while a
// save is out, then the save's own. They were published in the order their
// reads landed, so the older one, landing last, put a copy from before the
// save back on every page that follows the account, and Settings, whose
// guard had closed with the save, painted its switch from it.
test('overlapping refreshes keep the copy read last, whatever order their reads land in', async function () {
  const auth = await resetWorld();
  await auth.signInAsDemoUser();
  const real = store.getUser;
  const held = [];
  store.getUser = function (uid) {
    return new Promise(function (resolve) {
      held.push(function (fields) { resolve(Object.assign({}, auth.doc, { uid: uid }, fields)); });
    });
  };
  const heard = [];
  const stop = auth.onChange(function (doc) { heard.push(doc ? doc.plan : null); });
  try {
    await tick();
    heard.length = 0;
    const older = auth.refresh();
    const newer = auth.refresh();
    held[1]({ plan: 'premium' });
    await newer;
    held[0]({ plan: 'free' });
    const answer = await older;
    assert.equal(auth.doc.plan, 'premium', 'the copy read last stays published');
    assert.deepEqual(heard, ['premium'], 'and the older one is not handed out after it');
    assert.equal(answer.plan, 'premium', 'the refresh it overtook answers with the copy published');
  } finally {
    store.getUser = real;
    stop();
  }
});

// A refresh still out when the session changes read the account that left.
// It was published all the same: a signed-out page was handed that account's
// copy, and a page signed in as someone else the other account's.
test('a refresh still out when the account signs out, or another signs in, publishes nothing', async function () {
  const auth = await resetWorld();
  await auth.signInAsDemoUser();
  const real = store.getUser;
  let release = null;
  const holdNext = function () {
    store.getUser = function (uid) {
      store.getUser = real;
      return new Promise(function (resolve) {
        release = function (copy) { resolve(copy || real.call(store, uid)); };
      });
    };
  };
  const heard = [];
  const stop = auth.onChange(function (doc) { heard.push(doc ? doc.uid : null); });
  try {
    await tick();
    holdNext();
    const out = auth.refresh();
    await auth.signOut();
    heard.length = 0;
    release();
    await out;
    assert.equal(auth.current, null, 'still signed out');
    assert.equal(auth.doc, null, 'and no copy of the account that left is published');
    assert.deepEqual(heard, [], 'nor handed to the page');

    await auth.signInAsDemoUser();
    holdNext();
    const left = auth.refresh();
    const made = await auth.signUp('someone.else@example.com', 'long enough', 'Someone Else');
    assert.equal(made.ok, true);
    const other = auth.current.uid;
    assert.notEqual(other, DEMO_UID);
    heard.length = 0;
    release();
    await left;
    assert.equal(auth.current.uid, other, 'still signed in as the other account');
    assert.equal(auth.doc.uid, other, 'with its own copy published, not the one that left');
    assert.deepEqual(heard, [], 'and nothing handed to the page');

    // Out and back in as the same account: the read still out was of the
    // session that ended, older than the copy the sign-in read.
    await auth.signOut();
    await auth.signInAsDemoUser();
    holdNext();
    const before = auth.refresh();
    const kept = auth.doc;
    await auth.signOut();
    await auth.signInAsDemoUser();
    const fresh = auth.doc;
    heard.length = 0;
    release(Object.assign({}, kept, { plan: 'stale' }));
    await before;
    assert.equal(auth.doc, fresh, 'the copy the sign-in read stays published');
    assert.deepEqual(heard, [], 'and the older one is not handed to the page');

    // From this account straight to another and back, with no sign-out in
    // between: the read still out was of the first session, older than the
    // copy the sign-in back read.
    holdNext();
    const across = auth.refresh();
    const left2 = auth.doc;
    const third = await auth.signUp('a.third@example.com', 'long enough', 'A Third');
    assert.equal(third.ok, true);
    assert.notEqual(auth.current.uid, DEMO_UID);
    await auth.signInAsDemoUser();
    const back = auth.doc;
    assert.equal(auth.current.uid, DEMO_UID);
    heard.length = 0;
    release(Object.assign({}, left2, { plan: 'stale' }));
    await across;
    assert.equal(auth.doc, back, 'the copy the sign-in back read stays published');
    assert.deepEqual(heard, [], 'and the older one is not handed to the page');
  } finally {
    store.getUser = real;
    stop();
  }
});

/* ------------------------------------------------------------------------
   7. onChange subscribers
   ------------------------------------------------------------------------ */

test('onChange fires on the settled state, on sign-in and on sign-out, and unsubscribes', async function () {
  const auth = await resetWorld();
  const seen = [];
  const off = auth.onChange(function (doc) { seen.push(doc ? doc.uid : null); });

  // The first call reports the already-settled state, asynchronously.
  await tick();
  assert.deepEqual(seen, [null], 'a subscriber hears the current state once');

  await auth.signInAsDemoUser();
  assert.deepEqual(seen, [null, DEMO_UID], 'sign-in notifies');

  await auth.signOut();
  assert.deepEqual(seen, [null, DEMO_UID, null], 'sign-out notifies');

  off();
  await auth.signInAsDemoUser();
  assert.deepEqual(seen, [null, DEMO_UID, null], 'an unsubscribed listener hears nothing more');

  // Unsubscribing twice, or subscribing a non-function, must not throw.
  off();
  assert.equal(typeof auth.onChange(null), 'function', 'a non-function still gets a no-op unsubscribe');
  auth.onChange(null)();
});

test('one listener that throws never robs the others of their notification', async function () {
  const auth = await resetWorld();
  const order = [];
  const offA = auth.onChange(function () { order.push('a'); throw new Error('listener boom'); });
  const offB = auth.onChange(function () { order.push('b'); });
  await quiet(function () { return tick(); });

  order.length = 0;
  await quiet(function () { return auth.signInAsDemoUser(); });
  assert.deepEqual(order, ['a', 'b'], 'the second listener still ran');
  assert.equal(auth.current.uid, DEMO_UID, 'and the sign-in itself succeeded');
  offA();
  offB();
});

/* ------------------------------------------------------------------------
   8. The bundled demo account
   ------------------------------------------------------------------------ */

test('signInAsDemoUser seeds the database and lands on the bundled profile', async function () {
  backing.clear();
  failWrites = null;
  locationShim.replaced.length = 0;
  const auth = loadAuth();
  await auth.ready;
  assert.equal(backing.size, 0, 'nothing is stored before the demo button is pressed');

  const result = await auth.signInAsDemoUser();
  assert.equal(result.ok, true);
  assert.equal(result.user.uid, DEMO_UID);
  assert.equal(result.user.displayName, 'You');
  assert.equal(result.user.profileComplete, true, 'the bundled profile is ready to swipe');
  assert.equal(Object.keys(raw('zc.demo.users')).length, 32, 'the whole cast was seeded');
  assert.equal(auth.current.uid, DEMO_UID);
  assert.equal(raw(SESSION_KEY).uid, DEMO_UID);
  assert.equal(raw(SESSION_KEY).email, 'you@example.com');
  assert.equal(credential('you@example.com'), undefined, 'the demo account has no password to store');
});

test('signInAsDemoUser recreates a blank account when demo-you has been deleted', async function () {
  const auth = await resetWorld();
  await store.deleteAccountData(DEMO_UID);
  assert.equal(await store.getUser(DEMO_UID), null);

  // The seed flag is still set, so seedDemo(false) does nothing here — the
  // account has to be rebuilt from scratch.
  const result = await auth.signInAsDemoUser();
  assert.equal(result.ok, true);
  assert.equal(result.user.uid, DEMO_UID);
  assert.equal(result.user.email, 'you@example.com');
  assert.equal(result.user.displayName, 'You');
  assert.equal(result.user.profileComplete, false, 'a rebuilt demo account starts empty');
  assert.equal(auth.current.uid, DEMO_UID);
  assert.equal(raw(SESSION_KEY).uid, DEMO_UID);
});

/* ------------------------------------------------------------------------
   9. Route guards
   ------------------------------------------------------------------------ */

test('requireAuth passes a signed-in visitor through untouched', async function () {
  const auth = await resetWorld();
  await auth.signInAsDemoUser();
  const doc = await auth.requireAuth();
  assert.equal(doc.uid, DEMO_UID);
  assert.deepEqual(locationShim.replaced, [], 'no redirect for someone who belongs here');
});

test('requireAuth sends a signed-out visitor to auth.html with a ?next= back here', async function () {
  const auth = await resetWorld();
  locationShim.pathname = '/matches.html';
  locationShim.search = '?tab=1&next=%2Falready-here';

  assert.equal(await navigates(auth.requireAuth()), 'pending', 'the guard never resolves once it navigates');
  assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fmatches.html%3Ftab%3D1'],
    'the current URL comes along, and an inherited next= is dropped so redirects cannot nest');

  // A custom destination keeps the same treatment, merging into its query.
  locationShim.replaced.length = 0;
  locationShim.pathname = '/settings.html';
  locationShim.search = '';
  await navigates(auth.requireAuth({ redirect: 'welcome.html?a=1' }));
  assert.deepEqual(locationShim.replaced, ['welcome.html?a=1&next=%2Fsettings.html']);
});

test('requireGuest lets signed-out visitors stay and sends signed-in ones on', async function () {
  const auth = await resetWorld();
  locationShim.pathname = '/auth.html';

  assert.equal(await auth.requireGuest(), null, 'a signed-out visitor may stay');
  assert.deepEqual(locationShim.replaced, []);

  await auth.signInAsDemoUser();
  assert.equal(await navigates(auth.requireGuest()), 'pending');
  assert.deepEqual(locationShim.replaced, ['dashboard.html'], 'the default destination is the deck');

  // An honest ?next= is obeyed, in either spelling.
  locationShim.replaced.length = 0;
  locationShim.search = '?next=matches.html';
  await navigates(auth.requireGuest());
  assert.deepEqual(locationShim.replaced, ['matches.html']);

  locationShim.replaced.length = 0;
  locationShim.search = '?next=%2Fsettings';
  await navigates(auth.requireGuest());
  assert.deepEqual(locationShim.replaced, ['/settings']);
});

test('requireGuest refuses an off-site ?next= and will not loop back to this page', async function () {
  const auth = await resetWorld();
  await auth.signInAsDemoUser();
  locationShim.pathname = '/auth.html';

  const hostile = [
    '//evil.example/x',            // protocol-relative
    'https://evil.example/x',      // absolute, other origin
    'javascript:alert(1)',         // a scheme, not a path
    '\\\\evil.example',            // backslashes some parsers read as slashes
    '/\\evil.example',             // mixed slash trick
    '/\t/evil.example/x',          // a tab the URL parser deletes, leaving //evil.example
    '/\n/evil.example/x',          // the same with a newline
    '/\r/evil.example/x',          // and a carriage return
    ''                             // empty
  ];
  for (let i = 0; i < hostile.length; i += 1) {
    locationShim.replaced.length = 0;
    locationShim.search = '?next=' + encodeURIComponent(hostile[i]);
    await navigates(auth.requireGuest());
    assert.deepEqual(locationShim.replaced, ['dashboard.html'],
      JSON.stringify(hostile[i]) + ' must fall back to the default destination');
  }

  // A ?next= naming the page we are already on would be a redirect loop; both
  // spellings of it are ignored in favour of the fallback.
  locationShim.replaced.length = 0;
  locationShim.search = '?next=auth.html';
  await navigates(auth.requireGuest());
  assert.deepEqual(locationShim.replaced, ['dashboard.html']);

  locationShim.replaced.length = 0;
  locationShim.search = '?next=%2Fauth%3Fmode%3Dsignup';
  await navigates(auth.requireGuest());
  assert.deepEqual(locationShim.replaced, ['dashboard.html'], 'the suffix-less spelling loops too');
});

test('requireProfile insists on onboarding, and defers to requireAuth when signed out', async function () {
  const auth = await resetWorld();
  locationShim.pathname = '/dashboard.html';

  // Signed out: only the sign-in redirect happens — the profile page is never
  // offered to someone who has no account.
  assert.equal(await navigates(auth.requireProfile()), 'pending');
  assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fdashboard.html']);

  // Signed in with a finished profile: straight through.
  locationShim.replaced.length = 0;
  await auth.signInAsDemoUser();
  const doc = await auth.requireProfile();
  assert.equal(doc.uid, DEMO_UID);
  assert.deepEqual(locationShim.replaced, []);

  // Signed in without one: off to onboarding, carrying the page it was asked
  // for so onboarding can hand them back to it.
  await store.updateUser(DEMO_UID, { profileComplete: false });
  await auth.refresh();
  assert.equal(await navigates(auth.requireProfile()), 'pending');
  assert.deepEqual(locationShim.replaced, ['profile.html?onboarding=1&next=%2Fdashboard.html']);
});

test('a guard that sends the page away says zc:leaving on window first, and one that lets it stay says nothing', async function () {
  const auth = await resetWorld();
  locationShim.pathname = '/matches.html';
  // How many navigations had already been asked for each time it was heard.
  const heard = [];
  const onLeaving = function () { heard.push(locationShim.replaced.length); };
  window.addEventListener('zc:leaving', onLeaving);
  try {
    await auth.signInAsDemoUser();
    assert.equal((await auth.requireAuth()).uid, DEMO_UID);
    assert.deepEqual(heard, [], 'a page allowed to stay is told nothing');

    // Another tab signs out under a guarded page, which leaves for the sign-in
    // page. matches.js asks before the page is left while a message is
    // sending, and in a browser that question stopped this navigation, so the
    // page has to be told before location.replace is called, not after.
    backing.delete(SESSION_KEY);
    fireStorage(SESSION_KEY);
    assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fmatches.html']);
    assert.deepEqual(heard, [0], 'told once, before the navigation was asked for');

    // The signed-out visitor's redirect is told the same way.
    assert.equal(await navigates(auth.requireAuth()), 'pending');
    assert.deepEqual(heard, [0, 1]);
    assert.equal(locationShim.replaced.length, 2);
  } finally {
    window.removeEventListener('zc:leaving', onLeaving);
  }
});

test('a guarded page the back-forward cache hands back after its own Sign out leaves for the sign-in page', async function () {
  const auth = await resetWorld();
  locationShim.pathname = '/matches.html';
  locationShim.search = '?m=demo-you_sam-whitfield';
  await auth.signInAsDemoUser();
  assert.equal((await auth.requireAuth()).uid, DEMO_UID);

  // The page's own Sign out. app.js goes to the landing page after it, with
  // a history entry, so Back can hand this same document back, conversation,
  // composer and all, with nobody signed in. It stayed up as the account that
  // had left, and a message sent from it was stored as that account.
  assert.deepEqual(await auth.signOut(), { ok: true });
  assert.deepEqual(locationShim.replaced, [], 'its own Sign out leaves where to go to app.js');
  assert.equal(showPage(false), false, 'an ordinary load ending is not a restore');
  assert.deepEqual(locationShim.replaced, []);

  const stopped = showPage(true);
  assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fmatches.html%3Fm%3Ddemo-you_sam-whitfield'],
    'shown again with nobody signed in, it leaves the way a sign-out in another tab makes it leave');
  assert.equal(stopped, true, 'and the page scripts do not pick the conversation back up on the way out');

  // A page shown again with its own account still signed in stays, and the
  // page scripts get their restore.
  locationShim.replaced.length = 0;
  const still = await resetWorld();
  locationShim.pathname = '/matches.html';
  await still.signInAsDemoUser();
  await still.requireAuth();
  assert.equal(showPage(true), false);
  assert.deepEqual(locationShim.replaced, [], 'nothing changed under it, so it stays');
});

test('a page that signed itself out follows later session changes once it is shown again', async function () {
  const auth = await resetWorld();
  locationShim.pathname = '/matches.html';
  await auth.signInAsDemoUser();
  await auth.requireAuth();
  await auth.signOut();

  // Signed back in as the same account on another page, then Back: the
  // restored page is that account's again, and stays.
  backing.set(SESSION_KEY, JSON.stringify({ uid: DEMO_UID }));
  fireStorage(SESSION_KEY);
  await tick();
  showPage(true);
  assert.deepEqual(locationShim.replaced, [], 'its own account is signed in again');
  assert.equal(auth.current.uid, DEMO_UID);

  // Somebody else signs in, in another tab. The mark its own Sign out set,
  // to keep that sign-out from being taken for another tab's doing, used to
  // last as long as the page did, and the page ignored every change after
  // it: it took on the new account while still showing the old one's
  // conversation, and sending as it.
  await store.createUser('other-tab', { email: 'other@example.com', displayName: 'Other' });
  backing.set(SESSION_KEY, JSON.stringify({ uid: 'other-tab' }));
  fireStorage(SESSION_KEY);
  assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fmatches.html'],
    'the page leaves, as one that never signed itself out does');
});

test('a restored page follows the session as it is stored now, not as the page last heard it', async function () {
  // A browser need not deliver another page's storage event to a page in the
  // back-forward cache, so a page shown again can still hold an account that
  // has since signed out elsewhere. The restore reads the stored session
  // itself rather than trusting what this page last heard.
  const auth = await resetWorld();
  locationShim.pathname = '/matches.html';
  await auth.signInAsDemoUser();
  await auth.requireAuth();
  backing.delete(SESSION_KEY);
  assert.equal(auth.current.uid, DEMO_UID, 'the page never heard the sign-out');
  assert.equal(showPage(true), true, 'shown again, it does not hand the restore on to the page scripts');
  assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fmatches.html'],
    'and it leaves for the sign-in page');
});

test('a sign-in page moves on to where it was asked to go when another tab signs in, and only then', async function () {
  // The sign-in page checks for an account once, as it loads. Signed in from
  // another tab afterwards, it stayed on its form under a nav that already
  // showed the account.
  const auth = await resetWorld();
  locationShim.pathname = '/auth.html';
  locationShim.search = '?next=%2Fmatches.html';
  assert.equal(await auth.requireGuest(), null, 'nobody is signed in, so the form stays');

  // Another key changing, or the session key changing to nobody, is not a
  // sign-in, and the form stays for them.
  backing.set('zc.demo.users', backing.get('zc.demo.users'));
  fireStorage('zc.demo.users');
  fireStorage(SESSION_KEY);
  await tick();
  assert.deepEqual(locationShim.replaced, [], 'nothing has signed in yet');

  backing.set(SESSION_KEY, JSON.stringify({ uid: DEMO_UID }));
  fireStorage(SESSION_KEY);
  await tick();
  assert.deepEqual(locationShim.replaced, ['/matches.html'],
    'it goes where a signed-in visitor opening it goes: the ?next= it carries');
  assert.equal(auth.current, null, 'and does not take the account up on its way out: the next page does');

  // Gone once, it is not sent anywhere again by a later change.
  await store.createUser('other-tab', { email: 'other@example.com', displayName: 'Other' });
  backing.set(SESSION_KEY, JSON.stringify({ uid: 'other-tab' }));
  fireStorage(SESSION_KEY);
  await tick();
  assert.deepEqual(locationShim.replaced, ['/matches.html']);
});

test('a sign-in page the back-forward cache hands back after a sign-in elsewhere moves on', async function () {
  const auth = await resetWorld();
  locationShim.pathname = '/auth.html';
  assert.equal(await auth.requireGuest(), null);
  assert.equal(showPage(true), false, 'shown again with nobody signed in, it stays and the page scripts get their restore');
  assert.deepEqual(locationShim.replaced, []);

  // Signed in on another page while this one was in the cache, whose storage
  // event a browser need not deliver to it.
  backing.set(SESSION_KEY, JSON.stringify({ uid: DEMO_UID }));
  assert.equal(showPage(true), true, 'shown again, it does not hand the restore on to the page scripts');
  assert.deepEqual(locationShim.replaced, ['dashboard.html'],
    'and it goes where a signed-in visitor opening it goes: with no ?next=, the deck');
});

test('a sign-in page whose own sign-in fails goes on for the account another tab signed in meanwhile', async function () {
  // The page's own sign-in is marked, so that the session it starts is left
  // to the form, which knows where that one goes. A sign-in made in another
  // tab while the page's own was out was held back by the same mark, and
  // when the page's own then failed nothing looked at the session again: the
  // page stayed on its form, under a nav showing the other tab's account.
  const auth = await resetWorld();
  assert.equal((await auth.signUp('me@example.com', 'correct horse', 'Me')).ok, true);
  await auth.signOut();
  await store.createUser('other-tab', { email: 'other@example.com', displayName: 'Other' });
  locationShim.pathname = '/auth.html';
  locationShim.search = '?next=%2Fmatches.html';

  // A demo sign-in and sign-up both wait on hashing the password, so that
  // is where they are held while the other tab signs in. The demo button
  // waits on reading the bundled profile instead.
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const realCrypto = globalThis.crypto;
  const realGetUser = store.getUser;
  const holdHashing = function () {
    let letGo = null;
    const gate = new Promise(function (resolve) { letGo = resolve; });
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      writable: true,
      value: {
        getRandomValues: function (bytes) { return realCrypto.getRandomValues(bytes); },
        subtle: {
          digest: function (algorithm, data) {
            return gate.then(function () { return realCrypto.subtle.digest(algorithm, data); });
          }
        }
      }
    });
    return letGo;
  };
  const attempts = [
    {
      name: 'a password that turns out wrong',
      hold: holdHashing,
      start: function (page) { return page.signIn('me@example.com', 'not my password'); },
      error: 'That email and password do not match an account.'
    },
    {
      name: 'an account this browser then refuses to store',
      hold: function () {
        failWrites = /^zc\.demo\.credentials$/;
        return holdHashing();
      },
      start: function (page) { return page.signUp('new@example.com', 'correct horse', 'New'); },
      error: 'This browser refused to save the account. Check that storage is not full or blocked.'
    },
    {
      name: 'a demo profile that cannot be read',
      hold: function () {
        let refuse = null;
        store.getUser = function (uid) {
          if (uid !== DEMO_UID) return realGetUser.apply(store, arguments);
          return new Promise(function (resolve, reject) { refuse = reject; });
        };
        return function () {
          assert.ok(refuse, 'the demo sign-in is waiting for its profile');
          refuse(new Error('The demo profile could not be read.'));
        };
      },
      start: function (page) { return page.signInAsDemoUser(); },
      error: 'The demo profile could not be read.'
    }
  ];

  for (const attempt of attempts) {
    backing.delete(SESSION_KEY);
    locationShim.replaced.length = 0;
    const page = loadAuth();
    await page.ready;
    assert.equal(await page.requireGuest(), null, attempt.name + ': nobody is signed in, so the form stays');
    const letGo = attempt.hold();
    try {
      const answer = attempt.start(page);
      backing.set(SESSION_KEY, JSON.stringify({ uid: 'other-tab' }));
      fireStorage(SESSION_KEY);
      await tick();
      assert.equal(page.current && page.current.uid, 'other-tab', attempt.name + ': the other tab is signed in here');
      assert.deepEqual(locationShim.replaced, [], attempt.name + ': and the page waits for its own sign-in');

      letGo();
      const result = await quiet(function () { return answer; });
      assert.equal(result.ok, false, attempt.name + ' fails');
      assert.equal(result.error, attempt.error);
      await tick();
      assert.deepEqual(locationShim.replaced, ['/matches.html'],
        attempt.name + ': failed, it goes where it would have gone without it, to the ?next= it carries');
    } finally {
      Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
      store.getUser = realGetUser;
      failWrites = null;
    }
  }
});

test('resolveNext hands onboarding back the page it was asked for, and nothing it should not', async function () {
  const auth = await resetWorld();
  locationShim.pathname = '/profile.html';

  // The deep link a guard or the sign-up form carried in, query and all.
  locationShim.search = '?onboarding=1&next=' + encodeURIComponent('/matches.html?m=a_b');
  assert.equal(auth.resolveNext('dashboard.html'), '/matches.html?m=a_b');

  // No next, a hostile one, or one that loops back to onboarding: the fallback.
  locationShim.search = '?onboarding=1';
  assert.equal(auth.resolveNext('dashboard.html'), 'dashboard.html');
  locationShim.search = '?onboarding=1&next=' + encodeURIComponent('/\t/evil.example/x');
  assert.equal(auth.resolveNext('dashboard.html'), 'dashboard.html');
  locationShim.search = '?onboarding=1&next=' + encodeURIComponent('/profile?onboarding=1');
  assert.equal(auth.resolveNext('dashboard.html'), 'dashboard.html');
});

/* ------------------------------------------------------------------------
   10. Error humanising

   Every failure the API reports goes through humanError(). Making the store
   throw during signInAsDemoUser is the honest way to drive each code through
   the real mapping, exactly as a Firebase rejection would.
   ------------------------------------------------------------------------ */

test('every mapped Firebase code becomes a sentence, and nothing else leaks', async function () {
  const auth = await resetWorld();
  const expected = {
    'auth/email-already-in-use': 'That email already has an account. Try signing in instead.',
    'auth/invalid-email': 'That email address does not look right.',
    'auth/invalid-credential': 'That email and password do not match an account.',
    'auth/wrong-password': 'That email and password do not match an account.',
    'auth/user-not-found': 'That email and password do not match an account.',
    'auth/weak-password': 'Please pick a password with at least 8 characters.',
    'auth/too-many-requests': 'Too many attempts from this device. Wait a minute, then try again.',
    'auth/network-request-failed': 'The network did not answer. Check your connection and try again.',
    'auth/user-disabled': 'That account has been disabled.',
    'auth/operation-not-allowed': 'This project has not switched that sign-in method on yet.',
    'auth/popup-blocked': 'Your browser blocked the Google window. Allow pop-ups for this site and try again.',
    'auth/popup-closed-by-user': 'The Google window closed before sign-in finished.',
    'auth/cancelled-popup-request': 'Only one Google window at a time. Try again.',
    'auth/unauthorized-domain': 'This address is not on the Firebase project list of authorised domains.',
    'auth/requires-recent-login': 'Please sign in again to finish that.',
    'auth/internal-error': 'Sign-in failed unexpectedly. Please try again.',
    'auth/api-key-not-valid.-please-pass-a-valid-api-key.':
      'Firebase refused the apiKey in this app’s Firebase config, so no one can sign in until the config is corrected.',
    'auth/configuration-not-found':
      'Authentication is not set up for the Firebase project in this app’s config, so no one can sign in to it yet.'
  };

  const realGetUser = store.getUser;
  try {
    const codes = Object.keys(expected);
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i];
      store.getUser = async function () {
        const err = new Error('Firebase: Error (' + code + ').');
        err.code = code;
        throw err;
      };
      const result = await auth.signInAsDemoUser();
      assert.equal(result.ok, false, code + ' fails');
      assert.equal(result.error, expected[code], code + ' has its own sentence');
      assert.equal(result.error.indexOf('auth/'), -1, code + ' never shows the raw code');
    }
  } finally {
    store.getUser = realGetUser;
  }
});

test('a Firebase config no one can sign in with is named as the problem, not apologised for', async function () {
  // Settings checks that a pasted config has its keys, not that they are
  // right. Google answers a key with one character wrong with "API key not
  // valid. Please pass a valid API key.", the SDK lowercases and hyphenates
  // that sentence into the first code below, and a project with
  // Authentication never switched on comes back as the last. The sign-in page
  // read all of them as "Something went wrong", on every attempt. The middle
  // one stands in for Google rewording the rest of its sentence, which is why
  // the key's code is matched on its start rather than in full.
  const auth = await resetWorld();
  const realGetUser = store.getUser;
  const codes = [
    'auth/api-key-not-valid.-please-pass-a-valid-api-key.',
    'auth/api-key-not-valid.-check-the-key-and-try-again.',
    'auth/configuration-not-found'
  ];
  try {
    for (const code of codes) {
      store.getUser = async function () {
        const err = new Error('Firebase: Error (' + code + ').');
        err.code = code;
        throw err;
      };
      const result = await auth.signInAsDemoUser();
      assert.equal(result.ok, false, code + ' fails');
      assert.match(result.error, /Firebase config|app’s config/, code + ' names the config as the cause');
      assert.equal(result.error.indexOf('auth/'), -1, code + ' never shows the raw code');
    }
  } finally {
    store.getUser = realGetUser;
  }
});

test('unmapped failures fall back safely without exposing internals', async function () {
  const auth = await resetWorld();
  const realGetUser = store.getUser;

  /** Make the next demo sign-in fail with `thrown`, then report the message. */
  async function failWith(thrown) {
    store.getUser = async function () { throw thrown; };
    const result = await quiet(function () { return auth.signInAsDemoUser(); });
    assert.equal(result.ok, false);
    return result.error;
  }

  try {
    const unmapped = new Error('Firebase: Error (auth/quota-exceeded).');
    unmapped.code = 'auth/quota-exceeded';
    assert.equal(await failWith(unmapped), 'Something went wrong. Please try again.',
      'an unknown code becomes the generic apology');

    assert.equal(await failWith(new Error('Could not reach the database.')), 'Could not reach the database.',
      'a plain message is already human enough to show');
    assert.equal(await failWith(new Error('Firebase: Error (auth/nope).')),
      'Something went wrong. Please try again.', 'a code hiding in the message text is not shown');
    assert.equal(await failWith('The disk is on fire.'), 'The disk is on fire.', 'a thrown string is passed through');
    assert.equal(await failWith(null), 'Something went wrong. Please try again.');
    assert.equal(await failWith(undefined), 'Something went wrong. Please try again.');
  } finally {
    store.getUser = realGetUser;
  }

  // The surface recovered: a normal demo sign-in still works afterwards.
  assert.equal((await auth.signInAsDemoUser()).ok, true);
});

/* ------------------------------------------------------------------------
   11. Backend-specific refusals
   ------------------------------------------------------------------------ */

test('the demo backend declines Google sign-in and password resets, helpfully', async function () {
  const auth = await resetWorld();
  const google = await auth.signInWithGoogle();
  assert.equal(google.ok, false);
  assert.equal(google.error,
    'Google sign-in needs a Firebase project. In demo mode, create a local account or use the demo account.');
  assert.equal(auth.current, null, 'and nobody was signed in by the refusal');

  const reset = await auth.resetPassword('alice@example.com');
  assert.equal(reset.ok, false);
  assert.equal(reset.error,
    'Demo mode cannot send email: accounts live only in this browser. Create a new account, or use the demo account.');

  // The address is still validated first, whichever backend is live.
  assert.equal((await auth.resetPassword('not-an-email')).error, 'That email address does not look right.');
});

/* ------------------------------------------------------------------------
   12. The Firebase backend's account identity

   auth.js picks its backend when it loads, from ZC.config.mode and a live
   ZC.firebase.auth. These boot it in firebase mode on a stand-in for that
   handle, which reports one account as signed in the way onAuthStateChanged
   does on every page load. The store underneath is still the demo adapter,
   so what auth.js asked it to write can be read back.
   ------------------------------------------------------------------------ */

// The last booted instance's onAuthStateChanged callback, so a test can
// change who is signed in under it the way another tab does.
let authStateChanged = null;

/**
 * Boot auth.js in firebase mode with `user` signed in.
 * @param {Object} user what firebase.User would carry: uid, email, displayName
 * @returns {Promise<Object>} the booted ZC.auth, settled
 */
async function bootFirebase(user) {
  const priorMode = window.ZC.config.mode;
  window.ZC.config.mode = 'firebase';
  window.ZC.firebase = {
    auth: { onAuthStateChanged: function (next) { authStateChanged = next; next(user); return function () {}; } }
  };
  try {
    const auth = loadAuth();
    await auth.ready;
    return auth;
  } finally {
    // The backend was chosen at load; nothing after this test may inherit it.
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
  }
}

// Google hands over the account's own name, uncut, and firestore.rules refuses
// a users/{uid} whose name is over 60 characters. The create was refused on
// every page load, so that account could never get a document and was held at
// onboarding for good. The editors allow 40, so that is where it is cut.
test('a provider name longer than the editors allow is cut before it reaches a document', async function () {
  await resetWorld();
  const long = 'Maria Fernanda de los Angeles Garcia-Rodriguez Montenegro y Bustamante';
  const auth = await bootFirebase({ uid: 'google-uma', email: 'uma@example.com', displayName: long });
  assert.equal(auth.mode, 'firebase');
  assert.equal(auth.current.displayName, long.slice(0, 40));

  const stored = await store.getUser('google-uma');
  assert.ok(stored, 'the first sign-in created the account document');
  assert.equal(stored.displayName, long.slice(0, 40));
  assert.equal(stored.email, 'uma@example.com');

  // Counted the way the editors count, in UTF-16 units, and never splitting
  // a surrogate pair: a character that would straddle the limit is left out
  // whole, as is the space a cut can leave at the end.
  const straddling = await bootFirebase({
    uid: 'google-emoji', email: 'emoji@example.com', displayName: 'x'.repeat(39) + '\u{1F600}'
  });
  assert.equal(straddling.current.displayName, 'x'.repeat(39));
  const spaced = await bootFirebase({
    uid: 'google-spaced', email: 'spaced@example.com', displayName: '  ' + 'y'.repeat(39) + ' and more'
  });
  assert.equal(spaced.current.displayName, 'y'.repeat(39));
});

// The Firebase record keeps the name a sign-up typed, and Google's is the
// account's own, so either can hold the controls that set a direction. The
// store keeps a name without them (normalizeUser), and loadOrCreateDoc puts
// the record's name in a stored name that is empty: a record whose name was
// nothing but those controls had it put back on every page load, a save each
// time, into a name the store kept empty. providerName takes them out first.
test('a provider name comes without direction controls, and one of nothing but them is not saved again on every page load', async function () {
  await resetWorld();
  const named = await bootFirebase({ uid: 'google-eve', email: 'eve@example.com', displayName: 'Eve\u2069\u202E' });
  assert.equal(named.current.displayName, 'Eve');
  assert.equal((await store.getUser('google-eve')).displayName, 'Eve');

  const realUpdate = store.updateUser;
  const sent = [];
  store.updateUser = function (uid, patch) {
    sent.push(patch);
    return realUpdate.apply(store, arguments);
  };
  try {
    // The first page load creates the document, and three more follow it.
    for (let load = 0; load < 4; load += 1) {
      await bootFirebase({ uid: 'google-blank', email: 'blank@example.com', displayName: '\u2069\u202E\u2069' });
    }
  } finally {
    store.updateUser = realUpdate;
  }
  assert.equal((await store.getUser('google-blank')).displayName, '', 'stored with no name, for onboarding to ask for one');
  assert.deepEqual(sent, [], 'and no page load saved the name again');
});

// providerName keeps a name as the store keeps it, with a space for each
// character that ends a paragraph or separates segments of a line, and not
// only without the controls. Nothing draws the identity's own name, and
// normalizeUser maps them again on every save, so a providerName that took
// out only the controls passed every other unit test.
test('a provider name keeps a character that ends a paragraph or separates segments of a line only as a space, as the store keeps it', async function () {
  await resetWorld();
  const paragraph = await bootFirebase({ uid: 'google-ps', email: 'ps@example.com', displayName: 'Eve\u2029\u200F' });
  assert.equal(paragraph.current.displayName, 'Eve \u200F', 'a paragraph separator becomes a space, the mark after it stays');
  assert.equal((await store.getUser('google-ps')).displayName, 'Eve \u200F');
  const segments = await bootFirebase({ uid: 'google-ss', email: 'ss@example.com', displayName: 'נועה\u000B ל.' });
  assert.equal(segments.current.displayName, 'נועה  ל.', 'U+000B becomes a space beside the one written');
  assert.equal((await store.getUser('google-ss')).displayName, 'נועה  ל.');
  const tabbed = await bootFirebase({ uid: 'google-ts', email: 'ts@example.com', displayName: 'Eve\t\u001FSmith' });
  assert.equal(tabbed.current.displayName, 'Eve  Smith', 'a tab and U+001F are a space each');
});

// loadOrCreateDoc corrects a stored email that differs from the account's on
// every page load. When that write was refused — and firestore.rules refused
// every one of them — it handed the page a blank in-memory document in place
// of the stored one, with profileComplete false, so every guarded page sent a
// finished account back through onboarding, forever.
test('a refused identity repair keeps the stored document rather than a blank stand-in', async function () {
  await resetWorld();
  await store.createUser('fb-uma', { email: '', displayName: 'Uma' });
  await store.updateUser('fb-uma', { profileComplete: true });

  const realUpdate = store.updateUser;
  const sent = [];
  store.updateUser = async function (uid, patch) {
    sent.push(patch);
    const err = new Error('Missing or insufficient permissions.');
    err.code = 'permission-denied';
    throw err;
  };
  let auth;
  try {
    auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-uma', email: 'uma@example.com', displayName: 'Uma' });
    });
  } finally {
    store.updateUser = realUpdate;
  }
  assert.deepEqual(sent, [{ email: 'uma@example.com' }], 'the repair was attempted');
  assert.equal(auth.doc.profileComplete, true, 'the page gets the stored, finished profile');
  assert.equal(auth.doc.displayName, 'Uma');

  locationShim.pathname = '/dashboard.html';
  locationShim.replaced.length = 0;
  assert.equal(await navigates(auth.requireProfile()), 'resolved');
  assert.deepEqual(locationShim.replaced, [], 'and no guard sends it through onboarding');
});

// Firebase reports every sign-in to onAuthStateChanged: one made in another
// tab, and the sign-in page's own, before the call that made it returns. The
// first has to move a sign-in page on; the second must not, because the form
// knows where its own sign-in goes, and for a new account that is onboarding.
test('a sign-in page follows a sign-in Firebase reports from elsewhere, and not its own', async function () {
  await resetWorld();
  locationShim.pathname = '/auth.html';
  locationShim.search = '?next=%2Fmatches.html';
  const priorMode = window.ZC.config.mode;
  // A stand-in for ZC.firebase.auth that, like the SDK, tells the observer
  // about the page's own sign-up before ZC.auth.signUp has returned.
  let observer = null;
  const handle = {
    currentUser: null,
    onAuthStateChanged: function (next) { observer = next; next(null); return function () {}; },
    createUserWithEmailAndPassword: async function (email) {
      const user = { uid: 'fb-new', email: email, displayName: '' };
      handle.currentUser = user;
      observer(user);
      return { user: user };
    },
    signInWithEmailAndPassword: async function () {
      const err = new Error('Firebase: Error (auth/invalid-credential).');
      err.code = 'auth/invalid-credential';
      throw err;
    }
  };
  window.ZC.config.mode = 'firebase';
  window.ZC.firebase = { auth: handle };
  try {
    let auth = loadAuth();
    await auth.ready;
    assert.equal(await auth.requireGuest(), null);
    const made = await auth.signUp('new@example.com', 'long enough', 'Newcomer');
    assert.equal(made.ok, true);
    await tick();
    assert.deepEqual(locationShim.replaced, [],
      'its own sign-up leaves where to go to the form, which sends a new account to onboarding');

    // A page whose own sign-in was refused, and then somebody signs in in
    // another tab.
    handle.currentUser = null;
    auth = loadAuth();
    await auth.ready;
    assert.equal(await auth.requireGuest(), null);
    assert.equal((await auth.signIn('new@example.com', 'not the password')).ok, false);
    observer({ uid: 'fb-elsewhere', email: 'elsewhere@example.com', displayName: 'Elsewhere' });
    await tick();
    assert.deepEqual(locationShim.replaced, ['/matches.html'],
      'a sign-in made elsewhere moves it on, its own refused one notwithstanding');
    assert.equal(auth.current, null, 'without reading the account\'s profile on its way out');
  } finally {
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
  }
});

// The same, with the other tab's sign-in reported while the page's own is
// still out: Firebase refuses the page's own after it has reported the other
// one. The mark held the report back, and the refusal used to leave the page
// on its form under a nav showing the other account.
test('a sign-in page whose own Firebase sign-in is refused goes on for the account reported meanwhile', async function () {
  await resetWorld();
  locationShim.pathname = '/auth.html';
  locationShim.search = '?next=%2Fmatches.html';
  const priorMode = window.ZC.config.mode;
  // A stand-in for ZC.firebase.auth whose sign-in calls each wait, as they
  // do on the network, until the test refuses them.
  let observer = null;
  let refuse = null;
  const held = function () {
    return new Promise(function (resolve, reject) { refuse = reject; });
  };
  window.ZC.config.mode = 'firebase';
  window.ZC.firebase = {
    auth: {
      currentUser: null,
      onAuthStateChanged: function (next) { observer = next; next(null); return function () {}; },
      signInWithEmailAndPassword: held,
      createUserWithEmailAndPassword: held,
      signInWithPopup: held
    }
  };
  // What the Google button asks of the compat SDK before it opens the popup.
  window.firebase = { auth: { GoogleAuthProvider: function () { this.setCustomParameters = function () {}; } } };
  const attempts = [
    {
      name: 'signIn',
      code: 'auth/wrong-password',
      start: function (page) { return page.signIn('me@example.com', 'not my password'); },
      error: 'That email and password do not match an account.'
    },
    {
      name: 'signUp',
      code: 'auth/email-already-in-use',
      start: function (page) { return page.signUp('me@example.com', 'long enough', 'Me'); },
      error: 'That email already has an account. Try signing in instead.'
    },
    {
      name: 'signInWithGoogle',
      code: 'auth/popup-closed-by-user',
      start: function (page) { return page.signInWithGoogle(); },
      error: 'The Google window closed before sign-in finished.'
    }
  ];
  try {
    for (const attempt of attempts) {
      locationShim.replaced.length = 0;
      refuse = null;
      const page = loadAuth();
      await page.ready;
      assert.equal(await page.requireGuest(), null);
      const answer = attempt.start(page);
      observer({ uid: 'fb-elsewhere', email: 'elsewhere@example.com', displayName: 'Elsewhere' });
      await tick();
      assert.equal(page.current && page.current.uid, 'fb-elsewhere', attempt.name + ': the other account is signed in here');
      assert.deepEqual(locationShim.replaced, [], attempt.name + ': and the page waits for its own sign-in');

      assert.ok(refuse, attempt.name + ' is out');
      const err = new Error('Firebase: Error (' + attempt.code + ').');
      err.code = attempt.code;
      refuse(err);
      const result = await answer;
      assert.equal(result.ok, false);
      assert.equal(result.error, attempt.error);
      await tick();
      assert.deepEqual(locationShim.replaced, ['/matches.html'],
        attempt.name + ' refused, the page goes on to its ?next= as it would have without it');
    }
  } finally {
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
    delete window.firebase;
  }
});

// Not when the account signed in is the attempt's own, though. Firebase
// signs the account in before adopt() has read a profile for it, so an
// attempt that fails after that point (a sign-up, say, its account half
// made) leaves its own account signed in, and following that account would
// carry the page to ?next= over the form's error. adopt() answers a store it
// cannot reach with an in-memory stand-in rather than failing, so each
// attempt's own adoption is made to fail where nothing catches it: building
// that stand-in, whose defaults come from the store.
test('a sign-in of the page\'s own that fails after Firebase has signed its account in stays to say so', async function () {
  await resetWorld();
  locationShim.pathname = '/auth.html';
  locationShim.search = '?next=%2Fmatches.html';
  const priorMode = window.ZC.config.mode;
  let observer = null;
  // Like the SDK: the account is signed in, and reported, before the call
  // that signed it in returns. This one returns once that report has been
  // adopted (or after a second, for the checks below to say it was not), and
  // the store is gone by then.
  const signsIn = function (uid) {
    return async function () {
      const user = { uid: uid, email: uid + '@example.com', displayName: '', updateProfile: async function () {} };
      handle.currentUser = user;
      observer(user);
      for (let waited = 0; waited < 100 && !(window.ZC.auth.current && window.ZC.auth.current.uid === uid); waited += 1) {
        await tick(10);
      }
      window.ZC.store = { get DEFAULT_USER() { throw new Error('The profile store is gone.'); } };
      return { user: user };
    };
  };
  const handle = {
    currentUser: null,
    onAuthStateChanged: function (next) { observer = next; next(null); return function () {}; },
    createUserWithEmailAndPassword: signsIn('fb-made'),
    signInWithEmailAndPassword: signsIn('fb-mine'),
    signInWithPopup: signsIn('fb-google')
  };
  window.ZC.config.mode = 'firebase';
  window.ZC.firebase = { auth: handle };
  window.firebase = { auth: { GoogleAuthProvider: function () { this.setCustomParameters = function () {}; } } };
  const attempts = [
    { name: 'signUp', uid: 'fb-made', start: function (page) { return page.signUp('new@example.com', 'long enough', 'Newcomer'); } },
    { name: 'signIn', uid: 'fb-mine', start: function (page) { return page.signIn('fb-mine@example.com', 'long enough'); } },
    { name: 'signInWithGoogle', uid: 'fb-google', start: function (page) { return page.signInWithGoogle(); } }
  ];
  try {
    for (const attempt of attempts) {
      window.ZC.store = store;
      handle.currentUser = null;
      locationShim.replaced.length = 0;
      const page = loadAuth();
      await page.ready;
      assert.equal(await page.requireGuest(), null);
      const result = await quiet(function () { return attempt.start(page); });
      assert.equal(result.ok, false, attempt.name + ' failed');
      assert.equal(result.error, 'The profile store is gone.');
      assert.equal(page.current && page.current.uid, attempt.uid, attempt.name + ': with its own account signed in');
      await tick();
      assert.deepEqual(locationShim.replaced, [], attempt.name + ': and the page stays, for the form to show its error');
    }
  } finally {
    window.ZC.store = store;
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
    delete window.firebase;
  }
});

/**
 * Make store.getUser fail the way Firestore's does with no connection, until
 * the test says the store is `reachable`. Counts every read asked for.
 * @returns {{reads:number, reachable:boolean, held:?Promise, restore:Function}}
 */
function unreachableReads() {
  const real = store.getUser;
  const state = { reads: 0, reachable: false, held: null };
  store.getUser = async function (uid) {
    state.reads += 1;
    if (state.held) await state.held;
    if (state.reachable) return real.call(store, uid);
    const err = new Error('Failed to get document because the client is offline.');
    err.code = 'unavailable';
    throw err;
  };
  state.restore = function () { store.getUser = real; };
  return state;
}

/** The outcome of a guard after a short wait: its doc, its error, or 'pending'. */
function outcomeOf(promise) {
  return Promise.race([
    promise.then(function (doc) { return doc; }, function (err) { return err; }),
    tick(25).then(function () { return 'pending'; })
  ]);
}

// Opening a page with no connection: the read of users/{uid} fails, and the
// page gets an in-memory stand-in with profileComplete false, so that a store
// it cannot reach degrades the app rather than locking the account out.
// requireProfile took that stand-in for the stored profile and sent a finished
// account to onboarding, which is where it stayed once the connection was
// back. The service worker serves the page offline, so this is how an
// installed app opens with no signal.
test('a finished profile that could not be read offline is not sent to onboarding, and opens once the connection is back', async function () {
  await resetWorld();
  await store.createUser('fb-ava', { email: 'ava@example.com', displayName: 'Ava' });
  await store.updateUser('fb-ava', { profileComplete: true });

  const reads = unreachableReads();
  navigatorShim.onLine = false;
  try {
    const auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-ava', email: 'ava@example.com', displayName: 'Ava' });
    });
    locationShim.pathname = '/matches.html';
    locationShim.replaced.length = 0;
    const guard = auth.requireProfile();
    assert.equal(await outcomeOf(guard), 'pending', 'the page waits');
    assert.deepEqual(locationShim.replaced, [], 'and is not sent to onboarding');

    // The connection comes back, and with it the stored profile.
    reads.reachable = true;
    navigatorShim.onLine = true;
    window.dispatchEvent(new Event('online'));
    const doc = await Promise.race([guard, tick(200).then(function () { return 'still waiting'; })]);
    assert.equal(doc && doc.profileComplete, true, 'the guard lets the finished profile through');
    assert.equal(doc.uid, 'fb-ava');
    assert.equal(auth.doc, doc, 'and it is the profile now published');
    assert.deepEqual(locationShim.replaced, []);

    // With the stored profile in hand, coming back online again reads nothing.
    const before = reads.reads;
    window.dispatchEvent(new Event('online'));
    await tick(25);
    assert.equal(reads.reads, before, 'no read is spent on a profile already read');
  } finally {
    reads.restore();
  }
});

// The browser says it is online, so no 'online' event is coming to read the
// profile again, and the guard cannot tell the page what it does not know.
// It says it failed, for the page to show its own error.
test('a profile that could not be read while online fails the guard rather than sending it to onboarding', async function () {
  await resetWorld();
  await store.createUser('fb-bo', { email: 'bo@example.com', displayName: 'Bo' });
  await store.updateUser('fb-bo', { profileComplete: true });

  const reads = unreachableReads();
  try {
    const auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-bo', email: 'bo@example.com', displayName: 'Bo' });
    });
    locationShim.pathname = '/dashboard.html';
    locationShim.replaced.length = 0;
    const outcome = await outcomeOf(auth.requireProfile());
    assert.ok(outcome instanceof Error, 'the guard rejects, for the page to show its own error: ' + outcome);
    assert.deepEqual(locationShim.replaced, [], 'and nothing is sent to onboarding');
  } finally {
    reads.restore();
  }
});

// The connection can come back between the failed read and the guard: the
// page asks once its scripts have settled, and by then the second read may
// already be out. That read is the answer the guard waits for, not a reason
// to give up.
test('a guard asked while the second read is out waits for that read', async function () {
  await resetWorld();
  await store.createUser('fb-eve', { email: 'eve@example.com', displayName: 'Eve' });
  await store.updateUser('fb-eve', { profileComplete: true });

  const reads = unreachableReads();
  navigatorShim.onLine = false;
  try {
    const auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-eve', email: 'eve@example.com', displayName: 'Eve' });
    });
    let release = null;
    reads.held = new Promise(function (resolve) { release = resolve; });
    reads.reachable = true;
    navigatorShim.onLine = true;
    window.dispatchEvent(new Event('online'));

    locationShim.pathname = '/matches.html';
    locationShim.replaced.length = 0;
    const guard = auth.requireProfile();
    assert.equal(await outcomeOf(guard), 'pending', 'the guard waits for the read that is out');
    release();
    const doc = await outcomeOf(guard);
    assert.equal(doc && doc.profileComplete, true, 'and lets the finished profile through: ' + doc);
    assert.deepEqual(locationShim.replaced, []);
  } finally {
    reads.restore();
  }
});

// The browser can say it is back online while the store is still out of
// reach. The second read then fails as well, and its stand-in knows no more
// about the stored profile than the first one did. Nothing else is coming to
// read it, so the guard says it failed, and it still never sends the account
// to onboarding.
test('a second read that fails too fails the guard, and still does not send it to onboarding', async function () {
  await resetWorld();
  await store.createUser('fb-fay', { email: 'fay@example.com', displayName: 'Fay' });
  await store.updateUser('fb-fay', { profileComplete: true });

  const reads = unreachableReads();
  navigatorShim.onLine = false;
  try {
    const auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-fay', email: 'fay@example.com', displayName: 'Fay' });
    });
    locationShim.pathname = '/matches.html';
    locationShim.replaced.length = 0;
    const guard = auth.requireProfile();
    assert.equal(await outcomeOf(guard), 'pending', 'the page waits for a connection');

    const before = reads.reads;
    navigatorShim.onLine = true;
    const outcome = await quiet(function () {
      window.dispatchEvent(new Event('online'));
      return outcomeOf(guard);
    });
    assert.equal(reads.reads, before + 1, 'coming back online read the profile once more');
    assert.ok(outcome instanceof Error, 'that read failing too fails the guard: ' + outcome);
    assert.deepEqual(locationShim.replaced, [], 'and nothing is sent to onboarding');
  } finally {
    reads.restore();
  }
});

/**
 * Dispatch an event on window the way a browser does: each listener in turn,
 * and every microtask it queued before the next one. The shim's dispatchEvent
 * calls them back to back. A hundred rounds is far more than any chain here
 * takes, and a timer never runs inside them.
 * @param {Event} event what to dispatch
 * @returns {Promise<void>}
 */
async function dispatchAsABrowserDoes(event) {
  const listeners = (windowListeners[event.type] || []).slice();
  for (let i = 0; i < listeners.length; i += 1) {
    listeners[i](event);
    for (let round = 0; round < 100; round += 1) await null;
  }
}

// The Firestore SDK adds its own 'online' listener once it is first used,
// after auth.js added its own as it loaded, so auth.js hears the connection
// come back first. A read asked of an SDK that has not heard yet is answered
// from the offline state it is still in, "the client is offline", and that
// answer comes a task later, so the guard had already joined the read. With
// the browser online and no read out, it rejected a profile there was a
// connection to read. The Firebase e2e spec holds the real SDK in that state.
test('the read coming back online is asked of the store only once the store has heard the connection is back', async function () {
  await resetWorld();
  await store.createUser('fb-gil', { email: 'gil@example.com', displayName: 'Gil' });
  await store.updateUser('fb-gil', { profileComplete: true });

  const real = store.getUser;
  const sdk = { heard: false, asked: [] };
  // Whether a read can work is settled when it is asked, from what the SDK
  // has heard by then; the answer comes a task later.
  store.getUser = function (uid) {
    const online = sdk.heard;
    sdk.asked.push(online);
    return tick(0).then(function () {
      if (online) return real.call(store, uid);
      const err = new Error('Failed to get document because the client is offline.');
      err.code = 'unavailable';
      throw err;
    });
  };
  navigatorShim.onLine = false;
  try {
    const auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-gil', email: 'gil@example.com', displayName: 'Gil' });
    });
    window.addEventListener('online', function () { sdk.heard = true; });
    locationShim.pathname = '/matches.html';
    locationShim.replaced.length = 0;
    const guard = auth.requireProfile();
    assert.equal(await outcomeOf(guard), 'pending', 'the page waits for a connection');

    const before = sdk.asked.length;
    navigatorShim.onLine = true;
    const doc = await quiet(async function () {
      await dispatchAsABrowserDoes(new Event('online'));
      return Promise.race([
        guard.catch(function (err) { return err; }),
        tick(200).then(function () { return 'still waiting'; })
      ]);
    });
    assert.deepEqual(sdk.asked.slice(before), [true], 'one read, asked once the store had heard');
    assert.equal(doc && doc.profileComplete, true, 'and the guard lets the finished profile through: ' + doc);
    assert.deepEqual(locationShim.replaced, []);
  } finally {
    store.getUser = real;
  }
});

// The other way to the stand-in: the read worked, found no document, and the
// create was refused. That account really has no profile, so onboarding is
// the right place for it, and still where the guard sends it.
test('an account with no document, whose create was refused, still goes to onboarding', async function () {
  await resetWorld();
  const realCreate = store.createUser;
  store.createUser = async function () {
    const err = new Error('Missing or insufficient permissions.');
    err.code = 'permission-denied';
    throw err;
  };
  try {
    const auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-cy', email: 'cy@example.com', displayName: 'Cy' });
    });
    locationShim.pathname = '/dashboard.html';
    locationShim.replaced.length = 0;
    assert.equal(await outcomeOf(auth.requireProfile()), 'pending');
    assert.deepEqual(locationShim.replaced, ['profile.html?onboarding=1&next=%2Fdashboard.html']);
  } finally {
    store.createUser = realCreate;
  }
});

// The read that replaces a stand-in is out on the network for as long as the
// network takes. An account that signs out meanwhile, in another tab, has to
// stay signed out when it lands.
test('a guard waiting offline for an account that then signs out does not send it on to onboarding', async function () {
  // The guard waits for the read that coming back online starts. By then the
  // account may have gone, signed out in another tab, and the page has already
  // left for the sign-in page. What the guard was waiting for is no longer this
  // page's to act on: answered as an unfinished profile, it sent the page on
  // from the sign-in page to onboarding as well.
  await resetWorld();
  await store.createUser('fb-eve', { email: 'eve@example.com', displayName: 'Eve' });
  await store.updateUser('fb-eve', { profileComplete: true });

  const reads = unreachableReads();
  navigatorShim.onLine = false;
  try {
    const auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-eve', email: 'eve@example.com', displayName: 'Eve' });
    });
    locationShim.pathname = '/matches.html';
    locationShim.replaced.length = 0;
    const guard = auth.requireProfile();
    assert.equal(await outcomeOf(guard), 'pending', 'the page waits for the connection');

    authStateChanged(null);
    await tick();
    reads.reachable = true;
    navigatorShim.onLine = true;
    window.dispatchEvent(new Event('online'));
    await tick(50);
    assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fmatches.html'],
      'it leaves for the sign-in page, and goes nowhere after it');
  } finally {
    reads.restore();
  }
});

test('a second read that lands after the account has signed out publishes nothing', async function () {
  await resetWorld();
  await store.createUser('fb-di', { email: 'di@example.com', displayName: 'Di' });
  await store.updateUser('fb-di', { profileComplete: true });

  const reads = unreachableReads();
  navigatorShim.onLine = false;
  try {
    const auth = await quiet(function () {
      return bootFirebase({ uid: 'fb-di', email: 'di@example.com', displayName: 'Di' });
    });
    assert.equal(auth.current.uid, 'fb-di');

    let release = null;
    reads.held = new Promise(function (resolve) { release = resolve; });
    reads.reachable = true;
    navigatorShim.onLine = true;
    const before = reads.reads;
    window.dispatchEvent(new Event('online'));
    await tick(25);
    assert.equal(reads.reads, before + 1, 'the connection coming back reads the profile again');

    authStateChanged(null);
    await tick();
    assert.equal(auth.current, null, 'signed out in another tab');
    release();
    await tick(25);
    assert.equal(auth.current, null, 'and still signed out once that read has landed');
    assert.equal(auth.doc, null);
  } finally {
    reads.restore();
  }
});

/**
 * Boot auth.js in firebase mode with `user` signed in, on a Firebase stand-in
 * that can say the account is gone the way the SDK does for one deleted on
 * another device: its currentUser.reload() rejects with
 * auth/user-token-expired (measured with SDK 10.12.2 against the Auth
 * emulator). The stand-in also ends the session before it rejects, which
 * that SDK does not (measured the same way); in the browser accountState
 * signs out itself once the reload is refused, so either way the session
 * ends while Firebase is being asked. Leaves ZC.firebase in place, for
 * auth.js to ask later; the caller removes it.
 * @param {Object} user uid, email, displayName
 * @param {{now:boolean}} gone whether the account is gone, read at each reload
 * @returns {Promise<{auth:Object, handle:Object}>}
 */
async function bootFirebaseSession(user, gone) {
  const priorMode = window.ZC.config.mode;
  window.ZC.config.mode = 'firebase';
  const handle = { currentUser: null, reloads: 0, signOuts: 0 };
  const endSession = function () {
    handle.currentUser = null;
    if (authStateChanged) authStateChanged(null);
  };
  handle.currentUser = Object.assign({}, user, {
    reload: async function () {
      handle.reloads += 1;
      if (!gone.now) return;
      endSession();
      const err = new Error('Firebase: Error (auth/user-token-expired).');
      err.code = 'auth/user-token-expired';
      throw err;
    }
  });
  handle.onAuthStateChanged = function (next) { authStateChanged = next; next(handle.currentUser); return function () {}; };
  handle.signOut = async function () {
    handle.signOuts += 1;
    if (handle.currentUser) endSession();
  };
  window.ZC.firebase = { auth: handle };
  try {
    const auth = loadAuth();
    await auth.ready;
    return { auth: auth, handle: handle };
  } finally {
    window.ZC.config.mode = priorMode;
  }
}

/** Count store.createUser calls until restored. */
function countCreates() {
  const real = store.createUser;
  const state = { count: 0 };
  store.createUser = async function () {
    state.count += 1;
    return real.apply(store, arguments);
  };
  state.restore = function () { store.createUser = real; };
  return state;
}

// A device can still hold a session for an account deleted on another one:
// its ID token stays good for up to an hour, and the rules let it write its
// own users/{uid}. Finding the profile missing, it created it again, with
// discovery/{uid}, for a uid nobody can sign in as any more.
test('a session for an account deleted on another device does not write its profile back, and ends', async function () {
  await resetWorld();
  const creates = countCreates();
  try {
    const gone = { now: true };
    const booted = await quiet(function () {
      return bootFirebaseSession({ uid: 'fb-xia', email: 'xia@example.com', displayName: 'Xia' }, gone);
    });
    await tick();
    assert.equal(booted.handle.reloads, 1, 'Firebase was asked whether the account still exists');
    assert.equal(creates.count, 0, 'no profile was created for it');
    assert.equal(await store.getUser('fb-xia'), null);
    assert.equal(booted.auth.current, null, 'and the session is over');
    delete window.ZC.firebase;

    // A live account's first sign-in still creates its profile, after the
    // same question.
    const live = await bootFirebaseSession({ uid: 'fb-new', email: 'new@example.com', displayName: 'New' }, { now: false });
    assert.equal(live.handle.reloads, 1);
    assert.equal(creates.count, 1, 'the first sign-in created the profile');
    assert.equal((await store.getUser('fb-new')).email, 'new@example.com');
    assert.equal(live.auth.current && live.auth.current.uid, 'fb-new');
  } finally {
    creates.restore();
    delete window.ZC.firebase;
  }
});

// Opened offline, the page holds an unread stand-in and reads the profile
// again when the connection comes back (readAgain). If the account was
// deleted on another device meanwhile, that read found no profile and wrote
// it back, and the guard then sent the page to onboarding for it.
test('coming back online does not write back the profile of an account deleted elsewhere meanwhile', async function () {
  await resetWorld();
  await store.createUser('fb-xia', { email: 'xia@example.com', displayName: 'Xia' });
  await store.updateUser('fb-xia', { profileComplete: true });
  const reads = unreachableReads();
  navigatorShim.onLine = false;
  let creates = null;
  try {
    const gone = { now: false };
    const booted = await quiet(function () {
      return bootFirebaseSession({ uid: 'fb-xia', email: 'xia@example.com', displayName: 'Xia' }, gone);
    });
    locationShim.pathname = '/matches.html';
    locationShim.replaced.length = 0;
    const guard = booted.auth.requireProfile();
    assert.equal(await outcomeOf(guard), 'pending', 'the page waits for the connection');

    // Deleted on another device: the profile and the Auth account go.
    reads.reachable = true;
    await store.deleteAccountData('fb-xia');
    gone.now = true;
    creates = countCreates();
    navigatorShim.onLine = true;
    await quiet(async function () {
      window.dispatchEvent(new Event('online'));
      await tick(50);
    });
    assert.equal(booted.handle.reloads, 1, 'Firebase was asked whether the account still exists');
    assert.equal(creates.count, 0, 'no profile was written back');
    assert.equal(await store.getUser('fb-xia'), null);
    assert.equal(booted.auth.current, null, 'and the session is over');
    assert.ok(!locationShim.replaced.some(function (url) { return /profile\.html/.test(url); }),
      'and the page is not sent to onboarding: ' + JSON.stringify(locationShim.replaced));
  } finally {
    reads.restore();
    if (creates) creates.restore();
    delete window.ZC.firebase;
  }
});

// An answer that is neither "live" nor "gone" (the Auth service out of
// reach, say) is no licence to create: a deleted account's stale session is
// exactly what would be written back on it. The profile is published as
// unread instead, so the guard waits offline or fails online with its error.
test('a missing profile is not created when Firebase cannot say whether the account still exists', async function () {
  await resetWorld();
  const creates = countCreates();
  const priorMode = window.ZC.config.mode;
  window.ZC.config.mode = 'firebase';
  const user = {
    uid: 'fb-unsure', email: 'unsure@example.com', displayName: 'Unsure',
    reload: async function () {
      const err = new Error('Firebase: Error (auth/network-request-failed).');
      err.code = 'auth/network-request-failed';
      throw err;
    }
  };
  const handle = {
    currentUser: user,
    signOuts: 0,
    signOut: async function () { handle.signOuts += 1; },
    onAuthStateChanged: function (next) { authStateChanged = next; next(user); return function () {}; }
  };
  window.ZC.firebase = { auth: handle };
  try {
    const auth = await quiet(function () { const a = loadAuth(); return a.ready.then(function () { return a; }); });
    assert.equal(creates.count, 0, 'no profile was created on a guess');
    assert.equal(await store.getUser('fb-unsure'), null);
    assert.equal(auth.current && auth.current.uid, 'fb-unsure', 'and the session is left as it is');
    assert.equal(handle.signOuts, 0);
    locationShim.pathname = '/matches.html';
    locationShim.replaced.length = 0;
    navigatorShim.onLine = true;
    const outcome = await quiet(function () { return outcomeOf(auth.requireProfile()); });
    assert.ok(outcome instanceof Error, 'online, the guard fails for the page to show its error: ' + String(outcome));
    assert.ok(!locationShim.replaced.some(function (url) { return /profile\.html/.test(url); }),
      'rather than sending it to onboarding: ' + JSON.stringify(locationShim.replaced));
  } finally {
    creates.restore();
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
  }
});

// The Auth instance is shared by every tab. If another tab signs somebody
// else in while this page's reload is out, an "account gone" answer about the
// first account must not sign the second one out.
test('an account found gone signs out only itself, not an account another tab signed in meanwhile', async function () {
  await resetWorld();
  const creates = countCreates();
  const priorMode = window.ZC.config.mode;
  window.ZC.config.mode = 'firebase';
  let release = null;
  const held = new Promise(function (resolve) { release = resolve; });
  const handle = { currentUser: null, signOuts: 0 };
  const gone = {
    uid: 'fb-gone', email: 'gone@example.com', displayName: 'Gone',
    reload: async function () {
      await held;
      // As the SDK's source has it: an invalidated user is signed out only
      // while it is still the current one. The build the pages load never
      // runs that sign-out (measured; see accountState), and accountState's
      // own has the same condition.
      if (handle.currentUser === gone) handle.currentUser = null;
      const err = new Error('Firebase: Error (auth/user-token-expired).');
      err.code = 'auth/user-token-expired';
      throw err;
    }
  };
  handle.currentUser = gone;
  handle.signOut = async function () { handle.signOuts += 1; handle.currentUser = null; };
  handle.onAuthStateChanged = function (next) { authStateChanged = next; next(gone); return function () {}; };
  window.ZC.firebase = { auth: handle };
  try {
    const auth = await quiet(async function () {
      const a = loadAuth();
      await tick(10);
      // Another tab signs a different account in while the reload is out.
      handle.currentUser = { uid: 'fb-other', email: 'other@example.com', displayName: 'Other' };
      release();
      await a.ready;
      await tick(10);
      return a;
    });
    assert.equal(handle.signOuts, 0, 'the account another tab signed in is not signed out');
    assert.equal(handle.currentUser && handle.currentUser.uid, 'fb-other');
    assert.equal(creates.count, 0, 'and nothing was created for the account that is gone');
    assert.equal(await store.getUser('fb-gone'), null);
    assert.ok(!auth.current || auth.current.uid !== 'fb-gone', 'nor is that account published here');
  } finally {
    creates.restore();
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
  }
});

// The same race one step further: the account another tab signed in is not
// only left signed in but published here, by its own callback, before the
// first account's reload comes back. That failure, about an account Firebase
// has moved on from, must not sign the page out of the one it moved on to.
test('an account found gone does not unpublish the account another tab signed in meanwhile', async function () {
  await resetWorld();
  await store.createUser('fb-other', { email: 'other@example.com', displayName: 'Other' });
  const priorMode = window.ZC.config.mode;
  window.ZC.config.mode = 'firebase';
  let release = null;
  const held = new Promise(function (resolve) { release = resolve; });
  const handle = { currentUser: null, signOuts: 0 };
  const gone = {
    uid: 'fb-gone', email: 'gone@example.com', displayName: 'Gone',
    reload: async function () {
      await held;
      if (handle.currentUser === gone) handle.currentUser = null;
      const err = new Error('Firebase: Error (auth/user-token-expired).');
      err.code = 'auth/user-token-expired';
      throw err;
    }
  };
  const other = { uid: 'fb-other', email: 'other@example.com', displayName: 'Other' };
  handle.currentUser = gone;
  handle.signOut = async function () { handle.signOuts += 1; handle.currentUser = null; };
  handle.onAuthStateChanged = function (next) { authStateChanged = next; next(gone); return function () {}; };
  window.ZC.firebase = { auth: handle };
  try {
    const auth = await quiet(async function () {
      const a = loadAuth();
      await tick(10);
      // Another tab signs a different account in, and Firebase reports it
      // here, while the first account's reload is still out.
      handle.currentUser = other;
      authStateChanged(other);
      for (let waited = 0; waited < 50 && !(a.current && a.current.uid === 'fb-other'); waited += 1) await tick(5);
      release();
      await a.ready;
      await tick(20);
      return a;
    });
    assert.equal(handle.signOuts, 0);
    assert.equal(auth.current && auth.current.uid, 'fb-other', 'the account Firebase is signed in as stays published');
    assert.equal(auth.doc && auth.doc.uid, 'fb-other');
    assert.equal(await store.getUser('fb-gone'), null, 'and nothing was created for the account that is gone');
  } finally {
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
  }
});

// A page already open never reads the profile afresh, and its next save
// built a deleted account again (updateUser, from the signed-in identity).
// So the store asks the same question through ZC.auth.accountState before it
// builds a missing users/{uid}, and a "gone" answer has to end the session
// here, which is what sends the page on: no page script handles it.
test('accountState, the question the store asks before a save, ends the session of an account deleted elsewhere, and the page leaves', async function () {
  await resetWorld();
  const gone = { now: false };
  try {
    const booted = await quiet(function () {
      return bootFirebaseSession({ uid: 'fb-xia', email: 'xia@example.com', displayName: 'Xia' }, gone);
    });
    locationShim.pathname = '/settings.html';
    locationShim.replaced.length = 0;
    const doc = await booted.auth.requireAuth();
    assert.equal(doc && doc.uid, 'fb-xia', 'the page is open as the account');
    const asked = booted.handle.reloads;
    assert.equal(await booted.auth.accountState('fb-xia'), 'live', 'asked while the account exists');
    assert.equal(booted.handle.reloads, asked + 1, 'Firebase was asked');
    assert.equal(booted.auth.current && booted.auth.current.uid, 'fb-xia', 'and the session is left as it is');
    assert.deepEqual(locationShim.replaced, []);

    // Deleted on another device.
    gone.now = true;
    assert.equal(await quiet(function () { return booted.auth.accountState('fb-xia'); }), 'gone');
    await tick();
    assert.equal(booted.handle.reloads, asked + 2, 'Firebase was asked again');
    assert.equal(booted.auth.current, null, 'the session is over');
    assert.equal(booted.auth.doc, null);
    assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fsettings.html'],
      'and the page leaves for the sign-in page');
  } finally {
    delete window.ZC.firebase;
  }
});

// Settings asks the same question when a deletion prompt is refused in a way
// that can mean the account has gone, and the person has to be told what
// happened to it. Said by Settings on hearing "gone", the sentence was
// written on a page already on its way to the sign-in page, since the
// session's end is what sends a guarded page there, and it was on screen for
// 13 to 19 ms (see leaveIfGone). leaveIfGone holds the guard back while it
// asks, and leaves once, for a sign-in page told by a word what to say.
test('leaveIfGone takes a page whose account has gone to the sign-in page once, carrying the word that page says why by', async function () {
  await resetWorld();
  const gone = { now: false };
  try {
    const booted = await quiet(function () {
      return bootFirebaseSession({ uid: 'fb-xia', email: 'xia@example.com', displayName: 'Xia' }, gone);
    });
    locationShim.pathname = '/settings.html';
    locationShim.replaced.length = 0;
    const doc = await booted.auth.requireAuth();
    assert.equal(doc && doc.uid, 'fb-xia', 'the page is open as the account');
    assert.equal(await booted.auth.leaveIfGone('fb-xia', 'deletion-disabled'), 'live', 'asked while the account exists');
    await tick();
    assert.equal(booted.auth.current && booted.auth.current.uid, 'fb-xia', 'and the session is left as it is');
    assert.deepEqual(locationShim.replaced, [], 'and the page stays');

    // Disabled, or deleted, on another device: the session ends as Firebase
    // answers (this stand-in's reload ends it before it rejects; in the
    // browser accountState signs out itself once the reload is refused, since
    // the SDK the pages load did not, measured), and the guard would follow
    // that at once, for a sign-in page with nothing to say.
    gone.now = true;
    assert.equal(await quiet(function () { return booted.auth.leaveIfGone('fb-xia', 'deletion-disabled'); }), 'gone');
    await tick();
    assert.equal(booted.auth.current, null, 'the session is over');
    assert.deepEqual(locationShim.replaced, ['auth.html?ended=deletion-disabled&next=%2Fsettings.html'],
      'and the page leaves once, for a sign-in page told what to say');
  } finally {
    delete window.ZC.firebase;
  }
});

test('leaveIfGone carries only a word the sign-in page has a sentence for', async function () {
  // 'deletion-disabled-unfinished' is Settings' word for a disabled account
  // whose deletion this browser began and has not seen finish.
  const said = ['deletion-gone', 'deletion-disabled-unfinished'];
  for (const word of said.concat(['constructor', 'something-else', ''])) {
    await resetWorld();
    const gone = { now: false };
    try {
      const booted = await quiet(function () {
        return bootFirebaseSession({ uid: 'fb-xia', email: 'xia@example.com', displayName: 'Xia' }, gone);
      });
      locationShim.pathname = '/settings.html';
      locationShim.replaced.length = 0;
      const doc = await booted.auth.requireAuth();
      assert.equal(doc && doc.uid, 'fb-xia', 'the page is open as the account');
      gone.now = true;
      assert.equal(await quiet(function () { return booted.auth.leaveIfGone('fb-xia', word); }), 'gone');
      await tick();
      assert.deepEqual(locationShim.replaced,
        [said.indexOf(word) !== -1 ? 'auth.html?ended=' + word + '&next=%2Fsettings.html' : 'auth.html?next=%2Fsettings.html'],
        'for ' + JSON.stringify(word));
    } finally {
      delete window.ZC.firebase;
    }
  }
});

// The guard is held back while the question is out, and a session change
// made in another tab meanwhile is held back with it. When the answer is that
// the account is still there, nothing else would look at the session again.
test('when the account is still there, leaveIfGone follows a sign-out made in another tab while it asked', async function () {
  await resetWorld();
  try {
    const booted = await quiet(function () {
      return bootFirebaseSession({ uid: 'fb-xia', email: 'xia@example.com', displayName: 'Xia' }, { now: false });
    });
    locationShim.pathname = '/settings.html';
    locationShim.replaced.length = 0;
    const doc = await booted.auth.requireAuth();
    assert.equal(doc && doc.uid, 'fb-xia', 'the page is open as the account');
    let release = null;
    const held = new Promise(function (resolve) { release = resolve; });
    const account = booted.handle.currentUser;
    account.reload = async function () { await held; };
    const asked = booted.auth.leaveIfGone('fb-xia', 'deletion-gone');
    await tick();
    // Signed out in another tab while Firebase is being asked.
    booted.handle.currentUser = null;
    authStateChanged(null);
    await tick();
    assert.deepEqual(locationShim.replaced, [], 'held back while the question is out');
    release();
    assert.equal(await asked, 'live', 'the account is still there');
    await tick();
    assert.deepEqual(locationShim.replaced, ['auth.html?next=%2Fsettings.html'],
      'and the sign-out made meanwhile sends the page to the sign-in page, with nothing to say');
  } finally {
    delete window.ZC.firebase;
  }
});

// The guard's wait is kept apart from the mark the page's own sign-out sets.
// It used to be that mark, put back as it had been found once Firebase
// answered, which wiped out the mark of a Sign out pressed meanwhile, and the
// guard took the page's own sign-out for one made in another tab: measured in
// a browser at 390x844, Sign out began to leave for the landing page at
// 2,643 ms and the guard left again at 3,044 ms, for the sign-in page. app.js
// makes Sign out's own way to the landing page, so here no leave at all is
// what is right, whatever Firebase answers, an account found gone included.
test('a Sign out made on the page while leaveIfGone asks keeps its own way out, whatever Firebase answers', async function () {
  for (const answer of ['live', 'unknown', 'gone']) {
    await resetWorld();
    try {
      const booted = await quiet(function () {
        return bootFirebaseSession({ uid: 'fb-xia', email: 'xia@example.com', displayName: 'Xia' }, { now: false });
      });
      locationShim.pathname = '/settings.html';
      locationShim.replaced.length = 0;
      const doc = await booted.auth.requireAuth();
      assert.equal(doc && doc.uid, 'fb-xia', 'the page is open as the account');
      let release = null;
      const held = new Promise(function (resolve) { release = resolve; });
      booted.handle.currentUser.reload = async function () {
        await held;
        if (answer === 'live') return;
        const code = answer === 'gone' ? 'auth/user-token-expired' : 'auth/network-request-failed';
        const err = new Error('Firebase: Error (' + code + ').');
        err.code = code;
        throw err;
      };
      const asked = booted.auth.leaveIfGone('fb-xia', 'deletion-gone');
      await tick();
      // The page's own Sign out, while Firebase is being asked.
      const out = await booted.auth.signOut();
      assert.equal(out.ok, true);
      await tick();
      assert.deepEqual(locationShim.replaced, [], answer + ': its own sign-out is not followed');
      release();
      assert.equal(await quiet(function () { return asked; }), answer, answer + ': what Firebase answered');
      await tick();
      assert.deepEqual(locationShim.replaced, [], answer + ': nor once Firebase has answered');
      assert.equal(booted.auth.current, null, answer + ': and the session is over');
    } finally {
      delete window.ZC.firebase;
    }
  }
});

// While a sign-up is out, auth.js holds the typed email and name for the
// adoption that races it (onAuthStateChanged reports the new account before
// updateProfile has run). It applied them to whatever account was reported
// meanwhile: one signed in in another tab was published, and stored, under
// this page's typed identity, and one made there was created with it.
test('while a sign-up is out, an account signed in elsewhere keeps its own email and name', async function () {
  await resetWorld();
  await store.createUser('fb-elsewhere', { email: 'elsewhere@example.com', displayName: 'Elsewhere' });
  const priorMode = window.ZC.config.mode;
  window.ZC.config.mode = 'firebase';
  let observer = null;
  let release = null;
  const held = new Promise(function (resolve) { release = resolve; });
  const handle = {
    currentUser: null,
    onAuthStateChanged: function (next) { observer = next; next(null); return function () {}; },
    createUserWithEmailAndPassword: async function (email) {
      await held;
      // Like the SDK: the new account is reported before the call returns.
      const user = { uid: 'fb-me', email: email, displayName: '', updateProfile: async function () {} };
      handle.currentUser = user;
      observer(user);
      return { user: user };
    }
  };
  window.ZC.firebase = { auth: handle };
  const until = async function (auth, uid) {
    for (let waited = 0; waited < 100 && !(auth.current && auth.current.uid === uid); waited += 1) await tick(5);
  };
  try {
    const auth = loadAuth();
    await auth.ready;
    const signingUp = auth.signUp('me@example.com', 'long enough', 'Me Typed');

    // Another tab signs an existing account in, then one made there.
    observer({ uid: 'fb-elsewhere', email: 'elsewhere@example.com', displayName: 'Elsewhere' });
    await until(auth, 'fb-elsewhere');
    assert.equal(auth.current.email, 'elsewhere@example.com', 'published under its own email');
    assert.equal(auth.current.displayName, 'Elsewhere', 'and its own name');
    assert.equal((await store.getUser('fb-elsewhere')).email, 'elsewhere@example.com', 'its stored email untouched');
    observer({ uid: 'fb-fresh', email: 'fresh@example.com', displayName: 'Fresh' });
    await until(auth, 'fb-fresh');
    const fresh = await store.getUser('fb-fresh');
    assert.equal(fresh.email, 'fresh@example.com', 'a new one is created with its own email');
    assert.equal(fresh.displayName, 'Fresh', 'and its own name');

    // The sign-up's own account still gets the name typed for it.
    release();
    const made = await signingUp;
    assert.equal(made.ok, true);
    const mine = await store.getUser('fb-me');
    assert.equal(mine.displayName, 'Me Typed', 'the sign-up\'s own account carries the typed name');
    assert.equal(mine.email, 'me@example.com');
  } finally {
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
  }
});

// Told apart by email alone, the account that already has the typed email
// was taken for the sign-up's own when it signed in in another tab while the
// sign-up was out, which Firebase was about to refuse for that very account:
// the typed name was published for it and written into its blank stored name.
test('while a sign-up is out for an email that has an account, that account signed in elsewhere keeps its own name', async function () {
  await resetWorld();
  await store.createUser('fb-taken', { email: 'taken@example.com', displayName: '' });
  const priorMode = window.ZC.config.mode;
  window.ZC.config.mode = 'firebase';
  let observer = null;
  let release = null;
  const held = new Promise(function (resolve) { release = resolve; });
  const handle = {
    currentUser: null,
    onAuthStateChanged: function (next) { observer = next; next(null); return function () {}; },
    createUserWithEmailAndPassword: async function () {
      await held;
      // Like the SDK, for an email that already has an account.
      const err = new Error('The email address is already in use by another account.');
      err.code = 'auth/email-already-in-use';
      throw err;
    }
  };
  window.ZC.firebase = { auth: handle };
  try {
    const auth = loadAuth();
    await auth.ready;
    const signingUp = auth.signUp('taken@example.com', 'long enough', 'Me Typed');

    // The account with that email signs in in another tab before the refusal.
    const taken = { uid: 'fb-taken', email: 'taken@example.com', displayName: '' };
    handle.currentUser = taken;
    observer(taken);
    await tick(20);
    release();
    const refused = await signingUp;
    assert.equal(refused.ok, false, 'the sign-up is refused');
    for (let waited = 0; waited < 100 && !(auth.current && auth.current.uid === 'fb-taken'); waited += 1) await tick(5);
    assert.equal(auth.current && auth.current.uid, 'fb-taken', 'the account signed in elsewhere is published');
    assert.equal(auth.current.displayName, '', 'under its own name, not the one typed for the sign-up');
    assert.equal((await store.getUser('fb-taken')).displayName, '', 'and its stored name is untouched');
  } finally {
    window.ZC.config.mode = priorMode;
    delete window.ZC.firebase;
  }
});
