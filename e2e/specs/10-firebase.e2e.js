/* The Firebase path, in a browser, for the first time.

   Every other spec runs in demo mode, because the harness aborts the Firebase
   CDN and localStorage is the only backend a test could drive. That left the
   seam where the UI meets Firestore — and public/js/auth.js's Firebase backend
   entirely — untested anywhere.

   The obstacle was the shipped CSP: `connect-src 'self' https://*.googleapis.com
   …`, delivered as a <meta> tag in every page since round 7, so an emulator on
   another port is a different origin and the browser refuses to talk to it.
   The way through is not to touch the policy but to stop crossing the origin:
   the spec's own static server forwards the emulators' paths (see
   harness.startServer's `proxy` option), so the SDK's requests go to the page's
   own origin, which `'self'` already allows. The pages, their script tags and
   their CSP are exactly what ships.

   Every check reads back real emulator state — an Auth account, a Firestore
   document — rather than believing the DOM.

   e2e/README.md has the command that boots the two emulators around this spec.
   With neither of them listening it skips, by name and reason, and records no
   checks at all; it never passes quietly. */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

/* --------------------------------------------------------------------------
   1. Where the emulators are
   -------------------------------------------------------------------------- */

// emulators:exec sets these; the defaults are the ports firebase-tools uses
// when nothing says otherwise, so a hand-started emulator pair works too.
const FIRESTORE = address(process.env.FIRESTORE_EMULATOR_HOST, 8080);
const AUTH = address(process.env.FIREBASE_AUTH_EMULATOR_HOST, 9099);

// The project whose ruleset the emulator loaded. GCLOUD_PROJECT is what
// emulators:exec exports; the fallback matches the command documented above.
const PROJECT = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'demo-zc-browser';

const DOCS = '/v1/projects/' + PROJECT + '/databases/(default)/documents';

/**
 * Split a `host:port` env var, falling back to a port on localhost.
 * @param {string|undefined} raw the environment value
 * @param {number} fallbackPort the port to assume when it is absent
 * @returns {{host:string, port:number}}
 */
function address(raw, fallbackPort) {
  const value = String(raw || '');
  const at = value.lastIndexOf(':');
  const port = Number(at === -1 ? '' : value.slice(at + 1));
  if (!port) return { host: '127.0.0.1', port: fallbackPort };
  return { host: value.slice(0, at) || '127.0.0.1', port: port };
}

/* --------------------------------------------------------------------------
   2. Talking to the emulators from Node
   -------------------------------------------------------------------------- */

/**
 * One request to an emulator's REST surface, as the emulator's owner.
 *
 * `Bearer owner` is the emulator's admin credential: it is how the seeding and
 * the read-backs get past firestore.rules. The browser never uses it — every
 * write the app makes is checked by the real ruleset, which is the point.
 * @param {{host:string, port:number}} target which emulator
 * @param {string} method HTTP method
 * @param {string} path request path
 * @param {Object} [body] JSON body
 * @returns {Promise<{status:number, body:*}>} the parsed answer
 */
