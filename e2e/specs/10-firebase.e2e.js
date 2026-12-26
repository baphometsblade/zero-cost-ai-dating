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

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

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
 * Count the reads Firestore bills a page's listeners, from the traffic a
 * server of this spec forwards to the emulator (harness.startServer's
 * `watch`). The listeners share one Listen channel: what the page posts on it
 * adds and removes targets, one for each query, and its answer streams the
 * documents each target is sent. Firestore bills a read for each document a
 * target is sent, so a new target with nothing to resume from pays for every
 * document in its result, and one that goes on pays for what changes. The
 * emulator answers a change by sending a target's whole result again, where
 * production sends what changed, so a document sent again unchanged (the same
 * name and update time) to the same target is not counted. A target added
 * with a resume token, as the SDK adds one again when its channel reconnects,
 * is held to what the last target on the same query was sent.
 * @returns {{watch:Function, mark:function():number, since:function(number):string[]}}
 *   `since(mark())` is the path of each document read after the mark, in order
 */
function listenReads() {
  const reads = [];
  const channels = Object.create(null);  // a channel's SID -> its targets
  const lastSent = Object.create(null);  // a query -> { path: update time } it was sent
  const pathOf = function (name) {
    return String(name || '').replace(/^projects\/[^/]+\/databases\/[^/]+\/documents\//, '');
  };
  // The answer is frames, each its length, a newline and a JSON array. The
  // decoder holds back a character split between two pieces of it.
  const frames = function (onFrame) {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    return function (chunk) {
      buffer += decoder.write(chunk);
      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline === -1) return;
        const length = Number(buffer.slice(0, newline));
        if (!isFinite(length)) {
          buffer = '';
          return;
        }
        if (buffer.length < newline + 1 + length) return;
        const json = buffer.slice(newline + 1, newline + 1 + length);
        buffer = buffer.slice(newline + 1 + length);
        try { onFrame(JSON.parse(json)); } catch (err) { /* not a frame this counts */ }
      }
    };
  };
  const heard = function (channel, frame) {
    (Array.isArray(frame) ? frame : []).forEach(function (entry) {
      const payload = entry && entry[1];
      if (!Array.isArray(payload)) return;
      // The first answer on a channel names it, and the targets added before
      // that are its own.
      if (payload[0] === 'c' && payload[1]) {
        channels[payload[1]] = channel;
        return;
      }
      const change = payload[0] && payload[0].documentChange;
      if (!change || !change.document) return;
      const path = pathOf(change.document.name);
      const version = change.document.updateTime || '';
      (change.targetIds || []).forEach(function (id) {
        const target = channel.targets[id] || (channel.targets[id] = { query: '?', sent: Object.create(null) });
        if (target.sent[path] === version) return;
        target.sent[path] = version;
        (lastSent[target.query] = lastSent[target.query] || Object.create(null))[path] = version;
        reads.push(path);
      });
    });
  };
  return {
    watch: function (url, body) {
      if (url.indexOf('/google.firestore.v1.Firestore/Listen/channel') !== 0) return null;
      const sid = (/[?&]SID=([^&]+)/.exec(url) || [])[1];
      const channel = (sid && channels[sid]) || { targets: Object.create(null) };
      if (sid) channels[sid] = channel;
      // A post is a form: each `reqN___data__` field one request, as JSON.
      String(body).split('&').forEach(function (pair) {
        const at = pair.indexOf('=');
        if (at === -1 || !/^req\d+___data__$/.test(pair.slice(0, at))) return;
        let request = null;
        try {
          request = JSON.parse(decodeURIComponent(pair.slice(at + 1).replace(/\+/g, ' ')));
        } catch (err) {
          return;
        }
        const add = request && request.addTarget;
        if (!add) return;
        const query = JSON.stringify(add.query || add.documents || null);
        channel.targets[add.targetId] = {
          query: query,
          sent: Object.assign(Object.create(null), add.resumeToken || add.readTime ? lastSent[query] : null)
        };
      });
      return frames(function (frame) { heard(channel, frame); });
    },
    mark: function () { return reads.length; },
    since: function (mark) { return reads.slice(mark); }
  };
}

/**
 * Count the writes Firestore bills a page, from the traffic a server of this
 * spec forwards to the emulator (harness.startServer's `watch`). The SDK sends
 * them on its Write channel, whose posts are forms as the Listen channel's
 * are: each `reqN___data__` field one request, as JSON, and each entry in a
 * request's `writes` one document written, which is one write billed. A
 * transaction commits on a request of its own (`…:commit`), with the same
 * `writes` in its body. A write is counted as it is sent, whatever the server
 * answers, so a check that uses this reads the stored document as well.
 * @returns {{watch:Function, mark:function():number, since:function(number):Object[]}}
 *   `since(mark())` is each write sent after the mark, in order, as the path
 *   of its document and the field paths its mask names, backquotes taken off
 */
