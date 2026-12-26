/* ==========================================================================
   Zero Cost AI Dating — authentication
   One surface (ZC.auth) over two interchangeable backends:

     • firebase — Firebase Authentication (email/password + Google popup)
     • demo     — a localStorage account store so the app works with zero
                  setup. See the note above hashPassword(): demo credentials
                  are a convenience, not real security.

   Either way the result is the same: ZC.auth.current holds the account,
   ZC.auth.doc holds the UserDoc from ZC.store, and the require* guards keep
   pages honest about who may see them.

   This file also drives auth.html itself — section 12 only runs on a document
   that carries [data-auth-page], so every other page pays nothing for it.
   Exposes: ZC.auth.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;

  // Tolerate a duplicated <script> tag (auth.html loads this file as both the
  // shared library and its page script).
  if (ZC.auth && ZC.auth.ready) {
    return;
  }

  const util = ZC.util || {};
  const ui = ZC.ui || {};

  /* ------------------------------------------------------------------------
     1. Constants
     ------------------------------------------------------------------------ */

  /** Demo credentials sit beside the rest of the demo database. */
  const CREDENTIALS_KEY = 'zc.demo.credentials';
  const SESSION_KEY = (ZC.store && ZC.store.KEYS && ZC.store.KEYS.session) || 'zc.demo.session';

  /** The bundled "you" profile that the demo button signs into. */
  const DEMO_UID = 'demo-you';
  const DEMO_EMAIL = 'you@example.com';
  const DEMO_NAME = 'You';

  const PASSWORD_MIN = 8;
  const NAME_MIN = 2;
  const NAME_MAX = 40;

  // Deliberately loose: the only authority on a valid address is the mail server.
  // The last label may be any letters, or punycode: a browser hands over
  // `ivan@почта.рф` as `ivan@xn--80a1acny.xn--p1ai`, whose TLD has digits and
  // hyphens, and an ASCII-letters-only TLD turned every internationalised
  // domain away with "That does not look like an email address" — an address
  // Firebase Auth accepts, measured against the emulator.
  //
  // Letters, each with whatever combining marks it carries: the vowel signs
  // and viramas of Devanagari, Tamil or Sinhala are marks, not letters, so
  // "any letters" alone turned `raj@example.भारत` away whenever it arrived
  // as written rather than punycoded by Chromium's email field — filled in by
  // a password manager, say. The Auth emulator creates accounts for these
  // addresses as written, too.
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.(?:(?:\p{L}\p{M}*){2,}|xn--[A-Za-z0-9-]+)$/u;

  // If Firebase never reports an auth state (blocked network, dead SDK) the app
  // must still become usable rather than hang on ZC.auth.ready forever.
  const READY_TIMEOUT_MS = 8000;

  /** Firebase mode needs both a real config and a live auth handle. */
  const MODE = (ZC.config && ZC.config.mode === 'firebase' && ZC.firebase && ZC.firebase.auth)
    ? 'firebase'
    : 'demo';

  /** Where Settings saves a Firebase config, mirroring firebase-config.js. */
  const OVERRIDE_KEY = (ZC.config && ZC.config.overrideKey) || 'zc.firebaseConfig';

  /* ------------------------------------------------------------------------
     2. Guarded storage
     ------------------------------------------------------------------------ */

  /**
   * Read and parse a JSON value from localStorage.
   * @param {string} key storage key
   * @param {*} fallback value returned when the key is missing or corrupt
   * @returns {*} the parsed value or the fallback
   */
  function readJson(key, fallback) {
    let raw;
    try {
      raw = window.localStorage.getItem(key);
    } catch (err) {
      return fallback;
    }
    if (raw === null || raw === undefined) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (err) {
      console.warn('[zc.auth] Ignoring corrupt value at ' + key + '.');
      return fallback;
    }
  }

  /**
   * Write a JSON value to localStorage.
   * @param {string} key storage key
   * @param {*} value anything JSON-serialisable
   * @returns {boolean} true when the write succeeded
   */
  function writeJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      console.warn('[zc.auth] Could not write ' + key + ' (storage full or blocked).', err);
      return false;
    }
  }

  /**
   * Delete a key, ignoring storage failures.
   * @param {string} key storage key
   * @returns {void}
   */
  function removeKey(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (err) {
      // Nothing to do: a session we cannot clear is still cleared in memory.
    }
  }

  /* ------------------------------------------------------------------------
     3. Human error messages
     ------------------------------------------------------------------------ */

  /** Firebase codes never reach the screen; these sentences do. */
  const ERROR_TEXT = {
    'auth/email-already-in-use': 'That email already has an account. Try signing in instead.',
    'auth/invalid-email': 'That email address does not look right.',
    'auth/invalid-credential': 'That email and password do not match an account.',
    'auth/wrong-password': 'That email and password do not match an account.',
    'auth/user-not-found': 'That email and password do not match an account.',
    'auth/weak-password': 'Please pick a password with at least ' + PASSWORD_MIN + ' characters.',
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
    // The two below are the config's fault, not the person's: no email and
    // password gets past either, and both used to read "Something went wrong".
    // Settings can check that a pasted config has its keys, not that they are
    // right. The first is keyed by its start; see API_KEY_NOT_VALID. The second
    // is the SDK's lowercased, hyphenated form of Google's
    // CONFIGURATION_NOT_FOUND, its answer for a project with no Authentication
    // set up.
    'auth/api-key-not-valid': 'Firebase refused the apiKey in this app’s Firebase config, so no one can sign in until the config is corrected.',
    'auth/configuration-not-found': 'Authentication is not set up for the Firebase project in this app’s config, so no one can sign in to it yet.'
  };

  // Google answers a key it does not know with "API key not valid. Please pass
  // a valid API key.", and the SDK, which has no code of its own for that,
  // makes one out of the sentence: auth/api-key-not-valid.-please-pass-a-valid-api-key.
  // Matched on its start, so a change to the rest of Google's wording cannot
  // unmap it.
  const API_KEY_NOT_VALID = 'auth/api-key-not-valid';

  const GENERIC_ERROR = 'Something went wrong. Please try again.';

  /* What the sign-in page says, once, in its status line, of why the page
     that sent the person there found the account gone, by the word that page
     put in ?ended= (leaveIfGone). A page whose session has ended is on its
     way to the sign-in page, and a sentence it writes as it goes is on screen
     only until that page comes up: 13 to 19 ms, measured, for the first two
     below when Settings wrote them itself (see leaveIfGone). Words travel in
     the address, not sentences, so a link can bring up only one of these.
     Settings gives the third in place of the first for an account whose
     deletion this browser began and has not seen finish, which may already
     have removed some of its data (onDeleteAccount in settings.js). */
  const ENDED_TEXT = {
    'deletion-disabled': 'This account has been disabled, so nothing was deleted.',
    'deletion-gone': 'This account no longer exists.',
    'deletion-disabled-unfinished': 'This account has been disabled, so nothing more was deleted. ' +
      'The deletion that did not finish may already have removed some of your data.'
  };

  /**
   * The sentence for an ?ended= word, or '' for any other value: a word not
   * listed, or one every object answers for itself, such as "constructor".
   * @param {*} word the ?ended= value
   * @returns {string}
   */
  function endedText(word) {
    const key = String(word || '');
    return Object.prototype.hasOwnProperty.call(ENDED_TEXT, key) ? ENDED_TEXT[key] : '';
  }

  /**
   * Turn any thrown value into a sentence a person can act on.
   * @param {*} err an Error, a Firebase error or a string
   * @returns {string} friendly message
   */
  function humanError(err) {
    if (typeof err === 'string' && err) return err;
    if (!err) return GENERIC_ERROR;
    const code = typeof err.code === 'string' ? err.code : '';
    if (ERROR_TEXT[code]) return ERROR_TEXT[code];
    if (code.indexOf(API_KEY_NOT_VALID) === 0) return ERROR_TEXT[API_KEY_NOT_VALID];
    console.warn('[zc.auth] Unmapped auth failure.', err);
    if (!code && typeof err.message === 'string' && err.message && err.message.indexOf('auth/') === -1) {
      return err.message;
    }
    return GENERIC_ERROR;
  }

  /**
   * Build an error carrying a Firebase-style code so both backends report the
   * same things through humanError().
   * @param {string} code e.g. 'auth/invalid-credential'
   * @param {string} [message] optional developer-facing text
   * @returns {Error}
   */
  function authError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
  }

  /* ------------------------------------------------------------------------
     4. The demo credential vault

     DEMO ONLY — THIS IS NOT REAL SECURITY.
     Demo accounts never leave the browser. Passwords are stored as
     SHA-256(salt + password) with a fresh 16-byte salt per account, which
     keeps plain text out of localStorage and nothing more: there is no
     server, no rate limiting, no iteration count, and anyone with access to
     the device can read or replace the entire store. Use the Firebase backend
     (Settings → connect your own project) for accounts that matter.
     ------------------------------------------------------------------------ */

  /**
   * Hex-encode bytes.
   * @param {Uint8Array} bytes input
   * @returns {string} lowercase hex
   */
  function toHex(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) {
      out += ('0' + bytes[i].toString(16)).slice(-2);
    }
    return out;
  }

  /**
   * A random per-account salt.
   * @returns {string} 32 hex characters
   */
  function randomSalt() {
    const bytes = new Uint8Array(16);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    return toHex(bytes);
  }

  /**
   * Hash a demo password. Uses crypto.subtle where it exists and falls back to
   * ZC.util.hashString on non-secure origins (file://, plain http), where
   * crypto.subtle is simply absent.
   * @param {string} salt per-account salt
   * @param {string} password plain-text password
   * @returns {Promise<string>} the stored hash
   */
  async function hashPassword(salt, password) {
    const material = String(salt) + String(password);
    const subtle = window.crypto && window.crypto.subtle;
    if (subtle && typeof window.TextEncoder === 'function') {
      try {
        const digest = await subtle.digest('SHA-256', new window.TextEncoder().encode(material));
        return toHex(new Uint8Array(digest));
      } catch (err) {
        console.warn('[zc.auth] crypto.subtle refused; falling back to a weak hash.', err);
      }
    }
    const weak = typeof util.hashString === 'function' ? util.hashString(material) : material.length;
    return 'weak-' + Number(weak).toString(16);
  }

  /**
   * The credential map, keyed by lowercased email.
   * @returns {Object} { [emailLower]: { uid, salt, hash } }
   */
  function readCredentials() {
    const map = readJson(CREDENTIALS_KEY, {});
    return (map && typeof map === 'object' && !Array.isArray(map)) ? map : {};
  }

  /**
   * Persist the credential map.
   * @param {Object} map credential records
   * @returns {boolean} true when stored
   */
  function writeCredentials(map) {
    return writeJson(CREDENTIALS_KEY, map);
  }

  /**
   * Normalise an email for both lookup and storage.
   * @param {string} email raw input
   * @returns {string} trimmed, lowercased email
   */
  function normalizeEmail(email) {
    return String(email === null || email === undefined ? '' : email).trim().toLowerCase();
  }

  /**
   * How long a display name is where NAME_MIN counts it: what of it can be
   * seen (ZC.util.visibleText), as Settings and the profile editor count it.
   * Counted as typed, a name of U+2069 and U+202E made an account in the
   * sign-up form, at 390x844 and at 1280x800, and was stored empty, as the
   * store keeps a name without its direction controls; two U+200F made one
   * with a name drawn as nothing. NAME_MAX counts what is typed, as the
   * box's maxlength does.
   * @param {string} name the name, trimmed
   * @returns {number}
   */
  function shownLength(name) {
    return (typeof util.visibleText === 'function' ? util.visibleText(name) : String(name || '').trim()).length;
  }

  /* ------------------------------------------------------------------------
     5. Shared state
     ------------------------------------------------------------------------ */

  let listeners = [];
  let settled = false;
  let markReady = null;

  /* Refreshes in the order they were asked for. Each takes the next number
     as it starts its read, and it publishes only if no refresh asked for
     after it has published already: `refreshFloor` is the number of the last
     one that did. A sign-out, or another account's sign-in, raises it past
     every refresh still out, whose reads were of the session that ended. */
  let refreshesAsked = 0;
  let refreshFloor = 0;

  /** Resolves with the UserDoc (or null) once the first auth state settles. */
  const ready = new Promise(function (resolve) { markReady = resolve; });

  /**
   * Resolve ZC.auth.ready exactly once.
   * @returns {void}
   */
  function settle() {
    if (settled) return;
    settled = true;
    markReady(api.doc);
  }

  /**
   * Tell every onChange subscriber about the current doc.
   * @returns {void}
   */
  function emit() {
    listeners.slice().forEach(function (cb) {
      try {
        cb(api.doc);
      } catch (err) {
        console.error('[zc.auth] An onChange listener threw.', err);
      }
    });
  }

  /* A guarded page, and the account it was guarded for. requireAuth records
     the uid it handed the page; when the session under the page changes from
     somewhere else — signed out, or signed in as someone else, in another tab
     — the page leaves for the sign-in page rather than carry on as an account
     that is no longer here. It used to carry on: after a sign-out in another
     tab, an open conversation stayed on screen with its composer live, and a
     message sent from it was stored as the account that had just signed out.

     A session this page ends on purpose (its own sign-out, deleting the
     account) is marked first, because that code already knows where it is
     going next. The mark lasts until the sign-out or deletion that set it
     fails, or until the back-forward cache hands the page back, if it ever
     does (see the `pageshow` listener in section 11): by then that code has
     gone where it was going.

     The guard also waits while leaveIfGone asks Firebase about the account,
     and that wait is kept apart from the mark, so that a sign-out this page
     makes meanwhile keeps its own (see leaveIfGone). */
  let guardedUid = null;
  let endingHere = false;
  let askingHere = false;

  /* A guest page (the sign-in page), and where it sends a visitor who is
     signed in. requireGuest decides that once, as the page loads. Somebody
     who signed in after that, in another tab or while the back-forward cache
     held the page, was left on the sign-in form, in the first case under a
     nav that already showed the account. requireGuest records where it would
     have sent them, and the same session changes that move a guarded page on
     send a guest page there as soon as anyone is signed in.

     A sign-in this page makes itself is marked first, as its own sign-out is,
     because the form knows where that one goes (onboarding, for a new account)
     and Firebase reports it to onAuthStateChanged before the call that made it
     has returned. Measured against the Auth emulator, a sign-up's was reported
     first on three runs out of three, and without the mark the new account was
     sent on to the page's ?next= instead of onboarding on all three. The mark
     lasts until that sign-in fails; one that succeeds is followed by the form
     leaving the page. While it lasts it also holds back a sign-in made in
     another tab, and a page whose own sign-in then failed stayed on its form
     under a nav showing that account. A failure takes the mark off and
     follows that sign-in (ownSignInFailed). */
  let guestNext = null;
  let startingHere = false;
  // The account Firebase signed in for this page's own sign-in, which it does
  // before adopt() has read a profile for it; cleared as each attempt starts.
  // ownSignInFailed() does not take that one for a sign-in made elsewhere.
  let startedUid = null;
  // Set once a guest page has left for guestNext. Nothing on it will use the
  // account from then on, and the page it goes to adopts the account for
  // itself, so its callers here do not.
  let guestLeft = false;

  /**
   * Leave a guarded page whose account is no longer the signed-in one, or a
   * guest page once somebody other than the page itself has signed in.
   * @param {string|null} [nextUid] the account taking over, when it is known
   *   before its profile has loaded; by default, the one already published
   * @returns {void}
   */
  function followSessionChange(nextUid) {
    if (guestNext) {
      const signedIn = nextUid !== undefined ? nextUid : (api.current ? api.current.uid : null);
      if (!signedIn || startingHere) return;
      const target = guestNext;
      guestNext = null;
      guestLeft = true;
      leaveTo(target);
      return;
    }
    if (!guardedUid || endingHere || askingHere) return;
    const uid = nextUid !== undefined ? nextUid : (api.current ? api.current.uid : null);
    if (uid === guardedUid) return;
    guardedUid = null;
    leaveTo(withNext('auth.html'));
  }

  /**
   * Take the mark off a sign-in this page made itself, which has failed, and
   * follow a sign-in made elsewhere while it was out. The mark held that one
   * back, and once it has been taken up nothing else looks at the session
   * again.
   *
   * Except an account the attempt itself signed in. Firebase signs the
   * account in before adopt() has read a profile for it, so an attempt that
   * fails after that point leaves its own account signed in (a sign-up's,
   * half made), and following it would carry the page on over the form's
   * error. No failure reaches that today: adopt() answers a store it cannot
   * reach with an in-memory stand-in, so only a failure tests/auth.test.js
   * injects gets this far. It is kept so that one added later cannot carry
   * the page on over the form's error.
   * @returns {void}
   */
  function ownSignInFailed() {
    startingHere = false;
    if (api.current && api.current.uid === startedUid) return;
    followSessionChange();
  }

  /**
   * Publish a signed-in account.
   * @param {{uid:string, email:string, displayName:string}} account identity
   * @param {Object|null} doc the UserDoc
   * @returns {Object|null} the doc, for chaining
   */
  function setSignedIn(account, doc) {
    // Another account's session: every refresh still out read the one before
    // it. From one account straight to another and back, a read of the first
    // session passed the account check again and was published over the copy
    // the sign-in back had read. The same account adopted again (the sign-up's
    // second adoption, a re-read replacing an unread stand-in) leaves the
    // floor alone, so a refresh asked for meanwhile can still publish.
    if (!api.current || api.current.uid !== account.uid) refreshFloor = refreshesAsked;
    api.current = {
      uid: account.uid,
      email: account.email || '',
      displayName: account.displayName || (doc && doc.displayName) || ''
    };
    api.doc = doc || null;
    emit();
    return api.doc;
  }

  /**
   * Publish "nobody is signed in".
   * @returns {null}
   */
  function setSignedOut() {
    api.current = null;
    api.doc = null;
    refreshFloor = refreshesAsked;
    emit();
    return null;
  }

  /* ------------------------------------------------------------------------
     6. User documents
     ------------------------------------------------------------------------ */

  /**
   * An in-memory stand-in used only when the store is unreachable, so a
   * storage failure degrades the app instead of locking everyone out.
   * @param {string} uid account id
   * @param {Object} seed { email, displayName }
   * @returns {Object} a UserDoc-shaped object
   */
  function fallbackDoc(uid, seed) {
    let base = {};
    if (ZC.store && ZC.store.DEFAULT_USER) {
      try {
        base = JSON.parse(JSON.stringify(ZC.store.DEFAULT_USER));
      } catch (err) {
        base = {};
      }
    }
    const stamp = new Date().toISOString();
    base.uid = uid;
    base.email = (seed && seed.email) || '';
    base.displayName = (seed && seed.displayName) || '';
    base.createdAt = stamp;
    base.updatedAt = stamp;
    base.lastActiveAt = stamp;
    return base;
  }

  /* The stand-ins published because the account's document could not be read
     at all. A stand-in for a document the store said does not exist tells
     the truth: that account has no profile yet. One for a read that failed
     knows nothing about the stored profile, and its profileComplete false is
     not an answer. A finished account opening a page with no connection was
     sent to onboarding on the strength of it, and stayed there after the
     connection came back. Kept beside the stand-ins rather than written on
     them, so a stand-in is shaped exactly like the UserDoc it stands in for. */
  const unread = new WeakSet();

  /* What Firebase answers a reload of the signed-in user with when the account
     itself is gone: deleted, or disabled, from another device. Measured with
     the SDK the pages load (10.12.2) against the Auth emulator, a reload of
     an account deleted elsewhere rejects with auth/user-token-expired, and of
     one disabled there with auth/user-disabled, and either way the SDK leaves
     the session as it was (see accountState). */
  const ACCOUNT_GONE = ['auth/user-token-expired', 'auth/user-not-found', 'auth/user-disabled'];
  const GONE = 'zc/account-gone';

  /**
   * What Firebase says of the signed-in account `uid`, asked before a missing
   * profile would be created for it: 'live', 'gone' (and then the session is
   * ended here too), or 'unknown' when Firebase could not say. It costs one
   * Auth call (no Firestore read) on an account's first sign-in, one more for
   * the save that finishes its profile (two when another write to the
   * profile lands while that save asks, and the SDK runs it again), and
   * nothing after, unless a save or a swipe finds the profile missing (below).
   *
   * A device can still hold a session for an account deleted on another one:
   * its ID token stays good for up to an hour, and the rules let it write its
   * own users/{uid}. Such a device found the profile missing and created it
   * again, with discovery/{uid}, for a uid nobody can sign in as any more. It
   * did so whenever it read the profile afresh: on a page load, or on coming
   * back online in place of a profile it could not read offline (readAgain).
   * A page already open did so on its next save, so the store asks too,
   * through the public accountState, before updateUser builds a missing
   * users/{uid} or finishes the profile in one that is there, and before
   * recordSwipe writes a swipe after a read that found it missing
   * (confirmAccount in data-store.js).
   * @param {string} uid the account whose profile is missing
   * @returns {Promise<'live'|'gone'|'unknown'>}
   */
  async function accountState(uid) {
    const auth = MODE === 'firebase' ? fbAuth() : null;
    const user = auth && auth.currentUser;
    // Nothing to ask in demo mode. Nor of a session that is not this account's
    // any more, and the rules judge that create: only the signed-in account
    // may create its own users/{uid}.
    if (!user || user.uid !== uid || typeof user.reload !== 'function') return 'live';
    try {
      await user.reload();
      return 'live';
    } catch (err) {
      // Not an answer about the account, such as the Auth service out of
      // reach. A deleted account's stale session is exactly what would be
      // written back on such a failure, so nothing is created on it.
      if (ACCOUNT_GONE.indexOf(err && err.code) === -1) return 'unknown';
      // The SDK the pages load does not sign the session out. Measured with
      // it (10.12.2) against the Auth emulator: after a reload refused
      // auth/user-token-expired for an account deleted elsewhere, or
      // auth/user-disabled for one disabled there, currentUser was still set
      // right after and 300 ms later, and onAuthStateChanged reported no
      // change, only the account it started with. Its source has that
      // sign-out, for those two codes and only while that account is still
      // the one signed in, but it returns the reload's promise from inside
      // its try without awaiting it, so the rejection never reaches its
      // catch. So the session is signed out here, on the same condition: the
      // Auth instance is shared, and another tab may have signed somebody
      // else in while the reload was out.
      if (auth.currentUser && auth.currentUser.uid === uid) {
        try { await auth.signOut(); } catch (signOutErr) { /* the session is ending either way */ }
      }
      return 'gone';
    }
  }

  /**
   * Ask what Firebase says of the signed-in account `uid` (accountState), and
   * when it has gone, take the page to the sign-in page, which says why by
   * `word` (ENDED_TEXT), where the person can read it.
   *
   * A "gone" answer ends the session, and the session's end is what sends a
   * guarded page to the sign-in page (followSessionChange), so a sentence the
   * page wrote on hearing the answer was written on a page already leaving.
   * Measured against the emulators at 390x844, with a deletion prompt in
   * Settings answered with the right password for an account disabled while
   * it was open: the page began to leave 284 ms after Continue, the sentence
   * came 2 ms later, and it was on screen for 13 ms, one frame, before the
   * page went; at 1280x800 for 19 ms, and for 18 ms with no frame drawn for an
   * account deleted elsewhere. With the sign-in page's load 1,300 ms slower it
   * stayed 1,310 ms: exactly as long as that page took to come up, and that
   * page said nothing. So the guard is held back while Firebase is asked
   * (`askingHere`), and the page leaves once it knows what the sign-in page
   * is to say. An account that is still there, or that Firebase could not
   * answer for, lets the guard go again, and a change made in another tab
   * while it was held is followed then: nothing else looks at the session
   * again.
   *
   * The hold is not the mark a sign-out made here sets. It used to be: the
   * mark was set as the question went out and put back as it had been found
   * once Firebase answered, which wiped out the mark of the page's own Sign
   * out pressed meanwhile. Measured against the emulators at 390x844, with a
   * Google account's popup refused auth/user-mismatch (another account
   * chosen in it), accounts:lookup held at the network, the landing page's
   * load 1,500 ms slower and Sign out pressed while the lookup was held, let
   * through 400 ms later: Sign out began to leave at 2,643 ms, and at
   * 3,044 ms the guard took the page's own sign-out for one made in another
   * tab and left again, for the sign-in page instead of the landing page.
   * A sign-out made here while Firebase is asked keeps its way out whatever
   * the answer, an account found gone included: the code that made it
   * already knows where it is going.
   * @param {string} uid the signed-in account
   * @param {string} word a key of ENDED_TEXT; any other leaves saying nothing
   * @returns {Promise<'live'|'gone'|'unknown'>} what accountState answered
   */
  async function leaveIfGone(uid, word) {
    askingHere = true;
    let answer;
    try {
      answer = await accountState(uid);
    } finally {
      askingHere = false;
    }
    if (answer !== 'gone' || endingHere) {
      followSessionChange();
      return answer;
    }
    guardedUid = null;
    leaveTo(withNext(endedText(word) ? 'auth.html?ended=' + encodeURIComponent(word) : 'auth.html'));
    return answer;
  }

  /**
   * Load the UserDoc for an account, creating it on first sign-in and keeping
   * its identity fields in step with the auth record. An account Firebase says
   * is gone gets no document: that rejects with code 'zc/account-gone' rather
   * than falling back to a stand-in, and the session is ended; one Firebase
   * cannot answer for gets an unread stand-in and no document (accountState).
   * @param {string} uid account id
   * @param {Object} [seed] { email, displayName } to write on create
   * @returns {Promise<Object>} the UserDoc
   */
  async function loadOrCreateDoc(uid, seed) {
    const fields = seed || {};
    let read = false;
    try {
      const existing = await ZC.store.getUser(uid);
      read = true;
      if (!existing) {
        const account = await accountState(uid);
        if (account === 'gone') {
          const gone = new Error('This account no longer exists.');
          gone.code = GONE;
          throw gone;
        }
        if (account === 'unknown') {
          // Neither a profile nor an answer about the account: what a read
          // that failed would publish, so the guard waits offline, or shows
          // its error with a Retry online, rather than creating on a guess.
          console.warn('[zc.auth] Firebase could not say whether this account still exists; its profile is not created on a guess.');
          const standIn = fallbackDoc(uid, fields);
          unread.add(standIn);
          return standIn;
        }
        return await ZC.store.createUser(uid, {
          email: fields.email || '',
          displayName: fields.displayName || ''
        });
      }
      const patch = {};
      if (fields.email && existing.email !== fields.email) patch.email = fields.email;
      if (fields.displayName && !existing.displayName) patch.displayName = fields.displayName;
      if (!Object.keys(patch).length) return existing;
      try {
        return await ZC.store.updateUser(uid, patch);
      } catch (err) {
        // The document was read; only the correction failed. Falling through
        // to the in-memory stand-in below swapped a finished profile for a
        // blank one with profileComplete false, so every guarded page sent the
        // account back through onboarding while its stored profile was
        // complete. The next page load asks again.
        console.warn('[zc.auth] Could not correct the profile\'s email or name; using it as stored.', err);
        return existing;
      }
    } catch (err) {
      if (err && err.code === GONE) throw err;
      console.warn('[zc.auth] Could not reach the profile store; using an in-memory copy.', err);
      const standIn = fallbackDoc(uid, fields);
      if (!read) unread.add(standIn);
      return standIn;
    }
  }

  // One adoption at a time per account. Signing up adopts the same uid twice:
  // onAuthStateChanged fires the moment the account exists and adopts with no
  // seed, while firebaseSignUp adopts with the name the person typed. Run
  // concurrently they are two writers on one document with last-write-wins,
  // and the one that wins is the wrong one — onAuthStateChanged reads
  // user.displayName before updateProfile has landed, so it creates the
  // document with an empty name and that empty name overwrites the real one.
  // Measured against the emulator before this chain existed: the name the user
  // typed was missing from users/{uid} on three runs out of three.
  //
  // Chaining also removes the reason the second adopt ever took the update
  // branch on a document the server did not have yet: it now sees the first
  // adoption's write, not a half-written cache.
  const adopting = Object.create(null);

  /**
   * Adopt an account, queued behind any adoption already running for the same
   * uid. The queue is per-uid and self-clearing.
   * @param {{uid:string, email?:string, displayName?:string}} account identity
   * @param {Object} [seed] fields to write when the doc is new
   * @param {Object} [replacing] an unread stand-in this adoption is only to
   *   replace; see readAgain()
   * @returns {Promise<Object>} the UserDoc
   */
  function adopt(account, seed, replacing) {
    const uid = account && account.uid;
    if (!uid) return adoptNow(account, seed, replacing);
    // Failures must not poison the queue, so the link the next caller waits on
    // is always a settled-either-way promise.
    const prior = adopting[uid] || Promise.resolve();
    const run = prior.then(function () { return adoptNow(account, seed, replacing); });
    const link = run.catch(function () {});
    adopting[uid] = link;
    link.then(function () {
      // Only the last adoption in the queue clears it; an earlier one finishing
      // must not drop a link someone is still waiting behind.
      if (adopting[uid] === link) delete adopting[uid];
    });
    return run;
  }

  /**
   * Adopt an account as the signed-in user: load its doc, publish it and note
   * that the person is around. Always called through adopt(), never directly,
   * so that two adoptions of one account cannot overlap.
   * @param {{uid:string, email?:string, displayName?:string}} account identity
   * @param {Object} [seed] fields to write when the doc is new
   * @param {Object} [replacing] an unread stand-in this adoption is only to
   *   replace; see readAgain()
   * @returns {Promise<Object>} the UserDoc
   */
  async function adoptNow(account, seed, replacing) {
    if (replacing && api.doc !== replacing) return api.doc;
    const fields = {
      email: (seed && seed.email) || account.email || '',
      displayName: (seed && seed.displayName) || account.displayName || ''
    };
    const doc = await loadOrCreateDoc(account.uid, fields);
    // The read was out on the network for as long as the network took. If the
    // session changed meanwhile — signed out in another tab — what it found
    // is no longer this page's to publish.
    if (replacing && api.doc !== replacing) return api.doc;
    setSignedIn(
      { uid: account.uid, email: fields.email, displayName: fields.displayName || doc.displayName },
      doc
    );
    // Presence is a nice-to-have; never let it fail a sign-in.
    Promise.resolve()
      .then(function () { return ZC.store.touchActive(account.uid); })
      .catch(function (err) { console.warn('[zc.auth] Could not record activity.', err); });
    return doc;
  }

  /** The read replacing an unread stand-in, while it is out; see readAgain(). */
  let rereading = null;

  /**
   * Read the signed-in account's document again, in place of an unread
   * stand-in, and publish what it finds. Joins a read already out, and reads
   * nothing when the published doc is not an unread stand-in.
   *
   * The read is out, and joined, from the call on, but asked of the store
   * only a task later. The browser runs its 'online' listeners in the order
   * they were added: this file adds its own as it loads, the Firestore SDK
   * its own only later, once it is first used, so the listener below runs
   * first. Asked for there, the read reached an SDK that had not yet heard
   * the connection was back and was still offline from its last failed
   * stream, and failed without waiting for the connection ("the client is
   * offline"); requireProfile, with the browser online and no read out, then
   * rejected a profile there was a connection to read. A task later every
   * listener has run, the SDK's too, which queues a restart of its
   * connection ahead of the read, and the read waits for that.
   * @returns {Promise<Object|null>} the published doc, once the read settles
   */
  function readAgain() {
    if (rereading) return rereading;
    const standIn = api.doc;
    if (!standIn || !unread.has(standIn) || !api.current) return Promise.resolve(api.doc);
    const account = { uid: api.current.uid, email: api.current.email, displayName: api.current.displayName };
    const done = function () {
      rereading = null;
      return api.doc;
    };
    rereading = new Promise(function (resolve) { window.setTimeout(resolve, 0); })
      .then(function () { return adopt(account, undefined, standIn); })
      .then(done, done);
    return rereading;
  }

  // Back online: read the profile a dead connection could not.
  window.addEventListener('online', function () { readAgain(); });

  /**
   * Whether the browser says it has no connection. Only its "no" is taken at
   * its word: "yes" means some network is up, not that the store is reachable.
   * @returns {boolean}
   */
  function offline() {
    return !!(window.navigator && window.navigator.onLine === false);
  }

  /**
   * Resolve when the browser next says it is back online.
   * @returns {Promise<void>}
   */
  function backOnline() {
    return new Promise(function (resolve) {
      window.addEventListener('online', function heard() {
        window.removeEventListener('online', heard);
        resolve();
      });
    });
  }

  /* ------------------------------------------------------------------------
     7. Firebase backend
     ------------------------------------------------------------------------ */

  /**
   * The live Firebase Auth handle, or null in demo mode.
   * @returns {Object|null}
   */
  function fbAuth() {
    return (ZC.firebase && ZC.firebase.auth) || null;
  }

  /**
   * Turn a Firebase user into the identity shape the rest of the file uses.
   * @param {Object} user firebase.User
   * @param {Object} [seed] values to prefer over the Firebase record
   * @returns {{uid:string, email:string, displayName:string}}
   */
  function accountFromFirebase(user, seed) {
    return {
      uid: user.uid,
      email: (seed && seed.email) || user.email || '',
      displayName: (seed && seed.displayName) || providerName(user.displayName)
    };
  }

  /**
   * A name the sign-in provider chose, cut to what the editors accept.
   *
   * Google hands over the account's own name, whatever its length, and
   * firestore.rules refuses a users/{uid} whose name is over 60 characters:
   * the create was refused on every page load, so the account never got a
   * document and onboarding could not start. A name typed here never needs
   * this, because the forms stop at NAME_MAX. Cut in UTF-16 units, which is
   * how the forms count, at a character boundary rather than through one.
   *
   * Without the controls that set a direction, and with a space for each
   * character that ends a paragraph or separates segments of a line, as the
   * store keeps a name (normalizeUser in data-store.js). The Firebase record
   * also keeps the name a sign-up typed, and loadOrCreateDoc puts this name
   * into a stored name that is empty. A name that was nothing but those
   * controls is stored empty, so taken as it was, it went in again on every
   * page load: over four page loads, the three after the first each saved it
   * (tests/auth.test.js).
   * @param {*} name firebase.User#displayName
   * @returns {string}
   */
  function providerName(name) {
    let out = '';
    const plain = typeof util.withoutDirectionControls === 'function'
      ? util.withoutDirectionControls(name || '')
      : String(name || '');
    for (const ch of plain.trim()) {
      if (out.length + ch.length > NAME_MAX) break;
      out += ch;
    }
    return out.trim();
  }

  /**
   * Create a Firebase account and its user document.
   * @param {string} email account email
   * @param {string} password plain-text password
   * @param {string} displayName public name
   * @returns {Promise<Object>} the UserDoc
   */
  async function firebaseSignUp(email, password, displayName) {
    // onAuthStateChanged fires the instant the account exists, and it adopts
    // with whatever the auth record says — which is nothing yet, because
    // updateProfile has not run. Queuing the adoptions stops them fighting,
    // but the first one still creates the document with an empty name and the
    // second one has to come back and repair it: three writes, and a window of
    // roughly 300ms where users/{uid} and its projection carry no name at all.
    // Leaving the name here first means that adoption creates the document
    // correctly, the repair never has to happen, and a sign-up costs one write.
    pendingSeed.email = email;
    pendingSeed.displayName = displayName || '';
    try {
      return await signUpWithSeed(email, password, displayName);
    } finally {
      pendingSeed.email = '';
      pendingSeed.displayName = '';
      pendingSeed.made = null;
    }
  }

  /**
   * The identity a sign-up already knows, for the adoption that races it, and
   * `made`: the uid its create call made, or null once that call is refused.
   */
  const pendingSeed = { email: '', displayName: '', made: null };

  /**
   * The seed for an account Firebase reports while a sign-up is out: its
   * typed email and name, when the account is the one that sign-up made, and
   * undefined for any other. Waits for the sign-up's create call when the
   * email matches, since an account that already has the typed email can
   * sign in in another tab while the call that Firebase will refuse for that
   * very email is out; told apart by email alone, it took the typed name, on
   * the page and in a blank stored name. The sign-up's own account is
   * reported as its call returns, so for it the wait is a microtask.
   * @param {Object} user firebase.User being reported
   * @returns {Promise<{email:string, displayName:string}|undefined>}
   */
  async function signUpSeedFor(user) {
    const typed = { email: pendingSeed.email, displayName: pendingSeed.displayName };
    const made = pendingSeed.made;
    if (!(typed.email || typed.displayName) || !made) return undefined;
    if (normalizeEmail(user.email) !== normalizeEmail(typed.email)) return undefined;
    return (await made) === user.uid ? typed : undefined;
  }

  /**
   * The body of firebaseSignUp, with pendingSeed already published.
   * @param {string} email account email
   * @param {string} password plain-text password
   * @param {string} [displayName] optional display name
   * @returns {Promise<Object>} the UserDoc
   */
  async function signUpWithSeed(email, password, displayName) {
    const creating = fbAuth().createUserWithEmailAndPassword(email, password);
    pendingSeed.made = creating.then(
      function (made) { return made && made.user ? made.user.uid : null; },
      function () { return null; }
    );
    const credential = await creating;
    const user = credential.user;
    startedUid = user ? user.uid : null;
    if (displayName && user && typeof user.updateProfile === 'function') {
      try {
        await user.updateProfile({ displayName: displayName });
      } catch (err) {
        // A missing display name on the auth record is cosmetic; the doc has it.
        console.warn('[zc.auth] Could not store the display name on the auth record.', err);
      }
    }
    return adopt(accountFromFirebase(user, { email: email, displayName: displayName }));
  }

  /**
   * Sign in with Firebase email/password.
   * @param {string} email account email
   * @param {string} password plain-text password
   * @returns {Promise<Object>} the UserDoc
   */
  async function firebaseSignIn(email, password) {
    const credential = await fbAuth().signInWithEmailAndPassword(email, password);
    startedUid = credential.user.uid;
    return adopt(accountFromFirebase(credential.user, { email: email }));
  }

  /**
   * Sign in through the Google popup.
   * @returns {Promise<Object>} the UserDoc
   */
  async function firebaseSignInWithGoogle() {
    const sdk = (typeof window.firebase !== 'undefined') ? window.firebase : null;
    if (!sdk || !sdk.auth || typeof sdk.auth.GoogleAuthProvider !== 'function') {
      throw new Error('Google sign-in needs the Firebase auth SDK, which did not load.');
    }
    const provider = new sdk.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const credential = await fbAuth().signInWithPopup(provider);
    startedUid = credential.user.uid;
    return adopt(accountFromFirebase(credential.user));
  }

  /* ------------------------------------------------------------------------
     8. Demo backend
     ------------------------------------------------------------------------ */

  /**
   * Read the uid out of the stored demo session, which may be a bare string.
   * @param {*} session stored value
   * @returns {string|null}
   */
  function sessionUid(session) {
    if (typeof session === 'string' && session) return session;
    if (session && typeof session === 'object' && typeof session.uid === 'string') return session.uid;
    return null;
  }

  /**
   * Start (or refresh) the demo session record other modules read.
   * @param {{uid:string, email?:string, displayName?:string}} account identity
   * @returns {void}
   */
  function writeDemoSession(account) {
    writeJson(SESSION_KEY, {
      uid: account.uid,
      email: account.email || '',
      displayName: account.displayName || '',
      at: new Date().toISOString()
    });
  }

  /**
   * Mint a demo uid that cannot collide with a bundled seed profile.
   * @returns {string}
   */
  function newDemoUid() {
    const random = typeof util.uid === 'function'
      ? util.uid()
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    return 'local-' + random;
  }

  /**
   * Create a browser-only account.
   * @param {string} email account email (already normalised)
   * @param {string} password plain-text password
   * @param {string} displayName public name
   * @returns {Promise<Object>} the UserDoc
   */
  async function demoSignUp(email, password, displayName) {
    const credentials = readCredentials();
    if (credentials[email]) throw authError('auth/email-already-in-use');

    const salt = randomSalt();
    const hash = await hashPassword(salt, password);
    const uid = newDemoUid();
    credentials[email] = { uid: uid, salt: salt, hash: hash };
    if (!writeCredentials(credentials)) {
      throw new Error('This browser refused to save the account. Check that storage is not full or blocked.');
    }

    const account = { uid: uid, email: email, displayName: displayName };
    const doc = await adopt(account, { email: email, displayName: displayName });
    writeDemoSession(account);
    return doc;
  }

  /**
   * Sign in to a browser-only account.
   * @param {string} email account email (already normalised)
   * @param {string} password plain-text password
   * @returns {Promise<Object>} the UserDoc
   */
  async function demoSignIn(email, password) {
    const record = readCredentials()[email];
    if (!record || !record.uid) throw authError('auth/invalid-credential');
    const hash = await hashPassword(record.salt, password);
    if (hash !== record.hash) throw authError('auth/invalid-credential');

    const account = { uid: record.uid, email: email, displayName: '' };
    const doc = await adopt(account, { email: email });
    writeDemoSession({ uid: record.uid, email: email, displayName: doc.displayName });
    return doc;
  }

  /**
   * Sign in as the bundled "You" profile — the zero-setup way into the app.
   * @returns {Promise<Object>} the UserDoc
   */
  async function demoSignInAsDemoUser() {
    // The seed is idempotent: this only writes on the very first run.
    try {
      await ZC.store.seedDemo(false);
    } catch (err) {
      console.warn('[zc.auth] Could not seed the demo database.', err);
    }
    let doc = await ZC.store.getUser(DEMO_UID);
    if (!doc) {
      // No bundled profile available — a blank demo account still works.
      doc = await ZC.store.createUser(DEMO_UID, { email: DEMO_EMAIL, displayName: DEMO_NAME });
    }
    const account = { uid: DEMO_UID, email: doc.email || DEMO_EMAIL, displayName: doc.displayName || DEMO_NAME };
    writeDemoSession(account);
    setSignedIn(account, doc);
    Promise.resolve()
      .then(function () { return ZC.store.touchActive(DEMO_UID); })
      .catch(function (err) { console.warn('[zc.auth] Could not record activity.', err); });
    return doc;
  }

  /**
   * Follow a demo session that was created elsewhere (page load, other tab).
   * @param {string} uid account id from the session record
   * @returns {Promise<Object|null>} the UserDoc, or null when it has vanished
   */
  async function adoptDemoSession(uid) {
    let doc = null;
    try {
      doc = await ZC.store.getUser(uid);
    } catch (err) {
      console.warn('[zc.auth] Could not read the session profile.', err);
    }
    if (!doc) {
      // The account was deleted or the database was reset under us.
      removeKey(SESSION_KEY);
      return setSignedOut();
    }
    return adopt({ uid: uid, email: doc.email, displayName: doc.displayName });
  }

  /* ------------------------------------------------------------------------
     9. Navigation helpers used by the guards
     ------------------------------------------------------------------------ */

  /**
   * Read a query parameter from the current URL.
   * @param {string} name parameter name
   * @returns {string|null}
   */
  function readQuery(name) {
    if (typeof util.qs === 'function') return util.qs(name);
    try {
      return new URLSearchParams(window.location.search).get(name);
    } catch (err) {
      return null;
    }
  }

  /**
   * Accept only same-site relative destinations, so a crafted ?next= cannot
   * bounce anyone to another origin.
   * @param {string|null} value candidate path
   * @returns {string|null} the path, or null when it is not safe
   */
  function safePath(value) {
    if (!value) return null;
    const path = String(value).trim();
    // A backslash can be read as a slash by some parsers, so refuse it outright.
    if (!path || path.indexOf('\\') !== -1) return null;
    // So is nothing at all: the URL parser deletes every tab and newline before
    // it reads a URL, and "/<tab>/evil.example" — which the slash check below
    // saw as a path — reached location.replace() as the protocol-relative
    // "//evil.example". No control character belongs in a page address.
    if (/[\u0000-\u001F\u007F]/.test(path)) return null;
    let candidate = null;
    // Absolute site paths are fine; protocol-relative "//host" is not.
    if (path.charAt(0) === '/') {
      candidate = path.charAt(1) === '/' ? null : path;
    } else if (/^[a-z0-9][a-z0-9._-]*(\.html)?([?#].*)?$/i.test(path)) {
      // Bare page names, with or without the .html suffix (hosting uses
      // cleanUrls). Anything carrying a scheme, such as javascript:, fails.
      candidate = path;
    }
    if (!candidate) return null;
    // And whatever passed is resolved the way the browser will resolve it,
    // and has to stay on this origin: the checks above are a list of known
    // tricks, and this is the property they exist to protect.
    try {
      const here = window.location && window.location.href;
      if (here && new URL(candidate, here).origin !== new URL(here).origin) return null;
    } catch (err) {
      return null;
    }
    return candidate;
  }

  /**
   * Reduce a relative URL to its bare page name, so two spellings of the same
   * page ('/dashboard', 'dashboard.html?x=1') compare equal.
   * @param {string} path relative URL
   * @returns {string} page name without directory, suffix or query
   */
  function pageNameOf(path) {
    return String(path).split(/[?#]/)[0].replace(/^.*\//, '').replace(/\.html$/i, '').toLowerCase();
  }

  /**
   * The destination a signed-in visitor asked for, else a sensible default.
   * A ?next= pointing at the current page is ignored — that is a redirect loop.
   * @param {string} fallback where to go when no ?next= was given
   * @returns {string} a relative URL
   */
  function resolveNext(fallback) {
    const wanted = safePath(readQuery('next'));
    if (!wanted) return fallback;
    return pageNameOf(wanted) === pageNameOf(window.location.pathname) ? fallback : wanted;
  }

  /**
   * Append the current location as ?next= so a guard can send people back.
   * @param {string} target the page to send them to
   * @returns {string} target with the next parameter
   */
  function withNext(target) {
    let query = '';
    try {
      // Drop any next= we were handed so redirects cannot nest inside each other.
      const params = new URLSearchParams(window.location.search);
      params.delete('next');
      query = params.toString();
    } catch (err) {
      query = '';
    }
    const here = window.location.pathname + (query ? '?' + query : '');
    const separator = target.indexOf('?') === -1 ? '?' : '&';
    return target + separator + 'next=' + encodeURIComponent(here);
  }

  /**
   * Leave the page. Uses replace() so guards never build up history entries.
   *
   * Every call is the app moving on because of the session — a guard, or the
   * sign-in page once someone has signed in — never the person choosing to
   * go, so the page is told first with a `zc:leaving` event on window. A page
   * that asks before it is left asks for the person: matches.js does while a
   * message is sending, and a guard leaving because the account had signed
   * out in another tab was stopped by that question, with the account it was
   * asked for already gone. app.js says the same before its own Sign out
   * leaves.
   * @param {string} url relative destination
   * @returns {void}
   */
  function leaveTo(url) {
    window.dispatchEvent(new Event('zc:leaving'));
    window.location.replace(url);
  }

  /**
   * A promise that never settles — returned by guards that are navigating
   * away, so callers simply stop instead of rendering a page they may not see.
   * @returns {Promise<never>}
   */
  function pending() {
    return new Promise(function () { /* the page is leaving */ });
  }

  /* ------------------------------------------------------------------------
     10. The public surface
     ------------------------------------------------------------------------ */

  const api = {
    /** 'firebase' or 'demo' — which backend is live. */
    mode: MODE,

    /** Resolves with the UserDoc (or null) once the first auth state settles. */
    ready: ready,

    /** { uid, email, displayName } while signed in, else null. */
    current: null,

    /** The cached UserDoc for the signed-in account, else null. */
    doc: null,

    /**
     * Create an account and its user document.
     * @param {string} email account email
     * @param {string} password plain-text password (8+ characters)
     * @param {string} displayName public name (2–40 characters)
     * @returns {Promise<{ok:boolean, user?:Object, error?:string}>}
     */
    async signUp(email, password, displayName) {
      const address = normalizeEmail(email);
      const secret = String(password === null || password === undefined ? '' : password);
      const name = String(displayName === null || displayName === undefined ? '' : displayName).trim();

      if (!EMAIL_RE.test(address)) return { ok: false, error: ERROR_TEXT['auth/invalid-email'] };
      if (secret.length < PASSWORD_MIN) return { ok: false, error: ERROR_TEXT['auth/weak-password'] };
      if (shownLength(name) < NAME_MIN || name.length > NAME_MAX) {
        return { ok: false, error: 'Please use a display name between ' + NAME_MIN + ' and ' + NAME_MAX + ' characters.' };
      }

      startingHere = true;
      startedUid = null;
      try {
        const doc = MODE === 'firebase'
          ? await firebaseSignUp(address, secret, name)
          : await demoSignUp(address, secret, name);
        settle();
        return { ok: true, user: doc };
      } catch (err) {
        ownSignInFailed();
        return { ok: false, error: humanError(err) };
      }
    },

    /**
     * Sign in to an existing account.
     * @param {string} email account email
     * @param {string} password plain-text password
     * @returns {Promise<{ok:boolean, user?:Object, error?:string}>}
     */
    async signIn(email, password) {
      const address = normalizeEmail(email);
      const secret = String(password === null || password === undefined ? '' : password);
      if (!EMAIL_RE.test(address)) return { ok: false, error: ERROR_TEXT['auth/invalid-email'] };
      if (!secret) return { ok: false, error: 'Please enter your password.' };

      startingHere = true;
      startedUid = null;
      try {
        const doc = MODE === 'firebase'
          ? await firebaseSignIn(address, secret)
          : await demoSignIn(address, secret);
        settle();
        return { ok: true, user: doc };
      } catch (err) {
        ownSignInFailed();
        return { ok: false, error: humanError(err) };
      }
    },

    /**
     * Sign in with Google. Firebase mode only.
     * @returns {Promise<{ok:boolean, user?:Object, error?:string}>}
     */
    async signInWithGoogle() {
      if (MODE !== 'firebase') {
        return {
          ok: false,
          error: 'Google sign-in needs a Firebase project. In demo mode, create a local account or use the demo account.'
        };
      }
      startingHere = true;
      startedUid = null;
      try {
        const doc = await firebaseSignInWithGoogle();
        settle();
        return { ok: true, user: doc };
      } catch (err) {
        ownSignInFailed();
        return { ok: false, error: humanError(err) };
      }
    },

    /**
     * Sign in instantly as the bundled demo profile. Demo mode only.
     * @returns {Promise<{ok:boolean, user?:Object, error?:string}>}
     */
    async signInAsDemoUser() {
      if (MODE === 'firebase') {
        return {
          ok: false,
          error: 'The demo account only exists in demo mode. Sign in with your account instead.'
        };
      }
      startingHere = true;
      startedUid = null;
      try {
        const doc = await demoSignInAsDemoUser();
        settle();
        return { ok: true, user: doc };
      } catch (err) {
        ownSignInFailed();
        return { ok: false, error: humanError(err) };
      }
    },

    /**
     * Sign out of whichever backend is live and clear the cached doc.
     * @returns {Promise<{ok:boolean, error?:string}>}
     */
    async signOut() {
      endingHere = true;
      let failure = null;
      if (MODE === 'firebase') {
        try {
          await fbAuth().signOut();
        } catch (err) {
          failure = err;
        }
      }
      // Always drop the local session, even if the SDK complained.
      removeKey(SESSION_KEY);
      setSignedOut();
      settle();
      // A sign-out that failed leaves this page where it is, so a later change
      // made in another tab must still move it.
      if (failure) endingHere = false;
      return failure ? { ok: false, error: humanError(failure) } : { ok: true };
    },

    /**
     * Send a password reset email. Demo mode has no mail service and says so.
     * @param {string} email account email
     * @returns {Promise<{ok:boolean, error?:string}>}
     */
    async resetPassword(email) {
      const address = normalizeEmail(email);
      if (!EMAIL_RE.test(address)) return { ok: false, error: ERROR_TEXT['auth/invalid-email'] };
      if (MODE !== 'firebase') {
        return {
          ok: false,
          error: 'Demo mode cannot send email: accounts live only in this browser. Create a new account, or use the demo account.'
        };
      }
      try {
        await fbAuth().sendPasswordResetEmail(address);
        return { ok: true };
      } catch (err) {
        // A project with email-enumeration protection off — every one made
        // before Firebase turned it on by default — rejects an unknown address
        // with auth/user-not-found. Shown, it was the sign-in sentence about a
        // password on a form with no password field, and it told anyone which
        // addresses have no account. Unknown and known get the same answer.
        if (err && err.code === 'auth/user-not-found') return { ok: true };
        return { ok: false, error: humanError(err) };
      }
    },

    /**
     * Re-read the signed-in user's document, e.g. after another page changed
     * the plan or the profile.
     * @returns {Promise<Object|null>} the refreshed UserDoc
     */
    async refresh() {
      if (!api.current) return null;
      const uid = api.current.uid;
      refreshesAsked += 1;
      const asked = refreshesAsked;
      try {
        const doc = await ZC.store.getUser(uid);
        // Overlapping refreshes were published in the order their reads
        // landed: a re-read a ping from another tab started while a save was
        // out, landing after the save's own, put a copy from before the save
        // back on the page, and Settings, its guard closed with the save,
        // painted its switch from it. And one still out when the session
        // changed published the account that had left. So a copy is
        // published only while no refresh asked for later has been, and only
        // for the account still signed in.
        if (doc && asked > refreshFloor && api.current && api.current.uid === uid) {
          refreshFloor = asked;
          api.doc = doc;
          emit();
        }
        return api.doc;
      } catch (err) {
        console.warn('[zc.auth] Could not refresh the profile document.', err);
        return api.doc;
      }
    },

    /**
     * Subscribe to sign-in state. The callback fires once the first state has
     * settled and on every change after that.
     * @param {Function} cb called with the UserDoc or null
     * @returns {Function} unsubscribe
     */
    onChange(cb) {
      if (typeof cb !== 'function') return function () { /* nothing to unsubscribe */ };
      let active = true;
      listeners.push(cb);
      ready.then(function () {
        if (!active) return;
        try {
          cb(api.doc);
        } catch (err) {
          console.error('[zc.auth] An onChange listener threw.', err);
        }
      });
      return function () {
        active = false;
        listeners = listeners.filter(function (fn) { return fn !== cb; });
      };
    },

    /**
     * Guard a page that needs an account. Signed-out visitors are sent to the
     * sign-in page with ?next= pointing back here, and this never resolves.
     * @param {{redirect?:string}} [options] where to send signed-out visitors
     * @returns {Promise<Object>} the UserDoc
     */
    async requireAuth(options) {
      const opts = options || {};
      // Wait for the first state, then read the live doc — a sign-in that
      // happened after settling must count.
      await ready;
      const doc = api.doc;
      if (doc) {
        guardedUid = doc.uid;
        return doc;
      }
      leaveTo(withNext(opts.redirect || 'auth.html'));
      return pending();
    },

    /**
     * Say that this page is about to end its own session — deleting the
     * account ends the Firebase session before signOut runs — so the change
     * is not mistaken for one made in another tab. Pass false when that
     * attempt failed and the page is staying.
     * @param {boolean} [ending] false to withdraw the notice
     * @returns {void}
     */
    endingSession: function (ending) {
      endingHere = ending !== false;
    },

    /**
     * What Firebase says of the signed-in account `uid`: 'live', 'gone' (the
     * session is then ended, which sends a guarded page to sign in), or
     * 'unknown'. The store asks this before it builds a users/{uid} that is
     * not there, and before it writes a swipe after a read that found it
     * missing; see accountState.
     * @param {string} uid the account whose document is missing
     * @returns {Promise<'live'|'gone'|'unknown'>}
     */
    accountState: function (uid) {
      return accountState(uid);
    },

    /**
     * accountState, and when the account has gone, the sign-in page, which
     * says why by `word` once it is there, unless this page's own sign-out
     * was made while Firebase was asked; see leaveIfGone. Settings asks it
     * when a deletion prompt is refused in a way that can mean the account
     * has gone, or been disabled.
     * @param {string} uid the signed-in account
     * @param {string} word what the sign-in page is to say (ENDED_TEXT)
     * @returns {Promise<'live'|'gone'|'unknown'>}
     */
    leaveIfGone: function (uid, word) {
      return leaveIfGone(uid, word);
    },

    /**
     * Guard a page that only makes sense signed out (the auth page itself).
     * A visitor allowed to stay is sent to the same place later, if somebody
     * signs in somewhere else while the page is open (followSessionChange).
     * @param {{redirect?:string}} [options] where to send signed-in visitors
     * @returns {Promise<null>} null when the visitor may stay
     */
    async requireGuest(options) {
      const opts = options || {};
      await ready;
      const target = resolveNext(opts.redirect || 'dashboard.html');
      if (!api.doc) {
        guestNext = target;
        return null;
      }
      leaveTo(target);
      return pending();
    },

    /**
     * Like requireAuth, but also insists on a finished profile — anyone who
     * has not completed onboarding is sent to fill it in first.
     *
     * A profile that could not be read is not an unfinished one (see
     * `unread`), and is never sent to onboarding. The guard waits for the
     * read that replaces it: one already out, or, with no connection, the one
     * that coming back online starts. With a connection and no read out,
     * nothing is coming that would read it, so the guard rejects and the page
     * shows its own error. A second read that fails too ends the same way,
     * unless the connection has gone again, when the guard waits once more.
     * @param {{redirect?:string}} [options] passed through to requireAuth
     * @returns {Promise<Object>} the UserDoc; rejects when the profile could
     *   not be read, the browser is online, and no read is out to wait for
     */
    async requireProfile(options) {
      let doc = await api.requireAuth(options);
      const uid = doc && doc.uid;
      while (doc && unread.has(doc)) {
        if (offline()) await backOnline();
        else if (!rereading) throw new Error('Your profile could not be read just now.');
        doc = await readAgain();
        // Signed out, or in as someone else, in another tab meanwhile: the
        // page is already being taken to sign in (followSessionChange).
        if (!doc || doc.uid !== uid) return pending();
      }
      if (doc && doc.profileComplete) return doc;
      // Carrying the page it was asked for, so onboarding can hand them back.
      leaveTo(withNext('profile.html?onboarding=1'));
      return pending();
    },

    /**
     * Where this page was asked to send people on, if anywhere safe: the
     * ?next= it carries, refused if it leaves the site or loops back here.
     * Onboarding ends with this, so a deep link survives signing up.
     * @param {string} fallback where to go when there is no usable ?next=
     * @returns {string} a relative URL
     */
    resolveNext: function (fallback) {
      return resolveNext(fallback);
    }
  };

  ZC.auth = api;

  /* ------------------------------------------------------------------------
     11. Boot: settle the first auth state
     ------------------------------------------------------------------------ */

  /**
   * React to a Firebase auth state change.
   * @param {Object|null} user firebase.User or null
   * @returns {Promise<void>}
   */
  async function onFirebaseUser(user) {
    // Leave on the new account's uid, before its profile loads: until then
    // the page would still be acting as the account that left.
    followSessionChange(user && user.uid ? user.uid : null);
    // A guest page on its way out does not read the profile: it would not use
    // it, and the page it is going to reads it for itself. `ready` has settled
    // already, since only a guest page that requireGuest let stay can have
    // left this way.
    if (guestLeft) return;
    try {
      if (user && user.uid) {
        // Use the sign-up's own seed when one is in flight: this callback runs
        // before updateProfile lands, so the auth record's displayName is
        // still empty and creating the document from it would be wrong. Only
        // for the account that sign-up made (signUpSeedFor): any other
        // account reported meanwhile (signed in in another tab) was published
        // under this page's typed email and name, its stored email was
        // "corrected" to the typed one, and a brand-new one was created with
        // both.
        const seed = await signUpSeedFor(user);
        await adopt(accountFromFirebase(user), seed);
      } else {
        setSignedOut();
      }
    } catch (err) {
      console.warn('[zc.auth] Could not apply the auth state.', err);
      // Signed out only while Firebase is still on this account, or on none.
      // When another tab signed somebody else in while this adoption was out,
      // that account has a callback of its own, which may have published it
      // already, and a failure about the account it replaced (one found gone,
      // say: accountState) cleared it and left the page signed out under a
      // Firebase session that was not.
      const handle = fbAuth();
      const now = handle && handle.currentUser;
      if (!now || !user || now.uid === user.uid) setSignedOut();
    } finally {
      settle();
    }
    followSessionChange();
  }

  /**
   * Wire up whichever backend is live and resolve ZC.auth.ready.
   * @returns {Promise<void>}
   */
  async function boot() {
    if (MODE === 'firebase') {
      try {
        fbAuth().onAuthStateChanged(
          function (user) { onFirebaseUser(user); },
          function (err) {
            console.warn('[zc.auth] Firebase stopped reporting auth state.', err);
            setSignedOut();
            settle();
            followSessionChange();
          }
        );
      } catch (err) {
        console.warn('[zc.auth] Firebase Auth is unusable; treating this session as signed out.', err);
        setSignedOut();
        settle();
      }
      return;
    }

    // Demo mode: the session is a localStorage record we can read immediately.
    try {
      const uid = sessionUid(readJson(SESSION_KEY, null));
      if (uid) {
        await adoptDemoSession(uid);
      } else {
        setSignedOut();
      }
    } catch (err) {
      console.warn('[zc.auth] Could not restore the demo session.', err);
      setSignedOut();
    }
    settle();
  }

  // Sign-out (or sign-in) in one tab is sign-out in all of them.
  window.addEventListener('storage', function (event) {
    if (MODE !== 'demo' || event.key !== SESSION_KEY) return;
    const uid = sessionUid(readJson(SESSION_KEY, null));
    if (!uid) {
      setSignedOut();
      followSessionChange();
      return;
    }
    if (api.current && api.current.uid === uid) return;
    followSessionChange(uid);
    if (guestLeft) return;
    adoptDemoSession(uid).then(function () { followSessionChange(); }, function (err) {
      console.warn('[zc.auth] Could not follow the session change.', err);
    });
  });

  // A page the back-forward cache hands back is the same document, with none
  // of the boot path run again, and the session may have changed while it was
  // away. app.js's Sign out goes on to the landing page with a history entry,
  // and Hosting sends pages no-cache rather than no-store, so Back can bring
  // back the very page that signed out. It came back as the account that had
  // left: the conversation open, the composer live, and in demo mode a
  // message sent from it stored as that account (in Firebase mode the rules
  // refuse it). Only events moved a guarded page on, and the
  // page's own sign-out had already set `endingHere`, which nothing cleared
  // once that sign-out had worked, so the page also ignored every change after
  // it, and a restore after someone else had signed in took on the new account
  // while still showing, and sending as, the old one. Shown again, its
  // sign-out is over: the mark goes, and the session is read as it is now.
  // In demo mode that is the stored record rather than `api.current`: whether
  // a change made on another page reached this one while it was in the cache
  // is up to the browser.
  //
  // The sign-in page is read the same way, and somebody signed in while it
  // was away sends it where requireGuest would have. In Firebase mode a
  // sign-in that `currentUser` does not show yet reaches onFirebaseUser when
  // the SDK reports it, and that moves the page on then.
  window.addEventListener('pageshow', function (event) {
    if (!event || !event.persisted) return;
    endingHere = false;
    if (!guardedUid && !guestNext) return;
    let uid = null;
    if (MODE === 'demo') {
      uid = sessionUid(readJson(SESSION_KEY, null));
    } else {
      const fb = fbAuth();
      uid = fb && fb.currentUser ? fb.currentUser.uid : null;
    }
    followSessionChange(uid);
    if (guardedUid || guestNext) return;
    // Leaving, so nothing on the page is to start up again. On a guarded page
    // the page scripts' own `pageshow` handlers would take it up again as the
    // account that has gone: matches.js subscribes the list and the open
    // conversation again for it, and clears that conversation's unread count
    // in its name when there is one. This file loads before app.js and every
    // page script, so this listener runs ahead of theirs and can stop them.
    event.stopImmediatePropagation();
  });

  // A backstop so a blocked Firebase never leaves pages waiting forever.
  window.setTimeout(function () {
    if (settled) return;
    console.warn('[zc.auth] No auth state after ' + READY_TIMEOUT_MS + 'ms; continuing as signed out.');
    setSignedOut();
    settle();
  }, READY_TIMEOUT_MS);

  boot();

  /* ------------------------------------------------------------------------
     12. The auth page

     Only runs on auth.html, which marks itself with [data-auth-page]. All the
     markup is static; this code toggles it and talks to the API above.
     ------------------------------------------------------------------------ */

  /** Headline, sub-copy and button label per view. */
  const PAGE_COPY = {
    signin: {
      title: 'Welcome back',
      sub: 'Sign in to pick up where you left off.',
      submit: 'Sign in',
      busy: 'Signing in…'
    },
    signup: {
      title: 'Create your account',
      sub: 'Takes a minute. Matching runs on this device — your answers are never sent to an AI service.',
      submit: 'Create account',
      busy: 'Creating your account…'
    },
    reset: {
      title: 'Reset your password',
      sub: 'We will email you a link to choose a new one.',
      submit: 'Send reset link',
      busy: 'Sending…'
    }
  };

  /**
   * Score a password for the strength meter.
   * @param {string} value the password
   * @returns {{pct:number, tone:string, label:string}} meter state
   */
  function scorePassword(value) {
    const password = String(value || '');
    if (!password) return { pct: 0, tone: 'is-weak', label: 'enter at least ' + PASSWORD_MIN + ' characters' };
    if (password.length < PASSWORD_MIN) {
      return { pct: 15, tone: 'is-weak', label: 'too short — ' + PASSWORD_MIN + ' characters minimum' };
    }
    let points = 1;
    if (password.length >= 12) points += 1;
    if (/[a-z]/.test(password) && /[A-Z]/.test(password)) points += 1;
    if (/\d/.test(password)) points += 1;
    if (/[^A-Za-z0-9]/.test(password)) points += 1;

    const scale = [
      { pct: 25, tone: 'is-weak', label: 'weak — add length or variety' },
      { pct: 45, tone: 'is-ok', label: 'fair' },
      { pct: 65, tone: 'is-ok', label: 'good' },
      { pct: 85, tone: 'is-strong', label: 'strong' },
      { pct: 100, tone: 'is-strong', label: 'very strong' }
    ];
    return scale[Math.min(points, scale.length) - 1];
  }

  /**
   * Wire up auth.html. Returns immediately on every other page.
   * @returns {void}
   */
  function bootAuthPage() {
    const root = document.querySelector('[data-auth-page]');
    if (!root) return;

    const dom = {
      title: document.getElementById('auth-title'),
      sub: document.getElementById('auth-sub'),
      alert: document.getElementById('auth-alert'),
      demoNotice: document.getElementById('demo-notice'),
      tabs: document.getElementById('auth-tabs'),
      tabSignin: document.getElementById('tab-signin'),
      tabSignup: document.getElementById('tab-signup'),
      panel: document.getElementById('auth-panel'),
      form: document.getElementById('auth-form'),
      nameField: document.getElementById('field-name'),
      nameInput: document.getElementById('input-name'),
      nameError: document.getElementById('error-name'),
      emailField: document.getElementById('field-email'),
      emailInput: document.getElementById('input-email'),
      emailError: document.getElementById('error-email'),
      passwordField: document.getElementById('field-password'),
      passwordInput: document.getElementById('input-password'),
      passwordError: document.getElementById('error-password'),
      passwordHint: document.getElementById('hint-password'),
      passwordToggle: document.getElementById('toggle-password'),
      strengthBlock: document.getElementById('strength-block'),
      strengthFill: document.getElementById('strength-fill'),
      strengthLabel: document.getElementById('strength-label'),
      forgotRow: document.getElementById('forgot-row'),
      forgotBtn: document.getElementById('forgot-btn'),
      submit: document.getElementById('submit-btn'),
      googleBlock: document.getElementById('google-block'),
      googleBtn: document.getElementById('google-btn'),
      demoBlock: document.getElementById('demo-block'),
      demoBtn: document.getElementById('demo-btn'),
      configBlock: document.getElementById('config-block'),
      configNotice: document.getElementById('config-notice'),
      configReset: document.getElementById('config-reset'),
      resetForm: document.getElementById('reset-form'),
      resetField: document.getElementById('field-reset-email'),
      resetInput: document.getElementById('input-reset-email'),
      resetError: document.getElementById('error-reset-email'),
      resetSubmit: document.getElementById('reset-submit')
    };

    // The column's 460px is style.css's ([data-auth-page]): set here, after the
    // first paint, it narrowed a card already drawn at the container's width.

    let view = 'signin';
    // A sign-in or sign-up in flight owns the form. The tabs stayed live under
    // it: switching relabelled the busy button, and when the request failed
    // the restored label ("Sign in") sat on the Create account view — and
    // pressing it created an account. View switches wait until it answers.
    let submitting = false;

    /* --- small helpers ---------------------------------------------------- */

    /**
     * Show or hide an element.
     * @param {Element} node target
     * @param {boolean} show whether it should be visible
     * @returns {void}
     */
    function toggle(node, show) {
      if (node) node.classList.toggle('hidden', !show);
    }

    /**
     * Put a message in the page-level live region.
     * @param {string} message text to announce
     * @param {'warn'|'info'} [tone='warn'] which notice style to use
     * @returns {void}
     */
    function showAlert(message, tone) {
      dom.alert.classList.remove('notice-warn', 'notice-info');
      dom.alert.classList.add(tone === 'info' ? 'notice-info' : 'notice-warn');
      dom.alert.classList.remove('hidden');
      dom.alert.textContent = message;
    }

    /**
     * Empty and hide the live region.
     * @returns {void}
     */
    function clearAlert() {
      dom.alert.textContent = '';
      dom.alert.classList.add('hidden');
    }

    /**
     * Mark one field as invalid.
     * @param {Element} field the .field wrapper
     * @param {Element} input the control
     * @param {Element} error the .field-error node
     * @param {string} message what went wrong
     * @returns {void}
     */
    function setFieldError(field, input, error, message) {
      field.classList.add('has-error');
      error.textContent = message;
      input.setAttribute('aria-invalid', 'true');
    }

    /**
     * Clear one field's error state.
     * @param {Element} field the .field wrapper
     * @param {Element} input the control
     * @param {Element} error the .field-error node
     * @returns {void}
     */
    function clearFieldError(field, input, error) {
      field.classList.remove('has-error');
      error.textContent = '';
      input.removeAttribute('aria-invalid');
    }

    /**
     * Clear every field error on the card.
     * @returns {void}
     */
    function clearAllFieldErrors() {
      clearFieldError(dom.nameField, dom.nameInput, dom.nameError);
      clearFieldError(dom.emailField, dom.emailInput, dom.emailError);
      clearFieldError(dom.passwordField, dom.passwordInput, dom.passwordError);
      clearFieldError(dom.resetField, dom.resetInput, dom.resetError);
    }

    /**
     * Disable a button and show a spinner while work is in flight.
     * @param {Element} button the control
     * @param {boolean} on whether work is running
     * @param {string} [label] text to show while busy
     * @returns {void}
     */
    function busy(button, on, label) {
      if (ui.setBusy) {
        ui.setBusy(button, on, label);
        return;
      }
      button.disabled = !!on;
    }

    /**
     * Fire a toast when the UI layer is available.
     * @param {string} message toast text
     * @param {string} kind info|success|warn|error
     * @returns {void}
     */
    function toast(message, kind) {
      if (ui.toast) ui.toast(message, kind);
    }

    /* --- validation ------------------------------------------------------- */

    /**
     * Validate the visible fields of the sign-in / sign-up form.
     * @returns {boolean} true when the form may be submitted
     */
    function validateForm() {
      let firstInvalid = null;
      clearAllFieldErrors();

      if (view === 'signup') {
        const name = dom.nameInput.value.trim();
        if (shownLength(name) < NAME_MIN || name.length > NAME_MAX) {
          setFieldError(dom.nameField, dom.nameInput, dom.nameError,
            'Use between ' + NAME_MIN + ' and ' + NAME_MAX + ' characters.');
          firstInvalid = firstInvalid || dom.nameInput;
        }
      }

      const email = normalizeEmail(dom.emailInput.value);
      if (!email) {
        setFieldError(dom.emailField, dom.emailInput, dom.emailError, 'Please enter your email address.');
        firstInvalid = firstInvalid || dom.emailInput;
      } else if (!EMAIL_RE.test(email)) {
        setFieldError(dom.emailField, dom.emailInput, dom.emailError, 'That does not look like an email address.');
        firstInvalid = firstInvalid || dom.emailInput;
      }

      const password = dom.passwordInput.value;
      if (!password) {
        setFieldError(dom.passwordField, dom.passwordInput, dom.passwordError, 'Please enter your password.');
        firstInvalid = firstInvalid || dom.passwordInput;
      } else if (view === 'signup' && password.length < PASSWORD_MIN) {
        setFieldError(dom.passwordField, dom.passwordInput, dom.passwordError,
          'Use at least ' + PASSWORD_MIN + ' characters.');
        firstInvalid = firstInvalid || dom.passwordInput;
      }

      if (firstInvalid) {
        firstInvalid.focus();
        return false;
      }
      return true;
    }

    /**
     * Validate the forgot-password form.
     * @returns {boolean} true when it may be submitted
     */
    function validateReset() {
      clearFieldError(dom.resetField, dom.resetInput, dom.resetError);
      const email = normalizeEmail(dom.resetInput.value);
      if (!EMAIL_RE.test(email)) {
        setFieldError(dom.resetField, dom.resetInput, dom.resetError, 'Enter the email address on your account.');
        dom.resetInput.focus();
        return false;
      }
      return true;
    }

    /* --- view switching --------------------------------------------------- */

    /**
     * Repaint the strength meter for the current password.
     * @returns {void}
     */
    function renderStrength() {
      const state = scorePassword(dom.passwordInput.value);
      dom.strengthFill.className = 'meter-fill ' + state.tone;
      dom.strengthFill.style.setProperty('width', state.pct + '%');
      dom.strengthLabel.textContent = 'Password strength: ' + state.label;
    }

    /**
     * Keep the address bar in step with the visible view, so a refresh or a
     * shared link lands on the same tab.
     * @returns {void}
     */
    function syncUrl() {
      if (!window.history || typeof window.history.replaceState !== 'function') return;
      try {
        const params = new URLSearchParams(window.location.search);
        if (view === 'signup') {
          params.set('mode', 'signup');
        } else {
          params.delete('mode');
        }
        // Said once, as the page is first drawn (see the first paint below),
        // and not again on a reload or from a link copied off the address.
        params.delete('ended');
        const query = params.toString();
        window.history.replaceState(null, '', window.location.pathname + (query ? '?' + query : ''));
      } catch (err) {
        // A failed URL tidy-up is cosmetic only.
      }
    }

    /**
     * Switch between the sign-in, sign-up and reset views.
     * @param {'signin'|'signup'|'reset'} next which view to show
     * @param {boolean} [moveFocus] focus the first field of the new view
     * @returns {void}
     */
    function setView(next, moveFocus) {
      view = next;
      // The view on the page itself: the browser suite waits on it to know
      // this function has run (it used to wait on the column's width, which
      // this file set first; style.css sets that now, before any script).
      root.setAttribute('data-view', next);
      const copy = PAGE_COPY[next];
      const isReset = next === 'reset';
      const isSignup = next === 'signup';

      dom.title.textContent = copy.title;
      dom.sub.textContent = copy.sub;
      clearAlert();
      clearAllFieldErrors();

      toggle(dom.tabs, !isReset);
      toggle(dom.panel, !isReset);
      toggle(dom.resetForm, isReset);
      toggle(dom.nameField, isSignup);
      toggle(dom.strengthBlock, isSignup);
      toggle(dom.forgotRow, next === 'signin');
      toggle(dom.googleBlock, !isReset && MODE === 'firebase');
      toggle(dom.demoBlock, !isReset && MODE === 'demo');

      // A hidden control must not be focusable or submitted.
      dom.nameInput.disabled = !isSignup;
      dom.passwordInput.setAttribute('autocomplete', isSignup ? 'new-password' : 'current-password');
      dom.passwordHint.textContent = isSignup
        ? 'At least ' + PASSWORD_MIN + ' characters.'
        : 'Passwords are case-sensitive.';

      if (!isReset) {
        dom.submit.textContent = copy.submit;
        dom.tabSignin.classList.toggle('is-active', !isSignup);
        dom.tabSignup.classList.toggle('is-active', isSignup);
        dom.tabSignin.setAttribute('aria-selected', String(!isSignup));
        dom.tabSignup.setAttribute('aria-selected', String(isSignup));
        dom.tabSignin.setAttribute('tabindex', isSignup ? '-1' : '0');
        dom.tabSignup.setAttribute('tabindex', isSignup ? '0' : '-1');
        dom.panel.setAttribute('aria-labelledby', isSignup ? 'tab-signup' : 'tab-signin');
        syncUrl();
      }

      if (isSignup) renderStrength();

      if (moveFocus) {
        if (isReset) {
          dom.resetInput.focus();
        } else if (isSignup && !dom.nameInput.value) {
          dom.nameInput.focus();
        } else if (!dom.emailInput.value) {
          dom.emailInput.focus();
        } else {
          dom.passwordInput.focus();
        }
      }
    }

    /* --- destinations ----------------------------------------------------- */

    /**
     * Where to land after signing in: an honoured ?next=, else the deck.
     * @returns {string} relative URL
     */
    function signInDestination() {
      return resolveNext('dashboard.html');
    }

    /**
     * New accounts always go through onboarding, carrying ?next= along so the
     * profile page can hand people back to where they were headed.
     * @returns {string} relative URL
     */
    function signUpDestination() {
      const next = safePath(readQuery('next'));
      return 'profile.html?onboarding=1' + (next ? '&next=' + encodeURIComponent(next) : '');
    }

    /* --- events ----------------------------------------------------------- */

    // Segmented control: click plus full arrow-key support.
    dom.tabSignin.addEventListener('click', function () { if (!submitting) setView('signin', true); });
    dom.tabSignup.addEventListener('click', function () { if (!submitting) setView('signup', true); });
    dom.tabs.addEventListener('keydown', function (event) {
      const key = event.key;
      if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
      event.preventDefault();
      if (submitting) return;
      const next = (key === 'ArrowRight' || key === 'End') ? 'signup' : 'signin';
      setView(next, false);
      (next === 'signup' ? dom.tabSignup : dom.tabSignin).focus();
    });

    // Clear a field's error as soon as the person starts fixing it.
    dom.nameInput.addEventListener('input', function () {
      clearFieldError(dom.nameField, dom.nameInput, dom.nameError);
    });
    dom.emailInput.addEventListener('input', function () {
      clearFieldError(dom.emailField, dom.emailInput, dom.emailError);
    });
    dom.passwordInput.addEventListener('input', function () {
      clearFieldError(dom.passwordField, dom.passwordInput, dom.passwordError);
      if (view === 'signup') renderStrength();
    });
    dom.resetInput.addEventListener('input', function () {
      clearFieldError(dom.resetField, dom.resetInput, dom.resetError);
    });

    // Validate on blur so mistakes surface before the submit button is pressed.
    dom.emailInput.addEventListener('blur', function () {
      const value = normalizeEmail(dom.emailInput.value);
      if (value && !EMAIL_RE.test(value)) {
        setFieldError(dom.emailField, dom.emailInput, dom.emailError, 'That does not look like an email address.');
      }
    });
    dom.nameInput.addEventListener('blur', function () {
      const value = dom.nameInput.value.trim();
      if (view === 'signup' && value && shownLength(value) < NAME_MIN) {
        setFieldError(dom.nameField, dom.nameInput, dom.nameError, 'Use at least ' + NAME_MIN + ' characters.');
      }
    });

    // Show / hide the password without losing the caret.
    dom.passwordToggle.addEventListener('click', function () {
      const revealed = dom.passwordInput.getAttribute('type') === 'text';
      dom.passwordInput.setAttribute('type', revealed ? 'password' : 'text');
      dom.passwordToggle.setAttribute('aria-pressed', String(!revealed));
      dom.passwordToggle.textContent = revealed ? 'Show password' : 'Hide password';
      dom.passwordInput.focus();
    });

    // Forgot password: swap to the reset view and carry the typed email over.
    dom.forgotBtn.addEventListener('click', function () {
      if (submitting) return;
      if (dom.emailInput.value && !dom.resetInput.value) dom.resetInput.value = dom.emailInput.value;
      setView('reset', true);
    });
    document.getElementById('reset-back').addEventListener('click', function () {
      setView('signin', true);
    });

    // Sign in / create account.
    dom.form.addEventListener('submit', async function (event) {
      event.preventDefault();
      clearAlert();
      if (!validateForm()) return;

      const copy = PAGE_COPY[view];
      const signingUp = view === 'signup';
      submitting = true;
      busy(dom.submit, true, copy.busy);
      try {
        const result = signingUp
          ? await ZC.auth.signUp(dom.emailInput.value, dom.passwordInput.value, dom.nameInput.value)
          : await ZC.auth.signIn(dom.emailInput.value, dom.passwordInput.value);

        if (!result.ok) {
          submitting = false;
          busy(dom.submit, false);
          showAlert(result.error, 'warn');
          (signingUp ? dom.emailInput : dom.passwordInput).focus();
          return;
        }
        toast(signingUp ? 'Account created — your profile is next.' : 'Signed in.', 'success');
        leaveTo(signingUp ? signUpDestination() : signInDestination());
      } catch (err) {
        submitting = false;
        busy(dom.submit, false);
        showAlert(humanError(err), 'warn');
      }
    });

    // Forgot-password submit.
    dom.resetForm.addEventListener('submit', async function (event) {
      event.preventDefault();
      clearAlert();
      if (!validateReset()) return;

      busy(dom.resetSubmit, true, PAGE_COPY.reset.busy);
      try {
        const result = await ZC.auth.resetPassword(dom.resetInput.value);
        busy(dom.resetSubmit, false);
        if (!result.ok) {
          showAlert(result.error, 'warn');
          return;
        }
        showAlert('If an account exists for that address, a reset link is on its way. Check your inbox and spam folder.', 'info');
      } catch (err) {
        busy(dom.resetSubmit, false);
        showAlert(humanError(err), 'warn');
      }
    });

    // Google (firebase mode only — the block stays hidden otherwise).
    dom.googleBtn.addEventListener('click', async function () {
      clearAlert();
      busy(dom.googleBtn, true, 'Opening Google…');
      try {
        const result = await ZC.auth.signInWithGoogle();
        if (!result.ok) {
          busy(dom.googleBtn, false);
          showAlert(result.error, 'warn');
          return;
        }
        toast('Signed in with Google.', 'success');
        leaveTo(result.user && result.user.profileComplete ? signInDestination() : signUpDestination());
      } catch (err) {
        busy(dom.googleBtn, false);
        showAlert(humanError(err), 'warn');
      }
    });

    // Demo account (demo mode only — the block stays hidden otherwise).
    dom.demoBtn.addEventListener('click', async function () {
      clearAlert();
      busy(dom.demoBtn, true, 'Loading the demo…');
      try {
        const result = await ZC.auth.signInAsDemoUser();
        if (!result.ok) {
          busy(dom.demoBtn, false);
          showAlert(result.error, 'warn');
          return;
        }
        toast('Signed in as the demo account.', 'success');
        leaveTo(result.user && result.user.profileComplete ? signInDestination() : signUpDestination());
      } catch (err) {
        busy(dom.demoBtn, false);
        showAlert(humanError(err), 'warn');
      }
    });

    // Away from a config saved in Settings (firebase mode only — the block
    // stays hidden otherwise). Settings' own reset, which a signed-out visitor
    // cannot reach, done the same way: confirm, remove the saved config,
    // reload. What the reload lands on is BAKED_CONFIG in firebase-config.js:
    // demo mode while it holds the shipped placeholders, its own project once a
    // deployment has filled it in. ZC.config does not say which, so the
    // sentence below names both.
    dom.configReset.addEventListener('click', async function () {
      const ok = typeof ui.confirm === 'function'
        ? await ui.confirm(
          'This removes the Firebase config saved in this browser and reloads the app without it: in demo mode, unless this site was built with a Firebase project of its own.\nYour Firebase project is untouched — nothing is deleted from it.',
          { title: 'Remove the saved config?', confirmLabel: 'Reset and reload', variant: 'danger' }
        )
        : true;
      if (!ok) return;
      removeKey(OVERRIDE_KEY);
      busy(dom.configReset, true, 'Reloading…');
      window.location.reload();
    });

    /* --- first paint ------------------------------------------------------ */

    // Demo-mode affordances: the notice, the demo button, no Google.
    toggle(dom.demoNotice, MODE === 'demo');

    // A config saved in Settings can lock this browser out: a key with one
    // character wrong passes Settings' checks, every sign-in and sign-up here
    // is then refused, and Settings, where the other reset is, needs an
    // account. Say which config this page is on, and offer the way back.
    const savedConfig = MODE === 'firebase' && !!(ZC.config && ZC.config.fromSettings);
    if (savedConfig) {
      const projectId = (ZC.config.firebase && ZC.config.firebase.projectId) || '';
      dom.configNotice.textContent = 'Signing in to the Firebase project “' + projectId +
        '”, from a config saved in this browser in Settings. If no one can sign in to it, remove it here.';
    }
    toggle(dom.configBlock, savedConfig);

    // Why the page that sent the person here found the account gone, when it
    // says (leaveIfGone). Read before the view is drawn, which takes the word
    // out of the address (syncUrl), and said after, since drawing the view
    // empties the status line. Firebase mode only: no page sends anyone here
    // with one in demo mode. Said after the first paint, it moves the form
    // down. Measured against the emulators, whose sessions also show the
    // saved-config notice above after the first paint: the page's one layout
    // shift, 0.189 without a sentence, was 0.241 and 0.227 with the first two
    // of ENDED_TEXT, in its order, at 390x844, and 0.044 against 0.057 and
    // 0.054 at 1280x800; with the third, the longest, it was 0.269 and 0.061.
    const ended = MODE === 'firebase' ? endedText(readQuery('ended')) : '';
    const requested = String(readQuery('mode') || '').toLowerCase();
    setView(requested === 'signup' || requested === 'register' ? 'signup' : 'signin', false);
    // auth-boot.js laid the sign-up form out before the first paint; the view
    // is this script's from here, and a stale mark would overrule the tabs.
    document.documentElement.removeAttribute('data-auth-view');
    if (ended) showAlert(ended, 'warn');

    // Signed-in visitors have no business on this page.
    ZC.auth.requireGuest().catch(function (err) {
      console.warn('[zc.auth] Guest check failed.', err);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootAuthPage);
  } else {
    bootAuthPage();
  }
})();