function emulator(target, method, path, body) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { authorization: 'Bearer owner' };
    if (payload) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = payload.length;
    }
    const req = http.request({
      host: target.host, port: target.port, method: method, path: path, headers: headers, timeout: 10000
    }, function (res) {
      const chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = text;
        try { parsed = JSON.parse(text); } catch (err) { /* a plain-text answer is fine */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('timeout', function () { req.destroy(new Error('timed out')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Firestore's typed-value encoding, for the seed documents. */
function encodeValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === 'string') return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  return { mapValue: { fields: encodeFields(value) } };
}

/** The `fields` half of a Firestore REST document. */
function encodeFields(object) {
  const fields = {};
  Object.keys(object).forEach(function (key) { fields[key] = encodeValue(object[key]); });
  return fields;
}

/** Turn a REST document's `fields` back into plain JavaScript. */
function decodeValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('arrayValue' in value) return ((value.arrayValue || {}).values || []).map(decodeValue);
  if ('mapValue' in value) return decodeFields((value.mapValue || {}).fields);
  return null;
}

/** Decode a whole document body. */
function decodeFields(fields) {
  const out = {};
  Object.keys(fields || {}).forEach(function (key) { out[key] = decodeValue(fields[key]); });
  return out;
}

/**
 * Read one document straight out of Firestore.
 * @param {string} path collection/doc, e.g. 'users/abc'
 * @returns {Promise<Object|null>} the document, or null when it is not there
 */
async function readDoc(path) {
  const answer = await emulator(FIRESTORE, 'GET', DOCS + '/' + path);
  if (answer.status !== 200 || !answer.body || !answer.body.fields) return null;
  return decodeFields(answer.body.fields);
}

/**
 * Wait for a document to satisfy a condition. The app's writes are
 * asynchronous — and its "Saved" wording is on screen before the round trip
 * finishes — so the emulator, not the DOM, is what a check waits on.
 * @param {string} path collection/doc
 * @param {function(Object):boolean} [predicate] what to wait for; existence by
 *   default
 * @param {number} [ms=15000] how long to keep looking
 * @returns {Promise<Object|null>} the document, or the last read on timeout
 */
async function awaitDoc(path, predicate, ms) {
  const wanted = predicate || function () { return true; };
  const deadline = Date.now() + (ms || 15000);
  let last = null;
  for (;;) {
    last = await readDoc(path);
    if (last && wanted(last)) return last;
    if (Date.now() > deadline) return last;
    await new Promise(function (resolve) { setTimeout(resolve, 200); });
  }
}

/**
 * Take the console errors a check has already reported out of the session's
 * list. Matched on the failing resource and the status code, both of which the
 * harness records, so this can never swallow an error it was not aimed at.
 * @param {string[]} errors the session's collected errors, edited in place
 * @param {string} resource a substring of the failing request's URL
 * @param {number} status the HTTP status in the message
 * @returns {string[]} the lines that were removed
 */
function drain(errors, resource, status) {
  const removed = [];
  for (let i = errors.length - 1; i >= 0; i -= 1) {
    if (errors[i].indexOf(resource) !== -1 && errors[i].indexOf('status of ' + status) !== -1) {
      removed.push(errors.splice(i, 1)[0]);
    }
  }
  return removed;
}

/**
 * Record every shape the shared header takes while a page loads, as an init
 * script: it runs before any page script, so it sees the header app.js mounts
 * first and every one that replaces it. A shape is whether the header offers
 * the guest's "Sign in", whether it carries the signed-in links, and whether
 * the tab bar is on the page. The observer reads the header after every
 * batch of changes, and a batch always ends before the next frame is drawn,
 * so every header that is painted is recorded, and some that never are:
 * stricter than what a person could see, never looser.
 * @returns {void}
 */
function recordHeaders() {
  window.__zcHeaders = [];
  let last = '';
  new MutationObserver(function () {
    const nav = document.querySelector('[data-zc-nav]');
    if (!nav) return;
    const shape = [
      nav.querySelector('a[href$="auth.html"]') ? 'sign-in' : '',
      nav.querySelector('.nav-links') ? 'links' : '',
      document.querySelector('[data-zc-tabbar]') ? 'tab bar' : ''
    ].filter(Boolean).join(' + ') || 'brand only';
    if (shape === last) return;
    last = shape;
    window.__zcHeaders.push(shape);
  }).observe(document, { childList: true, subtree: true });
}

/* --------------------------------------------------------------------------
   3. Fixtures
   -------------------------------------------------------------------------- */

// Names no bundled seed profile has, so a card carrying one can only have come
// from Firestore. public/js/seed-data.js is still loaded by every page — the
// deck rendering one of these is the difference between the two sources.
//
// Three, not two: the run swipes twice — see the rejected-commit check — and
// one has to be left on the deck for the sign-back-in check at the end.
const CANDIDATES = [
  { uid: 'e2e-firestore-fern', name: 'Fern of the Emulator', age: 30, gender: 'woman' },
  { uid: 'e2e-firestore-remy', name: 'Remy of the Emulator', age: 34, gender: 'man' },
  { uid: 'e2e-firestore-sol', name: 'Sol of the Emulator', age: 28, gender: 'nonbinary' }
];

/**
 * The public projection the deck reads. Same shape as
 * rules-tests/harness.js's discoveryDoc, which is what firestore.rules
 * validates against.
 * @param {Object} who an entry from CANDIDATES
 * @returns {Object} a discovery document
 */
function discoveryDoc(who) {
  return {
    uid: who.uid,
    displayName: who.name,
    profileComplete: true,
    lastActiveAt: '2026-08-01T00:00:00.000Z',
    profile: {
      age: who.age,
      gender: who.gender,
      pronouns: '',
      bio: 'Seeded straight into the Firestore emulator, never into the bundle.',
      photos: [],
      interests: ['hiking', 'coffee'],
      personality: { openness: 70, conscientiousness: 60, extraversion: 50, agreeableness: 65, stability: 55 },
      location: null,
      showAge: true,
      showDistance: true
    },
    preferences: { interestedIn: ['woman', 'man', 'nonbinary', 'other'], ageMin: 18, ageMax: 100, maxDistanceKm: 500, discoverable: true }
  };
}

/** The private document behind a projection, so the seed is a whole account. */
function userDoc(who) {
  const projection = discoveryDoc(who);
  return {
    uid: who.uid,
    email: who.uid + '@example.com',
    displayName: who.name,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    lastActiveAt: '2026-08-01T00:00:00.000Z',
    profileComplete: true,
    plan: 'free',
    planSince: null,
    profile: Object.assign({ birthdate: '1996-01-01' }, projection.profile),
    preferences: Object.assign({ notifications: true, theme: 'system' }, projection.preferences),
    learning: { interestAffinity: {}, likeCount: 0, passCount: 0 },
    usage: { date: '2026-08-01', likes: 0, superLikes: 0, rewinds: 0 },
    blocked: []
  };
}

/* --------------------------------------------------------------------------
   4. The spec
   -------------------------------------------------------------------------- */

module.exports = {
  title: 'Firebase mode against the emulators',
  // One viewport: this spec is about what reaches Firestore, not about layout,
  // and every run of it signs a fresh account up.
  viewports: ['mobile'],

  // Not the default "real visitor with no Firebase SDK" context: the real SDK
  // has to load, and it has to be pointed at the emulators through the page's
  // own origin. See harness.openSession.
  session: {
    firebase: {
      config: {
        // The emulators accept any key; what matters is that this does not
        // look like the placeholder, so firebase-config.js takes the real path.
        apiKey: 'emulator-api-key',
        authDomain: '127.0.0.1',
        projectId: PROJECT,
        storageBucket: PROJECT + '.appspot.com',
        messagingSenderId: '000000000000',
        appId: '1:000000000000:web:emulator'
      }
    }
  },

  /**
   * Both emulators have to be listening. Nothing here is worth faking: a
   * skipped spec that says so is honest, a green one that never connected is
   * not.
   * @returns {Promise<{ok:boolean, why:string}>}
   */
  async available() {
    const where = 'firestore ' + FIRESTORE.host + ':' + FIRESTORE.port +
      ', auth ' + AUTH.host + ':' + AUTH.port;
    try {
      await emulator(FIRESTORE, 'GET', '/');
    } catch (err) {
      return { ok: false, why: 'no Firestore emulator (' + where + '): ' + err.message };
    }
    try {
      await emulator(AUTH, 'GET', '/');
    } catch (err) {
      return { ok: false, why: 'no Auth emulator (' + where + '): ' + err.message };
    }
    return { ok: true, why: '' };
  },

  async run(t, page, ctx) {
    const h = ctx.harness;

    /* ---- a server that is also the emulators' front door ---- */
    // These are the paths the compat SDK asks for: Firestore's WebChannel
    // streams live under /google.firestore.…, its unary RPCs under /v1/, and
    // Auth addresses the emulator by the API host it would have called.
    const server = await h.startServer(undefined, {
      proxy: {
        '/v1/': FIRESTORE.port,
        '/google.firestore.': FIRESTORE.port,
        '/identitytoolkit.googleapis.com/': AUTH.port,
        '/securetoken.googleapis.com/': AUTH.port,
        '/www.googleapis.com/': AUTH.port
      }
    });
    const base = server.origin;

    try {
      /* ---- a clean project, then the seed ---- */
      await emulator(FIRESTORE, 'DELETE', '/emulator/v1/projects/' + PROJECT + '/databases/(default)/documents');
      await emulator(AUTH, 'DELETE', '/emulator/v1/projects/' + PROJECT + '/accounts');
      for (const who of CANDIDATES) {
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + who.uid, { fields: encodeFields(discoveryDoc(who)) });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + who.uid, { fields: encodeFields(userDoc(who)) });
      }

      // Guard against the worst false green available here: an emulator with
      // no ruleset loaded allows everything, and every check below would pass
      // while proving nothing about firestore.rules. An anonymous write must
      // be refused.
      const anonymous = await new Promise(function (resolve, reject) {
        const payload = Buffer.from(JSON.stringify({ fields: { uid: { stringValue: 'nobody' } } }));
        const req = http.request({
          host: FIRESTORE.host, port: FIRESTORE.port, method: 'PATCH',
          path: DOCS + '/users/nobody',
          headers: { 'content-type': 'application/json', 'content-length': payload.length }
        }, function (res) { res.resume(); resolve(res.statusCode); });
        req.on('error', reject);
        req.write(payload);
        req.end();
      });
      if (!t.check('the emulator is enforcing the shipped firestore.rules', anonymous === 403, 'anonymous write -> ' + anonymous)) return;

      /* ---- sign-up ---- */
      const email = 'e2e-' + Date.now() + '@example.com';
      const password = 'a-long-enough-passphrase';
      const displayName = 'Bea Browser';

      await page.goto(base + '/auth.html?mode=signup', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#auth-form');

      // Everything downstream is meaningless if the app quietly fell into demo
      // mode, so prove the real SDK loaded and firebase-config.js chose it.
      const mode = await page.evaluate(function () {
        return {
          sdk: typeof window.firebase,
          mode: window.ZC && window.ZC.config && window.ZC.config.mode,
          project: window.ZC && window.ZC.config && window.ZC.config.firebase && window.ZC.config.firebase.projectId
        };
      });
      if (!t.check('the page runs in firebase mode with the real SDK loaded',
        mode.sdk === 'object' && mode.mode === 'firebase' && mode.project === PROJECT,
        JSON.stringify(mode) + (mode.sdk === 'object' ? '' : ' — no CDN here? set E2E_FIREBASE_SDK'))) return;

      await page.fill('#input-name', displayName);
      await page.fill('#input-email', email);
      await page.fill('#input-password', password);
      await page.click('#submit-btn');
      await page.waitForURL(h.pageUrl('profile'));

      // accounts:query is the Auth emulator's admin listing; the /emulator/…
      // path answers DELETE only.
      const accounts = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:query', {});
      const mine = ((accounts.body && accounts.body.userInfo) || []).filter(function (account) {
        return account.email === email;
      });
      if (!t.check('signing up creates a Firebase Auth account', mine.length === 1, 'accounts with that email: ' + mine.length)) return;
      const uid = mine[0].localId;

      const created = await awaitDoc('users/' + uid);
      t.check('signing up creates users/{uid} in Firestore',
        !!created && created.uid === uid && created.email === email,
        created ? 'email=' + created.email + ' displayName=' + created.displayName : 'no document');

      // The name is asserted separately because it is the half that broke.
      // This check used to report `displayName=` and pass anyway: signing up
      // adopted the same uid twice at once, and the adoption that read
      // user.displayName before updateProfile had landed wrote an empty name
      // over the real one. Only the email was asserted, so three runs out of
      // three lost the name and the suite stayed green.
      t.check('and stores the name the person typed, not an empty one',
        !!created && created.displayName === displayName,
        created ? 'displayName=' + JSON.stringify(created.displayName) +
          ', expected ' + JSON.stringify(displayName) : 'no document');

      /* ---- the profile save, and its public projection ---- */
      await page.waitForSelector('#profile-main:not(.hidden)');
      const bio = 'Written in a browser at ' + new Date().toISOString() + '.';
      await page.fill('#input-name', displayName);
      await page.fill('#input-birthdate', '1995-02-19');
      await page.selectOption('#input-gender', 'woman');
      await page.fill('#input-bio', bio);
      // The checkbox inside a chip is visually hidden, so click the chip.
      await page.locator('#interest-groups label.chip').nth(0).click();
      await page.locator('#interest-groups label.chip').nth(1).click();
      const chosen = await page.$$eval('#interest-groups input:checked', function (inputs) {
        return inputs.map(function (input) { return input.value; });
      });
      await page.click('#save-btn');

      const savedUser = await awaitDoc('users/' + uid, function (doc) {
        return doc.profileComplete === true;
      });
      t.check('the profile save reaches users/{uid}',
        !!savedUser && savedUser.profile && savedUser.profile.bio === bio && savedUser.profileComplete === true,
        savedUser ? 'complete=' + savedUser.profileComplete + ' bio=' + (savedUser.profile || {}).bio : 'no document');

      const projection = await awaitDoc('discovery/' + uid, function (doc) {
        return doc.profile && doc.profile.bio === bio;
      });
      t.check('the profile save mirrors to discovery/{uid}',
        !!projection && projection.displayName === displayName && projection.profile.bio === bio,
        projection ? 'displayName=' + projection.displayName : 'no document');
      t.check('the projection carries the interests but not the birthdate',
        !!projection && String(projection.profile.interests) === String(chosen) &&
        !('birthdate' in projection.profile),
        projection ? 'interests=' + projection.profile.interests : 'no document');

      /* ---- the deck, reading Firestore ---- */
      await page.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#deck-stack .swipe-card');
      const top = await h.topCardName(page);
      const seeded = CANDIDATES.filter(function (who) { return top && top.indexOf(who.name) !== -1; });
      if (!t.check('the deck renders a candidate that came from Firestore, not the bundle',
        seeded.length === 1, 'top card: ' + top)) return;

      /* ---- a like, as a swipes/{from_to} document ---- */
      await h.pressDeckKey(page, 'ArrowRight', top);
      const swipe = await awaitDoc('swipes/' + uid + '_' + seeded[0].uid);
      t.check('liking the top card writes swipes/{from_to}',
        !!swipe && swipe.from === uid && swipe.to === seeded[0].uid && swipe.action === 'like',
        swipe ? swipe.from + ' -> ' + swipe.to + ' (' + swipe.action + ')' : 'no document');

      // A second like straight after the first, with no pause. This is not
      // padding: pressDeckKey comes back as soon as the stack re-renders,
      // which is long before persistSwipe has finished writing, so this one
      // lands while the first like's bookkeeping is still in flight — the
      // ordinary way a person swipes, and the shape that makes the
      // rejected-commit check near the end of this spec deterministic. With a
      // single like it caught the defect in one run out of three; with two it
      // caught it in three out of three.
      const alsoTop = await h.topCardName(page);
      const alsoSeeded = CANDIDATES.filter(function (who) { return alsoTop && alsoTop.indexOf(who.name) !== -1; });
      await h.pressDeckKey(page, 'ArrowRight', alsoTop);
      const swipeAgain = alsoSeeded.length === 1
        ? await awaitDoc('swipes/' + uid + '_' + alsoSeeded[0].uid)
        : null;
      t.check('and a second like on its heels is stored just the same',
        !!swipeAgain && swipeAgain.action === 'like',
        swipeAgain ? swipeAgain.from + ' -> ' + swipeAgain.to : 'top card was ' + alsoTop);

      /* ---- two Settings tabs: a pause, and the notifications switch ---- */
      // The discovery form sent all five preferences on every save, so a
      // Settings tab opened before the profile was paused in another put
      // discovery/{uid} back in every deck with a save of the distance alone.
      // The same two tabs then carry the notifications switch: each tab keeps
      // its own copy of users/{uid}, and the one that did not save it went on
      // reading notifications as on.
      const settingsReady = function (tab) {
        return tab.waitForFunction(function () {
          const hint = document.getElementById('signout-hint');
          return !!hint && /other devices/.test(hint.textContent) &&
            document.getElementById('input-name').value !== '';
        }, null, { timeout: 20000 });
      };
      const olderSettings = ctx.session.watch(await ctx.session.context.newPage());
      try {
        await olderSettings.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
        await settingsReady(olderSettings);
        await page.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
        await settingsReady(page);
        await page.click('label.switch:has(#switch-discoverable)');
        await page.click('#save-discovery');
        const paused = await awaitDoc('discovery/' + uid, function (doc) {
          return doc.preferences && doc.preferences.discoverable === false;
        });
        const olderSwitchBefore = await olderSettings.isChecked('#switch-discoverable');
        await olderSettings.locator('#distance').fill('80');
        await olderSettings.click('#save-discovery');
        await awaitDoc('users/' + uid, function (doc) {
          return doc.preferences && doc.preferences.maxDistanceKm === 80;
        });
        const publicAfter = await readDoc('discovery/' + uid);
        const privateAfter = await readDoc('users/' + uid);
        t.check('a pause saved in one Settings tab survives a distance saved from one opened before it, in both documents',
          !!paused && paused.preferences.discoverable === false && olderSwitchBefore === true &&
            !!publicAfter && publicAfter.preferences.discoverable === false && publicAfter.preferences.maxDistanceKm === 80 &&
            !!privateAfter && privateAfter.preferences.discoverable === false,
          'older tab\'s switch before its save ' + (olderSwitchBefore ? 'on' : 'off') +
            '; discovery: discoverable ' + (publicAfter && publicAfter.preferences.discoverable) +
            ', ' + (publicAfter && publicAfter.preferences.maxDistanceKm) + ' km' +
            '; users: discoverable ' + (privateAfter && privateAfter.preferences.discoverable));

        // Notifications off in this tab; the older one re-reads its copy. Its
        // copy saying "on" before is what makes "off" afterwards mean the re-read.
        const olderCopy = function () {
          return olderSettings.evaluate(function () {
            const doc = window.ZC.auth.doc;
            return doc && doc.preferences ? doc.preferences.notifications : null;
          });
        };
        const olderCopyBefore = await olderCopy();
        const olderSwitchOnBefore = await olderSettings.isChecked('#switch-notifications');
        // A theme saved in this tab first, which has the other tab re-read
        // users/{uid} by itself, and app.js there applies the theme of the
        // copy. The save used to tell that tab nothing, and the next save
        // that did (the notifications switch below) carried it there; and
        // Settings, painted once from the copy it loaded with, kept its radios.
        const olderTheme = function () {
          return olderSettings.evaluate(function () {
            const ticked = document.querySelector('#theme-group input[name="theme"]:checked');
            return {
              page: document.documentElement.getAttribute('data-theme') || 'system',
              radio: ticked ? ticked.value : null
            };
          });
        };
        const olderThemeBefore = await olderTheme();
        const themeWant = olderThemeBefore.radio === 'dark' ? 'light' : 'dark';
        await page.click('label.chip[for="theme-' + themeWant + '"]');
        const themeSaved = await awaitDoc('users/' + uid, function (doc) {
          return doc.preferences && doc.preferences.theme === themeWant;
        });
        // Bounded, and the answer is the check: nothing else is saved before
        // it. The radios are read once the page there has the theme, which
        // app.js applies from the same copy that Settings is handed.
        const olderThemeArrived = await olderSettings.waitForFunction(function (want) {
          return (document.documentElement.getAttribute('data-theme') || 'system') === want;
        }, themeWant, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
        const olderThemeAfter = await olderTheme();
        t.check('and a theme saved in one tab reaches the other by itself, on its page and its radios',
          !!themeSaved && themeSaved.preferences.theme === themeWant && olderThemeBefore.radio !== themeWant &&
            olderThemeArrived && olderThemeAfter.page === themeWant && olderThemeAfter.radio === themeWant,
          JSON.stringify({ saved: themeWant, before: olderThemeBefore, after: olderThemeAfter }));
        // And the keyboard focus on a link in the other tab's tab bar, which
        // every auth change used to build again, dropping the focus.
        const tabMatches = '[data-zc-tabbar] a[href$="matches.html"]';
        await olderSettings.focus(tabMatches);
        const olderFocusBefore = await olderSettings.evaluate(function (selector) {
          window.__e2eFocused = document.querySelector(selector);
          return document.activeElement === window.__e2eFocused;
        }, tabMatches);
        await page.click('label.switch:has(#switch-notifications)');
        await awaitDoc('users/' + uid, function (doc) {
          return doc.preferences && doc.preferences.notifications === false;
        });
        const olderCopyAfter = await olderSettings.waitForFunction(function () {
          const doc = window.ZC.auth.doc;
          return !!doc && !!doc.preferences && doc.preferences.notifications === false;
        }, null, { timeout: 10000 }).then(function () { return false; }, olderCopy);
        t.check('and switching notifications off in one tab reaches the copy of users/{uid} the other tab holds',
          olderCopyBefore === true && olderCopyAfter === false,
          'other tab\'s copy before ' + olderCopyBefore + ', after ' + olderCopyAfter);
        // Settings there kept painting from the copy it loaded with, so its
        // own switch went on reading "on" after its copy said off. Bounded,
        // and the answer is the check.
        const olderSwitchOff = await olderSettings.waitForFunction(function () {
          return document.getElementById('switch-notifications').checked === false;
        }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        t.check('and that tab\'s own notifications switch shows it off',
          olderSwitchOnBefore === true && olderSwitchOff,
          'other tab\'s switch before ' + (olderSwitchOnBefore ? 'on' : 'off') + ', after ' +
            (olderSwitchOff ? 'off' : 'still on'));
        // Read once that tab's copy says off: the copy is taken up whole, in
        // the task that hands it out, so the focus is as that copy left it.
        const olderFocusAfter = await olderSettings.evaluate(function () {
          const node = document.activeElement;
          return {
            kept: !!node && node === window.__e2eFocused && node.isConnected,
            on: node ? node.tagName + (node.getAttribute('href') ? ' ' + node.getAttribute('href') : '') : null
          };
        });
        t.check('and keyboard focus on a link in that tab\'s tab bar stays there through it',
          olderFocusBefore && olderCopyAfter === false && olderFocusAfter.kept,
          'focus before ' + (olderFocusBefore ? 'on the link' : 'not on the link') + ', after on ' + olderFocusAfter.on);
        // Picking there the theme it showed before has to apply and save it.
        // With the radios left as painted, that radio was still ticked, and a
        // click on it fired nothing.
        await olderSettings.click('label.chip[for="theme-' + olderThemeBefore.radio + '"]');
        const themeBack = await awaitDoc('users/' + uid, function (doc) {
          return doc.preferences && doc.preferences.theme === olderThemeBefore.radio;
        }, 5000);
        const olderThemePicked = await olderTheme();
        t.check('and picking the theme it showed before applies it there and saves it to users/{uid}',
          !!themeBack && themeBack.preferences.theme === olderThemeBefore.radio &&
            olderThemePicked.page === olderThemeBefore.radio && olderThemePicked.radio === olderThemeBefore.radio,
          JSON.stringify({ stored: themeBack && themeBack.preferences.theme, shown: olderThemePicked }));
      } finally {
        await olderSettings.close();
      }
      // Back to the preferences the rest of the spec was written against.
      await page.evaluate(async function (id) {
        await window.ZC.store.updateUser(id, {
          preferences: { discoverable: true, maxDistanceKm: 500, notifications: true, theme: 'system' }
        });
      }, uid);

      /* ---- two quick saves, the first one's commit lost on the way ---- */
      // The SDK retries a transaction whose commit is lost after a backoff of
      // a second or so, and the retry reads users/{uid} afresh. Two quick
      // clicks with the first one's commit cut off in transit had that retry
      // come after the second click's save had committed, and it put the
      // first click's value back over it: the page went on showing the second
      // click above a document holding the first. Each control is clicked
      // twice on a Settings page loaded afresh, the commit carrying the first
      // click is cut off at the network, and every save is let settle, the
      // retry included, before the document and the page are read.
      const COMMIT = function (url) { return url.pathname.endsWith('/documents:commit'); };
      // The retry settles last: the second click's save first, then the first's.
      const retriedLast = function (order) { return order.join(',') === '2 saved,1 saved'; };
      const replayedClicks = async function (first, second, lostMarker) {
        await page.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
        await settingsReady(page);
        const commits = [];
        let cut = function () {};
        const cutOff = new Promise(function (resolve) { cut = resolve; });
        const loseFirst = function (route) {
          const lost = !commits.some(function (c) { return c.lost; }) &&
            (route.request().postData() || '').indexOf(lostMarker) !== -1;
          commits.push({ lost: lost });
          if (!lost) return route.fallback();
          cut();
          return route.abort('internetdisconnected');
        };
        // Each save as the page's facade hands it back, in the order they settle.
        await page.evaluate(function () {
          const store = window.ZC.store;
          const real = store.updateUser;
          let started = 0;
          window.__zcRealUpdateUser = real;
          window.__e2eSettled = [];
          store.updateUser = function () {
            const n = (started += 1);
            const saving = real.apply(store, arguments);
            saving.then(function () { window.__e2eSettled.push(n + ' saved'); },
              function (err) { window.__e2eSettled.push(n + ' ' + ((err && err.code) || 'failed')); });
            return saving;
          };
        });
        ctx.session.expectConsoleError(/net::ERR_INTERNET_DISCONNECTED/);
        await page.route(COMMIT, loseFirst);
        let wasCut = false;
        let settled = false;
        try {
          await page.click(first);
          wasCut = await Promise.race([
            cutOff.then(function () { return true; }),
            new Promise(function (resolve) { setTimeout(resolve, 5000, false); })
          ]);
          await page.click(second);
          settled = await page.waitForFunction(function () { return window.__e2eSettled.length === 2; },
            null, { timeout: 20000 }).then(function () { return true; }, function () { return false; });
        } finally {
          await page.unroute(COMMIT, loseFirst);
          ctx.session.expectConsoleError(null);
        }
        const stored = await readDoc('users/' + uid);
        // The page has taken up what is stored once its copy of the account
        // carries the stored stamp, which the last save's own re-read brings.
        await page.waitForFunction(function (stamp) {
          const doc = window.ZC.auth.doc;
          return !!doc && doc.updatedAt === stamp;
        }, stored && stored.updatedAt, { timeout: 5000 }).catch(function () {});
        const shown = await page.evaluate(function () {
          const ticked = document.querySelector('#theme-group input[name="theme"]:checked');
          window.ZC.store.updateUser = window.__zcRealUpdateUser;
          return {
            settled: window.__e2eSettled.slice(),
            switchOn: document.getElementById('switch-notifications').checked,
            radio: ticked ? ticked.value : null,
            page: document.documentElement.getAttribute('data-theme') || 'system',
            status: document.getElementById('appearance-status').textContent.trim()
          };
        });
        return {
          replayedLast: wasCut && settled && commits.length === 3 && retriedLast(shown.settled),
          commits: commits.length,
          stored: stored && stored.preferences,
          shown: shown
        };
      };

      const switched = await replayedClicks('label.switch:has(#switch-notifications)',
        'label.switch:has(#switch-notifications)', '"notifications":{"booleanValue":false}');
      t.check('two quick clicks of the notifications switch, the first one\'s commit lost on the way and replayed after the second: users/{uid} keeps the second, as the switch says',
        switched.replayedLast && !!switched.stored && switched.stored.notifications === true &&
          switched.shown.switchOn === true && switched.shown.status === 'In-app notifications on.',
        (switched.replayedLast ? '' : 'the first click\'s save was not replayed after the second\'s, so this tested nothing — ') +
          JSON.stringify({ commits: switched.commits, settled: switched.shown.settled,
            stored: switched.stored && switched.stored.notifications, switchOn: switched.shown.switchOn,
            status: switched.shown.status }));
      const themed = await replayedClicks('label.chip[for="theme-dark"]', 'label.chip[for="theme-light"]',
        '"theme":{"stringValue":"dark"}');
      t.check('and the theme radios, dark then light, the same: light stays stored, as the page and its radios show',
        themed.replayedLast && !!themed.stored && themed.stored.theme === 'light' &&
          themed.shown.radio === 'light' && themed.shown.page === 'light' && themed.shown.status === 'Theme set to light.',
        (themed.replayedLast ? '' : 'the first click\'s save was not replayed after the second\'s, so this tested nothing — ') +
          JSON.stringify({ commits: themed.commits, settled: themed.shown.settled,
            stored: themed.stored && themed.stored.theme, radio: themed.shown.radio, page: themed.shown.page,
            status: themed.shown.status }));
      // Back to the system theme, picked on the page so that what app.js
      // remembers for the next page load goes back with it.
      await page.click('label.chip[for="theme-system"]');
      await awaitDoc('users/' + uid, function (doc) {
        return doc.preferences && doc.preferences.theme === 'system';
      });

      /* ---- out, and back in ---- */
      // Every header this page shows on the way in is recorded, for the check
      // after the auth gate below. The recorder stays for this page's later
      // loads too, and is passive, so it changes nothing it watches.
      await page.addInitScript(recordHeaders);
      // And Firestore is held at the network until the first header is
      // recorded. A restored session is only known once users/{uid} has been
      // read, and app.js mounts the header when the document is parsed, which
      // is usually before that read is back, but not always: a read that wins
      // the race leaves nothing to see, and the check would pass on a page
      // that shows the guest's header every time the read loses it. Held, the
      // read cannot win, so the first mount is always made with the session
      // still unknown. These are the two paths the proxy above sends to
      // Firestore. A held request is let go with fallback(), not continue():
      // unroute() below sends on any request it finds still held by itself,
      // and a continue() that arrives after that throws "Route is already
      // handled!" out of the handler, which stopped the whole run; the
      // continue a fallback ends in is Playwright's own, which expects that.
      const FIRESTORE_CALL = function (url) {
        return url.pathname.indexOf('/v1/') === 0 || url.pathname.indexOf('/google.firestore.') === 0;
      };
      let releaseFirestore = null;
      const firestoreHeld = new Promise(function (resolve) { releaseFirestore = resolve; });
      await page.route(FIRESTORE_CALL, async function (route) { await firestoreHeld; await route.fallback(); });
      try {
        await page.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(function () {
          return !!window.__zcHeaders && window.__zcHeaders.length > 0;
        }, null, { timeout: 10000 }).catch(function () {});
      } finally {
        releaseFirestore();
        await page.unroute(FIRESTORE_CALL);
      }

      // `main [data-signout]`, scoped, and the scope is the whole point. There are TWO
      // sign-out controls on this page: the one in the settings card, and the one
      // `app.js` injects into `nav.nav-links` — which CSS hides at phone widths, by
      // design. `page.click` takes the FIRST match in document order, and the nav comes
      // first, so once app.js has rendered the header this selector resolved to a 0x0
      // element and waited the full twenty seconds for it to become clickable.
      //
      // It passed for as long as it did because it was a race the spec usually won: the
      // click landed before the nav existed. This CI run lost it, and adding a wait
      // before the click — the obvious "fix" — made it lose every time, which is how it
      // was caught. Measured, not reasoned about: the failing element reported
      // `display: inline-flex` with a rect of 0x0 and `nav.nav-links` computing to
      // `display: none`.
      //
      // The settings page finishing its own auth gate is asserted first, so a failure
      // here can no longer be confused with `requireAuth` not having settled.
      const settled = await page.waitForFunction(function () {
        const hint = document.getElementById('signout-hint');
        return !!hint && /other devices/.test(hint.textContent);
      }, null, { timeout: 20000 }).then(function () { return true; }, function () { return false; });
      t.check('the settings page finishes its auth gate before anything is clicked',
        settled,
        settled ? 'the sign-out hint is the one firebase mode writes'
          : 'the hint was never rewritten — requireAuth had not settled, or the page ' +
            'redirected out from under the click');

      // Firebase restores a session asynchronously — the persisted credential,
      // then users/{uid} — and app.js mounts the header as soon as the
      // document is parsed, usually before the restore is over and, with
      // Firestore held above, always. It drew the guest's header then: a "Sign
      // in" button and no tab bar on a signed-in visitor's Settings page, for
      // as long as the restore took, and a click on it went to the sign-in
      // page, which sends a signed-in visitor on to the deck. Demo mode never
      // showed it, because its session is known before the header is built.
      // Nothing of the guest's may show until the auth state is known, and
      // the signed-in header has to arrive.
      await page.waitForFunction(function () {
        return !!document.querySelector('[data-zc-tabbar]');
      }, null, { timeout: 10000 }).catch(function () {});
      const shapes = await page.evaluate(function () { return window.__zcHeaders || []; });
      t.check('a signed-in visitor is never shown the guest header while the session is restored',
        shapes.length > 0 &&
          shapes.every(function (shape) { return shape.indexOf('sign-in') === -1; }) &&
          shapes[shapes.length - 1] === 'links + tab bar',
        shapes.join(' → ') || 'no header was ever mounted');

      await page.click('main [data-signout]');
      await page.waitForURL(h.pageUrl('index'));
      const signedOut = await page.evaluate(function () {
        return window.ZC && window.ZC.auth ? !window.ZC.auth.current : null;
      });
      t.check('signing out ends the Firebase session', signedOut === true, 'current=' + (signedOut ? 'null' : 'set'));

      // A reset request answers the same for any address. The Auth emulator
      // runs with email-enumeration protection off, as projects made before
      // Firebase turned it on by default do: an unknown address rejects with
      // auth/user-not-found, which the reset form used to show as the sign-in
      // sentence "That email and password do not match an account" — on a
      // form with no password field, and telling anyone which addresses have
      // no account here. The real one is asked too, so the two can be compared.
      await page.goto(base + '/auth.html', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#auth-form');
      const resetSays = {};
      for (const address of ['nobody-' + Date.now() + '@example.com', email]) {
        // The emulator answers the unknown address with a 400, which Chromium
        // logs as a failed resource; that is the answer under test, and the
        // window closes again before the real address is asked.
        if (ctx.session) ctx.session.expectConsoleError(address === email ? null : /status of 400/);
        await page.click('#forgot-btn');
        await page.fill('#input-reset-email', address);
        await page.click('#reset-submit');
        await page.waitForFunction(function () {
          const box = document.getElementById('auth-alert');
          return !!box && !box.classList.contains('hidden') && (box.textContent || '').trim().length > 0;
        });
        resetSays[address === email ? 'known' : 'unknown'] =
          (await page.textContent('#auth-alert') || '').replace(/\s+/g, ' ').trim();
        await page.click('#reset-back');
      }
      if (ctx.session) ctx.session.expectConsoleError(null);
      t.check('a password reset answers an unknown address exactly as it answers a real one',
        !!resetSays.known && resetSays.unknown === resetSays.known && !/password/i.test(resetSays.unknown),
        JSON.stringify(resetSays));

      // One press, one email. Holding a key makes the operating system send its
      // keydown again, many times a second, with `repeat` set, and Chromium
      // clicks a focused button again on every repeated Enter. Send reset link
      // is disabled while its request is out, which drops the focus on <body>,
      // and setBusy gives the focus back to it once the answer is in: the
      // repeats then pressed it again, once for every answer, and Enter held
      // for two seconds sent 43 reset emails on a desktop and 42 on a phone,
      // where the focus left on <body> had let them press nothing. Here the
      // key goes down on the button, the first press is let be answered, as
      // the operating system waits before it repeats, and ten repeats follow
      // on the button the focus is back on. The reset codes the Auth emulator
      // has issued for the address are what is counted, and the repeats the
      // page saw, so that a Playwright that stopped sending them could not
      // pass this by sending none.
      const resetCodes = async function (address) {
        const answer = await emulator(AUTH, 'GET', '/emulator/v1/projects/' + PROJECT + '/oobCodes');
        return ((answer.body && answer.body.oobCodes) || []).filter(function (code) {
          return code.email === address && code.requestType === 'PASSWORD_RESET';
        }).length;
      };
      const resetBusy = function () { return document.getElementById('reset-submit').hasAttribute('aria-busy'); };
      const codesBefore = await resetCodes(email);
      await page.click('#forgot-btn');
      await page.fill('#input-reset-email', email);
      await page.evaluate(function () {
        window.__e2eRepeats = 0;
        window.addEventListener('keydown', function (event) { if (event.repeat) window.__e2eRepeats += 1; }, true);
      });
      await page.focus('#reset-submit');
      await page.keyboard.down('Enter');
      const resetAnswered = await page.waitForFunction(function () {
        const box = document.getElementById('auth-alert');
        return !document.getElementById('reset-submit').hasAttribute('aria-busy') &&
          !!box && !box.classList.contains('hidden') && box.textContent.trim().length > 0;
      }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
      await page.evaluate(function () {
        return new Promise(function (resolve) { requestAnimationFrame(function () { requestAnimationFrame(resolve); }); });
      });
      const resetFocusBack = await page.evaluate(function () {
        return document.activeElement === document.getElementById('reset-submit');
      });
      for (let i = 0; i < 10; i += 1) await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      // Whatever the repeats pressed is let be answered before the count.
      await page.waitForFunction(function () { return !document.getElementById('reset-submit').hasAttribute('aria-busy'); },
        null, { timeout: 10000 }).catch(function () {});
      const resetHeld = {
        answered: resetAnswered,
        focusBack: resetFocusBack,
        busyNow: await page.evaluate(resetBusy),
        repeats: await page.evaluate(function () { return window.__e2eRepeats; }),
        emails: (await resetCodes(email)) - codesBefore
      };
      await page.click('#reset-back');
      t.check('and Enter held on Send reset link sends one reset email, its repeats pressing nothing once the focus is back on it',
        resetHeld.answered && resetHeld.focusBack && resetHeld.repeats === 10 && resetHeld.emails === 1,
        (resetHeld.answered && resetHeld.focusBack ? '' : 'the first press was not answered with the focus back on the button, so this tested nothing — ') +
          JSON.stringify(resetHeld));

      // A sign-in in flight owns the form. The request is held at the network
      // until "Create account" has been clicked, then answered (wrong password,
      // so it fails). The tabs used to stay live: the view switched under the
      // busy button, the failure restored its "Sign in" label onto the Create
      // account view, and pressing that button created an account.
      await page.waitForSelector('#auth-form');
      let release = null;
      const held = new Promise(function (resolve) { release = resolve; });
      const SIGN_IN_CALL = '**/accounts:signInWithPassword*';
      await page.route(SIGN_IN_CALL, async function (route) { await held; await route.continue(); });
      if (ctx.session) ctx.session.expectConsoleError(/status of 400/);
      await page.fill('#input-email', email);
      await page.fill('#input-password', 'not-' + password);
      await page.click('#submit-btn');
      await page.waitForFunction(function () { return document.getElementById('submit-btn').disabled; });
      await page.click('#tab-signup');
      release();
      await page.waitForFunction(function () {
        const box = document.getElementById('auth-alert');
        return !!box && !box.classList.contains('hidden') && (box.textContent || '').trim().length > 0;
      });
      const formAfter = await page.evaluate(function () {
        return {
          signInSelected: document.getElementById('tab-signin').getAttribute('aria-selected'),
          nameShown: !document.getElementById('field-name').classList.contains('hidden'),
          button: (document.getElementById('submit-btn').textContent || '').trim()
        };
      });
      await page.unroute(SIGN_IN_CALL);
      if (ctx.session) ctx.session.expectConsoleError(null);
      t.check('switching tabs during a sign-in changes nothing until it answers',
        formAfter.signInSelected === 'true' && !formAfter.nameShown && formAfter.button === 'Sign in',
        JSON.stringify(formAfter));

      await page.waitForSelector('#auth-form');
      await page.fill('#input-email', email);
      await page.fill('#input-password', password);
      await page.click('#submit-btn');
      await page.waitForURL(function (url) { return !h.pageUrl('auth').test(url.href); });
      await page.waitForSelector('#deck-stack .swipe-card');
      const back = await page.evaluate(function () {
        return window.ZC && window.ZC.auth && window.ZC.auth.current ? window.ZC.auth.current.uid : null;
      });
      t.check('signing in again restores the same account', back === uid, 'uid=' + back);

      // And the deck it comes back to is still Firestore's: the account it
      // signed back into has two swipes on record, so neither candidate it
      // already liked may be offered again.
      const again = await h.topCardName(page);
      const returned = CANDIDATES.filter(function (who) {
        return again && again.indexOf(who.name) !== -1 &&
          (who.uid === seeded[0].uid || (alsoSeeded.length === 1 && who.uid === alsoSeeded[0].uid));
      });
      t.check('neither swiped candidate comes back after signing in again',
        !!again && returned.length === 0, 'top card: ' + again);

      /* ---- a connection that drops and comes back, in an empty conversation ---- */

      // The live thread asks the SDK for snapshots whose metadata changes, so
      // that a message the server has acknowledged stops saying 'Sending…'
      // (see below). The connection changing is such a snapshot too, with no
      // message changed, and it used to be delivered as the same list again:
      // an empty conversation repainted its openers on each drop and each
      // return, and a keyboard user's focus on one fell to the page. The
      // witness is the store's own query (newest first, the live window of
      // 200), so it shares the page's watch target and hears each flip in the
      // same pass; the SDK calls listeners back on `setTimeout(0)` in the
      // order they were added, and one more turn of the queue after the
      // witness has heard a flip is past the page's own callback for it.
      const quiet = CANDIDATES[1];
      const quietId = [uid, quiet.uid].sort().join('_');
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + quietId, { fields: encodeFields({
        id: quietId, users: [uid, quiet.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
        lastMessage: null, lastMessageAt: null, unread: { [uid]: 0, [quiet.uid]: 0 }
      }) });
      await page.goto(base + '/matches.html?m=' + encodeURIComponent(quietId), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#chat-log .icebreaker');
      await page.evaluate(function (id) {
        const log = document.getElementById('chat-log');
        const probe = { opener: log.querySelector('.icebreaker'), changes: 0, flips: [] };
        probe.opener.focus();
        probe.observer = new MutationObserver(function (records) { probe.changes += records.length; });
        probe.observer.observe(log, { childList: true, subtree: true, characterData: true });
        probe.stop = window.ZC.firebase.db.collection('matches').doc(id).collection('messages')
          .orderBy('createdAt', 'desc').limit(200)
          .onSnapshot({ includeMetadataChanges: true }, function (snap) { probe.flips.push(snap.metadata.fromCache); });
        window.__zcConnectionProbe = probe;
      }, quietId);
      const settleOn = async function (fromCache) {
        await page.waitForFunction(function (want) {
          const flips = window.__zcConnectionProbe.flips;
          return flips.length > 0 && flips[flips.length - 1] === want;
        }, fromCache);
        return page.evaluate(function () {
          return new Promise(function (resolve) { setTimeout(resolve, 0); }).then(function () {
            const probe = window.__zcConnectionProbe;
            const opener = document.querySelector('#chat-log .icebreaker');
            return {
              changes: probe.changes,
              sameOpener: opener === probe.opener,
              focus: document.activeElement === probe.opener ? 'the opener' : (document.activeElement || {}).className || null
            };
          });
        });
      };
      await settleOn(false);
      await page.evaluate(function () { return window.ZC.firebase.db.disableNetwork(); });
      const whileAway = await settleOn(true);
      await page.evaluate(function () { return window.ZC.firebase.db.enableNetwork(); });
      const onReturn = await settleOn(false);
      const probeFlips = await page.evaluate(function () {
        const probe = window.__zcConnectionProbe;
        probe.stop();
        probe.observer.disconnect();
        return probe.flips;
      });
      t.check('a connection that drops and comes back leaves an empty conversation\'s openers, and the focus on one, where they were',
        [whileAway, onReturn].every(function (seen) {
          return seen.changes === 0 && seen.sameOpener && seen.focus === 'the opener';
        }),
        JSON.stringify({ away: whileAway, back: onReturn, witnessFromCache: probeFlips }));

      /* ---- a first message the server refuses ---- */

      // The SDK draws a write the moment it is made, marked pending, and takes
      // it back when the server refuses it. In a conversation with nothing else
      // in it, the take-back is an empty delivery, and the page reads an empty
      // delivery as "new, or gone?": a question it skipped while anything was
      // drawn, so the refused message stayed on screen saying "Sending…" for
      // good. The message is the store's own shape, stamped two days ahead,
      // which is what a device whose clock runs more than the rules' day fast
      // sends, and is refused for (currentStampOk in firestore.rules). It is
      // written with the page's own SDK, so the take-back is the SDK's. Every
      // bubble drawn is recorded as it is added: the refusal can take it back
      // before a poll would see it.
      await page.evaluate(function (args) {
        const seen = [];
        const observer = new MutationObserver(function (records) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              const stamp = node.classList && node.classList.contains('msg') ? node.querySelector('.msg-time') : null;
              if (stamp) seen.push(stamp.textContent);
            });
          });
        });
        observer.observe(document.getElementById('chat-log'), { childList: true, subtree: true });
        const ref = window.ZC.firebase.db.collection('matches').doc(args.id).collection('messages').doc();
        const write = ref.set({
          id: ref.id, from: args.me, text: 'Sent from a clock two days fast',
          createdAt: new Date(Date.now() + 2 * 86400000).toISOString()
        }).then(function () { return 'stored'; }, function (err) { return (err && err.code) || 'refused'; });
        window.__zcRefusedFirst = { seen: seen, observer: observer, write: write };
      }, { id: quietId, me: uid });
      const refusedWrite = await page.evaluate(function () { return window.__zcRefusedFirst.write; });
      const takenBack = await page.waitForFunction(function () {
        return !document.querySelector('#chat-log .msg') && !!document.querySelector('#chat-log .icebreaker');
      }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      const refusedSeen = await page.evaluate(function () {
        const probe = window.__zcRefusedFirst;
        probe.observer.disconnect();
        return {
          drawn: probe.seen,
          left: Array.prototype.map.call(document.querySelectorAll('#chat-log .msg .msg-time'), function (n) { return n.textContent; })
        };
      });
      t.check('a first message the server refuses is taken off the screen, not left saying "Sending…"',
        refusedWrite === 'permission-denied' && refusedSeen.drawn.length === 1 && /Sending/.test(refusedSeen.drawn[0]) && takenBack,
        JSON.stringify({ write: refusedWrite, drawn: refusedSeen.drawn, left: refusedSeen.left, openers: takenBack }));

      /* ---- a message refused for a stamp over a day old, under a later one ---- */

      // The rules also refuse a message dated more than a day before the
      // server's clock (recentStampOk in firestore.rules). A page left open
      // with no connection for a day sends one when the connection comes back,
      // and a device whose clock runs more than a day slow sends nothing else.
      // Such a message sorts above whatever the other person wrote since, and
      // where nothing in the conversation is older, its take-back is a
      // delivery that starts at their message, below it. The page read that
      // as the live window sliding past it: the refused message stayed on
      // screen saying "Sending…" for good, above a later reply, with its words
      // back in the box as well, and sent again from there with a stamp the
      // rules accept, they were on screen twice. Here the other person writes
      // at the server's now, and the reader's send goes through the page's own
      // composer and store, with only the stamp sendMessage takes from nowIso
      // moved 25 hours back, as a day-old page would have it. The order is
      // simulated: the reply is on screen first and the back-dated send lands
      // above it, where a real day offline draws the send first and the reply
      // under it, but both reach the same take-back from the same drawn state.
      // Every bubble of it is recorded as it is added, as above.
      const LATER = 'Still there?';
      const HELD = 'Written yesterday, sent today';
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + quietId + '/messages/q1', { fields: encodeFields({
        id: 'q1', from: quiet.uid, text: LATER, createdAt: new Date().toISOString()
      }) });
      await page.waitForFunction(function (text) {
        return ((document.getElementById('chat-log') || {}).textContent || '').indexOf(text) !== -1;
      }, LATER);
      await page.evaluate(function (text) {
        const realIso = Date.prototype.toISOString;
        const seen = [];
        const observer = new MutationObserver(function (records) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              const body = node.classList && node.classList.contains('msg') ? node.querySelector('.msg-text') : null;
              if (body && body.textContent === text) seen.push(node.querySelector('.msg-time').textContent);
            });
          });
        });
        observer.observe(document.getElementById('chat-log'), { childList: true, subtree: true });
        Date.prototype.toISOString = function () {
          const stack = String(new Error().stack || '');
          const held = /\bnowIso\b/.test(stack) && /\bsendMessage\b/.test(stack);
          return realIso.call(held ? new Date(this.getTime() - 25 * 3600000) : this);
        };
        window.__zcHeldADay = {
          seen: seen,
          stop: function () {
            observer.disconnect();
            Date.prototype.toISOString = realIso;
          }
        };
      }, HELD);
      // The log as the reader sees it, a separator as its label in brackets
      // and a bubble as its words and its stamp, and what the server holds.
      const readQuiet = async function () {
        const seen = await page.evaluate(function () {
          return {
            log: Array.prototype.map.call(document.getElementById('chat-log').children, function (node) {
              if (node.classList.contains('chat-day')) return '[' + node.textContent.trim() + ']';
              const body = node.querySelector('.msg-text');
              const stamp = node.querySelector('.msg-time');
              return body ? body.textContent + ' (' + (stamp ? stamp.textContent : '') + ')' : node.className;
            }),
            drawn: window.__zcHeldADay.seen.slice(),
            box: document.getElementById('chat-input').value
          };
        });
        const answer = await emulator(FIRESTORE, 'GET', DOCS + '/matches/' + quietId + '/messages');
        seen.stored = ((answer.body && answer.body.documents) || []).map(function (d) {
          return decodeFields(d.fields).text;
        });
        return seen;
      };
      let heldRefused = null;
      try {
        await page.fill('#chat-input', HELD);
        await page.press('#chat-input', 'Enter');
        // Settled: the bubble was drawn, the refusal has put the words back,
        // and the send has finished. Then the bubble is given a bounded time
        // to go, because the take-back and the refusal reach the page apart.
        await page.waitForFunction(function (text) {
          return window.__zcHeldADay.seen.length > 0 &&
            document.getElementById('chat-input').value === text &&
            !document.getElementById('chat-send').hasAttribute('aria-busy');
        }, HELD);
        await page.waitForFunction(function (text) {
          return !Array.prototype.some.call(document.querySelectorAll('#chat-log .msg .msg-text'), function (node) {
            return node.textContent === text;
          });
        }, HELD, { timeout: 5000 }).catch(function () {});
        heldRefused = await readQuiet();
      } finally {
        await page.evaluate(function () { window.__zcHeldADay.stop(); });
      }
      // One separator and the later reply under it, and nothing else. What the
      // separator says is not asked, so a run near midnight reads the same.
      t.check('a message refused for a stamp over a day old leaves no "Sending…" above a later reply, and its words are back in the box',
        heldRefused.drawn.length === 1 && /Sending/.test(heldRefused.drawn[0]) && heldRefused.box === HELD &&
          heldRefused.log.length === 2 && /^\[.+\]$/.test(heldRefused.log[0]) &&
          heldRefused.log[1].indexOf(LATER + ' (') === 0 && JSON.stringify(heldRefused.stored) === JSON.stringify([LATER]),
        JSON.stringify(heldRefused.log) + ' drawn ' + JSON.stringify(heldRefused.drawn) +
          ' box ' + JSON.stringify(heldRefused.box) + ' stored ' + JSON.stringify(heldRefused.stored));

      // Sent again from the box with the page's clock as it is, the message is
      // stored, and it is on screen once, under the later reply, as sent. The
      // bubbles are counted and not the separators, so a run that crosses
      // midnight between the reply and this send reads the same.
      await page.press('#chat-input', 'Enter');
      await page.waitForFunction(function (text) {
        return !document.getElementById('chat-send').hasAttribute('aria-busy') &&
          Array.prototype.some.call(document.querySelectorAll('#chat-log .msg'), function (node) {
            const body = node.querySelector('.msg-text');
            return !!body && body.textContent === text && !/Sending/.test(node.querySelector('.msg-time').textContent);
          });
      }, HELD, { timeout: 15000 }).catch(function () {});
      const heldResent = await readQuiet();
      const heldBubbles = heldResent.log.filter(function (line) { return !/^\[.+\]$/.test(line); });
      t.check('and sent again from the box once its stamp is right, it is on screen once, as sent',
        heldResent.box === '' && /^\[.+\]$/.test(heldResent.log[0]) && heldBubbles.length === 2 &&
          heldBubbles[0].indexOf(LATER + ' (') === 0 && heldBubbles[1].indexOf(HELD + ' (') === 0 && !/Sending/.test(heldBubbles[1]) &&
          JSON.stringify(heldResent.stored.slice().sort()) === JSON.stringify([HELD, LATER].sort()),
        JSON.stringify(heldResent.log) + ' box ' + JSON.stringify(heldResent.box) +
          ' stored ' + JSON.stringify(heldResent.stored));

      /* ---- a message sent with no connection ---- */

      // Offline, the SDK holds a write in memory until the server takes it,
      // and its listener shows the message straight away. The chat drew that
      // as sent, the composer was already empty, and with offline persistence
      // off, leaving the page threw the message away: it never reached the
      // server or the other person, and nothing on screen had said so.
      // `disableNetwork()` is the SDK's own offline switch, so the write is
      // held from here until `enableNetwork()` below and no longer.
      const peer = CANDIDATES[CANDIDATES.length - 1];
      const chatId = [uid, peer.uid].sort().join('_');
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + chatId, { fields: encodeFields({
        id: chatId, users: [uid, peer.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
        lastMessage: 'Dinner tonight?', lastMessageAt: '2026-08-02T00:00:01.000Z', unread: { [uid]: 0, [peer.uid]: 0 }
      }) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + chatId + '/messages/m1', { fields: encodeFields({
        id: 'm1', from: peer.uid, text: 'Dinner tonight?', createdAt: '2026-08-02T00:00:01.000Z'
      }) });
      const stored = async function () {
        const answer = await emulator(FIRESTORE, 'GET', DOCS + '/matches/' + chatId + '/messages');
        return ((answer.body && answer.body.documents) || []).map(function (d) { return decodeFields(d.fields).text; });
      };
      const stampOf = function (text) {
        const bubble = Array.prototype.filter.call(document.querySelectorAll('#chat-log .msg'), function (node) {
          const body = node.querySelector('.msg-text');
          return !!body && body.textContent === text;
        })[0];
        const stamp = bubble && bubble.querySelector('.msg-time');
        return stamp ? stamp.textContent : null;
      };
      const thread = base + '/matches.html?m=' + encodeURIComponent(chatId);
      await page.goto(thread, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(function () {
        return /Dinner tonight\?/.test((document.getElementById('chat-log') || {}).textContent || '');
      });

      const LATE = 'Running ten minutes late, see you at eight?';
      await page.evaluate(function () { return window.ZC.firebase.db.disableNetwork(); });
      await page.fill('#chat-input', LATE);
      await page.click('#chat-send');
      const drawn = await page.waitForFunction(stampOf, LATE).then(function (handle) { return handle.jsonValue(); });
      const whileHeld = await stored();
      t.check('a message the server does not have yet is drawn as sending, not as sent',
        /Sending/.test(drawn || '') && whileHeld.indexOf(LATE) === -1,
        JSON.stringify({ stamp: drawn, onServer: whileHeld.indexOf(LATE) !== -1 }));

      await page.evaluate(function () { return window.ZC.firebase.db.enableNetwork(); });
      const sentStamp = await page.waitForFunction(function (text) {
        const bubble = Array.prototype.filter.call(document.querySelectorAll('#chat-log .msg'), function (node) {
          const body = node.querySelector('.msg-text');
          return !!body && body.textContent === text;
        })[0];
        const stamp = bubble && bubble.querySelector('.msg-time');
        return stamp && !/Sending/.test(stamp.textContent) ? stamp.textContent : null;
      }, LATE, { timeout: 15000 }).then(function (handle) { return handle.jsonValue(); }, function () { return null; });
      const afterAck = await stored();
      t.check('and once the server has it, the same bubble is drawn as sent',
        !!sentStamp && afterAck.indexOf(LATE) !== -1,
        JSON.stringify({ stamp: sentStamp, onServer: afterAck.indexOf(LATE) !== -1 }));

      // Leaving. Once the send has finished, a reload must not ask; then a
      // second message is held and leaving must. "Finished" is the button
      // dropping `aria-busy`, not the stamp turning: the send goes on to write
      // the conversation's preview and the other side's unread count after
      // the message itself is stored, and leaving inside that is worth a
      // question too. The session accepts every native dialog (see
      // harness.openSession), so the page goes either way and this only
      // records whether it was asked.
      await page.waitForFunction(function () {
        const send = document.getElementById('chat-send');
        return !!send && !send.hasAttribute('aria-busy');
      });
      const asked = [];
      const recordDialog = function (dialog) { asked.push(dialog.type()); };
      page.on('dialog', recordDialog);
      try {
        await page.goto(thread, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(function (text) {
          return ((document.getElementById('chat-log') || {}).textContent || '').indexOf(text) !== -1;
        }, LATE);
        const askedWhenSent = asked.slice();
        const LOST = 'Actually, make it nine.';
        await page.evaluate(function () { return window.ZC.firebase.db.disableNetwork(); });
        await page.fill('#chat-input', LOST);
        await page.click('#chat-send');
        await page.waitForFunction(stampOf, LOST);
        await page.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
        // A card, not just the stack: the stack is in the page's own markup, so
        // it is there before the account has loaded, and the probe below
        // deletes that account's document and recreates it with no finished
        // profile. A page still loading the account then finds it missing or
        // unfinished and goes to onboarding, and the sign-out checks at the end
        // would start from there instead of from this page.
        await page.waitForSelector('#deck-stack .swipe-card');
        t.check('leaving with a message still sending asks first, and leaving with none pending does not',
          askedWhenSent.length === 0 && asked.length === 1 && asked[0] === 'beforeunload',
          JSON.stringify({ nothingPending: askedWhenSent, oneHeld: asked.slice(askedWhenSent.length) }));
      } finally {
        page.off('dialog', recordDialog);
      }

      /* ---- a report sent with no connection ---- */

      // A report is held like a message: with no connection the SDK keeps the
      // write in the page's memory until the server takes it. Measured against
      // the emulators before the page said anything about it, with the browser
      // offline: Send report closed its dialog, and then nothing on the page
      // changed for as long as the connection was gone, 40 seconds in one run,
      // with no toast and no offer to block. Leaving asked nothing and threw the
      // report away, and nothing ever said it had not been filed. A session of
      // its own, with an account of its own in a conversation with the first
      // candidate. The browser goes offline here, as a person's does, where the
      // checks above use the SDK's own switch: the page hears the one and not
      // the other, and what it says while a report waits rests on hearing it.
      //
      // What it says has no timer, so where it says it matters. Over the page,
      // in the toast host, it covered the composer of this 390x844 phone for as
      // long as the connection was gone: a press at the box's centre left focus
      // on the page and what was typed went nowhere, and Send could not be
      // clicked. With the conversation's menu open, four of its five buttons
      // were under it, and at 800x1000, where the host sits top right, the
      // menu's own button. So with a report held, the composer, the menu's
      // buttons and the conversation at 800x1000 must each take a press where
      // they are drawn, Back must find the notice at the top of the list, and
      // the notice taking room in the conversation must leave it at its newest
      // message.
      const reporterEmail = 'e2e-reporter-' + Date.now() + '@example.com';
      const reporterMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: reporterEmail, password: password, returnSecureToken: true });
      const reporter = { uid: reporterMade.body && reporterMade.body.localId, name: 'Rae Reporter', age: 32, gender: 'woman' };
      const reportedWho = CANDIDATES[0];
      const reportPair = [reporter.uid, reportedWho.uid].sort().join('_');
      const reportPath = 'reports/' + reporter.uid + '_' + reportedWho.uid;
      const THREAT = 'Answer me, or else.';
      const REPORTED = 'Threats, twice tonight.';
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + reporter.uid, { fields: encodeFields(discoveryDoc(reporter)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + reporter.uid,
        { fields: encodeFields(Object.assign(userDoc(reporter), { email: reporterEmail })) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + reportPair, { fields: encodeFields({
        id: reportPair, users: [reporter.uid, reportedWho.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
        lastMessage: THREAT, lastMessageAt: '2026-08-02T00:00:01.000Z', unread: { [reporter.uid]: 0, [reportedWho.uid]: 0 }
      }) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + reportPair + '/messages/m1', { fields: encodeFields({
        id: 'm1', from: reportedWho.uid, text: THREAT, createdAt: '2026-08-02T00:00:01.000Z'
      }) });
      // Two dozen lines before it, so the conversation scrolls, and the notice
      // taking room from it has something to push out of sight.
      for (let line = 1; line <= 24; line += 1) {
        const id = 'e' + String(line).padStart(2, '0');
        await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + reportPair + '/messages/' + id, { fields: encodeFields({
          id: id, from: line % 2 ? reportedWho.uid : reporter.uid, text: 'Earlier, line ' + line + '.',
          createdAt: '2026-08-01T23:' + String(line).padStart(2, '0') + ':00.000Z'
        }) });
      }
      const reportThread = base + '/matches.html?m=' + encodeURIComponent(reportPair);
      const reporting = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const rpage = reporting.page;
      const threadOpen = function () {
        return rpage.waitForFunction(function (want) {
          return ((document.getElementById('chat-log') || {}).textContent || '').indexOf(want) !== -1;
        }, THREAT);
      };
      // What the page shows: everything in the toast host, every notice in the
      // box the page says a held report in (#held-notes), each with its kind,
      // the title of any dialog that is open, and what the page's status line
      // says, which is how a screen reader hears a notice in that box: the
      // notice has no role of its own. Each is read for its words: the marks
      // that set a quoted name apart (U+2066 to U+2069, ZC.util.isolate) are
      // not drawn, and are left out.
      const reportShown = function () {
        return rpage.evaluate(function () {
          const seen = function (node) { return node ? node.textContent.replace(/[\u2066-\u2069]/g, '').trim() : ''; };
          const title = document.querySelector('.modal-backdrop .modal-title');
          return {
            toasts: Array.prototype.map.call(document.querySelectorAll('.toast-host .toast'), function (node) {
              return node.className.replace('toast toast-', '') + ': ' + seen(node);
            }),
            notes: Array.prototype.map.call(document.querySelectorAll('#held-notes .notice'), function (node) {
              return (node.classList.contains('notice-warn') ? 'warn' : node.className) + ': ' + seen(node);
            }),
            dialog: seen(title),
            status: seen(document.getElementById('chat-status'))
          };
        });
      };
      // Whether a press at the middle of each element these select lands on
      // it: what elementFromPoint finds there is the element or inside it.
      // Anything else is named, as what a finger there would press instead.
      const pressable = function (selectors) {
        return rpage.evaluate(function (list) {
          const found = {};
          list.forEach(function (selector) {
            const nodes = document.querySelectorAll(selector);
            if (!nodes.length) found[selector] = 'missing';
            Array.prototype.forEach.call(nodes, function (node) {
              const key = nodes.length > 1 ? selector + ' ' + JSON.stringify((node.textContent || '').trim().slice(0, 20)) : selector;
              const box = node.getBoundingClientRect();
              const hit = box.width && box.height ? document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) : null;
              found[key] = !hit ? 'nothing' : hit === node || node.contains(hit) ? 'itself'
                : hit.tagName.toLowerCase() + (typeof hit.className === 'string' && hit.className ? '.' + hit.className.trim().split(/\s+/).join('.') : '');
            });
          });
          return found;
        }, selectors);
      };
      const allPressable = function (found, atLeast) {
        const keys = found ? Object.keys(found) : [];
        return keys.length >= atLeast && keys.every(function (key) { return found[key] === 'itself'; });
      };
      // The conversation's scroll: at its newest message or not, whether the
      // newest bubble is in sight in it, and the height it has.
      const logAt = function () {
        return rpage.evaluate(function () {
          const log = document.getElementById('chat-log');
          const bubbles = log ? log.querySelectorAll('.msg') : [];
          const newest = bubbles.length ? bubbles[bubbles.length - 1].getBoundingClientRect() : null;
          const frame = log ? log.getBoundingClientRect() : null;
          return {
            scrolls: !!log && log.scrollHeight > log.clientHeight + 1,
            atNewest: !!log && log.scrollHeight - log.scrollTop - log.clientHeight < 2,
            newestInSight: !!newest && newest.top >= frame.top - 1 && newest.bottom <= frame.bottom + 1,
            height: log ? log.clientHeight : 0
          };
        });
      };
      // Offline, until the SDK has heard it too: a read of a document nothing
      // on the page holds then fails, where before it went to the server. Then
      // ⋯, Report, a reason and a line of detail, and Send report, and as long
      // as five seconds for the page to say anything: before it said anything
      // about a held report, it never did.
      const reportOffline = async function () {
        await reporting.context.setOffline(true);
        const heard = await rpage.evaluate(function () {
          return window.ZC.firebase.db.collection('discovery').doc('e2e-held-by-nobody').get()
            .then(function () { return 'answered'; }, function (err) { return String(err && err.code); });
        });
        await rpage.click('#chat-menu');
        await h.clickModalAction(rpage, 'Report');
        await rpage.waitForSelector('.modal-backdrop select.select');
        await rpage.selectOption('.modal-backdrop select.select', 'harassment');
        await rpage.fill('.modal-backdrop textarea.textarea', REPORTED);
        await h.clickModalAction(rpage, 'Send report');
        await rpage.waitForFunction(function () {
          return Array.prototype.some.call(document.querySelectorAll('.toast-host .toast, #held-notes .notice'), function (node) {
            return /waiting for the connection/.test(node.textContent || '');
          });
        }, null, { timeout: 5000 }).catch(function () {});
        return Object.assign({ heard: heard, stored: !!(await readDoc(reportPath)) }, await reportShown());
      };
      const reportAsked = [];
      const recordReportAsked = function (dialog) { reportAsked.push(dialog.type()); };
      rpage.on('dialog', recordReportAsked);
      let leftHeld = null;
      let logBefore = null;
      let logHeld = null;
      let composerHeld = null;
      let menuHeld = null;
      let wideHeld = null;
      let shortHeld = null;
      let listHeld = null;
      let listSaid = null;
      let askedHeld = null;
      let keptHeld = null;
      let filedShown = null;
      let filedDoc = null;
      let askedFiled = null;
      try {
        await rpage.goto(base + '/auth.html?next=' + encodeURIComponent('/matches.html?m=' + reportPair), { waitUntil: 'domcontentloaded' });
        await rpage.waitForSelector('#auth-form');
        await rpage.fill('#input-email', reporterEmail);
        await rpage.fill('#input-password', password);
        await rpage.click('#submit-btn');
        await rpage.waitForURL(h.pageUrl('matches'));
        await threadOpen();
        reporting.expectNetworkErrors(true);
        reporting.expectConsoleError(/Could not reach Cloud Firestore backend/);
        try {
          // Left with the report held. The session accepts the prompt, so the
          // page goes, and the report with it, as it would for a person who
          // chose to leave. Before it goes, what can still be pressed.
          logBefore = await logAt();
          leftHeld = await reportOffline();
          logHeld = await logAt();
          // The composer as a finger finds it: a press at the box's centre,
          // then typing, then Send, which Playwright's trial click passes only
          // when, once it has scrolled Send into view, nothing else would take
          // the click; pressable is what sees Send where it is drawn. Nothing
          // is sent.
          composerHeld = { at: await pressable(['#chat-input', '#chat-send']) };
          await rpage.evaluate(function () {
            if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
          });
          const boxMiddle = await rpage.evaluate(function () {
            const box = document.getElementById('chat-input').getBoundingClientRect();
            return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
          });
          await rpage.mouse.click(boxMiddle.x, boxMiddle.y);
          await rpage.keyboard.type('Still here.');
          composerHeld.typed = await rpage.evaluate(function () {
            const active = document.activeElement;
            return {
              focus: active ? active.tagName.toLowerCase() + (active.id ? '#' + active.id : '') : null,
              box: document.getElementById('chat-input').value
            };
          });
          composerHeld.send = await rpage.click('#chat-send', { trial: true, timeout: 2000 }).then(function () {
            return 'takes the click';
          }, function (err) { return String(err && err.message || err).split('\n')[0].slice(0, 80); });
          await rpage.fill('#chat-input', '');
          // The conversation's menu, a sheet along the bottom of a phone.
          await rpage.click('#chat-menu');
          await rpage.waitForSelector('.modal-backdrop .modal-foot button');
          menuHeld = await pressable(['.modal-backdrop .modal-foot button']);
          await rpage.keyboard.press('Escape');
          await rpage.waitForSelector('.modal-backdrop', { state: 'detached' });
          // 800x1000: still one pane, and the toast host sits top right, where
          // the conversation's header is.
          await rpage.setViewportSize({ width: 800, height: 1000 });
          await rpage.waitForFunction(function () { return window.innerWidth === 800; });
          wideHeld = await pressable(['#chat-back', '#chat-menu', '#chat-input', '#chat-send']);
          // 320x460: a phone 320px wide with its browser bars, where the
          // conversation is held to its least, 320px, and a draft of five
          // lines grows the text box. The page is scrolled to its foot first, as
          // a person scrolls to reach the composer. The press is made only where
          // the text box is drawn: anywhere else it could land on the tab bar.
          await rpage.setViewportSize({ width: 320, height: 460 });
          await rpage.waitForFunction(function () { return window.innerWidth === 320; });
          await rpage.fill('#chat-input', ['One', 'two', 'three', 'four', 'five'].join('\n'));
          shortHeld = await rpage.evaluate(function () {
            window.scrollTo(0, document.documentElement.scrollHeight);
            if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
            const chat = document.getElementById('chat').getBoundingClientRect();
            const box = document.getElementById('held-notes');
            const frame = box ? box.getBoundingClientRect() : null;
            return {
              above: !!box && box.parentNode === document.getElementById('chat') &&
                box.nextElementSibling === document.getElementById('chat-form'),
              inSight: frame ? Math.max(0, Math.round(Math.min(frame.bottom, chat.bottom) - Math.max(frame.top, chat.top))) : 0
            };
          });
          shortHeld.at = await pressable(['#chat-input', '#chat-send']);
          shortHeld.typed = { focus: null, took: false };
          if (shortHeld.at['#chat-input'] === 'itself') {
            const shortMiddle = await rpage.evaluate(function () {
              const box = document.getElementById('chat-input').getBoundingClientRect();
              return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
            });
            await rpage.mouse.click(shortMiddle.x, shortMiddle.y);
            await rpage.keyboard.type(' more');
            shortHeld.typed = await rpage.evaluate(function () {
              const active = document.activeElement;
              return {
                focus: active ? active.tagName.toLowerCase() + (active.id ? '#' + active.id : '') : null,
                took: document.getElementById('chat-input').value.indexOf(' more') !== -1
              };
            });
          }
          await rpage.fill('#chat-input', '');
          await rpage.setViewportSize({ width: ctx.viewport.width, height: ctx.viewport.height });
          await rpage.waitForFunction(function (width) { return window.innerWidth === width; }, ctx.viewport.width);
          // Back, which on a phone hides the conversation and shows the list.
          await rpage.click('#chat-back');
          await rpage.waitForSelector('#chat.hidden', { state: 'attached' });
          await rpage.evaluate(function () { window.scrollTo(0, 0); });
          listHeld = await rpage.evaluate(function () {
            const box = document.getElementById('held-notes');
            const frame = box ? box.getBoundingClientRect() : null;
            return {
              in: box && box.parentElement ? '#' + box.parentElement.id : null,
              first: !!box && box.previousElementSibling === document.getElementById('list-heading'),
              inSight: !!frame && frame.height > 0 && frame.top >= 0 && frame.bottom <= window.innerHeight
            };
          });
          listHeld.at = await pressable(['#match-list .match-row', '.tabbar a']);
          // The browser hearing the connection come and go again while the
          // report still waits shows the notice again, here at the top of the
          // list, and it is said again. The events are the browser's own,
          // dispatched, so the report cannot be filed in between. A phone's
          // list hides the conversation's pane, and the status line used to
          // be in it: rendered nowhere, it said the notice to no screen reader.
          await rpage.evaluate(function () {
            document.getElementById('chat-status').textContent = '';
            window.dispatchEvent(new Event('online'));
            window.dispatchEvent(new Event('offline'));
          });
          listSaid = await rpage.evaluate(function () {
            const line = document.getElementById('chat-status');
            const box = document.getElementById('held-notes');
            return {
              shown: !!box && box.parentElement === document.getElementById('list-pane') &&
                box.querySelectorAll('.notice').length === 1,
              text: line ? line.textContent.replace(/[\u2066-\u2069]/g, '').trim() : '',
              rendered: !!line && line.getClientRects().length > 0
            };
          });
          listSaid.tree = await rpage.locator('#chat-status').ariaSnapshot().catch(function () { return ''; });
          await rpage.goto('about:blank');
          askedHeld = reportAsked.splice(0);
          await reporting.context.setOffline(false);
          // Sent again, and kept open until the connection is back.
          await rpage.goto(reportThread, { waitUntil: 'domcontentloaded' });
          await threadOpen();
          keptHeld = await reportOffline();
        } finally {
          await reporting.context.setOffline(false);
        }
        // The block is offered once the filing has settled, whichever way.
        await rpage.waitForSelector('.modal-backdrop .modal-title', { timeout: 15000 }).catch(function () {});
        filedShown = await reportShown();
        filedDoc = await readDoc(reportPath);
        reporting.expectConsoleError(null);
        reporting.expectNetworkErrors(false);
        if (filedShown.dialog) {
          await h.clickModalAction(rpage, 'Cancel');
          await rpage.waitForSelector('.modal-backdrop', { state: 'detached' });
        }
        // Nothing is on its way now, so leaving does not ask.
        await rpage.goto(reportThread, { waitUntil: 'domcontentloaded' });
        await threadOpen();
        askedFiled = reportAsked.splice(0);
      } finally {
        rpage.off('dialog', recordReportAsked);
        // Off this spec's server before it stops: see the end of the spec.
        await rpage.goto('about:blank').catch(function () {});
        await reporting.context.close();
      }
      // Said once, as a warning, wherever it is said: the checks after these
      // say where it must be.
      const waitingSaid = function (shown) {
        const said = shown ? shown.toasts.concat(shown.notes) : [];
        return said.length === 1 && /^warn: You are offline\. /.test(said[0]) &&
          said[0].indexOf('Your report about ' + reportedWho.name + ' is waiting for the connection') !== -1;
      };
      // And said to a screen reader. A notice in the toast host is in its
      // live region and says itself; one in the page has no role, and the
      // page's status line has to say it. The first check once took a notice
      // in either place, and with the line that says it taken out of sayHeld
      // the whole spec still passed.
      const waitingHeard = function (shown) {
        const inHost = !!shown && shown.toasts.some(function (line) { return /waiting for the connection/.test(line); });
        return inHost || (!!shown &&
          shown.status.indexOf('Your report about ' + reportedWho.name + ' is waiting for the connection') !== -1);
      };
      const briefly = function (shown) {
        return !shown ? 'nothing read' : 'shown ' + JSON.stringify(shown.toasts.map(function (line) { return line.slice(0, 34); })) +
          (shown.notes.length ? ', in the page ' + JSON.stringify(shown.notes.map(function (line) { return line.slice(0, 34); })) : '') +
          (shown.dialog ? ', dialog ' + JSON.stringify(shown.dialog) : '');
      };
      // Short, because the runner prints only the first 160 characters.
      t.check('a report sent with no connection says it is waiting for the connection, and nothing says it was filed',
        !!leftHeld && leftHeld.heard === 'unavailable' && waitingSaid(leftHeld) && waitingHeard(leftHeld) &&
          leftHeld.dialog === '' && !leftHeld.stored,
        !leftHeld ? 'never sent' : 'SDK offline: ' + leftHeld.heard + '; ' + briefly(leftHeld) + '; stored: ' + leftHeld.stored +
          (waitingHeard(leftHeld) ? '' : '; the status line says ' + JSON.stringify(leftHeld.status.slice(0, 30))));
      t.check('and kept open until the connection is back, it is filed, the notice goes, and the block is offered',
        !!keptHeld && keptHeld.heard === 'unavailable' && !keptHeld.stored && !!filedShown &&
          filedShown.toasts.length === 1 && filedShown.toasts[0] === 'success: Thanks — the report has been filed.' &&
          filedShown.notes.length === 0 && filedShown.dialog === 'Block ' + reportedWho.name + '?' &&
          !!filedDoc && filedDoc.reason === 'harassment' && filedDoc.details === REPORTED,
        (keptHeld ? 'held: ' + !keptHeld.stored : 'never sent') + '; then ' + briefly(filedShown) +
          '; stored: ' + (filedDoc ? filedDoc.reason + ' ' + JSON.stringify(filedDoc.details) : 'nothing'));
      t.check('leaving with a report still on its way asks first, and leaving once it is filed does not',
        JSON.stringify(askedHeld) === '["beforeunload"]' && JSON.stringify(askedFiled) === '[]',
        JSON.stringify({ oneHeld: askedHeld, nonePending: askedFiled }));
      // Only what a press finds instead of the element, if anything does.
      const underPress = function (found) {
        if (!found) return 'not measured';
        const keys = Object.keys(found);
        const off = keys.filter(function (key) { return found[key] !== 'itself'; });
        return off.length ? off.map(function (key) { return key + ' -> ' + found[key]; }).join(', ') : 'all ' + keys.length + ' take it';
      };
      const scrolled = function (at) {
        return !at ? 'not measured' : (at.scrolls ? 'scrolls, ' : 'fits, ') + (at.atNewest ? 'at newest' : 'not at newest') +
          (at.newestInSight ? ', newest in sight, ' : ', newest out of sight, ') + at.height + 'px';
      };
      t.check('with a report held, the composer takes a press: the box gets focus and what is typed, and Send the click',
        !!composerHeld && allPressable(composerHeld.at, 2) && !!composerHeld.typed &&
          composerHeld.typed.focus === 'textarea#chat-input' && composerHeld.typed.box === 'Still here.' &&
          composerHeld.send === 'takes the click',
        !composerHeld ? 'never measured' : underPress(composerHeld.at) + '; focus ' + (composerHeld.typed && composerHeld.typed.focus) +
          ', box ' + JSON.stringify(composerHeld.typed && composerHeld.typed.box) + '; Send: ' + composerHeld.send);
      t.check('and so does each button of the conversation\'s menu, a sheet along the bottom of the phone',
        allPressable(menuHeld, 5), underPress(menuHeld));
      t.check('and at 800x1000, where the toast host sits top right, so does each control of the conversation',
        allPressable(wideHeld, 4), underPress(wideHeld));
      t.check('and on a phone 320px wide with its browser bars, the notice sits above the composer and leaves it usable: with a draft of five lines the text box takes a press and what is typed, and Send is where it is drawn',
        !!shortHeld && shortHeld.above && shortHeld.inSight > 0 && allPressable(shortHeld.at, 2) &&
          shortHeld.typed.focus === 'textarea#chat-input' && shortHeld.typed.took,
        !shortHeld ? 'never measured' : (shortHeld.above ? 'above the composer, ' : 'not above the composer, ') +
          shortHeld.inSight + 'px of it in sight; ' + underPress(shortHeld.at) + '; focus ' + shortHeld.typed.focus +
          (shortHeld.typed.took ? ', typing landed' : ', typing lost'));
      t.check('and Back finds the notice at the top of the list, in sight, with the list and the tab bar pressable',
        !!listHeld && listHeld.in === '#list-pane' && listHeld.first && listHeld.inSight && allPressable(listHeld.at, 5),
        !listHeld ? 'never measured' : 'in ' + listHeld.in + (listHeld.first ? ', first' : ', not first') +
          (listHeld.inSight ? ', in sight; ' : ', out of sight; ') + underPress(listHeld.at));
      t.check('and shown again with the list in place of the conversation, the notice is said in a status line a screen reader can reach',
        !!listSaid && listSaid.shown && listSaid.rendered &&
          listSaid.text.indexOf('Your report about ' + reportedWho.name + ' is waiting for the connection') !== -1 &&
          listSaid.tree.indexOf('waiting for the connection') !== -1,
        !listSaid ? 'never measured' : (listSaid.shown ? 'shown again in the list; ' : 'not shown again in the list; ') +
          'status line ' + (listSaid.rendered ? 'rendered' : 'not rendered') + ', saying ' + JSON.stringify(listSaid.text.slice(0, 40)) +
          '; in the tree ' + JSON.stringify(listSaid.tree.slice(0, 30)));
      t.check('and the conversation, at its newest message when the report was sent, is kept there as the notice takes room',
        !!logBefore && logBefore.scrolls && logBefore.atNewest && !!logHeld && logHeld.atNewest && logHeld.newestInSight,
        'before: ' + scrolled(logBefore) + '; held: ' + scrolled(logHeld));
      t.check('and the reporting session logs nothing else', reporting.errors.length === 0,
        reporting.errors.slice(0, 3).join(' | ') || 'nothing');

      /* ---- a held report about a name written right to left ---- */

      // The notice a held report shows quotes the name of the person it is
      // about in a sentence of the page's English, and nothing set the name
      // apart: "נועה ל." was drawn with its period first, at its right, where
      // its reader starts. The first candidate's public name is made that, and
      // the reporter, whose report about them is filed above, reports them
      // again with the browser offline, in a session of its own. The notice
      // has to read the name as written, in its place
      // (harness.quotedAsWritten), and so, once the connection is back, do the
      // toast that says the report is already filed and the offer to block
      // that follows it. The name is put back after.
      const RTL_NAME = 'נועה ל.';
      const NAME_ONLY = '?updateMask.fieldPaths=displayName';
      const heldRtl = { shown: [] };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + reportedWho.uid + NAME_ONLY,
        { fields: encodeFields({ displayName: RTL_NAME }) });
      const rtlHeld = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const hpage = rtlHeld.page;
      try {
        await hpage.goto(base + '/auth.html?next=' + encodeURIComponent('/matches.html?m=' + reportPair), { waitUntil: 'domcontentloaded' });
        await hpage.waitForSelector('#auth-form');
        await hpage.fill('#input-email', reporterEmail);
        await hpage.fill('#input-password', password);
        await hpage.click('#submit-btn');
        await hpage.waitForURL(h.pageUrl('matches'));
        await hpage.waitForFunction(function (want) {
          const name = document.getElementById('chat-peer-name');
          return !!name && name.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) === 0;
        }, RTL_NAME, { timeout: 15000 });
        rtlHeld.expectNetworkErrors(true);
        rtlHeld.expectConsoleError(/Could not reach Cloud Firestore backend/);
        await rtlHeld.context.setOffline(true);
        // Until the SDK has heard it too: a read of a document nothing on the
        // page holds then fails.
        await hpage.evaluate(function () {
          return window.ZC.firebase.db.collection('discovery').doc('e2e-held-by-nobody').get()
            .then(function () {}, function () {});
        });
        await hpage.click('#chat-menu');
        await h.clickModalAction(hpage, 'Report');
        await hpage.waitForSelector('.modal-backdrop select.select');
        await hpage.selectOption('.modal-backdrop select.select', 'harassment');
        await h.clickModalAction(hpage, 'Send report');
        await hpage.waitForSelector('#held-notes .notice', { timeout: 5000 });
        heldRtl.shown.push({ label: 'notice', drawn: await h.quotedAsWritten(hpage, '#held-notes .notice', RTL_NAME) });
        await rtlHeld.context.setOffline(false);
        const toasted = await hpage.waitForFunction(function () {
          return Array.prototype.some.call(document.querySelectorAll('.toast-host .toast'), function (node) {
            if (node.textContent.indexOf('already reported') === -1) return false;
            node.dataset.zcSaid = 'filed';
            return true;
          });
        }, null, { timeout: 15000 }).then(function () { return true; }, function () { return false; });
        heldRtl.shown.push({ label: 'toast', drawn: toasted ? await h.quotedAsWritten(hpage, '.toast-host .toast[data-zc-said="filed"]', RTL_NAME) : null });
        await hpage.waitForSelector('.modal-backdrop .modal-title', { timeout: 15000 });
        heldRtl.shown.push({ label: 'offer', drawn: await h.quotedAsWritten(hpage, '.modal-backdrop .modal-title', RTL_NAME) });
        await h.clickModalAction(hpage, 'Cancel');
        await hpage.waitForSelector('.modal-backdrop', { state: 'detached' });
        rtlHeld.expectConsoleError(null);
        rtlHeld.expectNetworkErrors(false);
      } catch (err) {
        // The check below says so, rather than the spec stopping here.
        heldRtl.error = String(err && err.message || err).split('\n')[0];
      } finally {
        await rtlHeld.context.setOffline(false);
        // Off this spec's server before it stops: see the end of the spec.
        await hpage.goto('about:blank').catch(function () {});
        await rtlHeld.context.close();
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + reportedWho.uid + NAME_ONLY,
          { fields: encodeFields({ displayName: reportedWho.name }) });
      }
      const heldTold = heldRtl.shown.map(function (one) {
        if (!one.drawn) return one.label + ' not drawn';
        return one.label + (one.drawn.ok ? ' ' : ' NOT ') + JSON.stringify(one.drawn.read) +
          (one.drawn.ok ? '' : ' in ' + JSON.stringify(one.drawn.lines.join(' / ')));
      });
      t.check('a report held for the connection names a right-to-left name as written in its notice, and so do the toast and the offer once it settles',
        !heldRtl.error && heldRtl.shown.length === 3 && heldRtl.shown.every(function (one) { return !!one.drawn && one.drawn.ok; }) &&
          rtlHeld.errors.length === 0,
        (heldRtl.error ? heldRtl.error + '; ' : '') + (rtlHeld.errors.length ? rtlHeld.errors[0] + '; ' : '') +
          'read from the right: ' + heldTold.join(', '));

      /* ---- the finding ---- */

      // Run after everything that reads this account's document, because it
      // deliberately leaves it missing.
      //
      // updateUser's transaction is written to cope with a users document that
      // is not there — `snap.exists ? snap.data() : missingUserBase(uid)`, the
      // uid and the signed-in account's email and name — and then
      // normalizeUser fills the gaps, including `lastActiveAt: null`. When this
      // spec was written, firestore.rules accepted that key only as a string,
      // so the write was refused and the branch could never do what it was
      // written to do: flipping that one field to a string was the whole
      // difference between 403 and 200, replayed by hand against the same
      // ruleset. `userDocOk` accepts null there now, as it does for
      // `planSince`, and rules-tests/specs/01-users.rules.js pins both sides of
      // it — null stored, a number still refused. What this probe adds is the
      // upsert branch itself, through the shipped store, in a browser.
      //
      // It was not a hypothetical. It was what made signing up log a 403
      // roughly every other run: auth.js adopted a new account twice at once —
      // from onAuthStateChanged and from the sign-up call — and the second
      // adopt saw the first one's document in the SDK's local cache, so it
      // took loadOrCreateDoc's *update* branch. A transaction reads the
      // server, where the create was still in flight, so it landed in exactly
      // the branch below, was denied, and auth.js fell back to an in-memory
      // copy — losing the display name until the next page load. Adoption is
      // queued per uid now, so the second adopt sees the first one's write
      // instead. Deleting the document first is the same state, on purpose,
      // every time.
      // Whether the race bit this run is worth saying, and taking those lines
      // out first keeps the detail below about the probe alone.
      // Two writers fighting over users/{uid} show up as 403 (the rules
      // refusing the racing write) or 409 ABORTED (a transaction losing its
      // base version). Read this as a GUARD, not as the proof that adoption is
      // serialised: reverting the serialisation leaves it green on a single
      // cold run, because the two adoptions then interleave in the order that
      // loses the name quietly rather than the order that collides loudly.
      // Eight sign-ups on the unserialised code produced one 409; one sign-up
      // produced none. The check above — the stored name — is the
      // deterministic detector, and it fails 3 runs out of 3. This one catches
      // the loud form if it ever comes back.
      //
      // 400 used to be thrown away here, written off as setLastActive touching
      // users/{uid} on every sign-up and out of scope. Both halves were wrong,
      // so it is asserted now instead of excused. A 400 on documents:commit is
      // FAILED_PRECONDITION — a transaction committing against a version that
      // moved under it — and documents:commit is the only write RPC the SDK
      // sends outside its WebChannel stream, so a plain update() cannot produce
      // one at all. setLastActive is a plain update(), and on four instrumented
      // sign-ups out of four it landed 200 against a document that was already
      // there. What did produce it was the *like*: persistSwipe started
      // bumpUsage's usage transaction and persistLearning's whole-document
      // updateUser transaction on the same users/{uid} in one tick, and
      // whichever committed second lost. The learning save waits for the bump
      // now instead of racing it, and it is a field write rather than a second
      // transaction, so nothing of this page's own is ever in flight against
      // users/{uid} while the counter commits. A 400 here again means
      // something has started racing itself once more.
      const raced = drain(ctx.session.errors, 'documents:commit', 403)
        .concat(drain(ctx.session.errors, 'documents:commit', 409));
      const stale = drain(ctx.session.errors, 'documents:commit', 400);
      t.check('signing up does not race its own account document',
        raced.length === 0,
        raced.length ? raced.length + ' rejected commit(s): ' + raced[0] : 'no rejected commits');
      t.check('and nothing up to here lost a transaction to a write of its own',
        stale.length === 0,
        stale.length ? stale.length + ' stale commit(s): ' + stale[0] : 'no rejected commits');

      // Settings deletes an account's data before its sign-in, and says so when
      // only the first half lands, so a profile editor left open in another tab
      // can still save into a users/{uid} that is gone, and updateUser builds it
      // again from the patch. The editor sent only the fields that differed
      // from what it had loaded, but profileComplete: true every time, so the
      // document came back complete with no birthdate and no age, discovery
      // published it with age null, and requireProfile, which reads nothing
      // but that flag, would let it into the deck: a profile this editor's own
      // validate() refuses. Here the document is removed behind the editor,
      // which is that state without the rest of the deletion. Before the probe
      // below, which needs the document gone again.
      await page.goto(base + '/profile.html', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#profile-main:not(.hidden)');
      const birthdateShown = await page.inputValue('#input-birthdate');
      await emulator(FIRESTORE, 'DELETE', DOCS + '/users/' + uid);
      const orphanBio = 'Saved from an editor opened before its document went.';
      await page.fill('#input-bio', orphanBio);
      await page.click('#save-btn');
      // Bounded, so a save that never lands is reported by the check below.
      await page.waitForFunction(function () {
        return !document.getElementById('save-btn').hasAttribute('aria-busy') &&
          /^Saved/.test(document.getElementById('save-status').textContent.trim());
      }, null, { timeout: 15000 }).catch(function () {});
      const reborn = await awaitDoc('users/' + uid, function (doc) {
        return !!doc.profile && doc.profile.bio === orphanBio;
      });
      const rebornPublic = await awaitDoc('discovery/' + uid, function (doc) {
        return !!doc.profile && doc.profile.bio === orphanBio;
      });
      const claimed = function (doc) {
        return !doc ? null : { complete: doc.profileComplete, birthdate: (doc.profile || {}).birthdate, age: (doc.profile || {}).age };
      };
      t.check('a profile save into a users/{uid} removed behind the editor claims a complete profile only with its birthdate',
        birthdateShown !== '' && !!reborn && reborn.profile.bio === orphanBio && !!rebornPublic &&
          (reborn.profileComplete !== true ||
            (reborn.profile.birthdate === birthdateShown && typeof reborn.profile.age === 'number' && reborn.profile.age >= 18)) &&
          (rebornPublic.profileComplete !== true || rebornPublic.profile.age === reborn.profile.age),
        JSON.stringify({ users: claimed(reborn), discovery: claimed(rebornPublic), shown: birthdateShown }));

      await emulator(FIRESTORE, 'DELETE', DOCS + '/users/' + uid);
      const recreate = await page.evaluate(function (id) {
        return window.ZC.store.updateUser(id, { displayName: 'Recreated by updateUser' })
          .then(function () { return { ok: true, message: '' }; }, function (err) {
            return { ok: false, message: String((err && (err.code || err.message)) || err) };
          });
      }, uid);
      t.check('updateUser can create the user document it was asked to update',
        recreate.ok === true,
        recreate.message + ' · sign-up hit the same denial ' + raced.length + ' time(s) this run');

      // Nothing is drained after the probe. A drain of every 403 on
      // documents:commit used to sit here, from when the rules refused this
      // write, so that the probe's 403 would not be reported a second time by
      // the runner's closing check. The rules accept the probe now, and that
      // drain was measured removing nothing; the only 403 it could still have
      // taken out was one from something else, which is what the closing check
      // is for. If the probe is ever refused again, the check above and the
      // closing check both say so — measured, with the rule put back to strings
      // only. So everything logged after the probe reaches the closing check, a
      // 400 included. The drains above take out only commits refused before it —
      // 403, 409 and 400 — and their own checks require there to be none: nothing
      // in this spec may lose a transaction to a write the same page made.

      /* ---- a save from another device, after the account was deleted ---- */

      // The rebuild above is for an account that is still signed in. Settings
      // deletes an account's data and then its sign-in, and a second device
      // signed in to it keeps its session: the ID token stays good for up to
      // an hour. A page left open there saved through updateUser, which found
      // users/{uid} gone and built it again, with discovery/{uid}, for a uid
      // nobody can sign in as any more. Measured against the emulators before
      // the store asked first: notifications switched off in that Settings
      // after the deletion stored both documents again, email and name
      // included, while the page said "In-app notifications off." and stayed
      // signed in. Two sessions of their own stand for the two devices, with
      // an account of its own, so nothing else in this spec rests on it.
      const goneEmail = 'e2e-gone-' + Date.now() + '@example.com';
      const goneMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: goneEmail, password: password, returnSecureToken: true });
      const goneWho = { uid: goneMade.body && goneMade.body.localId, name: 'Gale Elsewhere', age: 30, gender: 'woman' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + goneWho.uid, { fields: encodeFields(discoveryDoc(goneWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + goneWho.uid,
        { fields: encodeFields(Object.assign(userDoc(goneWho), { email: goneEmail })) });
      const deleting = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const leftOpen = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      try {
        // Signed in through the form, which goes on to the Settings it was asked for.
        const toSettings = async function (device) {
          await device.page.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
          await device.page.waitForSelector('#auth-form');
          await device.page.fill('#input-email', goneEmail);
          await device.page.fill('#input-password', password);
          await device.page.click('#submit-btn');
          await device.page.waitForURL(h.pageUrl('settings'));
          await settingsReady(device.page);
        };
        await toSettings(leftOpen);
        await toSettings(deleting);
        await deleting.page.fill('#delete-confirm', 'DELETE');
        await deleting.page.click('#delete-account');
        await deleting.page.waitForURL(h.pageUrl('index'), { timeout: 20000 });
        const listed = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:query', {});
        const deleted = {
          users: !!(await readDoc('users/' + goneWho.uid)),
          discovery: !!(await readDoc('discovery/' + goneWho.uid)),
          accounts: ((listed.body && listed.body.userInfo) || []).filter(function (account) {
            return account.email === goneEmail;
          }).length
        };
        // The refused save is reported the way any failed save is, and
        // Settings logs it as an error: tolerated by its words alone, and only
        // until the page has gone.
        leftOpen.expectConsoleError(/This account no longer exists/);
        await leftOpen.page.click('label.switch:has(#switch-notifications)');
        await leftOpen.page.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
        const leftTo = leftOpen.page.url();
        const leftAs = await leftOpen.page.evaluate(function () {
          return window.ZC.auth.ready.then(function () {
            const fb = window.ZC.firebase && window.ZC.firebase.auth;
            return { signedIn: !!window.ZC.auth.current, firebase: !!(fb && fb.currentUser) };
          });
        });
        leftOpen.expectConsoleError(null);
        const after = {
          users: !!(await readDoc('users/' + goneWho.uid)),
          discovery: !!(await readDoc('discovery/' + goneWho.uid))
        };
        t.check('a save from Settings left open on one device does not write back an account deleted on another',
          !deleted.users && !deleted.discovery && deleted.accounts === 0 && !after.users && !after.discovery,
          JSON.stringify({ deleted: deleted, after: after }));
        t.check('and that page goes to the sign-in page, signed out',
          h.pageUrl('auth').test(leftTo) && h.pageUrl('settings').test(new URL(leftTo).searchParams.get('next') || '') &&
            !leftAs.signedIn && !leftAs.firebase,
          JSON.stringify({ at: leftTo.replace(base, ''), as: leftAs }));
        // Asking is one Auth lookup, which Firebase refuses for the deleted
        // account, and the browser logs the refusal as a failed resource.
        const lookups = drain(leftOpen.errors, 'accounts:lookup', 400);
        t.check('and the two devices log nothing else',
          lookups.length === 1 && leftOpen.errors.length === 0 && deleting.errors.length === 0,
          lookups.length + ' refused lookup(s) set aside; ' +
            (leftOpen.errors.concat(deleting.errors).slice(0, 3).join(' | ') || 'nothing else'));
      } finally {
        await leftOpen.context.close();
        await deleting.context.close();
      }

      /* ---- a swipe from a deck left open on another device, after the account was deleted ---- */

      // The same holds for a swipe, which the rules let the account create
      // from itself. Measured against the emulators before the store asked
      // first: a Like pressed on a deck left open on the other device after
      // the deletion stored swipes/{uid}_{them}, with neither users/{uid} nor
      // discovery/{uid} beside it, a like aimed at somebody from a uid nobody
      // can sign in as any more; a Pass and a Super like were stored the same
      // way, and the deck stayed signed in and logged nothing. A like comes
      // after the deck's budget check, which reads users/{uid}, and a pass
      // after the read the deck now makes before it, so each is run: three
      // sessions of their own stand for three devices, the deck open on two
      // of them, with an account of its own.
      const deckEmail = 'e2e-gone-deck-' + Date.now() + '@example.com';
      const deckMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: deckEmail, password: password, returnSecureToken: true });
      const deckWho = { uid: deckMade.body && deckMade.body.localId, name: 'Dale Elsewhere', age: 30, gender: 'woman' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + deckWho.uid, { fields: encodeFields(discoveryDoc(deckWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + deckWho.uid,
        { fields: encodeFields(Object.assign(userDoc(deckWho), { email: deckEmail })) });
      const device = function () {
        return h.openSession(ctx.session.context.browser(), ctx.viewport,
          { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      };
      const remover = await device();
      const liker = await device();
      const passer = await device();
      try {
        // Signed in through the form, which goes on to the page it was asked for.
        const signInTo = async function (session, name) {
          await session.page.goto(base + '/auth.html?next=' + encodeURIComponent('/' + name + '.html'), { waitUntil: 'domcontentloaded' });
          await session.page.waitForSelector('#auth-form');
          await session.page.fill('#input-email', deckEmail);
          await session.page.fill('#input-password', password);
          await session.page.click('#submit-btn');
          await session.page.waitForURL(h.pageUrl(name));
        };
        // Whose card is on top once the deck's buttons are live.
        const topOf = async function (session) {
          await session.page.waitForFunction(function () {
            return ['btn-like', 'btn-pass'].every(function (id) { return !document.getElementById(id).disabled; });
          });
          return session.page.evaluate(function () {
            const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
            return card ? card.dataset.uid : '';
          });
        };
        await signInTo(liker, 'dashboard');
        const likedOn = await topOf(liker);
        await signInTo(passer, 'dashboard');
        // A pass while the account is there, stored as ever, so the pass
        // below is made on a card of its own. Its learning saved too, the
        // last of its bookkeeping, so none of it is in flight when the
        // account goes.
        const livePassOn = await topOf(passer);
        await passer.page.click('#btn-pass');
        const livePass = await awaitDoc('swipes/' + deckWho.uid + '_' + livePassOn);
        await awaitDoc('users/' + deckWho.uid, function (doc) { return !!doc.learning && doc.learning.passCount === 1; });
        const passedOn = await topOf(passer);
        await signInTo(remover, 'settings');
        await settingsReady(remover.page);
        await remover.page.fill('#delete-confirm', 'DELETE');
        await remover.page.click('#delete-account');
        await remover.page.waitForURL(h.pageUrl('index'), { timeout: 20000 });
        const listed = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:query', {});
        const deleted = {
          users: !!(await readDoc('users/' + deckWho.uid)),
          discovery: !!(await readDoc('discovery/' + deckWho.uid)),
          accounts: ((listed.body && listed.body.userInfo) || []).filter(function (account) {
            return account.email === deckEmail;
          }).length
        };
        await liker.page.click('#btn-like');
        await passer.page.click('#btn-pass');
        // Bounded: a deck that stays signed in never goes, and its swipe has
        // long been stored by then.
        await liker.page.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
        await passer.page.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
        const deckLeft = async function (session) {
          const at = session.page.url();
          const as = await session.page.evaluate(function () {
            return window.ZC.auth.ready.then(function () {
              const fb = window.ZC.firebase && window.ZC.firebase.auth;
              return { signedIn: !!window.ZC.auth.current, firebase: !!(fb && fb.currentUser) };
            });
          });
          return { at: at.replace(base, ''), next: new URL(at).searchParams.get('next') || '', as: as };
        };
        const likerLeft = await deckLeft(liker);
        const passerLeft = await deckLeft(passer);
        // Each press's swipe, read by the id it would be stored under, which
        // names the pair (swipeId in data-store.js), so that one stored is
        // found however many swipes the collection holds: a listing of it
        // comes a page at a time. The emulator answers 404 for one that is
        // not there.
        const swipeOn = function (uid) {
          return emulator(FIRESTORE, 'GET', DOCS + '/swipes/' + deckWho.uid + '_' + uid);
        };
        const likeRead = await swipeOn(likedOn);
        const passRead = await swipeOn(passedOn);
        // What a read found: nothing, the swipe's action, or another answer.
        const found = function (read) {
          if (read.status === 404) return 'nothing';
          return read.status === 200 && read.body ? decodeFields(read.body.fields).action : 'status ' + read.status;
        };
        const gone = !deleted.users && !deleted.discovery && deleted.accounts === 0;
        t.check('a Like on a deck left open on one device stores no swipe for an account deleted on another',
          gone && likedOn !== '' && likeRead.status === 404,
          JSON.stringify({ deleted: deleted, likedOn: likedOn, stored: found(likeRead) }));
        t.check('nor does a Pass on a deck left open on a third, where one made before the deletion was stored',
          gone && !!livePass && livePass.action === 'pass' && passedOn !== '' && passedOn !== livePassOn &&
            passRead.status === 404,
          JSON.stringify({ before: livePass && livePass.action, passedOn: passedOn, stored: found(passRead) }));
        t.check('and both decks go to the sign-in page, signed out',
          [likerLeft, passerLeft].every(function (left) {
            return h.pageUrl('auth').test(left.at) && h.pageUrl('dashboard').test(left.next) &&
              !left.as.signedIn && !left.as.firebase;
          }),
          JSON.stringify({ like: likerLeft, pass: passerLeft }));
        // Asking is one Auth lookup on each deck, which Firebase refuses for
        // the deleted account, and the browser logs the refusal as a failed
        // resource. The deck puts the card back and says the swipe did not
        // save as it goes, and logs that as a warning.
        const likerLookups = drain(liker.errors, 'accounts:lookup', 400);
        const passerLookups = drain(passer.errors, 'accounts:lookup', 400);
        t.check('and the three devices log nothing else',
          likerLookups.length === 1 && passerLookups.length === 1 &&
            liker.errors.length === 0 && passer.errors.length === 0 && remover.errors.length === 0,
          likerLookups.length + ' and ' + passerLookups.length + ' refused lookup(s) set aside; ' +
            (liker.errors.concat(passer.errors, remover.errors).slice(0, 3).join(' | ') || 'nothing else'));
      } finally {
        await passer.context.close();
        await liker.context.close();
        await remover.context.close();
      }

      /* ---- the save that finishes a profile, before the sign-in goes ---- */

      // Settings deletes an account's data and then its sign-in, which waits
      // on a password prompt when the session is old, and Firebase answers
      // that the account is live until it goes. A device part-way through
      // onboarding that presses Start matching in that gap builds the two
      // documents again, and updateUser builds them incomplete, which no deck
      // deals, so the deck sends the page back to onboarding. The SDK runs
      // the save again when its commit is lost, and when the commit had
      // landed and only its answer was lost, the second attempt found those
      // incomplete documents, asked again, was told live, and finished them.
      // Measured here before updateUser kept the flag across attempts: the
      // page sent a second commit and went on to the deck, both documents
      // said profileComplete true, and another account's deck dealt the
      // account. One device runs the shipped purge and keeps its sign-in,
      // which is that gap; the other presses Start matching once, its first
      // documents:commit let through to the emulator and then cut off as a
      // dropped connection, so the commit lands and its answer does not. Then
      // a finished account's deck is dealt. Sessions of their own, with
      // accounts of their own.
      const gapSignUp = async function (email) {
        const made = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
          { email: email, password: password, returnSecureToken: true });
        return made.body && made.body.localId;
      };
      const gapEmail = 'e2e-gap-' + Date.now() + '@example.com';
      const gapUid = await gapSignUp(gapEmail);
      const gapViewerEmail = 'e2e-gap-viewer-' + Date.now() + '@example.com';
      const gapViewer = { uid: await gapSignUp(gapViewerEmail), name: 'Vera Viewer', age: 34, gender: 'man' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + gapViewer.uid, { fields: encodeFields(discoveryDoc(gapViewer)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + gapViewer.uid,
        { fields: encodeFields(Object.assign(userDoc(gapViewer), { email: gapViewerEmail })) });
      const onboarding = await device();
      const purging = await device();
      const viewing = await device();
      try {
        const signInAs = async function (session, email, next) {
          await session.page.goto(base + '/auth.html' + (next ? '?next=' + encodeURIComponent(next) : ''), { waitUntil: 'domcontentloaded' });
          await session.page.waitForSelector('#auth-form');
          await session.page.fill('#input-email', email);
          await session.page.fill('#input-password', password);
          await session.page.click('#submit-btn');
        };
        // Signing in creates users/{uid}, not complete, and opens onboarding.
        await signInAs(onboarding, gapEmail);
        await onboarding.page.waitForURL(h.pageUrl('profile'));
        await onboarding.page.waitForSelector('#profile-main:not(.hidden)');
        await onboarding.page.fill('#input-name', 'Bea Elsewhere');
        await onboarding.page.fill('#input-birthdate', '1995-02-19');
        await onboarding.page.selectOption('#input-gender', 'woman');
        await onboarding.page.fill('#input-bio', 'Finished on the other device.');
        await signInAs(purging, gapEmail);
        await purging.page.waitForURL(h.pageUrl('profile'));
        const purged = await purging.page.evaluate(function () {
          return window.ZC.auth.ready.then(function () {
            return window.ZC.store.deleteAccountData(window.ZC.auth.current.uid);
          }).then(function (done) { return done; }, function (err) { return String(err && (err.code || err.message)); });
        });
        const purgedLeft = { users: !!(await readDoc('users/' + gapUid)), discovery: !!(await readDoc('discovery/' + gapUid)) };
        const commits = [];
        const answerLost = async function (route) {
          if (commits.length) {
            commits.push('sent');
            return route.fallback();
          }
          const answer = await route.fetch();
          commits.push('applied ' + answer.status() + ', answer lost');
          return route.abort('internetdisconnected');
        };
        onboarding.expectConsoleError(/net::ERR_INTERNET_DISCONNECTED/);
        await onboarding.page.route(COMMIT, answerLost);
        let toDeck = false;
        try {
          const leaving = onboarding.page.waitForURL(h.pageUrl('dashboard'))
            .then(function () { return true; }, function () { return false; });
          await onboarding.page.click('#start-btn');
          // The page leaves for the deck once the save has settled.
          toDeck = await leaving;
        } finally {
          await onboarding.page.unroute(COMMIT, answerLost);
          onboarding.expectConsoleError(null);
        }
        // The deck sends a profile that is not complete back to onboarding,
        // and keeps one that is.
        const sentBack = toDeck && await onboarding.page.waitForURL(h.pageUrl('profile'))
          .then(function () { return true; }, function () { return false; });
        if (sentBack) await onboarding.page.waitForSelector('#profile-main:not(.hidden)');
        const gapAt = onboarding.page.url().replace(base, '');
        const gapLeft = { users: await readDoc('users/' + gapUid), discovery: await readDoc('discovery/' + gapUid) };
        await signInAs(viewing, gapViewerEmail, '/dashboard.html');
        await viewing.page.waitForURL(h.pageUrl('dashboard'));
        const gapDealt = await viewing.page.evaluate(function (uid) {
          return window.ZC.auth.ready.then(function () {
            return window.ZC.store.listCandidates(window.ZC.auth.current.uid, { limit: 60 });
          }).then(function (deck) {
            return deck.some(function (card) { return card.uid === uid; });
          }, function (err) { return String(err && (err.code || err.message)); });
        }, gapUid);
        const completeOf = function (doc) { return doc ? doc.profileComplete : 'none'; };
        const logged = onboarding.errors.concat(purging.errors, viewing.errors);
        t.check('one Start matching press between a deletion and its sign-in going, its commit landing with the answer lost, puts the account in no deck: the page is sent back to onboarding, both documents incomplete',
          purged === true && !purgedLeft.users && !purgedLeft.discovery &&
            commits.length === 2 && /^applied 200,/.test(commits[0]) && toDeck && sentBack &&
            !!gapLeft.users && gapLeft.users.profileComplete === false &&
            !!gapLeft.users.profile && gapLeft.users.profile.bio === 'Finished on the other device.' &&
            !!gapLeft.discovery && gapLeft.discovery.profileComplete === false && gapDealt === false &&
            logged.length === 0,
          'commits ' + JSON.stringify(commits) + '; at ' + gapAt + '; complete: users ' + completeOf(gapLeft.users) +
            ', discovery ' + completeOf(gapLeft.discovery) + '; dealt ' + gapDealt + '; purged ' + JSON.stringify(purged) +
            ', left ' + JSON.stringify(purgedLeft) + '; logged ' + (logged.slice(0, 2).join(' | ') || 'nothing'));
      } finally {
        await viewing.context.close();
        await purging.context.close();
        await onboarding.context.close();
      }

      /* ---- deleting the account with no connection ---- */

      // The purge is a walk of queries, each one's documents deleted before the
      // next is asked, and with no connection a query does not fail: it answers
      // from the page's cache. Measured against the emulators before the store
      // refused those answers, with Settings open and the connection gone: the
      // purge found no reports, no swipes and no likes, and of the matches only
      // the one the nav badge listens to, with none of its messages. Nothing
      // it deleted reached the server before the connection came back, the
      // button saying "Deleting…" all that time; then its deletes committed,
      // Auth deleted the account, and Settings said "Your account and its data
      // have been deleted." over the account's own swipe, the like aimed at it,
      // its filed report and the conversation's message, stranded under a
      // match that was gone. A session of its own, with an
      // account of its own that has something in each of those places, and the
      // first candidate as the other half of them.
      const offlineEmail = 'e2e-offline-' + Date.now() + '@example.com';
      const offlineMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: offlineEmail, password: password, returnSecureToken: true });
      const offlineWho = { uid: offlineMade.body && offlineMade.body.localId, name: 'Nell Offline', age: 31, gender: 'woman' };
      const otherHalf = CANDIDATES[0];
      const offlinePair = [offlineWho.uid, otherHalf.uid].sort().join('_');
      const offlineAt = new Date().toISOString();
      const owed = {};
      owed[offlineWho.uid] = 1;
      owed[otherHalf.uid] = 0;
      const footprint = {
        users: ['users/' + offlineWho.uid, Object.assign(userDoc(offlineWho), { email: offlineEmail })],
        discovery: ['discovery/' + offlineWho.uid, discoveryDoc(offlineWho)],
        swipe: ['swipes/' + offlineWho.uid + '_' + otherHalf.uid,
          { id: offlineWho.uid + '_' + otherHalf.uid, from: offlineWho.uid, to: otherHalf.uid, action: 'like', createdAt: offlineAt }],
        likeAtIt: ['swipes/' + otherHalf.uid + '_' + offlineWho.uid,
          { id: otherHalf.uid + '_' + offlineWho.uid, from: otherHalf.uid, to: offlineWho.uid, action: 'like', createdAt: offlineAt }],
        report: ['reports/' + offlineWho.uid + '_' + otherHalf.uid,
          { id: offlineWho.uid + '_' + otherHalf.uid, from: offlineWho.uid, about: otherHalf.uid, reason: 'spam', details: '', createdAt: offlineAt }],
        match: ['matches/' + offlinePair,
          { id: offlinePair, users: [offlineWho.uid, otherHalf.uid].sort(), createdAt: offlineAt,
            lastMessage: 'Coffee on Sunday?', lastMessageAt: offlineAt, unread: owed }],
        message: ['matches/' + offlinePair + '/messages/m1',
          { id: 'm1', from: otherHalf.uid, text: 'Coffee on Sunday?', createdAt: offlineAt }]
      };
      for (const what of Object.keys(footprint)) {
        await emulator(FIRESTORE, 'PATCH', DOCS + '/' + footprint[what][0], { fields: encodeFields(footprint[what][1]) });
      }
      // What of the account is stored, its sign-in included.
      const stillThere = async function () {
        const listed = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:query', {});
        const out = {
          signIn: ((listed.body && listed.body.userInfo) || []).some(function (account) { return account.localId === offlineWho.uid; })
        };
        for (const what of Object.keys(footprint)) out[what] = !!(await readDoc(footprint[what][0]));
        return out;
      };
      const kept = function (state) {
        return Object.keys(state).filter(function (what) { return state[what]; });
      };
      const whole = Object.keys(footprint).length + 1;
      const offline = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const op = offline.page;
      let offlineBefore = null;
      let offlineHeard = '';
      let offlineSaid = null;
      let offlineKept = null;
      let offlineFinal = null;
      let offlineRetried = false;
      try {
        await op.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await op.waitForSelector('#auth-form');
        await op.fill('#input-email', offlineEmail);
        await op.fill('#input-password', password);
        await op.click('#submit-btn');
        await op.waitForURL(h.pageUrl('settings'));
        await settingsReady(op);
        // The report listed and the match counted, both read from the server;
        // the badge's listener keeps that match in the page's cache.
        await op.waitForSelector('#reports-list li');
        await op.waitForFunction(function () {
          const count = document.querySelector('.nav-badge[data-badge="matches"]');
          return !!count && count.textContent.trim() === '1';
        });
        offlineBefore = await stillThere();
        offline.expectNetworkErrors(true);
        offline.expectConsoleError(/Could not reach Cloud Firestore backend/);
        try {
          await offline.context.setOffline(true);
          // Until the SDK has heard too: a read of a document nothing on the
          // page holds then fails, where before it went to the server.
          offlineHeard = await op.evaluate(function () {
            return window.ZC.firebase.db.collection('discovery').doc('e2e-held-by-nobody').get()
              .then(function () { return 'answered'; }, function (err) { return String(err && err.code); });
          });
          await op.fill('#delete-confirm', 'DELETE');
          await op.click('#delete-account');
          // Bounded: a purge that waits for the connection never says anything.
          await op.waitForFunction(function () {
            const error = document.getElementById('error-delete');
            return !!error && error.textContent.trim() !== '';
          }, null, { timeout: 10000 }).catch(function () {});
          offlineSaid = await op.evaluate(function () {
            const error = document.getElementById('error-delete');
            const button = document.getElementById('delete-account');
            return {
              error: error ? error.textContent.trim() : '',
              button: button ? button.textContent.trim() + (button.disabled ? ' (disabled)' : '') : '',
              toasts: Array.prototype.map.call(document.querySelectorAll('.toast-host .toast'), function (node) {
                return node.className.replace('toast toast-', '') + ': ' + node.textContent.trim();
              })
            };
          });
        } finally {
          await offline.context.setOffline(false);
        }
        // Back online, once the SDK has heard it too: a read from the server
        // answers. waitForPendingWrites then waits for the writes the page
        // holds at that moment, and no others. A purge held at the network, as
        // it was before the store refused the cache's answers, makes each
        // delete only once the one before it has landed, so what is read next
        // can still hold documents it had yet to delete. Its first held delete
        // was the match's, so the match is gone from what is read next
        // whatever came after it, and the check below sees that. The page
        // leaves for the landing page if a held purge goes on to delete the
        // sign-in, and nothing more can be asked of it then.
        await op.evaluate(async function (uid) {
          const db = window.ZC.firebase.db;
          for (let i = 0; i < 100; i += 1) {
            const answered = await db.collection('users').doc(uid).get({ source: 'server' })
              .then(function () { return true; }, function () { return false; });
            if (answered) break;
            await new Promise(function (resolve) { setTimeout(resolve, 200); });
          }
          await db.waitForPendingWrites();
        }, offlineWho.uid).catch(function () {});
        offline.expectConsoleError(null);
        offline.expectNetworkErrors(false);
        offlineKept = await stillThere();
        // Run again, as the message says, if it said so.
        if (!!offlineSaid && /^Deletion did not finish/.test(offlineSaid.error) && h.pageUrl('settings').test(op.url())) {
          offlineRetried = true;
          await op.fill('#delete-confirm', 'DELETE');
          await op.click('#delete-account');
        }
        await op.waitForURL(h.pageUrl('index'), { timeout: 20000 }).catch(function () {});
        offlineFinal = await stillThere();
      } finally {
        await offline.context.close();
      }
      t.check('deleting the account with no connection says the deletion did not finish, and leaves the button to run it again',
        offlineHeard === 'unavailable' && !!offlineSaid && /^Deletion did not finish/.test(offlineSaid.error) &&
          offlineSaid.button === 'Delete my account' &&
          offlineSaid.toasts.length === 1 && /^error: Deletion did not finish/.test(offlineSaid.toasts[0]),
        // Short, because the runner prints only the first 160 characters.
        'SDK offline: ' + offlineHeard + (!offlineSaid ? '' : '; said ' + JSON.stringify(offlineSaid.error.slice(0, 26)) +
          '; button ' + JSON.stringify(offlineSaid.button) + '; toasts ' +
          JSON.stringify(offlineSaid.toasts.map(function (toast) { return toast.slice(0, 32); }))));
      t.check('and nothing of the account is deleted behind that message, its sign-in included, even once the connection is back',
        !!offlineBefore && kept(offlineBefore).length === whole && !!offlineKept && kept(offlineKept).length === whole,
        'before: ' + (offlineBefore ? kept(offlineBefore).length : 0) + ' of ' + whole +
          '; after the connection came back, kept: ' + (offlineKept ? kept(offlineKept).join(' ') : 'nothing read'));
      t.check('and run again with the connection back, it deletes the sign-in and every document of the account',
        offlineRetried && h.pageUrl('index').test(op.url()) && !!offlineFinal && kept(offlineFinal).length === 0,
        (offlineRetried ? 'run again' : 'never run again: the page had left Settings') + '; at ' + op.url().replace(base, '') +
          '; left: ' + (offlineFinal ? kept(offlineFinal).join(' ') || 'nothing' : 'nothing read'));
      // The one error the page logs is the failure it reported, which names
      // the read the server did not answer; Settings logs every failed
      // deletion. Nothing else, offline or after.
      const deletionFailures = offline.errors.filter(function (line) {
        return line.indexOf('[zc] Account deletion failed') !== -1;
      });
      const offlineOthers = offline.errors.filter(function (line) {
        return line.indexOf('[zc] Account deletion failed') === -1;
      });
      t.check('and the session logs that failure once, as the server not being reached, and nothing else',
        deletionFailures.length === 1 && deletionFailures[0].indexOf('the server was not reached') !== -1 &&
          offlineOthers.length === 0,
        deletionFailures.length + ' failure(s) logged' + (deletionFailures.length
          ? ' (' + deletionFailures[0].slice(deletionFailures[0].indexOf('failed: ') + 8).split('\n')[0].slice(0, 70) + ')' : '') +
          '; other errors: ' + (offlineOthers.slice(0, 2).join(' | ') || 'none'));

      /* ---- a saved config Firebase refuses still has a way back ---- */

      // Settings checks that a pasted config has its four keys and no
      // placeholder in it, and can check no more: an apiKey with one character
      // wrong looks like any other. Saved, it reloads the app in firebase mode,
      // where every sign-in and sign-up is refused. "Reset to demo mode" lived
      // only on settings.html, which sends anyone signed out to the sign-in
      // page, and the sign-in page said "Something went wrong" and offered no
      // way back: the browser was stuck until its site data was cleared by hand.
      //
      // A session of its own, because the main one is wired to the emulators on
      // every load and the reset has to be seen to stick. It runs the real SDK,
      // and the answer Google gives a key that is not valid is served for its
      // API hosts, so nothing leaves the machine. The service worker is kept
      // out, so it cannot answer any of these requests itself.
      const refused = await h.openSession(ctx.session.context.browser(), ctx.viewport, { serviceWorkers: 'block' });
      try {
        const rp = refused.page;
        // openSession aborts the CDN for a demo session. A route added later
        // answers first, and this one serves the SDK the main session loads.
        await refused.context.route('**://www.gstatic.com/**', function (route) {
          const mirror = process.env.E2E_FIREBASE_SDK || '';
          const file = mirror ? path.join(mirror, path.basename(new URL(route.request().url()).pathname)) : '';
          if (!file || !fs.existsSync(file)) return route.continue();
          return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: fs.readFileSync(file) });
        });
        const keyNotValid = 'API key not valid. Please pass a valid API key.';
        await refused.context.route(/^https:\/\/([a-z0-9-]+\.)*googleapis\.com\//, function (route) {
          return route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({ error: {
              code: 400, message: keyNotValid, status: 'INVALID_ARGUMENT',
              errors: [{ message: keyNotValid, domain: 'global', reason: 'badRequest' }]
            } })
          });
        });

        // The way a person gets there: the demo account, Settings, a config
        // with one wrong character in its key, Save and reload.
        await h.signIn(rp, base);
        await rp.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
        await rp.waitForSelector('#firebase-config');
        await rp.fill('#firebase-config', JSON.stringify({
          apiKey: 'AIzaSyB-typo-in-this-key-0000000000000',
          authDomain: 'e2e-typo.firebaseapp.com',
          projectId: 'e2e-typo',
          appId: '1:123456789012:web:abcdef0123456789'
        }));
        await rp.click('#save-firebase');
        await rp.waitForURL(h.pageUrl('auth'));
        await rp.waitForSelector('#auth-form');
        const stuckMode = await rp.evaluate(function () { return window.ZC.config.mode; });

        await rp.fill('#input-email', 'locked-out@example.com');
        await rp.fill('#input-password', 'a-long-enough-passphrase');
        await rp.click('#submit-btn');
        await rp.waitForFunction(function () {
          return !document.getElementById('auth-alert').classList.contains('hidden');
        });
        const said = (await rp.textContent('#auth-alert')).trim();
        t.check('a saved config Firebase refuses is named as the problem, not "Something went wrong"',
          stuckMode === 'firebase' && /config/i.test(said) && !/something went wrong/i.test(said),
          'mode ' + stuckMode + ', said ' + JSON.stringify(said));

        // The way back, from the page every signed-out visit ends on. The demo
        // session is still in this browser, so demo mode signs straight back
        // into it and the page goes on to the Settings page it was asked for.
        const offered = await rp.locator('#config-reset:visible').count();
        let back = { url: rp.url(), mode: stuckMode, stored: 'not reset' };
        if (offered) {
          await rp.click('#config-reset');
          await h.clickModalAction(rp, 'Reset and reload');
          // Bounded, and its answer is part of the check below rather than a
          // throw: a reset that never reaches Settings reports where it stopped.
          await rp.waitForURL(h.pageUrl('settings'), { timeout: 10000 }).then(null, function () { /* reported below */ });
          back = await rp.evaluate(function () {
            return {
              url: window.location.href,
              mode: window.ZC.config.mode,
              stored: window.localStorage.getItem('zc.firebaseConfig')
            };
          });
        }
        t.check('and the sign-in page it lands on resets it, back into the demo account it left',
          offered === 1 && back.mode === 'demo' && back.stored === null && h.pageUrl('settings').test(back.url),
          (offered ? '' : 'no reset on the sign-in page; ') + JSON.stringify(back));

        // Google's refusals are what this provoked, and the browser logs each
        // one as a failed resource. Anything else is a defect.
        const refusals = drain(refused.errors, 'googleapis.com', 400);
        t.check('and the whole round trip logs nothing else', refused.errors.length === 0,
          refusals.length + ' refusal(s) set aside; ' + (refused.errors.slice(0, 3).join(' | ') || 'nothing else'));
      } finally {
        await refused.context.close();
      }

      // A sign-out that fails leaves the page where it is, and must not leave
      // it deaf to the next change: a page marks its own sign-out so that the
      // session ending is not mistaken for another tab's doing, and that mark
      // used to outlive a failure. A sign-out in another tab afterwards then
      // changed nothing here, and the page stayed up as the account that had
      // left. Run after everything this account does, because it ends the
      // session.
      const failed = await page.evaluate(function () {
        const fb = window.ZC.firebase.auth;
        const real = fb.signOut;
        fb.signOut = function () {
          fb.signOut = real;
          const err = new Error('Sign-out held by the e2e suite.');
          err.code = 'auth/network-request-failed';
          return Promise.reject(err);
        };
        return window.ZC.auth.signOut();
      });
      const elsewhere = ctx.session.watch(await ctx.session.context.newPage());
      await elsewhere.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
      await elsewhere.waitForFunction(function () { return !!(window.ZC && window.ZC.auth && window.ZC.auth.current); });
      await elsewhere.evaluate(function () { return window.ZC.auth.signOut(); });
      await page.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () {});
      const movedTo = page.url();
      await elsewhere.close();
      t.check('after a sign-out that failed, a sign-out in another tab still moves the page on',
        failed && failed.ok === false && movedTo.indexOf(base + '/') === 0 &&
          h.pageUrl('auth').test(movedTo) && /[?&]next=/.test(movedTo),
        JSON.stringify(failed) + ' · ' + movedTo);

      /* ---- a sign-out while a message is still sending ---- */

      // The question asked above while a message is held lasted until the send
      // finished, and a held write belongs to the account that made it: once
      // that account had signed out, the send did not finish even with the
      // connection back, so the question outlived the account. A sign-out in
      // another tab sends this page to the sign-in page, and the question
      // stopped it; the page's own Sign out ends the session and then goes to
      // the landing page, and the question stopped that too. Whoever chose to
      // stay was left signed out with the other person's messages on screen,
      // and was asked again on every way off the page. The session accepts
      // every native dialog, so the page leaves either way; what is checked is
      // that nothing asked, and where it went.
      //
      // An account of its own, seeded whole beside its conversation, so that
      // nothing above decides whether it reaches one. Signed out, the
      // conversation's address goes to the sign-in page, and signing in there
      // comes back to it, so this never passes through the deck: a draft that
      // did, signing the account before it out on the deck and then going
      // straight from the deck to the conversation, logged Firestore console
      // errors on four runs out of six.
      const heldEmail = 'e2e-held-' + Date.now() + '@example.com';
      const heldMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: heldEmail, password: password, returnSecureToken: true });
      const heldUid = heldMade.body && heldMade.body.localId;
      const heldWho = { uid: heldUid, name: 'Held Sender', age: 29, gender: 'man' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + heldUid, { fields: encodeFields(discoveryDoc(heldWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + heldUid,
        { fields: encodeFields(Object.assign(userDoc(heldWho), { email: heldEmail })) });
      const heldPeer = CANDIDATES[0];
      const heldId = [heldUid, heldPeer.uid].sort().join('_');
      const ASKED = 'Are you still coming?';
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + heldId, { fields: encodeFields({
        id: heldId, users: [heldUid, heldPeer.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
        lastMessage: ASKED, lastMessageAt: '2026-08-02T00:00:01.000Z', unread: { [heldUid]: 0, [heldPeer.uid]: 0 }
      }) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + heldId + '/messages/h1', { fields: encodeFields({
        id: 'h1', from: heldPeer.uid, text: ASKED, createdAt: '2026-08-02T00:00:01.000Z'
      }) });
      // From the sign-in page the conversation sent this page to: sign in,
      // land back in the conversation, take the connection away and send
      // `text`, which is then held and drawn 'Sending…'.
      const holdOne = async function (text) {
        await page.waitForURL(h.pageUrl('auth'));
        await page.waitForSelector('#auth-form');
        await page.fill('#input-email', heldEmail);
        await page.fill('#input-password', password);
        await page.click('#submit-btn');
        await page.waitForURL(h.pageUrl('matches'));
        await page.waitForFunction(function (want) {
          return ((document.getElementById('chat-log') || {}).textContent || '').indexOf(want) !== -1;
        }, ASKED);
        await page.evaluate(function () { return window.ZC.firebase.db.disableNetwork(); });
        await page.fill('#chat-input', text);
        await page.click('#chat-send');
        return page.waitForFunction(stampOf, text).then(function (handle) { return handle.jsonValue(); });
      };
      const leaving = [];
      const recordLeaving = function (dialog) { leaving.push(dialog.type()); };
      page.on('dialog', recordLeaving);
      try {
        await page.goto(base + '/matches.html?m=' + encodeURIComponent(heldId), { waitUntil: 'domcontentloaded' });
        const heldThere = await holdOne('Held while another tab signs out.');
        const other = ctx.session.watch(await ctx.session.context.newPage());
        await other.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
        await other.waitForFunction(function () { return !!(window.ZC && window.ZC.auth && window.ZC.auth.current); });
        await other.evaluate(function () { return window.ZC.auth.signOut(); });
        await page.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () {});
        const guardedTo = page.url();
        await other.close();
        const askedThere = leaving.splice(0);
        const backTo = new URL(guardedTo).searchParams.get('next') || '';
        t.check('a sign-out in another tab while a message is still sending sends the page to sign in, without asking',
          /Sending/.test(heldThere || '') && askedThere.length === 0 && h.pageUrl('auth').test(guardedTo) &&
            h.pageUrl('matches').test(backTo) && backTo.indexOf(heldId) !== -1,
          JSON.stringify({ stamp: heldThere, asked: askedThere, at: guardedTo.replace(base, '') }));

        const heldHere = await holdOne('Held while this page signs out.');
        // The nav's Sign out. CSS hides the nav's links at this width, where
        // Settings carries the control, so the click is dispatched to the
        // button rather than made with a pointer: app.js handles it the same
        // way at every width.
        await page.locator('[data-zc-nav] [data-signout]').dispatchEvent('click');
        await page.waitForURL(h.pageUrl('index'), { timeout: 10000 }).catch(function () {});
        const signedOutTo = page.url();
        const askedHere = leaving.splice(0);
        t.check('and the page\'s own Sign out goes on to the landing page without asking',
          /Sending/.test(heldHere || '') && askedHere.length === 0 && h.pageUrl('index').test(signedOutTo),
          JSON.stringify({ stamp: heldHere, asked: askedHere, at: signedOutTo.replace(base, '') }));
      } finally {
        page.off('dialog', recordLeaving);
      }

      /* ---- Sign out, then Back ---- */

      // The page a Sign out leaves can come back whole from the back-forward
      // cache: Hosting sends these pages no-cache, not no-store, and Back
      // re-runs none of the boot path. The conversation came back as the
      // account that had signed out, under the guest's header, and its list
      // was subscribed again for an account nobody was signed in as. This
      // Chromium restores nothing from the cache itself, so the restore is the
      // synthetic pagehide/pageshow pair the demo specs use, around
      // `ZC.auth.signOut`, which is what the nav's Sign out runs before it
      // leaves. `pagehide` comes first, so matches.js's listeners are down
      // before the account goes; app.js's badge listeners stop once the
      // sign-out has settled, and report nothing as errors on the way. So an
      // error logged after the restore is one the restore caused.
      await page.goto(base + '/matches.html?m=' + encodeURIComponent(heldId), { waitUntil: 'domcontentloaded' });
      await page.waitForURL(h.pageUrl('auth'));
      await page.waitForSelector('#auth-form');
      await page.fill('#input-email', heldEmail);
      await page.fill('#input-password', password);
      await page.click('#submit-btn');
      await page.waitForURL(h.pageUrl('matches'));
      await page.waitForFunction(function (want) {
        return ((document.getElementById('chat-log') || {}).textContent || '').indexOf(want) !== -1;
      }, ASKED);
      const signedOutOn = await page.evaluate(async function () {
        window.dispatchEvent(new Event('pagehide'));
        const result = await window.ZC.auth.signOut();
        return { at: window.location.pathname + window.location.search, ok: !!result && result.ok === true };
      });
      await page.evaluate(function () {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      await page.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () {});
      const shownAgainAt = page.url();
      t.check('a conversation handed back by the back-forward cache after Sign out leaves for the sign-in page',
        signedOutOn.ok && h.pageUrl('auth').test(shownAgainAt) &&
          new URL(shownAgainAt).searchParams.get('next') === signedOutOn.at,
        JSON.stringify({ signedOutOn: signedOutOn, at: shownAgainAt.replace(base, '') }));

      /* ---- two accounts whose identity the app did not choose ---- */

      // Both are made in the Auth emulator directly, the way a provider makes
      // one, and then signed into through the form like any other account.
      // The first carries the name Google would hand over for somebody called
      // this: seventy characters, where firestore.rules allow a users/{uid}
      // sixty. Its create was refused on every page load, so it never got a
      // document, and onboarding ended at "We could not find your profile
      // document" however many times it signed out and back in.
      const longName = 'Maria Fernanda de los Angeles Garcia-Rodriguez Montenegro y Bustamante';
      const longEmail = 'e2e-long-' + Date.now() + '@example.com';
      const longMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: longEmail, password: password, displayName: longName, returnSecureToken: true });
      const longUid = longMade.body && longMade.body.localId;
      await signInThroughForm(longEmail);
      await page.waitForURL(h.pageUrl('profile'));
      await page.waitForSelector('#profile-main:not(.hidden), #profile-error:not(.hidden)');
      const longPage = await page.evaluate(function () {
        const error = document.getElementById('profile-error');
        return {
          editor: !document.getElementById('profile-main').classList.contains('hidden'),
          error: error.classList.contains('hidden') ? '' : (error.textContent || '').trim()
        };
      });
      const longDoc = await awaitDoc('users/' + longUid);
      t.check('an account whose provider name is longer than the rules allow still gets users/{uid}',
        !!longUid && !!longDoc && longDoc.email === longEmail && longDoc.displayName === longName.slice(0, 40),
        longDoc ? 'displayName=' + JSON.stringify(longDoc.displayName) : 'no document for ' + longUid);
      t.check('and onboarding opens the editor for it, not a dead end',
        longPage.editor && !longPage.error, JSON.stringify(longPage));
      await page.evaluate(function () { return window.ZC.auth.signOut(); });

      // The second has a finished profile whose stored email is not its
      // account's: what updateUser's upsert used to leave behind (email ''),
      // and what an address changed outside the app leaves. auth.js corrects
      // it on every page load; the rules refused every correction, and the
      // refusal swapped the stored profile for a blank one, so every page
      // sent this finished account back through onboarding.
      const staleEmail = 'e2e-stale-' + Date.now() + '@example.com';
      const staleMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: staleEmail, password: password, returnSecureToken: true });
      const staleUid = staleMade.body && staleMade.body.localId;
      const staleSeed = Object.assign(userDoc({ uid: staleUid, name: 'Stale Address', age: 31, gender: 'woman' }), { email: '' });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + staleUid, { fields: encodeFields(staleSeed) });
      await signInThroughForm(staleEmail);
      // The deck renders only once requireProfile has passed, and the profile
      // editor only once it has not, so whichever appears first is the answer.
      await page.waitForSelector('#deck-stack .swipe-card, #profile-main:not(.hidden), #profile-error:not(.hidden)');
      const staleAt = page.url();
      const staleDoc = await awaitDoc('users/' + staleUid, function (doc) { return doc.email === staleEmail; });
      t.check('a finished account stored with the wrong email reaches the deck, not onboarding',
        h.pageUrl('dashboard').test(staleAt), staleAt.replace(base, ''));
      t.check('and the stored email is corrected to the account\'s own',
        !!staleDoc && staleDoc.email === staleEmail && staleDoc.profileComplete === true,
        staleDoc ? 'email=' + JSON.stringify(staleDoc.email) : 'no document');

      /* ---- a finished account opening a page with no connection ---- */

      // The service worker serves the page offline, which is how an installed
      // app opens with no signal. Its read of users/{uid} fails, and auth.js
      // publishes a blank in-memory stand-in rather than lock the account out;
      // the guard took that stand-in's profileComplete false for the stored
      // profile's and sent this finished account to onboarding, where it
      // stayed once the connection was back.
      //
      // The worker never answers for another origin, so the SDK's scripts are
      // handed back from the bytes the page loaded online, as a browser's HTTP
      // cache would. This session's cannot be relied on to: Playwright turns
      // the HTTP cache off in any context that routes (see 07-offline).
      const sdkLoads = [];
      const keepSdk = function (response) {
        if (!/^https:\/\/www\.gstatic\.com\//.test(response.url())) return;
        sdkLoads.push(response.body().then(function (body) { return [response.url(), body]; }));
      };
      page.on('response', keepSdk);
      await page.goto(base + '/matches.html', { waitUntil: 'load' });
      page.off('response', keepSdk);
      // Booted to the end, so this page has nothing left to read when the
      // connection goes: `load` can come before Firebase has restored the
      // session, and this page's own read then failed instead.
      await page.waitForSelector('#match-list:not(.hidden), #list-empty:not(.hidden)');
      const sdkBytes = new Map(await Promise.all(sdkLoads));
      const sdkRoute = function (route) {
        const body = sdkBytes.get(route.request().url());
        if (!body) return route.abort();
        return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: body });
      };
      await ctx.session.context.route('**://www.gstatic.com/**', sdkRoute);
      // auth.js says so when the read fails, and only then does the connection
      // come back: a read that got through would find the finished profile and
      // prove nothing. Heard from the page opened offline only, from the moment
      // it replaces the one before.
      let replaced = false;
      const committed = function (frame) { if (frame === page.mainFrame()) replaced = true; };
      let heard = null;
      const readFailed = new Promise(function (resolve) {
        heard = function (msg) {
          if (replaced && msg.text().indexOf('Could not reach the profile store') !== -1) resolve(true);
        };
        page.on('console', heard);
      });
      page.on('framenavigated', committed);
      // The guard waits from the failed read until the connection is back, and
      // the page used to show its skeleton all that time with nothing to say
      // why. What the page says is recorded in the page as it says it, so that
      // the connection can come back the moment the read has failed. The
      // check this flow ends in needs the read that coming back online starts
      // to find the profile. That read used to race the SDK's own 'online'
      // listener: measured over 58 loads of this list and the deck, it lost
      // every time the connection came back 11 ms or more after the failed
      // read, and the guard rejected. auth.js now asks for it only once the
      // SDK has heard the connection is back (readAgain; the last step of this
      // spec), and it found the profile with the connection back anywhere
      // from 0 to 3000 ms after the failed read. The deck, below, is made to
      // fail that read on purpose.
      await page.addInitScript(recordOfflineNotices);
      let failedOffline = false;
      let openedAt = '';
      let opened = null;
      let waited = null;
      ctx.session.expectNetworkErrors(true);
      ctx.session.expectConsoleError(/Could not reach Cloud Firestore backend/);
      try {
        await ctx.session.context.setOffline(true);
        await page.goto(base + '/matches.html', { waitUntil: 'domcontentloaded' });
        failedOffline = await Promise.race([readFailed, new Promise(function (resolve) {
          setTimeout(resolve, 20000, false).unref();
        })]);
        page.off('console', heard);
        page.off('framenavigated', committed);
        await ctx.session.context.setOffline(false);
        // The list, or its error, appears only once requireProfile has
        // settled, and the profile editor or its error only on onboarding.
        await page.waitForSelector('#match-list:not(.hidden), #list-empty:not(.hidden), #list-error:not(.hidden), ' +
          '#profile-main:not(.hidden), #profile-error:not(.hidden)');
        openedAt = page.url();
        opened = await page.evaluate(function () {
          const shown = function (id) {
            const node = document.getElementById(id);
            return !!node && !node.classList.contains('hidden');
          };
          return {
            list: shown('match-list') || shown('list-empty'),
            complete: !!(window.ZC.auth.doc && window.ZC.auth.doc.profileComplete)
          };
        });
        waited = await page.evaluate(offlineNotices);
      } finally {
        await ctx.session.context.setOffline(false);
        await ctx.session.context.unroute('**://www.gstatic.com/**', sdkRoute);
        ctx.session.expectConsoleError(null);
        ctx.session.expectNetworkErrors(false);
      }
      t.check('a finished account opening a page with no connection is not sent to onboarding, and the page opens once it is back',
        failedOffline && h.pageUrl('matches').test(openedAt) && !!opened && opened.list && opened.complete,
        (failedOffline ? 'read failed offline' : 'the offline read never failed') + ' · ' +
          openedAt.replace(base, '') + ' ' + JSON.stringify(opened));
      t.check('and while it waits for the connection it says so in a status region, which goes when the wait is over',
        failedOffline && !!waited && waited.said.length === 1 && waited.said[0].skeleton && waited.now === '',
        failedOffline ? JSON.stringify(waited) : 'the offline read never failed, so nothing waited');

      /* ---- and the deck, opened the same way ---- */

      // The deck waits on the same guard. Booted to the end online first, for
      // the reason above, which also leaves the worker a copy of the page. With
      // the browser online it has nothing to say about the connection.
      await page.goto(base + '/dashboard.html', { waitUntil: 'load' });
      await page.waitForSelector('#deck-stack .swipe-card, #deck-stack .empty');
      const deckOnline = await page.evaluate(offlineNotices);
      await ctx.session.context.route('**://www.gstatic.com/**', sdkRoute);
      let deckReplaced = false;
      const deckCommitted = function (frame) { if (frame === page.mainFrame()) deckReplaced = true; };
      let deckHeard = null;
      const deckReadFailed = new Promise(function (resolve) {
        deckHeard = function (msg) {
          if (deckReplaced && msg.text().indexOf('Could not reach the profile store') !== -1) resolve(true);
        };
        page.on('console', deckHeard);
      });
      page.on('framenavigated', deckCommitted);
      // Unlike the list above, the deck's read is made to fail: Firestore is
      // refused at the network while the connection comes back, so the read
      // that coming back online starts fails every time and the guard rejects,
      // as it does whenever the profile cannot be read with the browser
      // online. That is the failure the deck's Retry is for.
      const refuseStore = function (route) { return route.abort(); };
      let deckFailedOffline = false;
      let deckWaiting = null;
      let deckSettled = null;
      let deckDropped = null;
      let deckRetried = false;
      ctx.session.expectNetworkErrors(true);
      ctx.session.expectConsoleError(/Could not reach Cloud Firestore backend|The dashboard could not start/);
      try {
        await ctx.session.context.setOffline(true);
        await page.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
        deckFailedOffline = await Promise.race([deckReadFailed, new Promise(function (resolve) {
          setTimeout(resolve, 20000, false).unref();
        })]);
        page.off('console', deckHeard);
        page.off('framenavigated', deckCommitted);
        // Offline, the guard waits for as long as the connection is gone, so
        // the page can be looked at while it waits. The page starts only after
        // the failed read (auth.js settles its first auth state once that read
        // is over), so the notice is waited for, not assumed.
        await page.waitForFunction(function () {
          return Array.prototype.some.call(document.querySelectorAll('[role="status"]'), function (node) {
            return /offline/i.test(node.textContent || '') && /connection/i.test(node.textContent || '');
          });
        }, null, { timeout: 5000 }).catch(function () {});
        deckWaiting = await page.evaluate(offlineNotices);
        await page.route(FIRESTORE_CALL, refuseStore);
        await ctx.session.context.setOffline(false);
        // A card, the empty deck or the deck's error: the guard has settled.
        await page.waitForSelector('#deck-stack .swipe-card, #deck-stack .empty');
        deckSettled = await page.evaluate(function () {
          const heading = document.querySelector('#deck-stack .empty h3');
          const button = document.querySelector('#deck-stack .empty button');
          return {
            heading: heading ? heading.textContent.trim() : '',
            button: button ? button.textContent.trim() : ''
          };
        });
        deckSettled.notices = await page.evaluate(offlineNotices);
        // Settled, the notice is gone for good: the connection going again
        // does not bring it back. The drop is heard by a listener added after
        // the page's own, so any notice it brought back is already there.
        await page.evaluate(function () {
          window.addEventListener('offline', function () { window.__zcDropped = true; }, { once: true });
        });
        await ctx.session.context.setOffline(true);
        const dropHeard = await page.waitForFunction(function () { return window.__zcDropped === true; }, null,
          { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        deckDropped = Object.assign({ heard: dropHeard }, await page.evaluate(offlineNotices));
        await ctx.session.context.setOffline(false);
        // With Firestore back, Retry loads the page again, which reads the
        // profile again, and the deck comes up in the page that replaced it.
        await page.unroute(FIRESTORE_CALL, refuseStore);
        if (deckSettled.button === 'Retry') {
          await page.evaluate(function () { window.__zcBeforeRetry = true; });
          await page.click('#deck-stack .empty button');
          deckRetried = await page.waitForFunction(function () {
            if (window.__zcBeforeRetry) return false;
            const heading = document.querySelector('#deck-stack .empty h3');
            return !!document.querySelector('#deck-stack .swipe-card') ||
              (!!heading && heading.textContent.trim() !== 'Your deck could not load');
          }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
        }
      } finally {
        await ctx.session.context.setOffline(false);
        await page.unroute(FIRESTORE_CALL, refuseStore);
        await ctx.session.context.unroute('**://www.gstatic.com/**', sdkRoute);
        ctx.session.expectConsoleError(null);
        ctx.session.expectNetworkErrors(false);
      }
      t.check('and the deck, opened the same way, says so too, never while online, and once the wait is over the notice is gone for good',
        deckFailedOffline && deckOnline.said.length === 0 &&
          !!deckWaiting && deckWaiting.now !== '' && deckWaiting.said.length === 1 && deckWaiting.said[0].skeleton &&
          !!deckSettled && deckSettled.notices.now === '' &&
          !!deckDropped && deckDropped.heard && deckDropped.now === '' && deckDropped.said.length === 1,
        // Short, because the runner prints only the first 160 characters.
        !deckFailedOffline ? 'the offline read never failed, so nothing waited'
          : 'online: ' + deckOnline.said.length + ' notice(s); offline: ' +
            (deckWaiting && deckWaiting.now ? JSON.stringify(deckWaiting.now.slice(0, 24)) : 'none') +
            (deckWaiting && deckWaiting.said.length && deckWaiting.said[0].skeleton ? ' over the skeleton' : '') +
            '; settled: ' + (deckSettled && deckSettled.notices.now ? 'still up' : 'gone') +
            '; dropped again: ' + (!deckDropped || !deckDropped.heard ? 'not heard' : deckDropped.now ? 'back' : 'none') +
            '; ' + (deckDropped ? deckDropped.said.length : 0) + ' notice(s) in all');
      t.check('and when Firestore is still out of reach as the connection comes back, the deck\'s Retry loads the page again and the deck comes up',
        deckFailedOffline && !!deckSettled && deckSettled.heading === 'Your deck could not load' &&
          deckSettled.button === 'Retry' && deckRetried,
        !deckFailedOffline ? 'the offline read never failed'
          : (deckSettled ? JSON.stringify({ heading: deckSettled.heading, button: deckSettled.button }) : 'never settled') +
            '; ' + (deckRetried ? 'a new page came up with the deck' : 'no deck in a new page after Retry'));

      /**
       * Runs in the page, before its own scripts: keep every status region
       * added to it whose text mentions being offline and the connection,
       * with whether the page's loading skeleton was what stood behind it at
       * that moment.
       * @returns {void}
       */
      function recordOfflineNotices() {
        window.__zcOfflineSaid = [];
        new window.MutationObserver(function (records) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              if (node.nodeType !== 1 || node.getAttribute('role') !== 'status') return;
              const text = (node.textContent || '').trim();
              if (!/offline/i.test(text) || !/connection/i.test(text)) return;
              const loading = document.getElementById('list-loading') ||
                document.querySelector('#deck-stack .skeleton-card');
              window.__zcOfflineSaid.push({ text: text, skeleton: !!loading && !loading.classList.contains('hidden') });
            });
          });
        }).observe(document, { childList: true, subtree: true });
      }

      /**
       * Runs in the page: what `recordOfflineNotices` kept, and the text of any
       * such notice still on the page now ('' when there is none).
       * @returns {{said:Object[], now:string}}
       */
      function offlineNotices() {
        const still = Array.prototype.filter.call(document.querySelectorAll('[role="status"]'), function (node) {
          const text = node.textContent || '';
          return /offline/i.test(text) && /connection/i.test(text);
        });
        return { said: window.__zcOfflineSaid || [], now: still.length ? still[0].textContent.trim() : '' };
      }

      /* ---- the same, with the SDK the last to hear the connection is back ---- */

      // auth.js listens for 'online' from the moment it loads, the SDK only
      // from the moment it is first used, so on this page auth.js hears the
      // connection come back first. A read asked for in that listener reached
      // an SDK still in the offline state its last failed stream had left it
      // in, and failed without waiting for the connection ("Failed to get
      // document because the client is offline"). The guard was then left
      // with a fresh unread stand-in, a browser saying it was online and no
      // read out, and rejected, and the page showed its error. The list's
      // offline step above brings the connection back the moment the read
      // fails, and there the read mostly waited: it failed in one run of this
      // spec out of four, and in none of 44 runs of a probe repeating that
      // step alone. With the connection back 30, 100, 300, 1000 or 3000 ms
      // after the failed read, the probe's read failed in 20 runs out of 20:
      // offline, the SDK starts another stream as soon as the first fails,
      // and in each of those runs that one had failed too, 1 to 9 ms after
      // the read, before the connection came back. Here the SDK is taken
      // offline with its own switch and let go by a listener added after
      // auth.js's, in the same 'online' event: the order the SDK's own
      // listener runs in, every time.
      await ctx.session.context.route('**://www.gstatic.com/**', sdkRoute);
      let reopened = false;
      const recommitted = function (frame) { if (frame === page.mainFrame()) reopened = true; };
      let heardAgain = null;
      const readFailedAgain = new Promise(function (resolve) {
        heardAgain = function (msg) {
          if (reopened && msg.text().indexOf('Could not reach the profile store') !== -1) resolve(true);
        };
        page.on('console', heardAgain);
      });
      page.on('framenavigated', recommitted);
      let failedAgain = false;
      let reopenedAt = '';
      let reopenedAs = null;
      ctx.session.expectNetworkErrors(true);
      ctx.session.expectConsoleError(/Could not reach Cloud Firestore backend/);
      try {
        await ctx.session.context.setOffline(true);
        await page.goto(base + '/matches.html', { waitUntil: 'domcontentloaded' });
        failedAgain = await Promise.race([readFailedAgain, new Promise(function (resolve) {
          setTimeout(resolve, 20000, false).unref();
        })]);
        await page.evaluate(async function () {
          const db = window.ZC.firebase.db;
          await db.disableNetwork();
          window.addEventListener('online', function () { db.enableNetwork(); }, { once: true });
        });
        await ctx.session.context.setOffline(false);
        await page.waitForSelector('#match-list:not(.hidden), #list-empty:not(.hidden), #list-error:not(.hidden), ' +
          '#profile-main:not(.hidden), #profile-error:not(.hidden)');
        reopenedAt = page.url();
        reopenedAs = await page.evaluate(function () {
          const shown = function (id) {
            const node = document.getElementById(id);
            return !!node && !node.classList.contains('hidden');
          };
          return {
            list: shown('match-list') || shown('list-empty'),
            complete: !!(window.ZC.auth.doc && window.ZC.auth.doc.profileComplete)
          };
        });
      } finally {
        page.off('console', heardAgain);
        page.off('framenavigated', recommitted);
        await ctx.session.context.setOffline(false);
        await ctx.session.context.unroute('**://www.gstatic.com/**', sdkRoute);
        ctx.session.expectConsoleError(null);
        ctx.session.expectNetworkErrors(false);
      }
      t.check('a profile read as the connection comes back waits for the SDK to hear it too, and the page opens',
        failedAgain && h.pageUrl('matches').test(reopenedAt) && !!reopenedAs && reopenedAs.list && reopenedAs.complete,
        (failedAgain ? 'read failed offline' : 'the offline read never failed') + ' · ' +
          reopenedAt.replace(base, '') + ' ' + JSON.stringify(reopenedAs));

      /* ---- a sign-in page whose own sign-in is refused while another tab signs in ---- */

      // The sign-in page leaves a sign-in of its own to the form, which knows
      // where it goes, and a sign-in Firebase reports from another tab while
      // the page's own is out is held back with it. The page's own was then
      // refused, and the page stayed on its form under a nav showing the other
      // tab's account. A session of its own, so that what is signed in there
      // is nothing to the rest of this spec, and an account with a finished
      // profile, so that the page asked for keeps it.
      const raceEmail = 'e2e-race-' + Date.now() + '@example.com';
      const raceMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: raceEmail, password: password, returnSecureToken: true });
      const raceWho = { uid: raceMade.body && raceMade.body.localId, name: 'Ray Elsewhere', age: 33, gender: 'man' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + raceWho.uid, { fields: encodeFields(discoveryDoc(raceWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + raceWho.uid,
        { fields: encodeFields(Object.assign(userDoc(raceWho), { email: raceEmail })) });
      const race = await h.openSession(ctx.session.context.browser(), ctx.viewport, { firebase: module.exports.session.firebase });
      try {
        const rp = race.page;
        await rp.goto(base + '/auth.html?next=' + encodeURIComponent('/matches.html'), { waitUntil: 'domcontentloaded' });
        // bootAuthPage draws its first view (data-view on the card) and then
        // calls requireGuest, in one synchronous run, so a reaction to `ready`
        // added after it runs after the guard's own.
        await rp.waitForFunction(function () {
          const card = document.querySelector('[data-auth-page]');
          return !!card && card.hasAttribute('data-view') && !!window.ZC.auth;
        });
        const before = await rp.evaluate(function () {
          return window.ZC.auth.ready.then(function () {
            return { mode: window.ZC.auth.mode, signedIn: !!window.ZC.auth.current };
          });
        });
        // This page's sign-in is held at the network, and answered (a wrong
        // password, so refused) once the other tab's sign-in has reached it.
        let release = null;
        const held = new Promise(function (resolve) { release = resolve; });
        await rp.route('**/accounts:signInWithPassword*', async function (route) { await held; await route.continue(); });
        await rp.fill('#input-email', email);
        await rp.fill('#input-password', 'not-' + password);
        await rp.click('#submit-btn');
        await rp.waitForFunction(function () { return document.getElementById('submit-btn').disabled; });
        const other = race.watch(await race.context.newPage());
        await other.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
        const signedInThere = await other.evaluate(function (who) {
          return window.ZC.auth.ready
            .then(function () { return window.ZC.auth.signIn(who.email, who.password); })
            .then(function (result) { return result.ok; });
        }, { email: raceEmail, password: password });
        await rp.waitForFunction(function (uid) {
          return !!window.ZC.auth.current && window.ZC.auth.current.uid === uid &&
            !!document.querySelector('[data-zc-nav] [data-signout]');
        }, raceWho.uid);
        const whileHeld = await rp.evaluate(function () {
          return { at: window.location.href, who: window.ZC.auth.current.uid };
        });
        // Armed only now: no 400 can come before the held sign-in is let go,
        // so an unrelated one earlier in either tab is still reported.
        race.expectConsoleError(/status of 400/);
        const refusal = rp.waitForEvent('console', function (msg) { return /status of 400/.test(msg.text()); });
        release();
        await refusal;
        race.expectConsoleError(null);
        await rp.waitForURL(h.pageUrl('matches'), { timeout: 10000 }).catch(function () {});
        t.check('a sign-in page whose own sign-in is refused after another tab signs in goes on to its ?next= as that account',
          before.mode === 'firebase' && !before.signedIn && signedInThere === true &&
            h.pageUrl('auth').test(whileHeld.at) && whileHeld.who === raceWho.uid && h.pageUrl('matches').test(rp.url()),
          JSON.stringify({ before: before, signedInThere: signedInThere, whileHeld: { at: whileHeld.at.replace(base, ''), who: whileHeld.who === raceWho.uid ? 'the other tab\'s' : whileHeld.who }, at: rp.url().replace(base, '') }));
        t.check('and the two tabs log nothing else', race.errors.length === 0, race.errors.slice(0, 3).join(' | '));
      } finally {
        await race.context.close();
      }

      /* ---- who liked you, sorted with a change saved on another device ---- */

      // Premium's who-liked-you panel sorts each person waiting on an answer
      // with the page's copy of the account (matches.js deckStanding): its
      // filters, its own age, gender and place, and its block list. A change
      // saved on another device tells the page nothing, so the draws the
      // page makes by itself read the account again first (renderLikes):
      // after an unmatch here, after "Try again", and the first draw of a
      // page the back-forward cache hands back before its list came.
      // 03-matches holds the three in demo mode, in tabs of one browser, and
      // nothing held them against Firestore, nor what the re-read costs. Two
      // sessions of their own stand for two devices signed in to an account
      // of its own, on Premium, with three people waiting on an answer and
      // two matches. The other device moves the top of the age range in its
      // Settings, each time so that a reload sends all three likers the
      // other way, and each draw here is compared with a reload of the page,
      // so a draw sorted with the copy the page had cannot pass. Last in the
      // spec, so the people seeded for it are in no deck above.
      const likedEmail = 'e2e-liked-' + Date.now() + '@example.com';
      const likedMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: likedEmail, password: password, returnSecureToken: true });
      const likedWho = { uid: likedMade.body && likedMade.body.localId, name: 'Liv Premium', age: 30, gender: 'woman' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + likedWho.uid, { fields: encodeFields(discoveryDoc(likedWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + likedWho.uid, { fields: encodeFields(Object.assign(userDoc(likedWho),
        { email: likedEmail, plan: 'premium', planSince: '2026-08-01T00:00:00.000Z' })) });
      // Each liker's own filters take this account in (every gender, 18 to
      // 100), so the top of this account's own range alone decides whether
      // its deck will show them.
      const likers = [
        { uid: 'e2e-liker-wren', name: 'Wren Liker', age: 28, gender: 'woman' },
        { uid: 'e2e-liker-jude', name: 'Jude Liker', age: 30, gender: 'man' },
        { uid: 'e2e-liker-noor', name: 'Noor Liker', age: 34, gender: 'nonbinary' }
      ];
      const matched = [
        { uid: 'e2e-matched-ash', name: 'Ash Matched', age: 31, gender: 'man' },
        { uid: 'e2e-matched-bo', name: 'Bo Matched', age: 29, gender: 'woman' }
      ];
      for (const who of likers.concat(matched)) {
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + who.uid, { fields: encodeFields(discoveryDoc(who)) });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + who.uid, { fields: encodeFields(userDoc(who)) });
      }
      const likeFrom = function (from, to) {
        const id = from + '_' + to;
        return emulator(FIRESTORE, 'PATCH', DOCS + '/swipes/' + id, { fields: encodeFields({
          id: id, from: from, to: to, action: 'like', createdAt: '2026-08-01T01:00:00.000Z'
        }) });
      };
      for (const who of likers) await likeFrom(who.uid, likedWho.uid);
      for (const who of matched) {
        await likeFrom(who.uid, likedWho.uid);
        await likeFrom(likedWho.uid, who.uid);
        const pair = [likedWho.uid, who.uid].sort().join('_');
        await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + pair, { fields: encodeFields({
          id: pair, users: [likedWho.uid, who.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
          lastMessage: 'Hello from ' + who.name + '.', lastMessageAt: '2026-08-02T00:00:01.000Z',
          unread: { [likedWho.uid]: 0, [who.uid]: 0 }
        }) });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + pair + '/messages/l1', { fields: encodeFields({
          id: 'l1', from: who.uid, text: 'Hello from ' + who.name + '.', createdAt: '2026-08-02T00:00:01.000Z'
        }) });
      }
      const likedDevice = function () {
        return h.openSession(ctx.session.context.browser(), ctx.viewport,
          { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      };
      const here = await likedDevice();
      const there = await likedDevice();
      try {
        const hp = here.page;
        const tp = there.page;
        // Signed in through the form, which goes on to the Settings it was asked for.
        for (const device of [here, there]) {
          await device.page.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
          await device.page.waitForSelector('#auth-form');
          await device.page.fill('#input-email', likedEmail);
          await device.page.fill('#input-password', password);
          await device.page.click('#submit-btn');
          await device.page.waitForURL(h.pageUrl('settings'));
          await settingsReady(device.page);
        }
        // On this device: the list's stream on a string, as 03-matches has it
        // (`__e2eStopList()` stops it as a lost connection does, and with
        // `?e2ehold=1` the first subscription's deliveries wait, as one still
        // on its way does); every ZC.store.getUser of this account held 400 ms
        // once `__e2eHoldReads` is set, the panel's re-read among them (it goes
        // through auth.js refresh), so that a draw which does not wait for it
        // sorts with the copy the page had; and every get() of a document,
        // with whether the server answered it, for the cost below. Against the
        // emulators the re-read is otherwise answered before the list's own
        // reads are: with the wait taken out of renderLikes and nothing held,
        // the three draws below matched a reload all the same.
        await hp.addInitScript(function () {
          const hold = new URLSearchParams(window.location.search).get('e2ehold') === '1';
          window.__e2eReads = [];
          window.__e2eHeld = 0;
          let calls = 0;
          const wrap = function () {
            const fb = window.firebase;
            if (fb && fb.firestore && fb.firestore.DocumentReference && !fb.firestore.__e2eCounted) {
              fb.firestore.__e2eCounted = true;
              const get = fb.firestore.DocumentReference.prototype.get;
              fb.firestore.DocumentReference.prototype.get = function () {
                const read = { path: this.path, server: false };
                window.__e2eReads.push(read);
                return get.apply(this, arguments).then(function (snap) {
                  read.server = !snap.metadata.fromCache;
                  return snap;
                });
              };
            }
            const store = window.ZC && window.ZC.store;
            if (!store || store.__e2eStoppable) return;
            store.__e2eStoppable = true;
            const getUser = store.getUser;
            store.getUser = function (asked) {
              const args = arguments;
              const me = window.ZC.auth && window.ZC.auth.current;
              if (!window.__e2eHoldReads || !me || asked !== me.uid) return getUser.apply(store, args);
              window.__e2eHeld += 1;
              return new Promise(function (resolve) { window.setTimeout(resolve, 400); })
                .then(function () { return getUser.apply(store, args); });
            };
            const listen = store.listenMatchViews;
            store.listenMatchViews = function (uid, onViews, onError) {
              calls += 1;
              const held = hold && calls === 1;
              const stop = listen.call(store, uid, function (views) {
                if (!held) onViews(views);
              }, onError);
              window.__e2eWaiting = held;
              window.__e2eStopList = function () {
                stop();
                onError(new Error('Missing or insufficient permissions.'));
              };
              return stop;
            };
          };
          document.addEventListener('DOMContentLoaded', wrap);
          window.setTimeout(wrap, 0);
          window.setTimeout(wrap, 50);
        });
        // Bounded, and whether it got there is part of the answer.
        const becomes = function (predicate) {
          return hp.waitForFunction(predicate, null, { timeout: 10000 })
            .then(function () { return true; }, function () { return false; });
        };
        // Where each face in the panel sends: Discover for the likers the deck
        // will show, Settings for those the filters keep out, nowhere for the
        // rest; and how many the panel says are "still in your deck".
        const panelNow = function () {
          return hp.evaluate(function () {
            const body = document.getElementById('likes-body');
            const text = (body.textContent || '').replace(/\s+/g, ' ').trim();
            const claim = /(\d+|One) (?:people|person) liked you and (?:are|is) still in your deck/.exec(text);
            const shown = {
              locked: !document.getElementById('likes-badge').classList.contains('hidden'),
              claim: claim ? (claim[1] === 'One' ? 1 : Number(claim[1])) : 0,
              discover: [], settings: [], unlinked: []
            };
            Array.prototype.forEach.call(body.querySelectorAll('.new-match'), function (node) {
              const name = (node.getAttribute('aria-label') || node.textContent).split(' liked')[0].trim();
              const href = node.getAttribute('href');
              shown[href === 'dashboard.html' ? 'discover' : href === 'settings.html' ? 'settings' : 'unlinked'].push(name);
            });
            return shown;
          });
        };
        const sameAs = function (a, b) {
          return a.locked === b.locked && a.claim === b.claim && a.discover.join() === b.discover.join() &&
            a.settings.join() === b.settings.join() && a.unlinked.join() === b.unlinked.join();
        };
        // Short, because the runner prints the first 160 characters of a detail.
        const said = function (shown) {
          return (shown.locked ? 'locked, ' : '') + 'Discover ' + shown.discover.length + ', Settings ' +
            shown.settings.length + ', apart ' + shown.unlinked.length +
            (shown.claim === shown.discover.length ? '' : ', ' + shown.claim + ' said to be in the deck');
        };
        const errorsSaid = function () {
          const both = here.errors.concat(there.errors);
          return both.length ? '; ' + both.slice(0, 3).join(' | ') : '';
        };
        // The faces on screen are marked, so that a wait for the panel's next
        // draw cannot be met by the one already there.
        const markPanel = function () {
          return hp.evaluate(function () {
            Array.prototype.forEach.call(document.getElementById('likes-body').children, function (node) {
              node.setAttribute('data-e2e-old', '');
            });
          });
        };
        const drawnAgain = function () {
          return becomes(function () {
            const body = document.getElementById('likes-body');
            return body.children.length > 0 && !body.querySelector('[data-e2e-old]');
          });
        };
        const holdReads = function () {
          return hp.evaluate(function () { window.__e2eHeld = 0; window.__e2eHoldReads = true; });
        };
        const readsHeld = function () {
          return hp.evaluate(function () { return window.__e2eHeld; });
        };
        // A reload of the page, or with `plain` a load of it without the hold
        // the last draw's page is loaded with. Either takes the hold on reads
        // away with the document.
        const reloaded = async function (plain) {
          if (plain) await hp.goto(base + '/matches.html', { waitUntil: 'domcontentloaded' });
          else await hp.reload({ waitUntil: 'domcontentloaded' });
          await hp.waitForSelector('#likes-card:not(.hidden) #likes-body > *', { timeout: 15000 });
          return panelNow();
        };
        // The top of the age range saved in the other device's Settings. True
        // once users/{uid} holds it while this device's copy of the account
        // still does not: nothing told this one.
        const rangeThere = async function (max) {
          await tp.evaluate(function () { document.getElementById('discovery-status').textContent = ''; });
          await tp.locator('#age-max').fill(String(max));
          await tp.click('#save-discovery');
          const stored = await awaitDoc('users/' + likedWho.uid, function (doc) {
            return !!doc.preferences && doc.preferences.ageMax === max;
          });
          const kept = await hp.evaluate(function () { return window.ZC.auth.doc.preferences.ageMax; });
          return !!stored && stored.preferences.ageMax === max && kept !== max;
        };

        await hp.goto(base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await hp.waitForSelector('#likes-card:not(.hidden) #likes-body > *', { timeout: 15000 });
        const firstDrawn = await panelNow();

        // With the top of the range narrowed to 18 there, a reload sends all
        // three to Settings: widening the filters would bring them back.
        const narrowed = await rangeThere(18);
        await markPanel();
        await holdReads();
        if (await hp.locator('#chat-back').isVisible()) await hp.click('#chat-back');
        await hp.locator('#match-list .match-row', { hasText: 'Ash' }).first().click();
        await hp.waitForSelector('#chat:not(.hidden)');
        await hp.click('#chat-menu');
        await h.clickModalAction(hp, 'Unmatch');
        await hp.waitForFunction(function () {
          const body = document.querySelector('.modal-backdrop .modal-body');
          return !!body && /^Unmatching/.test(body.textContent.trim());
        });
        await h.clickModalAction(hp, 'Unmatch');
        await hp.waitForSelector('.modal-backdrop', { state: 'detached' });
        const drawnForUnmatch = (await drawnAgain()) && await panelNow();
        const heldForUnmatch = await readsHeld();
        const afterUnmatch = await reloaded();
        t.check('on Premium, who liked you drawn again after an unmatch sorts the likers as a reload does once the age range is narrowed on another device',
          firstDrawn.discover.length === likers.length && narrowed && !!drawnForUnmatch && heldForUnmatch > 0 &&
            afterUnmatch.discover.length === 0 && afterUnmatch.settings.length === likers.length &&
            sameAs(drawnForUnmatch, afterUnmatch) && here.errors.length === 0 && there.errors.length === 0,
          'first ' + said(firstDrawn) + '; ' + (narrowed ? '' : 'the range did not move there alone; ') +
            (heldForUnmatch > 0 ? '' : 'no read of the account was held; ') +
            'drawn: ' + (drawnForUnmatch ? said(drawnForUnmatch) : 'not drawn again') + '; reload: ' + said(afterUnmatch) + errorsSaid());

        // Widened back to the seeded 100 there, a reload sends all three to
        // Discover. The list's stream is stopped as a lost connection stops
        // it, and "Try again" draws the panel again with the list's first
        // delivery.
        const widened = await rangeThere(100);
        await markPanel();
        await holdReads();
        here.expectConsoleError(/conversation list stopped/);
        await hp.evaluate(function () { window.__e2eStopList(); });
        const retried = await hp.locator('#list-retry').click({ timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        const drawnForRetry = retried && (await drawnAgain()) && await panelNow();
        const heldForRetry = await readsHeld();
        here.expectConsoleError(null);
        const afterRetry = await reloaded();
        t.check('and so does its draw after "Try again" once the range is widened there again',
          widened && retried && !!drawnForRetry && heldForRetry > 0 && afterRetry.settings.length === 0 &&
            afterRetry.discover.length === likers.length && sameAs(drawnForRetry, afterRetry) &&
            here.errors.length === 0 && there.errors.length === 0,
          (widened ? '' : 'the range did not move there alone; ') + (heldForRetry > 0 ? '' : 'no read of the account was held; ') +
            'drawn: ' + (drawnForRetry ? said(drawnForRetry) : retried ? 'not drawn again' : 'no "Try again" to press') +
            '; reload: ' + said(afterRetry) + errorsSaid());

        // Put away before its list came, as 03-matches puts it away: the
        // first subscription's deliveries held with the browser online, so
        // nothing is said to fail, then `pagehide`; the range narrowed again
        // there while the page is away; then `visibilitychange`, on which the
        // page subscribes again, and `pageshow`. The first draw is read
        // before `pageshow`, and compared with a load of the page without the
        // hold.
        await hp.goto(base + '/matches.html?e2ehold=1', { waitUntil: 'domcontentloaded' });
        // Subscribed, and nothing delivered, said to fail or drawn.
        const waiting = await becomes(function () {
          return window.__e2eWaiting === true &&
            document.getElementById('list-error').classList.contains('hidden') &&
            document.getElementById('likes-card').classList.contains('hidden');
        });
        await hp.evaluate(function () {
          window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        });
        const narrowedAway = await rangeThere(18);
        await holdReads();
        await hp.evaluate(function () { document.dispatchEvent(new Event('visibilitychange')); });
        const drawnRestored = (await becomes(function () {
          return !document.getElementById('likes-card').classList.contains('hidden') &&
            document.getElementById('likes-body').children.length > 0;
        })) && await panelNow();
        const heldRestored = await readsHeld();
        await hp.evaluate(function () {
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        const afterRestore = await reloaded(true);
        t.check('and so does its first draw on a page the back-forward cache hands back before its list came, once the range is narrowed there while it was away',
          waiting && narrowedAway && !!drawnRestored && heldRestored > 0 && afterRestore.discover.length === 0 &&
            afterRestore.settings.length === likers.length && sameAs(drawnRestored, afterRestore) &&
            here.errors.length === 0 && there.errors.length === 0,
          (waiting ? '' : 'the list delivered, failed or drew the panel before the page was put away; ') +
            (narrowedAway ? '' : 'the range did not move there alone; ') + (heldRestored > 0 ? '' : 'no read of the account was held; ') +
            'drawn: ' + (drawnRestored ? said(drawnRestored) : 'never drawn') + '; load: ' + said(afterRestore) + errorsSaid());

        // What the re-read costs. renderLikes says one more read of
        // users/{uid} for each draw that reads the account again, on Premium
        // alone. 10-firebase counted no reads before this; this counts them
        // as the store suite's cost specs do (store-tests/harness.js
        // noteRead), every get() and what it returned, here at the SDK the
        // page loaded, so a read the store makes inside itself is counted as
        // well as the re-read. Nothing on the page listens to users/{uid}, so
        // the server answers each get() of it: counted instead by the Listen
        // targets the page asked the server for, the same draws named
        // users/{uid} as often. The same draw, "Try again" on a page loaded
        // plainly, is counted on Premium and then on Free, which the panel
        // draws without reading the account again, written into users/{uid}
        // as a switch on another device writes it.
        const accountReads = function (from) {
          return hp.evaluate(function (args) {
            const reads = window.__e2eReads.slice(args.from).filter(function (read) {
              return read.path === 'users/' + args.uid;
            });
            return { reads: reads.length, server: reads.filter(function (read) { return read.server; }).length };
          }, { from: from, uid: likedWho.uid });
        };
        const retryCounted = async function () {
          await markPanel();
          const from = await hp.evaluate(function () { return window.__e2eReads.length; });
          here.expectConsoleError(/conversation list stopped/);
          await hp.evaluate(function () { window.__e2eStopList(); });
          const pressed = await hp.locator('#list-retry').click({ timeout: 5000 })
            .then(function () { return true; }, function () { return false; });
          const drawn = pressed && await drawnAgain();
          here.expectConsoleError(null);
          return Object.assign({ drawn: drawn }, await accountReads(from));
        };
        const onPremium = await retryCounted();
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + likedWho.uid +
          '?updateMask.fieldPaths=plan&updateMask.fieldPaths=planSince',
          { fields: { plan: { stringValue: 'free' }, planSince: { nullValue: null } } });
        const freeLoaded = (await reloaded()).locked;
        const onFree = await retryCounted();
        t.check('and a draw that reads the account again costs one read of users/{uid} more, on Premium alone, each answered by the server',
          onPremium.drawn && freeLoaded && onFree.drawn && onPremium.server === onPremium.reads &&
            onFree.server === onFree.reads && onPremium.reads - onFree.reads === 1 &&
            here.errors.length === 0 && there.errors.length === 0,
          'Premium ' + JSON.stringify(onPremium) + ', Free ' + (freeLoaded ? '' : '(never locked) ') + JSON.stringify(onFree) + errorsSaid());
      } finally {
        await there.context.close();
        await here.context.close();
      }

      /**
       * Sign in through auth.html as an account made in the Auth emulator.
       * @param {string} address its email; the password is the spec's own
       * @returns {Promise<void>}
       */
      async function signInThroughForm(address) {
        await page.goto(base + '/auth.html', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#auth-form');
        await page.fill('#input-email', address);
        await page.fill('#input-password', password);
        await page.click('#submit-btn');
        await page.waitForURL(function (url) { return !h.pageUrl('auth').test(url.href); });
      }
    } finally {
      // Every page here talks to the emulators through this server, and one
      // left on /matches holds a Firestore Listen channel open through it.
      // Stopped under that page, the server cut the channel mid-request, and
      // Chromium logged the requests it cut as failed resources after this
      // spec had returned, 4 to 18 ms after, in four runs out of four: a race
      // with the runner's closing no-errors check, since e2e/run.js closes the
      // context only after that check. So every page still on this server
      // leaves it before the server goes.
      for (const open of ctx.session.context.pages()) {
        if (open.url().indexOf(base + '/') !== 0) continue;
        // Caught, so that a navigation failing here cannot replace whatever
        // error brought the spec to this finally.
        await open.goto('about:blank').catch(function () {});
      }
      const left = ctx.session.context.pages().map(function (open) { return open.url(); })
        .filter(function (url) { return url.indexOf(base + '/') === 0; });
      t.check('no page is left on this spec\'s server when it stops, to be cut off mid-request',
        left.length === 0, left.map(function (url) { return url.replace(base, ''); }).join(' '));
      await server.stop();
    }
  }
};