function writesMade() {
  const writes = [];
  const pathOf = function (name) {
    return String(name || '').replace(/^projects\/[^/]+\/databases\/[^/]+\/documents\//, '');
  };
  const heard = function (request) {
    ((request && request.writes) || []).forEach(function (write) {
      const name = (write.update && write.update.name) || write.delete || (write.transform && write.transform.document);
      writes.push({
        path: pathOf(name),
        mask: ((write.updateMask && write.updateMask.fieldPaths) || []).map(function (field) {
          return String(field).replace(/`/g, '');
        })
      });
    });
  };
  return {
    watch: function (url, body) {
      if (url.indexOf('/google.firestore.v1.Firestore/Write/channel') === 0) {
        String(body).split('&').forEach(function (pair) {
          const at = pair.indexOf('=');
          if (at === -1 || !/^req\d+___data__$/.test(pair.slice(0, at))) return;
          try {
            heard(JSON.parse(decodeURIComponent(pair.slice(at + 1).replace(/\+/g, ' '))));
          } catch (err) {
            // Not a request this counts.
          }
        });
      } else if (/:commit$/.test(url.split('?')[0])) {
        try {
          heard(JSON.parse(String(body)));
        } catch (err) {
          // Not a commit this counts.
        }
      }
      return null;
    },
    mark: function () { return writes.length; },
    since: function (mark) { return writes.slice(mark); }
  };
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
      await h.formReady(page, '#auth-form');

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
      // A Google credential signed in on the sign-in page, which then goes on
      // to Settings by itself. The answer is awaited on the sign-in page, and
      // the page can be on its way before that answer is back: a read still
      // waiting on a page as it goes is cut off ("Execution context was
      // destroyed", twice in seven runs against the emulators). So a read cut
      // off that way asks Settings, once there, who is signed in.
      const googleSignIn = async function (tab, idToken) {
        const said = await tab.evaluate(function (token) {
          return window.ZC.auth.ready.then(function () {
            return window.ZC.firebase.auth.signInWithCredential(window.firebase.auth.GoogleAuthProvider.credential(token));
          }).then(function (made) { return made.user.uid; }, function (err) { return 'refused: ' + (err && (err.code || err.message)); });
        }, idToken).catch(function (err) {
          if (/Execution context was destroyed/.test(String(err && err.message))) return null;
          throw err;
        });
        await tab.waitForURL(h.pageUrl('settings'));
        await settingsReady(tab);
        return said || tab.evaluate(function () {
          const user = window.ZC.firebase.auth.currentUser;
          return user ? user.uid : 'no one signed in';
        });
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
      await page.waitForURL(h.pageUrl('swipe'));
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
      await h.formReady(page, '#auth-form');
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
      await h.formReady(page, '#auth-form');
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

      await h.formReady(page, '#auth-form');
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

      /* ---- signing in says the account is around, on its projection too ---- */

      // The touch that says an account is around is two writes, users/{uid}
      // and then discovery/{uid}, the projection every other deck walks newest
      // first and ranks by, and it is held to one every five minutes by a
      // stamp each page reads from localStorage (touchActive in data-store.js).
      // The stamp was saved as the touch went out, and the sign-in page leaves
      // as soon as the sign-in resolves, without waiting for the touch it
      // started: the projection write, which goes out only once the first is
      // acknowledged, never did, and the deck the page went to was inside the
      // five minutes, as was every page for five minutes after it. Measured
      // against the emulators, a sign-in on a browser with no stamp left
      // discovery/{uid}.lastActiveAt as it was three runs out of three,
      // through the deck and two more page loads. Sessions of their own, with
      // no stamp, sign in to an account of its own whose documents say it was
      // last active on 1 August, as a session long over left them.
      const visitEmail = 'e2e-visit-' + Date.now() + '@example.com';
      const visitMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: visitEmail, password: password, returnSecureToken: true });
      const visitWho = { uid: visitMade.body && visitMade.body.localId, name: 'Vida Visiting', age: 33, gender: 'woman' };
      const visitSeed = async function () {
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + visitWho.uid, { fields: encodeFields(discoveryDoc(visitWho)) });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + visitWho.uid,
          { fields: encodeFields(Object.assign(userDoc(visitWho), { email: visitEmail })) });
      };
      // Signed in through the form, which goes on to the deck. What it gives
      // back is the page's clock as Sign in is pressed and the moment the
      // deck's page began. `arrived` runs as the deck's page comes, before it
      // has loaded.
      const visitDeck = async function (device, arrived) {
        await device.page.goto(base + '/auth.html', { waitUntil: 'domcontentloaded' });
        await h.formReady(device.page, '#auth-form');
        await device.page.fill('#input-email', visitEmail);
        await device.page.fill('#input-password', password);
        const pressed = await device.page.evaluate(function () { return Date.now(); });
        await device.page.click('#submit-btn');
        await device.page.waitForURL(h.pageUrl('dashboard'), { waitUntil: 'commit' });
        if (arrived) await arrived();
        const began = await device.page.evaluate(function () { return performance.timeOrigin; });
        await device.page.waitForSelector('#deck-stack .swipe-card');
        return { pressed: pressed, began: began };
      };
      // Each document's lastActiveAt once it is dated `since` or later, or as
      // it last read after ten seconds of asking.
      const visitStamps = async function (since) {
        const dated = function (doc) { return Date.parse(doc.lastActiveAt) >= since; };
        const own = await awaitDoc('users/' + visitWho.uid, dated, 10000);
        const shown = await awaitDoc('discovery/' + visitWho.uid, dated, 10000);
        return { users: own && own.lastActiveAt, discovery: shown && shown.lastActiveAt };
      };
      const visitFresh = function (stamps, since) {
        return [stamps.users, stamps.discovery].every(function (stamp) { return Date.parse(stamp) >= since; });
      };
      const visitSaid = function (device) {
        return device.errors.length ? '; ' + device.errors.slice(0, 2).join(' | ') : '';
      };

      await visitSeed();
      const visiting = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      let visited = null;
      let visitedStamps = null;
      try {
        visited = await visitDeck(visiting);
        visitedStamps = await visitStamps(visited.pressed);
      } finally {
        await visiting.context.close();
      }
      t.check('signing in through the sign-in page refreshes lastActiveAt on discovery/{uid}, the projection other decks rank by, as well as on users/{uid}',
        visitFresh(visitedStamps, visited.pressed) && visiting.errors.length === 0,
        JSON.stringify({ stored: visitedStamps, pressed: new Date(visited.pressed).toISOString(),
          seeded: discoveryDoc(visitWho).lastActiveAt }) + visitSaid(visiting));

      // And when the sign-in page's touch does not land at all. Every write it
      // sends is held at the network until the deck's page has come, and the
      // page leaving cuts each one off, so none reaches Firestore; the deck,
      // inside the five minutes, has to write both documents itself. A touch
      // is dated as it starts, and the sign-in page starts its own before it
      // asks to leave, so stamps dated after the deck's page began are the
      // deck's. A held request is let go with fallback(), as above, and one
      // whose page has gone has nothing left to let go.
      await visitSeed();
      const unlanded = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const WRITE_CALL = function (url) { return url.pathname.indexOf('/google.firestore.v1.Firestore/Write/') === 0; };
      let releaseWrites = null;
      const writesHeld = new Promise(function (resolve) { releaseWrites = resolve; });
      const heldFrom = [];
      let cut = null;
      let cutStamps = null;
      try {
        await unlanded.page.route(WRITE_CALL, async function (route) {
          let from = '';
          try { from = new URL(route.request().frame().url()).pathname; } catch (err) { from = '(gone)'; }
          heldFrom.push(from);
          await writesHeld;
          await route.fallback().catch(function () { /* its page has gone */ });
        });
        cut = await visitDeck(unlanded, async function () {
          releaseWrites();
          await unlanded.page.unroute(WRITE_CALL);
        });
        cutStamps = await visitStamps(cut.began);
      } finally {
        releaseWrites();
        await unlanded.context.close();
      }
      t.check('and with every write the sign-in page sends held until it has gone, so that its touch never lands, the deck it goes to, inside the five minutes, refreshes both itself',
        visitFresh(cutStamps, cut.began) && unlanded.errors.length === 0,
        JSON.stringify({ held: heldFrom, stored: cutStamps, deckBegan: new Date(cut.began).toISOString(),
          seeded: discoveryDoc(visitWho).lastActiveAt }) + visitSaid(unlanded));

      // And when half of it lands: the users/{uid} write answered, and the
      // discovery/{uid} write, which goes out only after that answer, sent and
      // cut off with the page. A stamp saved on the first answer stands for a
      // touch whose projection half went with the page, and the two checks
      // above do not reliably see it: against the emulators the sign-in page
      // mostly leaves before the first answer comes back, and above, nothing
      // it sends is answered at all. With the stamp saved as the users/{uid}
      // update was acknowledged, the second passed six runs out of six and the
      // first five out of six, failing the one run in which that answer came
      // back before the page had gone. It is the order a sign-in takes
      // whenever the host answers the navigation about one Firestore round
      // trip later than this server does, so it is made here: the navigation
      // to the deck is held until the sign-in page has sent its discovery/{uid}
      // write, which took 12 to 53 ms, and that write is held until the page
      // has gone, then dropped. The write being seen is part of the check,
      // since setLastActive sends it only once the first has been answered.
      // With the stamp saved on the first answer, and with it saved as the
      // touch went out, as before, discovery/{uid} kept its seeded date six
      // runs out of six and four out of four, and users/{uid} the sign-in
      // page's time, 36 to 56 ms before the deck's page began: the deck was
      // inside the five minutes and wrote nothing.
      await visitSeed();
      const halfLanded = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const DECK_PAGE = h.pageUrl('dashboard');
      // The page a Write-channel request came from when it is the sign-in
      // page's discovery/{uid} write, told by that page and by the document its
      // decoded body names, and '' for any other.
      const projectionFromSignIn = function (request) {
        let from = '';
        try { from = new URL(request.frame().url()).pathname; } catch (err) { return ''; }
        let body = request.postData() || '';
        try { body = decodeURIComponent(body.replace(/\+/g, ' ')); } catch (err) { /* read as sent */ }
        return h.pageUrl('auth').test(from) && body.indexOf('documents/discovery/' + visitWho.uid) !== -1 ? from : '';
      };
      let projectionSent = null;
      const projectionSeen = new Promise(function (resolve) { projectionSent = resolve; });
      let releaseProjection = null;
      const projectionHeld = new Promise(function (resolve) { releaseProjection = resolve; });
      const heldProjection = [];
      let deckHeld = null;
      let half = null;
      let halfStamps = null;
      try {
        await halfLanded.page.route(WRITE_CALL, async function (route) {
          const from = projectionFromSignIn(route.request());
          if (!from) {
            await route.fallback().catch(function () { /* its page has gone */ });
            return;
          }
          heldProjection.push(from);
          projectionSent();
          await projectionHeld;
          await route.abort().catch(function () { /* its page has gone */ });
        });
        await halfLanded.page.route(DECK_PAGE, async function (route) {
          const asked = Date.now();
          const sent = await Promise.race([
            projectionSeen.then(function () { return true; }),
            new Promise(function (resolve) { setTimeout(resolve, 10000, false); })
          ]);
          deckHeld = { ms: Date.now() - asked, untilProjectionSent: sent };
          await route.fallback().catch(function () { /* the session has closed */ });
        });
        half = await visitDeck(halfLanded, async function () {
          releaseProjection();
          await halfLanded.page.unroute(WRITE_CALL);
          await halfLanded.page.unroute(DECK_PAGE);
        });
        halfStamps = await visitStamps(half.began);
      } finally {
        releaseProjection();
        await halfLanded.context.close();
      }
      t.check('and with the sign-in page\'s users/{uid} write answered and its discovery/{uid} write held until it has gone, the deck it goes to, inside the five minutes, refreshes both itself',
        heldProjection.length > 0 && visitFresh(halfStamps, half.began) && halfLanded.errors.length === 0,
        JSON.stringify({ held: heldProjection, deckHeld: deckHeld, stored: halfStamps,
          deckBegan: new Date(half.began).toISOString(), seeded: discoveryDoc(visitWho).lastActiveAt }) + visitSaid(halfLanded));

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
        await h.formReady(rpage, '#auth-form');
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
        await h.formReady(hpage, '#auth-form');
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

      /* ---- a reply that lands as the other person ends the conversation ---- */

      // An unmatch reads the conversation, deletes what it found, and then
      // deletes the match, and the rules take a message for as long as the
      // match is there. A reply stored in between was left under the deleted
      // match, where nobody could read or delete it, and the store resolved,
      // so this page said "Message sent." and kept the box empty. Here the
      // reply goes from the composer, its write reaches the server, and its
      // answer is held while the other person's unmatch deletes the
      // conversation's one message and then the match, as the emulator's
      // owner, until the page has said the conversation ended; then it is let
      // go. Run on the code before round 31's fix, the page said "Message
      // sent.", the box was empty and the reply was stored under the deleted
      // match. A session of its own, with an account of its own.
      const landEmail = 'e2e-landing-' + Date.now() + '@example.com';
      const landMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: landEmail, password: password, returnSecureToken: true });
      const lander = { uid: landMade.body && landMade.body.localId, name: 'Lou Landing', age: 31, gender: 'man' };
      const landOther = CANDIDATES[1];
      const landPair = [lander.uid, landOther.uid].sort().join('_');
      const LANDING = 'Wait, one more thing';
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + lander.uid, { fields: encodeFields(discoveryDoc(lander)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + lander.uid,
        { fields: encodeFields(Object.assign(userDoc(lander), { email: landEmail })) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + landPair, { fields: encodeFields({
        id: landPair, users: [lander.uid, landOther.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
        lastMessage: 'Coffee on Sunday?', lastMessageAt: '2026-08-02T00:00:01.000Z', unread: { [lander.uid]: 0, [landOther.uid]: 0 }
      }) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + landPair + '/messages/m1', { fields: encodeFields({
        id: 'm1', from: landOther.uid, text: 'Coffee on Sunday?', createdAt: '2026-08-02T00:00:01.000Z'
      }) });
      const landing = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const landPage = landing.page;
      const landSeen = { said: [], box: null, ended: false, stored: [] };
      try {
        await landPage.goto(base + '/auth.html?next=' + encodeURIComponent('/matches.html?m=' + landPair), { waitUntil: 'domcontentloaded' });
        await landPage.waitForSelector('#auth-form');
        await landPage.fill('#input-email', landEmail);
        await landPage.fill('#input-password', password);
        await landPage.click('#submit-btn');
        await landPage.waitForURL(h.pageUrl('matches'));
        await landPage.waitForFunction(function () {
          return /Coffee on Sunday\?/.test((document.getElementById('chat-log') || {}).textContent || '');
        }, null, { timeout: 15000 });
        // Every sentence the status line says, and the reply's write: let
        // through to the server, its answer held until `release`.
        await landPage.evaluate(function (pair) {
          const status = document.getElementById('chat-status');
          const said = [];
          const observer = new MutationObserver(function () { said.push(status.textContent); });
          observer.observe(status, { childList: true, characterData: true, subtree: true });
          const proto = Object.getPrototypeOf(window.ZC.firebase.db.collection('matches').doc(pair));
          const realSet = proto.set;
          let release = null;
          const gate = new Promise(function (resolve) { release = resolve; });
          const probe = { said: said, stored: false, release: release };
          proto.set = function () {
            const out = realSet.apply(this, arguments);
            if (this.path.indexOf('matches/' + pair + '/messages/') !== 0) return out;
            return out.then(function (value) {
              probe.stored = true;
              return gate.then(function () { return value; });
            });
          };
          probe.restore = function () {
            proto.set = realSet;
            observer.disconnect();
          };
          window.__zcLanding = probe;
        }, landPair);
        await landPage.fill('#chat-input', LANDING);
        await landPage.press('#chat-input', 'Enter');
        await landPage.waitForFunction(function () { return window.__zcLanding.stored; }, null, { timeout: 10000 });
        await emulator(FIRESTORE, 'DELETE', DOCS + '/matches/' + landPair + '/messages/m1');
        await emulator(FIRESTORE, 'DELETE', DOCS + '/matches/' + landPair);
        landSeen.ended = await landPage.waitForSelector('#chat-ended', { timeout: 10000 })
          .then(function () { return true; }, function () { return false; });
        await landPage.evaluate(function () { window.__zcLanding.release(); });
        await landPage.waitForFunction(function () {
          const send = document.getElementById('chat-send');
          return !!send && !send.hasAttribute('aria-busy');
        }, null, { timeout: 10000 }).catch(function () { /* reported by the check */ });
        Object.assign(landSeen, await landPage.evaluate(function () {
          const probe = window.__zcLanding;
          probe.restore();
          return { said: probe.said.slice(), box: document.getElementById('chat-input').value };
        }));
        const answer = await emulator(FIRESTORE, 'GET', DOCS + '/matches/' + landPair + '/messages');
        landSeen.stored = ((answer.body && answer.body.documents) || []).map(function (d) { return decodeFields(d.fields).text; });
      } catch (err) {
        landSeen.error = String(err && err.message || err).split('\n')[0];
      } finally {
        // Off this spec's server before it stops: see the end of the spec.
        await landPage.goto('about:blank').catch(function () {});
        await landing.context.close();
      }
      t.check('a reply that lands as the other person ends the conversation is not said to be sent: its words are back in the box and nothing of it is stored',
        !landSeen.error && landSeen.ended && landSeen.said.indexOf('Message sent.') === -1 && landSeen.box === LANDING &&
          landSeen.stored.length === 0 && landing.errors.length === 0,
        (landSeen.error ? landSeen.error + '; ' : '') + (landing.errors.length ? landing.errors[0] + '; ' : '') +
          'ended ' + landSeen.ended + '; said ' + JSON.stringify(landSeen.said) + '; box ' + JSON.stringify(landSeen.box) +
          '; stored ' + JSON.stringify(landSeen.stored));

      /* ---- "Block and unmatch" as the other person ends the conversation ---- */

      // Two people ending one conversation at once each read the match, record
      // their pass and look at the conversation before deleting the match, so
      // the slower delete lands on a match already gone, which the rules
      // refuse. The store rejected with that refusal, and this page said "That
      // did not go through. Please try again." and returned before saving the
      // block "Block and unmatch" had asked for. Measured in round 31 with both
      // people choosing it at once: the slower page saved no block in 4 of 4
      // tries at 1280x800, and at 390x844 in each of the 3 tries with the
      // clicks 0 to 40 ms apart (the 3 at 80 to 300 ms apart saved both
      // blocks). Here the page's unmatch is held at that point: its pass
      // reaches the server and its answer is held while the other person's end
      // lands, as the emulator's owner (their pass, the conversation's one
      // message, then the match), and is then let go. Run on the code before
      // round 31's fix, the page said "That did not go through. Please try
      // again." and users/{uid}.blocked stayed empty. A session of its own,
      // with an account of its own.
      const blockEmail = 'e2e-block-race-' + Date.now() + '@example.com';
      const blockMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: blockEmail, password: password, returnSecureToken: true });
      const blocker = { uid: blockMade.body && blockMade.body.localId, name: 'Bea Blocking', age: 29, gender: 'woman' };
      const blockOther = CANDIDATES[2];
      const blockPair = [blocker.uid, blockOther.uid].sort().join('_');
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + blocker.uid, { fields: encodeFields(discoveryDoc(blocker)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + blocker.uid,
        { fields: encodeFields(Object.assign(userDoc(blocker), { email: blockEmail })) });
      const likeDoc = function (from, to) {
        return { fields: encodeFields({ id: from + '_' + to, from: from, to: to, action: 'like', createdAt: '2026-08-02T00:00:00.000Z' }) };
      };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/swipes/' + blocker.uid + '_' + blockOther.uid, likeDoc(blocker.uid, blockOther.uid));
      await emulator(FIRESTORE, 'PATCH', DOCS + '/swipes/' + blockOther.uid + '_' + blocker.uid, likeDoc(blockOther.uid, blocker.uid));
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + blockPair, { fields: encodeFields({
        id: blockPair, users: [blocker.uid, blockOther.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
        lastMessage: 'Coffee on Sunday?', lastMessageAt: '2026-08-02T00:00:01.000Z', unread: { [blocker.uid]: 0, [blockOther.uid]: 0 }
      }) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + blockPair + '/messages/m1', { fields: encodeFields({
        id: 'm1', from: blockOther.uid, text: 'Coffee on Sunday?', createdAt: '2026-08-02T00:00:01.000Z'
      }) });
      const blocking = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const blockPage = blocking.page;
      const blockSeen = { toasts: [], blocked: null, match: null };
      try {
        await blockPage.goto(base + '/auth.html?next=' + encodeURIComponent('/matches.html?m=' + blockPair), { waitUntil: 'domcontentloaded' });
        await blockPage.waitForSelector('#auth-form');
        await blockPage.fill('#input-email', blockEmail);
        await blockPage.fill('#input-password', password);
        await blockPage.click('#submit-btn');
        await blockPage.waitForURL(h.pageUrl('matches'));
        await blockPage.waitForFunction(function () {
          return /Coffee on Sunday\?/.test((document.getElementById('chat-log') || {}).textContent || '');
        }, null, { timeout: 15000 });
        // Every toast as it is shown, and the unmatch's pass: let through to
        // the server, its answer held until `release`.
        await blockPage.evaluate(function (passId) {
          const proto = Object.getPrototypeOf(window.ZC.firebase.db.collection('swipes').doc(passId));
          const realSet = proto.set;
          let release = null;
          const gate = new Promise(function (resolve) { release = resolve; });
          const probe = { toasts: [], stored: false, release: release };
          proto.set = function () {
            const out = realSet.apply(this, arguments);
            if (this.path !== 'swipes/' + passId) return out;
            return out.then(function (value) {
              probe.stored = true;
              return gate.then(function () { return value; });
            });
          };
          const observer = new MutationObserver(function () {
            document.querySelectorAll('.toast-host .toast').forEach(function (node) {
              if (node.__zcSeen) return;
              node.__zcSeen = true;
              probe.toasts.push((node.textContent || '').replace(/[\u2066-\u2069]/g, '').trim());
            });
          });
          observer.observe(document.body, { childList: true, subtree: true });
          probe.restore = function () {
            proto.set = realSet;
            observer.disconnect();
          };
          window.__zcBlockRace = probe;
        }, blocker.uid + '_' + blockOther.uid);
        await blockPage.click('#chat-menu');
        await h.clickModalAction(blockPage, 'Block and unmatch');
        await blockPage.waitForFunction(function () {
          const title = document.querySelector('.modal-backdrop .modal-title');
          return !!title && title.textContent.indexOf('Block ') === 0;
        }, null, { timeout: 5000 });
        await h.waitOutRun(blockPage);
        await h.clickModalAction(blockPage, 'Block and unmatch');
        await blockPage.waitForFunction(function () { return window.__zcBlockRace.stored; }, null, { timeout: 10000 });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/swipes/' + blockOther.uid + '_' + blocker.uid, { fields: encodeFields({
          id: blockOther.uid + '_' + blocker.uid, from: blockOther.uid, to: blocker.uid, action: 'pass', createdAt: new Date().toISOString()
        }) });
        await emulator(FIRESTORE, 'DELETE', DOCS + '/matches/' + blockPair + '/messages/m1');
        await emulator(FIRESTORE, 'DELETE', DOCS + '/matches/' + blockPair);
        await blockPage.evaluate(function () { window.__zcBlockRace.release(); });
        await blockPage.waitForFunction(function () {
          return window.__zcBlockRace.toasts.some(function (line) {
            return / is blocked and the match is gone\.$|did not go through|block did not save/.test(line);
          });
        }, null, { timeout: 10000 }).catch(function () { /* reported by the check */ });
        blockSeen.toasts = await blockPage.evaluate(function () {
          const probe = window.__zcBlockRace;
          probe.restore();
          return probe.toasts.slice();
        });
        const mine = await emulator(FIRESTORE, 'GET', DOCS + '/users/' + blocker.uid);
        blockSeen.blocked = mine.body && mine.body.fields ? decodeFields(mine.body.fields).blocked : null;
        blockSeen.match = (await emulator(FIRESTORE, 'GET', DOCS + '/matches/' + blockPair)).status;
      } catch (err) {
        blockSeen.error = String(err && err.message || err).split('\n')[0];
      } finally {
        // Off this spec's server before it stops: see the end of the spec.
        await blockPage.goto('about:blank').catch(function () {});
        await blocking.context.close();
      }
      t.check('"Block and unmatch" as the other person ends the conversation still ends it and saves the block: the page says they are blocked, not that it did not go through',
        !blockSeen.error && blockSeen.toasts.indexOf(blockOther.name + ' is blocked and the match is gone.') !== -1 &&
          !blockSeen.toasts.some(function (line) { return /did not go through/.test(line); }) &&
          Array.isArray(blockSeen.blocked) && blockSeen.blocked.indexOf(blockOther.uid) !== -1 &&
          blockSeen.match === 404 && blocking.errors.length === 0,
        (blockSeen.error ? blockSeen.error + '; ' : '') + (blocking.errors.length ? blocking.errors[0] + '; ' : '') +
          'toasts ' + JSON.stringify(blockSeen.toasts) + '; blocked ' + JSON.stringify(blockSeen.blocked) +
          '; match ' + blockSeen.match);

      /* ---- a long conversation ended while both people have it open ---- */

      // A page with a conversation open listens to its newest 200 messages.
      // Ending a longer one deleted its messages in id order, 200 at a time,
      // and the ids the SDK makes are random, so each batch took messages out
      // of the middle of both people's windows and the server filled them
      // again from further back: the page drew each such delivery as history
      // that had changed, and announced what it had not drawn before as new.
      // Measured in round 31 with 450 messages, open on both people's pages,
      // the one ending it choosing Unmatch: their page said "44 new messages
      // from" the other person and then "3 new messages from" them, and the
      // other person's said "New message from" them for 44 old messages, one
      // at a time, and wrote markRead for each, which the rules refuse once
      // the match has gone. Now the page ending it stops listening first, the
      // unmatch deletes oldest first, and a delivery announces nothing
      // stamped at or before a message the page had drawn and the delivery
      // leaves out, which is all a window filled from below brings.
      // Here two accounts of their own, Ana and Ben, each in a session of
      // their own, have 450 messages under ids made the way the SDK makes
      // them, and Ana ends it from the menu. The store's listener and
      // markRead are wrapped before the conversation is opened, to count
      // what reaches each page. Run with the purge in id order again, Ben's
      // page drew 87 messages it had not drawn; with the stop taken out,
      // Ana's took 2 deliveries once she had confirmed.
      const purgeAt = Date.now();
      const purgeAna = { email: 'e2e-purge-ana-' + purgeAt + '@example.com', name: 'Ana Ending', age: 31, gender: 'woman' };
      const purgeBen = { email: 'e2e-purge-ben-' + purgeAt + '@example.com', name: 'Ben Watching', age: 33, gender: 'man' };
      const purgeCal = { uid: 'e2e-purge-cal', name: 'Cal of an Old Page', age: 35, gender: 'man' };
      for (const who of [purgeAna, purgeBen]) {
        const made = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
          { email: who.email, password: password, returnSecureToken: true });
        who.uid = made.body && made.body.localId;
      }
      for (const who of [purgeAna, purgeBen, purgeCal]) {
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + who.uid, { fields: encodeFields(discoveryDoc(who)) });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + who.uid,
          { fields: encodeFields(Object.assign(userDoc(who), who.email ? { email: who.email } : {})) });
      }
      // A match, both likes and 450 messages a second apart, ids of twenty
      // characters from the SDK's alphabet, at random, as its `doc()` makes.
      // Message i is `a`'s where `isA(i)` says so, and without it every other
      // one is.
      const AUTO_ID = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
      const STORED = DOCS.slice('/v1/'.length);
      const seedLong = async function (a, b, isA) {
        const pair = [a.uid, b.uid].sort().join('_');
        const first = Date.now() - 2 * 3600 * 1000;
        const ids = [];
        const writes = [];
        const put = function (where, data) {
          writes.push({ update: { name: STORED + '/' + where, fields: encodeFields(data) } });
        };
        [[a, b], [b, a]].forEach(function (two) {
          const id = two[0].uid + '_' + two[1].uid;
          put('swipes/' + id, { id: id, from: two[0].uid, to: two[1].uid, action: 'like', createdAt: '2026-08-02T00:00:00.000Z' });
        });
        for (let i = 0; i < 450; i += 1) {
          let id = '';
          for (let j = 0; j < 20; j += 1) id += AUTO_ID.charAt(crypto.randomInt(AUTO_ID.length));
          ids.push(id);
          put('matches/' + pair + '/messages/' + id,
            { id: id, from: (isA ? isA(i) : i % 2) ? a.uid : b.uid, text: 'old message ' + i, createdAt: new Date(first + i * 1000).toISOString() });
        }
        put('matches/' + pair, {
          id: pair, users: [a.uid, b.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
          lastMessage: 'old message 449', lastMessageAt: new Date(first + 449 * 1000).toISOString(),
          unread: { [a.uid]: 0, [b.uid]: 0 }
        });
        for (let i = 0; i < writes.length; i += 400) {
          await emulator(FIRESTORE, 'POST', DOCS + ':commit', { writes: writes.slice(i, i + 400) });
        }
        return { pair: pair, ids: ids };
      };
      const anaBen = await seedLong(purgeAna, purgeBen);
      // The newest 200 all Ana's, so that none of Cal's messages is on screen
      // when the old page's purge below begins.
      const anaCal = await seedLong(purgeAna, purgeCal, function (i) { return i >= 250 || i % 2 === 1; });
      // What reaches the page, as an evaluate script: each delivery of the
      // store's listener, each markRead, each sentence of the status line and
      // each bubble drawn, with the phase it came in.
      const watchPurge = function () {
        const probe = { phase: 'open', deliveries: [], marks: [], said: [], drawn: [] };
        const store = window.ZC.store;
        const listen = store.listenMessages;
        store.listenMessages = function (matchId, cb) {
          return listen.call(store, matchId, function (list) {
            probe.deliveries.push({ phase: probe.phase, n: Array.isArray(list) ? list.length : -1 });
            return cb(list);
          });
        };
        const markRead = store.markRead;
        store.markRead = function () {
          probe.marks.push(probe.phase);
          return markRead.apply(store, arguments);
        };
        const status = document.getElementById('chat-status');
        new MutationObserver(function () {
          if (status.textContent) probe.said.push({ phase: probe.phase, text: status.textContent });
        }).observe(status, { childList: true, characterData: true, subtree: true });
        new MutationObserver(function (records) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              const text = node.nodeType === 1 && node.classList.contains('msg') ? node.querySelector('.msg-text') : null;
              if (text) probe.drawn.push({ phase: probe.phase, text: text.textContent });
            });
          });
        }).observe(document.getElementById('chat-log'), { childList: true });
        window.__zcPurge = probe;
      };
      const purgeSignIn = async function (session, who) {
        await session.page.goto(base + '/auth.html?next=' + encodeURIComponent('/matches.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(session.page, '#auth-form');
        await session.page.fill('#input-email', who.email);
        await session.page.fill('#input-password', password);
        await session.page.click('#submit-btn');
        await session.page.waitForURL(h.pageUrl('matches'));
      };
      // Open a conversation from its row, once its window is drawn and the
      // page has said so, and hand back the texts it drew.
      const openLong = async function (page, pair, other) {
        await page.waitForFunction(function (id) {
          return Array.prototype.some.call(document.querySelectorAll('.match-row'), function (row) { return row.dataset.matchId === id; });
        }, pair, { timeout: 15000 });
        await page.evaluate(function (id) {
          Array.prototype.filter.call(document.querySelectorAll('.match-row'), function (row) { return row.dataset.matchId === id; })[0].click();
        }, pair);
        await page.waitForFunction(function (opened) {
          return document.querySelectorAll('#chat-log .msg').length === 200 &&
            window.__zcPurge.said.some(function (line) { return line.text === opened; });
        }, 'Conversation with ' + other.name + ' opened.', { timeout: 15000 });
        await page.waitForTimeout(500);
        return page.evaluate(function () {
          return Array.prototype.map.call(document.querySelectorAll('#chat-log .msg .msg-text'), function (node) { return node.textContent; });
        });
      };
      const phase = function (page, name) {
        return page.evaluate(function (to) { window.__zcPurge.phase = to; }, name);
      };
      const goneFrom = async function (pair) {
        const deadline = Date.now() + 30000;
        for (;;) {
          const match = await emulator(FIRESTORE, 'GET', DOCS + '/matches/' + pair);
          const left = await emulator(FIRESTORE, 'GET', DOCS + '/matches/' + pair + '/messages?pageSize=1');
          const none = !((left.body && left.body.documents) || []).length;
          if ((match.status === 404 && none) || Date.now() > deadline) return match.status === 404 && none;
          await new Promise(function (resolve) { setTimeout(resolve, 200); });
        }
      };
      const ofPhase = function (list, name) { return list.filter(function (one) { return (one.phase || one) === name; }); };
      const saidNew = function (probe, name) {
        return ofPhase(probe.said, name).map(function (line) { return line.text; }).filter(function (text) { return /new message/i.test(text); });
      };
      const drawnAnew = function (probe, name, before) {
        return ofPhase(probe.drawn, name).map(function (one) { return one.text; })
          .filter(function (text, i, all) { return before.indexOf(text) === -1 && all.indexOf(text) === i; });
      };
      const anaSession = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const benSession = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const anaPage = anaSession.page;
      const benPage = benSession.page;
      const purged = {};
      try {
        await purgeSignIn(anaSession, purgeAna);
        await purgeSignIn(benSession, purgeBen);
        await anaPage.evaluate(watchPurge);
        await benPage.evaluate(watchPurge);
        await openLong(anaPage, anaBen.pair, purgeBen);
        const benBefore = await openLong(benPage, anaBen.pair, purgeAna);
        await anaPage.click('#chat-menu');
        await h.clickModalAction(anaPage, 'Unmatch');
        await anaPage.waitForFunction(function () {
          const title = document.querySelector('.modal-backdrop .modal-title');
          return !!title && title.textContent.indexOf('Unmatch ') === 0;
        }, null, { timeout: 5000 });
        await h.waitOutRun(anaPage);
        await phase(anaPage, 'end');
        await phase(benPage, 'end');
        await h.clickModalAction(anaPage, 'Unmatch');
        purged.gone = await goneFrom(anaBen.pair);
        await anaPage.waitForFunction(function () {
          return window.__zcPurge.said.some(function (line) { return / unmatched\.$/.test(line.text); });
        }, null, { timeout: 15000 }).catch(function () { /* reported by the check */ });
        purged.benEnded = await benPage.waitForSelector('#chat-ended', { timeout: 15000 })
          .then(function () { return true; }, function () { return false; });
        await anaPage.waitForTimeout(1500);
        const ana = await anaPage.evaluate(function () { return window.__zcPurge; });
        const ben = await benPage.evaluate(function () { return window.__zcPurge; });
        purged.ana = {
          deliveries: ofPhase(ana.deliveries, 'end').length, saidNew: saidNew(ana, 'end'), marks: ofPhase(ana.marks, 'end').length,
          said: ofPhase(ana.said, 'end').map(function (line) { return line.text; })
        };
        purged.ben = {
          deliveries: ofPhase(ben.deliveries, 'end').length, saidNew: saidNew(ben, 'end'), marks: ofPhase(ben.marks, 'end').length,
          anew: drawnAnew(ben, 'end', benBefore)
        };
        purged.anaErrors = anaSession.errors.slice();

        // A page that has not loaded this round's code still deletes in id
        // order. Here Ana has her conversation with Cal open, and another tab
        // of hers, as such a page, ends it: through the SDK, 200 messages at
        // a time read in id order and deleted, as unmatch read them, then the
        // match. Her window is filled again from further back, which is what
        // makes this check mean anything, and she must hear nothing about new
        // messages, and clear no counter. Run without the rule in
        // renderMessages that keeps those quiet, with every other message
        // Cal's, her page said "New message from" Cal for old messages and
        // wrote markRead 39 times. The newest 200 are hers now, so that none of
        // Cal's messages is on screen when the purge begins: the rule as
        // round 31 first wrote it, nothing stamped at or before the oldest
        // message its author had on screen, had nothing of Cal's to go by, and
        // her page said "New message from Cal of an Old Page: old message 246"
        // and wrote markRead once, with 92 messages drawn from below; with no
        // rule at all, it said "New message from" Cal for 50 old messages and
        // wrote markRead 50 times, with 100 drawn from below. The emulator's
        // owner deleting the 450 over REST instead, three commits sent at
        // once, left nothing to fill her window with in a run of this check.
        await phase(anaPage, 'open again');
        const calBefore = await openLong(anaPage, anaCal.pair, purgeCal);
        const oldTab = anaSession.watch(await anaSession.context.newPage());
        try {
          await oldTab.goto(base + '/matches.html', { waitUntil: 'load' });
          await oldTab.waitForFunction(function () { return !!(window.ZC && window.ZC.auth && window.ZC.auth.current); },
            null, { timeout: 15000 });
          await phase(anaPage, 'old end');
          purged.oldDeleted = await oldTab.evaluate(async function (pair) {
            const match = window.ZC.firebase.db.collection('matches').doc(pair);
            let deleted = 0;
            for (;;) {
              const snap = await match.collection('messages').limit(200).get();
              if (snap.empty) break;
              const batch = window.ZC.firebase.db.batch();
              snap.docs.forEach(function (doc) { batch.delete(doc.ref); });
              await batch.commit();
              deleted += snap.size;
              if (snap.size < 200) break;
            }
            await match.delete();
            return deleted;
          }, anaCal.pair);
        } finally {
          await oldTab.goto('about:blank').catch(function () {});
          await oldTab.close();
        }
        purged.calEnded = await anaPage.waitForSelector('#chat-ended', { timeout: 15000 })
          .then(function () { return true; }, function () { return false; });
        await anaPage.waitForTimeout(1500);
        const again = await anaPage.evaluate(function () { return window.__zcPurge; });
        purged.cal = {
          deliveries: ofPhase(again.deliveries, 'old end').length, saidNew: saidNew(again, 'old end'),
          marks: ofPhase(again.marks, 'old end').length, anew: drawnAnew(again, 'old end', calBefore)
        };
      } catch (err) {
        purged.error = String(err && err.message || err).split('\n')[0];
      } finally {
        // Off this spec's server before they stop: see the end of the spec.
        await anaPage.goto('about:blank').catch(function () {});
        await benPage.goto('about:blank').catch(function () {});
        await anaSession.context.close();
        await benSession.context.close();
      }
      const purgeSaid = function (one) {
        return one ? one.deliveries + ' deliveries, ' + one.marks + ' markRead, said ' + one.saidNew.length + ' about new messages' +
          (one.saidNew.length ? ' (' + JSON.stringify(one.saidNew.slice(0, 2)) + ')' : '') +
          (one.anew ? ', drew ' + one.anew.length + ' it had not drawn' + (one.anew.length ? ' (' + one.anew.slice(0, 3).join(', ') + ')' : '') : '') : 'nothing';
      };
      const calErrors = purged.anaErrors ? anaSession.errors.slice(purged.anaErrors.length) : anaSession.errors;
      t.check('a conversation longer than the live window, ended from its menu: the page ending it takes nothing from its listener once the end is confirmed, says nothing about new messages and clears no counter',
        !purged.error && purged.gone === true && !!purged.ana && purged.ana.deliveries === 0 && purged.ana.saidNew.length === 0 &&
          purged.ana.marks === 0 && purged.ana.said.indexOf(purgeBen.name + ' unmatched.') !== -1 &&
          !!purged.anaErrors && purged.anaErrors.length === 0,
        (purged.error ? purged.error + '; ' : '') + (purged.anaErrors && purged.anaErrors.length ? purged.anaErrors[0] + '; ' : '') +
          'gone ' + purged.gone + '; ' + purgeSaid(purged.ana) + (purged.ana ? ' of ' + JSON.stringify(purged.ana.said) : ''));
      t.check('and the other person\'s page, the conversation open, draws no message it had not drawn, says nothing about new messages and clears no counter',
        !purged.error && purged.benEnded === true && !!purged.ben && purged.ben.anew.length === 0 && purged.ben.saidNew.length === 0 &&
          purged.ben.marks === 0 && benSession.errors.length === 0,
        (benSession.errors.length ? benSession.errors[0] + '; ' : '') + 'ended ' + purged.benEnded + '; ' + purgeSaid(purged.ben));
      t.check('a conversation deleted in id order, as a page without this round\'s code deletes it, fills the open window from further back, and the page says nothing about new messages and clears no counter',
        !purged.error && purged.oldDeleted === 450 && purged.calEnded === true && !!purged.cal && purged.cal.anew.length > 0 &&
          purged.cal.saidNew.length === 0 && purged.cal.marks === 0 && calErrors.length === 0,
        (calErrors.length ? calErrors[0] + '; ' : '') + 'the other tab deleted ' + purged.oldDeleted + '; ended ' + purged.calEnded +
          '; ' + purgeSaid(purged.cal));

      /* ---- messages that reach an open conversation stamped before what came after them ---- */

      // A message is stamped when it is written, and a conversation is
      // ordered by stamp, so one that reaches the server late lands above
      // what was written after it, and the other person's open page draws its
      // log again: a send a phone held with no connection while its owner
      // wrote from a laptop, or one from a phone whose clock is slow. The
      // rule that keeps a window filled from below quiet (renderMessages in
      // matches.js) was first written in round 31 on each author's own
      // stamps, nothing stamped at or before the oldest message its author
      // had on screen, and it counted both as old. Measured with the review's
      // probe at 1280x800: the reader's page said "New message from" the
      // author for the laptop's message and nothing for the held one, in 4
      // runs of 4, and nothing for the slow phone's, in 5 of 5, where the
      // code before that rule said each. Now what a delivery leaves out
      // decides, and these leave out nothing. Here a new match: Tess's phone,
      // the first tab of her session, turns its connection off with the SDK's
      // own switch, as the check of a message sent with no connection above
      // does, and sends the opener from its composer; a second later her
      // laptop, a second tab of the same session, asks whether it arrived;
      // then the phone's connection comes back. And then the phone sends
      // again with its clock a minute slow, which stamps it above everything
      // she had written. Rory has the conversation open throughout, in a
      // session of his own, and his page must say "New message from" Tess for
      // each, as one, in the order they reached him, and draw them in the
      // order of their stamps. Run with the rule keyed on each author's
      // stamps, his page said it for the question alone, and nothing for the
      // slow phone's message.
      const heldAt = Date.now();
      const heldTess = { email: 'e2e-held-tess-' + heldAt + '@example.com', name: 'Tess in a Tunnel', age: 29, gender: 'woman' };
      const heldRory = { email: 'e2e-held-rory-' + heldAt + '@example.com', name: 'Rory Reading', age: 32, gender: 'man' };
      for (const who of [heldTess, heldRory]) {
        const made = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
          { email: who.email, password: password, returnSecureToken: true });
        who.uid = made.body && made.body.localId;
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + who.uid, { fields: encodeFields(discoveryDoc(who)) });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + who.uid,
          { fields: encodeFields(Object.assign(userDoc(who), { email: who.email })) });
      }
      const heldPair = [heldTess.uid, heldRory.uid].sort().join('_');
      for (const two of [[heldTess, heldRory], [heldRory, heldTess]]) {
        const id = two[0].uid + '_' + two[1].uid;
        await emulator(FIRESTORE, 'PATCH', DOCS + '/swipes/' + id, { fields: encodeFields({
          id: id, from: two[0].uid, to: two[1].uid, action: 'like', createdAt: new Date(heldAt - 600000).toISOString()
        }) });
      }
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + heldPair, { fields: encodeFields({
        id: heldPair, users: [heldTess.uid, heldRory.uid].sort(), createdAt: new Date(heldAt - 600000).toISOString(),
        lastMessage: null, lastMessageAt: null, unread: { [heldTess.uid]: 0, [heldRory.uid]: 0 }
      }) });
      const HELD_OPENER = 'Written on my phone in a tunnel';
      const HELD_ASKED = 'Did my first message reach you?';
      const SLOW_SENT = 'Sent from my phone, its clock a minute slow';
      // The texts in the reader's log, and the messages the server holds in
      // the order of their stamps.
      const heldLog = function (page) {
        return page.evaluate(function () {
          return Array.prototype.map.call(document.querySelectorAll('#chat-log .msg .msg-text'), function (node) { return node.textContent; });
        });
      };
      const heldStored = async function () {
        const answer = await emulator(FIRESTORE, 'GET', DOCS + '/matches/' + heldPair + '/messages');
        return ((answer.body && answer.body.documents) || []).map(function (d) { return decodeFields(d.fields); })
          .sort(function (x, y) { return Date.parse(x.createdAt) - Date.parse(y.createdAt); })
          .map(function (message) { return message.text; });
      };
      const heldOpen = async function (page) {
        await page.goto(base + '/matches.html?m=' + encodeURIComponent(heldPair), { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(function () {
          const input = document.getElementById('chat-input');
          return !!input && !input.disabled && !!document.querySelector('#chat-log .icebreaker, #chat-log .msg');
        }, null, { timeout: 15000 });
      };
      const drawnThere = function (page, text) {
        return page.waitForFunction(function (needle) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .msg .msg-text'), function (node) {
            return node.textContent === needle;
          });
        }, text, { timeout: 15000 }).then(function () { return true; }, function () { return false; });
      };
      const roryS = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const tessS = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const tessPhone = tessS.page;
      let tessLaptop = null;
      const stampedLate = {};
      try {
        await purgeSignIn(roryS, heldRory);
        await purgeSignIn(tessS, heldTess);
        await roryS.page.evaluate(watchPurge);
        await roryS.page.waitForFunction(function (id) {
          return Array.prototype.some.call(document.querySelectorAll('.match-row'), function (row) { return row.dataset.matchId === id; });
        }, heldPair, { timeout: 15000 });
        await roryS.page.evaluate(function (id) {
          Array.prototype.filter.call(document.querySelectorAll('.match-row'), function (row) { return row.dataset.matchId === id; })[0].click();
        }, heldPair);
        await roryS.page.waitForFunction(function () {
          const input = document.getElementById('chat-input');
          return !!input && !input.disabled && !!document.querySelector('#chat-log .icebreaker');
        }, null, { timeout: 15000 });
        await heldOpen(tessPhone);
        tessLaptop = tessS.watch(await tessS.context.newPage());
        await heldOpen(tessLaptop);
        await phase(roryS.page, 'held');

        await tessPhone.evaluate(function () { return window.ZC.firebase.db.disableNetwork(); });
        await tessPhone.fill('#chat-input', HELD_OPENER);
        await tessPhone.press('#chat-input', 'Enter');
        stampedLate.pending = await tessPhone.waitForFunction(function (text) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .msg'), function (node) {
            const body = node.querySelector('.msg-text');
            return !!body && body.textContent === text && /Sending/.test(node.querySelector('.msg-time').textContent);
          });
        }, HELD_OPENER, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        await tessLaptop.waitForTimeout(1000);
        await tessLaptop.fill('#chat-input', HELD_ASKED);
        await tessLaptop.press('#chat-input', 'Enter');
        stampedLate.askedDrawn = await drawnThere(roryS.page, HELD_ASKED);
        await roryS.page.waitForTimeout(500);
        await tessPhone.evaluate(function () { return window.ZC.firebase.db.enableNetwork(); });
        stampedLate.openerDrawn = await drawnThere(roryS.page, HELD_OPENER);
        await roryS.page.waitForTimeout(500);
        stampedLate.afterHeld = await heldLog(roryS.page);
        stampedLate.storedHeld = await heldStored();

        // The phone again, now with only the stamp sendMessage takes from
        // nowIso put a minute back, as the check of a message refused for a
        // stamp over a day old above moves it.
        await phase(roryS.page, 'slow');
        await tessPhone.evaluate(function () {
          const realIso = Date.prototype.toISOString;
          Date.prototype.toISOString = function () {
            const stack = String(new Error().stack || '');
            const slow = /\bnowIso\b/.test(stack) && /\bsendMessage\b/.test(stack);
            return realIso.call(slow ? new Date(this.getTime() - 60000) : this);
          };
        });
        await tessPhone.fill('#chat-input', SLOW_SENT);
        await tessPhone.press('#chat-input', 'Enter');
        stampedLate.slowDrawn = await drawnThere(roryS.page, SLOW_SENT);
        await roryS.page.waitForTimeout(500);
        stampedLate.afterSlow = await heldLog(roryS.page);
        stampedLate.storedSlow = await heldStored();
        const seen = await roryS.page.evaluate(function () { return window.__zcPurge; });
        stampedLate.saidHeld = saidNew(seen, 'held');
        stampedLate.saidSlow = saidNew(seen, 'slow');
      } catch (err) {
        stampedLate.error = String(err && err.message || err).split('\n')[0];
      } finally {
        // Off this spec's server before they stop: see the end of the spec.
        await roryS.page.goto('about:blank').catch(function () {});
        if (tessLaptop) await tessLaptop.goto('about:blank').catch(function () {});
        await tessPhone.goto('about:blank').catch(function () {});
        await roryS.context.close();
        await tessS.context.close();
      }
      const fromTess = function (text) { return 'New message from ' + heldTess.name + ': ' + text; };
      t.check('a send held on one device and committed after its owner wrote from another lands above that message on the other person\'s open page, and is announced there, as one',
        !stampedLate.error && stampedLate.pending === true && stampedLate.askedDrawn === true && stampedLate.openerDrawn === true &&
          JSON.stringify(stampedLate.saidHeld) === JSON.stringify([fromTess(HELD_ASKED), fromTess(HELD_OPENER)]) &&
          JSON.stringify(stampedLate.afterHeld) === JSON.stringify([HELD_OPENER, HELD_ASKED]) &&
          JSON.stringify(stampedLate.storedHeld) === JSON.stringify([HELD_OPENER, HELD_ASKED]),
        (stampedLate.error ? stampedLate.error + '; ' : '') + 'held ' + stampedLate.pending + '; said ' + JSON.stringify(stampedLate.saidHeld) +
          '; drawn ' + JSON.stringify(stampedLate.afterHeld) + '; stored in stamp order ' + JSON.stringify(stampedLate.storedHeld));
      t.check('and so is one sent from a phone whose clock is a minute slow, which lands above everything its owner had written',
        !stampedLate.error && stampedLate.slowDrawn === true &&
          JSON.stringify(stampedLate.saidSlow) === JSON.stringify([fromTess(SLOW_SENT)]) &&
          JSON.stringify(stampedLate.afterSlow) === JSON.stringify([SLOW_SENT, HELD_OPENER, HELD_ASKED]) &&
          JSON.stringify(stampedLate.storedSlow) === JSON.stringify([SLOW_SENT, HELD_OPENER, HELD_ASKED]) &&
          roryS.errors.length === 0 && tessS.errors.length === 0,
        (stampedLate.error ? stampedLate.error + '; ' : '') + (roryS.errors.concat(tessS.errors).slice(0, 1).join('') + ' ') +
          'said ' + JSON.stringify(stampedLate.saidSlow) + '; drawn ' + JSON.stringify(stampedLate.afterSlow) +
          '; stored in stamp order ' + JSON.stringify(stampedLate.storedSlow));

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

      /* ---- asked who it is before anything is deleted ---- */

      // Settings used to delete an account's data first, and ask who it was
      // only once Firebase refused to delete the sign-in of a session signed
      // in too long ago (auth/requires-recent-login). So its "Confirm it’s
      // you" prompt opened over an account whose data was already gone, the
      // sign-in still working for as long as it stayed open, and Cancel or a
      // wrong password left "Your data was deleted, but the sign-in itself
      // was not." The Auth emulator never answers requires-recent-login, so
      // no run here had ever opened that prompt. Measured against the
      // emulators before Settings asked first, with account.delete() made to
      // answer it once: the prompt opened 274 ms after the click with every
      // document of the account deleted and only its sign-in left. Settings
      // now asks every time, before the purge, and the emulator is read while
      // the prompt is open. A session of its own, with an account of its own
      // that has something in every collection the purge reaches, and the
      // second candidate as the other half of them.
      const askedEmail = 'e2e-asked-' + Date.now() + '@example.com';
      const askedMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: askedEmail, password: password, returnSecureToken: true });
      const askedWho = { uid: askedMade.body && askedMade.body.localId, name: 'Ada Asked', age: 32, gender: 'woman' };
      // Every document of an account of its own, keyed by what it is, with
      // `other` as the other half of each.
      const footprintOf = function (who, accountEmail, other) {
        const at = new Date().toISOString();
        const pair = [who.uid, other.uid].sort().join('_');
        const unread = {};
        unread[who.uid] = 1;
        unread[other.uid] = 0;
        return {
          users: ['users/' + who.uid, Object.assign(userDoc(who), { email: accountEmail })],
          discovery: ['discovery/' + who.uid, discoveryDoc(who)],
          swipe: ['swipes/' + who.uid + '_' + other.uid,
            { id: who.uid + '_' + other.uid, from: who.uid, to: other.uid, action: 'like', createdAt: at }],
          likeAtIt: ['swipes/' + other.uid + '_' + who.uid,
            { id: other.uid + '_' + who.uid, from: other.uid, to: who.uid, action: 'like', createdAt: at }],
          report: ['reports/' + who.uid + '_' + other.uid,
            { id: who.uid + '_' + other.uid, from: who.uid, about: other.uid, reason: 'spam', details: '', createdAt: at }],
          match: ['matches/' + pair,
            { id: pair, users: [who.uid, other.uid].sort(), createdAt: at, lastMessage: 'Coffee on Sunday?', lastMessageAt: at, unread: unread }],
          message: ['matches/' + pair + '/messages/m1',
            { id: 'm1', from: other.uid, text: 'Coffee on Sunday?', createdAt: at }]
        };
      };
      const seedFootprint = async function (footprint) {
        for (const what of Object.keys(footprint)) {
          await emulator(FIRESTORE, 'PATCH', DOCS + '/' + footprint[what][0], { fields: encodeFields(footprint[what][1]) });
        }
      };
      // What of an account is stored, its sign-in included, by name.
      const storedOf = async function (footprint, accountUid) {
        const listed = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:query', {});
        const out = ((listed.body && listed.body.userInfo) || []).some(function (account) { return account.localId === accountUid; })
          ? ['signIn'] : [];
        for (const what of Object.keys(footprint)) if (await readDoc(footprint[what][0])) out.push(what);
        return out;
      };
      const askedFootprint = footprintOf(askedWho, askedEmail, CANDIDATES[1]);
      await seedFootprint(askedFootprint);
      const askedWhole = Object.keys(askedFootprint).length + 1;
      // Whether the "Confirm it’s you" prompt is open, waiting for it a while.
      const promptOpen = function (tab) {
        return tab.waitForFunction(function () {
          return Array.prototype.some.call(document.querySelectorAll('.modal-backdrop .modal-title'), function (node) {
            return node.textContent === 'Confirm it’s you';
          }) && !!document.querySelector('.modal-backdrop input[type="password"]');
        }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
      };
      // Settings asks for the password before it deletes anything: this
      // answers it, in the dialog it opens, and says whether there was one to
      // answer. Every deletion below goes through it.
      const confirmItsMe = async function (tab, secret) {
        if (!(await promptOpen(tab))) return false;
        await tab.fill('.modal-backdrop input[type="password"]', secret);
        await h.clickModalAction(tab, 'Continue');
        return true;
      };
      // What the delete section says once a press has settled, waiting for
      // it a while: its message, its button, the toasts on screen, and
      // whether the box is marked as wrong, to a screen reader and to the eye.
      const nothingSaid = { error: '', button: '', toasts: [], invalid: null, marked: null };
      const deleteSaid = async function (tab) {
        await tab.waitForFunction(function () {
          const error = document.getElementById('error-delete');
          const button = document.getElementById('delete-account');
          return !!error && error.textContent.trim() !== '' && !!button && !button.disabled;
        }, null, { timeout: 10000 }).catch(function () { /* reported by the check */ });
        return tab.evaluate(function () {
          const error = document.getElementById('error-delete');
          const button = document.getElementById('delete-account');
          const box = document.getElementById('delete-confirm');
          const field = document.getElementById('field-delete');
          return {
            error: error ? error.textContent.trim() : '',
            button: button ? button.textContent.trim() + (button.disabled ? ' (disabled)' : '') : '',
            toasts: Array.prototype.map.call(document.querySelectorAll('.toast-host .toast'), function (node) {
              return node.textContent.trim();
            }),
            invalid: box ? box.getAttribute('aria-invalid') : null,
            marked: field ? field.classList.contains('has-error') : null
          };
        }).catch(function () { return nothingSaid; });
      };
      const confirming = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const ap = confirming.page;
      // Delete pressed again, as the box still reads DELETE, once the page
      // has given the button back; says whether it had.
      const pressAgain = async function () {
        const back = await ap.evaluate(function () {
          const button = document.getElementById('delete-account');
          return !!button && !button.disabled;
        }).catch(function () { return false; });
        if (back) await ap.click('#delete-account');
        return back;
      };
      const askedOut = {
        before: [], whileOpen: [], stillOpen: [], afterCancel: [], afterWrong: [], after: [], at: '',
        cancelSaid: nothingSaid, wrongSaid: nothingSaid
      };
      try {
        await ap.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(ap, '#auth-form');
        await ap.fill('#input-email', askedEmail);
        await ap.fill('#input-password', password);
        await ap.click('#submit-btn');
        await ap.waitForURL(h.pageUrl('settings'));
        await settingsReady(ap);
        askedOut.before = await storedOf(askedFootprint, askedWho.uid);
        await ap.fill('#delete-confirm', 'DELETE');
        await ap.click('#delete-account');
        askedOut.opened = await promptOpen(ap);
        askedOut.whileOpen = await storedOf(askedFootprint, askedWho.uid);
        // And again with the prompt held open a while. Read only as it opened,
        // the check below passed with the purge started alongside the prompt
        // rather than after it: its first read came before the purge's first
        // delete. 1,500 ms is three to four times as long as a whole deletion
        // of an account like this one takes against the emulators, from
        // Continue to the home page (355 to 514 ms, measured).
        await ap.waitForTimeout(1500);
        askedOut.stillOpen = await storedOf(askedFootprint, askedWho.uid);
        // Each answer waits for what the one before it left: a page that
        // asked nothing has gone on without it, and the checks say so.
        if (askedOut.opened) {
          await h.clickModalAction(ap, 'Cancel');
          askedOut.cancelSaid = await deleteSaid(ap);
          askedOut.afterCancel = await storedOf(askedFootprint, askedWho.uid);
          askedOut.reopened = await pressAgain() && await confirmItsMe(ap, 'not-' + password);
          askedOut.wrongSaid = await deleteSaid(ap);
          askedOut.afterWrong = await storedOf(askedFootprint, askedWho.uid);
          askedOut.thirdOpened = await pressAgain() && await confirmItsMe(ap, password);
        }
        await ap.waitForURL(h.pageUrl('swipe'), { timeout: 20000 }).catch(function () { /* reported below */ });
        askedOut.at = ap.url().replace(base, '');
        askedOut.after = await storedOf(askedFootprint, askedWho.uid);
      } finally {
        await confirming.context.close();
      }
      t.check('deleting an account asks for its password before anything is deleted: the prompt is open with every document and the sign-in still there',
        askedOut.before.length === askedWhole && askedOut.opened && askedOut.whileOpen.length === askedWhole &&
          askedOut.stillOpen.length === askedWhole,
        'before ' + askedOut.before.length + ' of ' + askedWhole + '; prompt ' + (askedOut.opened ? 'open' : 'never opened') +
          '; while open: ' + (askedOut.whileOpen.join(' ') || 'nothing') + '; 1.5 s on: ' + askedOut.stillOpen.length + ' of ' + askedWhole);
      t.check('and Cancel deletes nothing, says so, and gives the button back',
        askedOut.cancelSaid.error === 'Nothing was deleted.' && askedOut.cancelSaid.button === 'Delete my account' &&
          askedOut.cancelSaid.toasts.indexOf('Nothing was deleted.') !== -1 && askedOut.afterCancel.length === askedWhole,
        'said ' + JSON.stringify(askedOut.cancelSaid.error.slice(0, 40)) + '; button ' + JSON.stringify(askedOut.cancelSaid.button) +
          '; kept ' + askedOut.afterCancel.length + ' of ' + askedWhole);
      t.check('and a wrong password deletes nothing, says it was not right, and gives the button back to try again',
        askedOut.reopened && askedOut.wrongSaid.error === 'That password is not right, so nothing was deleted. Try again.' &&
          askedOut.wrongSaid.button === 'Delete my account' && askedOut.wrongSaid.toasts.indexOf(askedOut.wrongSaid.error) !== -1 &&
          askedOut.afterWrong.length === askedWhole,
        'said ' + JSON.stringify(askedOut.wrongSaid.error.slice(0, 40)) + '; button ' + JSON.stringify(askedOut.wrongSaid.button) +
          '; kept ' + askedOut.afterWrong.length + ' of ' + askedWhole);
      t.check('and the right password deletes every document of the account and its sign-in, and lands on the home page',
        askedOut.thirdOpened && h.pageUrl('swipe').test(askedOut.at) && askedOut.after.length === 0,
        'at ' + askedOut.at + '; left: ' + (askedOut.after.join(' ') || 'nothing'));

      // A Google account is asked through the provider's popup, which a
      // browser lets a page open only while a click's activation lasts:
      // about five seconds in Chromium. Before Settings asked first, the
      // popup was asked for after the purge's round trips, 352 ms after the
      // click at the emulator's own speed and 10,423 ms after it with 800 ms
      // added to every request, by when navigator.userActivation.isActive
      // was false and a popup blocker could refuse it. The Auth emulator has
      // no Google to open, so the call is stubbed on the user object: it
      // records whether the activation was on when it was made, and whether
      // it was made while the click was still being handled, and it answers
      // when told to. A promise settled in between keeps the call inside the
      // click, since the browser runs those before the next listener hears
      // it; a round trip does not. Measured with an ID-token refresh put
      // before the popup: it was asked for 13 ms after the click, the
      // activation still on, outside the click, and this check failed.
      // The page is held from that call (see holdThePage in settings.js),
      // since the popup's answer comes back by round trips the page does not
      // see begin: while it is open, a tap on the tab bar must leave nothing,
      // and one closed unanswered must let the page go again, so that leaving
      // then asks nothing. It is closed unanswered first, as the SDK refuses
      // a popup the person closes (auth/popup-closed-by-user), then refused
      // as blocked on Settings loaded again (auth/popup-blocked), as the SDK
      // refuses one a browser's popup blocker stops, with the same asked of
      // it, and answered on Settings loaded a third time.
      // Signed in with a Google credential the emulator takes, in a session
      // of its own, with an account of its own and the third candidate as the
      // other half.
      const googleSub = 'e2e-asked-google-' + Date.now();
      const googleEmail = googleSub + '@example.com';
      const googleToken = JSON.stringify({ sub: googleSub, email: googleEmail, email_verified: true, name: 'Gwen Google' });
      const googleMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=emulator-api-key', {
        postBody: 'id_token=' + encodeURIComponent(googleToken) + '&providerId=google.com',
        requestUri: 'http://localhost', returnIdpCredential: true, returnSecureToken: true
      });
      const googleWho = { uid: googleMade.body && googleMade.body.localId, name: 'Gwen Google', age: 29, gender: 'woman' };
      const googleFootprint = footprintOf(googleWho, googleEmail, CANDIDATES[2]);
      await seedFootprint(googleFootprint);
      const googleWhole = Object.keys(googleFootprint).length + 1;
      const googled = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const gp = googled.page;
      // Every native dialog the session is asked.
      const googleAsked = [];
      gp.on('dialog', function (dialog) { googleAsked.push(dialog.type()); });
      const googleOut = {
        calls: [], before: [], whileAsked: [], after: [], at: '', tappedAt: '',
        closed: false, closedSaid: nothingSaid, afterClosed: [], closedLeft: null,
        blocked: false, blockedSaid: nothingSaid, afterBlocked: [], blockedLeft: null
      };
      // The popup call, stubbed on the user object of the page as it is now.
      const stubPopup = function () {
        return gp.evaluate(function () {
          const user = window.ZC.firebase.auth.currentUser;
          const button = document.getElementById('delete-account');
          window.__asked = { calls: [], inClick: false, clickAt: 0 };
          document.addEventListener('click', function (event) {
            if (!button.contains(event.target)) return;
            window.__asked.inClick = true;
            window.__asked.clickAt = performance.now();
          }, true);
          document.addEventListener('click', function () { window.__asked.inClick = false; });
          user.reauthenticateWithPopup = function (provider) {
            window.__asked.calls.push({
              provider: provider && provider.providerId,
              active: navigator.userActivation.isActive,
              inClick: window.__asked.inClick,
              ms: Math.round(performance.now() - window.__asked.clickAt)
            });
            return new Promise(function (resolve, reject) {
              window.__asked.answer = resolve;
              window.__asked.close = function () {
                const closed = new Error('Firebase: The popup has been closed by the user before finalizing the operation. (auth/popup-closed-by-user).');
                closed.code = 'auth/popup-closed-by-user';
                reject(closed);
              };
              window.__asked.block = function () {
                const blocked = new Error('Firebase: Error (auth/popup-blocked).');
                blocked.code = 'auth/popup-blocked';
                reject(blocked);
              };
            });
          };
        });
      };
      // Whether the popup has been asked for, waiting for it a while.
      const popupAsked = function () {
        return gp.waitForFunction(function () { return !!window.__asked && window.__asked.calls.length > 0; }, null, { timeout: 10000 })
          .then(function () { return true; }, function () { return false; });
      };
      try {
        await gp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(gp, '#auth-form');
        googleOut.signedIn = await googleSignIn(gp, googleToken);
        await stubPopup();
        googleOut.before = await storedOf(googleFootprint, googleWho.uid);
        // Closed unanswered, then Settings loaded again, and what leaving
        // asked.
        await gp.fill('#delete-confirm', 'DELETE');
        await gp.click('#delete-account');
        googleOut.closed = await popupAsked();
        if (googleOut.closed) {
          await gp.evaluate(function () { window.__asked.close(); });
          googleOut.closedSaid = await deleteSaid(gp);
          googleOut.afterClosed = await storedOf(googleFootprint, googleWho.uid);
          const askedBefore = googleAsked.length;
          await gp.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
          await settingsReady(gp);
          googleOut.closedLeft = googleAsked.slice(askedBefore);
          await stubPopup();
        }
        // Refused as blocked, then Settings loaded again, and what leaving
        // asked.
        if (h.pageUrl('settings').test(gp.url())) {
          await gp.fill('#delete-confirm', 'DELETE');
          await gp.click('#delete-account');
          googleOut.blocked = await popupAsked();
        }
        if (googleOut.blocked) {
          await gp.evaluate(function () { window.__asked.block(); });
          googleOut.blockedSaid = await deleteSaid(gp);
          googleOut.afterBlocked = await storedOf(googleFootprint, googleWho.uid);
          const askedBefore = googleAsked.length;
          await gp.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
          await settingsReady(gp);
          googleOut.blockedLeft = googleAsked.slice(askedBefore);
          await stubPopup();
        }
        if (h.pageUrl('settings').test(gp.url())) {
          await gp.fill('#delete-confirm', 'DELETE');
          await gp.click('#delete-account');
        }
        // A page that never asks has gone on to the home page, where none of
        // this is: each read below answers nothing there.
        await popupAsked();
        googleOut.calls = await gp.evaluate(function () { return window.__asked ? window.__asked.calls : []; })
          .catch(function () { return []; });
        googleOut.whileAsked = await storedOf(googleFootprint, googleWho.uid);
        // A tap on the tab bar while the popup is open, once the half second
        // within which a press is still the rest of the click has passed.
        await h.waitOutRun(gp);
        await gp.click('[data-zc-tabbar] a[href$="matches.html"]');
        await gp.waitForTimeout(600);
        googleOut.tappedAt = gp.url().replace(base, '');
        await gp.evaluate(function () { if (window.__asked && window.__asked.answer) window.__asked.answer(); })
          .catch(function () { /* reported below */ });
        await gp.waitForURL(h.pageUrl('swipe'), { timeout: 20000 }).catch(function () { /* reported below */ });
        googleOut.at = gp.url().replace(base, '');
        googleOut.after = await storedOf(googleFootprint, googleWho.uid);
      } finally {
        await googled.context.close();
      }
      const popup = googleOut.calls[0] || {};
      t.check('a Google account\'s popup is asked for in the click itself, its activation still on, before anything is deleted, and its answer lets the deletion finish',
        googleOut.signedIn === googleWho.uid && googleOut.before.length === googleWhole &&
          googleOut.calls.length === 1 && popup.provider === 'google.com' && popup.active === true && popup.inClick === true &&
          googleOut.whileAsked.length === googleWhole && h.pageUrl('swipe').test(googleOut.at) && googleOut.after.length === 0,
        JSON.stringify(googleOut.calls) + '; while asked, kept ' + googleOut.whileAsked.length + ' of ' + googleWhole +
          '; at ' + googleOut.at + '; left: ' + (googleOut.after.join(' ') || 'nothing'));
      t.check('and while it is open, a tap on the tab bar does not leave Settings',
        googleOut.calls.length === 1 && h.pageUrl('settings').test(googleOut.tappedAt),
        googleOut.calls.length + ' popup(s) asked for; tapped, at ' + googleOut.tappedAt);
      t.check('and one closed unanswered, or refused as blocked, deletes nothing, says so, and lets the page go: leaving Settings then asks nothing',
        googleOut.closed && googleOut.closedSaid.error === 'Nothing was deleted.' && googleOut.closedSaid.button === 'Delete my account' &&
          googleOut.afterClosed.length === googleWhole && JSON.stringify(googleOut.closedLeft) === '[]' &&
          googleOut.blocked && googleOut.blockedSaid.error ===
            'Your browser blocked the Google window, so nothing was deleted. Allow pop-ups for this site and try again.' &&
          googleOut.blockedSaid.button === 'Delete my account' && googleOut.afterBlocked.length === googleWhole &&
          JSON.stringify(googleOut.blockedLeft) === '[]',
        (googleOut.closed ? 'closed' : 'never asked for') + '; said ' + JSON.stringify(googleOut.closedSaid.error.slice(0, 20)) +
          '; kept ' + googleOut.afterClosed.length + ' of ' + googleWhole + '; ' +
          (googleOut.closedLeft ? 'leaving asked ' + JSON.stringify(googleOut.closedLeft) : 'never left') + '; ' +
          (googleOut.blocked ? 'blocked' : 'never asked for again') + ', said ' + JSON.stringify(googleOut.blockedSaid.error.slice(0, 20)) +
          '; kept ' + googleOut.afterBlocked.length + '; ' +
          (googleOut.blockedLeft ? 'leaving asked ' + JSON.stringify(googleOut.blockedLeft) : 'never left'));
      // The wrong password is refused by Auth with a 400, which the browser
      // logs as a failed resource; nothing else may be logged.
      const refusedPasswords = drain(confirming.errors, 'accounts:signInWithPassword', 400);
      t.check('and the two sessions log nothing else but the wrong password\'s refusal',
        refusedPasswords.length === 1 && confirming.errors.length === 0 && googled.errors.length === 0,
        refusedPasswords.length + ' refused password(s) set aside; ' +
          (confirming.errors.concat(googled.errors).slice(0, 3).join(' | ') || 'nothing else'));

      /* ---- the rest of a double-click on the prompt, and the page while the deletion runs ---- */

      // On a phone the prompt is a sheet along the bottom of the window with
      // its buttons over the tab bar, and the deletion it starts runs for a
      // few round trips after it has closed. Measured against the emulators
      // at 390x844 before Settings let go of the rest of the run that
      // answered it: the second press of a double-click on Continue, counted
      // 2, landed on the Settings tab under it, and with the right password
      // the page went to /settings 141, 153 and 160 ms after the first press
      // with the presses 100 ms apart, and 312 ms after it with them 250 ms
      // apart, in the middle of the deletion: the account's report, its swipe
      // and the like aimed at it deleted, or some of them or none, and the
      // rest of it and its sign-in kept, with nothing said. On Cancel the
      // second press went to the Matches tab, and on Continue with a wrong
      // password it loaded Settings again, each time without the sentence
      // that said nothing was deleted. Nor was the page held while the
      // deletion ran: a tap on the Matches tab 150 ms after one press on
      // Continue left for it with the swipe and the report deleted, and one
      // 300 ms after left with only the sign-in and the account's two
      // documents kept. A session of its own, with an account of its own that
      // has something in every collection the purge reaches, answers the
      // prompt with a double-click sent as a browser counts a person's, 1 and
      // then 2, 100 ms apart: on Cancel, on Continue with a wrong password,
      // and on Continue with the right one, each from Settings. Then another,
      // with an account of its own, holds the purge at the store, to tap the
      // tab bar and to leave while it runs.
      const runEmail = 'e2e-run-' + Date.now() + '@example.com';
      const runMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: runEmail, password: password, returnSecureToken: true });
      const runWho = { uid: runMade.body && runMade.body.localId, name: 'Rae Run', age: 31, gender: 'woman' };
      const runFootprint = footprintOf(runWho, runEmail, CANDIDATES[0]);
      await seedFootprint(runFootprint);
      const runWhole = Object.keys(runFootprint).length + 1;
      // Where a button of the open prompt is, and what is under it with the
      // prompt out of the way: the tab bar link's page, or the element.
      const actionAt = function (tab, label) {
        return tab.evaluate(function (text) {
          const button = Array.prototype.filter.call(document.querySelectorAll('.modal-backdrop .modal-foot button'), function (node) {
            return node.textContent.trim() === text;
          })[0];
          if (!button) return null;
          const box = button.getBoundingClientRect();
          const at = { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
          const backdrop = button.closest('.modal-backdrop');
          backdrop.style.visibility = 'hidden';
          const under = document.elementFromPoint(at.x, at.y);
          backdrop.style.visibility = '';
          const link = under && under.closest('[data-zc-tabbar] a[href]');
          at.under = link ? link.getAttribute('href').replace(/^.*\//, '') : (under ? under.tagName.toLowerCase() : 'nothing');
          return at;
        }, label).catch(function () { return null; });
      };
      const running = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const rp = running.page;
      // Every page the session went to once it had signed in.
      const runPages = [];
      const runOut = {
        before: [], afterCancel: [], afterWrong: [], after: [], at: '',
        cancel: null, wrong: null, right: null, cancelPages: [], wrongPages: [], rightPages: [],
        cancelSaid: nothingSaid, wrongSaid: nothingSaid
      };
      try {
        await rp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(rp, '#auth-form');
        await rp.fill('#input-email', runEmail);
        await rp.fill('#input-password', password);
        await rp.click('#submit-btn');
        await rp.waitForURL(h.pageUrl('settings'));
        await settingsReady(rp);
        runOut.before = await storedOf(runFootprint, runWho.uid);
        rp.on('framenavigated', function (frame) {
          if (frame === rp.mainFrame()) runPages.push(frame.url().replace(base, ''));
        });
        // Each answer starts from Settings with the box reading DELETE and the
        // button given back, a page that went elsewhere being brought back,
        // so that each is measured on its own. Then the prompt is opened, the
        // password typed when there is one, and the button pressed twice;
        // then the half second passes within which the second press is still
        // the rest of the run, so that it has gone wherever it goes. Says
        // where the button was, what was under it, and from which of the
        // pages gone to the presses' own begin, or null when there was no
        // prompt to answer.
        const answerTwice = async function (label, secret) {
          if (!h.pageUrl('settings').test(rp.url())) {
            await rp.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
          }
          await settingsReady(rp);
          if ((await rp.inputValue('#delete-confirm')) !== 'DELETE') await rp.fill('#delete-confirm', 'DELETE');
          await rp.waitForSelector('#delete-account:not([disabled])', { timeout: 10000 });
          await rp.click('#delete-account');
          if (!(await promptOpen(rp))) return null;
          if (secret) await rp.fill('.modal-backdrop input[type="password"]', secret);
          await h.waitOutRun(rp);
          const at = await actionAt(rp, label);
          if (!at) return null;
          at.from = runPages.length;
          await h.pressRun(rp, at, [1, 2]);
          await h.waitOutRun(rp);
          return at;
        };
        // The pages gone to since an answer's presses.
        const pagesSince = function (at) { return at ? runPages.slice(at.from) : []; };
        runOut.cancel = await answerTwice('Cancel', '');
        runOut.cancelPages = pagesSince(runOut.cancel);
        runOut.cancelSaid = await deleteSaid(rp);
        runOut.afterCancel = await storedOf(runFootprint, runWho.uid);
        runOut.wrong = await answerTwice('Continue', 'not-' + password);
        runOut.wrongPages = pagesSince(runOut.wrong);
        runOut.wrongSaid = await deleteSaid(rp);
        runOut.afterWrong = await storedOf(runFootprint, runWho.uid);
        runOut.right = await answerTwice('Continue', password);
        await rp.waitForURL(h.pageUrl('swipe'), { timeout: 20000 }).catch(function () { /* reported below */ });
        runOut.rightPages = pagesSince(runOut.right);
        runOut.at = rp.url().replace(base, '');
        runOut.after = await storedOf(runFootprint, runWho.uid);
      } finally {
        await running.context.close();
      }
      // A button pressed over a link of the tab bar, as each is on a phone.
      const overTab = function (at) { return !!at && /\.html$/.test(at.under); };
      t.check('a double-click on the prompt\'s Cancel, over the tab bar, deletes nothing and stays on Settings, saying so: its second press answers nothing under the prompt',
        overTab(runOut.cancel) && runOut.cancelPages.length === 0 && runOut.cancelSaid.error === 'Nothing was deleted.' &&
          runOut.cancelSaid.button === 'Delete my account' && runOut.before.length === runWhole && runOut.afterCancel.length === runWhole,
        'over ' + (runOut.cancel ? runOut.cancel.under : 'no prompt') + '; went to ' + (runOut.cancelPages.join(' ') || 'no page') +
          '; said ' + JSON.stringify(runOut.cancelSaid.error.slice(0, 30)) + '; kept ' + runOut.afterCancel.length + ' of ' + runWhole);
      t.check('and one on its Continue with a wrong password deletes nothing and stays on Settings, saying the password was not right',
        overTab(runOut.wrong) && runOut.wrongPages.length === 0 &&
          runOut.wrongSaid.error === 'That password is not right, so nothing was deleted. Try again.' &&
          runOut.wrongSaid.button === 'Delete my account' && runOut.afterWrong.length === runWhole,
        'over ' + (runOut.wrong ? runOut.wrong.under : 'no prompt') + '; went to ' + (runOut.wrongPages.join(' ') || 'no page') +
          '; said ' + JSON.stringify(runOut.wrongSaid.error.slice(0, 30)) + '; kept ' + runOut.afterWrong.length + ' of ' + runWhole);
      t.check('and one on its Continue with the right password deletes every document of the account and its sign-in, and goes to the home page and nowhere else',
        overTab(runOut.right) && h.pageUrl('swipe').test(runOut.at) && runOut.rightPages.length > 0 &&
          runOut.rightPages.every(function (url) { return h.pageUrl('swipe').test(url); }) && runOut.after.length === 0,
        'over ' + (runOut.right ? runOut.right.under : 'no prompt') + '; went to ' + (runOut.rightPages.join(' ') || 'no page') +
          '; left: ' + (runOut.after.join(' ') || 'nothing'));

      // The purge held at the store, as a slow connection holds it, so that
      // the page can be pressed and left while it runs: a session of its own,
      // with an account of its own that has only its account document, since
      // nothing here is deleted. The session accepts every native dialog (see
      // harness.openSession), so each leaving goes either way, Settings
      // loaded again, and this records whether it was asked.
      const holdEmail = 'e2e-hold-' + Date.now() + '@example.com';
      const holdMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: holdEmail, password: password, returnSecureToken: true });
      const holdWho = { uid: holdMade.body && holdMade.body.localId, name: 'Hal Held', age: 33, gender: 'man' };
      const holdFootprint = { users: ['users/' + holdWho.uid, Object.assign(userDoc(holdWho), { email: holdEmail })] };
      await seedFootprint(holdFootprint);
      const holding = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const hp = holding.page;
      const holdAsked = [];
      hp.on('dialog', function (dialog) { holdAsked.push(dialog.type()); });
      const holdOut = {
        idle: null, started: false, tappedAt: '', whileHeld: null,
        stopped: false, stoppedSaid: nothingSaid, afterStopped: null, leaving: false, leftByItself: null,
        offline: false, offlineSaid: nothingSaid, offlinePurges: -1, kept: []
      };
      try {
        await hp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(hp, '#auth-form');
        await hp.fill('#input-email', holdEmail);
        await hp.fill('#input-password', password);
        await hp.click('#submit-btn');
        await hp.waitForURL(h.pageUrl('settings'));
        await settingsReady(hp);
        // Settings loaded again, and what leaving asked.
        const leave = async function () {
          const was = holdAsked.length;
          await hp.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
          await settingsReady(hp);
          return holdAsked.slice(was);
        };
        // The purge, from now until the page is left, either held or refused
        // as a purge the connection stops is.
        const holdPurge = function (refuse) {
          return hp.evaluate(function (no) {
            window.__purge = { asked: 0 };
            window.ZC.store.deleteAccountData = function () {
              window.__purge.asked += 1;
              if (!no) return new Promise(function () { /* held until the page goes */ });
              const stopped = new Error('Refused by the spec.');
              stopped.code = 'unavailable';
              return Promise.reject(stopped);
            };
          }, !!refuse);
        };
        // A deletion started, the password given, until the purge is asked for.
        const startDeletion = async function () {
          await hp.fill('#delete-confirm', 'DELETE');
          await hp.click('#delete-account');
          if (!(await confirmItsMe(hp, password))) return false;
          return hp.waitForFunction(function () { return !!window.__purge && window.__purge.asked === 1; }, null, { timeout: 10000 })
            .then(function () { return true; }, function () { return false; });
        };
        holdOut.idle = await leave();
        await holdPurge(false);
        holdOut.started = await startDeletion();
        await h.waitOutRun(hp);
        await hp.click('[data-zc-tabbar] a[href$="matches.html"]');
        await hp.waitForTimeout(600);
        holdOut.tappedAt = hp.url().replace(base, '');
        holdOut.whileHeld = await leave();
        // A deletion that stopped, and said so. Settings logs every failed
        // deletion as an error: tolerated by its words alone, and only while
        // this one stops.
        await holdPurge(true);
        holding.expectConsoleError(/\[zc\] Account deletion failed/);
        holdOut.stopped = await startDeletion();
        holdOut.stoppedSaid = await deleteSaid(hp);
        holding.expectConsoleError(null);
        holdOut.afterStopped = await leave();
        // The app leaving by itself, as auth.js does when the account signs
        // out in another tab: it says `zc:leaving` first.
        await holdPurge(false);
        holdOut.leaving = await startDeletion();
        await hp.evaluate(function () { window.dispatchEvent(new Event('zc:leaving')); });
        holdOut.leftByItself = await leave();
        // Delete pressed with no connection: the password cannot be checked,
        // and nothing is asked of the store. Each deletion begun above noted
        // the account (DELETING_KEY in settings.js), and none finished, so
        // the page says that nothing more was deleted, and that the deletion
        // that did not finish may already have removed some of the data;
        // before onDeleteAccount read the note, it said "The network did not
        // answer, so nothing was deleted. Check your connection and try
        // again." The reports panel has loaded first: its read, made as the
        // page opens, failed when the connection went with it still out, and
        // Settings logged that as an error. The browser logs the check's
        // failed requests, and Firestore that it cannot reach its backend,
        // both tolerated from here until the session closes.
        await hp.waitForFunction(function () {
          const status = document.getElementById('reports-status');
          return !!status && status.textContent === 'You have not reported anyone.';
        }, null, { timeout: 10000 }).catch(function () { /* the log check says what was left out */ });
        holding.expectNetworkErrors(true);
        holding.expectConsoleError(/Could not reach Cloud Firestore backend/);
        await holding.context.setOffline(true);
        await holdPurge(false);
        await hp.fill('#delete-confirm', 'DELETE');
        await hp.click('#delete-account');
        holdOut.offline = await confirmItsMe(hp, password);
        holdOut.offlineSaid = await deleteSaid(hp);
        holdOut.offlinePurges = await hp.evaluate(function () { return window.__purge.asked; }).catch(function () { return -1; });
        await holding.context.setOffline(false);
        holdOut.kept = await storedOf(holdFootprint, holdWho.uid);
      } finally {
        await holding.context.close();
      }
      const askedOf = function (said) { return said ? JSON.stringify(said) : 'never left'; };
      t.check('while a deletion runs, a tap on the tab bar does not leave Settings, and leaving it asks first; leaving while none runs does not',
        JSON.stringify(holdOut.idle) === '[]' && holdOut.started && h.pageUrl('settings').test(holdOut.tappedAt) &&
          JSON.stringify(holdOut.whileHeld) === '["beforeunload"]',
        'idle ' + askedOf(holdOut.idle) + '; ' + (holdOut.started ? 'purge asked for' : 'no purge') + '; tapped, at ' +
          holdOut.tappedAt + '; held ' + askedOf(holdOut.whileHeld));
      t.check('and once a deletion has stopped, saying so, or when the app leaves by itself, leaving asks nothing',
        holdOut.stopped && /^Deletion did not finish/.test(holdOut.stoppedSaid.error) &&
          holdOut.stoppedSaid.button === 'Delete my account' && JSON.stringify(holdOut.afterStopped) === '[]' &&
          holdOut.leaving && JSON.stringify(holdOut.leftByItself) === '[]' && holdOut.kept.length === 2,
        'stopped: said ' + JSON.stringify(holdOut.stoppedSaid.error.slice(0, 24)) + ', then ' + askedOf(holdOut.afterStopped) +
          '; ' + (holdOut.leaving ? 'zc:leaving' : 'no purge') + ', then ' + askedOf(holdOut.leftByItself) +
          '; kept ' + holdOut.kept.join(' '));
      t.check('and Delete pressed with no connection deletes nothing and says the network did not answer, and, as none of the deletions before it finished, that nothing more was deleted',
        holdOut.offline && holdOut.offlinePurges === 0 &&
          holdOut.offlineSaid.error === 'The network did not answer, so nothing more was deleted. Check your connection and try again. ' +
            'The deletion that did not finish may already have removed some of your data.' &&
          holdOut.offlineSaid.button === 'Delete my account' && holdOut.kept.length === 2,
        (holdOut.offline ? 'asked' : 'no prompt') + '; said ' + JSON.stringify(holdOut.offlineSaid.error) +
          '; purge asked for ' + holdOut.offlinePurges + ' time(s); kept ' + holdOut.kept.join(' '));
      const runRefused = drain(running.errors, 'accounts:signInWithPassword', 400);
      t.check('and the two sessions log nothing else but the wrong password\'s refusal',
        runRefused.length === 1 && running.errors.length === 0 && holding.errors.length === 0,
        runRefused.length + ' refused password(s) set aside; ' +
          (running.errors.concat(holding.errors).slice(0, 3).join(' | ') || 'nothing else'));

      /* ---- the page held while the password is being checked ---- */

      // The page is held from the moment the person answers, not from the
      // moment Firebase does. Firebase checks a password with two round
      // trips, accounts:signInWithPassword and then accounts:lookup, and the
      // page used to be held only once both had answered, so leaving it while
      // they ran asked nothing, and the purge began while the next page
      // loaded. Measured against the emulators at 390x844, with each Auth
      // request 400 ms slower, each Firestore post 150 ms slower and the load
      // of Matches or Settings 1,300 ms slower, as on a slow phone
      // connection: a tap on the Matches tab 183 ms after Continue began the
      // load of Matches at 185 ms; the purge began at 1,047 ms, and Matches
      // came up at 1,504 ms with the account's report deleted and its sign-in
      // and the rest kept, nothing said and nothing asked. A reload 168 ms
      // after Continue asked nothing and came up with the report deleted. At
      // the emulators' own speed the purge began 86 to 103 ms after Continue,
      // and the held-purge session above taps only once the purge has been
      // asked for, so no check saw it. Here the password check is held at the
      // network instead, until let through, in a session of its own with an
      // account of its own that has something in every collection the purge
      // reaches. Cancel, then the box left empty, then a wrong password are
      // answered first, each followed by leaving Settings, which must ask
      // nothing: none of them leaves the page held. The empty box is refused
      // by Settings itself, before the page is held, so it is the answer that
      // would stay held if the hold began a line earlier. Then, with the
      // right password held, leaving must ask first; the session accepts the
      // question (see harness.openSession), and Settings comes up again with
      // nothing deleted, the check its page made never having answered.
      // Then, held again, a tap on the tab bar and Sign out must leave
      // nothing and sign nothing out, and once the check is let through the
      // deletion must finish whole and go to the home page and nowhere else,
      // asking nothing on the way: a question asked there would be accepted
      // too, so it is counted.
      const checkEmail = 'e2e-check-' + Date.now() + '@example.com';
      const checkMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: checkEmail, password: password, returnSecureToken: true });
      const checkWho = { uid: checkMade.body && checkMade.body.localId, name: 'Cy Checked', age: 34, gender: 'man' };
      const checkFootprint = footprintOf(checkWho, checkEmail, CANDIDATES[1]);
      await seedFootprint(checkFootprint);
      const checkWhole = Object.keys(checkFootprint).length + 1;
      const checking = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const cp = checking.page;
      // Every native dialog the session is asked, and every page it goes to
      // once it has signed in.
      const checkAsked = [];
      const checkPages = [];
      cp.on('dialog', function (dialog) { checkAsked.push(dialog.type()); });
      // The password checks held at the network, each until let through; one
      // whose page has gone is let through to nothing.
      const checksHeld = [];
      const letChecksThrough = function () {
        checksHeld.splice(0).forEach(function (go) { go(); });
      };
      // Whether a password check is held, waiting for one a while.
      const checkHeld = async function () {
        for (let i = 0; i < 100 && !checksHeld.length; i += 1) await cp.waitForTimeout(50);
        return checksHeld.length > 0;
      };
      const checkOut = {
        before: [], cancelSaid: nothingSaid, cancelLeft: null, emptySaid: nothingSaid, emptyLeft: null,
        wrongSaid: nothingSaid, wrongLeft: null,
        reloadHeld: false, reloadLeft: null, afterReload: [],
        tapHeld: false, tappedAt: '', signOutAt: '', signedIn: null, pages: [], asked: null, at: '', after: []
      };
      try {
        await cp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(cp, '#auth-form');
        await cp.fill('#input-email', checkEmail);
        await cp.fill('#input-password', password);
        await cp.click('#submit-btn');
        await cp.waitForURL(h.pageUrl('settings'));
        await settingsReady(cp);
        checkOut.before = await storedOf(checkFootprint, checkWho.uid);
        cp.on('framenavigated', function (frame) {
          if (frame === cp.mainFrame()) checkPages.push(frame.url().replace(base, ''));
        });
        // Settings loaded again, and what leaving asked.
        const leaveChecked = async function () {
          const was = checkAsked.length;
          await cp.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
          await settingsReady(cp);
          return checkAsked.slice(was);
        };
        // Delete my account pressed, with the box reading DELETE.
        const pressDelete = async function () {
          await cp.fill('#delete-confirm', 'DELETE');
          await cp.click('#delete-account');
        };
        await pressDelete();
        if (await promptOpen(cp)) {
          await h.clickModalAction(cp, 'Cancel');
          checkOut.cancelSaid = await deleteSaid(cp);
        }
        checkOut.cancelLeft = await leaveChecked();
        await pressDelete();
        if (await confirmItsMe(cp, '')) checkOut.emptySaid = await deleteSaid(cp);
        checkOut.emptyLeft = await leaveChecked();
        await pressDelete();
        if (await confirmItsMe(cp, 'not-' + password)) checkOut.wrongSaid = await deleteSaid(cp);
        checkOut.wrongLeft = await leaveChecked();
        // From here on, every password check is held until let through.
        await cp.route('**/accounts:signInWithPassword*', function (route) {
          return new Promise(function (resolve) { checksHeld.push(resolve); }).then(function () {
            return route.continue();
          }).catch(function () { /* its page had gone */ });
        });
        await pressDelete();
        checkOut.reloadHeld = await confirmItsMe(cp, password) && await checkHeld();
        await h.waitOutRun(cp);
        checkOut.reloadLeft = await leaveChecked();
        letChecksThrough();
        checkOut.afterReload = await storedOf(checkFootprint, checkWho.uid);
        await pressDelete();
        checkOut.tapHeld = await confirmItsMe(cp, password) && await checkHeld();
        await h.waitOutRun(cp);
        const pagesBefore = checkPages.length;
        const askedBefore = checkAsked.length;
        await cp.click('[data-zc-tabbar] a[href$="matches.html"]');
        await cp.waitForTimeout(600);
        checkOut.tappedAt = cp.url().replace(base, '');
        if (h.pageUrl('settings').test(cp.url())) {
          await cp.click('button.btn-secondary[data-signout]');
          await cp.waitForTimeout(600);
        }
        checkOut.signOutAt = cp.url().replace(base, '');
        checkOut.signedIn = await cp.evaluate(function () {
          return !!(window.ZC.firebase && window.ZC.firebase.auth && window.ZC.firebase.auth.currentUser);
        }).catch(function () { return null; });
        letChecksThrough();
        await cp.waitForURL(h.pageUrl('swipe'), { timeout: 20000 }).catch(function () { /* reported below */ });
        checkOut.at = cp.url().replace(base, '');
        checkOut.pages = checkPages.slice(pagesBefore);
        checkOut.asked = checkAsked.slice(askedBefore);
        checkOut.after = await storedOf(checkFootprint, checkWho.uid);
      } finally {
        await checking.context.close();
      }
      t.check('after Cancel on the deletion prompt, its box left empty, or a password Firebase refuses, leaving Settings asks nothing',
        checkOut.before.length === checkWhole &&
          checkOut.cancelSaid.error === 'Nothing was deleted.' && JSON.stringify(checkOut.cancelLeft) === '[]' &&
          checkOut.emptySaid.error === 'No password was entered, so nothing was deleted. Enter it and try again.' &&
          JSON.stringify(checkOut.emptyLeft) === '[]' &&
          checkOut.wrongSaid.error === 'That password is not right, so nothing was deleted. Try again.' &&
          JSON.stringify(checkOut.wrongLeft) === '[]',
        'Cancel: said ' + JSON.stringify(checkOut.cancelSaid.error.slice(0, 30)) + ', then ' + askedOf(checkOut.cancelLeft) +
          '; empty: said ' + JSON.stringify(checkOut.emptySaid.error.slice(0, 20)) + ', then ' + askedOf(checkOut.emptyLeft) +
          '; wrong: said ' + JSON.stringify(checkOut.wrongSaid.error.slice(0, 30)) + ', then ' + askedOf(checkOut.wrongLeft));
      t.check('while the right password is being checked, leaving Settings asks first',
        checkOut.reloadHeld && JSON.stringify(checkOut.reloadLeft) === '["beforeunload"]' &&
          checkOut.afterReload.length === checkWhole,
        (checkOut.reloadHeld ? 'check held' : 'no check held') + '; leaving ' + askedOf(checkOut.reloadLeft) +
          '; kept ' + checkOut.afterReload.length + ' of ' + checkWhole);
      t.check('and a tap on the tab bar, or Sign out, meanwhile leaves nothing and signs nothing out',
        checkOut.tapHeld && h.pageUrl('settings').test(checkOut.tappedAt) && h.pageUrl('settings').test(checkOut.signOutAt) &&
          checkOut.signedIn === true,
        (checkOut.tapHeld ? 'check held' : 'no check held') + '; tapped, at ' + checkOut.tappedAt + '; Sign out, at ' +
          checkOut.signOutAt + ', signed in ' + checkOut.signedIn);
      t.check('and once Firebase answers, the deletion finishes whole and goes to the home page and nowhere else, asking nothing on the way',
        checkOut.tapHeld && h.pageUrl('swipe').test(checkOut.at) && checkOut.pages.length > 0 &&
          checkOut.pages.every(function (url) { return h.pageUrl('swipe').test(url); }) &&
          JSON.stringify(checkOut.asked) === '[]' && checkOut.after.length === 0,
        'at ' + checkOut.at + '; went to ' + (checkOut.pages.join(' ') || 'no page') + '; asked ' + askedOf(checkOut.asked) +
          '; left: ' + (checkOut.after.join(' ') || 'nothing'));
      const checkRefused = drain(checking.errors, 'accounts:signInWithPassword', 400);
      t.check('and the session logs nothing else but the wrong password\'s refusal',
        checkRefused.length === 1 && checking.errors.length === 0,
        checkRefused.length + ' refused password(s) set aside; ' + (checking.errors.slice(0, 3).join(' | ') || 'nothing else'));

      /* ---- the same at 1280x800 ---- */

      // This spec runs at 390x844, where the prompt is a sheet along the
      // bottom of the window and the links are in the tab bar. Run whole at
      // 1280x800 it stops early, on main as on this tree: 35 checks of 37,
      // at the tab-bar focus check (the tab bar is the phone's alone) and
      // then a click that times out, long before the deletions. So the prompt
      // and the hold were checked at that size by a probe alone. A session of
      // its own at 1280x800, with an account of its own that has something in
      // every collection the purge reaches, where the prompt is a dialog in
      // the middle of the window and the header carries the links: the
      // prompt must open with every document and the sign-in there; with the
      // right password's check held at the network, a click on the header's
      // Matches link and one on Settings' Sign out must leave nothing and
      // sign nothing out; and once the check is let through the deletion must
      // finish whole and go to the home page and nowhere else, asking nothing.
      const deskEmail = 'e2e-desk-' + Date.now() + '@example.com';
      const deskMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: deskEmail, password: password, returnSecureToken: true });
      const deskWho = { uid: deskMade.body && deskMade.body.localId, name: 'Wyn Wide', age: 41, gender: 'woman' };
      const deskFootprint = footprintOf(deskWho, deskEmail, CANDIDATES[1]);
      await seedFootprint(deskFootprint);
      const deskWhole = Object.keys(deskFootprint).length + 1;
      const desking = await h.openSession(ctx.session.context.browser(), h.VIEWPORTS.desktop,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const dk = desking.page;
      const deskAsked = [];
      const deskPages = [];
      dk.on('dialog', function (dialog) { deskAsked.push(dialog.type()); });
      const deskHeld = [];
      const deskOut = {
        viewport: '', opened: false, whilePrompt: [], box: { centred: false, said: 'not measured' }, held: false,
        clickedAt: '', signOutAt: '', signedIn: null, at: '', pages: [], asked: null, after: []
      };
      try {
        await dk.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(dk, '#auth-form');
        await dk.fill('#input-email', deskEmail);
        await dk.fill('#input-password', password);
        await dk.click('#submit-btn');
        await dk.waitForURL(h.pageUrl('settings'));
        await settingsReady(dk);
        deskOut.viewport = await dk.evaluate(function () { return window.innerWidth + 'x' + window.innerHeight; });
        dk.on('framenavigated', function (frame) {
          if (frame === dk.mainFrame()) deskPages.push(frame.url().replace(base, ''));
        });
        await dk.route('**/accounts:signInWithPassword*', function (route) {
          return new Promise(function (resolve) { deskHeld.push(resolve); }).then(function () {
            return route.continue();
          }).catch(function () { /* its page had gone */ });
        });
        await dk.fill('#delete-confirm', 'DELETE');
        await dk.click('#delete-account');
        deskOut.opened = await promptOpen(dk);
        deskOut.whilePrompt = await storedOf(deskFootprint, deskWho.uid);
        // A dialog in the middle of the window, not a sheet along its foot:
        // clear of the foot by more than 40 px, narrower than half the window,
        // and its middle within 40 px of the window's, across and down.
        // Without the last two, a dialog drawn at the top of the window
        // passed: with the backdrop's align-items flex-start at this size, it
        // sat 16 px from the top, its middle 243 px above the window's, and
        // every check passed. Measured once the dialog's entrance has
        // finished, which moves it 18 px and scales it, or a second on,
        // whichever comes first.
        deskOut.box = await dk.evaluate(function () {
          const dialog = document.querySelector('.modal-backdrop .modal');
          return Promise.race([
            Promise.all(dialog.getAnimations().map(function (run) {
              return run.finished.catch(function () { /* cancelled */ });
            })),
            new Promise(function (resolve) { setTimeout(resolve, 1000); })
          ]).then(function () {
            const box = dialog.getBoundingClientRect();
            const across = (box.left + box.right) / 2 - window.innerWidth / 2;
            const down = (box.top + box.bottom) / 2 - window.innerHeight / 2;
            return {
              centred: box.bottom < window.innerHeight - 40 && box.width < window.innerWidth / 2 &&
                Math.abs(across) < 40 && Math.abs(down) < 40,
              said: Math.round(box.width) + 'x' + Math.round(box.height) + ' at ' + Math.round(box.left) + ',' + Math.round(box.top)
            };
          });
        }).catch(function () { return { centred: false, said: 'none' }; });
        if (deskOut.opened) {
          await dk.fill('.modal-backdrop input[type="password"]', password);
          await h.clickModalAction(dk, 'Continue');
          for (let i = 0; i < 100 && !deskHeld.length; i += 1) await dk.waitForTimeout(50);
          deskOut.held = deskHeld.length > 0;
        }
        await h.waitOutRun(dk);
        const pagesBefore = deskPages.length;
        const askedBefore = deskAsked.length;
        await dk.click('[data-zc-nav] .nav-links a[href$="matches.html"]');
        await dk.waitForTimeout(600);
        deskOut.clickedAt = dk.url().replace(base, '');
        if (h.pageUrl('settings').test(dk.url())) {
          await dk.click('button.btn-secondary[data-signout]');
          await dk.waitForTimeout(600);
        }
        deskOut.signOutAt = dk.url().replace(base, '');
        deskOut.signedIn = await dk.evaluate(function () {
          return !!(window.ZC.firebase && window.ZC.firebase.auth && window.ZC.firebase.auth.currentUser);
        }).catch(function () { return null; });
        deskHeld.splice(0).forEach(function (go) { go(); });
        await dk.waitForURL(h.pageUrl('swipe'), { timeout: 20000 }).catch(function () { /* reported below */ });
        deskOut.at = dk.url().replace(base, '');
        deskOut.pages = deskPages.slice(pagesBefore);
        deskOut.asked = deskAsked.slice(askedBefore);
        deskOut.after = await storedOf(deskFootprint, deskWho.uid);
      } finally {
        await desking.context.close();
      }
      t.check('at 1280x800 too, the prompt opens with every document and the sign-in there, a click on the header\'s Matches link or on Sign out while the password is checked leaves nothing and signs nothing out, and the deletion then finishes whole on the home page and nowhere else, asking nothing',
        deskOut.viewport === '1280x800' && deskOut.opened && deskOut.box.centred && deskOut.whilePrompt.length === deskWhole &&
          deskOut.held && h.pageUrl('settings').test(deskOut.clickedAt) && h.pageUrl('settings').test(deskOut.signOutAt) &&
          deskOut.signedIn === true && h.pageUrl('swipe').test(deskOut.at) && deskOut.pages.length > 0 &&
          deskOut.pages.every(function (url) { return h.pageUrl('swipe').test(url); }) &&
          JSON.stringify(deskOut.asked) === '[]' && deskOut.after.length === 0 && desking.errors.length === 0,
        deskOut.viewport + '; ' + (deskOut.opened ? 'asked in a dialog ' + deskOut.box.said + (deskOut.box.centred ? '' : ' (not centred)') : 'no prompt') +
          ' with ' + deskOut.whilePrompt.length + ' of ' + deskWhole + ' there; ' + (deskOut.held ? 'check held' : 'no check held') +
          '; clicked, at ' + deskOut.clickedAt + '; Sign out, at ' + deskOut.signOutAt + ', signed in ' + deskOut.signedIn +
          '; at ' + deskOut.at + ' via ' + (deskOut.pages.join(' ') || 'no page') + '; asked ' + askedOf(deskOut.asked) +
          '; left: ' + (deskOut.after.join(' ') || 'nothing') + (desking.errors.length ? '; ' + desking.errors[0] : ''));

      /* ---- a deletion cut off by a reload, said on the next load and finished from there ---- */

      // A page left part-way through a deletion all the same, its question
      // answered Leave, is cut off there, and the page it came back to said
      // nothing of it. Measured against the emulators at 390x844, four runs, a
      // reload 150 ms after Continue: Settings came back 192 and 211 ms after
      // Continue at the emulators' own speed, and 1,485 and 1,496 ms after it
      // with each Auth request 400 ms slower, each Firestore post 150 ms
      // slower and the load of Settings 1,300 ms slower, each time with the
      // account's report deleted, its six other documents and its sign-in
      // kept, and nothing in the delete section or in a toast. iOS Safari asks
      // nothing before a reload, Back or a closed tab. Settings now notes in
      // localStorage that the deletion has begun, as the purge begins, and
      // takes the note away once the sign-in has gone, and says on a load
      // meanwhile that the deletion did not finish. A session of its own,
      // with an account of its own that has something in every collection the
      // purge reaches; another account is in the note before it signs in, as a
      // deletion of that account begun in this browser and cut off leaves it.
      // Every batch the page commits is counted, and the purge's second is
      // held, as a slow connection holds it, once its first, the account's
      // report, has landed; then the page is reloaded, as a person reloads it,
      // and the question is answered Leave (see harness.openSession). The load
      // before the deletion, with only the other account noted, must have said
      // nothing, and Cancel on the prompt there must say that nothing was
      // deleted; the one after it must say the deletion did not finish,
      // with only the report gone. There, Cancel on the prompt, and Continue
      // with its box empty, must delete nothing more and say so, and that the
      // deletion that did not finish may already have removed some of the
      // data, never that nothing was deleted: before onDeleteAccount read the
      // note, Cancel there said "Nothing was deleted." in place of the notice.
      // Then the tab is closed, and Settings opened in a new one, which has a
      // sessionStorage of its own, must say the same as it loads; the deletion
      // finished from there, the password asked again, must delete the rest
      // and the sign-in, land on the home page, and take the account out of
      // the note, and only that account.
      const resumeEmail = 'e2e-resume-' + Date.now() + '@example.com';
      const resumeMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: resumeEmail, password: password, returnSecureToken: true });
      const resumeWho = { uid: resumeMade.body && resumeMade.body.localId, name: 'Ren Resumed', age: 37, gender: 'man' };
      const resumeFootprint = footprintOf(resumeWho, resumeEmail, CANDIDATES[0]);
      await seedFootprint(resumeFootprint);
      const resumeWhole = Object.keys(resumeFootprint).length + 1;
      const resuming = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      let np = resuming.page;
      const resumeAsked = [];
      np.on('dialog', function (dialog) { resumeAsked.push(dialog.type()); });
      // What Settings says once it has loaded, read a second on, by when
      // whatever it says as it loads is on screen: the delete section's
      // message, and the toasts.
      const loadSaid = async function (tab) {
        await tab.waitForTimeout(1000);
        return tab.evaluate(function () {
          const error = document.getElementById('error-delete');
          return {
            error: error ? error.textContent.trim() : '',
            toasts: Array.prototype.map.call(document.querySelectorAll('.toast-host .toast'), function (node) {
              return node.textContent.trim();
            })
          };
        }).catch(function () { return { error: 'not read', toasts: [] }; });
      };
      const unfinished = 'Your account’s deletion did not finish, and it is not all-or-nothing — some of your data may already be gone. ' +
        'Your sign-in still works, so type DELETE and press “Delete my account” to remove the rest.';
      const unfinishedToast = 'Your account’s deletion did not finish. Run it again to remove the rest.';
      // What Cancel, and Continue with the box empty, say on an account whose
      // deletion did not finish.
      const nothingMore = ' The deletion that did not finish may already have removed some of your data.';
      const cancelledMore = 'Nothing more was deleted.' + nothingMore;
      const emptyMore = 'No password was entered, so nothing more was deleted. Enter it and try again.' + nothingMore;
      // The other account in the note, by its uid.
      const resumeOther = 'e2e-resume-other-' + Date.now();
      const notRead = { error: 'not read', toasts: [] };
      const resumeOut = {
        before: [], loaded: notRead, othersNoted: null, otherCancelled: false, otherCancelSaid: nothingSaid,
        held: false, asked: null, reloaded: notRead, left: [],
        cancelled: false, cancelSaid: nothingSaid, emptied: false, emptySaid: nothingSaid, answered: [],
        tab: notRead, again: false, at: '', after: [], noted: null, othersLeft: null
      };
      try {
        await np.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(np, '#auth-form');
        await np.evaluate(function (other) {
          const noted = {};
          noted[other] = true;
          window.localStorage.setItem('zc.deleting', JSON.stringify(noted));
        }, resumeOther);
        await np.fill('#input-email', resumeEmail);
        await np.fill('#input-password', password);
        await np.click('#submit-btn');
        await np.waitForURL(h.pageUrl('settings'));
        await settingsReady(np);
        resumeOut.before = await storedOf(resumeFootprint, resumeWho.uid);
        resumeOut.loaded = await loadSaid(np);
        // Which accounts the note held as the page loaded.
        resumeOut.othersNoted = await np.evaluate(function () {
          try {
            return Object.keys(JSON.parse(window.localStorage.getItem('zc.deleting') || '{}'));
          } catch (err) {
            return 'unreadable: ' + err.message;
          }
        }).catch(function () { return null; });
        // Asked there, with only the other account noted, and answered
        // Cancel; then the half second in which a press near Cancel's is
        // taken as the rest of its run (swallowRestOfRun in settings.js).
        await np.fill('#delete-confirm', 'DELETE');
        await np.click('#delete-account');
        resumeOut.otherCancelled = await promptOpen(np);
        if (resumeOut.otherCancelled) {
          await h.clickModalAction(np, 'Cancel');
          resumeOut.otherCancelSaid = await deleteSaid(np);
          await h.waitOutRun(np);
        }
        // The purge's batches are its deletes: the reports' first, then a
        // conversation's messages (see deleteAccountData). No other write
        // Settings makes is a batch.
        await np.evaluate(function () {
          const batch = Object.getPrototypeOf(window.ZC.firebase.db.batch());
          const commit = batch.commit;
          window.__commits = 0;
          batch.commit = function () {
            window.__commits += 1;
            if (window.__commits === 1) return commit.apply(this, arguments);
            return new Promise(function () { /* held until the page goes */ });
          };
        });
        await np.fill('#delete-confirm', 'DELETE');
        await np.click('#delete-account');
        resumeOut.held = await confirmItsMe(np, password) &&
          await np.waitForFunction(function () { return window.__commits === 2; }, null, { timeout: 10000 })
            .then(function () { return true; }, function () { return false; });
        const askedBefore = resumeAsked.length;
        await np.evaluate(function () { window.location.reload(); }).catch(function () { /* the page went */ });
        // Up again: a page of its own, which has counted nothing.
        await np.waitForFunction(function () {
          const hint = document.getElementById('signout-hint');
          return window.__commits === undefined && !!hint && /other devices/.test(hint.textContent) &&
            document.getElementById('input-name').value !== '';
        }, null, { timeout: 20000 }).catch(function () { /* reported below */ });
        resumeOut.asked = resumeAsked.slice(askedBefore);
        resumeOut.reloaded = await loadSaid(np);
        resumeOut.left = await storedOf(resumeFootprint, resumeWho.uid);
        // Asked there, and answered Cancel, then Continue with the box
        // empty, Delete pressed again as the box still reads DELETE once the
        // page has given the button back, and after the half second in which
        // a press near Cancel's is taken as the rest of its run
        // (swallowRestOfRun in settings.js). The reload left the box empty,
        // so it is filled first.
        await np.fill('#delete-confirm', 'DELETE');
        await np.click('#delete-account');
        resumeOut.cancelled = await promptOpen(np);
        if (resumeOut.cancelled) {
          await h.clickModalAction(np, 'Cancel');
          resumeOut.cancelSaid = await deleteSaid(np);
          await h.waitOutRun(np);
          const given = await np.evaluate(function () {
            const button = document.getElementById('delete-account');
            return !!button && !button.disabled;
          }).catch(function () { return false; });
          if (given) await np.click('#delete-account');
          resumeOut.emptied = given && await confirmItsMe(np, '');
          resumeOut.emptySaid = await deleteSaid(np);
        }
        resumeOut.answered = await storedOf(resumeFootprint, resumeWho.uid);
        // The tab closed, and Settings opened in a new one, as when the person
        // comes back another day. The sign-in is the session's, and stays.
        await np.close();
        np = resuming.watch(await resuming.context.newPage());
        np.on('dialog', function (dialog) { resumeAsked.push(dialog.type()); return dialog.accept(); });
        await np.goto(base + '/settings.html', { waitUntil: 'domcontentloaded' });
        await settingsReady(np);
        resumeOut.tab = await loadSaid(np);
        await np.fill('#delete-confirm', 'DELETE');
        await np.click('#delete-account');
        resumeOut.again = await confirmItsMe(np, password);
        await np.waitForURL(h.pageUrl('swipe'), { timeout: 20000 }).catch(function () { /* reported below */ });
        resumeOut.at = np.url().replace(base, '');
        resumeOut.after = await storedOf(resumeFootprint, resumeWho.uid);
        // The note Settings keeps (DELETING_KEY in settings.js), read on the
        // home page the deletion went to.
        resumeOut.noted = await np.evaluate(function (uid) {
          try {
            return Object.prototype.hasOwnProperty.call(JSON.parse(window.localStorage.getItem('zc.deleting') || '{}'), uid);
          } catch (err) {
            return 'unreadable: ' + err.message;
          }
        }, resumeWho.uid).catch(function () { return null; });
        resumeOut.othersLeft = await np.evaluate(function () {
          try {
            return Object.keys(JSON.parse(window.localStorage.getItem('zc.deleting') || '{}'));
          } catch (err) {
            return 'unreadable: ' + err.message;
          }
        }).catch(function () { return null; });
      } finally {
        await resuming.context.close();
      }
      t.check('Settings says nothing as it loads of a deletion this browser began for another account and did not see finish, and Cancel on the prompt there says that nothing was deleted',
        resumeOut.before.length === resumeWhole && JSON.stringify(resumeOut.othersNoted) === JSON.stringify([resumeOther]) &&
          resumeOut.loaded.error === '' && resumeOut.loaded.toasts.length === 0 && resumeOut.otherCancelled &&
          resumeOut.otherCancelSaid.error === 'Nothing was deleted.' &&
          resumeOut.otherCancelSaid.toasts.indexOf('Nothing was deleted.') !== -1,
        'noted ' + JSON.stringify(resumeOut.othersNoted) + ' (the other account ' + resumeOther + '); loaded saying ' +
          JSON.stringify(resumeOut.loaded.error.slice(0, 44)) + ', toasts ' + JSON.stringify(resumeOut.loaded.toasts) + '; ' +
          (resumeOut.otherCancelled ? '' : 'no prompt; ') + 'Cancel said ' + JSON.stringify(resumeOut.otherCancelSaid.error) +
          ', toasts ' + JSON.stringify(resumeOut.otherCancelSaid.toasts));
      t.check('a deletion cut off by a reload part-way through its purge, answered Leave, is said on the next load of Settings, which said nothing before it began: it did not finish, and how to finish it',
        resumeOut.before.length === resumeWhole && resumeOut.loaded.error === '' && resumeOut.loaded.toasts.length === 0 &&
          resumeOut.held && JSON.stringify(resumeOut.asked) === '["beforeunload"]' &&
          resumeOut.left.join(' ') === 'signIn users discovery swipe likeAtIt match message' &&
          resumeOut.reloaded.error === unfinished && resumeOut.reloaded.toasts.indexOf(unfinishedToast) !== -1,
        'loaded saying ' + JSON.stringify(resumeOut.loaded.error.slice(0, 20)) + ', ' + resumeOut.loaded.toasts.length +
          ' toast(s); ' + (resumeOut.held ? 'purge held at its second commit' : 'no purge held') + '; leaving asked ' +
          askedOf(resumeOut.asked) + '; reloaded saying ' + JSON.stringify(resumeOut.reloaded.error.slice(0, 44)) +
          ', toasts ' + JSON.stringify(resumeOut.reloaded.toasts) + '; left: ' + (resumeOut.left.join(' ') || 'nothing'));
      t.check('and there Cancel on the prompt, and Continue with its box empty, delete nothing more and say so, and that the deletion that did not finish may already have removed some of the data, never that nothing was deleted',
        resumeOut.cancelled && resumeOut.cancelSaid.error === cancelledMore && resumeOut.cancelSaid.toasts.indexOf(cancelledMore) !== -1 &&
          resumeOut.cancelSaid.button === 'Delete my account' && resumeOut.emptied &&
          resumeOut.emptySaid.error === emptyMore && resumeOut.emptySaid.toasts.indexOf(emptyMore) !== -1 &&
          resumeOut.emptySaid.button === 'Delete my account' &&
          resumeOut.answered.join(' ') === 'signIn users discovery swipe likeAtIt match message',
        (resumeOut.cancelled ? '' : 'no prompt; ') + 'Cancel said ' + JSON.stringify(resumeOut.cancelSaid.error) + ', toasts ' +
          JSON.stringify(resumeOut.cancelSaid.toasts) + ', button ' + JSON.stringify(resumeOut.cancelSaid.button) + '; ' +
          (resumeOut.emptied ? '' : 'not asked again; ') + 'the box empty said ' + JSON.stringify(resumeOut.emptySaid.error) +
          ', button ' + JSON.stringify(resumeOut.emptySaid.button) + '; left: ' + (resumeOut.answered.join(' ') || 'nothing'));
      t.check('and Settings opened in a new tab once that one is closed says the same as it loads, and the deletion finished from there, the password asked again, deletes the rest and the sign-in, lands on the home page and takes the account out of the note, and only that account',
        resumeOut.tab.error === unfinished && resumeOut.tab.toasts.indexOf(unfinishedToast) !== -1 && resumeOut.again &&
          h.pageUrl('swipe').test(resumeOut.at) && resumeOut.after.length === 0 && resumeOut.noted === false &&
          JSON.stringify(resumeOut.othersLeft) === JSON.stringify([resumeOther]) && resuming.errors.length === 0,
        'new tab saying ' + JSON.stringify(resumeOut.tab.error.slice(0, 44)) + '; ' + (resumeOut.again ? 'asked again' : 'not asked') +
          '; at ' + resumeOut.at + '; left: ' + (resumeOut.after.join(' ') || 'nothing') + '; noted ' + resumeOut.noted +
          ', the note holding ' + JSON.stringify(resumeOut.othersLeft) +
          (resuming.errors.length ? '; ' + resuming.errors[0] : ''));

      /* ---- a purge that outlasts Firebase's recent-login window ---- */

      // The prompt comes before the purge, so the purge and the sign-in's
      // deletion run inside Firebase's recent-login window; a purge that
      // outlasts it is refused the sign-in's deletion
      // (auth/requires-recent-login), and the person is asked again after
      // it. The Auth emulator never refuses that, so account.delete() is made
      // to, once, as Firebase does for an older sign-in. Measured that way
      // before the page said otherwise: Cancel on the prompt asked again said
      // "Sign in again and repeat “Delete account” to finish.", where the
      // person was still signed in, the button reads "Delete my account",
      // and pressing it again asked once for the password and finished the
      // deletion. The prompt answered with its box empty said only "Nothing
      // was deleted.", and marked the DELETE box, which read DELETE as it
      // should, with aria-invalid="true" and the error colour; and Enter in
      // its box with the password typed did nothing in 1,200 ms, the prompt
      // still open and no request sent; an Enter held on Delete my account
      // opened the prompt, and the ten repeats that followed landed in its
      // box. A session of its own, with an account of its own that has
      // something in every collection the purge reaches, holds Enter on
      // Delete my account, answers the prompt with its box empty, then with
      // the password and Enter, then Cancel on the prompt asked again after
      // the purge, and presses Delete my account again.
      const lateEmail = 'e2e-late-' + Date.now() + '@example.com';
      const lateMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: lateEmail, password: password, returnSecureToken: true });
      const lateWho = { uid: lateMade.body && lateMade.body.localId, name: 'Lee Late', age: 35, gender: 'man' };
      const lateFootprint = footprintOf(lateWho, lateEmail, CANDIDATES[2]);
      await seedFootprint(lateFootprint);
      const lateWhole = Object.keys(lateFootprint).length + 1;
      const late = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const lp = late.page;
      const lateOut = {
        heldOpened: false, held: { open: 0, inBox: false, said: '' },
        emptyOpened: false, emptySaid: nothingSaid, afterEmpty: [], enterOpened: false, enterAnswered: false,
        askedAgain: false, whileAskedAgain: [], lateSaid: nothingSaid, afterLate: [], thirdOpened: false,
        at: '', after: []
      };
      // Delete pressed again, once the page has given the button back and
      // the half second after the press that closed the prompt has passed;
      // says whether it had.
      const pressDeleteAgain = async function () {
        await h.waitOutRun(lp);
        const back = await lp.evaluate(function () {
          const button = document.getElementById('delete-account');
          return !!button && !button.disabled;
        }).catch(function () { return false; });
        if (back) await lp.click('#delete-account');
        return back;
      };
      try {
        await lp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(lp, '#auth-form');
        await lp.fill('#input-email', lateEmail);
        await lp.fill('#input-password', password);
        await lp.click('#submit-btn');
        await lp.waitForURL(h.pageUrl('settings'));
        await settingsReady(lp);
        // account.delete() refused the first time it is asked, as Firebase
        // refuses a session that signed in too long ago, and counted.
        await lp.evaluate(function () {
          const user = window.ZC.firebase.auth.currentUser;
          const real = user.delete.bind(user);
          window.__deletes = 0;
          user.delete = function () {
            window.__deletes += 1;
            if (window.__deletes > 1) return real();
            const stale = new Error('Firebase: This operation is sensitive and requires recent authentication. (auth/requires-recent-login).');
            stale.code = 'auth/requires-recent-login';
            return Promise.reject(stale);
          };
        });
        // An Enter held on Delete my account, from the keyboard: the first
        // press, then ten repeats.
        await lp.fill('#delete-confirm', 'DELETE');
        await lp.focus('#delete-account');
        await lp.keyboard.down('Enter');
        for (let i = 0; i < 10; i += 1) {
          await lp.waitForTimeout(35);
          await lp.keyboard.down('Enter');
        }
        await lp.keyboard.up('Enter');
        lateOut.heldOpened = await promptOpen(lp);
        lateOut.held = await lp.evaluate(function () {
          const focus = document.activeElement;
          const error = document.getElementById('error-delete');
          return {
            open: document.querySelectorAll('.modal-backdrop').length,
            inBox: !!focus && focus.matches('.modal-backdrop input[type="password"]'),
            said: error ? error.textContent.trim() : ''
          };
        }).catch(function () { return { open: 0, inBox: false, said: 'not read' }; });
        if (lateOut.held.open) {
          await h.clickModalAction(lp, 'Cancel');
          await deleteSaid(lp);
        }
        lateOut.emptyOpened = await pressDeleteAgain() && await promptOpen(lp);
        if (lateOut.emptyOpened) {
          await h.clickModalAction(lp, 'Continue');
          lateOut.emptySaid = await deleteSaid(lp);
          lateOut.afterEmpty = await storedOf(lateFootprint, lateWho.uid);
          lateOut.enterOpened = await pressDeleteAgain() && await promptOpen(lp);
        }
        if (lateOut.enterOpened) {
          await lp.fill('.modal-backdrop input[type="password"]', password);
          await lp.press('.modal-backdrop input[type="password"]', 'Enter');
          // Answered, the purge runs and then the sign-in's deletion is asked
          // for, and refused.
          lateOut.enterAnswered = await lp.waitForFunction(function () { return window.__deletes === 1; }, null, { timeout: 10000 })
            .then(function () { return true; }, function () { return false; });
          // Left open, Continue answers it instead, so that what follows is
          // measured all the same.
          if (!lateOut.enterAnswered) {
            await h.clickModalAction(lp, 'Continue');
            await lp.waitForFunction(function () { return window.__deletes === 1; }, null, { timeout: 10000 }).catch(function () {});
          }
          lateOut.askedAgain = await promptOpen(lp);
          lateOut.whileAskedAgain = await storedOf(lateFootprint, lateWho.uid);
        }
        if (lateOut.askedAgain) {
          // Settings logs every failed deletion as an error: tolerated by its
          // words alone, and only while this one stops.
          late.expectConsoleError(/\[zc\] Account deletion failed/);
          await h.clickModalAction(lp, 'Cancel');
          lateOut.lateSaid = await deleteSaid(lp);
          late.expectConsoleError(null);
          lateOut.afterLate = await storedOf(lateFootprint, lateWho.uid);
          lateOut.thirdOpened = await pressDeleteAgain() && await confirmItsMe(lp, password);
        }
        await lp.waitForURL(h.pageUrl('swipe'), { timeout: 20000 }).catch(function () { /* reported below */ });
        lateOut.at = lp.url().replace(base, '');
        lateOut.after = await storedOf(lateFootprint, lateWho.uid);
      } finally {
        await late.context.close();
      }
      t.check('an Enter held on Delete my account opens the prompt with the focus in its password box, and its repeats answer nothing',
        lateOut.heldOpened && lateOut.held.open === 1 && lateOut.held.inBox && lateOut.held.said === '',
        (lateOut.heldOpened ? 'open' : 'not open') + ' after the repeats; ' + JSON.stringify(lateOut.held));
      t.check('answered with its box empty, the prompt deletes nothing and says no password was entered, the DELETE box left unmarked',
        lateOut.emptyOpened && lateOut.emptySaid.error === 'No password was entered, so nothing was deleted. Enter it and try again.' &&
          lateOut.emptySaid.toasts.indexOf(lateOut.emptySaid.error) !== -1 && lateOut.emptySaid.button === 'Delete my account' &&
          lateOut.emptySaid.invalid === null && lateOut.emptySaid.marked === false && lateOut.afterEmpty.length === lateWhole,
        'said ' + JSON.stringify(lateOut.emptySaid.error.slice(0, 40)) + '; aria-invalid ' + lateOut.emptySaid.invalid +
          ', marked ' + lateOut.emptySaid.marked + '; kept ' + lateOut.afterEmpty.length + ' of ' + lateWhole);
      t.check('and Enter in its box, with the password typed, answers it as Continue does',
        lateOut.enterOpened && lateOut.enterAnswered,
        lateOut.enterOpened ? (lateOut.enterAnswered ? 'the purge ran' : 'still open after 10 s') : 'no prompt');
      t.check('a purge that outlasts Firebase\'s recent-login window asks again after it; Cancel there says the data was deleted and the sign-in was not, and Delete my account pressed again finishes',
        lateOut.askedAgain && JSON.stringify(lateOut.whileAskedAgain) === '["signIn"]' &&
          lateOut.lateSaid.error === 'Your data was deleted, but the sign-in itself was not. Press “Delete my account” again to finish.' &&
          lateOut.lateSaid.button === 'Delete my account' && JSON.stringify(lateOut.afterLate) === '["signIn"]' &&
          lateOut.thirdOpened && h.pageUrl('swipe').test(lateOut.at) && lateOut.after.length === 0,
        (lateOut.askedAgain ? 'asked again, ' + lateOut.whileAskedAgain.join(' ') + ' left' : 'not asked again') + '; said ' +
          JSON.stringify(lateOut.lateSaid.error.slice(55, 100)) + '; at ' + lateOut.at + '; left: ' + (lateOut.after.join(' ') || 'nothing'));
      t.check('and the session logs nothing else',
        late.errors.length === 0, late.errors.slice(0, 3).join(' | ') || 'nothing');

      /* ---- the account deleted on another device while the prompt is open ---- */

      // The prompt can be open on one device while the account is deleted on
      // another. Measured against the emulators before Settings asked
      // Firebase about the refusal: the right password was refused
      // auth/user-mismatch, and the page said "That is not the account signed
      // in here, so nothing was deleted." and stayed on Settings, signed in,
      // which was false twice over: it was that account, and the other device
      // had deleted it. A session of its own, with an account of its own,
      // whose sign-in is deleted through the emulator while the prompt is
      // open. The Auth emulator runs with email enumeration protection off,
      // as the reset check above has it, so this, and every deletion here up
      // to the sessions that switch it on (below the could-not-confirm one),
      // holds for a project with it off; with it on, Firebase answers that
      // password as it answers a wrong one.
      //
      // The sentence is read on the sign-in page the person lands on, once it
      // has settled, not on Settings as it goes. Settings used to say it
      // itself, after the session's end had begun to take the page to the
      // sign-in page, and this check read it from an observer that copied each
      // line into sessionStorage as it was written, which never asked whether
      // anyone could have read it. Measured against the emulators at 390x844:
      // it was written 2 ms after the page began to leave and was on screen
      // for 13 ms, one frame, and the sign-in page said nothing; at 1280x800
      // for 18 ms with no frame drawn. That observer is kept for what
      // Settings must never say, however briefly, and a listener beside it
      // counts how often the page says it is leaving (`zc:leaving`): once,
      // straight for the sign-in page that says why.
      const signInPageSays = async function (tab) {
        await tab.waitForSelector('[data-auth-page][data-view]', { timeout: 10000 }).catch(function () { /* read below */ });
        await tab.waitForTimeout(1000);
        return tab.evaluate(function () {
          const line = document.getElementById('auth-alert');
          const box = line ? line.getBoundingClientRect() : null;
          return {
            text: line ? line.textContent.trim() : '',
            drawn: !!line && !line.classList.contains('hidden') && !!box && box.width > 0 && box.height > 0,
            at: location.pathname + location.search
          };
        }).catch(function () { return { text: '', drawn: false, at: '' }; });
      };
      const vanishEmail = 'e2e-vanish-' + Date.now() + '@example.com';
      const vanishMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: vanishEmail, password: password, returnSecureToken: true });
      const vanishWho = { uid: vanishMade.body && vanishMade.body.localId, name: 'Val Vanished', age: 36, gender: 'woman' };
      await seedFootprint({ users: ['users/' + vanishWho.uid, Object.assign(userDoc(vanishWho), { email: vanishEmail })] });
      const vanishing = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const vp = vanishing.page;
      const vanishOut = {
        opened: false, removed: 0, at: '', said: [], leaving: 0, as: { signedIn: null, firebase: null },
        signIn: { text: '', drawn: false, at: '' }
      };
      try {
        await vp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(vp, '#auth-form');
        await vp.fill('#input-email', vanishEmail);
        await vp.fill('#input-password', password);
        await vp.click('#submit-btn');
        await vp.waitForURL(h.pageUrl('settings'));
        await settingsReady(vp);
        // Every line the delete section and the toasts say, once each, in
        // the order said, and each time the page says it is leaving.
        await vp.evaluate(function () {
          sessionStorage.setItem('e2e-said', '[]');
          sessionStorage.setItem('e2e-leaving', '0');
          window.addEventListener('zc:leaving', function () {
            sessionStorage.setItem('e2e-leaving', String(Number(sessionStorage.getItem('e2e-leaving')) + 1));
          });
          new MutationObserver(function () {
            const said = JSON.parse(sessionStorage.getItem('e2e-said') || '[]');
            const lines = Array.prototype.map.call(document.querySelectorAll('.toast-host .toast'), function (node) {
              return node.textContent.trim();
            });
            const error = document.getElementById('error-delete');
            if (error && error.textContent.trim()) lines.push(error.textContent.trim());
            lines.forEach(function (line) { if (said.indexOf(line) === -1) said.push(line); });
            sessionStorage.setItem('e2e-said', JSON.stringify(said));
          }).observe(document.body, { childList: true, subtree: true, characterData: true });
        });
        await vp.fill('#delete-confirm', 'DELETE');
        await vp.click('#delete-account');
        vanishOut.opened = await promptOpen(vp);
        vanishOut.removed = (await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:delete',
          { localId: vanishWho.uid })).status;
        if (vanishOut.opened) {
          await vp.fill('.modal-backdrop input[type="password"]', password);
          await h.clickModalAction(vp, 'Continue');
        }
        // Bounded: a page that stays signed in never goes.
        await vp.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
        vanishOut.signIn = await signInPageSays(vp);
        vanishOut.at = vp.url();
        vanishOut.said = await vp.evaluate(function () {
          return JSON.parse(sessionStorage.getItem('e2e-said') || '[]');
        }).catch(function () { return []; });
        vanishOut.leaving = await vp.evaluate(function () {
          return Number(sessionStorage.getItem('e2e-leaving'));
        }).catch(function () { return 0; });
        vanishOut.as = await vp.evaluate(function () {
          return window.ZC.auth.ready.then(function () {
            const fb = window.ZC.firebase && window.ZC.firebase.auth;
            return { signedIn: !!window.ZC.auth.current, firebase: !!(fb && fb.currentUser) };
          });
        }).catch(function () { return { signedIn: null, firebase: null }; });
      } finally {
        await vanishing.context.close();
      }
      // Firebase refuses the password for the deleted account, and then the
      // lookup that asks after it, and the browser logs each refusal as a
      // failed resource; nothing else may be logged.
      const vanishRefused = drain(vanishing.errors, 'accounts:signInWithPassword', 400)
        .concat(drain(vanishing.errors, 'accounts:lookup', 400));
      t.check('a password given for an account deleted on another device while the prompt was open sends the page to the sign-in page, signed out, which says, once it has settled, that the account no longer exists',
        vanishOut.opened && vanishOut.removed === 200 &&
          vanishOut.signIn.text === 'This account no longer exists.' && vanishOut.signIn.drawn &&
          vanishOut.said.indexOf('That is not the account signed in here, so nothing was deleted.') === -1 && vanishOut.leaving === 1 &&
          h.pageUrl('auth').test(vanishOut.at) && h.pageUrl('settings').test(new URL(vanishOut.at).searchParams.get('next') || '') &&
          !new URL(vanishOut.at).searchParams.has('ended') &&
          vanishOut.as.signedIn === false && vanishOut.as.firebase === false &&
          vanishRefused.length === 2 && vanishing.errors.length === 0,
        'sign-in page says ' + JSON.stringify(vanishOut.signIn.text.slice(0, 30)) + (vanishOut.signIn.drawn ? '' : ' (not drawn)') +
          '; Settings said ' + vanishOut.said.length + ', left ' + vanishOut.leaving + 'x; at ' + vanishOut.at.replace(base, '') + '; ' +
          JSON.stringify(vanishOut.as) + '; ' + vanishRefused.length + ' refusal(s), ' + vanishing.errors.length + ' other');

      // A disabled account has not gone: its sign-in and its documents are
      // still stored, and Firebase will not serve it. Measured against the
      // emulators before Settings told the two apart, with the account
      // disabled through the emulator while the prompt was open: the right
      // password was told "This account no longer exists.", and the page went
      // to the sign-in page, signed out, with the account's sign-in and its
      // seven documents still stored. It is now told the account has been
      // disabled, and its session still ends, as for an account that has
      // gone. A session of its own, with an account of its own holding its
      // account document, disabled through the emulator while the prompt is
      // open. The sentence is read on the sign-in page once it has settled,
      // as above: Settings used to write it 2 ms after the page began to
      // leave, and it was on screen for 13 ms, one frame, at 390x844. The
      // sign-in page says it once: loaded again, it says nothing. Another
      // account is in this browser's note of deletions begun and not seen
      // finish (DELETING_KEY in settings.js), which must change none of it:
      // only this account's own place in the note may (see the check after
      // this one).
      const disabledOther = 'e2e-disabled-other-' + Date.now();
      const disabledEmail = 'e2e-disabled-' + Date.now() + '@example.com';
      const disabledMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: disabledEmail, password: password, returnSecureToken: true });
      const disabledWho = { uid: disabledMade.body && disabledMade.body.localId, name: 'Dee Disabled', age: 37, gender: 'woman' };
      const disabledFootprint = { users: ['users/' + disabledWho.uid, Object.assign(userDoc(disabledWho), { email: disabledEmail })] };
      await seedFootprint(disabledFootprint);
      const disabling = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const dp = disabling.page;
      const disabledOut = {
        opened: false, disabled: 0, at: '', said: [], leaving: 0, as: { signedIn: null, firebase: null }, kept: [],
        signIn: { text: '', drawn: false, at: '' }, reloaded: { text: '', drawn: false, at: '' }, noted: null
      };
      try {
        await dp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(dp, '#auth-form');
        await dp.evaluate(function (other) {
          const noted = {};
          noted[other] = true;
          window.localStorage.setItem('zc.deleting', JSON.stringify(noted));
        }, disabledOther);
        await dp.fill('#input-email', disabledEmail);
        await dp.fill('#input-password', password);
        await dp.click('#submit-btn');
        await dp.waitForURL(h.pageUrl('settings'));
        await settingsReady(dp);
        await dp.evaluate(function () {
          sessionStorage.setItem('e2e-said', '[]');
          sessionStorage.setItem('e2e-leaving', '0');
          window.addEventListener('zc:leaving', function () {
            sessionStorage.setItem('e2e-leaving', String(Number(sessionStorage.getItem('e2e-leaving')) + 1));
          });
          new MutationObserver(function () {
            const said = JSON.parse(sessionStorage.getItem('e2e-said') || '[]');
            const lines = Array.prototype.map.call(document.querySelectorAll('.toast-host .toast'), function (node) {
              return node.textContent.trim();
            });
            const error = document.getElementById('error-delete');
            if (error && error.textContent.trim()) lines.push(error.textContent.trim());
            lines.forEach(function (line) { if (said.indexOf(line) === -1) said.push(line); });
            sessionStorage.setItem('e2e-said', JSON.stringify(said));
          }).observe(document.body, { childList: true, subtree: true, characterData: true });
        });
        await dp.fill('#delete-confirm', 'DELETE');
        await dp.click('#delete-account');
        disabledOut.opened = await promptOpen(dp);
        disabledOut.disabled = (await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:update',
          { localId: disabledWho.uid, disableUser: true })).status;
        if (disabledOut.opened) {
          await dp.fill('.modal-backdrop input[type="password"]', password);
          await h.clickModalAction(dp, 'Continue');
        }
        // Bounded: a page that stays signed in never goes.
        await dp.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
        disabledOut.signIn = await signInPageSays(dp);
        disabledOut.at = dp.url();
        disabledOut.said = await dp.evaluate(function () {
          return JSON.parse(sessionStorage.getItem('e2e-said') || '[]');
        }).catch(function () { return []; });
        disabledOut.leaving = await dp.evaluate(function () {
          return Number(sessionStorage.getItem('e2e-leaving'));
        }).catch(function () { return 0; });
        disabledOut.as = await dp.evaluate(function () {
          return window.ZC.auth.ready.then(function () {
            const fb = window.ZC.firebase && window.ZC.firebase.auth;
            return { signedIn: !!window.ZC.auth.current, firebase: !!(fb && fb.currentUser) };
          });
        }).catch(function () { return { signedIn: null, firebase: null }; });
        // The note as the sign-in page finds it: the other account still, and
        // nothing of this one.
        disabledOut.noted = await dp.evaluate(function () {
          try {
            return Object.keys(JSON.parse(window.localStorage.getItem('zc.deleting') || '{}'));
          } catch (err) {
            return 'unreadable: ' + err.message;
          }
        }).catch(function () { return null; });
        if (h.pageUrl('auth').test(dp.url())) {
          await dp.reload({ waitUntil: 'domcontentloaded' });
          disabledOut.reloaded = await signInPageSays(dp);
        }
      } finally {
        await disabling.context.close();
      }
      disabledOut.kept = await storedOf(disabledFootprint, disabledWho.uid);
      // Firebase refuses the password for the disabled account, and then the
      // lookup that asks after it, as for the deleted one above.
      const disabledRefused = drain(disabling.errors, 'accounts:signInWithPassword', 400)
        .concat(drain(disabling.errors, 'accounts:lookup', 400));
      t.check('and one given for an account disabled while the prompt was open deletes nothing of it and sends the page to the sign-in page, signed out, which says, once it has settled, that the account has been disabled, so nothing was deleted, though this browser has another account\'s deletion noted as unfinished, and says nothing loaded again',
        disabledOut.opened && disabledOut.disabled === 200 &&
          disabledOut.signIn.text === 'This account has been disabled, so nothing was deleted.' && disabledOut.signIn.drawn &&
          disabledOut.reloaded.text === '' && !disabledOut.reloaded.drawn && h.pageUrl('auth').test(disabledOut.reloaded.at) &&
          disabledOut.said.indexOf('This account no longer exists.') === -1 && disabledOut.leaving === 1 && disabledOut.kept.length === 2 &&
          h.pageUrl('auth').test(disabledOut.at) && h.pageUrl('settings').test(new URL(disabledOut.at).searchParams.get('next') || '') &&
          !new URL(disabledOut.at).searchParams.has('ended') &&
          disabledOut.as.signedIn === false && disabledOut.as.firebase === false &&
          JSON.stringify(disabledOut.noted) === JSON.stringify([disabledOther]) &&
          disabledRefused.length === 2 && disabling.errors.length === 0,
        'sign-in page says ' + JSON.stringify(disabledOut.signIn.text.slice(0, 30)) + (disabledOut.signIn.drawn ? '' : ' (not drawn)') +
          ', reloaded ' + JSON.stringify(disabledOut.reloaded.text.slice(0, 20)) + '; Settings said ' + disabledOut.said.length +
          ', left ' + disabledOut.leaving + 'x; kept ' + (disabledOut.kept.join(' ') || 'nothing') + '; at ' +
          disabledOut.at.replace(base, '') + '; ' + JSON.stringify(disabledOut.as) + '; noted ' + JSON.stringify(disabledOut.noted) +
          ' (the other account ' + disabledOther + '); ' + disabledRefused.length + ' refusal(s), ' + disabling.errors.length + ' other');

      // An account whose deletion this browser began and did not see finish
      // may already have lost some of its data to that deletion, and
      // Settings' own refusals say on it that nothing more was deleted
      // (onDeleteAccount). Disabled, it was told on the sign-in page that
      // nothing was deleted. Measured against the emulators on 68e3c1e, with
      // a deletion cut off by a reload once its first batch, the account's
      // report, had landed, as the check above that reloads part-way through
      // cuts one off, and the account disabled while the prompt that asked
      // again was open: the sign-in page said "This account has been
      // disabled, so nothing was deleted.", with the report gone. A session
      // of its own, with an account of its own holding its account document,
      // put in the note before it signs in, as a deletion of it cut off in
      // this browser leaves it.
      const halfEmail = 'e2e-disabled-half-' + Date.now() + '@example.com';
      const halfMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: halfEmail, password: password, returnSecureToken: true });
      const halfWho = { uid: halfMade.body && halfMade.body.localId, name: 'Hal Halfway', age: 38, gender: 'man' };
      const halfFootprint = { users: ['users/' + halfWho.uid, Object.assign(userDoc(halfWho), { email: halfEmail })] };
      await seedFootprint(halfFootprint);
      const halving = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const halfPage = halving.page;
      const halfOut = {
        opened: false, disabled: 0, at: '', leaving: 0, as: { signedIn: null, firebase: null }, kept: [],
        signIn: { text: '', drawn: false, at: '' }
      };
      try {
        await halfPage.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(halfPage, '#auth-form');
        await halfPage.evaluate(function (uid) {
          const noted = {};
          noted[uid] = true;
          window.localStorage.setItem('zc.deleting', JSON.stringify(noted));
        }, halfWho.uid);
        await halfPage.fill('#input-email', halfEmail);
        await halfPage.fill('#input-password', password);
        await halfPage.click('#submit-btn');
        await halfPage.waitForURL(h.pageUrl('settings'));
        await settingsReady(halfPage);
        await halfPage.evaluate(function () {
          sessionStorage.setItem('e2e-leaving', '0');
          window.addEventListener('zc:leaving', function () {
            sessionStorage.setItem('e2e-leaving', String(Number(sessionStorage.getItem('e2e-leaving')) + 1));
          });
        });
        await halfPage.fill('#delete-confirm', 'DELETE');
        await halfPage.click('#delete-account');
        halfOut.opened = await promptOpen(halfPage);
        halfOut.disabled = (await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:update',
          { localId: halfWho.uid, disableUser: true })).status;
        if (halfOut.opened) {
          await halfPage.fill('.modal-backdrop input[type="password"]', password);
          await h.clickModalAction(halfPage, 'Continue');
        }
        // Bounded: a page that stays signed in never goes.
        await halfPage.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
        halfOut.signIn = await signInPageSays(halfPage);
        halfOut.at = halfPage.url();
        halfOut.leaving = await halfPage.evaluate(function () {
          return Number(sessionStorage.getItem('e2e-leaving'));
        }).catch(function () { return 0; });
        halfOut.as = await halfPage.evaluate(function () {
          return window.ZC.auth.ready.then(function () {
            const fb = window.ZC.firebase && window.ZC.firebase.auth;
            return { signedIn: !!window.ZC.auth.current, firebase: !!(fb && fb.currentUser) };
          });
        }).catch(function () { return { signedIn: null, firebase: null }; });
      } finally {
        await halving.context.close();
      }
      halfOut.kept = await storedOf(halfFootprint, halfWho.uid);
      // Firebase refuses the password for the disabled account, and then the
      // lookup that asks after it, as above.
      const halfRefused = drain(halving.errors, 'accounts:signInWithPassword', 400)
        .concat(drain(halving.errors, 'accounts:lookup', 400));
      const halfSentence = 'This account has been disabled, so nothing more was deleted. ' +
        'The deletion that did not finish may already have removed some of your data.';
      t.check('and for one disabled the same way whose deletion this browser began and did not see finish, the sign-in page says that nothing more was deleted, and that the deletion that did not finish may already have removed some of the data, never that nothing was deleted',
        halfOut.opened && halfOut.disabled === 200 && halfOut.signIn.text === halfSentence && halfOut.signIn.drawn &&
          halfOut.leaving === 1 && halfOut.kept.length === 2 &&
          h.pageUrl('auth').test(halfOut.at) && h.pageUrl('settings').test(new URL(halfOut.at).searchParams.get('next') || '') &&
          !new URL(halfOut.at).searchParams.has('ended') &&
          halfOut.as.signedIn === false && halfOut.as.firebase === false &&
          halfRefused.length === 2 && halving.errors.length === 0,
        'sign-in page says ' + JSON.stringify(halfOut.signIn.text) + (halfOut.signIn.drawn ? '' : ' (not drawn)') +
          '; left ' + halfOut.leaving + 'x; kept ' + (halfOut.kept.join(' ') || 'nothing') + '; at ' + halfOut.at.replace(base, '') +
          '; ' + JSON.stringify(halfOut.as) + '; ' + halfRefused.length + ' refusal(s), ' + halving.errors.length + ' other');

      // The note can also be written after Settings has loaded: a deletion
      // that stops part-way on this page ("Deletion did not finish", which
      // the check with no connection further down reaches) leaves it, and the page
      // stays for the person to press Delete again. Only a note read when
      // Firebase refuses sees it, not one read as the page loads
      // (sayUnfinishedDeletion), so a session of its own writes it once
      // Settings is up, and the sign-in page must still say that nothing
      // more was deleted.
      const hereEmail = 'e2e-disabled-here-' + Date.now() + '@example.com';
      const hereMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: hereEmail, password: password, returnSecureToken: true });
      const hereWho = { uid: hereMade.body && hereMade.body.localId, name: 'Hera Here', age: 36, gender: 'woman' };
      const hereFootprint = { users: ['users/' + hereWho.uid, Object.assign(userDoc(hereWho), { email: hereEmail })] };
      await seedFootprint(hereFootprint);
      const hereing = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const herePage = hereing.page;
      const hereOut = { opened: false, disabled: 0, at: '', kept: [], signIn: { text: '', drawn: false, at: '' } };
      try {
        await herePage.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(herePage, '#auth-form');
        await herePage.fill('#input-email', hereEmail);
        await herePage.fill('#input-password', password);
        await herePage.click('#submit-btn');
        await herePage.waitForURL(h.pageUrl('settings'));
        await settingsReady(herePage);
        await herePage.evaluate(function (uid) {
          const noted = {};
          noted[uid] = true;
          window.localStorage.setItem('zc.deleting', JSON.stringify(noted));
        }, hereWho.uid);
        await herePage.fill('#delete-confirm', 'DELETE');
        await herePage.click('#delete-account');
        hereOut.opened = await promptOpen(herePage);
        hereOut.disabled = (await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:update',
          { localId: hereWho.uid, disableUser: true })).status;
        if (hereOut.opened) {
          await herePage.fill('.modal-backdrop input[type="password"]', password);
          await h.clickModalAction(herePage, 'Continue');
        }
        // Bounded: a page that stays signed in never goes.
        await herePage.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
        hereOut.signIn = await signInPageSays(herePage);
        hereOut.at = herePage.url();
      } finally {
        await hereing.context.close();
      }
      hereOut.kept = await storedOf(hereFootprint, hereWho.uid);
      const hereRefused = drain(hereing.errors, 'accounts:signInWithPassword', 400)
        .concat(drain(hereing.errors, 'accounts:lookup', 400));
      t.check('and so it does for one whose note was written after Settings had loaded, as a deletion that stopped part-way on that page leaves it',
        hereOut.opened && hereOut.disabled === 200 && hereOut.signIn.text === halfSentence && hereOut.signIn.drawn &&
          hereOut.kept.length === 2 && h.pageUrl('auth').test(hereOut.at) &&
          hereRefused.length === 2 && hereing.errors.length === 0,
        'sign-in page says ' + JSON.stringify(hereOut.signIn.text) + (hereOut.signIn.drawn ? '' : ' (not drawn)') +
          '; kept ' + (hereOut.kept.join(' ') || 'nothing') + '; at ' + hereOut.at.replace(base, '') + '; ' +
          hereRefused.length + ' refusal(s), ' + hereing.errors.length + ' other');

      /* ---- the page left while Firebase is asked about a refused prompt ---- */

      // A prompt refused in a way that can mean the account has gone is
      // asked about (leaveIfGone in auth.js): one Auth round trip,
      // accounts:lookup, while the guard that follows a sign-out made in
      // another tab waits. It used to wait on the mark the page's own
      // sign-out sets, put back as it had been found once Firebase answered,
      // which wiped out the mark of a Sign out pressed meanwhile. Measured
      // against the emulators at 390x844 before the wait was kept apart, with
      // a Google account's popup refused auth/user-mismatch, as another
      // account chosen in it is, the lookup held at the network, the landing
      // page's load 1,500 ms slower, and Sign out pressed while the lookup was
      // held, let through 400 ms later: Sign out began to leave at 2,643 ms,
      // and at 3,044 ms the guard took the page's own sign-out for one made in
      // another tab and left again, Settings wrote "That is not the account
      // signed in here, so nothing was deleted." 1 ms after that, and the page
      // went to the sign-in page instead of the landing page. With a sign-out
      // made in another tab instead, the page waited for the answer and went
      // to the sign-in page once, as it should, but Settings wrote the same
      // sentence 2 ms after it began to leave. A session of its own, with a
      // Google account of its own, its popup stubbed to refuse that way and
      // the lookup held until let through: another tab signs out while it is
      // held, and then, signed in again, Sign out is pressed while it is held,
      // with the landing page's load slowed so that the answer comes while it
      // loads. Each lets the lookup through only once this page has heard of
      // the sign-out, so that the answer always comes after it. Then another,
      // with an account of its own whose sign-in is deleted through the
      // emulator while the prompt is open, presses Sign out while the lookup
      // that finds the account gone is held, the same way.
      //
      // What the delete section and the toasts say from here on, each line
      // once, in the order said, and how often the page says it is leaving,
      // kept in sessionStorage so that they are read on the page it goes to.
      // Listened for once a page, and counted afresh at each call.
      const watchLeaving = function (tab) {
        return tab.evaluate(function () {
          sessionStorage.setItem('e2e-said', '[]');
          sessionStorage.setItem('e2e-leaving', '0');
          if (window.__e2eWatching) return;
          window.__e2eWatching = true;
          window.addEventListener('zc:leaving', function () {
            sessionStorage.setItem('e2e-leaving', String(Number(sessionStorage.getItem('e2e-leaving')) + 1));
          });
          new MutationObserver(function () {
            const said = JSON.parse(sessionStorage.getItem('e2e-said') || '[]');
            const lines = Array.prototype.map.call(document.querySelectorAll('.toast-host .toast'), function (node) {
              return node.textContent.trim();
            });
            const error = document.getElementById('error-delete');
            if (error && error.textContent.trim()) lines.push(error.textContent.trim());
            lines.forEach(function (line) { if (said.indexOf(line) === -1) said.push(line); });
            sessionStorage.setItem('e2e-said', JSON.stringify(said));
          }).observe(document.body, { childList: true, subtree: true, characterData: true });
        });
      };
      const leavingOf = function (tab) {
        return tab.evaluate(function () {
          return { said: JSON.parse(sessionStorage.getItem('e2e-said') || '[]'), leaving: Number(sessionStorage.getItem('e2e-leaving')) };
        }).catch(function () { return { said: ['not read'], leaving: -1 }; });
      };
      // Whether the page has said it is leaving, waiting for it a while.
      const saidLeaving = function (tab) {
        return tab.waitForFunction(function () { return Number(sessionStorage.getItem('e2e-leaving')) > 0; }, null, { timeout: 10000 })
          .then(function () { return true; }, function () { return false; });
      };
      // accounts:lookup on a tab, held while `holding` is set, until let
      // through, and let through at once otherwise; one whose page has gone
      // is let through to nothing.
      const lookupGate = async function (tab) {
        const gate = { holding: false, held: [] };
        await tab.route('**/accounts:lookup*', function (route) {
          if (!gate.holding) return route.continue();
          return new Promise(function (resolve) { gate.held.push(resolve); }).then(function () {
            return route.continue();
          }).catch(function () { /* its page had gone */ });
        });
        gate.letThrough = function () {
          gate.holding = false;
          gate.held.splice(0).forEach(function (go) { go(); });
        };
        gate.waitHeld = async function () {
          for (let i = 0; i < 100 && !gate.held.length; i += 1) await tab.waitForTimeout(50);
          return gate.held.length > 0;
        };
        return gate;
      };
      // The landing page's load, 1,500 ms slower, as on a slow phone connection.
      // `asked`, when given, runs as the page asks for it, before the wait: the
      // moment the page is on its way out and still there for 1,500 ms more.
      const slowLanding = function (tab, asked) {
        return tab.route(function (url) { return /^\/swipe(\.html)?$/.test(url.pathname); }, async function (route) {
          if (route.request().isNavigationRequest()) {
            if (asked) asked();
            await new Promise(function (resolve) { setTimeout(resolve, 1500); });
          }
          return route.continue();
        });
      };
      // Every page a tab asks the server for from now on, a redirect's
      // included.
      const navigationsOf = function (tab) {
        const asked = [];
        tab.on('request', function (request) {
          if (request.isNavigationRequest() && request.frame() === tab.mainFrame()) asked.push(request.url().replace(base, ''));
        });
        return asked;
      };
      // Where a tab is once it has left Settings, and has had a moment to go
      // on from there if it was going to.
      const settledAway = async function (tab) {
        await tab.waitForURL(function (url) { return !h.pageUrl('settings').test(url.href); }, { timeout: 10000 })
          .catch(function () { /* reported below */ });
        await tab.waitForLoadState('domcontentloaded').catch(function () { /* read below */ });
        await tab.waitForTimeout(800);
        return tab.url().replace(base, '');
      };
      const signedOutThere = function (tab) {
        return tab.evaluate(function () {
          return window.ZC.auth.ready.then(function () {
            const fb = window.ZC.firebase && window.ZC.firebase.auth;
            return !window.ZC.auth.current && !(fb && fb.currentUser);
          });
        }).catch(function () { return null; });
      };
      const midSub = 'e2e-asked-mid-' + Date.now();
      const midEmail = midSub + '@example.com';
      const midToken = JSON.stringify({ sub: midSub, email: midEmail, email_verified: true, name: 'Mo Midway' });
      const midMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=emulator-api-key', {
        postBody: 'id_token=' + encodeURIComponent(midToken) + '&providerId=google.com',
        requestUri: 'http://localhost', returnIdpCredential: true, returnSecureToken: true
      });
      const midWho = { uid: midMade.body && midMade.body.localId, name: 'Mo Midway', age: 31, gender: 'man' };
      const midFootprint = { users: ['users/' + midWho.uid, Object.assign(userDoc(midWho), { email: midEmail })] };
      await seedFootprint(midFootprint);
      const midway = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const mp = midway.page;
      const midNavs = navigationsOf(mp);
      // Signed in with the Google credential, on the sign-in page, which goes
      // on to Settings; then the popup is refused as another account chosen
      // in it is, on the user object of the page as it is now.
      const midSignIn = async function () {
        await mp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(mp, '#auth-form');
        const uid = await googleSignIn(mp, midToken);
        await mp.evaluate(function () {
          window.ZC.firebase.auth.currentUser.reauthenticateWithPopup = function () {
            const other = new Error('Firebase: Error (auth/user-mismatch).');
            other.code = 'auth/user-mismatch';
            return Promise.reject(other);
          };
        });
        return uid;
      };
      const midOut = {
        signedIn: '', held: false, heardThere: false, whileHeld: '', at: '', pages: [], left: { said: [], leaving: 0 },
        signIn: { text: '', drawn: false, at: '' },
        signedInAgain: '', outHeld: false, outLeft: false, outAt: '', outPages: [], outSaid: { said: [], leaving: 0 }, outSignedOut: null,
        kept: []
      };
      try {
        const gate = await lookupGate(mp);
        midOut.signedIn = await midSignIn();
        await watchLeaving(mp);
        await mp.fill('#delete-confirm', 'DELETE');
        gate.holding = true;
        await mp.click('#delete-account');
        midOut.held = await gate.waitHeld();
        // Signed out in another tab, and heard of on this one.
        const elsewhere = await midway.context.newPage();
        midway.watch(elsewhere);
        // At `load`, as the page's scripts have run by then and not by
        // DOMContentLoaded (docs/ARCHITECTURE.md §2): read before them, ZC was
        // not there, and the sign-out this tab is for never happened.
        await elsewhere.goto(base + '/swipe.html', { waitUntil: 'load' });
        await elsewhere.evaluate(function () {
          return window.ZC.auth.ready.then(function () { return window.ZC.auth.signOut(); });
        }).catch(function () { /* read below, as this page hearing of it */ });
        midOut.heardThere = await mp.waitForFunction(function () { return !window.ZC.firebase.auth.currentUser; }, null, { timeout: 10000 })
          .then(function () { return true; }, function () { return false; });
        await mp.waitForTimeout(300);
        midOut.whileHeld = mp.url().replace(base, '');
        const pagesBefore = midNavs.length;
        gate.letThrough();
        midOut.at = await settledAway(mp);
        midOut.pages = midNavs.slice(pagesBefore);
        midOut.left = await leavingOf(mp);
        midOut.signIn = await signInPageSays(mp);
        await elsewhere.close();
        // Signed in again, and Sign out pressed while the question is held.
        midOut.signedInAgain = await midSignIn();
        // The question is let through as the page asks for the landing page,
        // so its answer lands on a page already on its way out (see the
        // deleted account's Sign out below).
        await slowLanding(mp, function () { gate.letThrough(); });
        await watchLeaving(mp);
        await mp.fill('#delete-confirm', 'DELETE');
        gate.holding = true;
        await mp.click('#delete-account');
        midOut.outHeld = await gate.waitHeld();
        await h.waitOutRun(mp);
        const outBefore = midNavs.length;
        await mp.click('button.btn-secondary[data-signout]');
        midOut.outLeft = await saidLeaving(mp);
        midOut.outAt = await settledAway(mp);
        midOut.outPages = midNavs.slice(outBefore);
        midOut.outSaid = await leavingOf(mp);
        midOut.outSignedOut = await signedOutThere(mp);
      } finally {
        await midway.context.close();
      }
      midOut.kept = await storedOf(midFootprint, midWho.uid);
      const onlyTo = function (pages, name) {
        return pages.length > 0 && pages.every(function (url) { return h.pageUrl(name).test(url); });
      };
      t.check('when another tab signs out while Firebase is asked about the account a deletion prompt was refused for, Settings waits for the answer, then goes to the sign-in page once, with nothing to say, saying nothing itself on its way out',
        midOut.signedIn === midWho.uid && midOut.held && midOut.heardThere && h.pageUrl('settings').test(midOut.whileHeld) &&
          h.pageUrl('auth').test(midOut.at) && onlyTo(midOut.pages, 'auth') && midOut.left.leaving === 1 &&
          midOut.left.said.length === 0 && midOut.signIn.text === '' && !midOut.signIn.drawn &&
          h.pageUrl('settings').test(new URL(base + midOut.at).searchParams.get('next') || '') &&
          !new URL(base + midOut.at).searchParams.has('ended'),
        (midOut.held ? 'lookup held' : 'no lookup held') + '; ' + (midOut.heardThere ? 'heard' : 'not heard') + ' of the sign-out; at ' +
          midOut.whileHeld + ' while held; then ' + midOut.at + ' via ' + (midOut.pages.join(' ') || 'no page') + ', left ' +
          midOut.left.leaving + 'x; Settings said ' + JSON.stringify(midOut.left.said).slice(0, 80) + '; sign-in page says ' +
          JSON.stringify(midOut.signIn.text.slice(0, 30)));
      t.check('and the page\'s own Sign out pressed while Firebase is asked goes to the landing page and nowhere else, signed out, saying nothing on its way out',
        midOut.signedInAgain === midWho.uid && midOut.outHeld && midOut.outLeft && h.pageUrl('swipe').test(midOut.outAt) &&
          onlyTo(midOut.outPages, 'swipe') && midOut.outSaid.leaving === 1 && midOut.outSaid.said.length === 0 &&
          midOut.outSignedOut === true && midOut.kept.length === 2 && midway.errors.length === 0,
        (midOut.outHeld ? 'lookup held' : 'no lookup held') + '; at ' + midOut.outAt + ' via ' + (midOut.outPages.join(' ') || 'no page') +
          ', left ' + midOut.outSaid.leaving + 'x; Settings said ' + JSON.stringify(midOut.outSaid.said).slice(0, 80) + '; signed out ' +
          midOut.outSignedOut + '; kept ' + (midOut.kept.join(' ') || 'nothing') + '; ' +
          (midway.errors.slice(0, 2).join(' | ') || 'nothing logged'));

      const quitEmail = 'e2e-quit-' + Date.now() + '@example.com';
      const quitMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: quitEmail, password: password, returnSecureToken: true });
      const quitWho = { uid: quitMade.body && quitMade.body.localId, name: 'Quinn Quit', age: 38, gender: 'nonbinary' };
      const quitFootprint = { users: ['users/' + quitWho.uid, Object.assign(userDoc(quitWho), { email: quitEmail })] };
      await seedFootprint(quitFootprint);
      const quitting = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const qp = quitting.page;
      const quitNavs = navigationsOf(qp);
      const quitOut = {
        opened: false, removed: 0, held: false, outLeft: false, at: '', pages: [], left: { said: [], leaving: 0 }, signedOut: null,
        kept: []
      };
      try {
        await qp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(qp, '#auth-form');
        await qp.fill('#input-email', quitEmail);
        await qp.fill('#input-password', password);
        await qp.click('#submit-btn');
        await qp.waitForURL(h.pageUrl('settings'));
        await settingsReady(qp);
        const gate = await lookupGate(qp);
        // The lookup is let through as the page asks for the landing page: the
        // page has said it is leaving by then, and is still there for the
        // 1,500 ms the landing page takes, so Firebase's answer that the account
        // has gone reaches the page that Sign out is taking away. It was let
        // through once the test had seen the page say it was leaving, read on
        // each animation frame, and on a loaded machine that read came only
        // after the page had gone: measured with six busy loops on four CPUs,
        // Sign out pressed at 4,110 ms, the landing page there at 5,713, and
        // the leaving seen at 5,907. The lookup was then let through to
        // nothing, never answered, and the check counted one refusal of the
        // two, while the answer it is about never reached the page at all.
        await slowLanding(qp, function () { gate.letThrough(); });
        await watchLeaving(qp);
        await qp.fill('#delete-confirm', 'DELETE');
        await qp.click('#delete-account');
        quitOut.opened = await promptOpen(qp);
        quitOut.removed = (await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:delete',
          { localId: quitWho.uid })).status;
        if (quitOut.opened) {
          gate.holding = true;
          await qp.fill('.modal-backdrop input[type="password"]', password);
          await h.clickModalAction(qp, 'Continue');
          quitOut.held = await gate.waitHeld();
        }
        await h.waitOutRun(qp);
        const pagesBefore = quitNavs.length;
        await qp.click('button.btn-secondary[data-signout]');
        quitOut.outLeft = await saidLeaving(qp);
        quitOut.at = await settledAway(qp);
        quitOut.pages = quitNavs.slice(pagesBefore);
        quitOut.left = await leavingOf(qp);
        quitOut.signedOut = await signedOutThere(qp);
      } finally {
        await quitting.context.close();
      }
      quitOut.kept = await storedOf(quitFootprint, quitWho.uid);
      // Firebase refuses the password for the deleted account, and then the
      // lookup that finds it gone, as for the deleted account above.
      const quitRefused = drain(quitting.errors, 'accounts:signInWithPassword', 400)
        .concat(drain(quitting.errors, 'accounts:lookup', 400));
      t.check('and so it does when the answer is that the account was deleted on another device while the prompt was open',
        quitOut.opened && quitOut.removed === 200 && quitOut.held && quitOut.outLeft && h.pageUrl('swipe').test(quitOut.at) &&
          onlyTo(quitOut.pages, 'swipe') && quitOut.left.leaving === 1 && quitOut.left.said.length === 0 &&
          quitOut.signedOut === true && JSON.stringify(quitOut.kept) === '["users"]' &&
          quitRefused.length === 2 && quitting.errors.length === 0,
        (quitOut.held ? 'lookup held' : 'no lookup held') + '; at ' + quitOut.at + ' via ' + (quitOut.pages.join(' ') || 'no page') +
          ', left ' + quitOut.left.leaving + 'x; Settings said ' + JSON.stringify(quitOut.left.said).slice(0, 80) + '; signed out ' +
          quitOut.signedOut + '; kept ' + (quitOut.kept.join(' ') || 'nothing') + '; ' + quitRefused.length + ' refusal(s), ' +
          (quitting.errors.slice(0, 2).join(' | ') || 'nothing else'));

      // With email enumeration protection off, as the Auth emulator runs it,
      // Firebase answers a password checked for an account deleted elsewhere
      // auth/user-mismatch, as it answers another Google account chosen in
      // the popup, and only the lookup that asks after the account
      // (leaveIfGone) tells the two apart. Measured against the emulators at
      // 390x844 before Settings told a lookup that did not reach Firebase
      // apart, with the account's sign-in deleted through the emulator while
      // the prompt was open and accounts:lookup failing as a dropped
      // connection fails: the right password was answered "That is not the
      // account signed in here, so nothing was deleted.", false for the
      // account the person had signed in as. With the account disabled
      // instead, Settings said, rightly, that it had been disabled. A session
      // of its own, with an account of its own, answers the prompt so; then,
      // with the lookup reaching Firebase again, Delete my account is pressed
      // again and the same password given, which must find the account gone.
      const unsureEmail = 'e2e-unsure-' + Date.now() + '@example.com';
      const unsureMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: unsureEmail, password: password, returnSecureToken: true });
      const unsureWho = { uid: unsureMade.body && unsureMade.body.localId, name: 'Uma Unsure', age: 34, gender: 'woman' };
      const unsureFootprint = { users: ['users/' + unsureWho.uid, Object.assign(userDoc(unsureWho), { email: unsureEmail })] };
      await seedFootprint(unsureFootprint);
      const unsuring = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const up = unsuring.page;
      const unsureOut = {
        opened: false, removed: 0, cut: 0, said: nothingSaid, at: '', signedIn: null, kept: [],
        again: false, signIn: { text: '', drawn: false, at: '' }
      };
      // The lookup, failed as a dropped connection fails it, and counted.
      const cutLookup = function (route) {
        unsureOut.cut += 1;
        return route.abort('internetdisconnected');
      };
      try {
        await up.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(up, '#auth-form');
        await up.fill('#input-email', unsureEmail);
        await up.fill('#input-password', password);
        await up.click('#submit-btn');
        await up.waitForURL(h.pageUrl('settings'));
        await settingsReady(up);
        await up.fill('#delete-confirm', 'DELETE');
        await up.click('#delete-account');
        unsureOut.opened = await promptOpen(up);
        unsureOut.removed = (await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:delete',
          { localId: unsureWho.uid })).status;
        // The browser logs the failed lookup as a failed resource: tolerated
        // by its words alone, and only while the lookup fails.
        unsuring.expectConsoleError(/net::ERR_INTERNET_DISCONNECTED/);
        await up.route('**/accounts:lookup*', cutLookup);
        if (unsureOut.opened) {
          await up.fill('.modal-backdrop input[type="password"]', password);
          await h.clickModalAction(up, 'Continue');
          unsureOut.said = await deleteSaid(up);
        }
        await up.unroute('**/accounts:lookup*', cutLookup);
        unsuring.expectConsoleError(null);
        unsureOut.at = up.url().replace(base, '');
        unsureOut.signedIn = await up.evaluate(function () { return !!window.ZC.firebase.auth.currentUser; })
          .catch(function () { return null; });
        unsureOut.kept = await storedOf(unsureFootprint, unsureWho.uid);
        // Pressed again, with the lookup reaching Firebase.
        await h.waitOutRun(up);
        if (unsureOut.said.button === 'Delete my account') {
          await up.click('#delete-account');
          unsureOut.again = await confirmItsMe(up, password);
        }
        // Bounded: a page that stays signed in never goes.
        await up.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
        unsureOut.signIn = await signInPageSays(up);
      } finally {
        await unsuring.context.close();
      }
      // Firebase refuses the password for the deleted account each time, and
      // the lookup that reaches it the second time.
      const unsureRefused = drain(unsuring.errors, 'accounts:signInWithPassword', 400)
        .concat(drain(unsuring.errors, 'accounts:lookup', 400));
      t.check('a password given for an account deleted on another device while the prompt was open, when the lookup that asks after it does not reach Firebase, says it could not be confirmed, not that it is another account, and gives the button back; given again once Firebase is reached, the sign-in page says the account no longer exists',
        unsureOut.opened && unsureOut.removed === 200 && unsureOut.cut === 1 &&
          unsureOut.said.error === 'It could not be confirmed that this is you, so nothing was deleted. Try again.' &&
          unsureOut.said.toasts.indexOf(unsureOut.said.error) !== -1 && unsureOut.said.button === 'Delete my account' &&
          h.pageUrl('settings').test(unsureOut.at) && unsureOut.signedIn === true && JSON.stringify(unsureOut.kept) === '["users"]' &&
          unsureOut.again && unsureOut.signIn.text === 'This account no longer exists.' && unsureOut.signIn.drawn &&
          unsureRefused.length === 3 && unsuring.errors.length === 0,
        (unsureOut.opened ? 'asked' : 'no prompt') + '; lookup cut ' + unsureOut.cut + 'x; said ' +
          JSON.stringify(unsureOut.said.error.slice(0, 40)) + ', button ' + JSON.stringify(unsureOut.said.button) + '; at ' +
          unsureOut.at + ', signed in ' + unsureOut.signedIn + '; kept ' + (unsureOut.kept.join(' ') || 'nothing') +
          '; again: sign-in page says ' + JSON.stringify(unsureOut.signIn.text.slice(0, 30)) + '; ' + unsureRefused.length +
          ' refusal(s), ' + (unsuring.errors.slice(0, 2).join(' | ') || 'nothing else'));

      /* ---- the same, on a project with email enumeration protection on ---- */

      // Every deletion above runs with email enumeration protection off, as
      // the Auth emulator runs it and as projects made before 15 September
      // 2023 run unless it was turned on. Projects made since run with it
      // on, and docs/DEPLOY.md recommends turning it on. Firebase then
      // answers a password checked for an account that has gone
      // INVALID_LOGIN_CREDENTIALS, as it answers a wrong password, and SDK
      // 10.12.2 reports that as auth/invalid-credential, not
      // auth/user-mismatch. Measured against the emulators at 390x844 with
      // protection on, before Settings asked Firebase about that answer: the
      // right password given for an account deleted on another device while
      // the prompt was open was answered
      // "That password is not right, so nothing was deleted. Try again.",
      // with no lookup made, and the page stayed on Settings, signed in, and
      // said the same when Delete my account was pressed again with the right
      // password. Two sessions of their own, each with an account of its own,
      // with protection switched on through the emulator's config and off
      // again after them whatever happens. In the first the account is
      // deleted while the prompt is open, as above. In the second a wrong
      // password is given for the account while it is still there, which
      // must still be told it was not right; then the account is deleted
      // while the prompt is open again, and the lookup that asks after it
      // fails as a dropped connection fails, as in the session above. What
      // Firebase answered each Auth request is read off the network, so that
      // a config the emulator did not take cannot pass for one it did.
      const privacy = function (on) {
        return emulator(AUTH, 'PATCH', '/emulator/v1/projects/' + PROJECT + '/config',
          { emailPrivacyConfig: { enableImprovedEmailPrivacy: on } });
      };
      // Each Auth request a tab makes from now on, as its method, its status
      // and, for a refusal, the message Firebase gave. The answer is fetched
      // here and handed to the page as it came, so its message is read before
      // the page has it. It was read off the page's own response, after the
      // page had it, and a page that leaves on hearing it can be gone by then:
      // measured with six busy loops on four CPUs, the check after the deleted
      // account's password below failed in 2 runs of 3, the lookup that told
      // the page the account had gone counted without its USER_NOT_FOUND. A
      // request a later route takes for itself (the cut lookup below) is not
      // counted, as a request that never had an answer was not.
      const authAnswers = async function (tab) {
        const prefix = '/identitytoolkit.googleapis.com/v1/';
        const answers = [];
        await tab.route('**' + prefix + '**', async function (route) {
          const url = route.request().url();
          let answer;
          try {
            answer = await route.fetch();
          } catch (err) {
            // Not reached: the page asking is told so, as it would have been.
            return route.abort('internetdisconnected').catch(function () { /* its page had gone */ });
          }
          let said = url.slice(url.indexOf(prefix) + prefix.length).split('?')[0] + ' ' + answer.status();
          if (answer.status() !== 200) {
            const message = /"message"\s*:\s*"([^"]+)"/.exec(await answer.text().catch(function () { return ''; }));
            if (message) said += ' ' + message[1];
          }
          answers.push(said);
          return route.fulfill({ response: answer }).catch(function () { /* its page had gone */ });
        });
        return {
          from: function () { return answers.length; },
          since: async function (from) { return answers.slice(from); }
        };
      };
      const shutEmail = 'e2e-shut-' + Date.now() + '@example.com';
      const shutMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: shutEmail, password: password, returnSecureToken: true });
      const shutWho = { uid: shutMade.body && shutMade.body.localId, name: 'Pia Private', age: 35, gender: 'woman' };
      await seedFootprint({ users: ['users/' + shutWho.uid, Object.assign(userDoc(shutWho), { email: shutEmail })] });
      const keptEmail = 'e2e-kept-' + Date.now() + '@example.com';
      const keptMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: keptEmail, password: password, returnSecureToken: true });
      const keptWho = { uid: keptMade.body && keptMade.body.localId, name: 'Hal Hidden', age: 39, gender: 'man' };
      const keptFootprint = { users: ['users/' + keptWho.uid, Object.assign(userDoc(keptWho), { email: keptEmail })] };
      await seedFootprint(keptFootprint);
      const shutOut = {
        on: null, opened: false, removed: 0, answers: [], at: '', said: [], leaving: 0, as: { signedIn: null, firebase: null },
        signIn: { text: '', drawn: false, at: '' }, errors: []
      };
      const keptOut = {
        opened: false, wrong: nothingSaid, wrongAnswers: [], wrongKept: [], reopened: false, removed: 0, cut: 0,
        unsure: nothingSaid, unsureAnswers: [], at: '', signedIn: null, kept: [], errors: []
      };
      try {
        const switched = await privacy(true);
        shutOut.on = !!(switched.body && switched.body.emailPrivacyConfig &&
          switched.body.emailPrivacyConfig.enableImprovedEmailPrivacy === true);
        const shutting = await h.openSession(ctx.session.context.browser(), ctx.viewport,
          { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
        const sp = shutting.page;
        const shutAsked = await authAnswers(sp);
        try {
          await sp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
          await h.formReady(sp, '#auth-form');
          await sp.fill('#input-email', shutEmail);
          await sp.fill('#input-password', password);
          await sp.click('#submit-btn');
          await sp.waitForURL(h.pageUrl('settings'));
          await settingsReady(sp);
          await watchLeaving(sp);
          await sp.fill('#delete-confirm', 'DELETE');
          await sp.click('#delete-account');
          shutOut.opened = await promptOpen(sp);
          shutOut.removed = (await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:delete',
            { localId: shutWho.uid })).status;
          const from = shutAsked.from();
          if (shutOut.opened) {
            await sp.fill('.modal-backdrop input[type="password"]', password);
            await h.clickModalAction(sp, 'Continue');
          }
          // Bounded: a page that stays signed in never goes.
          await sp.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () { /* reported below */ });
          shutOut.signIn = await signInPageSays(sp);
          shutOut.at = sp.url();
          shutOut.answers = await shutAsked.since(from);
          const left = await leavingOf(sp);
          shutOut.said = left.said;
          shutOut.leaving = left.leaving;
          shutOut.as = await sp.evaluate(function () {
            return window.ZC.auth.ready.then(function () {
              const fb = window.ZC.firebase && window.ZC.firebase.auth;
              return { signedIn: !!window.ZC.auth.current, firebase: !!(fb && fb.currentUser) };
            });
          }).catch(function () { return { signedIn: null, firebase: null }; });
        } finally {
          await shutting.context.close();
        }
        // Firebase refuses the password for the deleted account, and then the
        // lookup that asks after it, as with protection off.
        shutOut.refused = drain(shutting.errors, 'accounts:signInWithPassword', 400)
          .concat(drain(shutting.errors, 'accounts:lookup', 400)).length;
        shutOut.errors = shutting.errors.slice();

        const keeping = await h.openSession(ctx.session.context.browser(), ctx.viewport,
          { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
        const kp = keeping.page;
        const keptAsked = await authAnswers(kp);
        // The lookup, failed as a dropped connection fails it, and counted.
        const cutKeptLookup = function (route) {
          keptOut.cut += 1;
          return route.abort('internetdisconnected');
        };
        try {
          await kp.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
          await h.formReady(kp, '#auth-form');
          await kp.fill('#input-email', keptEmail);
          await kp.fill('#input-password', password);
          await kp.click('#submit-btn');
          await kp.waitForURL(h.pageUrl('settings'));
          await settingsReady(kp);
          await kp.fill('#delete-confirm', 'DELETE');
          await kp.click('#delete-account');
          keptOut.opened = await promptOpen(kp);
          let from = keptAsked.from();
          if (keptOut.opened) {
            await kp.fill('.modal-backdrop input[type="password"]', 'not-the-password');
            await h.clickModalAction(kp, 'Continue');
            keptOut.wrong = await deleteSaid(kp);
          }
          keptOut.wrongAnswers = await keptAsked.since(from);
          keptOut.wrongKept = await storedOf(keptFootprint, keptWho.uid);
          // Asked again, and the account deleted on another device while the
          // prompt is open, with the lookup that asks after it cut.
          await h.waitOutRun(kp);
          if (keptOut.wrong.button === 'Delete my account') {
            await kp.click('#delete-account');
            keptOut.reopened = await promptOpen(kp);
          }
          keptOut.removed = (await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/projects/' + PROJECT + '/accounts:delete',
            { localId: keptWho.uid })).status;
          // The browser logs the failed lookup as a failed resource: tolerated
          // by its words alone, and only while the lookup fails.
          keeping.expectConsoleError(/net::ERR_INTERNET_DISCONNECTED/);
          await kp.route('**/accounts:lookup*', cutKeptLookup);
          from = keptAsked.from();
          if (keptOut.reopened) {
            await kp.fill('.modal-backdrop input[type="password"]', password);
            await h.clickModalAction(kp, 'Continue');
            keptOut.unsure = await deleteSaid(kp);
          }
          await kp.unroute('**/accounts:lookup*', cutKeptLookup);
          keeping.expectConsoleError(null);
          keptOut.unsureAnswers = await keptAsked.since(from);
          keptOut.at = kp.url().replace(base, '');
          keptOut.signedIn = await kp.evaluate(function () { return !!window.ZC.firebase.auth.currentUser; })
            .catch(function () { return null; });
          keptOut.kept = await storedOf(keptFootprint, keptWho.uid);
        } finally {
          await keeping.context.close();
        }
        // Firebase refuses both passwords; the lookup that reaches it answers.
        keptOut.refused = drain(keeping.errors, 'accounts:signInWithPassword', 400).length;
        keptOut.errors = keeping.errors.slice();
      } finally {
        await privacy(false);
      }
      t.check('with email enumeration protection on, as projects made since 15 September 2023 have it, a password given for an account deleted on another device while the prompt was open still sends the page to the sign-in page, signed out, which says, once it has settled, that the account no longer exists',
        shutOut.on === true && shutOut.opened && shutOut.removed === 200 &&
          JSON.stringify(shutOut.answers) === '["accounts:signInWithPassword 400 INVALID_LOGIN_CREDENTIALS","accounts:lookup 400 USER_NOT_FOUND"]' &&
          shutOut.signIn.text === 'This account no longer exists.' && shutOut.signIn.drawn &&
          shutOut.said.length === 0 && shutOut.leaving === 1 &&
          h.pageUrl('auth').test(shutOut.at) && h.pageUrl('settings').test(new URL(shutOut.at).searchParams.get('next') || '') &&
          shutOut.as.signedIn === false && shutOut.as.firebase === false &&
          shutOut.refused === 2 && shutOut.errors.length === 0,
        (shutOut.on ? '' : 'protection not switched on; ') + 'answered ' + JSON.stringify(shutOut.answers) + ', ' + shutOut.refused + ' refused' +
          '; sign-in page says ' + JSON.stringify(shutOut.signIn.text.slice(0, 30)) + (shutOut.signIn.drawn ? '' : ' (not drawn)') +
          '; Settings said ' + JSON.stringify(shutOut.said).slice(0, 60) + ', left ' + shutOut.leaving + 'x; at ' +
          shutOut.at.replace(base, '') + '; ' + JSON.stringify(shutOut.as) + '; ' + (shutOut.errors.slice(0, 2).join(' | ') || 'nothing else'));
      t.check('and a wrong password given for an account that is still there is told it was not right, once Firebase has been asked after the account, at one lookup more, and nothing is deleted',
        keptOut.opened &&
          keptOut.wrong.error === 'That password is not right, so nothing was deleted. Try again.' &&
          keptOut.wrong.toasts.indexOf(keptOut.wrong.error) !== -1 && keptOut.wrong.button === 'Delete my account' &&
          JSON.stringify(keptOut.wrongAnswers) === '["accounts:signInWithPassword 400 INVALID_LOGIN_CREDENTIALS","accounts:lookup 200"]' &&
          JSON.stringify(keptOut.wrongKept) === '["signIn","users"]',
        'said ' + JSON.stringify(keptOut.wrong.error.slice(0, 40)) + ', button ' + JSON.stringify(keptOut.wrong.button) +
          '; answered ' + JSON.stringify(keptOut.wrongAnswers).slice(0, 80) + '; kept ' + (keptOut.wrongKept.join(' ') || 'nothing'));
      t.check('and one given for an account deleted on another device while the prompt was open, when the lookup that asks after it does not reach Firebase, is told it could not be confirmed, not that the password was wrong, and gets the button back',
        keptOut.reopened && keptOut.removed === 200 && keptOut.cut === 1 &&
          keptOut.unsure.error === 'It could not be confirmed that this is you, so nothing was deleted. Try again.' &&
          keptOut.unsure.toasts.indexOf(keptOut.unsure.error) !== -1 && keptOut.unsure.button === 'Delete my account' &&
          JSON.stringify(keptOut.unsureAnswers) === '["accounts:signInWithPassword 400 INVALID_LOGIN_CREDENTIALS"]' &&
          h.pageUrl('settings').test(keptOut.at) && keptOut.signedIn === true && JSON.stringify(keptOut.kept) === '["users"]' &&
          keptOut.refused === 2 && keptOut.errors.length === 0,
        (keptOut.reopened ? 'asked' : 'no prompt') + '; lookup cut ' + keptOut.cut + 'x; said ' +
          JSON.stringify(keptOut.unsure.error.slice(0, 40)) + ', button ' + JSON.stringify(keptOut.unsure.button) + '; at ' +
          keptOut.at + ', signed in ' + keptOut.signedIn + '; kept ' + (keptOut.kept.join(' ') || 'nothing') + '; ' +
          keptOut.refused + ' refusal(s), ' + (keptOut.errors.slice(0, 2).join(' | ') || 'nothing else'));

      /* ---- a refusal said on a page handed back after its own Sign out ---- */

      // Settings says nothing of a refused prompt once the app has said it is
      // leaving the page (`zc:leaving`), and the page's own Sign out says that
      // just before it goes. The back-forward cache can hand that page back,
      // still signed in as the same account when it signed in again while the
      // page was away, and then a refusal must be said again; settings.js
      // sets `leaving` back on `pageshow` for that, and nothing reached that
      // line: taken out, every check passed (round 30's review). Left set,
      // the prompt's refusal was said nowhere and the button stayed busy. A
      // session of its own, with an account of its own: its Sign out is
      // answered with 204 No Content for the landing page, which leaves the
      // page where it was with the real sign-out done, as 03-matches keeps
      // it; `pagehide`; the same account signed in through the form in
      // another tab of the session, which the page's SDK hears; and a
      // `pageshow` marked persisted, the restore the demo specs dispatch.
      // Then a wrong password is given to the prompt, and must be told it was
      // not right, with the button given back.
      const backEmail = 'e2e-back-' + Date.now() + '@example.com';
      const backMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: backEmail, password: password, returnSecureToken: true });
      const backWho = { uid: backMade.body && backMade.body.localId, name: 'Bea Back', age: 32, gender: 'woman' };
      const backFootprint = { users: ['users/' + backWho.uid, Object.assign(userDoc(backWho), { email: backEmail })] };
      await seedFootprint(backFootprint);
      const returning = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const bk = returning.page;
      const backOut = { signedOut: false, leaving: 0, again: false, at: '', as: null, opened: false, said: nothingSaid, kept: [] };
      const isLandingPage = function (url) { return /^\/swipe(\.html)?$/.test(url.pathname); };
      try {
        await bk.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(bk, '#auth-form');
        await bk.fill('#input-email', backEmail);
        await bk.fill('#input-password', password);
        await bk.click('#submit-btn');
        await bk.waitForURL(h.pageUrl('settings'));
        await settingsReady(bk);
        await watchLeaving(bk);
        let answered;
        const landed = new Promise(function (resolve) { answered = resolve; });
        await bk.route(isLandingPage, async function (route) {
          await route.fulfill({ status: 204, body: '' });
          answered();
        });
        await bk.click('button.btn-secondary[data-signout]');
        await Promise.race([landed, bk.waitForTimeout(10000)]);
        await bk.unroute(isLandingPage);
        backOut.signedOut = await bk.waitForFunction(function () {
          return !window.ZC.firebase.auth.currentUser && !window.ZC.auth.current;
        }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
        backOut.leaving = (await leavingOf(bk)).leaving;
        await bk.evaluate(function () { window.dispatchEvent(new Event('pagehide')); });
        const twin = returning.watch(await returning.context.newPage());
        await twin.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(twin, '#auth-form');
        await twin.fill('#input-email', backEmail);
        await twin.fill('#input-password', password);
        await twin.click('#submit-btn');
        await twin.waitForURL(h.pageUrl('settings'));
        backOut.again = await bk.waitForFunction(function (uid) {
          const fb = window.ZC.firebase.auth.currentUser;
          return !!fb && fb.uid === uid && !!window.ZC.auth.current && window.ZC.auth.current.uid === uid;
        }, backWho.uid, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
        await twin.close();
        await bk.evaluate(function () {
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        await bk.waitForTimeout(500);
        backOut.at = bk.url().replace(base, '');
        backOut.as = await bk.evaluate(function () { return window.ZC.auth.current ? window.ZC.auth.current.uid : null; })
          .catch(function () { return null; });
        await bk.fill('#delete-confirm', 'DELETE');
        await bk.click('#delete-account');
        backOut.opened = await confirmItsMe(bk, 'not-' + password);
        backOut.said = await deleteSaid(bk);
        backOut.kept = await storedOf(backFootprint, backWho.uid);
      } finally {
        await returning.context.close();
      }
      const backRefused = drain(returning.errors, 'accounts:signInWithPassword', 400);
      t.check('a Settings page the back-forward cache hands back after its own Sign out, with the same account signed in again in another tab while it was away, still says why a deletion prompt was refused: a wrong password is told it was not right, and the button comes back',
        backOut.signedOut && backOut.leaving === 1 && backOut.again && h.pageUrl('settings').test(backOut.at) &&
          backOut.as === backWho.uid && backOut.opened &&
          backOut.said.error === 'That password is not right, so nothing was deleted. Try again.' &&
          backOut.said.button === 'Delete my account' && JSON.stringify(backOut.kept) === '["signIn","users"]' &&
          backRefused.length === 1 && returning.errors.length === 0,
        (backOut.signedOut ? 'signed out' : 'still signed in') + ', said leaving ' + backOut.leaving + 'x; ' +
          (backOut.again ? 'signed in again there' : 'not signed in again') + '; at ' + backOut.at + ' as ' +
          (backOut.as === backWho.uid ? 'the account' : JSON.stringify(backOut.as)) + '; ' + (backOut.opened ? 'asked' : 'no prompt') +
          '; said ' + JSON.stringify(backOut.said.error.slice(0, 32)) + ', button ' + JSON.stringify(backOut.said.button) +
          '; kept ' + (backOut.kept.join(' ') || 'nothing') + (returning.errors.length ? '; ' + returning.errors[0] : ''));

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
          await h.formReady(device.page, '#auth-form');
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
        // The password first, as Settings now asks before it deletes anything.
        await confirmItsMe(deleting.page, password);
        await deleting.page.waitForURL(h.pageUrl('swipe'), { timeout: 20000 });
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
          await h.formReady(session.page, '#auth-form');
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
        // The password first, as Settings now asks before it deletes anything.
        await confirmItsMe(remover.page, password);
        await remover.page.waitForURL(h.pageUrl('swipe'), { timeout: 20000 });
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

      /* ---- leaving the deck while its likes are still being stored ---- */

      // The deck says "Liked <name>" as the card leaves and stores the swipe
      // behind it, one swipe after another, and nothing held the page while
      // they waited. Measured against the emulators before the deck noted its
      // swipes: five likes at 20 of 25, then the nav's Matches link straight
      // after the fifth, left one like stored and four lost, three of them
      // dealt back on top of the next load; 250 ms after, three stored, one of
      // them never counted, and the next load offered one more like than the
      // plan allows. Here a transaction's reads are held at the network
      // instead of timed, so the page goes at the same point every run: the
      // first like's, with all five waiting behind it, and the third's, with
      // two stored. Its reads, not its commit: the SDK waits on a commit before
      // it goes on with anything else, and with the first commit held, the
      // third like's budget read never came back, so only two of the five could
      // be pressed. (The deck used to send the swipe on the SDK's write stream
      // and only its count in a transaction, so holding the first like's
      // transaction held its count with its swipe stored.) The page left for
      // must store every like the deck announced, and the deck loaded again
      // must have counted them all, 25 of 25, and deal none of them again. A
      // session of its own, with an account of its own and ten people of its
      // own to like.
      const leaveEmail = 'e2e-leaving-' + Date.now() + '@example.com';
      const leaveMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: leaveEmail, password: password, returnSecureToken: true });
      const leaveWho = { uid: leaveMade.body && leaveMade.body.localId, name: 'Lee Leaving', age: 30, gender: 'woman' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + leaveWho.uid, { fields: encodeFields(discoveryDoc(leaveWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + leaveWho.uid,
        { fields: encodeFields(Object.assign(userDoc(leaveWho), { email: leaveEmail })) });
      for (let i = 1; i <= 10; i += 1) {
        const liked = { uid: 'e2e-leaving-to-' + i, name: 'Liked ' + i + ' of the Emulator', age: 26 + i, gender: ['woman', 'man', 'nonbinary'][i % 3] };
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + liked.uid, { fields: encodeFields(discoveryDoc(liked)) });
      }
      const leaver = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const leaveHeld = { from: 0, committed: 0, leaving: false };
      const transactionRpc = function (url) { return /\/documents:(batchGet|commit)$/.test(url.pathname); };
      const holdReads = function (route) {
        if (/:commit$/.test(new URL(route.request().url()).pathname)) {
          leaveHeld.committed += 1;
          return route.fallback();
        }
        // Never answered: the page goes first, and the browser drops it.
        if (!leaveHeld.leaving && leaveHeld.from && leaveHeld.committed >= leaveHeld.from - 1) return undefined;
        return route.fallback();
      };
      try {
        const lp = leaver.page;
        await lp.goto(base + '/auth.html?next=' + encodeURIComponent('/dashboard.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(lp, '#auth-form');
        await lp.fill('#input-email', leaveEmail);
        await lp.fill('#input-password', password);
        await lp.click('#submit-btn');
        await lp.waitForURL(h.pageUrl('dashboard'));
        await lp.route(transactionRpc, holdReads);
        // The likes among `uids` stored for the account, and its count, read
        // as the emulator's owner.
        const storedFor = async function (uids) {
          let liked = 0;
          for (const uid of uids) {
            const swipe = await readDoc('swipes/' + leaveWho.uid + '_' + uid);
            if (swipe && swipe.action === 'like') liked += 1;
          }
          return { liked: liked, counted: (((await readDoc('users/' + leaveWho.uid)) || {}).usage || {}).likes };
        };
        const untilStored = async function (uids, count, ms) {
          const deadline = Date.now() + ms;
          for (;;) {
            const now = await storedFor(uids);
            if (now.liked >= count || Date.now() > deadline) return now;
            await new Promise(function (resolve) { setTimeout(resolve, 200); });
          }
        };
        for (const run of [{ name: 'with all five waiting behind the first', from: 1, before: 0 },
          { name: 'with two stored and the third held', from: 3, before: 2 }]) {
          const logged = leaver.errors.length;
          const today = await lp.evaluate(function () { return window.ZC.util.todayKey(); });
          await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + leaveWho.uid + '?updateMask.fieldPaths=usage',
            { fields: encodeFields({ usage: { date: today, likes: 20, superLikes: 0, rewinds: 0 } }) });
          leaveHeld.from = 0;
          leaveHeld.leaving = false;
          await lp.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
          await lp.waitForSelector('#deck-stack .swipe-card');
          const fiveLeft = await lp.waitForFunction(function () {
            return /^5 of 25 likes left today/.test((document.getElementById('usage-hint').textContent || '').trim());
          }, null, { timeout: 15000 }).then(function () { return true; }, function () { return false; });
          leaveHeld.committed = 0;
          leaveHeld.from = run.from;
          const liked = [];
          const said = [];
          for (let i = 0; i < 5; i += 1) {
            const before = await lp.evaluate(function () {
              const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
              return card ? card.dataset.uid : '';
            });
            await lp.keyboard.press('ArrowRight');
            const moved = before !== '' && await lp.waitForFunction(function (was) {
              const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
              return !card || card.dataset.uid !== was;
            }, before, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
            if (!moved) break;
            liked.push(before);
            said.push(((await lp.textContent('#deck-status')) || '').split('.')[0]);
          }
          // The page goes once the commits the run lets through have landed.
          const leftWith = await untilStored(liked, run.before, 10000);
          leaveHeld.leaving = true;
          await lp.evaluate(function () {
            Array.prototype.filter.call(document.querySelectorAll('a[href$="matches.html"]'), function (link) {
              return link.offsetParent !== null;
            })[0].click();
          });
          await lp.waitForURL(h.pageUrl('matches'));
          const there = await untilStored(liked, 5, 15000);
          await lp.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
          await lp.waitForFunction(function () {
            return / likes left today/.test(document.getElementById('usage-hint').textContent || '');
          }, null, { timeout: 15000 }).catch(function () { /* reported below */ });
          const back = await storedFor(liked);
          const dealt = await lp.evaluate(function (uids) {
            return {
              hint: (document.getElementById('usage-hint').textContent || '').split(' · ')[0],
              again: Array.prototype.map.call(document.querySelectorAll('#deck-stack .swipe-card'), function (card) {
                return card.dataset.uid;
              }).filter(function (uid) { return uids.indexOf(uid) !== -1; }).length
            };
          }, liked);
          const errors = leaver.errors.slice(logged);
          t.check('leaving the deck ' + run.name + ' stores and counts every like it said it made, and deals none of them again',
            fiveLeft && liked.length === 5 && said.every(function (line) { return /^Liked /.test(line); }) &&
              there.liked === 5 && back.liked === 5 && back.counted === 25 &&
              /^0 of 25 likes left today/.test(dealt.hint) && dealt.again === 0 && errors.length === 0,
            (fiveLeft ? '' : 'the deck never showed 5 of 25 left; ') + 'said ' + JSON.stringify(said) +
              '; as it left, ' + leftWith.liked + ' of ' + liked.length + ' stored and the count at ' + leftWith.counted +
              '; on the page left for, ' + there.liked + ' stored and the count at ' + there.counted +
              '; back on the deck, ' + back.liked + ' stored, counted ' + back.counted + ', "' + dealt.hint + '", ' +
              dealt.again + ' of them dealt again' + (errors.length ? '; logged ' + errors.slice(0, 2).join(' | ') : ''));
        }
      } finally {
        await leaver.page.unroute(transactionRpc, holdReads).catch(function () {});
        await leaver.context.close();
      }

      /* ---- a like an earlier page left, stored behind this page's touch ---- */

      // A swipe a page announced and went before storing is stored by the next
      // page that loads, from the note the deck left (runOwed in
      // data-store.js): a like in one transaction with its count, which reads
      // users/{uid}. A page also touches the account once its stamp has run
      // out, users/{uid} and then discovery/{uid} (touchActive), and the
      // transaction waits for that touch: one that read the account before the
      // touch's write landed and committed after it would be refused and
      // replayed by the SDK, a 400 on documents:commit in the console. The
      // leave checks above store their notes on a page inside the five minutes
      // of the account's last touch, which makes none. Measured against the
      // emulators on copies without that wait, twice at 390x844 and twice at
      // 1280x800: with nothing held, the transaction's first read went 22 to
      // 106 ms before the touch's users/{uid} write, and its commit was
      // answered 400, logged, and replayed 0.5 to 1.4 s later three times, and
      // answered 200 as that write went once; with that write held 2.5 s, the
      // whole transaction was answered before the write was let go, all four
      // times. So the check holds the order, which a 400 alone does not show. A
      // session of its own, with an account of its own at 20 of its 25 likes
      // and two people of its own. Each time, the page before takes the
      // account's stamp away and notes one like as the deck notes it, and the
      // conversation list is loaded, once with nothing held and once with the
      // touch's users/{uid} write held 2.5 s at the network: the transaction
      // must go after both of the touch's writes, no commit may be answered
      // 400, and the like must be stored and counted, 21 of 25, with its note
      // gone and nothing logged.
      const owedEmail = 'e2e-owed-' + Date.now() + '@example.com';
      const owedMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: owedEmail, password: password, returnSecureToken: true });
      const owedWho = { uid: owedMade.body && owedMade.body.localId, name: 'Oda Owing', age: 31, gender: 'woman' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + owedWho.uid, { fields: encodeFields(discoveryDoc(owedWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + owedWho.uid,
        { fields: encodeFields(Object.assign(userDoc(owedWho), { email: owedEmail })) });
      const owedTo = [];
      for (let i = 1; i <= 2; i += 1) {
        const liked = { uid: 'e2e-owed-to-' + i, name: 'Owed ' + i + ' of the Emulator', age: 28 + i, gender: ['woman', 'man'][i % 2] };
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + liked.uid, { fields: encodeFields(discoveryDoc(liked)) });
        owedTo.push(liked);
      }
      const owing = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const owedRuns = [];
      try {
        const op = owing.page;
        await op.goto(base + '/auth.html?next=' + encodeURIComponent('/settings.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(op, '#auth-form');
        await op.fill('#input-email', owedEmail);
        await op.fill('#input-password', password);
        await op.click('#submit-btn');
        await op.waitForURL(h.pageUrl('settings'));
        // Whether the page has saved the account's stamp, which it does once
        // its touch has been answered, waiting for it a while.
        const stamped = function () {
          return op.waitForFunction(function (uid) {
            try {
              return !!JSON.parse(window.localStorage.getItem(window.ZC.store.KEYS.lastTouch) || '{}')[uid];
            } catch (err) {
              return false;
            }
          }, owedWho.uid, { timeout: 15000 }).then(function () { return true; }, function () { return false; });
        };
        // Which of the touch's two writes a Write-channel post carries, told
        // by the document its decoded body names, or '' for any other post.
        const touchOf = function (request) {
          if (request.method() !== 'POST') return '';
          let body = request.postData() || '';
          try { body = decodeURIComponent(body.replace(/\+/g, ' ')); } catch (err) { /* read as sent */ }
          if (body.indexOf('lastActiveAt') === -1) return '';
          if (body.indexOf('documents/users/' + owedWho.uid) !== -1) return 'users';
          if (body.indexOf('documents/discovery/' + owedWho.uid) !== -1) return 'discovery';
          return '';
        };
        for (const run of [{ name: 'with nothing held', hold: 0, to: owedTo[0] },
          { name: 'with the touch\'s users/{uid} write held 2.5 s at the network', hold: 2500, to: owedTo[1] }]) {
          const out = { name: run.name, ready: await stamped(), heard: [], swipe: null, counted: null, noteLeft: null, answered: false, logged: [] };
          const today = await op.evaluate(function () { return window.ZC.util.todayKey(); });
          await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + owedWho.uid + '?updateMask.fieldPaths=usage',
            { fields: encodeFields({ usage: { date: today, likes: 20, superLikes: 0, rewinds: 0 } }) });
          // The page that notes a swipe stores it itself, so the next page is
          // the one that stores this one.
          await op.evaluate(function (a) {
            const key = window.ZC.store.KEYS.lastTouch;
            const touched = JSON.parse(window.localStorage.getItem(key) || '{}');
            delete touched[a.uid];
            window.localStorage.setItem(key, JSON.stringify(touched));
            window.ZC.store.noteSwipe(a.uid, a.to, 'like', { count: 'likes' });
          }, { uid: owedWho.uid, to: run.to.uid });
          // Everything below in the order this side hears it, with the time
          // since the page was asked for.
          const asked = Date.now();
          const heard = function (what) { out.heard.push({ what: what, at: Date.now() - asked }); };
          const holdTouch = async function (route) {
            const touch = touchOf(route.request());
            if (touch === 'users') {
              heard('users');
              if (run.hold) await new Promise(function (resolve) { setTimeout(resolve, run.hold); });
              heard('users let go');
            } else if (touch === 'discovery') {
              heard('discovery');
            }
            await route.fallback().catch(function () { /* its page has gone */ });
          };
          const onRequest = function (request) {
            const where = new URL(request.url()).pathname;
            if (/\/documents:batchGet$/.test(where)) heard('batchGet');
            else if (/\/documents:commit$/.test(where)) heard('commit');
          };
          const onResponse = function (response) {
            if (/\/documents:commit$/.test(new URL(response.url()).pathname)) heard('commit ' + response.status());
          };
          const logged = owing.errors.length;
          await op.route(WRITE_CALL, holdTouch);
          op.on('request', onRequest);
          op.on('response', onResponse);
          try {
            await op.goto(base + '/matches.html', { waitUntil: 'domcontentloaded' });
            out.swipe = await awaitDoc('swipes/' + owedWho.uid + '_' + run.to.uid, function (doc) { return doc.action === 'like'; });
            // The touch answered, and a second for anything heard after it.
            out.answered = await stamped();
            await op.waitForTimeout(1000);
            out.counted = (((await readDoc('users/' + owedWho.uid)) || {}).usage || {}).likes;
            out.noteLeft = await op.evaluate(function (a) {
              const mine = JSON.parse(window.localStorage.getItem(window.ZC.store.KEYS.owedSwipes) || '{}')[a.uid];
              return !!mine && Object.prototype.hasOwnProperty.call(mine, a.to);
            }, { uid: owedWho.uid, to: run.to.uid }).catch(function () { return 'not read'; });
          } finally {
            op.off('request', onRequest);
            op.off('response', onResponse);
            await op.unroute(WRITE_CALL, holdTouch).catch(function () {});
          }
          out.logged = owing.errors.slice(logged);
          owedRuns.push(out);
        }
      } finally {
        await owing.context.close();
      }
      owedRuns.forEach(function (out) {
        const at = function (what) {
          for (let i = 0; i < out.heard.length; i += 1) if (out.heard[i].what === what) return i;
          return -1;
        };
        const firstRead = at('batchGet');
        const firstCommit = at('commit');
        const answers = out.heard.filter(function (e) { return /^commit \d+$/.test(e.what); }).map(function (e) { return e.what.slice(7); });
        const afterTouch = at('users') !== -1 && at('discovery') > at('users let go') && firstRead > at('discovery') &&
          firstCommit > firstRead;
        t.check('a like an earlier page left unstored, ' + out.name + ', is stored by a transaction sent after both of the page\'s touch writes, users/{uid} and then discovery/{uid}, with no commit answered 400, and counted once, its note gone and nothing logged',
          out.ready && afterTouch && answers.length > 0 && answers.every(function (s) { return s === '200'; }) &&
            !!out.swipe && out.swipe.action === 'like' && out.counted === 21 && out.noteLeft === false && out.answered &&
            out.logged.length === 0,
          (out.ready ? '' : 'the page before never saved its stamp; ') + 'heard ' +
            out.heard.map(function (e) { return e.what + ' ' + e.at; }).join(', ') + '; swipe ' + (out.swipe ? out.swipe.action : 'none') +
            ', counted ' + out.counted + ', note ' + (out.noteLeft === false ? 'gone' : 'left: ' + out.noteLeft) +
            (out.answered ? '' : ', the touch never answered') + (out.logged.length ? '; logged ' + out.logged.slice(0, 2).join(' | ') : ''));
      });

      /* ---- a like checked against a count that holds the like before it ---- */

      // A like is counted in the write that stores it, and answered only once
      // the store has looked for a match after it, a round trip later. A like
      // pressed in between was checked against a counter that already held
      // the first like, with the first like's hold still held, so the deck
      // counted that like twice. Measured against the emulators before a hold
      // went with the first read whose count showed its like, four likes left
      // and pressed as fast as the card moved: in 4 of 16 runs the third like
      // left the deck saying 0 of 25 likes were left, with the limit banner up
      // and Like disabled, for 27 to 73 ms, with one left; pressed in that
      // time, as the arrow key presses whatever the button says, the fourth
      // was refused in 3 of 16, the deck saying the day's likes were used up
      // and to go Premium. Here the first like's answer is held in the page
      // once the store has it, its count in users/{uid}, so the second and
      // third likes are pressed in that window every run. With three likes
      // left, the second must leave the deck saying one is left, with no
      // banner and Like enabled, and the third must be taken, stored and
      // counted. A session of its own, with an account of its own; three
      // people of its own are added, and the first three cards the deck deals
      // are liked, whoever they are.
      const lastEmail = 'e2e-last-like-' + Date.now() + '@example.com';
      const lastMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: lastEmail, password: password, returnSecureToken: true });
      const lastWho = { uid: lastMade.body && lastMade.body.localId, name: 'Lia Last', age: 30, gender: 'woman' };
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + lastWho.uid, { fields: encodeFields(discoveryDoc(lastWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + lastWho.uid,
        { fields: encodeFields(Object.assign(userDoc(lastWho), { email: lastEmail })) });
      for (let i = 1; i <= 3; i += 1) {
        const liked = { uid: 'e2e-last-like-to-' + i, name: 'Last ' + i + ' of the Emulator', age: 26 + i, gender: ['woman', 'man', 'nonbinary'][i % 3] };
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + liked.uid, { fields: encodeFields(discoveryDoc(liked)) });
      }
      const laster = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      try {
        const lp = laster.page;
        await lp.goto(base + '/auth.html?next=' + encodeURIComponent('/dashboard.html'), { waitUntil: 'domcontentloaded' });
        await h.formReady(lp, '#auth-form');
        await lp.fill('#input-email', lastEmail);
        await lp.fill('#input-password', password);
        await lp.click('#submit-btn');
        await lp.waitForURL(h.pageUrl('dashboard'));
        const today = await lp.evaluate(function () { return window.ZC.util.todayKey(); });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + lastWho.uid + '?updateMask.fieldPaths=usage',
          { fields: encodeFields({ usage: { date: today, likes: 22, superLikes: 0, rewinds: 0 } }) });
        await lp.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
        await lp.waitForSelector('#deck-stack .swipe-card');
        const threeLeft = await lp.waitForFunction(function () {
          return /^3 of 25 likes left today/.test((document.getElementById('usage-hint').textContent || '').trim());
        }, null, { timeout: 15000 }).then(function () { return true; }, function () { return false; });
        const run = await lp.evaluate(function () {
          return Array.prototype.map.call(document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting])'),
            function (card) { return card.dataset.uid || ''; });
        });
        // The hint, whether the banner is up, whether Like is disabled, and
        // every toast up.
        const deckShows = function () {
          return lp.evaluate(function () {
            return {
              hint: (document.getElementById('usage-hint').textContent || '').split(' · ')[0],
              banner: !document.getElementById('limit-banner').classList.contains('hidden'),
              likeDisabled: document.getElementById('btn-like').disabled,
              said: (document.getElementById('deck-status').textContent || '').trim(),
              toasts: Array.prototype.map.call(document.querySelectorAll('.toast'), function (node) {
                return (node.textContent || '').trim();
              })
            };
          });
        };
        // What a press of Like on `uid` came to: 'taken' once the card moves
        // off, 'refused' once the deck says the like is unavailable, or
        // 'nothing' after ten seconds.
        const likeOn = async function (uid) {
          await lp.keyboard.press('ArrowRight');
          return lp.waitForFunction(function (was) {
            if (/Like unavailable/.test(document.getElementById('deck-status').textContent || '')) return 'refused';
            const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
            return !card || card.dataset.uid !== was ? 'taken' : false;
          }, uid, { timeout: 10000 }).then(function (handle) { return handle.jsonValue(); }, function () { return 'nothing'; });
        };
        // Only the first like's answer is held. The other two are written
        // after it, one at a time, and wait for it.
        await lp.evaluate(function () {
          const store = window.ZC.store;
          const held = { recordSwipe: store.recordSwipe, release: null };
          window.__zcAnswer = held;
          store.recordSwipe = function () {
            store.recordSwipe = held.recordSwipe;
            return held.recordSwipe.apply(store, arguments).then(function (answer) {
              return new Promise(function (resolve) { held.release = resolve; }).then(function () { return answer; });
            });
          };
        });
        const first = threeLeft && run.length >= 3 ? await likeOn(run[0]) : 'not pressed';
        const answerHeld = first === 'taken' && await lp.waitForFunction(function () {
          return !!window.__zcAnswer.release;
        }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
        const countedFirst = answerHeld ? await awaitDoc('users/' + lastWho.uid, function (doc) {
          return !!doc.usage && doc.usage.likes === 23;
        }) : null;
        const inWindow = !!countedFirst && countedFirst.usage.likes === 23;
        const second = inWindow ? await likeOn(run[1]) : 'not pressed';
        const afterSecond = await deckShows();
        const third = second === 'taken' ? await likeOn(run[2]) : 'not pressed';
        const atThird = await deckShows();
        await lp.evaluate(function () {
          const held = window.__zcAnswer;
          window.ZC.store.recordSwipe = held.recordSwipe;
          delete window.__zcAnswer;
          if (held.release) held.release();
        });
        const counted = await awaitDoc('users/' + lastWho.uid, function (doc) {
          return !!doc.usage && doc.usage.likes >= 25;
        });
        const stored = [];
        for (const uid of run.slice(0, 3)) {
          const swipe = third === 'taken' ? await awaitDoc('swipes/' + lastWho.uid + '_' + uid, null, 5000) : null;
          stored.push(swipe ? swipe.action : null);
        }
        const usedUp = function (shown) {
          return shown.toasts.some(function (text) { return /used today's likes/.test(text); });
        };
        t.check('a like pressed while the one before it is stored and counted, and not yet answered, is measured against that like once: with three likes left, the deck then says one is left, with no limit banner and Like enabled',
          inWindow && second === 'taken' && /^1 of 25 likes left today/.test(afterSecond.hint) && !afterSecond.banner &&
            !afterSecond.likeDisabled,
          (threeLeft ? '' : 'the deck never showed 3 of 25 left; ') +
          (inWindow ? '' : 'the first like came to ' + first + ', its answer ' + (answerHeld ? 'held' : 'never held') +
            ' and its count at ' + (countedFirst && countedFirst.usage ? countedFirst.usage.likes : 'nothing') + '; ') +
          'the second like came to ' + second + ', and the deck then said "' + afterSecond.hint + '", the banner ' +
          (afterSecond.banner ? 'up' : 'down') + ', Like ' + (afterSecond.likeDisabled ? 'disabled' : 'enabled'));
        t.check('and the last like, pressed in that same window, is taken, stored and counted, nothing says the day\'s likes are used up before it, and the session logs nothing',
          third === 'taken' && stored.every(function (action) { return action === 'like'; }) &&
            !!counted && !!counted.usage && counted.usage.likes === 25 && !/unavailable/i.test(atThird.said) &&
            !usedUp(afterSecond) && !usedUp(atThird) && laster.errors.length === 0,
          'the third like came to ' + third + ', said ' + JSON.stringify(atThird.said) + ', toasts ' +
          JSON.stringify(atThird.toasts) + '; stored ' + JSON.stringify(stored) + ', counted ' +
          (counted && counted.usage ? counted.usage.likes : 'nothing') +
          (laster.errors.length ? '; logged ' + laster.errors.slice(0, 2).join(' | ') : ''));
      } finally {
        await laster.context.close();
      }

      /* ---- the save that finishes a profile, before the sign-in goes ---- */

      // Settings deletes an account's data and then its sign-in, and Firebase
      // answers that the account is live until the sign-in goes. It asks who
      // it is before the purge now (see above), so the two normally follow
      // each other at once; but a purge that outlasts Firebase's recent-login
      // window is refused the sign-in's deletion, which then waits on the
      // password prompt asked again after the purge. A device part-way
      // through onboarding that presses Start matching in that gap builds the
      // two documents again, and updateUser builds them incomplete, which no deck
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
          await h.formReady(session.page, '#auth-form');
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
        await h.formReady(op, '#auth-form');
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
        // Settings asks for the password before the purge now, and has the
        // server check it, so the connection goes as that check answers. Its
        // last request, the account lookup the SDK makes once the password is
        // right, goes through to the emulator, and its answer is held until
        // the browser is offline and the SDK has heard it too. The purge then
        // starts with no connection, as it did when the button was pressed
        // offline before Settings asked first.
        const lookup = function (url) { return url.pathname.endsWith('/accounts:lookup'); };
        const goneAsItAnswers = async function (route) {
          if (offlineHeard) return route.fallback();
          const answer = await route.fetch();
          await offline.context.setOffline(true);
          // Until the SDK has heard too: a read of a document nothing on the
          // page holds then fails, where before it went to the server.
          offlineHeard = await op.evaluate(function () {
            return window.ZC.firebase.db.collection('discovery').doc('e2e-held-by-nobody').get()
              .then(function () { return 'answered'; }, function (err) { return String(err && err.code); });
          });
          return route.fulfill({ response: answer });
        };
        offline.expectNetworkErrors(true);
        offline.expectConsoleError(/Could not reach Cloud Firestore backend/);
        try {
          await op.fill('#delete-confirm', 'DELETE');
          await op.click('#delete-account');
          await op.route(lookup, goneAsItAnswers);
          await confirmItsMe(op, password);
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
          await op.unroute(lookup, goneAsItAnswers);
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
        // Run again, as the message says, if it said so, the password asked first.
        if (!!offlineSaid && /^Deletion did not finish/.test(offlineSaid.error) && h.pageUrl('settings').test(op.url())) {
          offlineRetried = true;
          await op.fill('#delete-confirm', 'DELETE');
          await op.click('#delete-account');
          await confirmItsMe(op, password);
        }
        await op.waitForURL(h.pageUrl('swipe'), { timeout: 20000 }).catch(function () {});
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
        offlineRetried && h.pageUrl('swipe').test(op.url()) && !!offlineFinal && kept(offlineFinal).length === 0,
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
        await h.formReady(rp, '#auth-form');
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
      await elsewhere.goto(base + '/swipe.html', { waitUntil: 'domcontentloaded' });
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
        await h.formReady(page, '#auth-form');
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
        await other.goto(base + '/swipe.html', { waitUntil: 'domcontentloaded' });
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
        await page.waitForURL(h.pageUrl('swipe'), { timeout: 10000 }).catch(function () {});
        const signedOutTo = page.url();
        const askedHere = leaving.splice(0);
        t.check('and the page\'s own Sign out goes on to the landing page without asking',
          /Sending/.test(heldHere || '') && askedHere.length === 0 && h.pageUrl('swipe').test(signedOutTo),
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
      await h.formReady(page, '#auth-form');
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
        await other.goto(base + '/swipe.html', { waitUntil: 'load' });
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
      // so a draw sorted with the copy the page had cannot pass. After every
      // section that loads a deck, so the people seeded for it are in none.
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
          await h.formReady(device.page, '#auth-form');
          await device.page.fill('#input-email', likedEmail);
          await device.page.fill('#input-password', password);
          await device.page.click('#submit-btn');
          await device.page.waitForURL(h.pageUrl('settings'));
          await settingsReady(device.page);
        }
        // On this device: the list's stream on a string, as 03-matches has it
        // (`__e2eStopList()` stops it as a lost connection does, and with
        // `?e2ehold=1` the first subscription's deliveries are held, as one
        // still on its way has not come, until `__e2eDeliver()` passes the
        // last of them on; `__e2eListCalls` counts the subscriptions); every
        // ZC.store.getUser of this account counted once the page has the
        // account, and held 400 ms once `__e2eHoldReads` is set, the panel's
        // re-read among them (it goes through auth.js refresh), so that a draw
        // which does not wait for it sorts with the copy the page had; and
        // every get() of a document, with whether the server answered it, for
        // the cost below. Against the emulators the re-read is otherwise
        // answered before the list's own reads are: with the wait taken out of
        // renderLikes and nothing held, the three draws below matched a reload
        // all the same.
        await hp.addInitScript(function () {
          const hold = new URLSearchParams(window.location.search).get('e2ehold') === '1';
          window.__e2eReads = [];
          window.__e2eHeld = 0;
          window.__e2eAccountGets = 0;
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
              if (me && asked === me.uid) window.__e2eAccountGets += 1;
              if (!window.__e2eHoldReads || !me || asked !== me.uid) return getUser.apply(store, args);
              window.__e2eHeld += 1;
              return new Promise(function (resolve) { window.setTimeout(resolve, 400); })
                .then(function () { return getUser.apply(store, args); });
            };
            const listen = store.listenMatchViews;
            store.listenMatchViews = function (uid, onViews, onError) {
              calls += 1;
              window.__e2eListCalls = calls;
              let held = hold && calls === 1;
              let waiting = null;
              const stop = listen.call(store, uid, function (views) {
                if (held) waiting = views;
                else onViews(views);
              }, onError);
              window.__e2eWaiting = held;
              window.__e2eDeliver = function () {
                held = false;
                if (waiting) onViews(waiting);
              };
              window.__e2eStopList = function () {
                stop();
                onError(new Error('Missing or insufficient permissions.'));
              };
              return stop;
            };
          };
          // Once auth.js, the last shared script before app.js, has run: ZC.store,
          // ZC.matching and ZC.auth exist, and neither app.js nor the page's own
          // script has started anything. A script's load event comes straight after
          // it runs, as a tag in the HTML or added by loader.js. DOMContentLoaded no
          // longer waits for the page's scripts (docs/ARCHITECTURE.md §2).
          document.addEventListener('load', function shared(event) {
            if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
            document.removeEventListener('load', shared, true);
            wrap();
          }, true);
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
        // there while the page is away; then `visibilitychange`, and the held
        // first delivery let through, as one on its way lands once the page
        // is back; then `pageshow`. The first draw is read before `pageshow`,
        // and compared with a load of the page without the hold. Until round
        // 31 the page dropped its subscription on that `pagehide` and opened
        // another on the `visibilitychange`, and the draw this waited for
        // came on the new one's first delivery. A page the cache keeps now
        // keeps its subscription (matches.js teardown), so the draw comes on
        // the first subscription's delivery, and the page must have opened no
        // other: the Back counted at the end of this spec paid again for the
        // conversations that had not changed when it did.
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
        await hp.evaluate(function () { window.__e2eDeliver(); });
        const drawnRestored = (await becomes(function () {
          return !document.getElementById('likes-card').classList.contains('hidden') &&
            document.getElementById('likes-body').children.length > 0;
        })) && await panelNow();
        const heldRestored = await readsHeld();
        await hp.evaluate(function () {
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        const subscriptions = await hp.evaluate(function () { return window.__e2eListCalls; });
        const afterRestore = await reloaded(true);
        t.check('and so does its first draw on a page the back-forward cache hands back before its list came, once the range is narrowed there while it was away',
          waiting && narrowedAway && !!drawnRestored && heldRestored > 0 && subscriptions === 1 && afterRestore.discover.length === 0 &&
            afterRestore.settings.length === likers.length && sameAs(drawnRestored, afterRestore) &&
            here.errors.length === 0 && there.errors.length === 0,
          (waiting ? '' : 'the list delivered, failed or drew the panel before the page was put away; ') +
            (narrowedAway ? '' : 'the range did not move there alone; ') + (heldRestored > 0 ? '' : 'no read of the account was held; ') +
            (subscriptions === 1 ? '' : subscriptions + ' subscriptions, where the one kept through the cache should be the only one; ') +
            'drawn: ' + (drawnRestored ? said(drawnRestored) : 'never drawn') + '; load: ' + said(afterRestore) + errorsSaid());

        // What the re-read costs. renderLikes says one more read of
        // users/{uid} for each draw that reads the account again, on Premium
        // alone. 10-firebase counted no reads before this; this counts them
        // as the store suite's cost specs do (store-tests/harness.js
        // noteRead), every get() of a document and whether the server
        // answered it, here at the SDK the page loaded, so a read the store
        // makes inside itself is counted as well as the re-read. Nothing on
        // the page listens to users/{uid}, and this draw's two reads of it
        // are made one after the other, so the server answers each get(). The
        // probe this was measured with also counted the Listen targets the
        // page sent, and they named users/{uid} as often, 2 and 1. This check
        // counts get()s only: a get() made while another of the same document
        // is out joins its target, and it would still be counted here as
        // answered by the server. The same draw, "Try again" on a page loaded
        // plainly, is counted on Premium and then on Free, which the panel
        // draws without reading the account again, written into users/{uid}
        // as a switch on another device writes it.
        //
        // And the draws that should not read the account again do not. The
        // first draw of a page loaded plainly sorts with the copy the guard
        // has just read, so it reads nothing more. Nothing above told: a
        // re-read on every Premium draw, the first included, passed every
        // check above (round 30's review), since a re-read only ever sorts a
        // draw with a newer copy, and it made one ZC.store.getUser of the
        // account on that first draw where this tree makes none. Nor would
        // the Listen targets have told it: against the emulators, that get()
        // joined a read of users/{uid} the page already had out, and the
        // targets stayed at 2. So it is counted at the store's facade, as
        // 11-subscription counts there, from the moment the page has the
        // account, on Premium, until half a second after the panel is drawn.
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
        const plainDrawn = await reloaded(true);
        await hp.waitForTimeout(500);
        const plainGets = await hp.evaluate(function () { return window.__e2eAccountGets; });
        t.check('and its first draw on a page loaded plainly, on Premium, reads the account no more: no ZC.store.getUser of it once the page has it',
          !plainDrawn.locked && plainDrawn.discover.length + plainDrawn.settings.length === likers.length && plainGets === 0 &&
            here.errors.length === 0 && there.errors.length === 0,
          'drawn: ' + said(plainDrawn) + '; ' + plainGets + ' ZC.store.getUser of the account' + errorsSaid());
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

      /* ---- Back to a long conversation, handed back by the back-forward cache ---- */

      // A page the back-forward cache hands back is the same document, its
      // listeners and all, and matches.js keeps the open conversation's
      // listener and the list through a `pagehide` that puts it there (see
      // teardown). It used to drop both and open them again on `pageshow`.
      // The SDK holds what a listener has read in memory only, so the
      // conversation came back as a new query with nothing to resume from,
      // and Firestore billed its whole window again: round 31 measured 203
      // reads for each Back from Profile to a conversation of 200 messages,
      // where a load cost 211. Counted here as Firestore bills, from the
      // Listen channel this section's own server forwards (listenReads),
      // across a Back from Profile to a conversation of 200 messages, with
      // one message written to it while the page is away. Playwright starts
      // Chromium with the cache switched off, and its default headless build
      // keeps no page there even with that switch taken away (measured: Back
      // loaded the page again), so this has a browser of its own, the full
      // build with the cache on, and pages served with firebase.json's
      // Cache-Control, since a page served no-store is never kept. In-app
      // notifications are off, so no badge holds the list's stream: the list
      // is this page's alone, and a Back that dropped it billed again the
      // conversations that had not changed. An account of its own, with
      // three matches, the first of them the long conversation.
      const cachedEmail = 'e2e-back-' + Date.now() + '@example.com';
      const cachedMade = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
        { email: cachedEmail, password: password, returnSecureToken: true });
      const cachedWho = { uid: cachedMade.body && cachedMade.body.localId, name: 'Rhea Returning', age: 30, gender: 'woman' };
      const cachedAccount = Object.assign(userDoc(cachedWho), { email: cachedEmail });
      cachedAccount.preferences.notifications = false;
      await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + cachedWho.uid, { fields: encodeFields(discoveryDoc(cachedWho)) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + cachedWho.uid, { fields: encodeFields(cachedAccount) });
      // The 200 messages a second apart, the last at 00:03:20 on 3 August.
      const longAt = function (n) { return new Date(Date.UTC(2026, 7, 3) + n * 1000).toISOString(); };
      const cachedMatched = [
        { uid: 'e2e-back-lars', name: 'Lars Longtalk', age: 32, gender: 'man', last: 'Message 200 of a long conversation.', at: longAt(200) },
        { uid: 'e2e-back-quinn', name: 'Quinn Quiet', age: 29, gender: 'nonbinary', last: 'Hello from Quinn.', at: '2026-08-02T12:00:00.000Z' },
        { uid: 'e2e-back-stella', name: 'Stella Still', age: 31, gender: 'woman', last: 'Hello from Stella.', at: '2026-08-02T06:00:00.000Z' }
      ];
      const pairWith = function (who) { return [cachedWho.uid, who.uid].sort().join('_'); };
      for (const who of cachedMatched) {
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + who.uid, { fields: encodeFields(discoveryDoc(who)) });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + who.uid, { fields: encodeFields(userDoc(who)) });
        await likeFrom(who.uid, cachedWho.uid);
        await likeFrom(cachedWho.uid, who.uid);
        await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + pairWith(who), { fields: encodeFields({
          id: pairWith(who), users: [cachedWho.uid, who.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
          lastMessage: who.last, lastMessageAt: who.at, unread: { [cachedWho.uid]: 0, [who.uid]: 0 }
        }) });
      }
      // The 200 messages, in one commit.
      const longPair = pairWith(cachedMatched[0]);
      const longWrites = [];
      for (let n = 1; n <= 200; n += 1) {
        const id = 'm' + String(n).padStart(3, '0');
        longWrites.push({ update: {
          name: 'projects/' + PROJECT + '/databases/(default)/documents/matches/' + longPair + '/messages/' + id,
          fields: encodeFields({
            id: id, from: n % 2 ? cachedMatched[0].uid : cachedWho.uid, text: 'Message ' + n + ' of a long conversation.', createdAt: longAt(n)
          })
        } });
      }
      const longSeeded = await emulator(FIRESTORE, 'POST', DOCS + ':commit', { writes: longWrites });
      const billed = listenReads();
      const cachedServer = await h.startServer(undefined, {
        cacheHeaders: true,
        proxy: {
          '/v1/': FIRESTORE.port,
          '/google.firestore.': FIRESTORE.port,
          '/identitytoolkit.googleapis.com/': AUTH.port,
          '/securetoken.googleapis.com/': AUTH.port,
          '/www.googleapis.com/': AUTH.port
        },
        watch: billed.watch
      });
      let cachedBrowser = null;
      let launchFailed = '';
      try {
        try {
          cachedBrowser = await h.loadPlaywright().chromium.launch({
            channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache']
          });
        } catch (err) {
          launchFailed = 'no full Chromium build to launch: ' + String(err && err.message).split('\n')[0];
        }
        if (cachedBrowser) {
          const back = await h.openSession(cachedBrowser, ctx.viewport,
            { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
          await back.context.addInitScript(function () {
            window.__e2eRestored = 0;
            window.addEventListener('pageshow', function (event) { if (event.persisted) window.__e2eRestored += 1; });
          });
          const bp = back.page;
          // Until nothing more is read for a second, at most ten.
          const settled = async function () {
            let last = -1;
            for (let quiet = 0, waited = 0; quiet < 2 && waited < 10000; waited += 500) {
              const now = billed.mark();
              quiet = now === last ? quiet + 1 : 0;
              last = now;
              await bp.waitForTimeout(500);
            }
          };
          const inLong = function (path) { return path.indexOf('matches/' + longPair + '/messages/') === 0; };
          const still = cachedMatched.slice(1).map(function (who) { return 'matches/' + pairWith(who); });
          const isStill = function (path) { return still.indexOf(path) !== -1; };

          // Signed in through the form, which goes on to the conversation.
          const loadMark = billed.mark();
          await bp.goto(cachedServer.origin + '/auth.html?next=' + encodeURIComponent('/matches.html?m=' + longPair),
            { waitUntil: 'domcontentloaded' });
          await h.formReady(bp, '#auth-form');
          await bp.fill('#input-email', cachedEmail);
          await bp.fill('#input-password', password);
          await bp.click('#submit-btn');
          await bp.waitForURL(h.pageUrl('matches'));
          const longDrawn = await bp.waitForFunction(function () {
            return document.querySelectorAll('#chat-log .msg').length === 200;
          }, null, { timeout: 20000 }).then(function () { return true; }, function () { return false; });
          await settled();
          const loaded = billed.since(loadMark);

          // Away to Profile by the tab bar, and the other person writes, as
          // their app would: the message, then the conversation's row.
          await bp.evaluate(function () { window.__e2eDocument = 'as it was left'; });
          const backMark = billed.mark();
          await bp.click('[data-zc-tabbar] a[href$="profile.html"]');
          await bp.waitForURL(h.pageUrl('profile'));
          await bp.waitForLoadState('load');
          const awayText = 'Written while you were on your profile.';
          const awayAt = new Date().toISOString();
          await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + longPair + '/messages/away', { fields: encodeFields({
            id: 'away', from: cachedMatched[0].uid, text: awayText, createdAt: awayAt
          }) });
          await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + longPair +
            '?updateMask.fieldPaths=lastMessage&updateMask.fieldPaths=lastMessageAt&updateMask.fieldPaths=unread',
          { fields: encodeFields({
            lastMessage: awayText, lastMessageAt: awayAt, unread: { [cachedWho.uid]: 1, [cachedMatched[0].uid]: 0 }
          }) });
          await bp.waitForTimeout(1000);
          await bp.goBack({ waitUntil: 'commit' });
          // Not waitForURL: a document handed back by the cache fires no load.
          await bp.waitForFunction(function () {
            return /\/matches(\.html)?\?/.test(location.href) && !!document.getElementById('chat-log');
          }, null, { timeout: 20000 });
          const awayShown = await bp.waitForFunction(function (want) {
            const log = document.getElementById('chat-log');
            return !!log && log.textContent.indexOf(want) !== -1;
          }, awayText, { timeout: 15000 }).then(function () { return true; }, function () { return false; });
          await settled();
          const away = billed.since(backMark);
          const handedBack = await bp.evaluate(function () {
            return window.__e2eDocument === 'as it was left' && window.__e2eRestored === 1;
          });
          const cachedErrors = back.errors.length ? '; ' + back.errors.slice(0, 2).join(' | ') : '';
          const cachedSaid = handedBack ? '' : ', loaded again, not handed back by the cache, so this tested nothing';
          t.check('a conversation of 200 messages the back-forward cache hands back pays for the one message written while the page was away, not for the 200 again',
            longSeeded.status === 200 && longDrawn && loaded.filter(inLong).length === 200 && handedBack && awayShown &&
              away.filter(inLong).length === 1 && back.errors.length === 0,
            'messages read: ' + loaded.filter(inLong).length + ' by the load, ' + away.filter(inLong).length + ' across Back' +
              (awayShown ? '' : ', the message written meanwhile not shown') + cachedSaid + cachedErrors);
          t.check('and, with in-app notifications off, nothing for the two conversations that did not change while it was away',
            loaded.filter(isStill).length === 2 && handedBack && away.filter(isStill).length === 0 && back.errors.length === 0,
            'reads of those two: ' + loaded.filter(isStill).length + ' by the load, ' + away.filter(isStill).length + ' across Back' +
              cachedSaid + cachedErrors);
          await back.context.close();
        } else {
          t.check('a conversation of 200 messages the back-forward cache hands back pays for the one message written while the page was away, not for the 200 again',
            false, launchFailed);
          t.check('and, with in-app notifications off, nothing for the two conversations that did not change while it was away',
            false, launchFailed);
        }
      } finally {
        // The browser first, so no request of its own is cut by the server.
        if (cachedBrowser) await cachedBrowser.close();
        await cachedServer.stop();
      }

      /* ---- a message read in an open conversation, as Firestore bills it ---- */

      // A message that lands in the conversation open in front is cleared
      // from its reader's unread count, and the clear is a write to the
      // match. The sender stores the message and only then raises the count
      // (sendMessage), and the list's delivery of the count is what clears
      // it (matches.js onViews). The page also forced a clear as the message
      // itself landed, which came before the count it was meant to clear and
      // changed nothing: round 31 measured 59 writes to the match for 30
      // messages read in front at 1280x800, 29 of them acknowledged as
      // changing nothing, where 30 cleared every count. Counted here as
      // Firestore bills them, from the Write channel the reader's own server
      // forwards (writesMade), with the other person typing into their own
      // page's composer, in a session of their own: each message waited on
      // until the reader's page shows it, the stored count is back at 0, and
      // the reader has sent nothing for a second. Then the ways the clear
      // still has to come: a tab hidden while messages come, cleared when it
      // is in front again; the reader's connection gone while one comes,
      // where the list brings the count once the connection is back, and the
      // message with it, which forced a second clear; and the list's stream
      // stopped as a lost connection stops it, where nothing brings the
      // count and the clear is forced as the message lands, as it always
      // was. The hidden tab and the stopped list each end with a message
      // read in front again, which must cost one write. An account of its
      // own on each side, with one conversation between them.
      const readingEmail = 'e2e-reading-' + Date.now() + '@example.com';
      const writingEmail = 'e2e-writing-' + Date.now() + '@example.com';
      const talker = async function (email, who) {
        const made = await emulator(AUTH, 'POST', '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key',
          { email: email, password: password, returnSecureToken: true });
        who.uid = made.body && made.body.localId;
        await emulator(FIRESTORE, 'PATCH', DOCS + '/discovery/' + who.uid, { fields: encodeFields(discoveryDoc(who)) });
        await emulator(FIRESTORE, 'PATCH', DOCS + '/users/' + who.uid, { fields: encodeFields(Object.assign(userDoc(who), { email: email })) });
        return who;
      };
      const readingWho = await talker(readingEmail, { name: 'Rhea Reading', age: 30, gender: 'woman' });
      const writingWho = await talker(writingEmail, { name: 'Sami Writing', age: 32, gender: 'man' });
      await likeFrom(readingWho.uid, writingWho.uid);
      await likeFrom(writingWho.uid, readingWho.uid);
      const talkPair = [readingWho.uid, writingWho.uid].sort().join('_');
      const FIRST_WORDS = 'Hello from Sami.';
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + talkPair, { fields: encodeFields({
        id: talkPair, users: [readingWho.uid, writingWho.uid].sort(), createdAt: '2026-08-02T00:00:00.000Z',
        lastMessage: FIRST_WORDS, lastMessageAt: '2026-08-02T00:00:01.000Z', unread: { [readingWho.uid]: 0, [writingWho.uid]: 0 }
      }) });
      await emulator(FIRESTORE, 'PATCH', DOCS + '/matches/' + talkPair + '/messages/w0', { fields: encodeFields({
        id: 'w0', from: writingWho.uid, text: FIRST_WORDS, createdAt: '2026-08-02T00:00:01.000Z'
      }) });
      const written = writesMade();
      const readingServer = await h.startServer(undefined, {
        proxy: {
          '/v1/': FIRESTORE.port,
          '/google.firestore.': FIRESTORE.port,
          '/identitytoolkit.googleapis.com/': AUTH.port,
          '/securetoken.googleapis.com/': AUTH.port,
          '/www.googleapis.com/': AUTH.port
        },
        watch: written.watch
      });
      const reading = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      const writing = await h.openSession(ctx.session.context.browser(), ctx.viewport,
        { firebase: module.exports.session.firebase, serviceWorkers: 'block' });
      try {
        const rp = reading.page;
        const wp = writing.page;
        // The reader's list on a string, as in the section above:
        // `__e2eStopList()` stops it as a lost connection does.
        await rp.addInitScript(function () {
          const wrap = function () {
            const store = window.ZC && window.ZC.store;
            if (!store || store.__e2eStoppable) return;
            store.__e2eStoppable = true;
            const listen = store.listenMatchViews;
            store.listenMatchViews = function (uid, onViews, onError) {
              const stop = listen.call(store, uid, onViews, onError);
              window.__e2eStopList = function () {
                stop();
                onError(new Error('Missing or insufficient permissions.'));
              };
              return stop;
            };
          };
          // Once auth.js has run, before app.js or the page's own script can
          // have asked for the list, as in the section above.
          document.addEventListener('load', function shared(event) {
            if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
            document.removeEventListener('load', shared, true);
            wrap();
          }, true);
          document.addEventListener('DOMContentLoaded', wrap);
          window.setTimeout(wrap, 0);
          window.setTimeout(wrap, 50);
        });
        // Both signed in through the form, which goes on to the conversation.
        for (const [session, origin, email] of [[reading, readingServer.origin, readingEmail], [writing, base, writingEmail]]) {
          await session.page.goto(origin + '/auth.html?next=' + encodeURIComponent('/matches.html?m=' + talkPair),
            { waitUntil: 'domcontentloaded' });
          await h.formReady(session.page, '#auth-form');
          await session.page.fill('#input-email', email);
          await session.page.fill('#input-password', password);
          await session.page.click('#submit-btn');
          await session.page.waitForURL(h.pageUrl('matches'));
          await session.page.waitForFunction(function (words) {
            return ((document.getElementById('chat-log') || {}).textContent || '').indexOf(words) !== -1;
          }, FIRST_WORDS, { timeout: 20000 });
        }
        // Until the reader has sent nothing for a second, at most ten.
        const quietHere = async function () {
          let last = -1;
          for (let still = 0, waited = 0; still < 4 && waited < 10000; waited += 250) {
            const now = written.mark();
            still = now === last ? still + 1 : 0;
            last = now;
            await rp.waitForTimeout(250);
          }
        };
        // The next message, typed into the other person's composer and sent,
        // once their last send has finished: the composer takes no send while
        // one is out, and a message stored already can still be waiting for
        // the server's answer there.
        let typed = 0;
        const typeOne = async function () {
          typed += 1;
          const text = 'Message ' + typed + ' from Sami.';
          await wp.waitForFunction(function () {
            return !document.getElementById('chat-send').hasAttribute('aria-busy');
          });
          await wp.fill('#chat-input', text);
          await wp.press('#chat-input', 'Enter');
          return text;
        };
        const shownHere = function (text) {
          return rp.waitForFunction(function (want) {
            return ((document.getElementById('chat-log') || {}).textContent || '').indexOf(want) !== -1;
          }, text, { timeout: 15000 }).then(function () { return true; }, function () { return false; });
        };
        // Stored as the conversation's latest with the reader's count at
        // `owed`: the send has finished, and so has any clear owed for it.
        const storedWith = async function (text, owed) {
          const row = await awaitDoc('matches/' + talkPair, function (doc) {
            return doc.lastMessage === text && !!doc.unread && doc.unread[readingWho.uid] === owed;
          });
          return !!row && row.lastMessage === text && !!row.unread && row.unread[readingWho.uid] === owed;
        };
        // The reader's clears of their own count, and how many writes else.
        const clearsIn = function (writes) {
          return writes.filter(function (write) {
            return write.path === 'matches/' + talkPair && write.mask.join() === 'unread.' + readingWho.uid;
          }).length;
        };
        const saidOf = function (writes) {
          const others = writes.length - clearsIn(writes);
          return clearsIn(writes) + (others ? ' and ' + others + ' else' : '');
        };
        // One message read in front, and what the reader wrote for it.
        const readInFront = async function () {
          const mark = written.mark();
          const text = await typeOne();
          const shown = await shownHere(text);
          const stored = await storedWith(text, 0);
          await quietHere();
          const writes = written.since(mark);
          return {
            ok: shown && stored && clearsIn(writes) === 1 && writes.length === 1,
            said: saidOf(writes) + (shown ? '' : ', not shown') + (stored ? '' : ', the count not cleared')
          };
        };
        const talkErrors = function () {
          const both = reading.errors.concat(writing.errors);
          return both.length ? '; ' + both.slice(0, 2).join(' | ') : '';
        };
        const noErrors = function () { return reading.errors.length === 0 && writing.errors.length === 0; };
        // The reader's tab hidden, as a browser reports a tab nobody is
        // looking at, or in front again.
        const inFront = function (shown) {
          return rp.evaluate(function (visible) {
            if (visible) {
              delete document.visibilityState;
              delete document.hidden;
            } else {
              Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return 'hidden'; } });
              Object.defineProperty(document, 'hidden', { configurable: true, get: function () { return true; } });
            }
            document.dispatchEvent(new Event('visibilitychange'));
          }, shown);
        };
        await quietHere();

        const fronted = [];
        for (let n = 0; n < 3; n += 1) fronted.push(await readInFront());
        t.check('each message read in a conversation open in front costs its reader one write, the clear of their own unread count, not two',
          fronted.every(function (one) { return one.ok; }) && noErrors(),
          'writes for each of 3: ' + fronted.map(function (one) { return one.said; }).join('; ') + talkErrors());

        // Hidden while two messages come, then in front again.
        await inFront(false);
        const hiddenMark = written.mark();
        const hiddenSeen = [];
        for (let owed = 1; owed <= 2; owed += 1) {
          const text = await typeOne();
          const shown = await shownHere(text);
          hiddenSeen.push((shown ? '' : 'not shown, ') + ((await storedWith(text, owed)) ? 'counted' : 'not counted'));
        }
        const hiddenCounted = hiddenSeen.every(function (seen) { return seen === 'counted'; });
        await quietHere();
        const whileHidden = written.since(hiddenMark);
        const returnMark = written.mark();
        await inFront(true);
        const returned = await awaitDoc('matches/' + talkPair, function (doc) {
          return !!doc.unread && doc.unread[readingWho.uid] === 0;
        });
        await quietHere();
        const onReturn = written.since(returnMark);
        const afterReturn = await readInFront();
        t.check('and a tab hidden while two messages come pays nothing for them, one write when it is in front again, and one for the next message read there',
          hiddenCounted && whileHidden.length === 0 && !!returned && returned.unread[readingWho.uid] === 0 &&
            clearsIn(onReturn) === 1 && onReturn.length === 1 && afterReturn.ok && noErrors(),
          'while hidden ' + saidOf(whileHidden) + (hiddenCounted ? '' : ' (' + hiddenSeen.join('; ') + ')') +
            ', on return ' + saidOf(onReturn) + ', next ' + afterReturn.said + talkErrors());

        // The connection gone while one comes, then back: the SDK's own switch.
        await rp.evaluate(function () { return window.ZC.firebase.db.disableNetwork(); });
        const awayMark = written.mark();
        const awayText = await typeOne();
        const awayCounted = await storedWith(awayText, 1);
        await rp.evaluate(function () { return window.ZC.firebase.db.enableNetwork(); });
        const awayShown = await shownHere(awayText);
        const awayCleared = await storedWith(awayText, 0);
        await quietHere();
        const away = written.since(awayMark);
        t.check('and a message that comes while the reader\'s connection is gone costs one write once it is back, the clear for the count the list brings',
          awayCounted && awayShown && awayCleared && clearsIn(away) === 1 && away.length === 1 && noErrors(),
          'writes ' + saidOf(away) + (awayCounted ? '' : ', not counted while away') + (awayShown ? '' : ', not shown') +
            (awayCleared ? '' : ', the count not cleared') + talkErrors());

        // The list's stream stopped, then opened again by coming back to the
        // tab (onVisible). The count is raised after the message lands, and
        // the clear forced as it lands can come before it, so the count
        // stored once the message has landed is not asked; once the list is
        // open again it must be 0.
        reading.expectConsoleError(/conversation list stopped/);
        await rp.evaluate(function () { window.__e2eStopList(); });
        const stoppedMark = written.mark();
        const stoppedText = await typeOne();
        const stoppedShown = await shownHere(stoppedText);
        const stoppedRow = await awaitDoc('matches/' + talkPair, function (doc) { return doc.lastMessage === stoppedText; });
        await quietHere();
        reading.expectConsoleError(null);
        const whileStopped = written.since(stoppedMark);
        const reopenMark = written.mark();
        await inFront(false);
        await inFront(true);
        const reopened = await storedWith(stoppedText, 0);
        await quietHere();
        const onReopen = written.since(reopenMark);
        const afterReopen = await readInFront();
        t.check('and with the list\'s stream stopped, a message read in front still gets its clear, forced as it lands; the list opened again clears what that missed, and the next message read there costs one write',
          stoppedShown && !!stoppedRow && stoppedRow.lastMessage === stoppedText && clearsIn(whileStopped) === 1 &&
            whileStopped.length === 1 && reopened && clearsIn(onReopen) === onReopen.length && onReopen.length <= 1 &&
            afterReopen.ok && noErrors(),
          'while stopped ' + saidOf(whileStopped) + (stoppedShown ? '' : ', not shown') + ', on reopening ' + saidOf(onReopen) +
            (reopened ? '' : ', the count not cleared') + ', next ' + afterReopen.said + talkErrors());
      } finally {
        await reading.context.close();
        await writing.context.close();
        await readingServer.stop();
      }

      /**
       * Sign in through auth.html as an account made in the Auth emulator.
       * @param {string} address its email; the password is the spec's own
       * @returns {Promise<void>}
       */
      async function signInThroughForm(address) {
        await page.goto(base + '/auth.html', { waitUntil: 'domcontentloaded' });
        await h.formReady(page, '#auth-form');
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
