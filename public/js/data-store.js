/* ==========================================================================
   Zero Cost AI Dating — data store
   One promise-based facade over two interchangeable adapters:

     • firestore — a real Firebase project (Spark plan, client-side only)
     • demo      — localStorage, seeded from the bundled profiles

   Pages never touch `firebase` or `localStorage` directly; they call ZC.store
   and get the same shapes either way. Every method is async, every read is
   defensive, and no write is allowed to take the UI down with it.
   Exposes: ZC.store.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;
  const util = ZC.util || {};

  // Tolerate a duplicated <script> tag.
  if (ZC.store && ZC.store.ready) {
    return;
  }

  /* ------------------------------------------------------------------------
     1. Constants and the canonical user shape
     ------------------------------------------------------------------------ */

  /** Every demo-mode key lives under the zc.demo.* prefix. */
  const KEYS = {
    users: 'zc.demo.users',
    swipes: 'zc.demo.swipes',
    matches: 'zc.demo.matches',
    messages: 'zc.demo.messages',
    reports: 'zc.demo.reports',
    session: 'zc.demo.session',
    seeded: 'zc.demo.seeded',
    // Not a `demo` key, because this one matters most in firebase mode: it is the
    // client-side memory behind touchActive's throttle, and the write it prevents
    // is a Firestore write. See `touchActive`.
    lastTouch: 'zc.lastTouch',
    // Also not a `demo` key, and for the same reason: what it remembers is a
    // Firestore write that has not happened yet. Every page here is its own
    // document, so an in-memory map is empty again on exactly the navigation
    // that lost the check. See `reconcileMatches`.
    pendingMatch: 'zc.pendingMatch',
    // Firebase mode only, and the third key here whose subject is a Firestore
    // operation rather than demo data: the public faces already paid for. Same
    // multi-page reason as the two above, with the opposite sign — those
    // remember work still owed, this one remembers work already done. See
    // `fetchProfiles`.
    profiles: 'zc.profiles',
    // Work still owed, as `pendingMatch` is, and in both modes: the swipes a
    // deck announced and left before it could store them. See `noteSwipe`.
    owedSwipes: 'zc.owedSwipes'
  };

  // auth.js's demo credential vault, `{ [email]: { uid, salt, hash } }`. Not in
  // KEYS because the store does not own it: resetDemo reads it to learn which
  // accounts were made in this browser, and nothing here writes it.
  const CREDENTIALS_KEY = 'zc.demo.credentials';

  const SEED_VERSION = 1;
  const MESSAGE_MAX = 1000;
  const REPORT_DETAILS_MAX = 500;

  /**
   * The closed list of report reasons with their UI labels — the single place
   * both the validation and the report dialog draw from. firestore.rules
   * repeats the slug list literally (rules cannot import), so a change here
   * must land there in the same commit; tests/limits.test.js compares the two
   * and fails until it does.
   */
  const REPORT_REASONS = [
    { slug: 'fake-profile', label: 'Fake or impersonating profile' },
    { slug: 'inappropriate-content', label: 'Inappropriate photos or bio' },
    { slug: 'harassment', label: 'Harassment or threats' },
    { slug: 'underage', label: 'Appears to be under 18' },
    { slug: 'scam-or-spam', label: 'Scam, spam or solicitation' },
    { slug: 'other', label: 'Something else' }
  ];
  const REPORT_REASON_SLUGS = REPORT_REASONS.map(function (r) { return r.slug; });
  const DEFAULT_CANDIDATE_LIMIT = 60;
  const DEFAULT_MESSAGE_LIMIT = 200;
  // How much of a conversation the live listener keeps in view. Bounded because
  // every snapshot re-reads the window and this app lives inside a free tier's
  // daily read quota; it tracks the newest end, so the bound is a cost ceiling
  // rather than a point past which the chat stops working.
  const LIVE_MESSAGE_WINDOW = 200;
  const TOUCH_THROTTLE_MS = 5 * 60 * 1000;
  /** How many unfinished match checks to remember. A log, not a queue. */
  const PENDING_MATCH_MAX = 20;
  /** How many to finish per page load, so a backlog cannot become a stampede. */
  const RECONCILE_MAX_PER_RUN = 5;
  /** How long before the same pair is worth trying again, across tabs. */
  const RECONCILE_RETRY_MS = 60 * 1000;
  /**
   * How many swipes left unstored to remember, oldest dropped first. A note
   * lasts until its swipe is answered, and a deck holds sixty cards, so this
   * is two whole decks left at once.
   */
  const OWED_SWIPES_MAX = 2 * DEFAULT_CANDIDATE_LIMIT;

  /**
   * How long a public profile may be served from storage instead of Firestore.
   *
   * It is TOUCH_THROTTLE_MS, and that is not a coincidence to be tidied away
   * later. The cached document is the whole `discovery/{uid}` projection, and
   * `matches.js` renders "Active 4h ago" out of its `lastActiveAt` — so this
   * constant is not only "how stale may a name be", it is "how wrong may the
   * activity line be". `setLastActive` writes that field once per
   * TOUCH_THROTTLE_MS, or sooner when a page leaves before its touch is answered
   * or two tabs open together, and sooner only makes it fresher, so serving a
   * copy no older than one throttle window keeps the error the same order of
   * magnitude as the one the throttle already introduces, rather than adding a
   * new and larger one on top.
   *
   * What is enforced is the NUMBER, not the reasoning:
   * `store-tests/specs/17-face-cache.store.js` ages a stored entry past five
   * minutes and requires it to be read again, so raising this reddens that
   * check. The tie to TOUCH_THROTTLE_MS is a decision recorded here and nothing
   * executes it — a check that only matched this line's source text would be
   * satisfied by a string rather than by behaviour, which is not the kind of
   * evidence anything else in this repository accepts.
   */
  const PROFILE_CACHE_TTL_MS = TOUCH_THROTTLE_MS;

  /**
   * How many faces to keep. Conversations first, and never the deck. The likes
   * panel and the reports list read through this cache as well and file what
   * they read, but only into the room the conversations leave — see
   * `rememberFaces`. A projected profile is bounded by the rules (six photo
   * links of 1024, a capped bio and interest list), so forty of them is a few
   * hundred KB at the absolute worst and typically far less. The whole blob is
   * rewritten on every fetch that reads anything, which is the other reason not
   * to make this large, and the reason the conversation list asks for all its
   * faces in one fetch rather than one fetch a face.
   *
   * Somebody with more conversations than this is not a broken case, just a
   * partly served one: the oldest go, the newest stay, and a page load pays for
   * the difference rather than for everybody. Said out loud because "bounded at
   * forty" reads like a promise that forty is always enough, and for a few
   * people it will not be.
   */
  const PROFILE_CACHE_MAX = 40;

  /**
   * Bumped when the cached shape changes. A stored profile outlives the page
   * that wrote it, so without this a change to `projectDiscovery` would be read
   * back by the new code as the old shape for a whole TTL.
   */
  const PROFILE_CACHE_VERSION = 1;
  const POLL_MS = 1500;
  const GENDERS = ['woman', 'man', 'nonbinary', 'other'];
  /** The five axes the matching engine reads, and the only ones ever published. */
  const PERSONALITY_AXES = ['openness', 'conscientiousness', 'extraversion',
    'agreeableness', 'stability'];
  /** The bundled demo account every seeded relationship hangs off. */
  const DEMO_UID = 'demo-you';

  /**
   * The three daily counters, each mapped onto the plan limit it spends
   * against. This is the only list of usage fields there is: nextUsage tests
   * membership against it and canSpend reads the limit key out of it.
   */
  const LIMIT_FIELDS = { likes: 'likesPerDay', superLikes: 'superLikesPerDay', rewinds: 'rewinds' };

  /**
   * The longest display name firestore.rules accepts, on users/{uid} and on
   * discovery/{uid} alike. The editors stop at 40, but a provider does not:
   * Google hands over the account's own name, and a longer one made the
   * account's create refused on every page load. normalizeUser cuts to this,
   * so neither adapter can store a name the other could not, and
   * tests/limits.test.js compares it with both rules.
   */
  const DISPLAY_NAME_MAX = 60;

  /**
   * The canonical UserDoc with sane defaults. Treat it as read-only — every
   * writer merges a copy of it so all agents agree on the shape.
   */
  const DEFAULT_USER = {
    uid: '',
    email: '',
    displayName: '',
    createdAt: null,
    updatedAt: null,
    lastActiveAt: null,
    profileComplete: false,
    plan: 'free',
    planSince: null,
    profile: {
      birthdate: null,
      age: null,
      gender: 'other',
      pronouns: '',
      bio: '',
      photos: [],
      interests: [],
      personality: { openness: 50, conscientiousness: 50, extraversion: 50, agreeableness: 50, stability: 50 },
      location: null,
      showAge: true,
      showDistance: true
    },
    preferences: {
      interestedIn: GENDERS.slice(),
      ageMin: 18,
      ageMax: 100,
      maxDistanceKm: 500,
      notifications: true,
      theme: 'system',
      discoverable: true
    },
    learning: { interestAffinity: {}, likeCount: 0, passCount: 0 },
    usage: { date: null, likes: 0, superLikes: 0, rewinds: 0 },
    blocked: []
  };

  /* ------------------------------------------------------------------------
     2. Plain-object helpers
     ------------------------------------------------------------------------ */

  function nowIso() {
    return new Date().toISOString();
  }

  function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  /** A finite number, or null. */
  function num(value) {
    const n = Number(value);
    return value === null || value === undefined || !isFinite(n) ? null : n;
  }

  /**
   * Structural deep copy of JSON-ish data.
   * @param {*} value value to copy
   * @returns {*} copy
   */
  function cloneDeep(value) {
    if (Array.isArray(value)) return value.map(cloneDeep);
    if (isPlainObject(value)) {
      const out = {};
      Object.keys(value).forEach(function (key) { out[key] = cloneDeep(value[key]); });
      return out;
    }
    return value;
  }

  /**
   * Dot-paths whose object values are atomic: the patch replaces them whole
   * instead of merging key by key. The list exists because some maps are
   * pruned by their writer, and a merge would silently undo the pruning —
   * ZC.matching.updateLearning drops interest affinities that have decayed
   * below 0.01 and caps the map at 60 entries, so merging would restore every
   * dropped tag from the stored document on the very next write and the map
   * could only ever grow. Omitting an atomic path from a patch still leaves
   * the stored value untouched; only a supplied value replaces it.
   */
  const ATOMIC_PATHS = ['learning.interestAffinity'];

  /**
   * Recursive merge; nested objects merge, arrays and scalars replace,
   * `undefined` values in the patch are ignored (Firestore rejects them).
   * Objects at an ATOMIC_PATHS path replace rather than merge.
   * @param {Object} base starting object
   * @param {Object} patch changes to apply
   * @param {string} [path] dot-path of `base` within the document root
   * @returns {Object} a new object
   */
  function deepMerge(base, patch, path) {
    const out = isPlainObject(base) ? cloneDeep(base) : {};
    if (!isPlainObject(patch)) return out;
    const prefix = path ? path + '.' : '';
    Object.keys(patch).forEach(function (key) {
      const value = patch[key];
      if (value === undefined) return;
      const here = prefix + key;
      if (isPlainObject(value) && isPlainObject(out[key]) && ATOMIC_PATHS.indexOf(here) === -1) {
        out[key] = deepMerge(out[key], value, here);
      } else {
        out[key] = cloneDeep(value);
      }
    });
    return out;
  }

  /**
   * The fields a patch writes, as dot-paths: a plain object's keys are fields
   * of their own, as deepMerge merges them into a stored object, and anything
   * else is written whole, an object at an ATOMIC_PATHS path included.
   * `undefined` writes nothing. deepMerge also writes an object whole over a
   * stored null, and a path one save writes whole and another writes key by
   * key is not one field here: measured against the emulator, a location
   * saved as an object and replayed after a later save of null put the object
   * back, and null replayed after a later object put null back. Only the
   * profile page saves a location, and it sends one save at a time.
   * @param {Object} patch changes to apply
   * @param {string} [path] dot-path of `patch` within the document root
   * @returns {string[]} the dot-paths
   */
  function patchFields(patch, path) {
    const out = [];
    if (!isPlainObject(patch)) return out;
    const prefix = path ? path + '.' : '';
    Object.keys(patch).forEach(function (key) {
      const value = patch[key];
      if (value === undefined) return;
      const here = prefix + key;
      if (isPlainObject(value) && ATOMIC_PATHS.indexOf(here) === -1) {
        Array.prototype.push.apply(out, patchFields(value, here));
      } else {
        out.push(here);
      }
    });
    return out;
  }

  /**
   * A patch with some of its fields left out, named as patchFields names them.
   * @param {Object} patch changes to apply
   * @param {string[]} fields dot-paths to leave out
   * @param {string} [path] dot-path of `patch` within the document root
   * @returns {Object} a new patch
   */
  function withoutFields(patch, fields, path) {
    const out = {};
    const prefix = path ? path + '.' : '';
    Object.keys(patch).forEach(function (key) {
      const value = patch[key];
      const here = prefix + key;
      if (fields.indexOf(here) !== -1) return;
      out[key] = isPlainObject(value) && ATOMIC_PATHS.indexOf(here) === -1
        ? withoutFields(value, fields, here)
        : value;
    });
    return out;
  }

  /**
   * A string cut to at most `max` UTF-16 units, at a character boundary.
   * UTF-16 units are what firestore.rules' `size()` counts, measured against
   * the emulator: thirty emoji, sixty units, were accepted under a cap of 60
   * and thirty-one were refused. slice() alone can keep half of a surrogate
   * pair, so the cut walks whole characters instead.
   * @param {*} value text; null and undefined become ''
   * @param {number} max the most UTF-16 units to keep
   * @returns {string}
   */
  function clampText(value, max) {
    const text = value === null || value === undefined ? '' : String(value);
    if (text.length <= max) return text;
    let out = '';
    for (const ch of text) {
      if (out.length + ch.length > max) break;
      out += ch;
    }
    return out;
  }

  /**
   * A line somebody wrote about themselves, without the controls that set a
   * direction and with a space for each character that ends a paragraph or
   * separates segments of a line (ZC.util.withoutDirectionControls, which
   * says what they did to the lines of ours that quote it). Anything but a
   * string is left as it is.
   * @param {*} value text
   * @returns {*}
   */
  function plainLine(value) {
    return typeof value === 'string' && util.withoutDirectionControls ? util.withoutDirectionControls(value) : value;
  }

  function toIso(value) {
    const d = util.toDate ? util.toDate(value) : (value ? new Date(value) : null);
    return d ? d.toISOString() : null;
  }

  function todayKey() {
    return util.todayKey ? util.todayKey() : new Date().toISOString().slice(0, 10);
  }

  /**
   * The age a stored birthdate gives today. `profile.age` is derived through
   * this on every read (normalizeUser) and on every presence touch
   * (`ageToday`).
   *
   * A year from 0 to 99 is read as 1900 to 1999, the way the profile page read
   * it when it saved it. A birthdate typed with a two-digit year comes out of
   * the date box as 0090-06-15, and util.toDate used to hand its parts to the
   * Date constructor, which reads those years that way. So the page saved such
   * a date with the age of a 1990 birth, and this file went on deriving that
   * age, a year older after each birthday. toDate now takes the year as
   * written, which gives no age, and the page refuses a year typed short. Read
   * as written here as well, an account saved that way kept the age of its
   * last save: normalizeUser left the stored age alone and the touch sent
   * none, so after a birthday every other deck had them a year younger.
   * Measured with 0092-11-09 saved at 33 and a birthday before the next visit:
   * that visit left 33 in getUser and in discovery/{uid}, where 1992 gives 34.
   *
   * Only while that age is one the rules accept, 18 to 120. Read that way,
   * 0000 to 0008 are 1900 to 1908, where the short-year bug put people born
   * from 2000 to 2008, at 118 to 120, and their birthdays take them past 120.
   * updateUser writes the whole document, the age with it, so an age past 120
   * would have the rules refuse every save the account makes, a block or a
   * Settings change among them. Measured: 0005-01-01 stored at 120 reads as
   * 121 that way, and a Settings save came back permission-denied. Past 120 it
   * gives no age, and the stored one stands until the owner types the year in
   * full.
   * @param {*} birthdate the stored `profile.birthdate`
   * @returns {number|null} whole years, or null when it gives none
   */
  function ageFromStoredBirthdate(birthdate) {
    const short = typeof birthdate === 'string' ? /^00(\d\d)(-\d\d-\d\d)$/.exec(birthdate) : null;
    if (!short) return util.ageFromBirthdate(birthdate);
    const age = util.ageFromBirthdate('19' + short[1] + short[2]);
    return age !== null && age >= 18 && age <= 120 ? age : null;
  }

  /**
   * Fill a raw record out to the full UserDoc shape.
   * @param {Object} doc partial user document
   * @returns {Object} complete UserDoc
   */
  function normalizeUser(doc) {
    const user = deepMerge(DEFAULT_USER, isPlainObject(doc) ? doc : {});
    user.uid = String(user.uid || '');
    // The name, the pronouns and the place are the one-line fields somebody
    // writes about themselves, and lines of ours quote them: the name in
    // toasts, dialogs and notices, the place in "Based in …" and in an opener,
    // the pronouns and the place in the profile's line of facts. Each is kept
    // without the controls that set a direction, and with a space for each
    // character that ends a paragraph or separates segments of a line
    // (plainLine), on every read and every save, in both adapters: a name
    // holding U+2069 then U+202E turned the rest of a line that quoted it
    // backwards, one holding U+2029 then U+200F drew the header's "Eve, 33"
    // as "Eve 33 ,", and "נועה" then U+000B and " ל." read "ל . נועה" in the
    // profile's header and in Settings' list of reports (see
    // ZC.util.withoutDirectionControls). Taken out on a read as well, they are
    // gone from a document another client wrote before any page has it, which
    // a line that quotes a name with nothing around it needs: for a name
    // stored as "Eve" then U+202E alone, Settings' retract dialog read "Retract
    // your report about Eve longer no will owner project The ?", and now reads
    // as written. What is stored stays as it is until its owner saves. They go
    // before the cut to 60, so a name of 60 letters with controls among them
    // keeps every letter. A name that was nothing but controls is left empty,
    // and each page shows an empty name as it always has ("Someone" in a
    // conversation). The bio keeps them, and its line breaks, as written.
    user.displayName = clampText(plainLine(user.displayName), DISPLAY_NAME_MAX);
    user.profile.pronouns = plainLine(user.profile.pronouns);
    const place = user.profile.location;
    if (isPlainObject(place) && typeof place.label === 'string') place.label = plainLine(place.label);
    user.plan = user.plan === 'premium' ? 'premium' : 'free';
    user.profileComplete = !!user.profileComplete;
    if (!Array.isArray(user.profile.photos)) user.profile.photos = [];
    if (!Array.isArray(user.profile.interests)) user.profile.interests = [];
    if (!Array.isArray(user.preferences.interestedIn)) user.preferences.interestedIn = GENDERS.slice();
    if (!Array.isArray(user.blocked)) user.blocked = [];
    if (!isPlainObject(user.learning.interestAffinity)) user.learning.interestAffinity = {};
    // Age is denormalised for filtering — keep it consistent with the birthdate.
    if (user.profile.birthdate && util.ageFromBirthdate) {
      const derived = ageFromStoredBirthdate(user.profile.birthdate);
      if (derived !== null) user.profile.age = derived;
    }
    user.usage = normalizeUsage(user.usage);
    return user;
  }

  /**
   * Coerce a usage record into `{ date, likes, superLikes, rewinds }`.
   * @param {Object} usage raw usage record
   * @param {string} [today] the day a record with no usable `date` is taken to
   *   belong to. Callers that already know the day pass it; only the ones that
   *   are genuinely reading "now" (normalizeUser, getUsage) may leave it out
   *   and take the clock, because a record with no date has to be called
   *   something and today is the only honest guess a reader can make.
   * @returns {Object} usage record
   */
  function normalizeUsage(usage, today) {
    const u = isPlainObject(usage) ? usage : {};
    const day = typeof today === 'string' && today ? today : todayKey();
    return {
      date: typeof u.date === 'string' && u.date ? u.date : day,
      likes: Math.max(0, Number(u.likes) || 0),
      superLikes: Math.max(0, Number(u.superLikes) || 0),
      rewinds: Math.max(0, Number(u.rewinds) || 0)
    };
  }

  /**
   * How many days after a device's own day a stored usage record may be dated
   * and still be the record that device's spends count against.
   *
   * The counter is one per account, `users/{uid}.usage`, and the day it is
   * filed under is the local day of the device that last rolled it over
   * (util.todayKey). Two devices of one account are on different local days
   * for hours at a time: a phone in New York and a laptop left on UTC from
   * 19:00 to midnight New York time, every day, or a browser that reports UTC
   * wherever it is. So is one device whose date steps back, a fast clock
   * corrected across midnight or a flight west. The roll-over went by
   * `date !== today`, which took a record dated after the device's own day
   * for yesterday's and wiped it. Measured in round 31 against the emulators
   * with the real SDK, every like pressed on the deck: a New York device and
   * a UTC one at the same instant handed each other a fresh day on every deck
   * load, so one Free account, whose day is 25 likes and a super like, stored
   * 75 and 3, and the plans page on the New York device read "0 of 25 used"
   * after 50 likes on its own Friday.
   *
   * A record dated after this device's day is now spent against as it stands,
   * and the device rolls over only once its own day is later than the
   * record's. One day is as far apart as two time zones' days are, except
   * between Pacific zones more than 24 hours apart, whose dates are two apart
   * for as much of each day as they are over 24 hours apart: UTC+13 against
   * UTC-12 for an hour, Chatham's UTC+13:45 against UTC-11 for 45 minutes and
   * against UTC-12 for 105, and UTC+14 against UTC-11 for an hour and against
   * UTC-12 for two. UTC+13 and UTC-11 are exactly 24 hours apart, and their
   * dates never differ by two, measured every 15 minutes over 2026 with
   * Node's zone data (Tongatapu, Apia, Fakaofo, Kanton and Auckland's summer
   * against Pago Pago, Niue and Midway). A record further ahead is not
   * another time zone's day but a clock that ran days fast, and spending
   * against it would hold every device of the account to it until real time
   * caught up, so it rolls over as before; so does one dated before today,
   * or not a calendar day at all. Nothing on the server stops a fast clock
   * writing one: firestore.rules holds the date to its shape, and the note
   * above usageOk there says why.
   */
  const USAGE_DAYS_AHEAD = 1;

  /**
   * A 'YYYY-MM-DD' day key as a count of whole days, or NaN for anything that
   * is not a calendar day written that way. Date.UTC takes 2026-02-30 for
   * 2 March and a year from 0 to 99 for 1900 to 1999, so the day it lands on
   * is compared with the one written rather than trusted.
   * @param {*} key a day key
   * @returns {number} days since 1970-01-01, or NaN
   */
  function dayNumber(key) {
    const parts = typeof key === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(key) : null;
    if (!parts) return NaN;
    const year = Number(parts[1]);
    const month = Number(parts[2]) - 1;
    const date = Number(parts[3]);
    const at = new Date(Date.UTC(year, month, date));
    return at.getUTCFullYear() === year && at.getUTCMonth() === month && at.getUTCDate() === date
      ? at.getTime() / 86400000 : NaN;
  }

  /**
   * Whether a stored usage record is the one a device whose own day is
   * `today` spends against: dated `today`, or up to USAGE_DAYS_AHEAD days
   * after it. Any other record is stale and rolls over to `today`'s zeros.
   * nextUsage and usageFromUser both ask this, so a read and a bump cannot
   * disagree about which record a device is on.
   * @param {*} date the stored record's date
   * @param {string} today the device's own day
   * @returns {boolean}
   */
  function usageCurrent(date, today) {
    if (date === today) return true;
    const ahead = dayNumber(date) - dayNumber(today);
    return ahead > 0 && ahead <= USAGE_DAYS_AHEAD;
  }

  /**
   * Decide what a usage record becomes after one bump. Pure and deterministic
   * — no storage and no clock — so the Firestore transaction and the demo
   * adapter can replay the same decision and always agree. `today` is the
   * only day this function knows about, including for a record whose own
   * `date` is missing or unusable: that record is taken to belong to `today`
   * rather than to whatever the clock says, or the same arguments would give
   * different answers on different days and a retried transaction could
   * disagree with its first attempt.
   *
   * A stale `date` rolls over to today's zeros *before* the amount lands.
   * That ordering is the whole reason a bare FieldValue.increment cannot do
   * this job: increment can add 1 atomically, but it cannot also decide that
   * yesterday's 25 should have been a 0 first. A record dated up to a day
   * after `today` is not stale: it is another device's later day on the same
   * account, and the amount lands on it as it stands, date and all (see
   * USAGE_DAYS_AHEAD).
   *
   * @param {Object} current the stored usage record (missing or corrupt is fine)
   * @param {string} field counter to move: 'likes', 'superLikes' or 'rewinds';
   *   anything else leaves the counters alone (the roll-over still applies)
   * @param {number} [amount=1] how far to move it — a negative amount is
   *   allowed but the counter clamps at 0
   * @param {string} today the device's own YYYY-MM-DD day: the result is
   *   dated it, or the later day of a record still current (usageCurrent)
   * @returns {{date:string, likes:number, superLikes:number, rewinds:number}} a new record
   */
  function nextUsage(current, field, amount, today) {
    // Callers always know the day; the fallback only stops a careless one from
    // writing a record dated `undefined`.
    const day = typeof today === 'string' && today ? today : todayKey();
    const base = normalizeUsage(current, day);
    const usage = usageCurrent(base.date, day)
      ? { date: base.date, likes: base.likes, superLikes: base.superLikes, rewinds: base.rewinds }
      : { date: day, likes: 0, superLikes: 0, rewinds: 0 };
    if (!Object.prototype.hasOwnProperty.call(LIMIT_FIELDS, field)) return usage;
    const by = amount === undefined ? 1 : Number(amount) || 0;
    usage[field] = Math.max(0, usage[field] + by);
    return usage;
  }

  /**
   * What updateUser merges a patch into when users/{uid} does not exist yet.
   *
   * Settings and Plans need a signed-in account, not a stored document, so
   * they save through updateUser while auth.js holds an in-memory stand-in for
   * a document its create could not write. Starting from `{ uid }` alone stored
   * email '' and displayName '', and while firestore.rules froze email that ''
   * could never be put right: auth.js's correction was refused on every later
   * page load, and the refusal sent the account back through onboarding. The
   * rules now accept a correction to the caller's own address, but a document
   * written with it to begin with never needs one. The signed-in account's
   * identity is what createUser would have been given; any other uid gets
   * nothing from it.
   * @param {string} uid the document being written
   * @returns {Object} the base for the merge
   */
  function missingUserBase(uid) {
    const current = ZC.auth && ZC.auth.current;
    if (!current || current.uid !== uid) return { uid: uid };
    return { uid: uid, email: current.email || '', displayName: current.displayName || '' };
  }

  /**
   * Ask, before updateUser builds a users/{uid} that is not there or finishes
   * the profile in one that is, or recordSwipe writes a swipe after a read
   * that found it missing, whether the account it is for still exists:
   * auth.js's accountState, which also ends the session when Firebase says
   * the account is gone, and a guarded page then leaves for the sign-in page
   * as it does for any session change.
   * Resolves whenever accountState answers 'live', and when no auth.js is
   * loaded to ask, as in store-tests/; rejects otherwise, before anything is
   * written. 'live' is Firebase's answer for an account it still has, and
   * also what accountState says, without asking, when Firebase has no
   * session or the session is another account's. The rules then refuse the
   * write that follows, since only the signed-in owner may write users/{uid},
   * so nothing is built.
   *
   * A device keeps its session for an account deleted on another one: its ID
   * token stays good for up to an hour, and the rules let it write its own
   * users/{uid}. auth.js asks this before it creates a profile it reads
   * afresh, but a page already open saves through updateUser, which built
   * the deleted account again from missingUserBase. Measured against the
   * emulators, with Settings open on a second device: switching
   * notifications off after the first device had deleted the account stored
   * users/{uid} again, email and name included, and discovery/{uid} with
   * discoverable true, while the page said "In-app notifications off." and
   * stayed signed in. A profile save and a theme change did the same. Nobody
   * can sign in as that uid again, so no session of the app could delete
   * them.
   *
   * An answer that is neither live nor gone (the Auth service out of reach,
   * say) is no licence either: a deleted account's leftover session is
   * exactly what would be written back on it. A save then fails like any
   * other, and can be tried again.
   * @param {string} uid the account about to be written for
   * @returns {Promise<void>} rejects with code 'zc/account-gone', or
   *   'unavailable' when Firebase could not say
   */
  async function confirmAccount(uid) {
    const auth = ZC.auth;
    if (!auth || typeof auth.accountState !== 'function') return;
    const state = await auth.accountState(uid);
    if (state === 'live') return;
    const refused = state === 'gone'
      ? new Error('This account no longer exists.')
      : new Error('Firebase could not say whether this account still exists, so nothing is written for it on a guess.');
    refused.code = state === 'gone' ? 'zc/account-gone' : 'unavailable';
    throw refused;
  }

  /** A stand-in doc for a match whose other half is missing from storage. */
  function placeholderUser(uid) {
    return normalizeUser({ uid: uid, displayName: 'Someone' });
  }

  function swipeId(from, to) {
    return String(from) + '_' + String(to);
  }

  function pairId(a, b) {
    return [String(a), String(b)].sort().join('_');
  }

  function isPositive(action) {
    return action === 'like' || action === 'super';
  }

  function normalizeAction(action) {
    if (action === 'pass') return 'pass';
    if (action === 'super') return 'super';
    return 'like';
  }

  /**
   * Trim and cap outgoing message text.
   * @param {string} text raw input
   * @returns {string} sanitised text (may be empty)
   */
  function normalizeText(text) {
    return String(text === null || text === undefined ? '' : text).trim().slice(0, MESSAGE_MAX);
  }

  /**
   * A fresh message id. `seq` only matters on the clock-based fallback, where
   * a batch written in the same millisecond would otherwise collide.
   * @param {number} [seq=0] position within the batch being written
   * @returns {string} message id
   */
  function newMessageId(seq) {
    return util.uid ? util.uid() : String(Date.now()) + '-' + (Number(seq) || 0);
  }

  /**
   * Turn the durable "this many hours before seed time" convention the bundled
   * data uses into a real timestamp, so nothing in the demo ever rots.
   * @param {number} stamp epoch ms used as "now"
   * @param {*} offsetHours hours before `stamp` (non-numeric counts as 0)
   * @returns {string} ISO timestamp
   */
  function offsetIso(stamp, offsetHours) {
    const hours = Number(offsetHours);
    return new Date(stamp - (isFinite(hours) ? hours : 0) * 3600000).toISOString();
  }

  /**
   * The uid we should render "the other side" relative to, when a caller does
   * not pass one: the signed-in user, else the demo session.
   * @returns {string|null}
   */
  function currentUid() {
    if (ZC.auth && ZC.auth.current && ZC.auth.current.uid) return ZC.auth.current.uid;
    const session = readJson(KEYS.session, null);
    if (typeof session === 'string' && session) return session;
    if (isPlainObject(session) && typeof session.uid === 'string') return session.uid;
    return null;
  }

  /**
   * Sort helper: most recent conversation first.
   * @param {Object} a match view
   * @param {Object} b match view
   * @returns {number}
   */
  function byRecency(a, b) {
    const ta = Date.parse(a.lastMessageAt || a.createdAt || 0) || 0;
    const tb = Date.parse(b.lastMessageAt || b.createdAt || 0) || 0;
    if (tb !== ta) return tb - ta;
    return String(a.matchId || a.id).localeCompare(String(b.matchId || b.id));
  }

  /**
   * One match document reduced to what a badge needs, from this account's point
   * of view. Deliberately no profile: fetching a name per match on a timer is
   * what made the badge refresh expensive, and a badge draws a number.
   * @param {Object} data a stored match document
   * @param {string} id the document id
   * @param {string} uid the viewer
   * @returns {Object} a match row
   */
  function matchRow(data, id, uid) {
    const users = Array.isArray(data.users) ? data.users : [];
    const unread = isPlainObject(data.unread) ? Number(data.unread[uid]) : 0;
    return {
      id: id,
      users: users.slice(),
      unread: Math.max(0, unread || 0),
      lastMessage: data.lastMessage === undefined ? null : data.lastMessage,
      lastMessageAt: data.lastMessageAt || null,
      createdAt: data.createdAt || null
    };
  }

  /**
   * A cheap fingerprint of a match-row list, so a poll that changed nothing
   * delivers nothing.
   * @param {Object[]} rows match rows
   * @returns {string}
   */
  function rowsSignature(rows) {
    return rows.map(function (row) {
      return row.id + ':' + row.unread + ':' + (row.lastMessageAt || '');
    }).join('|');
  }

  /* ------------------------------------------------------------------------
     3. Guarded localStorage access
     ------------------------------------------------------------------------ */

  let storageWarned = false;

  /**
   * Warn once per session when storage misbehaves, without spamming toasts.
   * @param {string} message human-readable explanation
   * @returns {void}
   */
  function warnStorageOnce(message) {
    if (storageWarned) return;
    storageWarned = true;
    try {
      // Best effort only — a failed storage write must never become a crash.
      if (ZC.ui && typeof ZC.ui.toast === 'function') ZC.ui.toast(message, 'warn', 6000);
    } catch (err) {
      console.warn('[zc.store] ' + message);
    }
  }

  /**
   * Read and parse a JSON entry. Missing, unreadable or corrupt values fall
   * back to a copy of `fallback` (and the corrupt entry is dropped).
   * @param {string} key localStorage key
   * @param {*} fallback value to return when the entry is unusable
   * @returns {*} parsed value or fallback
   */
  function readJson(key, fallback) {
    return readJsonResult(key, fallback).value;
  }

  /**
   * The same read, with the failure kept rather than swallowed.
   *
   * `readJson` returns the fallback for three different situations — nothing
   * stored, storage unreadable, stored value corrupt — and for most callers that
   * is right: an absent value and an unreadable one both mean "carry on with the
   * default". It is wrong for a live listener. Delivering `{}` for a match map it
   * could not read is how the demo adapter told a user with two conversations
   * that they had none, while the Firestore adapter answered the same failure by
   * saying nothing at all and leaving a skeleton on screen. Same fault, opposite
   * lies, in the one primitive a live list is built on.
   *
   * One implementation of "is this stored value trustworthy", not two: `readJson`
   * is this function with the answer thrown away.
   * @param {string} key localStorage key
   * @param {*} fallback value to use when the entry is unusable
   * @returns {{ok: boolean, err: Error|null, value: *}} the read, and whether to believe it
   */
  function readJsonResult(key, fallback) {
    let raw = null;
    try {
      raw = window.localStorage.getItem(key);
    } catch (err) {
      return { ok: false, err: err, value: cloneDeep(fallback) };
    }
    if (raw === null || raw === undefined || raw === '') {
      return { ok: true, err: null, value: cloneDeep(fallback) };
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed === null || parsed === undefined) {
        return { ok: true, err: null, value: cloneDeep(fallback) };
      }
      return { ok: true, err: null, value: parsed };
    } catch (err) {
      console.warn('[zc.store] Corrupt JSON in ' + key + ' — resetting that entry.', err);
      // Dropped on the way past, as before — so the fault reported here is not a
      // sticky one: the retry after it succeeds, with a genuinely empty value.
      try { window.localStorage.removeItem(key); } catch (ignored) { /* nothing else to do */ }
      return { ok: false, err: err, value: cloneDeep(fallback) };
    }
  }

  /**
   * Serialise and store a value, surviving quota and privacy-mode failures.
   * @param {string} key localStorage key
   * @param {*} value JSON-serialisable value
   * @returns {boolean} true when the write landed
   */
  function writeJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      const quota = !!err && (
        err.name === 'QuotaExceededError' ||
        err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        err.code === 22 || err.code === 1014
      );
      console.warn('[zc.store] Could not write ' + key + (quota ? ' — storage is full.' : ' — storage is unavailable.'), err);
      warnStorageOnce(quota
        ? 'Your browser storage is full, so recent changes were not saved.'
        : 'Browser storage is unavailable, so changes will not be saved.');
      return false;
    }
  }

  function removeKey(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (err) {
      console.warn('[zc.store] Could not clear ' + key, err);
    }
  }

  /* Each of these returns false when the write did not land, and whether a caller must
     check it is not a matter of taste — it follows from whether the write can FAIL.

     A write that GROWS the stored value can hit the origin's quota, and every one of
     those is checked: `demoMatchFor`, `sendMessage`, `createUser`/`updateUser`,
     `reportUser`, `recordSwipe`'s own swipe row, and the pass `unmatch` records
     before it deletes anything. Each throws, because the
     Firestore adapter rejects on the same failure and the callers all have the branch.
     Reporting an unwritten document as written is how this file managed to announce a
     match nobody had, send a message it had destroyed, and confirm a safety report it
     had not filed.

     A write that only ever SHRINKS cannot: `unmatch`'s deletes, `undoSwipe`, `markRead` and
     `deleteAccountData` re-serialise the map they have just read with entries removed,
     with no `await` in between, so no other tab can grow it underneath them — and
     localStorage's quota is measured on the resulting usage, so a shorter overwrite
     succeeds even on a full origin (measured in Chromium: same-length and shrinking
     writes land where +1 byte throws). Their ignored boolean is safe, and their
     `return true` is truthful. The other way `writeJson` fails is storage being
     unavailable, and that fails the READ too, so there is nothing stored to leave
     behind. `retractReport` is in this group for the same reason.

     `bumpUsage` is the deliberate exception: it ignores the boolean because the
     Firestore adapter swallows the identical failure and returns the optimistic count,
     and `store-tests/specs/03-writes.store.js` pins that contract against the emulator
     ("it warned instead of throwing, having stored nothing"). Making the demo side
     reject would be divergence, not honesty. A full store cannot hand out free likes
     in any case — `recordSwipe` throws before this line is reached.

     Two audits have now filed the shrinking writes as a defect, both times using a shim
     that fails EVERY `setItem`. That shim is the right model for a growing write and
     the wrong one for these. */
  function readUsers() { return readJson(KEYS.users, {}); }
  function writeUsers(map) { return writeJson(KEYS.users, map); }
  function readSwipes() { return readJson(KEYS.swipes, {}); }
  function writeSwipes(map) { return writeJson(KEYS.swipes, map); }
  function readMatches() { return readJson(KEYS.matches, {}); }
  function writeMatches(map) { return writeJson(KEYS.matches, map); }
  function readMessages() { return readJson(KEYS.messages, {}); }
  function writeMessages(map) { return writeJson(KEYS.messages, map); }
  function readReports() { return readJson(KEYS.reports, {}); }
  function writeReports(map) { return writeJson(KEYS.reports, map); }

  /**
   * One stored map, for a reader whose empty answer somebody is shown as a fact:
   * "You have not reported anyone.", or an export with no swipes in it. The
   * helpers above turn an entry that cannot be read into `{}`, which such a
   * reader would pass on as "none"; this rejects instead — what the Firestore
   * adapter does when its query fails or the server cannot be reached.
   * @param {string} key localStorage key
   * @param {string} what what is stored there, for the error
   * @returns {Object} the stored map
   */
  function readMapOrThrow(key, what) {
    const read = readJsonResult(key, {});
    if (!read.ok) throw read.err || new Error('The stored ' + what + ' could not be read.');
    // Valid JSON that is not a map — `[]`, a string — is no more readable than
    // JSON that does not parse, and turning it into `{}` here was the same
    // "none" this function exists to refuse. Reset and reported, exactly as
    // readJsonResult treats an entry that does not parse.
    if (!isPlainObject(read.value)) {
      console.warn('[zc.store] ' + key + ' holds something other than a map — resetting that entry.');
      try { window.localStorage.removeItem(key); } catch (ignored) { /* nothing else to do */ }
      throw new Error('The stored ' + what + ' could not be read.');
    }
    return read.value;
  }

  /* ------------------------------------------------------------------------
     4. Demo message listeners (storage event + poll)
     ------------------------------------------------------------------------ */

  const listeners = [];
  let pollTimer = null;

  function messagesSignature(list) {
    if (!list.length) return '0:';
    const last = list[list.length - 1] || {};
    return list.length + ':' + (last.id || '') + ':' + (last.createdAt || '');
  }

  /**
   * Push a listener's current value if it changed since the last delivery.
   *
   * The record carries its own `snapshot()` and `signature()` rather than this
   * reading messages directly, because there are three kinds of listener now
   * and only the storage-event plumbing is common to them.
   * @param {Object} rec listener record
   * @param {boolean} force deliver even when unchanged
   * @returns {void}
   */
  function deliver(rec, force) {
    const value = rec.snapshot();

    // A snapshot that could not be taken is reported once and ends the
    // subscription, rather than being delivered as an empty list. Terminal on
    // purpose: it matches what the Firestore side does — `onSnapshot`'s error
    // callback fires once and the stream is over — so the two adapters fail the
    // same way as well as succeeding the same way.
    if (isPlainObject(value) && value.fault) {
      const index = listeners.indexOf(rec);
      if (index !== -1) listeners.splice(index, 1);
      teardownPlumbing();
      try {
        if (typeof rec.onError === 'function') rec.onError(value.fault);
        else console.warn('[zc.store] A live listener could not read its data.', value.fault);
      } catch (err) {
        console.warn('[zc.store] A live listener\'s error handler threw.', err);
      }
      return;
    }

    const sig = rec.signature(value);
    if (!force && sig === rec.sig) return;
    rec.sig = sig;
    try {
      // Copied only when something is actually being delivered. `snapshot()`
      // runs on every poll tick — 1.5 seconds, for as long as a chat is open —
      // and deep-copying a conversation each time to decide it had not changed
      // was work the version this replaced did not do: it compared first and
      // copied second. Records that build fresh objects anyway (match rows, a
      // count) ask for no copy at all.
      rec.cb(rec.clone ? cloneDeep(value) : value);
    } catch (err) {
      console.warn('[zc.store] A live listener threw.', err);
    }
  }

  /**
   * Register a listener record and hand back its unsubscribe.
   * @param {Object} rec a record with cb, snapshot and signature
   * @returns {Function} unsubscribe
   */
  function listen(rec) {
    rec.sig = null;
    listeners.push(rec);
    ensurePlumbing();
    // First delivery is async so callers can finish wiring up first.
    Promise.resolve().then(function () {
      if (listeners.indexOf(rec) !== -1) deliver(rec, true);
    });
    return function unsubscribe() {
      const index = listeners.indexOf(rec);
      if (index !== -1) listeners.splice(index, 1);
      teardownPlumbing();
    };
  }

  function pollAll() {
    listeners.slice().forEach(function (rec) { deliver(rec, false); });
  }

  // Other tabs announce their writes through the storage event; our own tab
  // never fires it, so local writes call pollAll() directly. Every key is worth
  // a poll now rather than only messages and matches: an inbound like lands in
  // `swipes` and a block lands in `users`, and both move a badge. The signature
  // check makes a poll that changes nothing free.
  function onStorageEvent() {
    pollAll();
  }

  // `window` is aliased to globalThis when this file is loaded under Node, and
  // Node's global is not an EventTarget — so the cross-tab half is wired only
  // where it exists. The poll carries the rest, which is all a single process
  // has anyway: there is no second tab to hear from.
  function canHearOtherTabs() {
    return typeof window.addEventListener === 'function' && typeof window.removeEventListener === 'function';
  }

  function ensurePlumbing() {
    if (pollTimer) return;
    if (canHearOtherTabs()) window.addEventListener('storage', onStorageEvent);
    pollTimer = setInterval(pollAll, POLL_MS);
  }

  function teardownPlumbing() {
    if (listeners.length || !pollTimer) return;
    if (canHearOtherTabs()) window.removeEventListener('storage', onStorageEvent);
    clearInterval(pollTimer);
    pollTimer = null;
  }

  /**
   * The demo counter's bump, in one synchronous run: `bumpUsage` goes through
   * it, and so does a counted `recordSwipe`, straight after the swipe it
   * counts, with nothing between the two for a page to leave in.
   * @param {string} uid the account
   * @param {string|null} field counter to move; see nextUsage
   * @param {number} by how far
   * @returns {{date:string, likes:number, superLikes:number, rewinds:number}} today's view
   */
  function bumpDemoUsage(uid, field, by) {
    // One tab, one thread, one storage entry — the correctness worth having
    // here is agreeing with the Firestore adapter, so the decision comes
    // from the same pure function and only the `usage` field is touched.
    const users = readUsers();
    const stored = isPlainObject(users[uid]) ? users[uid] : null;
    const usage = nextUsage(stored && stored.usage, field, by, todayKey());
    // No account, nothing to write — the caller still gets today's view.
    if (!stored) return usage;
    stored.usage = usage;
    writeUsers(users);
    return usage;
  }

  /**
   * The half of the demo recordSwipe that runs once the swipe is stored.
   * @param {string} fromUid the swiper
   * @param {string} toUid the swiped
   * @param {string} effective the action that actually stands
   * @param {Object} swipes the swipe map already read by the caller
   * @returns {{matched:boolean, matchId:string|null, created:boolean}}
   */
  function demoMatchFor(fromUid, toUid, effective, swipes) {
    if (!isPositive(effective)) return { matched: false, matchId: null, created: false };
    const reverse = swipes[swipeId(toUid, fromUid)];
    if (!reverse || !isPositive(reverse.action)) return { matched: false, matchId: null, created: false };

    // A block outranks a mutual like, and the answer is a plain "no match" rather than
    // an error: the person who was blocked must not be told that they were. The
    // Firestore adapter cannot make this decision — the block list is private, so its
    // client never sees it — and relies on `firestore.rules` refusing the write. Same
    // outcome, reached from opposite ends, which is the agreement worth having.
    const users = readUsers();
    const target = isPlainObject(users[toUid]) ? normalizeUser(users[toUid]) : null;
    if (target && target.blocked.indexOf(fromUid) !== -1) {
      return { matched: false, matchId: null, created: false };
    }

    // Mutual like — create the match once and only once.
    const matches = readMatches();
    const matchId = pairId(fromUid, toUid);
    let created = false;
    if (!matches[matchId]) {
      const unread = {};
      unread[fromUid] = 0;
      unread[toUid] = 0;
      matches[matchId] = {
        id: matchId,
        users: [String(fromUid), String(toUid)].sort(),
        createdAt: nowIso(),
        lastMessage: null,
        lastMessageAt: null,
        unread: unread
      };
      // Checked, like the swipe write that precedes it. `recordSwipe` catches this and
      // rethrows it as a stored-swipe failure, so the deck keeps the swipe, skips the
      // match burst and says it could not check for a match just then and will try again
      // next time the app is opened — and it will: the facade noted this pair before
      // calling in here, and `reconcileMatches` finishes it on the next page load. The
      // Firestore adapter answers the same way when `matchRef.set` fails.
      // Announcing a match that was never written is the one thing this must not do:
      // the person is told they matched, the conversation is not there on reload, and
      // nothing ever writes it, because both clients have spent their swipe.
      if (!writeMatches(matches)) throw new Error('That match could not be saved.');
      created = true;
    }
    pollAll();
    return { matched: true, matchId: matchId, created: created };
  }

  /**
   * People who have liked this account and are still waiting for an answer, as
   * whole user documents. Shared by `getLikesReceived` and the live count, so
   * the badge and the list can never disagree about who is waiting.
   *
   * Reads both stores through `readJsonResult`, and says so when either could
   * not be read. It used to read them through the forgiving helpers, which turn
   * an unreadable store into an empty one — so a corrupt users entry came back
   * as "nobody is waiting": a count of 0 on the free panel, `[]` on premium, and
   * a live count of 0 with no error. The listener checked the swipes store and
   * not this one, which is exactly the half that was found missing in review.
   * @param {string} uid the viewer
   * @returns {Object[]|{fault: Error}} UserDocs, or the reason they could not be read
   */
  function pendingLikers(uid) {
    const swipesRead = readJsonResult(KEYS.swipes, {});
    const usersRead = readJsonResult(KEYS.users, {});
    if (!swipesRead.ok) return { fault: swipesRead.err || new Error('The stored swipes could not be read.') };
    if (!usersRead.ok) return { fault: usersRead.err || new Error('The stored accounts could not be read.') };
    const swipes = isPlainObject(swipesRead.value) ? swipesRead.value : {};
    const users = isPlainObject(usersRead.value) ? usersRead.value : {};
    const me = users[uid] ? normalizeUser(users[uid]) : null;
    const myBlocks = me ? me.blocked : [];
    const out = [];
    Object.keys(swipes).forEach(function (key) {
      const swipe = swipes[key];
      if (!isPlainObject(swipe) || swipe.to !== uid || !isPositive(swipe.action)) return;
      // Only the ones I have not answered yet.
      if (swipes[swipeId(uid, swipe.from)]) return;
      if (myBlocks.indexOf(swipe.from) !== -1) return;
      const candidate = users[swipe.from];
      if (!candidate) return;
      const doc = normalizeUser(candidate);
      if (doc.blocked.indexOf(uid) !== -1) return;
      out.push(doc);
    });
    return out;
  }

  /**
   * Whether the demo adapter shows `viewer` the face of `uid`: the paused-profile
   * half of the discovery read rule in firestore.rules, restated for the store
   * that has no rules.
   *
   * A paused profile — "Show me in other people's decks" turned off — is
   * readable in firebase mode only by its owner, a match and somebody it liked,
   * and `getPublicProfile(s)` there answer null for anybody else: a reporter
   * too, because anybody can file a report. This adapter answered with the
   * profile whoever asked, and two adapters diverging quietly is the failure
   * this file keeps finding in itself. The pages mostly ask as one of those
   * three: the report menu is in a conversation, so a reporter is a match, and
   * a reporter who ends the conversation leaves the like of the person they
   * reported, which still names them. Not always: when the person reported
   * ends it, `unmatch` turns their like into a pass, and once they pause, the
   * reporter's settings page asks as none of the three. Both adapters answer
   * that with null, and the page, which cannot tell it from an account that is
   * gone, names it "an account you can no longer see". A missing account is
   * "shown" so that it comes back missing, as a miss does there.
   *
   * The rule's other half, that a signed-out caller reads nothing at all, is not
   * restated: this adapter has always answered a discoverable profile without a
   * session, and nothing here changes what a signed-out page sees.
   * @param {Object} users the stored accounts
   * @param {string|null} viewer the signed-in account, or null
   * @param {string} uid the account whose face is asked for
   * @returns {boolean} true when the profile is discoverable or missing, or when
   *   `viewer` is its owner, a match, or somebody it liked
   */
  function faceShown(users, viewer, uid) {
    if (!isPlainObject(users[uid])) return true;
    if (normalizeUser(users[uid]).preferences.discoverable !== false) return true;
    if (!viewer) return false;
    if (viewer === uid || isPlainObject(readMatches()[pairId(viewer, uid)])) return true;
    const liked = readSwipes()[swipeId(uid, viewer)];
    return isPlainObject(liked) && isPositive(liked.action);
  }

  /**
   * The match rows this account is in, newest conversation first.
   * @param {Object} matches the stored matches map
   * @param {string} uid the viewer
   * @returns {Object[]} match rows
   */
  function matchRows(matches, uid) {
    return Object.keys(matches)
      .map(function (key) { return matches[key]; })
      .filter(function (m) {
        return isPlainObject(m) && Array.isArray(m.users) && m.users.indexOf(uid) !== -1;
      })
      .map(function (m) { return matchRow(m, m.id || pairId(m.users[0], m.users[1]), uid); })
      .sort(byRecency);
  }

  /* ------------------------------------------------------------------------
     5. Demo adapter — localStorage
     ------------------------------------------------------------------------ */

  /**
   * Turn a bundled seed profile into a stored UserDoc: the durable
   * `lastActiveOffsetHours` becomes a real timestamp relative to seed time.
   * @param {Object} seed seed profile
   * @param {number} stamp epoch ms used as "now"
   * @returns {Object|null} UserDoc, or null when the seed is unusable
   */
  function seedToUser(seed, stamp) {
    if (!isPlainObject(seed) || !seed.uid) return null;
    const raw = cloneDeep(seed);
    const offsetHours = raw.lastActiveOffsetHours;
    delete raw.lastActiveOffsetHours;
    const user = normalizeUser(raw);
    user.lastActiveAt = offsetIso(stamp, offsetHours);
    if (!user.createdAt) user.createdAt = new Date(stamp - 45 * 86400000).toISOString();
    if (!user.updatedAt) user.updatedAt = user.lastActiveAt;
    user.usage = normalizeUsage({ date: todayKey() });
    return user;
  }

  /**
   * How many messages at the tail of a conversation the viewer did not send —
   * everything after their own last message. That is the unread count a
   * seeded conversation should open with.
   * @param {Object[]} docs messages ascending by createdAt
   * @param {string} uid the viewer
   * @returns {number} trailing messages from the other side
   */
  function trailingUnread(docs, uid) {
    let count = 0;
    for (let i = docs.length - 1; i >= 0; i -= 1) {
      if (docs[i].from === uid) break;
      count += 1;
    }
    return count;
  }

  /**
   * Seed the relationships the demo account starts life with: inbound likes it
   * can match with in one right swipe, one live conversation, and one match
   * with no messages yet. Without these, matches, chat and "Who liked you" are
   * all unreachable from a fresh demo database.
   *
   * Doc shapes and ids are exactly the ones recordSwipe/sendMessage write, so
   * seeded history is indistinguishable from history the user made.
   * @param {Object} users the user map just written, keyed by uid
   * @param {number} stamp epoch ms used as "now"
   * @param {boolean} force overwrite relationships that are already stored
   * @returns {void}
   */
  function seedRelationships(users, stamp, force) {
    // Only meaningful when the bundled demo account is actually present.
    if (!isPlainObject(users) || !users[DEMO_UID]) return;
    const likes = Array.isArray(ZC.SEED_INBOUND_LIKES) ? ZC.SEED_INBOUND_LIKES : [];
    const conversations = Array.isArray(ZC.SEED_CONVERSATIONS) ? ZC.SEED_CONVERSATIONS : [];
    if (!likes.length && !conversations.length) return;

    const swipes = readSwipes();
    const matches = readMatches();
    const messages = readMessages();
    let touchedSwipes = false;
    let touchedMatches = false;
    let touchedMessages = false;

    /** Write one swipe unless it is already there (a re-seed never clobbers). */
    function putSwipe(from, to, action, createdAt) {
      const id = swipeId(from, to);
      if (!force && swipes[id]) return;
      swipes[id] = { id: id, from: String(from), to: String(to), action: normalizeAction(action), createdAt: createdAt };
      touchedSwipes = true;
    }

    // People who liked the demo account and are waiting on an answer: they
    // still sit in the deck, so any of them is one right swipe from a match.
    likes.forEach(function (like) {
      if (!isPlainObject(like) || !like.from || like.from === DEMO_UID) return;
      if (!users[like.from]) return;
      putSwipe(like.from, DEMO_UID, like.action, offsetIso(stamp, like.offsetHours));
    });

    conversations.forEach(function (convo) {
      if (!isPlainObject(convo)) return;
      const other = String(convo.with || '');
      if (!other || other === DEMO_UID || !users[other]) return;
      const matchedAt = offsetIso(stamp, convo.matchedOffsetHours);

      // A match only exists because both sides swiped right, so write both.
      putSwipe(DEMO_UID, other, 'like', matchedAt);
      putSwipe(other, DEMO_UID, 'like', matchedAt);

      const raw = Array.isArray(convo.messages) ? convo.messages : [];
      const docs = [];
      raw.forEach(function (message, index) {
        if (!isPlainObject(message)) return;
        const body = normalizeText(message.text);
        if (!body) return;
        docs.push({
          id: newMessageId(index),
          from: message.from === DEMO_UID ? DEMO_UID : other,
          text: body,
          createdAt: offsetIso(stamp, message.offsetHours)
        });
      });
      // The bundled list is oldest first; sort anyway so a stray offset cannot
      // hand the chat view a backwards conversation.
      docs.sort(function (a, b) { return (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0); });
      const last = docs.length ? docs[docs.length - 1] : null;

      const matchId = pairId(DEMO_UID, other);
      if (force || !matches[matchId]) {
        const unread = {};
        unread[other] = 0;
        unread[DEMO_UID] = trailingUnread(docs, DEMO_UID);
        matches[matchId] = {
          id: matchId,
          users: [DEMO_UID, other].sort(),
          createdAt: matchedAt,
          lastMessage: last ? last.text : null,
          lastMessageAt: last ? last.createdAt : null,
          unread: unread
        };
        touchedMatches = true;
      }

      const stored = messages[matchId];
      if (docs.length && (force || !Array.isArray(stored) || !stored.length)) {
        messages[matchId] = docs;
        touchedMessages = true;
      }
    });

    if (touchedSwipes) writeSwipes(swipes);
    if (touchedMatches) writeMatches(matches);
    if (touchedMessages) writeMessages(messages);
  }

  /**
   * Seed the demo database from ZC.SEED_PROFILES, plus the relationships in
   * ZC.SEED_INBOUND_LIKES and ZC.SEED_CONVERSATIONS.
   * @param {boolean} [force=false] wipe and re-seed even if already seeded
   * @returns {Promise<boolean>} true when seeding ran
   */
  async function demoSeed(force) {
    const flag = readJson(KEYS.seeded, null);
    const alreadySeeded = isPlainObject(flag) && flag.version === SEED_VERSION;
    if (alreadySeeded && !force) return false;

    const seeds = Array.isArray(ZC.SEED_PROFILES) ? ZC.SEED_PROFILES : [];
    if (!seeds.length && !force) {
      // seed-data.js missing or empty: keep going with an empty database.
      console.warn('[zc.store] No ZC.SEED_PROFILES found — demo mode starts empty.');
    }

    const stamp = Date.now();
    const users = force ? {} : readUsers();
    seeds.forEach(function (seed) {
      const doc = seedToUser(seed, stamp);
      if (!doc) return;
      // Never clobber a real account that happens to share a uid.
      if (!force && users[doc.uid]) return;
      users[doc.uid] = doc;
    });

    writeUsers(users);
    // Same pass, same timestamp: the demo account gets its history immediately.
    seedRelationships(users, stamp, !!force);
    writeJson(KEYS.seeded, { version: SEED_VERSION, at: new Date(stamp).toISOString(), count: seeds.length });
    return true;
  }

  /**
   * The documents of the accounts made in this browser, ready to survive a
   * demo reset. The seed rebuilds every account it has a record of, and
   * resetDemo puts these back only where it has none. auth.js's credential
   * vault is what says which they are; this only ever reads it.
   *
   * Each keeps its name, profile, preferences, plan and blocks. Its learned
   * weights and today's usage start again, because they count swipes, and the
   * reset deletes every swipe — the seed starts the demo account's the same way.
   * @returns {Object} uid → UserDoc
   */
  function createdAccounts() {
    const vault = readJson(CREDENTIALS_KEY, {});
    const users = readUsers();
    const kept = {};
    if (!isPlainObject(vault) || !isPlainObject(users)) return kept;
    Object.keys(vault).forEach(function (email) {
      const uid = isPlainObject(vault[email]) ? vault[email].uid : null;
      if (typeof uid !== 'string' || !isPlainObject(users[uid])) return;
      const doc = cloneDeep(users[uid]);
      doc.learning = cloneDeep(DEFAULT_USER.learning);
      doc.usage = normalizeUsage({ date: todayKey() });
      kept[uid] = doc;
    });
    return kept;
  }

  const demoAdapter = {
    mode: 'demo',

    async init() {
      await demoSeed(false);
      return true;
    },

    async getUser(uid) {
      if (!uid) return null;
      const users = readUsers();
      return users[uid] ? normalizeUser(users[uid]) : null;
    },

    async createUser(uid, partial) {
      const users = readUsers();
      const existing = users[uid];
      const stamp = nowIso();
      const user = normalizeUser(deepMerge(existing || {}, partial || {}));
      user.uid = String(uid);
      user.createdAt = (existing && existing.createdAt) || stamp;
      user.updatedAt = stamp;
      user.lastActiveAt = stamp;
      user.usage = normalizeUsage({ date: todayKey() });
      users[user.uid] = user;
      // The Firestore adapter rejects when this write cannot land, and every caller
      // already has the branch — auth.js falls back to an in-memory document,
      // profile.js and settings.js surface the error. Returning the object anyway made
      // those branches dead in demo mode and reported a profile save, a plan change and
      // a block as stored when none of them were.
      if (!writeUsers(users)) throw new Error('That change could not be saved.');
      return cloneDeep(user);
    },

    async updateUser(uid, patch) {
      const users = readUsers();
      const base = users[uid] || missingUserBase(uid);
      const user = normalizeUser(deepMerge(base, patch || {}));
      user.uid = String(uid);
      user.updatedAt = nowIso();
      users[user.uid] = user;
      // See createUser above.
      if (!writeUsers(users)) throw new Error('That change could not be saved.');
      return cloneDeep(user);
    },

    async setLastActive(uid, iso) {
      const users = readUsers();
      if (!users[uid]) return false;
      users[uid].lastActiveAt = iso;
      return writeUsers(users);
    },

    async setLearning(uid, learning) {
      const users = readUsers();
      if (!users[uid]) return false;
      // Replaced, never merged: pruning a slug out of the affinity map is a
      // real edit, and a merge would put it straight back.
      users[uid].learning = cloneDeep(learning || {});
      return writeUsers(users);
    },

    async listCandidates(uid, options) {
      const limit = Math.max(1, Number((options || {}).limit) || DEFAULT_CANDIDATE_LIMIT);
      const users = readUsers();
      const swipes = readSwipes();
      const me = users[uid] ? normalizeUser(users[uid]) : null;
      const swiped = swipedSet(Object.keys(swipes).map(function (key) { return swipes[key]; }), uid);
      const myBlocks = me ? me.blocked : [];
      const out = [];
      Object.keys(users).forEach(function (key) {
        if (key === uid) return;
        if (swiped[key]) return;
        const candidate = normalizeUser(users[key]);
        if (myBlocks.indexOf(key) !== -1) return;
        if (candidate.blocked.indexOf(uid) !== -1) return;
        out.push(candidate);
      });
      const newestFirst = function (a, b) {
        return (Date.parse(b.lastActiveAt || 0) || 0) - (Date.parse(a.lastActiveAt || 0) || 0);
      };
      // The cut at `limit` is the deck's places, as the Firestore walk's is, and
      // it went the same way: to the newest, whatever the engine would do with
      // them. Given the walk's population, sixty people in New York newer than
      // five in Portland, it returned the sixty, and the deck the engine ranked
      // from them was empty. Everyone `takesPlace` refuses still comes back while
      // there is room, because this adapter leaves eligibility to the engine
      // (tests/data-store.test.js holds it to that), but behind everyone it
      // accepts, so never in one of their places.
      const placed = [];
      const behind = [];
      out.sort(newestFirst).forEach(function (candidate) {
        (!me || takesPlace(me, candidate) ? placed : behind).push(candidate);
      });
      return placed.concat(behind).slice(0, limit).sort(newestFirst);
    },

    async getSwipes(uid) {
      // Strict, like getMatches and getMessages: the data export is the app's
      // only caller of all three, and it writes what they return into a file as
      // the whole record.
      const swipes = readMapOrThrow(KEYS.swipes, 'swipes');
      return Object.keys(swipes)
        .map(function (key) { return swipes[key]; })
        .filter(function (swipe) { return isPlainObject(swipe) && swipe.from === uid; })
        .sort(function (a, b) {
          return (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0);
        })
        .map(cloneDeep);
    },

    async recordSwipe(fromUid, toUid, action, count) {
      const act = normalizeAction(action);
      const swipes = readSwipes();
      const id = swipeId(fromUid, toUid);
      const existing = isPlainObject(swipes[id]) ? swipes[id] : null;

      // Mirror the Firestore adapter, where the rules make swipes create-or-delete only:
      // an already-recorded decision stands, re-recording it writes no swipe, and the
      // answer says so through `decidedEarlier`. The match check below still runs on
      // the decision that stands.
      let effective = act;
      if (existing) {
        effective = normalizeAction(existing.action);
      } else {
        swipes[id] = {
          id: id,
          from: fromUid,
          to: toUid,
          action: act,
          createdAt: nowIso()
        };
        // Thrown, not ignored, and thrown BEFORE the try below so it is not marked
        // `swipeStored` — which is what makes the deck put the card back, exactly as
        // it does when the Firestore adapter's `set` rejects.
        //
        // `writeJson` catches its own failures: it detects a full quota, warns, calls
        // `warnStorageOnce` and returns false. Nothing here throws. So ignoring this
        // boolean meant that when demo storage was full, `recordSwipe` resolved
        // normally, `demoMatchFor` then read the in-memory map — which does hold the
        // un-persisted swipe — found the reciprocal like, and answered
        // `{matched: true, created: true}` for a match that was never written either.
        // The two adapters answered a storage failure in opposite ways.
        if (!writeSwipes(swipes)) throw new Error('That swipe could not be saved.');
        // Its count with it, in the same run; see the Firestore adapter's.
        if (count) bumpDemoUsage(fromUid, count, 1);
        // Before the early returns below, because a one-sided like is exactly
        // the write the who-liked-you badge is watching for and most swipes
        // never reach the match-creation path at the bottom.
        pollAll();
      }

      // Same contract as the Firestore adapter: everything from here on runs AFTER
      // the swipe is stored, so a failure in it must not read as "the swipe is lost"
      // — a caller that read it that way would put the card back over a decision
      // already recorded, and the rules forbid overwriting one.
      try {
        const outcome = demoMatchFor(fromUid, toUid, effective, swipes);
        return existing ? decidedEarlier(outcome, effective) : outcome;
      } catch (err) {
        throw storedSwipeFailure(err, existing ? effective : null);
      }
    },


    /**
     * Finish a match check that was started and never answered.
     *
     * Delegates to the adapter's own — and only — match-creating path, so the
     * block handling, the id convention, the document shape, create-if-absent
     * and the deliberate silence on a refusal are all inherited rather than
     * written a second time. A second writer of the match shape is exactly the
     * divergence this file has been burned by.
     *
     * The swipe is READ rather than taken on trust from the note. The rules
     * prove only that the other person liked me and never look at my side, so a
     * note that outlived its swipe — a rewind on another device, a swipe write
     * that never landed — would be a server-permitted resurrection. A stored
     * `pass` falls out for free: the match path returns `{matched:false}` for a
     * non-positive action.
     * @param {string} fromUid the swiper
     * @param {string} toUid the person swiped on
     * @returns {Promise<{matched:boolean, matchId:string|null, created:boolean}>}
     */
    async finishMatchCheck(fromUid, toUid) {
      const swipes = readSwipes();
      const mine = swipes[swipeId(fromUid, toUid)];
      if (!isPlainObject(mine)) return { matched: false, matchId: null, created: false };
      return demoMatchFor(fromUid, toUid, normalizeAction(mine.action), swipes);
    },
    async undoSwipe(fromUid, toUid) {
      // The same refusal the Firebase adapter makes, for the same reason, and
      // stated here rather than shared because the two adapters diverging
      // quietly is the failure this project keeps finding in itself.
      //
      // localStorage has no compare-and-swap, so this is a check followed by a
      // write and cannot be anything else. The match is therefore read last,
      // immediately before the write, leaving the smallest window a second tab
      // could land a reciprocal like in — and the check stays unconditional:
      // moving it inside `if (swipes[id])` would narrow the window by one more
      // read at the cost of answering `ok: true` for a matched pair whose
      // swipe row is already gone, which would put their card back on the deck.
      // What survives the window is bounded and destroys nothing: the match and
      // its messages are no longer deleted by this function at all, so the
      // worst outcome is a swipe row removed a moment late. README's
      // Limitations section says so out loud.
      const swipes = readSwipes();
      const id = swipeId(fromUid, toUid);
      const matches = readMatches();
      if (matches[pairId(fromUid, toUid)]) return { ok: false, reason: 'matched' };
      if (swipes[id]) {
        delete swipes[id];
        writeSwipes(swipes);
        // An answered like becomes unanswered again, which the badge counts.
        pollAll();
      }
      return { ok: true };
    },

    async getLikesReceived(uid) {
      // A store that could not be read rejects, as a failed query does on the
      // Firestore side — and matches.js hides a panel that cannot load rather
      // than telling somebody nobody liked them.
      const pending = pendingLikers(uid);
      if (!Array.isArray(pending)) throw pending.fault;
      return pending;
    },

    async countLikesReceived(uid) {
      const pending = pendingLikers(uid);
      if (!Array.isArray(pending)) throw pending.fault;
      return pending.length;
    },

    async getMatches(uid) {
      // The accounts stay forgiving: they only lend each view a name and a face.
      const users = readUsers();
      const matches = readMapOrThrow(KEYS.matches, 'matches');
      // `publicFace`, not the stored document. This used to hand `toMatchView`
      // the other person's whole private record — address, birthdate, block
      // list — from the same facade method whose Firestore half can only ever
      // read `discovery/{uid}`. The live list had been fixed for exactly that;
      // this, beside it, had not.
      return Object.keys(matches)
        .map(function (key) { return matches[key]; })
        .filter(function (match) { return isPlainObject(match) && Array.isArray(match.users) && match.users.indexOf(uid) !== -1; })
        .map(function (match) { return toMatchView(match, uid, publicFace(users[otherOf(match, uid)])); })
        .sort(byRecency);
    },

    async getMatch(matchId, uid) {
      const matches = readMatches();
      const match = matches[matchId];
      if (!isPlainObject(match)) return null;
      const viewer = uid || currentUid() || (Array.isArray(match.users) ? match.users[0] : null);
      const users = readUsers();
      // The same projection `getMatches` applies, for the same reason.
      return toMatchView(match, viewer, publicFace(users[otherOf(match, viewer)]));
    },

    async unmatch(matchId, uid) {
      const matches = readMatches();
      const match = matches[matchId];
      if (!match) return { ok: true, removed: false };
      if (uid && Array.isArray(match.users) && match.users.indexOf(uid) === -1) {
        throw new Error('You are not part of that match.');
      }
      // The pass that replaces the like of the person ending it, first, as the
      // Firestore adapter records it and for its reasons: a like left under a
      // deleted match is a mutual pair that recordSwipe and finishMatchCheck
      // write the match for again. Checked, unlike the deletes below, because it
      // grows the store when there was no swipe to replace, and a throw here has
      // changed nothing yet. A stored match that names nobody else is corrupt,
      // and gets no pass aimed at a uid it does not have.
      const other = uid ? otherOf(match, uid) : null;
      if (other && other !== uid) {
        const swipes = readSwipes();
        const id = swipeId(uid, other);
        swipes[id] = { id: id, from: uid, to: other, action: 'pass', createdAt: nowIso() };
        if (!writeSwipes(swipes)) throw new Error('That match could not be ended.');
      }
      delete matches[matchId];
      writeMatches(matches);
      const messages = readMessages();
      if (messages[matchId]) {
        delete messages[matchId];
        writeMessages(messages);
      }
      pollAll();
      return { ok: true, removed: true };
    },

    async getMessages(matchId, options) {
      const limit = Math.max(1, Number((options || {}).limit) || DEFAULT_MESSAGE_LIMIT);
      const all = readMapOrThrow(KEYS.messages, 'messages');
      const list = Array.isArray(all[matchId]) ? all[matchId] : [];
      return cloneDeep(list.slice(Math.max(0, list.length - limit)));
    },

    async sendMessage(matchId, fromUid, text) {
      const body = normalizeText(text);
      if (!body) throw new Error('Message cannot be empty.');
      const matches = readMatches();
      const match = matches[matchId];
      if (!isPlainObject(match)) throw new Error('That conversation no longer exists.');

      const message = { id: newMessageId(0), from: fromUid, text: body, createdAt: nowIso() };
      const all = readMessages();
      if (!Array.isArray(all[matchId])) all[matchId] = [];
      all[matchId].push(message);
      // Before the denormalisation, deliberately: a message that was not stored must not
      // leave its own preview and unread count on the match. `matches.js` puts the typed
      // text back in the composer from its catch, which is the only way the words are not
      // lost — resolving normally clears the composer and destroys them.
      if (!writeMessages(all)) throw new Error('That message could not be sent.');

      // Denormalise the preview + unread counter onto the match.
      const other = otherOf(match, fromUid);
      match.lastMessage = body;
      match.lastMessageAt = message.createdAt;
      if (!isPlainObject(match.unread)) match.unread = {};
      match.unread[other] = (Number(match.unread[other]) || 0) + 1;
      match.unread[fromUid] = Number(match.unread[fromUid]) || 0;
      writeMatches(matches);

      // Our own tab gets no storage event, so nudge listeners directly.
      pollAll();
      return cloneDeep(message);
    },

    listenMessages(matchId, cb) {
      return listen({
        cb: cb,
        clone: true,
        snapshot: function () {
          const all = readMessages();
          return Array.isArray(all[matchId]) ? all[matchId] : [];
        },
        signature: messagesSignature
      });
    },

    listenMatches(uid, cb, onError) {
      return listen({
        cb: cb,
        onError: onError,
        snapshot: function () {
          const read = readJsonResult(KEYS.matches, {});
          if (!read.ok) return { fault: read.err || new Error('The stored matches could not be read.') };
          return matchRows(isPlainObject(read.value) ? read.value : {}, uid);
        },
        signature: function (value) {
          return isPlainObject(value) && value.fault ? 'fault' : rowsSignature(value);
        }
      });
    },

    listenLikesReceived(uid, cb, onError) {
      // The same terminal failure `listenMatches` reports, for the same reason:
      // `pendingLikers` reads through the forgiving helpers, which turn an
      // unreadable store into an empty one, so a broken store used to arrive here
      // as a count of zero — a badge saying "nobody liked you" because it could
      // not look. The Firestore side now says when its stream dies; this side
      // has to fail the same way, or the two adapters lie in opposite directions.
      return listen({
        cb: cb,
        onError: onError,
        snapshot: function () {
          const pending = pendingLikers(uid);
          return Array.isArray(pending) ? pending.length : pending;
        },
        signature: function (value) {
          return isPlainObject(value) && value.fault ? 'fault' : String(value);
        }
      });
    },

    async markRead(matchId, uid) {
      const matches = readMatches();
      const match = matches[matchId];
      if (!isPlainObject(match)) return false;
      if (!isPlainObject(match.unread)) match.unread = {};
      if (!match.unread[uid]) {
        match.unread[uid] = 0;
        return true;
      }
      match.unread[uid] = 0;
      writeMatches(matches);
      // Our own tab gets no storage event, so nudge listeners directly — the
      // badge is watching this number and should not wait for the next tick.
      pollAll();
      return true;
    },

    async bumpUsage(uid, field, by) {
      return bumpDemoUsage(uid, field, by);
    },

    async reportUser(fromUid, aboutUid, reason, details) {
      const report = shapeReport(fromUid, aboutUid, reason, details);
      // Same deterministic id convention as the Firestore adapter: one report
      // per (reporter, subject) pair, first filing wins.
      report.id = swipeId(fromUid, aboutUid);
      const reports = readReports();
      if (reports[report.id]) return { ok: true, id: report.id, duplicate: true };
      reports[report.id] = report;
      // A safety report is the worst thing in this file to confirm falsely. The
      // Firestore adapter rethrows when the write is refused; this one returned
      // `{ ok: true }` and the modal said the report had been filed.
      if (!writeReports(reports)) throw new Error('That report could not be filed.');
      return { ok: true, id: report.id, duplicate: false };
    },

    async getMyReports(uid) {
      // Not the forgiving readReports: read as `{}`, a store that could not be
      // read came out as an empty list, which the settings page states as "You
      // have not reported anyone." — on the one panel a report can be retracted
      // from, while the report is still filed.
      const reports = readMapOrThrow(KEYS.reports, 'reports');
      return Object.keys(reports)
        .map(function (key) { return reports[key]; })
        .filter(function (report) { return isPlainObject(report) && report.from === uid; })
        .sort(function (a, b) {
          return (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0);
        })
        .map(cloneDeep);
    },

    async retractReport(fromUid, aboutUid) {
      // Strict for the reason getMyReports is: read through the forgiving
      // helper, a store that could not be read was "no such report", so this
      // answered {removed: false} and the settings page said the report "had
      // already been removed" while it was still filed. The Firestore adapter
      // lets the failure through, and store-tests/specs/14-reports pins that.
      const reports = readMapOrThrow(KEYS.reports, 'reports');
      const id = swipeId(fromUid, aboutUid);
      if (!reports[id]) return { ok: true, removed: false };
      delete reports[id];
      writeReports(reports);
      return { ok: true, removed: true };
    },

    async getPublicProfile(uid) {
      // Demo mode has no separate projection — the stored doc is the profile —
      // shown on the terms the rules show a projection (see `faceShown`).
      if (!faceShown(readUsers(), currentUid(), uid)) return null;
      return demoAdapter.getUser(uid);
    },

    async getPublicProfiles(uids) {
      // The list form, for `resolveProfiles`, in one read of the store for the
      // whole list. Like the method above it serves the stored document, and
      // `resolveProfiles` applies the projection to what comes back. The
      // Firestore adapter's version takes an option about its face cache, and
      // there is no cache here to file in.
      const users = readUsers();
      const viewer = currentUid();
      const out = {};
      (uids || []).forEach(function (uid) {
        if (uid && users[uid] && faceShown(users, viewer, uid)) out[uid] = normalizeUser(users[uid]);
      });
      return out;
    },

    async deleteAccountData(uid) {
      // Swipes in both directions, matches (and their messages) either way,
      // then the account document itself — mirroring the Firestore adapter.
      // Inbound, that means likes: the Firestore adapter cannot find a pass aimed
      // at the account, because the rules keep a pass private to its author, so
      // a pass stays with whoever made it there and stays here too.
      const swipes = readSwipes();
      Object.keys(swipes).forEach(function (id) {
        const swipe = swipes[id];
        if (swipe && (swipe.from === uid || (swipe.to === uid && isPositive(swipe.action)))) delete swipes[id];
      });
      writeSwipes(swipes);

      const matches = readMatches();
      const messages = readMessages();
      Object.keys(matches).forEach(function (id) {
        const match = matches[id];
        if (match && Array.isArray(match.users) && match.users.indexOf(uid) !== -1) {
          delete matches[id];
          delete messages[id];
        }
      });
      writeMatches(matches);
      writeMessages(messages);

      // Reports the account filed carry its uid; reports about it stay, the
      // same way the Firestore queue retains them for review.
      const reports = readReports();
      Object.keys(reports).forEach(function (id) {
        if (reports[id] && reports[id].from === uid) delete reports[id];
      });
      writeReports(reports);

      const users = readUsers();
      delete users[uid];
      writeUsers(users);
      pollAll();
      return true;
    },

    async seedDemo(force) {
      return demoSeed(!!force);
    },

    async resetDemo() {
      // Taken before `users` goes. They used to go with it, and Settings'
      // "Accounts you created stay signed up" was untrue: the seed has no
      // document for them, so the next load dropped the session as pointing at
      // a deleted account, and signing in again made a blank one, with no name.
      const kept = createdAccounts();
      [KEYS.users, KEYS.swipes, KEYS.matches, KEYS.messages, KEYS.reports, KEYS.seeded].forEach(removeKey);
      await demoSeed(true);
      // Only into places the seed left empty. auth.js vaults no uid the seed
      // uses, but the vault is only localStorage, and an entry naming a seeded
      // account must not put back the document the reset was asked to rebuild.
      const users = readUsers();
      const added = Object.keys(kept).filter(function (uid) { return !users[uid]; });
      added.forEach(function (uid) { users[uid] = kept[uid]; });
      if (added.length) writeUsers(users);
      pollAll();
      return true;
    },

    async exportDemo() {
      return {
        version: SEED_VERSION,
        exportedAt: nowIso(),
        mode: 'demo',
        users: readUsers(),
        swipes: readSwipes(),
        matches: readMatches(),
        messages: readMessages(),
        reports: readReports()
      };
    },

    async importDemo(json) {
      let data = json;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch (err) {
          throw new Error('That file is not valid JSON.');
        }
      }
      if (!isPlainObject(data) || !isPlainObject(data.users)) {
        throw new Error('That export does not contain any users.');
      }
      writeUsers(data.users);
      writeSwipes(isPlainObject(data.swipes) ? data.swipes : {});
      writeMatches(isPlainObject(data.matches) ? data.matches : {});
      writeMessages(isPlainObject(data.messages) ? data.messages : {});
      writeReports(isPlainObject(data.reports) ? data.reports : {});
      writeJson(KEYS.seeded, { version: SEED_VERSION, at: nowIso(), count: Object.keys(data.users).length });
      pollAll();
      return true;
    }
  };

  /**
   * Build the `{ [uid]: true }` set of everyone `uid` has already swiped.
   * @param {Array} swipes swipe docs
   * @param {string} uid the swiper
   * @returns {Object}
   */
  function swipedSet(swipes, uid) {
    const set = {};
    (swipes || []).forEach(function (swipe) {
      if (isPlainObject(swipe) && swipe.from === uid && swipe.to) set[swipe.to] = true;
    });
    return set;
  }

  function otherOf(match, uid) {
    const users = Array.isArray(match.users) ? match.users : [];
    for (let i = 0; i < users.length; i += 1) {
      if (users[i] !== uid) return users[i];
    }
    return users[0] || null;
  }

  /**
   * Mutual gender and age eligibility, mirroring the matching engine's hard
   * filters (an empty `interestedIn` means open to all; a missing age on the
   * viewer never excludes anyone). Used only to keep pagination from spending
   * its budget on profiles the engine would reject anyway.
   * @param {Object} a one user
   * @param {Object} b the other
   * @returns {boolean} true when neither side's gender/age filters exclude the other
   */
  function mutuallyEligible(a, b) {
    function open(user, candidate) {
      const wants = user.preferences && Array.isArray(user.preferences.interestedIn)
        ? user.preferences.interestedIn : [];
      const gender = candidate.profile && candidate.profile.gender;
      if (wants.length && gender && wants.indexOf(gender) === -1) return false;
      const age = candidate.profile ? num(candidate.profile.age) : null;
      if (age !== null && user.preferences) {
        const lo = num(user.preferences.ageMin);
        const hi = num(user.preferences.ageMax);
        if (lo !== null && age < lo) return false;
        if (hi !== null && age > hi) return false;
      }
      return true;
    }
    return open(a, b) && open(b, a);
  }

  /**
   * Whether a candidate may take one of the deck's places: they pass the
   * mutual gender/age filter above, and the engine's distance filter does not
   * drop them.
   *
   * Distance used to stay with the engine, and it was the one filter the deck
   * could not leave there: both adapters stop at `limit` candidates, and the
   * engine drops a hard fail without anything taking its place. So the places
   * went to whoever was newest, near or far. Measured against the emulator
   * under the real rules: a viewer in Portland with a 50 km limit, sixty
   * eligible people in New York active more recently than five in Portland.
   * The walk returned the sixty, the engine dropped all sixty, and the deck
   * said "You have seen every profile that fits your filters" while the five
   * were on the page it had just read. "Check again" returned the same sixty,
   * because nobody hidden this way is ever swiped.
   *
   * The engine is asked, rather than copied here as the gender/age filter is,
   * so the two cannot disagree about who is too far. Without it, distance stays
   * with the engine as it did before; dashboard.js, the one caller of
   * `listCandidates`, does not start without it.
   * @param {Object} me the viewer
   * @param {Object} candidate the person considered
   * @returns {boolean} true when neither filter rules them out
   */
  function takesPlace(me, candidate) {
    if (!mutuallyEligible(me, candidate)) return false;
    const engine = ZC.matching;
    return !(engine && typeof engine.tooFar === 'function' && engine.tooFar(me, candidate));
  }

  /**
   * Validate and shape a user report. Throws on anything malformed so a bad
   * report never reaches storage in either adapter.
   * @param {string} fromUid the reporter
   * @param {string} aboutUid the account being reported
   * @param {string} reason one of REPORT_REASONS
   * @param {string} [details] optional free text, capped at 500 chars
   * @returns {Object} the report document (without an id)
   */
  function shapeReport(fromUid, aboutUid, reason, details) {
    if (!fromUid || !aboutUid) throw new Error('A report needs both accounts.');
    if (fromUid === aboutUid) throw new Error('You cannot report yourself.');
    if (REPORT_REASON_SLUGS.indexOf(reason) === -1) throw new Error('Pick a reason for the report.');
    const text = String(details || '').trim().slice(0, REPORT_DETAILS_MAX);
    return {
      from: String(fromUid),
      about: String(aboutUid),
      reason: reason,
      details: text,
      createdAt: nowIso()
    };
  }

  /**
   * What one account may see of another: the discovery projection, filled out
   * to the UserDoc shape a MatchView carries.
   *
   * The Firestore adapter has nothing else to hand over — the only copy of
   * another person it can read is `discovery/{uid}` — and the demo adapter,
   * which stores whole documents, has to make it. Composed here once, for
   * `resolveProfiles` in both modes and for the demo adapter's `getMatches`
   * and `getMatch`, so the live list and the polled one cannot disagree about
   * it a key at a time.
   * @param {Object} doc a UserDoc or a discovery document, or nothing
   * @returns {Object|null} the public face, or null for a missing account
   */
  function publicFace(doc) {
    return doc ? normalizeUser(projectDiscovery(normalizeUser(doc))) : null;
  }

  /**
   * Shape a stored match into the MatchView pages render.
   * @param {Object} match MatchDoc
   * @param {string} uid the viewer
   * @param {Object} otherDoc the other participant's UserDoc (may be missing)
   * @returns {Object} MatchView
   */
  function toMatchView(match, uid, otherDoc) {
    const otherUid = otherOf(match, uid);
    const unread = isPlainObject(match.unread) ? Number(match.unread[uid]) || 0 : 0;
    return {
      matchId: match.id || pairId(uid, otherUid),
      otherUid: otherUid,
      other: otherDoc ? normalizeUser(otherDoc) : placeholderUser(otherUid),
      createdAt: match.createdAt || null,
      lastMessage: match.lastMessage || null,
      lastMessageAt: match.lastMessageAt || null,
      unread: unread
    };
  }

  /**
   * The inverse of `matchRow`: a live badge row put back into the MatchDoc shape
   * `toMatchView` consumes.
   *
   * Its whole reason for existing is that `toMatchView` stays the ONLY function
   * that ever builds a MatchView. Composing a view by hand from a row would be
   * two lines shorter and is the mistake: an object literal with the same fields
   * in a different order passes `assert.deepStrictEqual` while being a different
   * object to anything that iterates keys. Round-tripping through the one builder
   * is what makes "the live list delivers what getMatches delivers" a fact rather
   * than a resemblance.
   * @param {Object} row a matchRow, whose `unread` is the viewer's own count
   * @param {string} uid the viewer
   * @returns {Object} a MatchDoc-shaped object
   */
  function rowAsMatch(row, uid) {
    const unread = {};
    unread[uid] = Math.max(0, Number(row.unread) || 0);
    return {
      id: row.id,
      users: Array.isArray(row.users) ? row.users.slice() : [],
      createdAt: row.createdAt || null,
      lastMessage: row.lastMessage === undefined ? null : row.lastMessage,
      lastMessageAt: row.lastMessageAt || null,
      unread: unread
    };
  }

  /* ------------------------------------------------------------------------
     6. Firestore adapter
     ------------------------------------------------------------------------ */

  function db() {
    if (!ZC.firebase || !ZC.firebase.db) throw new Error('Firestore is not available.');
    return ZC.firebase.db;
  }

  /** FieldValue.increment when the SDK exposes it, else null. */
  function fieldValue() {
    if (typeof firebase === 'undefined' || !firebase.firestore || !firebase.firestore.FieldValue) return null;
    return firebase.firestore.FieldValue;
  }

  /** FieldPath.documentId() when the SDK exposes it, else null. */
  function documentIdPath() {
    if (typeof firebase === 'undefined' || !firebase.firestore || !firebase.firestore.FieldPath) return null;
    if (typeof firebase.firestore.FieldPath.documentId !== 'function') return null;
    return firebase.firestore.FieldPath.documentId();
  }

  function docToUser(snap) {
    if (!snap || !snap.exists) return null;
    const data = snap.data() || {};
    data.uid = data.uid || snap.id;
    return normalizeUser(data);
  }

  /**
   * Refuse a query answer the server did not give. Offline, `get()` does not
   * fail: it answers from the local cache, and with no persistence enabled that
   * holds only what this page has read or written itself. Measured against the
   * emulator with the network disabled: a filed report, five swipes and a match,
   * none of them read by this client before, all came back as nothing at all.
   * For a list whose emptiness somebody is shown as a fact, or that account
   * deletion takes for everything there is to delete, that answer has to be a
   * failure.
   * @param {Object} snap a QuerySnapshot
   * @param {string} what what was being read, for the error
   * @returns {Object} the same snapshot, when it came from the server
   */
  function fromServer(snap, what) {
    if (snap && snap.metadata && snap.metadata.fromCache) {
      const offline = new Error(what + ' could not be fetched: the server was not reached.');
      offline.code = 'unavailable';
      throw offline;
    }
    return snap;
  }

  /**
   * Delete a list of document refs in write batches (Firestore caps a batch
   * at 500 operations).
   * @param {Array} refs document references
   * @returns {Promise<void>}
   */
  async function batchDelete(refs) {
    for (let i = 0; i < refs.length; i += 400) {
      const batch = db().batch();
      refs.slice(i, i + 400).forEach(function (ref) { batch.delete(ref); });
      await batch.commit();
    }
  }

  /**
   * Whether a Firestore rejection is the rules refusing the write.
   *
   * The code, and only the code. This also matched the *message* at first —
   * belt and braces for a rejection that arrived wrapped or from some future
   * SDK — and that is a guess dressed as a fallback: any error text may contain
   * those two words, and a wrapped outage that quoted them would have been
   * swallowed and answered as "no match", which is the one thing the caller
   * must not be told when the write's outcome is unknown.
   *
   * The trade is deliberate and it is not free. If an SDK ever stops setting
   * `code`, a refusal will surface as a failed swipe rather than a quiet
   * no-match. That is the safer direction — a visible wrong answer beats a
   * silent one — and unlike a message change it is a specific, detectable
   * break that the emulator suite would show.
   * @param {*} err a rejection from a Firestore write
   * @returns {boolean}
   */
  function isPermissionDenied(err) {
    if (!err) return false;
    const code = String(err.code || '');
    return code === 'permission-denied' || code === 'firestore/permission-denied';
  }

  /**
   * Remove every message stored under a match's id. firestore.rules lets either
   * person the id names read and delete them with the match document there or
   * gone, so this runs before a match is deleted, where a failure leaves the
   * conversation whole for a retry, and again after, for whatever arrived in
   * between, when the rules refuse anything new (see unmatch).
   * @param {Object} matchRef the match document reference, there or not
   * @returns {Promise<void>}
   */
  async function deleteMatchMessages(matchRef) {
    for (;;) {
      // The server's answer, never the cache's (see fromServer). An empty
      // answer from the cache had the caller delete the match over messages
      // this page had never read, and nothing in the app looks under a match
      // that has gone but account deletion and an unmatch asked for again.
      // unmatch and account deletion both read the conversation here.
      //
      // Oldest first. A page with the conversation open listens to its newest
      // LIVE_MESSAGE_WINDOW messages (listenMessages), and a message deleted
      // out of that window lets the next older one in. This read in id order,
      // and the ids the SDK makes are random, so each batch took messages out
      // of the middle of both people's windows and the server filled them
      // again from further back. Measured in round 31 against the emulators,
      // ending a conversation of 450 messages with it open on both people's
      // pages: the page ending it was handed 96 messages it had never drawn,
      // in two deliveries, and the other page 88, one per delivery, and
      // matches.js announced them as new (see renderMessages there). Taken
      // oldest first, what is left is always the conversation's newest, so an
      // open window only ever loses messages. Not newest first, which deletes
      // the window itself and fills it with the 200 before it: with one
      // listener on 450 messages against the emulator, newest first handed it
      // 250 it had never been handed, id order 95, oldest first none.
      // firestore.rules has required a `createdAt` string on every message
      // since its first version, so this finds what a read in id order
      // finds, and costs the same.
      const snap = fromServer(await matchRef.collection('messages').orderBy('createdAt').limit(200).get(), 'This conversation');
      if (snap.empty) return;
      await batchDelete(snap.docs.map(function (doc) { return doc.ref; }));
      if (snap.size < 200) return;
    }
  }

  /**
   * Whether `uid` is one of the two people a match id names. The id is the two
   * uids sorted and joined with '_', and firestore.rules (inPair) names a pair
   * by exactly two halves, each compared whole, so a uid that is one fragment
   * of a longer id is not one of its pair.
   * @param {string} matchId a match id
   * @param {string} uid an account
   * @returns {boolean}
   */
  function inPairOf(matchId, uid) {
    const halves = String(matchId).split('_');
    return halves.length === 2 && halves.indexOf(uid) !== -1;
  }

  /**
   * deleteMatchMessages for a conversation that has already ended: its match
   * is gone, so whatever this finds was stored before the match's delete, and
   * nothing can be stored after it. The end stands whatever this answers, so
   * a failure is warned about and not thrown; what it could not take stays
   * readable and deletable by both people the id names (see unmatch).
   * @param {Object} matchRef the match document reference, gone
   * @returns {Promise<void>}
   */
  async function lookAfterEnd(matchRef) {
    try {
      await deleteMatchMessages(matchRef);
    } catch (err) {
      console.warn('[zc.store] The match is gone, but its conversation could not be looked at again.', err);
    }
  }

  /**
   * How many conversations account deletion looks under at once, from the
   * pairs its likes name (see deleteAccountData). Each look is its own round
   * trip, one read when there is nothing under the pair, and likes accumulate
   * for as long as an account is used, so one at a time made the wait grow
   * with the account. Eight at a time reads exactly what one at a time did,
   * with few requests in flight from the page.
   */
  const PAIR_LOOKS_AT_ONCE = 8;

  /**
   * Run `work` for each item, at most `width` at a time, in the items' order,
   * and settle only once every one started has settled. The first failure
   * stops it starting any more; those already started run to their end, and
   * then that failure is thrown. So nothing this started is still reading or
   * writing when its caller hears how it went, and a caller that stops at a
   * failure can say what it has and has not done.
   * @param {Array} items what to work through
   * @param {number} width how many at a time, at least one
   * @param {Function} work called with an item; returns a promise
   * @returns {Promise<void>}
   */
  async function fewAtATime(items, width, work) {
    let next = 0;
    let failed = null;
    const lane = async function () {
      while (!failed && next < items.length) {
        const item = items[next];
        next += 1;
        try {
          await work(item);
        } catch (err) {
          if (!failed) failed = { err: err };
        }
      }
    };
    const lanes = [];
    for (let i = 0; i < Math.min(Math.max(1, width), items.length); i += 1) lanes.push(lane());
    await Promise.all(lanes);
    if (failed) throw failed.err;
  }

  /** Round a coordinate to ~1 km precision for the public projection. */
  function roundCoord(value) {
    const n = Number(value);
    return isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }

  /**
   * The public projection of a UserDoc — the only shape other signed-in users
   * can read. `users/{uid}` itself is owner-only: email, birthdate, block
   * lists, usage counters and learned affinities never leave the account.
   * Coordinates are rounded to ~1 km so exact positions are never published.
   * @param {Object} user full UserDoc
   * @returns {Object} discovery document
   */
  /**
   * The five personality axes and nothing else, or null when there are none.
   * @param {*} raw the private profile's personality value
   * @returns {Object|null} a map the discovery rules accept
   */
  function projectPersonality(raw) {
    if (!isPlainObject(raw)) return null;
    const out = {};
    PERSONALITY_AXES.forEach(function (axis) {
      const value = num(raw[axis]);
      if (value !== null) out[axis] = value;
    });
    return out;
  }

  /**
   * The interests the projection may publish: slugs from the vocabulary
   * seed-data.js publishes, which is the list firestore.rules holds
   * `discovery/{uid}` to. The private document is held only to a count and a
   * character total, so without this a profile the rules accept privately
   * could hold a tag they refuse publicly, and updateUser — which writes both in
   * one transaction — would fail the whole save for it. With no table loaded,
   * or an empty one (the profile editor's own failure case), the list goes
   * across as it is, since nothing here could tell a real slug from any other.
   * @param {*} raw the private profile's interests
   * @returns {Array} at most twelve of them
   */
  function projectInterests(raw) {
    const known = ZC.INTEREST_BY_SLUG;
    const list = Array.isArray(raw) ? raw : [];
    const kept = isPlainObject(known) && Object.keys(known).length > 0
      ? list.filter(function (slug) {
        return typeof slug === 'string' && Object.prototype.hasOwnProperty.call(known, slug);
      })
      : list;
    return kept.slice(0, 12);
  }

  /**
   * The activity stamp the projection may publish: the private one, in
   * toISOString()'s shape, unless it is later than now — then now. A missing
   * or unreadable one is now as well. firestore.rules holds the projection's
   * copy to a day past the server's clock and the private one only to a size,
   * so a stamp stored while this device's clock ran more than a day fast would
   * otherwise be refused in every save's projection until real time caught it
   * up. While the clock is still that fast, clamping to it cannot help, and
   * updateUser's second attempt is what lets the save through.
   * @param {*} raw the private document's lastActiveAt
   * @returns {string} an ISO timestamp
   */
  function projectStamp(raw) {
    const iso = toIso(raw);
    const now = nowIso();
    return iso && Date.parse(iso) <= Date.parse(now) ? iso : now;
  }

  function projectDiscovery(user) {
    const p = isPlainObject(user.profile) ? user.profile : {};
    const f = isPlainObject(user.preferences) ? user.preferences : {};
    const location = isPlainObject(p.location) ? {
      label: String(p.location.label || ''),
      lat: roundCoord(p.location.lat),
      lng: roundCoord(p.location.lng)
    } : null;
    return {
      uid: String(user.uid),
      displayName: String(user.displayName || ''),
      profileComplete: !!user.profileComplete,
      lastActiveAt: projectStamp(user.lastActiveAt),
      profile: {
        age: num(p.age),
        gender: p.gender || 'other',
        pronouns: String(p.pronouns || ''),
        bio: String(p.bio || ''),
        photos: Array.isArray(p.photos) ? p.photos.slice(0, 6) : [],
        interests: projectInterests(p.interests),
        // Only the five axes, never whatever else the private map happens to hold.
        // `firestore.rules` closes the key list on both sides of this projection, so
        // copying it across verbatim would let a private document the rules accept
        // produce a public one they refuse — and publishing is best-effort by design
        // (it must never fail the profile save), so the account would simply stop
        // appearing in anybody's deck with nothing said. `lastActiveAt: null` was
        // that same shape.
        personality: projectPersonality(p.personality),
        location: location,
        showAge: p.showAge !== false,
        showDistance: p.showDistance !== false
      },
      preferences: {
        interestedIn: Array.isArray(f.interestedIn) ? f.interestedIn.slice(0, 4) : [],
        ageMin: num(f.ageMin) === null ? 18 : num(f.ageMin),
        ageMax: num(f.ageMax) === null ? 100 : num(f.ageMax),
        maxDistanceKm: num(f.maxDistanceKm) === null ? 500 : num(f.maxDistanceKm),
        discoverable: f.discoverable !== false
      }
    };
  }

  /**
   * Keep the discovery projection in step with the private doc. Best-effort:
   * a failed projection write must never fail the profile save that caused it.
   * @param {Object} user full UserDoc
   * @returns {Promise<void>}
   */
  async function writeDiscovery(user) {
    try {
      await db().collection('discovery').doc(String(user.uid)).set(projectDiscovery(user));
    } catch (err) {
      console.warn('[zc.store] Could not update the discovery profile.', err);
    }
  }

  /**
   * Each account's birthdate, as this page last read or saved its own
   * document.
   *
   * Only the private document holds a birthdate; `discovery/{uid}` holds the
   * age the last save derived from it, and nothing else rewrote that. So a
   * birthday since the last save reached nobody else's deck: a 29-year-old
   * went on being served as 28, and passed a 28-and-under filter, until
   * something next saved their document through `updateUser` (Profile,
   * Settings, Plans, a block). The demo deck reads the private documents,
   * re-derived, so there they were 29 on the day. `setLastActive` is the
   * write path every visit takes (at most once every five minutes, see
   * `touchActive`), and its `discovery/{uid}` update is the one write to the
   * projection that a visit makes when nothing is saved; this is how it
   * knows the age without a read. auth.js loads the account's document
   * through `getUser` (then `createUser` or `updateUser` when it must) before
   * either caller of `touchActive` runs. If that read does not get through,
   * auth.js goes on with an in-memory copy and nothing is noted here: the
   * touch then carries no age, and the projection keeps the one it had.
   */
  const ageOnRecord = {};

  /**
   * Remember the birthdate a read or a save of `users/{uid}` found.
   * @param {string} uid the account
   * @param {Object|null} data the document as stored, before normalizeUser
   * @returns {void}
   */
  function noteAge(uid, data) {
    const p = data && isPlainObject(data.profile) ? data.profile : null;
    if (!uid || !p) return;
    ageOnRecord[uid] = { birthdate: p.birthdate || '' };
  }

  /**
   * The account's age by this device's date, for the presence touch to
   * publish, or null when no birthdate is known or the age it gives is not
   * one the rules accept (18 to 120). Derived as every read derives it
   * (`ageFromStoredBirthdate`), a year saved short included.
   *
   * Every time, and not only when it differs from the age the private
   * document stored. That comparison was what this used to make, and the
   * private copy is one a touch never rewrites: a touch from a device whose
   * date was behind the last save's (a clock running slow, or a second
   * device in a time zone where the birthday has not come yet) published the
   * year before's age, and from then on every visit from a device with the
   * right date derived the age the private copy already held, sent none, and
   * left the wrong one in every other deck until the next save. Sent every
   * time, the touch that put it there is undone by the next one from a
   * device with the right date, for nothing: the field rides in an update
   * the touch makes anyway.
   * @param {string} uid the account
   * @returns {number|null}
   */
  function ageToday(uid) {
    const known = ageOnRecord[uid];
    if (!known || !known.birthdate || !util.ageFromBirthdate) return null;
    const age = ageFromStoredBirthdate(known.birthdate);
    // Inside the bounds discovery's rules put on `age`, or the refusal would
    // take the timestamp down with it.
    if (age === null || age < 18 || age > 120) return null;
    return age;
  }

  /**
   * The last `usage` this page saw stored for each user, by uid. Only read
   * when a bump's transaction failed before its read landed — offline, in
   * practice. Without it the optimistic answer would restart the day at 1 for
   * someone who had already spent twelve likes, which is a worse lie than "the
   * last count we saw, plus this swipe".
   *
   * Remembered here rather than asked of the SDK's cache, which is what this
   * used to do, and which had nothing to answer with on the SDK the pages
   * load. Measured against the emulator: after a server `get()` of
   * users/{uid}, compat 10.12.2 — the version every page loads from gstatic —
   * rejects `get({ source: 'cache' })` with `unavailable`, because its memory
   * cache holds a document only while a listener is attached to it, and
   * nothing in this file listens to users/{uid}. 12.18 and 12.19 answer from
   * the earlier read. The store suite ran on 12.18, so the fallback passed
   * there, while on 10.12.2 the same offline bump answered 1 for someone who
   * had spent twelve. A map depends on no SDK, and lasts as long as that
   * memory cache does here, with no persistence enabled: one page, which in
   * this app is one navigation.
   */
  const knownUsage = new Map();

  /**
   * Remember a usage record this page read from, or committed to, users/{uid}.
   * `getUser` is the read `getUsage`, `canSpend` and `canSpendAll` go through,
   * and a committed bump is newer than any read before it. A copy, because the
   * record itself goes back to the caller (`getUser`'s `user.usage`, the
   * committed bump's return value), and what a caller does to it must not
   * change what the offline answer counts on from.
   * @param {string} uid user id
   * @param {Object|null} usage the stored usage record
   */
  function noteUsage(uid, usage) {
    if (uid && usage) knownUsage.set(String(uid), cloneDeep(usage));
  }

  /* ----------------------------------------------------------------------
     6b. Faces already paid for
     ---------------------------------------------------------------------- */

  /**
   * The public profiles this browser has already read, kept across page loads.
   *
   * `resolveProfiles` memoises faces too, but only for the life of one page,
   * which in this app is one navigation. Opening a conversation and going back
   * to the list is two documents, so it was two full rounds of
   * `discovery/{uid}` reads — N a visit, forever, for people whose names had
   * not changed since the previous visit thirty seconds earlier. At ten
   * conversations and twenty visits a day that is 200 reads per person per day
   * spent re-reading the same ten names, against a 50,000-a-day quota shared by
   * everyone using the deployment.
   *
   * Unlike the shared-stream hub — whose read saving turned out to be the SDK's
   * and not its own — this one is a real bill. Nothing in the Firestore client
   * survives a page load here: offline persistence is not enabled, so each
   * document gets a fresh SDK with an empty memory cache, and the `get()` this
   * skips is a `get()` that would otherwise reach the server and be billed.
   * `store-tests/specs/17-face-cache.store.js` counts it rather than asserting
   * it.
   *
   * Deliberately NOT populated from `listCandidates`, which walks `discovery` in
   * pages of at least sixty and has therefore already paid for every face the
   * deck could seed this with for free. Those are people the viewer has mostly
   * not matched with and mostly never will, and at forty entries seeding them
   * would evict the conversations this exists for on the first deck load. The
   * cache is for faces somebody is actually talking to. The likes panel and the
   * reports list do file the faces they read, but below those: they use the
   * room the conversations leave, and never evict a fresh face that a
   * conversation lookup filed.
   *
   * There is no invalidation hook, and that is a fact about the rules rather
   * than an omission: `discovery/{uid}` is writable only by that account, so
   * every change to a cached face happens on a device this cache does not exist
   * on. The TTL is the only mechanism available, which is exactly why it is one
   * throttle window rather than a day.
   *
   * Two things it deliberately does not do. It does not survive sign-out any
   * differently from `zc.lastTouch` and `zc.pendingMatch`, which also outlive a
   * session on a shared browser; what it holds is only projections any
   * signed-in account may fetch for itself — `fetchProfiles` does not file a
   * paused one, which the rules show only to the accounts that know the
   * person — so the only thing it discloses is which uids this device looked
   * up, the same class those two already accept. And two overlapping fetches
   * each read, merge and write the whole blob, so the loser's entries can be
   * dropped; that costs a read next time and cannot corrupt anything, which is
   * the right way for a cache to lose a race.
   */
  function readFaceCache() {
    const stored = readJson(KEYS.profiles, null);
    if (!isPlainObject(stored) || stored.v !== PROFILE_CACHE_VERSION) return {};
    return isPlainObject(stored.faces) ? stored.faces : {};
  }

  function writeFaceCache(faces) {
    // A bare `setItem` rather than `writeJson`, for `saveLastTouch`'s reason: a
    // failed write here means the next page pays for the faces again, which is
    // the cost this app had before the cache existed. Telling the user "changes
    // will not be saved" about it would be false — nothing of theirs is at stake
    // — and would spend the session's one storage warning on it.
    try {
      window.localStorage.setItem(KEYS.profiles,
        JSON.stringify({ v: PROFILE_CACHE_VERSION, faces: faces }));
    } catch (err) {
      // Nothing to tell anyone, and nothing to remember either: unlike the
      // throttle and the repair log, a cache that cannot be written has no
      // in-memory half worth keeping. `resolveProfiles` already covers the page.
    }
  }

  /**
   * The faces among `uids` that are cached and still fresh.
   * @param {string[]} uids ids being looked up
   * @param {number} now epoch ms
   * @returns {Object} map of uid -> UserDoc-shaped public profile
   */
  function cachedFaces(uids, now) {
    const faces = readFaceCache();
    const out = {};
    uids.forEach(function (uid) {
      const entry = faces[uid];
      if (!isPlainObject(entry) || !isPlainObject(entry.doc)) return;
      const age = now - Number(entry.at);
      // `age >= 0` is the same guard `touchActive` needed: a stamp from the
      // future — a clock corrected backwards, a device that was set wrong when
      // it wrote — makes `age` negative and `age < TTL` true, and the entry
      // never expires again. Treating a future stamp as stale costs one read
      // and can only ever be the safe direction.
      if (!(age >= 0 && age < PROFILE_CACHE_TTL_MS)) return;
      const doc = normalizeUser(entry.doc);
      // The stored document must agree with the key it is filed under. Nothing
      // in the shipped code can write a mismatched pair, which is the point:
      // if one ever appears, serving it would put someone else's name and photo
      // on a conversation, and re-reading it costs one document.
      if (doc.uid !== uid) return;
      out[uid] = doc;
    });
    return out;
  }

  /**
   * File the faces just fetched, evicting beyond PROFILE_CACHE_MAX.
   *
   * Eviction went by age alone, and that was wrong once something other than
   * the conversation list filed faces here. On premium, matches.html draws the
   * likes panel after the list's first delivery, so the likers were filed last
   * and the conversations just before them: with more than forty faces between
   * the two, the panel evicted exactly the faces the list had just paid for,
   * and the next page load paid for them again. Measured in
   * `store-tests/specs/17-face-cache.store.js`: thirty-five conversations and
   * fifteen people waiting lost ten conversation faces, and the next load read
   * those ten again. So what goes is decided by `rankOf` first and age second:
   * an entry that cannot be served now, then a face filed for anything but a
   * conversation, then the oldest conversation faces.
   * @param {Object} fetched map of uid -> UserDoc-shaped public profile
   * @param {number} now epoch ms
   * @param {boolean} conversation whether these are the faces of people this
   *   account is talking to
   * @returns {void}
   */
  function rememberFaces(fetched, now, conversation) {
    const uids = Object.keys(fetched);
    if (!uids.length) return;
    const faces = readFaceCache();
    uids.forEach(function (uid) {
      const entry = { at: now, doc: fetched[uid] };
      if (conversation) entry.conversation = true;
      faces[uid] = entry;
    });

    const all = Object.keys(faces);
    if (all.length > PROFILE_CACHE_MAX) {
      all.sort(function (a, b) {
        return (rankOf(faces[a], now) - rankOf(faces[b], now)) || (stampOf(faces[a]) - stampOf(faces[b]));
      })
        .slice(0, all.length - PROFILE_CACHE_MAX)
        .forEach(function (uid) { delete faces[uid]; });
    }
    writeFaceCache(faces);
  }

  /** When a cache entry was filed; 0 for anything malformed, so it evicts first. */
  function stampOf(entry) {
    return (isPlainObject(entry) && Number(entry.at)) || 0;
  }

  /**
   * How hard an entry holds its place, lowest evicted first.
   *
   * 0 is an entry that is expired, stamped in the future, or malformed, none of
   * which `cachedFaces` will serve. Age-only eviction dropped the expired ones
   * first for free, being the oldest; ranking has to say so, or an expired
   * conversation face would outlast a fresh face from the likes panel. 1 is a
   * fresh face filed by anything other than a conversation lookup, and 2 a
   * fresh one filed by one. The flag goes with the read that filed the entry,
   * so a liker who becomes a match keeps rank 1 for what is left of that
   * entry's TTL, and is filed at 2 the next time the list reads them. An entry
   * written before the flag existed ranks as one filed by anything else, which
   * is why adding it did not need PROFILE_CACHE_VERSION bumped.
   * @param {*} entry a stored cache entry
   * @param {number} now epoch ms
   * @returns {number} 0, 1 or 2
   */
  function rankOf(entry, now) {
    const age = now - stampOf(entry);
    if (!isPlainObject(entry) || !isPlainObject(entry.doc) || !(age >= 0 && age < PROFILE_CACHE_TTL_MS)) return 0;
    return entry.conversation === true ? 2 : 1;
  }

  /**
   * Fetch several public discovery profiles at once, tolerating individual
   * failures. Other people are only ever read through this projection.
   *
   * Misses are not cached, for the reason `resolveProfiles` gives for not
   * memoising them: a remembered failure is a permanent "Someone" for an
   * account whose profile was briefly unreadable. The cost of that choice is
   * one read per page for a genuinely deleted account, which is the right way
   * round.
   *
   * Every call that reads anything ends in one rewrite of the whole cache, so
   * a caller with several faces to find passes them all in one call.
   * @param {string[]} uids ids to fetch
   * @param {{conversation:boolean}} [options] `conversation: true` when these
   *   are the faces of people this account is talking to, which files them
   *   above everybody else's — see `rememberFaces`
   * @returns {Promise<Object>} map of uid -> UserDoc-shaped public profile
   */
  async function fetchProfiles(uids, options) {
    const unique = [];
    (uids || []).forEach(function (uid) {
      if (uid && unique.indexOf(uid) === -1) unique.push(uid);
    });
    const map = cachedFaces(unique, Date.now());
    const wanted = unique.filter(function (uid) { return !map[uid]; });
    const results = await Promise.all(wanted.map(function (uid) {
      return db().collection('discovery').doc(uid).get().then(docToUser, function (err) {
        console.warn('[zc.store] Could not load profile ' + uid, err);
        return null;
      });
    }));
    const fresh = {};
    wanted.forEach(function (uid, index) {
      if (results[index]) {
        map[uid] = results[index];
        // A paused profile is served and not filed. firestore.rules lets only the
        // accounts that know the person read one — a match, somebody they liked —
        // and the cache is one blob per browser that outlives a sign-out, so
        // filing it would hand the face to whoever signs in next, for the TTL.
        // Not filing it costs every page that shows a paused face the read of it
        // and the lookups the rule spends allowing that read: one more for a
        // match, two for somebody they liked. Before the cache, a face cost the
        // read alone, because the rule spent nothing on anybody.
        //
        // An entry already filed is not taken back when its person pauses: the
        // cache cannot see that happen, so the face they had while discoverable
        // stays in it, for whoever signs in on this browser, until its TTL runs
        // out. That includes entries filed before this check existed.
        if (results[index].preferences.discoverable !== false) fresh[uid] = results[index];
      }
    });
    rememberFaces(fresh, Date.now(), !!(options && options.conversation));
    return map;
  }

  /**
   * How many swipe ids to ask about in one query.
   *
   * Firestore's own ceiling for `in` is thirty. This app's is lower, and it is
   * not the SDK's limit that binds: the swipes read rule is evaluated once per
   * value in the list, and `firestore.rules` evaluates at most 1000 expressions
   * per request. Measured against the emulator with the real ruleset, lists of
   * 5, 10, 15 and 20 are allowed and 25 and 30 come back `permission-denied`
   * with an evaluation error naming the read rule — and the cliff sits in the
   * same place whether none, half or all of the documents exist, because the
   * cost is in the list length rather than in the results. Ten is half of the
   * measured ceiling, which is the margin `userDocOk` did not leave itself.
   * `rules-tests/specs/08-budget.rules.js` pins it so a rule that grows more
   * expensive fails there rather than in somebody's deck.
   */
  const SWIPE_LOOKUP_BATCH = 10;

  /**
   * Which of these people this account has already swiped on.
   *
   * This used to be `getSwipes(uid)` — every swipe the account has ever made,
   * read on every deck load, to answer a question about sixty people. The cost
   * grew with how long somebody had used the app and nothing anywhere measured
   * it: 122 reads for a fresh account, 221 after a hundred swipes, 321 after two
   * hundred. The README's own figure for a month of ordinary use is 750 swipes,
   * and that is what a deck load would then cost, every time, against a quota of
   * 50,000 a day for the whole deployment. This is the same defect
   * `getLikesReceived` had and was fixed for, in this same file, two functions
   * apart; the comment here argued it could not be fixed, that the exclusion
   * "cannot do that one id at a time". It can, and this is how.
   *
   * Swipe ids are derived from the pair, so the ids to look for are known
   * without reading anything. A key query bills the documents it returns, with
   * a floor of one — so asking about sixty people in six queries costs six
   * reads when none of them have been swiped, rather than one read per swipe
   * ever made.
   *
   * No `from == uid` clause, deliberately, and the reason is worth stating
   * exactly rather than confidently. It is provably already the caller's own
   * data: `swipeOk` in `firestore.rules` requires
   * `swipeId == d.from + '_' + d.to`, so every document these ids can name has
   * `from == uid` or it could not have been written — that half is checked, by
   * `rules-tests/specs/08-budget.rules.js` running this query against the real
   * ruleset. The other half is an index question, and it is the one thing here
   * nothing available can settle: adding an equality clause would make this a
   * two-field query, and whether Firestore serves that from an automatic index
   * in production is not something the emulator answers — it builds indexes on
   * demand and never raises the `failed-precondition` a real project would. The
   * documentation says automatic single-field indexes serve equality and `in`
   * and does not spell out the combination. So the query is left as a pure key
   * filter, which is the form with the least to be wrong about, and the
   * `catch` below is what actually carries the risk: a missing index arrives as
   * a rejected `get()` exactly like a refused one, and falls through to the same
   * per-document path. Degraded and loud, never broken.
   * @param {string} uid the viewer
   * @param {string[]} others the people to ask about
   * @returns {Promise<Object>} map of uid -> true for everyone already swiped
   */
  async function alreadySwiped(uid, others) {
    const set = {};
    if (!others.length) return set;
    const path = documentIdPath();

    // The batches are independent, so they go together: sixty people asked about
    // ten at a time is one round trip, not six. This runs while somebody is
    // waiting for a deck to appear, and the history read it replaces was a
    // single query — cheap in latency, however dear in reads — so the latency
    // is a thing to keep rather than a thing to spend.
    const batches = [];
    for (let i = 0; i < others.length; i += SWIPE_LOOKUP_BATCH) {
      batches.push(others.slice(i, i + SWIPE_LOOKUP_BATCH)
        .map(function (them) { return swipeId(uid, them); }));
    }

    const results = await Promise.all(batches.map(async function (ids) {
      try {
        // Inside the `try`, so that an SDK with no way to name a document id
        // takes the same loud fallback as a refused query. It used to be an
        // `if (path)` around the query instead, which went straight to one read
        // per person — ten for a batch of ten that a key query would have billed
        // one — and said nothing at all.
        if (!path) throw new Error('This SDK has no FieldPath.documentId.');
        const snap = await db().collection('swipes').where(path, 'in', ids).get();
        const found = [];
        snap.forEach(function (doc) { found.push(doc.id); });
        return found;
      } catch (err) {
        // A denial here is the expression budget above, or an SDK that does
        // not take this query or cannot name its field. Either way the deck must
        // still load, so fall through to one read per person: dearer, still
        // bounded by the people actually being considered, and never the whole
        // history again.
        console.warn('[zc.store] Batched swipe lookup unavailable, asking one at a time.', err);
      }
      const snaps = await Promise.all(ids.map(function (id) {
        return db().collection('swipes').doc(id).get();
      }));
      return snaps.filter(function (snap) { return snap.exists; })
        .map(function (snap) { return snap.id; });
    }));

    results.forEach(function (found) {
      found.forEach(function (id) {
        const them = id.slice(String(uid).length + 1);
        if (them) set[them] = true;
      });
    });
    return set;
  }

  /**
   * Of the people who liked this account, the ones it has not answered.
   *
   * One point read per liker, rather than the whole swipe history. That used to
   * be `getSwipes(uid)` — one line, looks like one read, and is a read for every
   * card the account has ever swiped. app.js asked for this on a timer, so the
   * cost of a background refresh grew with how long somebody had used the app:
   * measured at 437 reads for a month's use and 837 once that history doubled,
   * against a Spark quota of 50,000 a day. Swipe ids are derived from the pair,
   * so "have I answered them" is a document lookup needing no query and no
   * index.
   *
   * `listCandidates` used to read the whole history too, and this comment used
   * to defend it — "it cannot do that one id at a time". It can, and it now
   * does: `alreadySwiped` asks by derived key, ten at a time, so the deck no
   * longer reads the history behind it. Not that its bill stopped growing, as
   * this said: a swipe on somebody still among the newest is found, and billed,
   * again on every load, and that is where a deck's swipes land
   * (`store-tests/specs/18-deck-cost.store.js` measures it).
   *
   * And so does this, which that paragraph used to imply and the code did not:
   * it went on asking one `get` per liker after the deck had moved to batches.
   * A `get` of a missing document is still a read, and a liker still waiting is
   * one whose answer is missing — so every person waiting cost a read to learn
   * they were waiting. Ten per key query now, billed by what is found.
   * @param {string} uid the viewer
   * @param {string[]} senders everyone who has liked them
   * @returns {Promise<string[]>} the uids still waiting for an answer
   */
  /**
   * Everyone who has liked or super-liked this account — answered or not.
   * Shared by `getLikesReceived` and `countLikesReceived`, so the list and the
   * count cannot be drawn from two different queries.
   * @param {string} uid the viewer
   * @returns {Promise<string[]>} sender uids
   */
  async function likeSenders(uid) {
    // No unfiltered fallback any more. There was one, `where('to', '==', uid)`
    // filtered here, for an SDK without `in`; but that query can return a pass,
    // and firestore.rules refuses any query that could, because a pass is private
    // to its author. The fallback could only ever be refused, so a failure here
    // now arrives as itself rather than as that refusal. Both the SDK the pages
    // load and the emulator take `in`, and the live count below has never had a
    // fallback at all.
    const snap = await db().collection('swipes').where('to', '==', uid).where('action', 'in', ['like', 'super']).get();
    return positiveSenders(snap);
  }

  async function pendingOf(uid, senders) {
    if (!senders.length) return [];
    const me = await firestoreAdapter.getUser(uid);
    const myBlocks = me ? me.blocked : [];
    const unblocked = senders.filter(function (from) { return myBlocks.indexOf(from) === -1; });
    const answered = await alreadySwiped(uid, unblocked);
    return unblocked.filter(function (from) { return answered[from] !== true; });
  }

  /**
   * Live like-count watchers, so a swipe written by this client can correct one
   * without spending a read to discover what it already knows.
   *
   * The listener's query is `swipes where to == me`, which never fires when
   * *I* answer somebody: my swipe is aimed the other way. Without this the
   * badge kept counting a person after I had passed on them, until something
   * unrelated moved or the page reloaded — a regression the twenty-second poll
   * did not have, because it recomputed everything every twenty seconds.
   */
  const likeWatchers = [];

  /**
   * Record that this client has answered (or un-answered) somebody, and
   * re-deliver every live count that cares.
   * @param {string} fromUid the swiper
   * @param {string} toUid the person swiped on
   * @param {boolean} answered true for a new swipe, false for a rewind
   * @returns {void}
   */
  function noteAnswered(fromUid, toUid, answered) {
    likeWatchers.forEach(function (watcher) {
      if (watcher.uid !== fromUid) return;
      watcher.answered[toUid] = answered;
      watcher.deliver();
    });
  }

  /**
   * How long a list waits on a live count's first answer before it looks for
   * itself. Joining saves reads only when the count is about to answer anyway;
   * a count that has not answered in this long is one the list is better off
   * not depending on, and asking for itself costs it the reads it would have
   * spent with no count to join.
   */
  const LIKES_JOIN_MS = 3000;

  /**
   * Everyone still waiting on this account's answer: taken from a live count
   * that has not yet delivered its first count, or read here when there is
   * none. Shared by `getLikesReceived` and `countLikesReceived` for the
   * reason `likeSenders` is.
   *
   * matches.html on premium asks for this (`renderLikes`, on the conversation
   * list's first delivery) while `app.js`'s nav badge is counting the same
   * people, and it asks at the worst moment: run in firebase mode in a
   * browser, the list's call landed before the badge's first count on every
   * load measured. Both then did the whole job.
   * The sender query need not have been paid twice — a `get` of a query that
   * a listener already holds can be answered from that listener's target —
   * but the account
   * read and the answered-lookups were: each of the list's went out after the
   * badge's had finished, so the SDK had nothing to share them with, and the
   * server saw three reads more at twelve people waiting.
   *
   * Only until the count's FIRST count is delivered, deliberately: until then,
   * everything it knows it has learned since it subscribed. After that it
   * remembers what it learned rather than asking again, and a remembered
   * answer goes stale in a direction its own query cannot see: an answer this
   * account gives from another tab never fires `swipes where to == me`, so the
   * badge keeps counting that person until a reload. A list that took a
   * remembered answer would inherit that — a correctness regression paid for a
   * cost win. So it never joins a count that has delivered, even while that
   * count still has a lookup out: a lookup after the first asks about
   * newcomers alone, and the count it ends in is built on everybody else's
   * remembered answers. A list that joins before the first count gets an
   * answer no staler than the lookups it waited on.
   * @param {string} uid the viewer
   * @returns {Promise<string[]>} the uids still waiting for an answer
   */
  async function waitingLikers(uid) {
    const watcher = likeWatchers.filter(function (w) { return w.uid === uid && w.looking; })[0];
    // Handed the count's answer, or null: a lookup that failed, or a count that
    // stopped or died first, sends this back to look for itself. So does a
    // count that has not answered within LIKES_JOIN_MS. Its first snapshot is
    // the SDK's to deliver, and offline that can be late or never; unbounded,
    // the panel waited on a count that was not going to speak.
    const joined = watcher
      ? await new Promise(function (resolve) {
        watcher.waiters.push(resolve);
        setTimeout(function () {
          const at = watcher.waiters.indexOf(resolve);
          if (at !== -1) watcher.waiters.splice(at, 1);
          resolve(null);
        }, LIKES_JOIN_MS);
      })
      : null;
    return joined || pendingOf(uid, await likeSenders(uid));
  }

  /**
   * When somebody was last on the app, as their own projection says: from a
   * face this page has cached, else one read of `discovery/{uid}`.
   *
   * `discoveryOk` holds `lastActiveAt` to the server's clock with
   * `currentStampOk`, the rule a match's `createdAt` is held to, so a stamp
   * read here passes that rule again now. A projection last written before
   * the rule existed can hold a later one; `matchDocumentFor` passes over a
   * stamp later than the one its own clock wrote, and one in between is
   * refused like that one was, which answers as a block does.
   *
   * Null when it cannot say, and never a rejection: the caller is choosing a
   * date, and without a better one it keeps the one it has. Nothing is logged
   * for the same reason: a failure here changes no answer.
   * @param {string} uid the other person
   * @returns {Promise<string|null>} an ISO stamp, or null
   */
  async function lastSeenAt(uid) {
    const cached = cachedFaces([uid], Date.now())[uid];
    if (cached) return toIso(cached.lastActiveAt);
    try {
      const snap = await db().collection('discovery').doc(uid).get();
      return snap.exists ? toIso((snap.data() || {}).lastActiveAt) : null;
    } catch (err) {
      return null;
    }
  }

  /**
   * The match document for a pair that has just been found mutual: created once
   * and only once, and answered as "no match" when the rules refuse it.
   * @param {string} fromUid the swiper
   * @param {string} toUid the swiped
   * @param {string|null} likedAt when the other person liked the swiper, as their
   *   swipe records it: the earliest date a match this device's clock cannot
   *   date gets
   * @returns {Promise<{matched:boolean, matchId:string|null, created:boolean}>}
   */
  async function matchDocumentFor(fromUid, toUid, likedAt) {
    // Mutual like — create the match doc only when it is not already there.
    const matchId = pairId(fromUid, toUid);
    const matchRef = db().collection('matches').doc(matchId);
    const matchSnap = await matchRef.get();
    let created = false;
    if (!matchSnap.exists) {
      const unread = {};
      unread[fromUid] = 0;
      unread[toUid] = 0;
      const match = {
        id: matchId,
        users: [String(fromUid), String(toUid)].sort(),
        createdAt: nowIso(),
        lastMessage: null,
        lastMessageAt: null,
        unread: unread
      };
      let refused = false;
      try {
        await matchRef.set(match);
      } catch (err) {
        // Only a rules refusal becomes a quiet no-match, and the expected reason for
        // one is the block rule: the other person has blocked this account, and the
        // rule refuses the write because the client cannot — their block list is
        // private and this client never sees it. The answer has to be a plain "no
        // match" rather than an error, because the swipe itself is already stored and
        // the deck must not take the card back.
        //
        // Everything else propagates. A first version caught every rejection here,
        // which turned an offline write, an exhausted quota or a transient failure
        // into a confident "you did not match" — a claim this function cannot make,
        // since the pair may well be mutual and the document may land on a retry.
        // Those are the caller's to see, exactly as they were before any of this.
        if (!isPermissionDenied(err)) throw err;
        refused = true;
      }

      // The block is not the only refusal, though: the rules also refuse a match
      // dated more than a day past the server's clock, and a device running further
      // ahead than that dates every match so. That refusal got the block's quiet
      // no-match, the note that would have retried it was spent, and both people had
      // already swiped, so neither deck would offer the other again: a mutual like,
      // lost. This client cannot tell the two refusals apart, so it tries once more
      // dated by the like it answers. That stamp is earlier, written by the other
      // person's device, and accepted unless that device's clock ran fast as well. A
      // block refuses both, and the blocked account still gets the same plain no-match.
      //
      // Or by the other person's last visit, when that is later. The like can be
      // weeks old, and both people's lists sort and label a match by `createdAt`:
      // dated by a like twenty days old, a match made now went below a conversation
      // three days quiet in the other person's list, and its header said "matched"
      // and the like's date. Their `lastActiveAt` is held to the server's clock by
      // the rule this write is held to (see `lastSeenAt`), so it passes here too.
      // It costs a read when their face is not cached (up to three for a paused
      // profile, whose face is never cached and whose discovery rule bills its
      // lookups), and only after a refusal.
      if (refused && likedAt && Date.parse(likedAt) < Date.parse(match.createdAt)) {
        const seen = await lastSeenAt(toUid);
        match.createdAt = seen && Date.parse(seen) > Date.parse(likedAt) &&
          Date.parse(seen) < Date.parse(match.createdAt) ? seen : likedAt;
        try {
          await matchRef.set(match);
          refused = false;
        } catch (err) {
          if (!isPermissionDenied(err)) throw err;
        }
      }

      if (refused) {
        // The rejection is deliberately *not* logged with it. The whole point of this
        // path is not telling a blocked account that it was blocked, and a console
        // line carrying `permission-denied` does precisely that. This is not a seal —
        // a refused write is a 403 in the network tab whatever this line does, and
        // anyone driving the SDK directly sees the denial — it removes the casual
        // tell, not the determined one. What is left is a breadcrumb naming the
        // document that was not written, which is what the UI shows anyway.
        console.warn('[zc.store] No match document was created for ' + matchId + '.');
        return { matched: false, matchId: null, created: false };
      }
      created = true;
    }
    return { matched: true, matchId: matchId, created: created };
  }

  /**
   * Mark a rejection as having arrived *after* the swipe was stored.
   *
   * Marked rather than wrapped, so the caller still gets the SDK's own error
   * with its code intact — `isPermissionDenied` and anything else reading it
   * keep working. The guard is not decoration: assigning to a frozen or sealed
   * object throws under `'use strict'`, and that TypeError would replace the
   * real rejection with a meaningless one carrying no mark at all, sending the
   * deck down exactly the path this exists to avoid. When marking is refused,
   * the signal survives in a wrapper that keeps the code, the message and the
   * original as its cause.
   *
   * When the pair was decided already, the rejection says so through
   * `decidedEarlier`, as the answer would have, had the match check finished.
   * "Stored" is then about the decision on record, not about this swipe, which
   * wrote nothing; without the mark the deck counted and taught it as new.
   * @param {*} err the rejection to mark
   * @param {string|null} [earlier] the action already stored, when the pair was
   *   decided before this swipe
   * @returns {*} the same error, marked, or a wrapper that carries the mark
   */
  function storedSwipeFailure(err, earlier) {
    if (err && typeof err === 'object') {
      try {
        err.swipeStored = true;
        if (earlier) decidedEarlier(err, earlier);
        if (err.swipeStored === true && (!earlier || (err.existing === true && err.action === earlier))) {
          return err;
        }
      } catch (ignored) {
        // Not extensible. Fall through to the wrapper.
      }
    }
    const wrapped = new Error(err && err.message ? String(err.message)
      : 'The swipe was stored, but checking for a match failed.');
    if (err && err.code) wrapped.code = err.code;
    wrapped.cause = err;
    wrapped.swipeStored = true;
    return earlier ? decidedEarlier(wrapped, earlier) : wrapped;
  }

  /**
   * Mark a recordSwipe answer (or the rejection of its match check) as one
   * that found the pair already decided, so wrote no swipe, and name the
   * decision that stands.
   *
   * That is not the same as writing nothing. The match check still runs on
   * that decision, and a mutual pair whose match document is missing (what a
   * failed match check leaves behind) gets it now, with `created: true` in the
   * same answer.
   *
   * Both adapters answer through this one function, so the shape cannot drift
   * between them, and so does the rejection when that match check fails: see
   * `storedSwipeFailure`. The deck needs the word: it announces a swipe before
   * the store has answered, and it counts a like and folds it into the
   * learning map afterwards. For a swipe that was never recorded, both of
   * those used to happen anyway.
   * @param {Object} outcome the match answer, or the rejection that replaced it
   * @param {string} action the action already stored, which is the one that stands
   * @returns {Object} the same object, with `existing: true` and that `action`
   */
  function decidedEarlier(outcome, action) {
    outcome.existing = true;
    outcome.action = action;
    return outcome;
  }

  /**
   * The half of recordSwipe that runs once the swipe itself is stored: is this
   * mutual, and if so does the match document exist yet.
   * @param {string} fromUid the swiper
   * @param {string} toUid the swiped
   * @param {string} effective the action that actually stands
   * @returns {Promise<{matched:boolean, matchId:string|null, created:boolean}>}
   */
  async function recordMatchFor(fromUid, toUid, effective) {
    if (!isPositive(effective)) return { matched: false, matchId: null, created: false };

    // A refusal here is the ordinary answer, not a failure. firestore.rules lets
    // this account read a swipe aimed at it only when that swipe is a like or a
    // super like, and refuses a pass and a missing swipe alike — answering the
    // miss would make the refusal itself mean "they passed". Both mean the same
    // thing here: they have not liked you, so there is no match. It is not
    // logged, because every like of somebody who has not liked you gets it,
    // and it says nothing that is wrong. Any other failure still propagates,
    // for the reason matchDocumentFor gives: this function cannot claim "no
    // match" for an outage.
    let reverseSnap;
    try {
      reverseSnap = await db().collection('swipes').doc(swipeId(toUid, fromUid)).get();
    } catch (err) {
      if (isPermissionDenied(err)) return { matched: false, matchId: null, created: false };
      throw err;
    }
    const reverse = reverseSnap.data() || {};
    if (!reverseSnap.exists || !isPositive(reverse.action)) {
      return { matched: false, matchId: null, created: false };
    }
    return matchDocumentFor(fromUid, toUid, toIso(reverse.createdAt));
  }

  /** The `from` uids of a snapshot of inbound swipes, positives only, deduped. */
  function positiveSenders(snap) {
    const senders = [];
    snap.forEach(function (doc) {
      const data = doc.data() || {};
      if (!isPositive(data.action) || !data.from) return;
      if (senders.indexOf(data.from) === -1) senders.push(data.from);
    });
    return senders;
  }

  /**
   * The newest of this page's saves to write each field of each account,
   * `newestSaves[uid][field]`, by the number updateUser gives a save as it
   * starts (`userSaves` counts them). Kept in memory for this page load only:
   * a save from another tab or device is not in it.
   */
  const newestSaves = Object.create(null);
  let userSaves = 0;

  /**
   * Whether the newest of this page's `getUser` reads of each account's
   * users/{uid} to have answered found it missing, by uid. `getUser` notes
   * what its reads find, the deck's budget reads among them (`canSpend` and
   * `canSpendAll`); the reads inside updateUser's and bumpUsage's
   * transactions are not noted. recordSwipe asks Firebase about an account
   * noted missing before it writes a swipe for it; see there.
   *
   * Newest by when the read was made, not by when it answered. The deck's
   * reads overlap: the refresh after a swipe can still be out when the next
   * like's budget check starts. Noted as each answered, a refresh that had
   * found the document there, answering after the like's check had found it
   * missing, put the note back, and recordSwipe stored the like from the
   * deleted account without asking; 07-deletion holds the refresh's answer
   * back to measure that. The SDK was not seen to answer in that order by
   * itself (a get() made while another of the same document is out joins
   * its listen, and the two are answered in the order they were made), but
   * the note no longer rests on the order the answers come in. It goes by
   * the order the reads were made, which the server reads them in as long
   * as a get() joins the listen of one still out. Each read takes a number
   * from `userReads` as it starts, and its answer is noted unless a read
   * made after it has been noted already (`notedReads[uid]` is the newest
   * noted). An answer passed over leaves `notedReads[uid]` as it was: set to
   * the read that answered last instead, it let the newer of two refreshes
   * that had found the document there, both answering after the like's
   * check, the older first, put the note back, and the like was stored
   * without asking. An answer that comes while a newer read is still out is
   * noted at once: noting only the newest read made would drop it, and a
   * pass whose read found the document missing while the like after it was
   * still being checked was then stored without asking.
   */
  const foundMissing = Object.create(null);
  const notedReads = Object.create(null);
  let userReads = 0;

  const firestoreAdapter = {
    mode: 'firebase',

    async init() {
      return true;
    },

    async getUser(uid) {
      if (!uid) return null;
      const read = (userReads += 1);
      const snap = await db().collection('users').doc(uid).get();
      if (snap && snap.exists) noteAge(uid, snap.data());
      // Not over the answer of a read made after this one; see foundMissing.
      if ((notedReads[uid] || 0) < read) {
        notedReads[uid] = read;
        foundMissing[uid] = !(snap && snap.exists);
      }
      const user = docToUser(snap);
      if (user) noteUsage(uid, user.usage);
      return user;
    },

    async createUser(uid, partial) {
      // Not a transaction, unlike updateUser: this only ever runs after
      // getUser came back empty (see auth.js loadOrCreateDoc), and every field
      // it writes is a fresh default — there is no earlier value for a racing
      // write to revert. Two tabs signing in at the same instant would both
      // write the same defaults, which is the one read-modify-write in this
      // file that genuinely has nothing to lose.
      const stamp = nowIso();
      const user = normalizeUser(partial || {});
      user.uid = String(uid);
      user.createdAt = stamp;
      user.updatedAt = stamp;
      user.lastActiveAt = stamp;
      user.usage = normalizeUsage({ date: todayKey() });
      await db().collection('users').doc(user.uid).set(user);
      noteAge(user.uid, user);
      await writeDiscovery(user);
      return user;
    },

    async updateUser(uid, patch) {
      // Still a read-modify-write with a whole-document set, so nested maps
      // behave exactly like the demo adapter (a merged set would resurrect
      // keys that learning pruning removed) — but the read and the set are one
      // atomic unit now. They have to be: a set writes back every field it
      // read, so anything that landed in between is silently reverted.
      // dashboard.js used to make that the ordinary case: every like and super
      // like left this write in flight, carrying the learning map, across the
      // usage transaction, and a plain get-then-set put `usage` back the way it
      // read it and threw the increment away. The deck now saves learning
      // through saveLearning, after the bump, but a profile or settings save
      // can still land while a swipe bumps the counter — the overlap
      // store-tests/specs/05-swipe-race.store.js pins. Firestore replays the
      // callback when the document moved under it, so whichever write loses
      // the race re-reads and both survive.
      // The projection goes in the same transaction, which is why this is not
      // writeDiscovery(): two concurrent saves commit their user documents in
      // one order, but two independent follow-up writes can land in the other,
      // leaving discovery/{uid} holding the older profile while users/{uid}
      // holds the newer one. A transaction writes both or neither, and
      // whichever save commits second has read the first. (Transaction writes
      // are buffered until commit, so a replayed attempt does not republish
      // anything — the reason this used to sit outside does not hold.)
      // The cost is that a rejected projection now fails the whole save
      // instead of warning. Both documents are validated from the same values,
      // by rules that agree on every one of them but `lastActiveAt`, so any
      // other refusal means a real bug, and stopping is better than a public
      // profile that silently drifts from the private one.
      //
      // `lastActiveAt` is the exception: the projection's copy is held to a
      // day past the server's clock and the private one only to a size, and
      // projectStamp can clamp it to nothing better than this device's clock.
      // On a device running more than a day fast, that is the clock that is
      // wrong, and every save was refused: the block, the bio, the Pause
      // switch, the plan. So a refused save is tried once more with the
      // projection's stamp left as it is stored, which these rules held to the
      // clock when it went in. A projection not written yet goes out without
      // one, and stays out of the deck's newest-first walk until a touch the
      // rules accept stamps it. The second attempt costs its read only after a
      // refusal, and a refusal that was not about the stamp is refused again.
      const ref = db().collection('users').doc(uid);
      const shadow = db().collection('discovery').doc(String(uid));
      const turn = (userSaves += 1);
      const fields = patchFields(patch || {});
      const newest = newestSaves[uid] || (newestSaves[uid] = Object.create(null));
      fields.forEach(function (field) { newest[field] = turn; });
      // The save that finishes a profile. profile.js's buildPatch sends
      // profileComplete true only then, and nothing else sends it.
      const finishing = !!patch && patch.profileComplete === true;
      // Whether an attempt of this save has found users/{uid} missing. It
      // outlives the attempt, for the SDK's next one; see below.
      let builtAgain = false;
      const save = function (stamped) {
        return db().runTransaction(async function (tx) {
          const snap = await tx.get(ref);
          const stored = snap.exists ? snap.data() || {} : null;
          if (!stored) builtAgain = true;
          // Built again only for an account that still exists, and never
          // complete, on this attempt or any later one of the same save; and a
          // document that is there is finished only for an account that still
          // exists. Any other save into a document that is there asks Firebase
          // nothing.
          //
          // Settings deletes an account's data and then its sign-in, and
          // Firebase answers that the account is live until the second, which
          // follows at once, and waits on a second password prompt only when
          // the purge outlasted Firebase's recent-login window (Settings asks
          // for the password before the purge). A save from
          // another device still signed in to the account, landing in between,
          // finds users/{uid} gone, is told the account is live, and builds
          // both documents again, which nobody can delete once the sign-in has
          // gone. A Settings save builds them from the bare account
          // (missingUserBase) with profileComplete false, and no deck deals
          // that: the deck asks for profileComplete == true. The save that
          // finishes a profile built them complete. Measured against the
          // emulators, as the account under the real rules, with that save
          // held to land just after the purge's last write: users/{uid} and
          // discovery/{uid} came back with profileComplete true, for an account
          // that had finished its profile and for one that never had, and
          // another account's deck dealt both. Saved into an incomplete
          // document that is there, such as one a Settings save built again,
          // it completed it without asking, with Firebase answering that the
          // account was gone. Now what is built again keeps everything the
          // save sent but the flag, which the page holding it sends again on
          // its next save, and that save asks first, so it is refused once the
          // sign-in has gone.
          //
          // That has to hold on every attempt. The SDK runs this callback
          // again when an attempt fails in a way it retries (below), and the
          // next attempt finds users/{uid} there and incomplete when the last
          // one built it and its commit landed with the answer lost, or when
          // a save from another device built it while this one asked, which
          // refuses this one's commit. That attempt was a finishing save into
          // an incomplete document: it asked again, was told live, and
          // finished it. Measured against the emulators, as the account under
          // the real rules, with the save made from a client of its own just
          // after the batch: its first commit let through and the answer
          // lost, it committed twice and left both documents complete, for an
          // account that had finished its profile and for one that never had;
          // with a Settings save from another client landing while it asked,
          // the same; another account's deck dealt all three. In a browser,
          // on the SDK the pages load, Start matching pressed once on
          // onboarding with the first commit's answer lost went on to the
          // deck, and another account's deck dealt the account. So once an
          // attempt of a save has found the document missing, the flag is
          // left as the attempt that writes finds it: false when it builds the
          // document, as stored when it is there. That save then asks Firebase
          // only when it finds the document missing, since it finishes nothing.
          //
          // What no save can tell apart is a document there and incomplete
          // because something built it again in that gap, and an account
          // onboarding as usual. So a finishing save landing after whatever
          // built it again, and before Settings deletes the sign-in, asks, is
          // told live, and finishes it: after an earlier finishing save, after
          // a Settings save, or after a page load in another tab, which creates
          // the profile (auth.js asks the same question first). Measured, each
          // of the three left the account dealt. In a browser the earlier save
          // was the onboarding page's own: Start matching went to the deck,
          // which sent the page back to onboarding with what it saved filled
          // in, and Start matching pressed there again finished the account,
          // which another account's deck dealt once the sign-in had gone; so
          // did Save changes, or Enter in the name box, then Start matching,
          // and a press made again after the page said it could not save, its
          // first commit having landed with the answer lost. A live account
          // pays one Auth call for the save that finishes its profile, or two
          // when another write to users/{uid} lands while it asks, as a
          // presence touch from another tab did when measured, since the SDK
          // then runs it again; and one whose documents went missing saves it
          // twice: the next page load sends it back through onboarding, with
          // what it saved filled in.
          if (!stored || (finishing && !builtAgain && !stored.profileComplete)) await confirmAccount(uid);
          const base = stored || missingUserBase(uid);
          // A field that a later save from this page writes as well, named as
          // patchFields names fields, is left as stored here, for that save to
          // write. The SDK runs this callback again, after a backoff of a
          // second or so, when an attempt fails in a way it retries: the
          // connection lost, or a commit refused because the document moved
          // under it. Each run reads the document afresh, so a save replayed
          // after a later one had committed merged its own value back over the
          // later one. Measured against the emulators in Settings: the
          // notifications switch turned off with no connection and on again
          // three seconds later, the connection back two seconds after that,
          // left users/{uid} holding notifications off under a switch reading
          // "In-app notifications on.", three runs out of three, both saves
          // having gone through, the second first. So did the first of two
          // quick clicks whose commit was cut off in transit, three out of
          // three, and the theme radios, dark then light, left dark stored
          // under Light that way. A commit that is only slow does not do it:
          // with the first click's commit held for thirty seconds, the second
          // save's commit went out only once the first's had answered, two runs
          // out of two for each control. The later save is the newer choice
          // whatever order the two commit in, and should it fail, Settings
          // shows what is stored then (putNotificationsBack and putThemeBack in
          // settings.js). It costs no read and no write, and nothing is stored
          // to keep count: two tabs are two pages, and between them the last
          // commit wins, as before.
          const later = fields.filter(function (field) { return newest[field] > turn; });
          const own = later.length ? withoutFields(patch, later) : patch || {};
          const merged = normalizeUser(deepMerge(base, own));
          merged.uid = String(uid);
          // Never finished by a save that has found the document missing, on
          // any attempt; see above.
          if (builtAgain) merged.profileComplete = !!(stored && stored.profileComplete);
          if (!merged.createdAt) merged.createdAt = nowIso();
          merged.updatedAt = nowIso();
          tx.set(ref, merged);
          const projection = projectDiscovery(merged);
          if (stamped) {
            tx.set(shadow, projection);
          } else {
            // Each field it names is replaced whole, exactly as the plain set
            // replaces it, and the one it leaves out keeps its stored value.
            tx.set(shadow, projection, {
              mergeFields: Object.keys(projection).filter(function (key) { return key !== 'lastActiveAt'; })
            });
          }
          return merged;
        });
      };
      return save(true).catch(function (err) {
        if (!isPermissionDenied(err)) throw err;
        return save(false);
      }).then(function (merged) {
        // After the commit, not inside the callback: an attempt Firestore
        // replays was never stored.
        noteAge(uid, merged);
        return merged;
      });
    },

    async setLastActive(uid, iso) {
      try {
        await db().collection('users').doc(uid).update({ lastActiveAt: iso });
        // The projection carries lastActiveAt too — it drives ranking's
        // activity signal, so it has to stay as fresh as the private doc.
        // Its own failure is tolerated for the same reason the outer one is,
        // but it says so: this write failing is the half nobody would notice.
        // The private document is still correct, so nothing here looks wrong
        // to the person themselves — meanwhile every other deck keeps scoring
        // them on a stale timestamp and quietly ranking them lower. An empty
        // catch made that indistinguishable from success.
        //
        // It carries the age as well (see `ageOnRecord` and `ageToday`), in the
        // same write, so a birthday since the last save reaches other decks for
        // nothing extra. Only the projection's copy is rewritten: the private
        // one is re-derived on every read. Every touch carries it, so one that
        // fails is retried by the next rather than lost.
        const shadow = { lastActiveAt: iso };
        const age = ageToday(uid);
        if (age !== null) shadow['profile.age'] = age;
        await db().collection('discovery').doc(uid).update(shadow)
          .catch(function (err) {
            console.warn('[zc.store] Could not refresh lastActiveAt on the public projection.', err);
          });
        return true;
      } catch (err) {
        // Missing doc or offline — activity is a nicety, never an error path.
        console.warn('[zc.store] Could not update lastActiveAt', err);
        return false;
      }
    },

    async setLearning(uid, learning) {
      // A field write, deliberately not updateUser. The caller arrives holding
      // the finished map — ZC.matching.updateLearning built it from the copy
      // in memory — so there is nothing to read back and therefore no
      // read-modify-write to protect. Sending it through updateUser cost a
      // transaction, and a swipe already runs one: bumpUsage. Two transactions
      // on one users/{uid} in the same tick cannot both commit against the
      // version they read, and the loser came back FAILED_PRECONDITION — a
      // rejected commit and a browser console error on every single like,
      // measured on two swipes out of two. The SDK replayed it and the data
      // was always right, which is why this went unnoticed for so long; it was
      // never free. One write, no read, no precondition, nothing to lose.
      //
      // `learning` is not part of projectDiscovery, so unlike a profile save
      // this has no public half to keep in step.
      await db().collection('users').doc(uid).update({ learning: learning || {} });
      return true;
    },

    async listCandidates(uid, options) {
      const limit = Math.max(1, Number((options || {}).limit) || DEFAULT_CANDIDATE_LIMIT);
      const pageSize = Math.min(200, Math.max(60, limit * 2));
      const discovery = db().collection('discovery');

      const me = await firestoreAdapter.getUser(uid);
      const myBlocks = me ? me.blocked : [];

      // Everyone recently active can be ineligible (already swiped, failing
      // the mutual filters, or out of reach), so a single newest-first slice
      // would eventually report an empty deck while older eligible profiles
      // still exist. Walk the collection with a cursor until the deck is full,
      // the collection is exhausted, or a hard scan cap is hit.
      const out = [];
      const seen = {};
      let cursor = null;
      let scanned = 0;
      let indexed = true;
      while (out.length < limit && scanned < 1500) {
        let snap = null;
        if (indexed) {
          try {
            // Matches the composite index shipped in firestore.indexes.json.
            let query = discovery
              .where('profileComplete', '==', true)
              .where('preferences.discoverable', '==', true)
              .orderBy('lastActiveAt', 'desc')
              .limit(pageSize);
            if (cursor) query = query.startAfter(cursor);
            snap = await query.get();
          } catch (err) {
            // The rest of the walk is the fallback below, from its first page.
            // It runs in document order, where a cursor from this query's
            // newest-first order would skip whoever sorts before that document
            // and was not on the pages already read; `seen` keeps anybody those
            // pages showed from being asked about twice.
            console.warn('[zc.store] Indexed candidate query unavailable, falling back.', err);
            indexed = false;
            cursor = null;
          }
        }
        if (!indexed) {
          // Discoverable profiles, unordered and paged by document: an equality
          // on one field, which Firestore serves from its automatic single-field
          // index, so it works while the composite index above is missing or
          // building.
          //
          // It keeps `discoverable == true` because firestore.rules requires it.
          // A paused projection is readable only by the accounts that know the
          // person, and the rules are not a filter, so a query that does not say
          // `discoverable == true` is refused whole. There used to be two fallbacks
          // here, newest-first and then unordered, and neither said it; both would
          // now only ever be refused. Newest-first with the filter does not replace
          // the first of them: Firestore's index documentation lists an equality on
          // one field ordered by another as a query that needs a composite index of
          // its own, and a missing index is the reason this branch runs. (The
          // emulator builds indexes on demand, so nothing here can measure that.)
          let query = discovery.where('preferences.discoverable', '==', true).limit(pageSize);
          if (cursor) query = query.startAfter(cursor);
          snap = await query.get();
        }
        if (snap.empty) break;
        cursor = snap.docs[snap.docs.length - 1];
        scanned += snap.size;

        // Every filter that costs nothing runs first, and "have I swiped on them"
        // runs last, because it is now the only one that costs a read. The
        // filters are all conjunctive so the order changes no answer — it
        // changes who gets asked about. Someone excluded by the mutual age or
        // gender filter is never looked up at all.
        const shortlist = [];
        snap.forEach(function (doc) {
          if (doc.id === uid || seen[doc.id]) return;
          seen[doc.id] = true;
          if (myBlocks.indexOf(doc.id) !== -1) return;
          // People I blocked are filtered above, from my own private document. People
          // who blocked *me* are not, and cannot be: their block list is private, and
          // any signal this client could read to filter on would tell its user they had
          // been blocked — which is the one thing a block is supposed not to announce.
          // The deck therefore still shows them; the rules stop the contact.
          const candidate = docToUser(doc);
          if (!candidate) return;
          // Cheap mutual gender/age pre-filters (same semantics as the
          // engine's hard filters) and the engine's own distance filter, so
          // ineligible profiles do not use up the page budget or the deck's
          // places; the rest stay with the engine. See `takesPlace`.
          if (me && !takesPlace(me, candidate)) return;
          shortlist.push(candidate);
        });

        // Ask about only as many as the deck still has room for, then only as
        // many again as that left unfilled. A page whose first sixty are all
        // unswiped costs six queries, not the twelve the whole page would.
        let taken = 0;
        while (taken < shortlist.length && out.length < limit) {
          const want = shortlist.slice(taken, taken + (limit - out.length));
          taken += want.length;
          const swiped = await alreadySwiped(uid, want.map(function (c) { return c.uid; }));
          want.forEach(function (candidate) {
            if (out.length >= limit) return;
            if (swiped[candidate.uid]) return;
            out.push(candidate);
          });
        }

        if (snap.size < pageSize) break;
      }
      return out;
    },

    async getSwipes(uid) {
      let snap;
      try {
        snap = await db().collection('swipes').where('from', '==', uid).orderBy('createdAt', 'desc').get();
      } catch (err) {
        console.warn('[zc.store] Ordered swipe query unavailable, falling back.', err);
        snap = await db().collection('swipes').where('from', '==', uid).get();
      }
      // The data export is the app's only caller, and it writes this into a file
      // as the whole swipe history; see fromServer.
      fromServer(snap, 'Your swipes');
      const out = [];
      snap.forEach(function (doc) {
        const data = doc.data() || {};
        out.push({
          id: doc.id,
          from: data.from,
          to: data.to,
          action: normalizeAction(data.action),
          createdAt: toIso(data.createdAt)
        });
      });
      out.sort(function (a, b) {
        return (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0);
      });
      return out;
    },

    async recordSwipe(fromUid, toUid, action, count) {
      // Written only for an account that still exists. A device keeps its
      // session for an account deleted on another one, and the rules let it
      // create a swipe from itself (confirmAccount says why). A deck left
      // open there stored one: measured against the emulators, a like
      // pressed after the other device had deleted the account stored
      // swipes/{uid}_{them} with neither users/{uid} nor discovery/{uid}
      // beside it, while the deck stayed signed in and logged nothing. That
      // is a like aimed at somebody from an account nobody can sign in as any
      // more, which their who-liked-you count goes on counting, and nothing in
      // the app removes it short of their deleting their own account. A pass
      // and a super like were stored the same way. The deck reads users/{uid}
      // before every swipe it writes: its budget check before a like or a super
      // like, and before a pass the read that hands back the table its learning
      // is built on (persistSwipe in dashboard.js). When that read found the
      // document missing, the account is asked about here, as updateUser asks
      // before it builds one: on 'gone' nothing is written and the session
      // ends, and on 'unknown' nothing is written either, and the swipe can be
      // tried again. A swipe after a read that found the document asks Firebase
      // nothing, and costs what it did.
      if (foundMissing[fromUid]) await confirmAccount(fromUid);
      const act = normalizeAction(action);
      const id = swipeId(fromUid, toUid);
      const ref = db().collection('swipes').doc(id);
      const swipe = function () {
        return { id: id, from: fromUid, to: toUid, action: act, createdAt: nowIso() };
      };

      // Swipes are immutable: the rules allow create and delete but never update, and a
      // set() over an existing document counts as an update. Re-recording the same pair
      // (two tabs on one deck, or a retry whose first write actually landed) therefore
      // writes no swipe, runs the match check again on the decision that stands, and
      // says the pair was decided already: see `decidedEarlier`. Changing your mind
      // goes through undoSwipe, which deletes the document so the next record creates
      // it afresh.
      let effective = act;
      let existed = false;
      if (count) {
        // A swipe that spends a counter is written with it, in one transaction, so
        // the two land together or not at all. The deck used to write the swipe and
        // then bump the counter in a transaction of its own, three round trips
        // later, and a page left in between kept the swipe and lost the count: round
        // 31 measured a like at 24 of 25 stored and never counted when the deck was
        // left 100 to 124 ms after it, and the deck loaded again offered one more
        // like than the plan allows. The account is read only once the swipe is
        // found missing: a transaction that read it checks at commit that it has not
        // moved, and a pair already decided writes nothing, so it has nothing to
        // check users/{uid} against. With no users/{uid} to count in, the swipe is
        // written without a count, as bumpUsage fails open on one that is missing.
        // firestore.rules evaluates each write in the commit on its own, so the
        // counter's update keeps the evaluation budget it has alone: measured
        // against the emulator with userDocOk padded, twelve clauses to spare
        // either way.
        const userRef = db().collection('users').doc(fromUid);
        const today = todayKey();
        let counted = null;
        await db().runTransaction(async function (tx) {
          const snap = await tx.get(ref);
          existed = snap.exists;
          counted = null;
          effective = existed ? normalizeAction((snap.data() || {}).action) : act;
          if (existed) return;
          const user = await tx.get(userRef);
          tx.set(ref, swipe());
          if (!user.exists) return;
          counted = nextUsage((user.data() || {}).usage, count, 1, today);
          tx.update(userRef, { usage: counted });
        });
        if (counted) noteUsage(fromUid, counted);
      } else {
        const existing = await ref.get();
        existed = existing.exists;
        if (existed) effective = normalizeAction((existing.data() || {}).action);
        else await ref.set(swipe());
      }
      // The who-liked-you listener watches swipes aimed *at* this account, so
      // it never hears about this one. Telling it directly costs no read and
      // is the difference between a badge that goes down when you answer
      // somebody and one that does not.
      if (!existed) noteAnswered(fromUid, toUid, true);

      // Everything from here happens *after* the decision is in storage, so a
      // failure below is not a lost swipe — it is a swipe that landed and an
      // exchange that did not finish. The rejection says so, because the deck
      // cannot tell from the outside and its old comment claimed it could:
      // "only this write failing means the swipe is not stored" was true of the
      // line above it and of nothing after.
      //
      // The distinction is not cosmetic. Putting the card back invites a second,
      // contradictory decision, and a recorded swipe stands — the store keeps
      // the first one and answers the second with the decision on record, so
      // the deck would be showing a choice the account no longer has.
      try {
        const outcome = await recordMatchFor(fromUid, toUid, effective);
        return existed ? decidedEarlier(outcome, effective) : outcome;
      } catch (err) {
        throw storedSwipeFailure(err, existed ? effective : null);
      }
    },


    /**
     * Finish a match check that was started and never answered.
     *
     * Delegates to the adapter's own — and only — match-creating path, so the
     * block handling, the id convention, the document shape, create-if-absent
     * and the deliberate silence on a refusal are all inherited rather than
     * written a second time. A second writer of the match shape is exactly the
     * divergence this file has been burned by.
     *
     * The swipe is READ rather than taken on trust from the note. The rules
     * prove only that the other person liked me and never look at my side, so a
     * note that outlived its swipe — a rewind on another device, a swipe write
     * that never landed — would be a server-permitted resurrection. A stored
     * `pass` falls out for free: the match path returns `{matched:false}` for a
     * non-positive action.
     * @param {string} fromUid the swiper
     * @param {string} toUid the person swiped on
     * @returns {Promise<{matched:boolean, matchId:string|null, created:boolean}>}
     */
    async finishMatchCheck(fromUid, toUid) {
      const snap = await db().collection('swipes').doc(swipeId(fromUid, toUid)).get();
      if (!snap.exists) return { matched: false, matchId: null, created: false };
      return recordMatchFor(fromUid, toUid, normalizeAction((snap.data() || {}).action));
    },
    async undoSwipe(fromUid, toUid) {
      const swipeRef = db().collection('swipes').doc(swipeId(fromUid, toUid));
      const matchRef = db().collection('matches').doc(pairId(fromUid, toUid));

      // Read the match and delete the swipe in one transaction, and refuse if
      // the match is there. Both halves matter.
      //
      // The refusal, because the caller cannot make this decision. dashboard.js
      // does check — "Rewind cannot undo a match" — but against `entry.matched`,
      // which is stamped when the swipe is written and never looked at again.
      // It is true only for the swipe that completed the pair. Like somebody
      // who has not liked you back and it is false, correctly; when they like
      // you back a minute later the match exists, messages can already be in
      // it, and the flag still says there is nothing to protect. Undoing then
      // is not undoing your own action — it deletes a conversation from
      // somebody who never touched the rewind button, and they are not told.
      //
      // The transaction, because the whole failure is a race. A get() followed
      // by a delete() leaves exactly the window being closed here: a match
      // created in between would be missed the same way, for the same reason.
      // Firestore replays a transaction whose read has moved, so the retry
      // sees the match that appeared.
      const outcome = await db().runTransaction(async function (tx) {
        const snap = await tx.get(matchRef);
        if (snap.exists) return { ok: false, reason: 'matched' };
        // Whether the swipe is still there is not asked: another tab may have rewound
        // it first, or this may be a retry, and the delete goes ahead either way.
        // firestore.rules allows the author its id names to delete a missing swipe,
        // as it allows them to read one, so a second undo answers `{ ok: true }`
        // exactly as the demo adapter's does, and no read is spent finding out.
        tx.delete(swipeRef);
        return { ok: true };
      });
      // An answered like becomes unanswered again, and the badge counts it.
      if (outcome.ok) noteAnswered(fromUid, toUid, false);
      return outcome;
    },

    async getLikesReceived(uid) {
      const pending = await waitingLikers(uid);
      if (!pending.length) return [];
      const users = await fetchProfiles(pending);
      // No "and they have not blocked me" filter, because there cannot be one here.
      // These profiles come from `discovery/{uid}`, and projectDiscovery deliberately
      // leaves `blocked` out — publishing who somebody has blocked is its own
      // disclosure. This line used to read `user.blocked.indexOf(uid) === -1`, which
      // normalizeUser makes a filter over an always-empty array: it excluded nobody and
      // looked like it did. The demo adapter reads whole private documents, so its copy
      // of the check works, and the two quietly disagreed about a safety feature.
      // Where a block is actually enforced is `firestore.rules`, on match creation,
      // where a rule can read a private document no client may.
      return pending
        .map(function (from) { return users[from]; })
        .filter(function (user) { return !!user; });
    },

    async countLikesReceived(uid) {
      // `getLikesReceived` without its last step, which is the whole point:
      // no `fetchProfiles`, so no profile is read, billed, or left behind in
      // the face cache.
      return (await waitingLikers(uid)).length;
    },

    async getMatches(uid) {
      const collection = db().collection('matches');
      let snap;
      try {
        snap = await collection.where('users', 'array-contains', uid).orderBy('lastMessageAt', 'desc').get();
      } catch (err) {
        console.warn('[zc.store] Ordered match query unavailable, sorting client-side.', err);
        snap = await collection.where('users', 'array-contains', uid).get();
      }
      // The data export is the app's only caller; see fromServer.
      fromServer(snap, 'Your matches');
      const docs = [];
      snap.forEach(function (doc) {
        const data = doc.data() || {};
        data.id = data.id || doc.id;
        docs.push(data);
      });
      const users = await fetchProfiles(docs.map(function (match) { return otherOf(match, uid); }),
        { conversation: true });
      return docs
        .map(function (match) { return toMatchView(match, uid, users[otherOf(match, uid)]); })
        .sort(byRecency);
    },

    async getMatch(matchId, uid) {
      const snap = await db().collection('matches').doc(matchId).get();
      if (!snap.exists) return null;
      const data = snap.data() || {};
      data.id = data.id || snap.id;
      const viewer = uid || currentUid() || (Array.isArray(data.users) ? data.users[0] : null);
      const otherUid = otherOf(data, viewer);
      const users = await fetchProfiles([otherUid], { conversation: true });
      return toMatchView(data, viewer, users[otherUid]);
    },

    async unmatch(matchId, uid) {
      const ref = db().collection('matches').doc(matchId);
      const snap = await ref.get();
      if (!snap.exists) {
        // Ended already: by this person on another page, or by the other
        // person. An end whose look after the match's delete was not answered
        // (see below) left whatever arrived before that delete, so this looks
        // under the id once more, for the asker the id names, and an end
        // asked for again finishes the one before it. It costs the one read
        // an empty answer costs, and it decides nothing: the match was gone
        // before this asked.
        if (uid && inPairOf(matchId, uid)) await lookAfterEnd(ref);
        return { ok: true, removed: false };
      }
      const data = snap.data() || {};
      if (uid && Array.isArray(data.users) && data.users.indexOf(uid) === -1) {
        throw new Error('You are not part of that match.');
      }
      // The like of the person ending it becomes a pass, before anything is
      // removed. Deleting the match alone left both likes under it, and the
      // create rule's only proof is that the other person liked the caller: so
      // they could write the match again from the console, and any deck tab of
      // either person's still showing the card, or a pending-match note on a
      // device this did not run on, did write it, since recordSwipe and
      // finishMatchCheck both repair a mutual pair with no match. With a pass
      // on record the pair is no longer mutual: the other person has no like
      // left to prove, and in the app only a fresh like after a rewind matches
      // them again. First, so a failure past it leaves the conversation whole
      // for a retry, where the reverse order would leave a retry no match to
      // find and both likes still in place. One write: the rules let the
      // author turn their own swipe into a pass and change nothing else, so
      // this is an update of the like, or a create if there is none. It used
      // to be a delete and then a create, and a page closed or cut off between
      // the two left no swipe under a live match, which put the person they
      // were still matched with back in their deck and their who-liked-you
      // list. A match naming nobody else gets no pass, as in the demo adapter.
      const other = uid ? otherOf(data, uid) : null;
      if (other && other !== uid) {
        await db().collection('swipes').doc(swipeId(uid, other)).set({
          id: swipeId(uid, other),
          from: uid,
          to: other,
          action: 'pass',
          createdAt: nowIso()
        });
      }
      // The messages, then the match, then the messages again. First, so that a
      // read the server does not answer stops the unmatch with the match and
      // its messages still there for a retry. The match's delete is what stops
      // anything new: the rules refuse a message under a match that has gone.
      // But a message written after the first look and before that delete
      // landed was left under the deleted match, and with the message rules
      // proving membership through the match, nobody could read or delete it
      // again. Measured against the emulator, with the other person's shipped
      // sendMessage started 13 to 27 ms into this unmatch, 14 replies in 42
      // were stored and left. The second look takes whatever arrived in
      // between: the rules let either person the id names read and delete
      // under it with the match gone, and nothing can arrive after it. With
      // nothing there it costs one read.
      //
      // That look cannot undo the end, so it cannot fail it either. It used to
      // throw like the first, after the match had gone: measured against the
      // emulators with the connection taken away for that query alone, the
      // unmatch rejected with `unavailable`, and matches.js said "That did not
      // go through. Please try again." over a conversation that had ended and
      // could not be tried again, and returned before it saved the block that
      // "Block and unmatch" had asked for. Whatever it could not take stays
      // readable and deletable by both people the id names, and is looked for
      // again by an end asked for again (above) and by account deletion.
      await deleteMatchMessages(ref);
      try {
        await ref.delete();
      } catch (err) {
        // Ended by the other person while this ran. Two people ending the
        // same conversation at once each read the match, record their pass
        // and look at the conversation before this delete, so the slower
        // delete lands on a match the faster one has already deleted, and
        // firestore.rules refuses a delete of a match that is gone, to its
        // own two people too. Measured against the emulator in round 31 with
        // two copies of the shipped store, one per person, under the real
        // rules: started 0 to 30 ms apart, the slower rejected
        // permission-denied in each of 22 tries, the match gone; only from
        // 40 ms apart did it find the match gone at its first read and answer
        // removed: false. In a page, matches.js then said "That did not go
        // through. Please try again." and returned before the block "Block
        // and unmatch" had asked for, in 4 of 4 tries at 1280x800. So a
        // refusal is followed by a read of the match, and a match the server
        // says is gone is an end that has happened: it is answered as an end
        // asked for once the match has gone is (above), with the same look
        // under the id. An answer from the cache, or none, says nothing
        // either way, and the refusal stands. The read is spent only when
        // the delete is refused.
        if (!isPermissionDenied(err)) throw err;
        const now = await ref.get().catch(function () { return null; });
        if (!now || now.exists || (now.metadata && now.metadata.fromCache)) throw err;
        await lookAfterEnd(ref);
        return { ok: true, removed: false };
      }
      await lookAfterEnd(ref);
      return { ok: true, removed: true };
    },

    async getMessages(matchId, options) {
      const limit = Math.max(1, Number((options || {}).limit) || DEFAULT_MESSAGE_LIMIT);
      // The data export is the app's only caller; see fromServer.
      const snap = fromServer(await db().collection('matches').doc(matchId).collection('messages')
        .orderBy('createdAt', 'desc').limit(limit).get(), 'This conversation');
      const out = [];
      snap.forEach(function (doc) {
        const data = doc.data() || {};
        out.push({ id: doc.id, from: data.from, text: String(data.text || ''), createdAt: toIso(data.createdAt) });
      });
      return out.reverse();
    },

    async sendMessage(matchId, fromUid, text) {
      const body = normalizeText(text);
      if (!body) throw new Error('Message cannot be empty.');
      const matchRef = db().collection('matches').doc(matchId);
      const ref = matchRef.collection('messages').doc();
      const message = { id: ref.id, from: fromUid, text: body, createdAt: nowIso() };
      await ref.set(message);

      // Update the conversation preview + the other side's unread counter.
      let gone = false;
      try {
        const snap = await matchRef.get();
        // The conversation ended while the message was on its way. The match
        // was there when the message was stored, or the rules would have
        // refused it, and the server says it has gone since: an unmatch or an
        // account deletion deleted it in between. Such a message used to be
        // left under the deleted match, where nobody could read or delete it,
        // and this resolved, so matches.js said "Message sent." for it.
        // Measured against the emulator, it resolved for each of the 14
        // replies in 42 left that way while the other person's unmatch ran. It
        // is taken back now, which the rules let its author do with the match
        // gone, and the send is refused as a send into a match already gone
        // is, so matches.js gives the words back. The unmatch looks under the
        // id again after its delete as well, and whichever gets there first
        // takes it. An answer from the cache says nothing either way.
        gone = !snap.exists && !(snap.metadata && snap.metadata.fromCache);
        const data = snap.data() || {};
        const other = otherOf(data, fromUid);
        const patch = {};
        // The preview only when this message is the thread's latest. A message
        // sent with no connection waits in the page and is committed when the
        // connection comes back, which can be after the other person has
        // written; an unconditional preview then put the older message back as
        // the latest in both lists, and took `lastMessageAt`, which they sort
        // by, back in time with it. The thread is ordered by `createdAt`, and
        // this compares the same stamps. The count is owed either way. This
        // reads and then writes, so a newer preview from the other side that
        // lands between the two can still be replaced; a transaction would
        // close that window, and would answer every such meeting with a
        // rejected commit and a retry instead.
        const shown = toIso(data.lastMessageAt);
        if (!shown || Date.parse(message.createdAt) >= Date.parse(shown)) {
          patch.lastMessage = body;
          patch.lastMessageAt = message.createdAt;
        }
        const FV = fieldValue();
        if (other) {
          patch['unread.' + other] = FV ? FV.increment(1) : (Number((data.unread || {})[other]) || 0) + 1;
        }
        if (!gone && Object.keys(patch).length) await matchRef.update(patch);
      } catch (err) {
        console.warn('[zc.store] Message sent but the conversation preview did not update.', err);
      }
      if (gone) {
        try {
          await ref.delete();
        } catch (err) {
          console.warn('[zc.store] A message sent as its conversation ended could not be taken back.', err);
        }
        throw new Error('That conversation no longer exists.');
      }
      return message;
    },

    listenMatches(uid, cb, onError) {
      try {
        // No `orderBy`, deliberately. An ordered query here would want a
        // composite index that `getMatches` has a documented fallback for, and
        // a listener has no good place to fall back from; the list is one row
        // per conversation, so sorting it in the browser costs nothing.
        //
        // A snapshot listener is what makes this affordable at all. It bills
        // the documents it first delivers and then only the ones that change,
        // so a tab left open costs nothing while nothing happens — where the
        // twenty-second poll it replaces spent two reads per match every time,
        // forever, whether or not anything had moved.
        return db().collection('matches').where('users', 'array-contains', uid)
          .onSnapshot(function (snap) {
            const rows = [];
            snap.forEach(function (doc) { rows.push(matchRow(doc.data() || {}, doc.id, uid)); });
            cb(rows.sort(byRecency));
          }, function (err) {
            // Warning and stopping there is what left a page staring at a
            // skeleton with nothing to click: the caller was never told, so it
            // could not tell "still loading" from "this will never arrive".
            console.warn('[zc.store] Live match stream failed.', err);
            if (typeof onError === 'function') onError(err);
          });
      } catch (err) {
        console.warn('[zc.store] Could not open the live match stream.', err);
        // Asynchronously, so a caller that has not finished wiring up yet still
        // hears it — the same reason the demo adapter's first delivery is async.
        if (typeof onError === 'function') {
          Promise.resolve().then(function () { onError(err); });
        }
        return function () { /* nothing to unsubscribe */ };
      }
    },

    listenLikesReceived(uid, cb, onError) {
      // Whether each sender has been answered is remembered rather than
      // recomputed. The first delivery has to look them all up; after that only
      // a sender this account has not seen before costs a read, and a sender it
      // answers itself costs none at all — `recordSwipe` says so directly
      // through noteAnswered, because it already knows.
      const watcher = {
        uid: uid,
        senders: [],
        answered: {},
        blocks: [],
        stopped: false,
        // True from the subscription until the first count is delivered, and
        // never again. Until then every answer the count holds was learned
        // since it subscribed; after it, a lookup asks about newcomers alone
        // and hands on what is remembered for the rest — answers that can have
        // gone stale without this count hearing, which is what `waitingLikers`
        // must not take. It joins a count only while this holds, and `waiters`
        // is where it waits. A first lookup that fails, or a count that stops,
        // clears it too, and sends anyone waiting to read for themselves.
        looking: true,
        waiters: [],
        waiting: function () {
          return watcher.senders.filter(function (from) {
            return watcher.answered[from] === false && watcher.blocks.indexOf(from) === -1;
          });
        },
        // Release everyone waiting, with the answer — or with null when there is
        // none to give, because a lookup failed or the count has stopped, which
        // sends them to look for themselves. Never on a partial answer: an
        // earlier lookup can land while a later delivery's newcomers are out.
        settle: function (failed) {
          const complete = watcher.senders.every(function (from) {
            return watcher.answered[from] !== undefined;
          });
          if (!complete && !failed) return;
          watcher.looking = false;
          const answer = complete && !failed && !watcher.stopped ? watcher.waiting() : null;
          watcher.waiters.splice(0).forEach(function (resolve) { resolve(answer); });
        },
        deliver: function () {
          if (watcher.stopped) return;
          // Here and not in `settle`, which waits for every sender to have an
          // answer: somebody who likes this account while the first lookup is
          // out sends a second one, the first lands and is counted without
          // them, and from then on the count is remembering answers.
          watcher.looking = false;
          const count = watcher.waiting().length;
          try {
            cb(count);
          } catch (err) {
            console.warn('[zc.store] A live like listener threw.', err);
          }
        }
      };
      likeWatchers.push(watcher);

      // A stream that has died is over, and so is its watcher. Retired here as
      // well as in the unsubscribe below, because the caller is told to let go
      // and may never call that: a watcher left in `likeWatchers` would go on
      // being driven by `noteAnswered` and keep painting a dead stream's count.
      // Then the caller is told — once, and asynchronously when it happens
      // during the call itself, so a caller still assigning the handle hears it.
      let died = false;
      function die(err, later) {
        if (died) return;
        died = true;
        watcher.stopped = true;
        const index = likeWatchers.indexOf(watcher);
        if (index !== -1) likeWatchers.splice(index, 1);
        watcher.settle(true);
        if (typeof onError !== 'function') return;
        if (later) Promise.resolve().then(function () { onError(err); });
        else onError(err);
      }

      let stop = function () { /* nothing to unsubscribe */ };
      try {
        stop = db().collection('swipes')
          .where('to', '==', uid)
          .where('action', 'in', ['like', 'super'])
          .onSnapshot(function (snap) {
            const senders = positiveSenders(snap);
            watcher.senders = senders;
            // Forget anybody who has gone, so the map cannot grow forever.
            Object.keys(watcher.answered).forEach(function (from) {
              if (senders.indexOf(from) === -1) delete watcher.answered[from];
            });
            const unknown = senders.filter(function (from) {
              return watcher.answered[from] === undefined;
            });
            if (!unknown.length) {
              watcher.settle();
              watcher.deliver();
              return;
            }
            // The block list is re-read only when there is a new sender to
            // judge, so a delivery that adds nobody costs nothing.
            //
            // Whether each sender was answered is asked in batches, through the
            // same `alreadySwiped` the deck uses. It used to be one `get` per
            // sender — and a `get` of a document that does not exist is still a
            // read, while a PENDING like is by definition one whose answer does
            // not exist. So the badge paid a full read per waiting person to
            // learn that they were waiting: 1 + 2M on the first delivery of
            // every page, for M people. A key query bills what it finds, with a
            // floor of one per ten asked about; nobody answered costs one read
            // per batch, not one per person. Measured in
            // `store-tests/specs/21-navigation-cost.store.js`.
            firestoreAdapter.getUser(uid).then(function (me) {
              watcher.blocks = me ? me.blocked : [];
              return alreadySwiped(uid, unknown);
            }).then(function (answered) {
              unknown.forEach(function (from) { watcher.answered[from] = answered[from] === true; });
              watcher.settle();
              watcher.deliver();
            }, function (err) {
              console.warn('[zc.store] Live like count failed.', err);
              watcher.settle(true);
            });
          }, function (err) {
            // No client-side fallback for the `in` query, and getLikesReceived no
            // longer has one either: the only other query, everything aimed at
            // this account, can return a pass, which firestore.rules refuses. A
            // listener's error arrives asynchronously besides, so "try the other
            // query" would mean holding two subscriptions and reconciling them.
            // The emulator and production both support `in`; a failure here means
            // the badge stops updating, not that anything is lost.
            //
            // Stops updating — and used to stop SILENTLY, with no way back. This
            // listener took no error handler, so `app.js` kept holding the dead
            // handle and its `if (!likeStop)` refused every re-subscription for the
            // life of the page: the same defect `listenMatches` had and lost a
            // round earlier, left behind on its sibling.
            console.warn('[zc.store] Live like stream failed.', err);
            die(err, false);
          });
      } catch (err) {
        console.warn('[zc.store] Could not open the live like stream.', err);
        die(err, true);
      }
      return function () {
        watcher.stopped = true;
        const index = likeWatchers.indexOf(watcher);
        if (index !== -1) likeWatchers.splice(index, 1);
        watcher.settle(true);
        stop();
      };
    },

    listenMessages(matchId, cb) {
      try {
        // Descending, then reversed for display — the same shape getMessages
        // uses twenty lines above, and for the same reason.
        //
        // This used to ask for the 500 *oldest* messages instead. Under 500
        // that is indistinguishable; at 500 the window fills with the start of
        // the conversation and never moves again, so every later message is
        // written, stored, counted as unread by the other side, and never
        // delivered to this listener. The chat simply stops updating, with no
        // error anywhere, for as long as the conversation lives. The demo
        // adapter delivers every message and so never had the ceiling.
        //
        // `pending` marks a message this client has written and the server
        // has not taken yet. The SDK delivers its own writes at once, before
        // any acknowledgement, and with no connection it holds them in memory
        // only: offline persistence is off, so leaving the page throws them
        // away. Unmarked, that delivery looked exactly like a stored message,
        // and the chat drew a message about to be lost as sent. The demo
        // adapter delivers only what it has already stored, so it never sets
        // the flag, and an acknowledged message here carries no `pending` key
        // at all. `includeMetadataChanges` is what makes the acknowledgement
        // arrive: it changes no data, only the snapshot's metadata, and
        // without it the mark would outlive the write it describes.
        //
        // It also brings a snapshot every time the connection drops or comes
        // back, with no message changed, and those are not passed on. Passed
        // on, they were the same list again, and matches.js repainted an empty
        // conversation's openers on each one, taking a keyboard user's focus
        // with them. The demo adapter drops a list it has already delivered
        // too. A message's own pending state changing is a document change
        // here, so the acknowledgement still gets through.
        let delivered = false;
        return db().collection('matches').doc(matchId).collection('messages')
          .orderBy('createdAt', 'desc')
          .limit(LIVE_MESSAGE_WINDOW)
          .onSnapshot({ includeMetadataChanges: true }, function (snap) {
            if (delivered && !snap.docChanges({ includeMetadataChanges: true }).length) return;
            delivered = true;
            const out = [];
            snap.forEach(function (doc) {
              const data = doc.data() || {};
              const message = { id: doc.id, from: data.from, text: String(data.text || ''), createdAt: toIso(data.createdAt) };
              if (doc.metadata && doc.metadata.hasPendingWrites) message.pending = true;
              out.push(message);
            });
            cb(out.reverse());
          }, function (err) {
            console.warn('[zc.store] Live message stream failed.', err);
          });
      } catch (err) {
        console.warn('[zc.store] Could not open the live message stream.', err);
        return function () { /* nothing to unsubscribe */ };
      }
    },

    async markRead(matchId, uid) {
      const patch = {};
      patch['unread.' + uid] = 0;
      try {
        await db().collection('matches').doc(matchId).update(patch);
        return true;
      } catch (err) {
        console.warn('[zc.store] Could not clear the unread counter.', err);
        return false;
      }
    },

    async bumpUsage(uid, field, by) {
      // Two tabs swiping at once used to collapse into one increment: both
      // read N, both wrote N+1. A transaction closes that — Firestore replays
      // the whole read-decide-write on contention, so the second attempt sees
      // the first one's number. It writes `usage` and nothing else, which also
      // keeps a swipe from rewriting the doc and re-projecting `discovery`
      // (usage is deliberately absent from that projection).
      const today = todayKey();
      const ref = db().collection('users').doc(uid);
      // Whatever the last attempt managed to read, kept for the offline answer
      // below. `read` is tracked apart from `seen` because the two ways of
      // having no record mean opposite things: a read that landed on a
      // document with no usage really is a fresh day, while a read that never
      // landed knows nothing — and answering 1 there would tell someone who
      // had spent twelve likes today that their budget was untouched.
      let seen = null;
      let read = false;
      try {
        const committed = await db().runTransaction(async function (tx) {
          const snap = await tx.get(ref);
          seen = snap.exists ? (snap.data() || {}).usage : null;
          read = true;
          const usage = nextUsage(seen, field, by, today);
          tx.update(ref, { usage: usage });
          return usage;
        });
        noteUsage(uid, committed);
        return committed;
      } catch (err) {
        // Transactions need a server round-trip, so they fail offline. A
        // counter that did not persist must never take the deck down: warn,
        // hand back the optimistic figure, carry on.
        console.warn('[zc.store] Could not persist usage.', err);
        if (!read) seen = knownUsage.get(String(uid)) || null;
        return nextUsage(seen, field, by, today);
      }
    },

    async reportUser(fromUid, aboutUid, reason, details) {
      const report = shapeReport(fromUid, aboutUid, reason, details);
      // Deterministic id: one report per (reporter, subject) pair, which is
      // what bounds the queue — the rules enforce the same convention and deny
      // updates, so re-reporting the same person cannot rewrite the original.
      report.id = swipeId(fromUid, aboutUid);
      const ref = db().collection('reports').doc(report.id);
      try {
        await ref.set(report);
        return { ok: true, id: report.id, duplicate: false };
      } catch (err) {
        // A denied write is either "already reported" (set over an existing
        // doc counts as an update) or a genuinely invalid report. Our own
        // existing report is readable, so one get tells the two apart.
        const mine = await ref.get().catch(function () { return null; });
        if (mine && mine.exists) return { ok: true, id: report.id, duplicate: true };
        throw err;
      }
    },

    async getMyReports(uid) {
      // The rules permit exactly this query (author-only read). If it fails
      // anyway, that rejects. It used to degrade to an empty list "so the settings
      // page keeps rendering", but the page never needed that: it loads this list
      // on its own and catches the failure itself, with "Could not load your
      // reports". What the empty list did instead was put "You have not reported
      // anyone." on the one panel a report can be retracted from, while the
      // reports sat in the queue. Offline is the case that does not reject by
      // itself; see fromServer.
      const snap = fromServer(await db().collection('reports').where('from', '==', uid).get(), 'Your reports');
      const out = [];
      snap.forEach(function (doc) {
        const data = doc.data() || {};
        out.push({
          id: doc.id,
          from: data.from,
          about: data.about,
          reason: data.reason,
          // Same normalisation the demo adapter stores: trimmed and capped,
          // so both adapters hand the UI presentation-ready text even for a
          // document written outside the app (e.g. by an admin script).
          details: String(data.details || '').trim().slice(0, REPORT_DETAILS_MAX),
          createdAt: toIso(data.createdAt)
        });
      });
      out.sort(function (a, b) {
        return (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0);
      });
      return out;
    },

    async retractReport(fromUid, aboutUid) {
      const ref = db().collection('reports').doc(swipeId(fromUid, aboutUid));
      // Firestore deletes a missing document "successfully", so probe first.
      // The rules deny author reads of missing reports, so PERMISSION_DENIED
      // here is the expected "nothing left to retract" signal. Any other
      // failure (offline, quota, …) must propagate — reporting a report as
      // already-removed while it still sits in the queue would be a lie.
      let snap = null;
      try {
        snap = await ref.get();
      } catch (err) {
        // Through `isPermissionDenied`, not a bare code comparison: the compat
        // SDK namespaces the code as `firestore/permission-denied`, which this
        // line did not accept — so on that SDK a retract of an already-gone
        // report threw at the settings page instead of quietly succeeding. The
        // helper twenty lines up had answered the same question correctly since
        // the round it was written; this was the one caller not asking it.
        if (isPermissionDenied(err)) return { ok: true, removed: false };
        throw err;
      }
      if (!snap.exists) return { ok: true, removed: false };
      await ref.delete();
      return { ok: true, removed: true };
    },

    async getPublicProfile(uid) {
      if (!uid) return null;
      // One-profile read through the same discovery projection every list
      // fetch uses, so the shape and the failure handling stay identical.
      const map = await fetchProfiles([uid]);
      return map[uid] || null;
    },

    async getPublicProfiles(uids, options) {
      // The list form, for `resolveProfiles`: every face the conversation list
      // is missing in ONE `fetchProfiles`, so the face cache is read twice and
      // rewritten once for the whole list. One call a face read it twice and
      // rewrote it once for every face.
      return fetchProfiles(uids, options);
    },

    async deleteAccountData(uid) {
      // The look for this account's own messages wherever they are stored,
      // asked once before anything goes. It is the one read here that needs
      // an index of its own, the collection-group index on `messages.from`
      // that firestore.indexes.json declares, and until that index is built,
      // or on a project it was never deployed to, Firestore refuses it with
      // failed-precondition. Asked only at the end (see there), that refusal
      // came after everything but the account's two documents had gone:
      // measured against the emulator in round 32, with the refusal put in
      // that query's place, the purge rejected failed-precondition having
      // deleted the account's report, its swipe, the like aimed at it, the
      // match and both messages. Asked here first, the refusal comes before
      // anything irreversible, for one read: one of the account's messages,
      // or the one an empty answer costs. The look at the end is still made,
      // for what the sweeps before it leave.
      fromServer(await db().collectionGroup('messages').where('from', '==', uid).limit(1).get(), 'Your messages');

      // Reports this account filed — readable and deletable only by their
      // author, which is exactly what makes this purge possible. Reports about
      // the account are someone else's documents and stay in the queue.
      //
      // First of the deletes, and not wrapped in a warn-and-carry-on. It used
      // to be both: last, and swallowed — so a rejected query left this
      // account's reports in the abuse queue, carrying `from:` an account that
      // no longer existed, while the deletes below still ran and this still
      // returned true.
      //
      // Letting it throw was half the fix. Done in its old position it threw
      // only after the swipes and matches had gone, so the failure it reported
      // left the account's relationships irrecoverably deleted and its identity
      // documents intact — which a first version of this comment described as
      // leaving the account "whole". It does not. Moving it to the front is what
      // makes the sentence true: the one step here with no prior casualty fails
      // before anything irreversible has happened.
      //
      // None of this makes deletion atomic. It is a traversal of several
      // collections with no transaction around it — there cannot be one, on the
      // free tier, from a browser — so a failure later in the walk does leave
      // the account part-way removed. What holds is the property the ORDER is
      // chosen for: `users/{uid}` and `discovery/{uid}` go last, so the identity
      // needed to retry always survives, and deleting either once it has gone
      // succeeds, so a second run, which looks up the rest again, finishes what
      // the first started. `settings.js` tells the user exactly that, in those
      // words. The rest must be looked up: measured against the emulators, the
      // rules refused the delete of a report, a match or a like aimed at the
      // account once it had gone.
      //
      // Every read here is the server's, through fromServer. With no
      // connection a query does not fail: it answers from this page's cache,
      // which holds only what a listener on the page happens to hold.
      // Measured against the emulators, with Settings open and the connection
      // gone: the reports, the swipes and the likes aimed at the account came
      // back empty, and the matches came back as the one match the nav badge
      // listens to, with none of its messages. So the purge deleted that match
      // and the account's two documents and nothing else, none of it reaching
      // the server until the connection came back; then Auth deleted the
      // account, and Settings said "Your account and its data have been
      // deleted." over its own swipe, the like aimed at it, its filed report
      // and the conversation's message, stranded under the deleted match. An
      // answer from the cache now fails the purge like any other failed read:
      // the first read fails before anything is deleted, and a read the server
      // does not answer later in the walk stops it there, for a retry. A write
      // made while the connection is gone waits for it instead: the SDK holds
      // the write, and the walk goes on once the connection is back. Measured
      // in a browser against the emulators, with the connection cut for six
      // seconds just after the reports' read had answered, and again just
      // after a conversation's messages' had: the button said "Deleting…"
      // until it came back, and then the whole account was deleted.
      const reports = fromServer(await db().collection('reports').where('from', '==', uid).get(), 'Your reports');
      await batchDelete(reports.docs.map(function (doc) { return doc.ref; }));

      // Swipes in both directions: the ones this account made, and the likes
      // aimed at it — an inbound like is data about this account and must not
      // outlive it.
      //
      // Likes, not every inbound swipe, because a pass is no longer this
      // account's to see. firestore.rules lets it read a swipe aimed at it only
      // when that swipe is a like or a super like, and refuses a query that could
      // return anything else, so asking for everything aimed at it would fail this
      // whole deletion. A pass aimed at it stays with the account that made it,
      // as that account's own record of a decision, readable by nobody else; the
      // demo adapter leaves it the same way. settings.html promises to remove
      // "every swipe you have made", which this still does.
      //
      // The rules let this account delete a swipe aimed at it only while that
      // swipe is a like or a super like, and refuse it a missing one — so a liker
      // who rewinds between the query and the batch below leaves the batch
      // deleting a miss, or a pass if they swiped again, and the whole batch is
      // refused. Nothing in it was deleted and nothing is wrong: the like it was
      // for is gone. So a refused batch of inbound likes is answered by asking
      // again, once, which no longer lists that swipe. A second refusal is thrown
      // like any other failure, before the account's documents go, so the person
      // can retry. Their own swipes are not asked twice: the rules let the author
      // delete one whatever it says, and a missing one too.
      const swipes = db().collection('swipes');
      const queries = [
        swipes.where('from', '==', uid),
        swipes.where('to', '==', uid).where('action', 'in', ['like', 'super'])
      ];
      const what = ['Your swipes', 'The likes aimed at you'];
      const found = [];
      for (let q = 0; q < queries.length; q += 1) found.push(fromServer(await queries[q].get(), what[q]));

      // Every conversation a like names, one this account made or one aimed at
      // it, with its match there or gone, before any swipe goes.
      //
      // A conversation used to be found only through its match, and either
      // person may delete a match whatever is under it. Measured against the
      // emulator under the real rules: the other person deleting the match from
      // their own client left this account's message under it, and this
      // answered true with the message still stored; a reply sent while the
      // other person's unmatch ran was left the same way, 14 in 42. The rules
      // let either person a match id names read and delete under it with the
      // match gone, and a match is only ever written for two people who have
      // liked each other, so a like names a conversation for as long as the
      // like stands. Not for longer: the other person may delete a like aimed
      // at them, and delete their own or turn it into a pass, and of what
      // that leaves behind, this account's own words are found by the look at
      // the end, and the other person's stay theirs.
      // This account's passes are not looked under, which would cost a read
      // each for what is all but always nothing: ending a conversation turns
      // the ender's like into a pass, and the other person's like, which
      // stays, names it from the other side. Before the swipes go, so a run
      // that fails here leaves them for the next run to find the same
      // conversations from. With nothing under an id it costs one read. Only
      // an id of two halves: the rules name a pair by nothing else, and would
      // refuse the look under one built from a uid with '_' in it, and the
      // purge with it. No sign-in this app offers makes such a uid, so a like
      // aimed at one is a tampered client's own, and no match was ever
      // written for it.
      //
      // Several at a time (fewAtATime), each look still the one it was. One
      // at a time, the wait grew with every like the account had made: with
      // 150 likes and no match, measured against the emulator in round 32
      // under the real rules, the purge made 155 queries one after another,
      // where it was 4 before round 31, and with 20 ms added to each query's
      // answer it took 4.2 s, the median of three runs; eight at a time, with
      // the same reads and writes, it took 0.9 s that way, and 0.95 s once the
      // look asked first (above) made it 305 reads in 156 queries. A look that
      // fails stops any more starting, and the purge throws only once the
      // looks already started have settled, their deletes with them, so
      // nothing of it is still deleting when Settings hears, and the swipes a
      // retry starts from are all still there.
      const pairs = {};
      found[0].docs.forEach(function (doc) {
        const data = doc.data() || {};
        if (isPositive(data.action) && data.to) pairs[pairId(uid, data.to)] = true;
      });
      found[1].docs.forEach(function (doc) {
        const data = doc.data() || {};
        if (data.from) pairs[pairId(uid, data.from)] = true;
      });
      const named = Object.keys(pairs).filter(function (id) { return id.split('_').length === 2; });
      await fewAtATime(named, PAIR_LOOKS_AT_ONCE, function (id) {
        return deleteMatchMessages(db().collection('matches').doc(id));
      });

      for (let q = 0; q < queries.length; q += 1) {
        try {
          await batchDelete(found[q].docs.map(function (doc) { return doc.ref; }));
        } catch (err) {
          if (q === 0 || !isPermissionDenied(err)) throw err;
          const again = fromServer(await queries[q].get(), what[q]);
          await batchDelete(again.docs.map(function (doc) { return doc.ref; }));
        }
      }

      // Every match this account is in, ended as unmatch ends one: its
      // conversation, the match, and its conversation again. The swipes are
      // gone by here, so neither person can write the match back from a like.
      // Deleting the match is what refuses anything new under it, and a
      // message that arrived after the look before it, from the other person
      // or from another device of this account, was left under the deleted
      // match: measured against the emulator, 6 in 42 replies from the other
      // person sent while this ran, and 7 in 42 messages from the account's
      // own other device, with this answering true each time. The look after
      // the delete takes them, and nothing can arrive after it.
      //
      // A match the other person ends while this runs is an end this asked
      // for, too. Their unmatch, their own account deletion, or their delete
      // of the match landing between this list and the delete below leaves
      // that delete aimed at a match that has gone, and firestore.rules
      // refuses it, to its own two people too. Measured against the emulator
      // in round 32 under the real rules: with the other person's shipped
      // unmatch, their deletion or their direct delete run to its end just
      // before this one's delete, the purge rejected permission-denied in each
      // case, part-way, with this account's documents still there, which
      // Settings answers by asking for it to be run again; with the purge and
      // the other person's unmatch started from two copies of the shipped
      // store 0 to 140 ms apart, it rejected in 2 of 87, and 10 to 50 ms
      // apart in 6 of 63; for an account with three matches, the partner of
      // the last unmatching 0 to 150 ms into the purge, in 11 of 62; with
      // the read below, in none of 63 and none of 62. So a refusal is
      // followed by a read of the match, as unmatch does, and a match the
      // server says is gone goes on to the look after the delete, as one this
      // deleted does: a delete of their own takes nothing under the match,
      // and what they wrote before it is there for that look to take. An
      // answer from the cache, or none, says nothing either way, and the
      // refusal stands. The read is spent only when the delete is refused.
      const matches = fromServer(await db().collection('matches').where('users', 'array-contains', uid).get(), 'Your matches');
      for (let i = 0; i < matches.docs.length; i += 1) {
        const ref = matches.docs[i].ref;
        await deleteMatchMessages(ref);
        try {
          await ref.delete();
        } catch (err) {
          if (!isPermissionDenied(err)) throw err;
          const now = await ref.get().catch(function () { return null; });
          if (!now || now.exists || (now.metadata && now.metadata.fromCache)) throw err;
        }
        await deleteMatchMessages(ref);
      }

      // This account's own words, wherever they are still stored, found by
      // what they are rather than by where.
      //
      // Every look above finds a conversation through a document the other
      // person can take away: its match, which either of them may delete, and
      // the likes, which the rules let them delete when aimed at them and
      // delete or pass when their own. Measured against the emulator under
      // the real rules in round 31: the other person deleted the match, this
      // account's like and their own like from their own client, or passed
      // their own, and this answered true with this account's message still
      // stored under the pair, which nothing named any longer, and which the
      // other person could go on reading. firestore.rules lets an account list
      // the messages it wrote across every conversation, and nothing else, so
      // this asks for those, and sweeps each conversation one of them is in,
      // the other person's messages with it, as the looks above do.
      //
      // Last, after every conversation of a match has been swept, so that the
      // answer is only what was left behind: with nothing, the one read an
      // empty answer costs. A message at a time, so that a conversation with
      // many of this account's messages is read once, by its sweep, and not
      // once more here. Only a two-part id under `matches`, for the reason
      // the likes' look gives. A message found again in a conversation this
      // has already swept ends the look rather than going round on it: it was
      // stored since, under a match made since, and a match made during the
      // purge is past what it can promise. The same query was asked once at
      // the start, so that a project without its index refuses it there,
      // before anything has gone; its answer then is no use here, where only
      // what the sweeps left is wanted.
      const swept = {};
      for (;;) {
        const mine = fromServer(await db().collectionGroup('messages').where('from', '==', uid).limit(1).get(), 'Your messages');
        const pair = mine.empty ? null : mine.docs[0].ref.parent.parent;
        if (!pair || !pair.parent || pair.parent.id !== 'matches' || !inPairOf(pair.id, uid) || swept[pair.id]) break;
        swept[pair.id] = true;
        await deleteMatchMessages(pair);
      }

      // The public projection and the private document, in one batch, with
      // nothing swallowed.
      //
      // discovery/{uid} is the half of an account other people read: display
      // name, photo, the profile fields the deck needs. It used to be deleted
      // inside a .catch that warned and carried on, so a rejected delete still
      // went on to delete the private document, and returned true. That is
      // the worst outcome this function has: the person is told their
      // account is gone, the document they could have retried from is the
      // one that went, and what survives is the copy every signed-in user can
      // read.
      //
      // Failing here instead leaves the account whole and the error visible,
      // which is a state somebody can act on. store-tests/specs/07-deletion
      // proves the purge reaches everything; this makes a purge that could not
      // say so.
      //
      // One batch, because the two went one after the other, the projection
      // first, and a save landing between them put the account back in other
      // people's decks. Another device still signed in to the account saves
      // through updateUser, which found users/{uid} still there, so asked
      // Firebase nothing (confirmAccount), and wrote discovery/{uid} again
      // from it, profileComplete and discoverable true; the second delete
      // then took users/{uid} and left that projection with no account
      // behind it. Measured against the emulators, as the account under the
      // real rules, with the other device's save on a client of its own,
      // started as the purge sent the projection's delete: 9 purges in 40
      // left it, and another account's deck dealt it. Both devices there
      // were @firebase/rules-unit-testing's clients, firebase 12.18,
      // whichever SDK the store suite was pinned to. A batch deletes both or
      // neither, so a save lands before it, and the batch deletes what the
      // save wrote, or after it, and finds users/{uid} gone. Firebase
      // answers that the account is live until Settings deletes the sign-in,
      // which it does next, at once, or after a second password prompt when
      // the purge outlasted Firebase's recent-login window, so a save in
      // that gap builds both documents again, which nothing can delete once
      // the sign-in has gone, and updateUser builds them
      // incomplete, whatever the save sent and on every attempt, which no deck
      // deals; a save that finishes a profile, landing in the same gap after
      // one of those, still finishes it, and decks deal that (see there). Run
      // the same way with the batch and updateUser as it is now, three times,
      // all 120 Settings saves did that, and so did all 60 saves that finish a
      // profile; no deck dealt any of them. The same two writes as before, in
      // one round trip.
      const last = db().batch();
      last.delete(db().collection('discovery').doc(uid));
      last.delete(db().collection('users').doc(uid));
      await last.commit();
      return true;
    },

    // Demo-only helpers: inert against a real project.
    async seedDemo() {
      return false;
    },

    async resetDemo() {
      throw new Error('Demo data can only be reset in demo mode.');
    },

    async exportDemo() {
      return null;
    },

    async importDemo() {
      return false;
    }
  };

  /* ------------------------------------------------------------------------
     7. Facade
     ------------------------------------------------------------------------ */

  const mode = (ZC.config && ZC.config.mode === 'firebase' && ZC.firebase && ZC.firebase.db) ? 'firebase' : 'demo';
  const adapter = mode === 'firebase' ? firestoreAdapter : demoAdapter;

  // Resolves once the adapter can serve reads (demo mode seeds itself first).
  const ready = (async function initStore() {
    try {
      await adapter.init();
      return true;
    } catch (err) {
      console.warn('[zc.store] Adapter initialisation problem — continuing anyway.', err);
      return false;
    }
  })();

  /**
   * When each uid last had its `lastActiveAt` written, in `localStorage` rather
   * than in memory.
   *
   * This was a bare `{}`, and in a multi-page app that is not a throttle. Every
   * page here is its own HTML document, so every navigation is a fresh JS context
   * with an empty map — and `app.js` calls `touchActive` on every page that
   * resolves a user. Six pages in a minute was six touches — twelve Firestore
   * writes, since each touch writes `users/{uid}` and then `discovery/{uid}` —
   * while `docs/ARCHITECTURE.md` said "one write per five minutes". The bound
   * held only within a single page, which is the one case it was not needed for.
   *
   * Storage failures are not an error here: a throttle that cannot remember is a
   * throttle that lets the write through, which is the safe direction — the write
   * is what keeps the activity score honest.
   */
  let touchMemo = {};

  /**
   * True while the newest stamps are in memory only, because storage refused them.
   *
   * The reason this flag exists rather than an unconditional merge: without it memory
   * outranks storage even when storage is working, and a page that reads a stamp its
   * predecessor wrote would prefer its own older copy — which is the property
   * `store-tests` pins with "reads it back, so a new page throttles on what the last
   * one wrote". So the merge happens only after a write has actually failed.
   */
  let touchUnsaved = false;

  function readLastTouch() {
    // Storage first, so the bound spans navigations; the in-memory copy is the
    // fallback for a browser that has storage disabled or full, where the throttle
    // should still hold within the page rather than vanishing entirely.
    const stored = readJson(KEYS.lastTouch, null);
    if (!isPlainObject(stored)) return touchMemo;
    if (!touchUnsaved) return stored;

    // Storage is READABLE but not writable — an origin at its quota, which is not the
    // same case as storage being disabled. The stored map parses, so the branch above
    // returned it and the in-memory copy was never consulted: every page load, and
    // every touch within a page, wrote again. That is the throttle collapsing to
    // nothing in exactly the situation it was moved into storage to survive.
    // Later stamp wins per uid, so a tab that CAN write still counts for one that
    // cannot.
    const merged = {};
    Object.keys(stored).forEach(function (uid) { merged[uid] = stored[uid]; });
    Object.keys(touchMemo).forEach(function (uid) {
      const mine = Number(touchMemo[uid]);
      if (mine && !(Number(merged[uid]) > mine)) merged[uid] = mine;
    });
    return merged;
  }

  function saveLastTouch(map) {
    touchMemo = map;
    // Deliberately not `writeJson`: that reports a failed write to the user, and a
    // failed write HERE is not something the user did or can act on. In Firebase
    // mode its sentence — "Browser storage is unavailable, so changes will not be
    // saved" — is simply false; every change is saved, to Firestore. And the toast
    // fires once per session, so routing this through it spent that single warning
    // on the one write in the app designed to be droppable, on the first page load,
    // before the user had done anything. The in-memory copy above still bounds the
    // throttle within this page, and losing the stamp lets the next touch through,
    // which is the safe direction.
    try {
      window.localStorage.setItem(KEYS.lastTouch, JSON.stringify(map));
      touchUnsaved = false;
    } catch (err) {
      // Nothing to tell anyone. See above — but `readLastTouch` needs to know, or the
      // in-memory copy it names as the fallback is never reached on a readable-but-full
      // origin.
      touchUnsaved = true;
    }
  }

  /**
   * The uids with a touch out from this page, sent and not yet answered, each
   * with the time that touch was asked.
   *
   * `touchActive` saves its stamp only once a touch has been answered, so while
   * one is out the stamp holds back nothing, and a page asks more than once:
   * auth.js's `adoptNow` asks, and so does app.js's `applyAuthState`. Counted
   * against the emulators, the sign-in page, the deck and the conversation list
   * each asked four times, the deck's four within two milliseconds, and each
   * would have been a touch of its own, two writes. Kept in memory, not in
   * storage: a touch the page leaves before it is answered must not hold back
   * the next page's, which is what the stamp waits for.
   *
   * It holds back only inside the five minutes, as the stamp does. A touch sent
   * with the browser offline is out until the connection comes back, however
   * long that is, and the page asks again only when auth.js publishes the
   * account again. While a touch out held back every other for as long as it
   * was out, the deck opened offline and back after 390 s, against the
   * emulators, answered its two asks on coming back false and wrote the time
   * it opened, 390.5 s before, to both documents, three runs out of three,
   * saving it as the stamp; with the stamp saved as the touch went out, as
   * before, the first ask on coming back went out and both took the time it
   * came back, two runs out of two. A touch asked five minutes or more after
   * the one out now goes out too, behind it: on that deck the one out was
   * answered first and the later one 24 and 31 ms after it, and both
   * documents ended with the time it came back, two runs out of two, four
   * writes, as before. The first one's answer leaves the later one's entry
   * here alone. A touch out with a time ahead of the clock, as a fast clock
   * set right while it waited leaves it, holds nothing back either.
   */
  const touching = Object.create(null);

  /* ------------------------------------------------------------------------
     7c. The match checks this device started and never got an answer to
     ------------------------------------------------------------------------ */

  /**
   * `recordSwipe` writes the swipe and THEN looks for a reciprocal like. When
   * the swipe lands and the match step does not, nothing anywhere retries: my
   * swipe now exists, so that person leaves my deck for good, and their like is
   * answered, so I leave their who-liked-you list. Neither client ever calls
   * `recordSwipe` for that pair again. The pair are matched and neither of them
   * will ever be told.
   *
   * A scan cannot find them. `unmatch` used to delete the match and leave both
   * likes, so every conversation ended that way is still byte-for-byte "mutual
   * like with no match document", and a sweep would reopen each of them on
   * every page load. An unmatch now turns the ender's like into a pass, which
   * no repair writes a match for, but that does not change the conversations
   * already ended.
   *
   * So the failing client leaves a note before it starts, and the next page load
   * finishes what this device knows it began. Nothing is inferred, nothing is
   * swept, and a device that never swiped has nothing to do.
   *
   * The storage idiom is `readLastTouch`'s, deliberately: storage first so the
   * log survives the navigation that lost the check, an in-memory copy merged
   * only after a write has actually failed, and a bare `setItem` rather than
   * `writeJson` — whose "changes will not be saved" toast is false in firebase
   * mode and would spend the session's one warning on a note.
   */
  let pendingMemo = {};
  let pendingUnsaved = false;

  function readPendingMatches() {
    const stored = readJson(KEYS.pendingMatch, null);
    if (!isPlainObject(stored)) return cloneDeep(pendingMemo);
    if (!pendingUnsaved) return stored;
    Object.keys(pendingMemo).forEach(function (uid) {
      const mine = pendingMemo[uid];
      if (!isPlainObject(mine)) return;
      if (!isPlainObject(stored[uid])) stored[uid] = {};
      Object.keys(mine).forEach(function (other) {
        if (!stored[uid][other]) stored[uid][other] = mine[other];
      });
    });
    return stored;
  }

  function savePendingMatches(map) {
    pendingMemo = map;
    try {
      window.localStorage.setItem(KEYS.pendingMatch, JSON.stringify(map));
      pendingUnsaved = false;
    } catch (err) {
      // Nothing to tell anyone: a note that cannot be written means the repair
      // does not happen, which is exactly where this started. It must never turn
      // a swipe that DID land into a failed one.
      pendingUnsaved = true;
    }
  }

  function countPending(map) {
    return Object.keys(map).reduce(function (sum, uid) {
      return sum + (isPlainObject(map[uid]) ? Object.keys(map[uid]).length : 0);
    }, 0);
  }

  /** Remember that a match check is about to be attempted for this pair. */
  function notePendingMatch(fromUid, toUid) {
    // Whatever key was pressed. A pass used to go unnoted, on the grounds that
    // a pass can never match — but a pass on a pair whose like or super like
    // already stands runs the match check on the decision on record, and a tab
    // that left during that check lost it, with nothing on this device to say
    // it was owed. The note is free while it lasts: any settled answer clears
    // it, and one left by a pass whose write never landed costs the 1-read
    // check `recordSwipe` already accepts for a like. What a stale note can
    // reach is pinned — `finishMatchCheck` reads the stored action, so a
    // `pass` cannot become a match however the note got there.
    const map = readPendingMatches();
    if (!isPlainObject(map[fromUid])) map[fromUid] = {};
    if (map[fromUid][toUid]) return;
    map[fromUid][toUid] = { at: nowIso(), last: null };

    // Bounded, oldest first. An unbounded log on a device that keeps failing is
    // a growing localStorage entry nobody ever looks at.
    while (countPending(map) > PENDING_MATCH_MAX) {
      let oldestUid = null;
      let oldestOther = null;
      let oldest = Infinity;
      Object.keys(map).forEach(function (uid) {
        Object.keys(map[uid] || {}).forEach(function (other) {
          const at = Date.parse((map[uid][other] || {}).at || '') || 0;
          if (at < oldest) { oldest = at; oldestUid = uid; oldestOther = other; }
        });
      });
      if (!oldestUid) break;
      delete map[oldestUid][oldestOther];
      if (!Object.keys(map[oldestUid]).length) delete map[oldestUid];
    }
    savePendingMatches(map);
  }

  /** Forget a note: the check finished, or the swipe under it is gone. */
  function clearPendingMatch(fromUid, toUid) {
    const map = readPendingMatches();
    if (!isPlainObject(map[fromUid]) || !map[fromUid][toUid]) return;
    delete map[fromUid][toUid];
    if (!Object.keys(map[fromUid]).length) delete map[fromUid];
    savePendingMatches(map);
  }

  /** Forget every note for a pair, addressed by the match they now share. */
  function clearPendingForPair(uid, matchId) {
    const map = readPendingMatches();
    const mine = map[uid];
    if (!isPlainObject(mine)) return;
    let touched = false;
    Object.keys(mine).forEach(function (other) {
      if (pairId(uid, other) !== matchId) return;
      delete mine[other];
      touched = true;
    });
    if (!touched) return;
    if (!Object.keys(mine).length) delete map[uid];
    savePendingMatches(map);
  }

  /** Forget everything owed to an account that no longer exists. */
  function clearPendingForUser(uid) {
    const map = readPendingMatches();
    if (!isPlainObject(map[uid])) return;
    delete map[uid];
    savePendingMatches(map);
  }

  function markPendingTried(fromUid, toUid) {
    const map = readPendingMatches();
    if (!isPlainObject(map[fromUid]) || !map[fromUid][toUid]) return;
    map[fromUid][toUid].last = nowIso();
    savePendingMatches(map);
  }

  let reconcileRun = null;

  async function runReconcile(uid) {
    const map = readPendingMatches();
    const mine = isPlainObject(map[uid]) ? map[uid] : null;
    const owed = mine ? Object.keys(mine) : [];
    // The early return that makes the ordinary case free: no notes, no reads,
    // no round trips, on every page of every session that never lost a check.
    if (!owed.length) return { checked: 0, repaired: 0, pending: 0 };

    const now = Date.now();
    const due = owed
      .filter(function (other) {
        const last = Date.parse((mine[other] || {}).last || '') || 0;
        // `since >= 0` for `touchActive`'s reason, in the third and last place
        // this file compares a stored stamp to `Date.now()`. A `last` in the
        // FUTURE — stamped while the device clock was fast, which a resumed VM
        // or a dead RTC battery does — makes `now - last` negative, and a
        // negative number is below the retry window, so the note is filtered out
        // of `due` and the repair never runs. It comes back once real time
        // passes the bad stamp, so the wedge is as long as the skew rather than
        // permanent; but `notePendingMatch` evicts the oldest note first, and a
        // wedged note is by construction the oldest, so a busy device drops the
        // owed check outright instead of deferring it.
        //
        // The reachable path is narrow and real: `last` is only ever written by
        // `markPendingTried` immediately before an attempt, and any settled
        // answer clears the note — so a future `last` survives only when the
        // attempt failed. A device that resumes from sleep is offline and
        // clock-skewed at the same moment, which is both halves at once.
        // Treating a future stamp as due costs one 1-read check and can only be
        // the safe direction.
        const since = now - last;
        return !(last && since >= 0 && since < RECONCILE_RETRY_MS);
      })
      .sort(function (a, b) {
        return (Date.parse((mine[a] || {}).at || '') || 0) - (Date.parse((mine[b] || {}).at || '') || 0);
      })
      .slice(0, RECONCILE_MAX_PER_RUN);

    let checked = 0;
    let repaired = 0;
    for (let i = 0; i < due.length; i += 1) {
      const other = due[i];
      // Stamped BEFORE the attempt, so a second tab starting at the same moment
      // does not repeat it.
      markPendingTried(uid, other);
      let outcome = null;
      try {
        outcome = await adapter.finishMatchCheck(uid, other);
      } catch (err) {
        // Transient — offline, a dropped connection. Keep this note and every
        // note behind it; there is no point burning the rest of the run on a
        // network that is not there.
        console.warn('[zc.store] A match check could not be finished yet.');
        break;
      }
      checked += 1;
      if (outcome && outcome.matched && outcome.created) repaired += 1;
      // ANY settled answer spends the note, a refusal included. A block is
      // enforced by the rules refusing the write, and retrying a blocked pair
      // forever would make the repetition itself the tell.
      clearPendingMatch(uid, other);
    }

    const after = readPendingMatches();
    return {
      checked: checked,
      repaired: repaired,
      pending: isPlainObject(after[uid]) ? Object.keys(after[uid]).length : 0
    };
  }

  /* ------------------------------------------------------------------------
     7d. The swipes a deck announced and left before storing them
     ------------------------------------------------------------------------ */

  /**
   * The deck says "Liked <name>" as the card leaves and stores the swipe
   * behind the animation, one swipe after another (dashboard.js
   * `queueSwipeBookkeeping`), and nothing holds the page while swipes wait
   * their turn there. Round 31 measured what leaving cost: five likes at 20
   * of 25, then the nav's Matches link followed straight after the fifth,
   * and the deck had said "Liked" for all five, stored one, and dealt three
   * of the four it lost back on top of the next load; followed 250 ms after
   * the fifth, three were stored and two dealt back.
   *
   * So the deck notes each swipe here as its card leaves (`noteSwipe`) and
   * forgets it once the swipe has been answered (`forgetSwipe`). A note still
   * here when another page loads is a swipe whose page went before storing
   * it, and that page stores it (`finishOwedSwipes`, which `reconcileMatches`
   * runs on every page), counted as the deck would have counted it. That is
   * safe to do twice because a counted swipe is one transaction with its
   * count (the Firestore adapter's recordSwipe): one whose page went after
   * it committed is found stored, and neither it nor its count is written
   * again. Until then the deck leaves the card out (`listCandidates`).
   *
   * Counted only on the day it was made, because a like spends that day's
   * budget, and stored on a later day it would take one of that day's likes
   * instead. A note from an earlier day stores its swipe uncounted, dated the
   * day it is stored.
   *
   * A page still open can have its notes stored by another one: a
   * conversation opened in a new tab while the deck behind it is still
   * storing a run. The deck's own write then finds its swipe on record, and
   * `recordSwipe` says it was this page's (`replayed`), so the deck does not
   * tell the person they had decided already. A page never stores its own
   * notes this way: those swipes are its own to write.
   *
   * Two decks of this device deciding on the same card each note it, and the
   * later note takes the pair's place, holding the earlier one under it
   * (`under`) until it is stored or forgotten itself, when the earlier one
   * takes its place again. So another deck's note on the card no longer
   * takes an earlier note out of storage, and the earlier deck's write,
   * finding the later deck's decision on record with its own note still
   * there, is told it as any decision on record is: the later deck counted
   * it and taught it. When the later note took the earlier one's place
   * outright, nothing was left once its deck forgot it, and the earlier
   * deck's write was answered `replayed`: round 32 measured it in demo mode,
   * deck A's write held while deck B liked the same card, the learning map's
   * like count 0, then 1 after B and 2 after A, each of the card's six
   * interests 0.15 after B and 0.2775 after A, and deck A saying nothing
   * where it used to say the like stood; and in firebase mode against the
   * emulators, with nothing held and 150 ms added to every request, two
   * decks liking the same three cards one after the other taught 5 likes for
   * the 3 stored, in each of two runs. An earlier note whose deck has gone
   * comes back the same way, and the next page load stores it as it stores
   * any note left behind, finding the later decision on record and counting
   * nothing again.
   *
   * Two pages storing the same notes at once, a second tab or a deck given
   * back by the back/forward cache, commit against the same documents, and
   * the one that loses is answered 409 and run again by the SDK: round 31's
   * review measured one to three 409s in the console, and every like stored
   * and counted once. A write the page left had in flight can land under the
   * next page's transaction the same way, a 400 on documents:commit: round
   * 31's review logged one in 3 of the 71 leaves whose console it recorded,
   * against an emulator run without the rules.
   *
   * The storage idiom is the match notes', a bare `setItem` with nothing to
   * tell anyone when it fails: a note that cannot be written leaves its swipe
   * to its own page, which is where this started. And device-local as they
   * are: what a phone noted, the next page that phone loads stores.
   */

  /** This page's own notes not yet forgotten: swipe id to the stamp it was noted at. */
  const owedHere = Object.create(null);

  function readOwed() {
    const stored = readJson(KEYS.owedSwipes, null);
    return isPlainObject(stored) ? stored : {};
  }

  function saveOwed(map) {
    try {
      window.localStorage.setItem(KEYS.owedSwipes, JSON.stringify(map));
      return true;
    } catch (err) {
      return false;
    }
  }

  /** A pair's note, or null: the latest, with any it holds under it. */
  function owedNote(fromUid, toUid) {
    const mine = readOwed()[fromUid];
    return isPlainObject(mine) && isPlainObject(mine[toUid]) ? mine[toUid] : null;
  }

  /** The note noted at `at`, the pair's or one held under it, or null once it has gone. */
  function owedNoteAt(fromUid, toUid, at) {
    let note = owedNote(fromUid, toUid);
    while (isPlainObject(note) && note.at !== at) note = note.under;
    return isPlainObject(note) ? note : null;
  }

  /** The uids an account has swipes noted for. */
  function owedPartners(uid) {
    const mine = readOwed()[uid];
    return isPlainObject(mine) ? Object.keys(mine) : [];
  }

  /**
   * Forget the note noted at `at`, wherever it is: a note another page put in
   * its place is that page's, and stays, and one it held under it takes its
   * place.
   */
  function clearOwed(fromUid, toUid, at) {
    const map = readOwed();
    const mine = map[fromUid];
    let over = null;
    let note = isPlainObject(mine) ? mine[toUid] : null;
    while (isPlainObject(note) && note.at !== at) {
      over = note;
      note = note.under;
    }
    if (!isPlainObject(note)) return;
    const under = isPlainObject(note.under) ? note.under : null;
    if (over && under) over.under = under;
    else if (over) delete over.under;
    else if (under) mine[toUid] = under;
    else delete mine[toUid];
    if (!Object.keys(mine).length) delete map[fromUid];
    saveOwed(map);
  }

  /** Forget everything owed by an account that no longer exists. */
  function clearOwedForUser(uid) {
    const map = readOwed();
    if (!isPlainObject(map[uid])) return;
    delete map[uid];
    saveOwed(map);
  }

  /**
   * Stamp a note as taken by the page storing it, before it tries: the deck
   * that noted it reads the stamp; see `recordSwipe`.
   */
  function markOwedTried(fromUid, toUid, at) {
    const map = readOwed();
    const note = isPlainObject(map[fromUid]) ? map[fromUid][toUid] : null;
    if (!isPlainObject(note) || note.at !== at) return;
    note.last = nowIso();
    saveOwed(map);
  }

  let owedRun = null;

  /**
   * This page's touch of users/{uid} (`touchActive`), while it may be out: the
   * write itself, which `runOwed` waits for. Not `touching`, which says when
   * each account's touch went out, for the five minutes it holds back.
   */
  let touchOut = null;

  /** One run per account at a time; a second caller waits for the first. */
  function finishOwed(uid) {
    if (owedRun && owedRun.uid === uid) return owedRun.promise;
    const promise = runOwed(uid).then(function (result) {
      owedRun = null;
      return result;
    }, function (err) {
      owedRun = null;
      throw err;
    });
    owedRun = { uid: uid, promise: promise };
    return promise;
  }

  async function runOwed(uid) {
    const due = function () {
      return owedPartners(uid).filter(function (other) { return !owedHere[swipeId(uid, other)]; });
    };
    // The ordinary case is free: nothing owed, no reads, no round trips.
    if (!due().length) return { settled: 0, pending: 0 };
    // After this page's own touch of users/{uid}, when it made one: a counted
    // swipe's transaction that read the account before that write landed and
    // committed after it would be refused and replayed, a 400 on
    // documents:commit in the console.
    await Promise.resolve(touchOut).catch(function () {});
    const mine = readOwed()[uid] || {};
    const owed = due().sort(function (a, b) {
      return (Date.parse((mine[a] || {}).at || '') || 0) - (Date.parse((mine[b] || {}).at || '') || 0);
    });
    let settled = 0;
    for (let i = 0; i < owed.length; i += 1) {
      const other = owed[i];
      const note = owedNote(uid, other);
      if (!note || owedHere[swipeId(uid, other)]) continue;
      markOwedTried(uid, other, note.at);
      try {
        await recordNoted(uid, other, note.action, note.day === todayKey() ? swipeCount(note) : null);
      } catch (err) {
        // Stored after all, or refused for good: nothing to come back for
        // either way. Anything else (offline, a dropped connection) keeps this
        // note and every one behind it for the next page.
        if (!(err && err.swipeStored) && !isPermissionDenied(err)) {
          console.warn('[zc.store] A swipe left by an earlier page could not be stored yet.');
          break;
        }
      }
      settled += 1;
      clearOwed(uid, other, note.at);
    }
    return { settled: settled, pending: due().length };
  }

  /**
   * The counter a swipe spends, from recordSwipe's options or a note:
   * 'likes', 'superLikes', or null for a swipe that spends none.
   * @param {{count?:string}} [options]
   * @returns {string|null}
   */
  function swipeCount(options) {
    const field = options && options.count;
    return field === 'likes' || field === 'superLikes' ? field : null;
  }

  /**
   * The swipe write with its match note around it; see `recordSwipe`.
   * @returns {Promise<Object>} the adapter's answer
   */
  async function recordNoted(fromUid, toUid, action, count) {
    // The note goes down BEFORE the adapter is called, not after it answers.
    // The likeliest way to lose a match check is a tab that leaves while the
    // swipe write is in flight — `dashboard.js` deliberately does not await
    // this, and the match burst's own link points at another page. A write
    // whose acknowledgement never arrives may still have committed, and a note
    // written after that acknowledgement does not exist.
    //
    // The cost of being early is one wasted 1-read check on the next load when
    // the swipe itself never landed, and `finishMatchCheck` answers that
    // without writing anything.
    notePendingMatch(fromUid, toUid);
    try {
      const outcome = await adapter.recordSwipe(fromUid, toUid, action, count);
      clearPendingMatch(fromUid, toUid);
      return outcome;
    } catch (err) {
      // A failure BEFORE the swipe landed leaves nothing to finish. Only a
      // rejection that says the swipe is stored — this one, or a decision
      // already on record — is worth coming back to.
      if (!(err && err.swipeStored)) clearPendingMatch(fromUid, toUid);
      throw err;
    }
  }

  function planLimits(plan) {
    const limits = (ZC.config && ZC.config.limits) || {};
    return limits[plan === 'premium' ? 'premium' : 'free'] || { likesPerDay: 25, superLikesPerDay: 1, rewinds: 0 };
  }

  /**
   * Today's usage for a user document the caller ALREADY HOLDS.
   *
   * This exists because of what the counters cost to consult. `canSpend` needs
   * two things out of `users/{uid}` — the plan and the counters — and used to
   * fetch the document twice to get them: once for the plan, and then again
   * inside `getUsage`. The deck asks about three fields at once
   * (`refreshBudgets`, in dashboard.js), so painting the hint under the cards
   * was six reads of one document, and a like was eight: three fields
   * afterwards plus the single check before it. Every one of those reads
   * returns the same bytes.
   *
   * Splitting the decision away from the fetch is what makes one read enough,
   * and keeping the decision in ONE function is what keeps `getUsage` and
   * `canSpend` from drifting into two different ideas of what day it is —
   * which is the exact failure `specs/02-rollover.store.js` was written for.
   *
   * The roll-over write survives unchanged: a stale record is still reset
   * through `bumpUsage`, so the reset is atomic against a swipe racing it.
   * @param {string} uid user id
   * @param {Object|null} user the user document, already fetched
   * @returns {Promise<{date:string, likes:number, superLikes:number, rewinds:number}>}
   */
  async function usageFromUser(uid, user) {
    const today = todayKey();
    if (!uid || !user) return { date: today, likes: 0, superLikes: 0, rewinds: 0 };
    const usage = normalizeUsage(user.usage, today);
    // Today's record, or one up to a day ahead that another device of the
    // account is spending on its own later day, which this device spends
    // against too (USAGE_DAYS_AHEAD). Neither is written back.
    if (usageCurrent(usage.date, today)) return usage;
    // No field to move: the bump IS the roll-over, and it already swallows its
    // own write failures. `null` is deliberate rather than careless — in
    // `nextUsage` the day is reset before the field is looked at, and an
    // unrecognised field returns that reset record without moving a counter, so
    // a bump of nothing is exactly a roll-over. Both adapters then persist it,
    // which `specs/02-rollover` and `specs/20-spend-cost` prove by reading the
    // stored document back rather than by trusting the return value.
    //
    // `adapter.bumpUsage`, NOT `store.bumpUsage`: the facade validates the field
    // and sends an unrecognised one to `store.getUsage`, which is this function's
    // own caller. Going through it would recurse rather than write.
    return adapter.bumpUsage(uid, null, 0);
  }

  /**
   * One budget answer, from a user document and a usage record already in hand.
   * Pure: no storage, no clock — so `canSpend` and `canSpendAll` cannot give
   * different answers for the same field.
   * @param {Object|null} user the user document, or null for no account
   * @param {Object} usage today's counters
   * @param {'likes'|'superLikes'|'rewinds'} field counter to check
   * @returns {{allowed:boolean, remaining:number, limit:number, plan:string}}
   */
  function spendAnswer(user, usage, field) {
    const plan = user && user.plan === 'premium' ? 'premium' : 'free';
    const limits = planLimits(plan);
    const limit = limits[LIMIT_FIELDS[field] || 'likesPerDay'];
    const used = Number(usage[field]) || 0;
    const remaining = limit === Infinity ? Infinity : Math.max(0, limit - used);
    return { allowed: remaining > 0, remaining: remaining, limit: limit, plan: plan };
  }

  /* ------------------------------------------------------------------------
     7b. One match stream per account, shared
     ------------------------------------------------------------------------ */

  /**
   * Open subscriptions, keyed by uid.
   *
   * Two things on the same page want this account's matches: `app.js` for the
   * nav badge, and the conversation list.
   *
   * A CORRECTION, because the first version of this comment got the reason wrong
   * and the wrong reason shipped. It said two `onSnapshot` calls would have
   * Firestore deliver twice and bill twice. That is what the store suite's
   * counter reports — it tallies per delivered callback — but it is NOT how
   * Firestore bills: the client SDK shares one server target between listeners on
   * EXACTLY the same query, so the second one costs nothing. Sam Stern of the
   * Firebase team, on firebase-talk: "Assuming those are on the same device, yes
   * they share the same listener and the query will only happen once. This is only
   * the case because the queries are exactly the same." The two here are exactly
   * the same, so the hub saves no reads at all.
   *
   * What it does earn, and what it should have said:
   *   - the property holds BY CONSTRUCTION rather than by an undocumented client
   *     optimisation that Sam Stern's own answer says survives only while the two
   *     queries stay identical — the moment one of them grows an `orderBy` they
   *     become separate targets, and separate bills, with nothing to notice;
   *   - one error channel, so a stream that dies reaches both subscribers and the
   *     record is cleared for a retry;
   *   - a cached first delivery, so a subscriber that arrives late is caught up
   *     rather than left blank until something changes;
   *   - one refcounted teardown, so one component navigating away cannot silently
   *     stop the other's updates.
   */
  const matchStreams = Object.create(null);

  /**
   * Subscribe to this account's match rows through the shared stream.
   * @param {string} uid the viewer
   * @param {Function} cb called with the row list
   * @param {Function} [onError] called once if the stream dies
   * @returns {Function} unsubscribe
   */
  function shareMatchStream(uid, cb, onError) {
    let rec = matchStreams[uid];
    if (!rec) {
      rec = { subs: [], rows: null, dead: false, stop: null };
      matchStreams[uid] = rec;
      rec.stop = adapter.listenMatches(uid, function (rows) {
        rec.rows = rows;
        rec.subs.slice().forEach(function (sub) {
          sub.delivered = true;
          try { sub.cb(rows); } catch (err) { console.warn('[zc.store] A match subscriber threw.', err); }
        });
      }, function (err) {
        rec.dead = true;
        // Deleted, not just flagged: the next subscription must be allowed to
        // open a fresh stream, or a retry button is wired to nothing.
        if (matchStreams[uid] === rec) delete matchStreams[uid];
        const subs = rec.subs.slice();
        rec.subs.length = 0;
        subs.forEach(function (sub) {
          try {
            if (typeof sub.onError === 'function') sub.onError(err);
          } catch (thrown) {
            console.warn('[zc.store] A match subscriber\'s error handler threw.', thrown);
          }
        });
      });
    }

    const sub = { cb: cb, onError: onError, delivered: false };
    rec.subs.push(sub);

    // A subscriber that arrives after the first delivery is caught up from the
    // cached rows. Guarded on `delivered`, because without it the FIRST
    // subscriber gets its delivery twice — once from the stream and once from
    // this replay — and "the first delivery is the current state" goes red.
    if (rec.rows !== null) {
      Promise.resolve().then(function () {
        if (sub.delivered || rec.subs.indexOf(sub) === -1) return;
        sub.delivered = true;
        try { sub.cb(rec.rows); } catch (err) { console.warn('[zc.store] A match subscriber threw.', err); }
      });
    }

    return function unsubscribe() {
      const index = rec.subs.indexOf(sub);
      if (index !== -1) rec.subs.splice(index, 1);
      if (rec.subs.length || rec.dead) return;
      if (matchStreams[uid] === rec) delete matchStreams[uid];
      if (typeof rec.stop === 'function') rec.stop();
    };
  }

  /**
   * Public profiles already fetched this page, by uid.
   *
   * Per page load, not per call: every page here is its own document, so this
   * empties on navigation. What it is filled from does not. In firebase mode
   * the faces come through `fetchProfiles`, which serves one from the
   * `zc.profiles` cache for up to PROFILE_CACHE_TTL_MS, so a name can outlive
   * an edit by up to five minutes on the next page too — a window that
   * constant's comment argues for, and that
   * `store-tests/specs/17-face-cache.store.js` executes for this list. Within a
   * page nothing here is refreshed at all: a face is kept for as long as the
   * page stays open. What it buys is that a conversation changing costs ONE
   * read for the row rather than one plus a profile for everyone in the list.
   *
   * Failures are deliberately not memoised. A cached failure is a permanent
   * "Someone" for an account whose profile was momentarily unreadable.
   */
  const profileMemo = Object.create(null);

  /**
   * Reads already in flight, by uid — so two deliveries landing close together
   * fetch a newcomer's face once rather than twice. Without it, a match arriving
   * while the previous delivery's profiles were still resolving billed the same
   * document again.
   */
  const profilePending = Object.create(null);

  async function resolveProfiles(uids) {
    const wanted = [];
    const waits = [];
    uids.forEach(function (uid) {
      if (!uid || uid in profileMemo) return;
      const inFlight = profilePending[uid];
      if (inFlight) {
        if (waits.indexOf(inFlight) === -1) waits.push(inFlight);
      } else if (wanted.indexOf(uid) === -1) {
        wanted.push(uid);
      }
    });
    if (wanted.length) {
      // ONE ask for every face that is missing, never one each. Asking per uid
      // made every face its own `fetchProfiles`, and each of those that read
      // anything ended by rewriting the whole face cache: a cold list of N
      // conversations was N synchronous rewrites of a growing blob, on the page
      // the cache was built for, where `getMatches` had always made one.
      const batch = Promise.resolve()
        .then(function () { return adapter.getPublicProfiles(wanted, { conversation: true }); })
        .then(function (docs) {
          wanted.forEach(function (uid) {
            // Projected, so a live view carries the same public subset the
            // Firestore path serves. Without this the demo adapter would hand
            // the page the whole private document — the other person's email
            // and block list — where firebase mode hands it `discovery/{uid}`.
            // The two adapters agreeing is the point of composing here rather
            // than in each.
            if (docs && docs[uid]) profileMemo[uid] = publicFace(docs[uid]);
          });
        })
        .catch(function (err) {
          console.warn('[zc.store] Could not load a profile for the conversation list.', err);
        })
        .then(function () {
          wanted.forEach(function (uid) { delete profilePending[uid]; });
        });
      wanted.forEach(function (uid) { profilePending[uid] = batch; });
      waits.push(batch);
    }
    await Promise.all(waits);
    return profileMemo;
  }

  /**
   * Badge rows plus the faces, in the shape `getMatches` returns.
   * @param {Object[]} rows match rows
   * @param {string} uid the viewer
   * @returns {Promise<Object[]>} MatchViews, newest first
   */
  async function hydrateRows(rows, uid) {
    const list = Array.isArray(rows) ? rows : [];
    const profiles = await resolveProfiles(list.map(function (row) { return otherOf(row, uid); }));
    return list
      .map(function (row) { return toMatchView(rowAsMatch(row, uid), uid, profiles[otherOf(row, uid)]); })
      .sort(byRecency);
  }

  const store = {
    /** 'firebase' or 'demo' — which adapter is live. */
    mode: mode,

    /** Promise that resolves when the adapter is usable. */
    ready: ready,

    /** Canonical UserDoc defaults. Copy it, do not mutate it. */
    DEFAULT_USER: DEFAULT_USER,

    /**
     * The localStorage keys this store owns, exposed for the Settings data
     * tools. Mostly demo data; `lastTouch`, `pendingMatch` and `profiles` are
     * about Firestore operations instead, `owedSwipes` about swipes in either
     * mode, and each says so where it is defined.
     */
    KEYS: KEYS,

    /**
     * Load a user document.
     * @param {string} uid user id
     * @returns {Promise<Object|null>} UserDoc or null
     */
    async getUser(uid) {
      await ready;
      return adapter.getUser(uid);
    },

    /**
     * Create a user document, filling every field from DEFAULT_USER.
     * @param {string} uid user id
     * @param {Object} [partial] initial values
     * @returns {Promise<Object>} the stored UserDoc
     */
    async createUser(uid, partial) {
      await ready;
      if (!uid) throw new Error('A uid is required to create a user.');
      return adapter.createUser(uid, partial || {});
    },

    /**
     * Deep-merge a patch into a user document and stamp updatedAt.
     * Nested objects merge; arrays replace.
     * @param {string} uid user id
     * @param {Object} patch changes
     * @returns {Promise<Object>} the updated UserDoc
     */
    async updateUser(uid, patch) {
      await ready;
      if (!uid) throw new Error('A uid is required to update a user.');
      return adapter.updateUser(uid, patch || {});
    },

    /**
     * Record that the user is around. Throttled to one touch per 5 minutes
     * across page loads (the stamp lives in localStorage); a touch that gets
     * through is setLastActive, which in firebase mode is two writes —
     * `users/{uid}`, then `discovery/{uid}`. The stamp is saved once both have
     * been answered, so a touch the page leaves before then holds back nothing.
     * @param {string} uid user id
     * @returns {Promise<boolean>} true when a write happened
     */
    async touchActive(uid) {
      await ready;
      if (!uid) return false;
      const now = Date.now();
      const seen = readLastTouch();
      const last = Number(seen[uid]);
      // `elapsed >= 0` and not just the upper bound: a stamp in the FUTURE — written
      // while the device clock was fast, which a dead RTC battery or a resumed VM
      // does — makes `now - last` negative, and a negative number is less than five
      // minutes. The account then stops writing `lastActiveAt` until real time
      // catches up to the bad stamp, while the projection every other deck ranks it
      // by keeps reading as maximally fresh. Nothing in the app clears the map, so
      // the wedge outlives the clock correction that caused it.
      const elapsed = now - last;
      if (last && elapsed >= 0 && elapsed < TOUCH_THROTTLE_MS) return false;
      // The touch out from this page holds back the same five minutes, and
      // `outFor >= 0` for the same reason; see `touching`.
      const out = touching[uid];
      const outFor = now - out;
      if (out && outFor >= 0 && outFor < TOUCH_THROTTLE_MS) return false;
      touching[uid] = now;
      // Kept for `runOwed`, which waits for it; see `touchOut`.
      const write = adapter.setLastActive(uid, new Date(now).toISOString());
      touchOut = write;
      try {
        const wrote = await write;
        // Saved once the touch has been answered, not as it goes out. It was
        // saved first, and the sign-in page leaves as soon as the sign-in
        // resolves, without waiting for the touch `adoptNow` starts (auth.js):
        // the stamp stood, the users/{uid} write went out or did not, and the
        // discovery/{uid} write, which setLastActive sends only once the first
        // is acknowledged, never did, or did and was cut off with the page. The
        // deck the page went to was inside the five minutes, and so was every
        // page after it. Measured against the emulators, signing in through
        // auth.html on a browser with no stamp left discovery/{uid}.lastActiveAt
        // at the seeded 1 December three runs out of three, through the deck and
        // two more page loads, while users/{uid} took the sign-in time in two of
        // them: the page went 47 and 174 ms after that write was sent, and in the
        // third run before it was sent. With 150 ms of latency added, two runs
        // out of two, the discovery/{uid} write went out after the first was
        // answered and was cut off with the page, and the projection kept its
        // date through the deck and four more pages. Every other deck went on
        // walking and ranking the account by that date. A refusal is an answer,
        // and keeps the stamp: a write the rules refuse is refused again on
        // every page, as the projection half is for a device clock more than a
        // day fast (store-tests/specs/04-rules-accept.store.js). Read again, not
        // `seen`: another tab may have stamped another account while this touch
        // was out.
        const answered = readLastTouch();
        answered[uid] = now;
        saveLastTouch(answered);
        return wrote;
      } finally {
        // Only while the entry is this touch's: one asked after the window, or
        // behind a time ahead of the clock, has put its own there, and is out.
        if (touching[uid] === now) delete touching[uid];
      }
    },

    /**
     * Store the adaptive-learning map a swipe just produced. The map replaces
     * whatever is stored; it is never merged, because pruning a slug out of it
     * is a deliberate edit. Use this rather than updateUser for learning: the
     * value is already final, so it needs no transaction, and a swipe's usage
     * bump does need one.
     * @param {string} uid user id
     * @param {Object} learning the map from ZC.matching.updateLearning
     * @returns {Promise<boolean>} true when a write happened
     */
    async saveLearning(uid, learning) {
      await ready;
      if (!uid) return false;
      return adapter.setLearning(uid, learning || {});
    },

    /**
     * Candidates for the deck: everyone except me, anyone I have already
     * swiped, and anyone this account has blocked. Ranking is the engine's job.
     *
     * NOT blocks in either direction, which this said for a long time: only the
     * demo adapter can do that half, because it can read everybody's private
     * document. In firebase mode a block list lives in `users/{uid}` and nothing
     * publishes it, so a client cannot filter on who blocked IT without reading
     * a signal that would tell its user they had been blocked — which is the one
     * thing a block is supposed not to announce. The rules stop the contact
     * instead; see the comment in the Firestore adapter's `listCandidates` and
     * the Limitations section of README.md.
     * @param {string} uid viewer id
     * @param {{limit?:number}} [options] max candidates (default 60)
     * @returns {Promise<Object[]>} UserDocs
     */
    async listCandidates(uid, options) {
      await ready;
      if (!uid) return [];
      // Nor anyone a swipe is still owed for on this device, decided and not
      // yet stored (see `noteSwipe`): taken before the walk, so a note stored
      // and forgotten while it runs still leaves its card out.
      const owed = owedPartners(uid);
      const list = await adapter.listCandidates(uid, options || {});
      return owed.length ? list.filter(function (doc) { return owed.indexOf(doc.uid) === -1; }) : list;
    },

    /**
     * Every swipe this user has made, newest first. Rejects rather than answer
     * with less than the whole history: an unreadable demo store, or a Firestore
     * answer that came from the cache instead of the server.
     * @param {string} uid swiper id
     * @returns {Promise<Object[]>} SwipeDocs
     */
    async getSwipes(uid) {
      await ready;
      if (!uid) return [];
      return adapter.getSwipes(uid);
    },

    /**
     * Write a swipe and create the match when the like is mutual. Idempotent:
     * re-recording the same swipe never produces a second match. A pair that
     * already has a decision keeps it, whatever `action` says: no swipe is
     * written, and the answer carries `existing: true` and the `action` that
     * stands. The match check still runs on that action, so a mutual pair
     * whose match document is missing gets it then. When that check fails,
     * the rejection is marked `swipeStored` and carries the same two fields.
     * In firebase mode, after a read that found the swiper's own users/{uid}
     * missing, it writes nothing unless Firebase says the account still
     * exists, and rejects unmarked; see the Firestore adapter's.
     *
     * `options.count` names the counter the swipe spends, 'likes' or
     * 'superLikes', and it is moved with the swipe, in the same write, or not
     * at all: a swipe this writes is counted where the account's own document
     * is there to count it in (without one the swipe is written alone, as
     * bumpUsage fails open on one that is missing), and one it finds on record
     * is not counted again. When this page noted the swipe (`noteSwipe`) and
     * another page stored it from that note meanwhile, the answer that finds
     * it on record says so with `replayed: true`.
     * @param {string} fromUid swiper
     * @param {string} toUid swiped
     * @param {'like'|'pass'|'super'} action what they did
     * @param {{count?:string}} [options] the counter it spends
     * @returns {Promise<{matched:boolean, matchId:string|null, created:boolean,
     *   existing?:boolean, action?:string, replayed?:boolean}>}
     */
    async recordSwipe(fromUid, toUid, action, options) {
      await ready;
      if (!fromUid || !toUid) throw new Error('A swipe needs both people.');
      if (fromUid === toUid) throw new Error('You cannot swipe on yourself.');
      const replayed = function (answer) {
        // Taken by another page: gone from storage, or stamped by the page
        // storing it. The stamp, read after the answer, is there whenever that
        // page's write is what this one found on record, since it stamps the
        // note before it writes. A note another page put in this one's place
        // holds this one under it until it goes itself (`noteSwipe`), so this
        // one is looked for there too: found there unstamped, what this write
        // found on record is another page's decision, told as any decision on
        // record is.
        const at = owedHere[swipeId(fromUid, toUid)];
        const note = at ? owedNoteAt(fromUid, toUid, at) : null;
        if (!at || (note && !note.last)) return answer;
        if (!answer || answer.existing !== true || answer.action !== normalizeAction(action)) return answer;
        try {
          answer.replayed = true;
        } catch (ignored) {
          // A frozen rejection keeps what it says: a decision on record.
        }
        return answer;
      };
      try {
        return replayed(await recordNoted(fromUid, toUid, action, swipeCount(options)));
      } catch (err) {
        throw replayed(err);
      }
    },

    /**
     * Remember a swipe the deck has announced and not yet stored, until
     * `forgetSwipe`, so that another page stores it should this one go first;
     * see "The swipes a deck announced and left before storing them". Called
     * as the card leaves, before anything is awaited.
     * @param {string} fromUid swiper
     * @param {string} toUid swiped
     * @param {'like'|'pass'|'super'} action what they did
     * @param {{count?:string}} [options] the counter it spends, as recordSwipe takes it
     * @returns {void}
     */
    noteSwipe(fromUid, toUid, action, options) {
      if (!fromUid || !toUid || fromUid === toUid) return;
      const at = nowIso();
      const map = readOwed();
      if (!isPlainObject(map[fromUid])) map[fromUid] = {};
      const was = map[fromUid][toUid];
      const note = { action: normalizeAction(action), count: swipeCount(options), day: todayKey(), at: at, last: null };
      // Another page's note on the pair stays, under this one, until this one
      // is stored or forgotten: its deck may still be writing it, and asks
      // after it (`recordSwipe`); see "The swipes a deck announced".
      if (isPlainObject(was) && was.at !== owedHere[swipeId(fromUid, toUid)]) note.under = was;
      map[fromUid][toUid] = note;
      // Bounded, oldest first, as the match notes are.
      while (countPending(map) > OWED_SWIPES_MAX) {
        let oldest = null;
        Object.keys(map).forEach(function (uid) {
          Object.keys(isPlainObject(map[uid]) ? map[uid] : {}).forEach(function (other) {
            const stamp = Date.parse((map[uid][other] || {}).at || '') || 0;
            if (!oldest || stamp < oldest.stamp) oldest = { uid: uid, other: other, stamp: stamp };
          });
        });
        if (!oldest) break;
        delete map[oldest.uid][oldest.other];
        if (!Object.keys(map[oldest.uid]).length) delete map[oldest.uid];
      }
      if (saveOwed(map)) owedHere[swipeId(fromUid, toUid)] = at;
    },

    /**
     * Forget a swipe `noteSwipe` remembered: it has been answered, whichever
     * way, and stored or put back by the deck that noted it.
     * @param {string} fromUid swiper
     * @param {string} toUid swiped
     * @returns {void}
     */
    forgetSwipe(fromUid, toUid) {
      const id = swipeId(fromUid, toUid);
      const at = owedHere[id];
      if (!at) return;
      delete owedHere[id];
      clearOwed(fromUid, toUid, at);
    },

    /**
     * Store the swipes earlier pages of this device noted and did not live to
     * store, each counted as its page would have counted it, on the day it was
     * noted. Run by `reconcileMatches` on every page, and awaited by the deck
     * before it lists anybody. Free when nothing is owed.
     * @param {string} uid the signed-in account
     * @returns {Promise<{settled:number, pending:number}>}
     */
    async finishOwedSwipes(uid) {
      await ready;
      if (!uid) return { settled: 0, pending: 0 };
      return finishOwed(uid);
    },

    /**
     * Undo a swipe — unless it has since become a match.
     *
     * A match is two people's, so a rewind may not take one down: the other
     * side can already have read it and written into it. Refusing is not the
     * caller's job, because only storage knows whether the reciprocal like
     * arrived after the swipe was recorded.
     * @param {string} fromUid swiper
     * @param {string} toUid swiped
     * @returns {Promise<{ok:boolean, reason?:string}>} ok false with
     *   reason 'matched' when the pair have matched and nothing was deleted
     */
    async undoSwipe(fromUid, toUid) {
      await ready;
      if (!fromUid || !toUid) throw new Error('A rewind needs both people.');
      const outcome = await adapter.undoSwipe(fromUid, toUid);
      // The swipe is gone, so there is nothing left to finish. Leaving the note
      // would have the next page load re-create the match a rewind just refused
      // to leave standing.
      if (outcome && outcome.ok) clearPendingMatch(fromUid, toUid);
      return outcome;
    },

    /**
     * Finish the match checks this device started and never got an answer to.
     *
     * Called once per page by `app.js`, on every page, because the page that
     * swipes and the page that shows the conversation are different documents
     * here. With nothing owed it costs no reads and no round trips at all — the
     * log is empty for anyone who has never lost a check.
     *
     * Device-local by design. It finishes what THIS browser knows it started; it
     * cannot find a pair somebody else's client lost, and it does not try, because
     * "mutual like with no match document" is byte-for-byte what a deliberately
     * ended conversation looks like and a sweep would reopen every one of them.
     * @param {string} uid the signed-in account
     * @returns {Promise<{checked:number, repaired:number, pending:number}>}
     */
    async reconcileMatches(uid) {
      await ready;
      if (!uid) return { checked: 0, repaired: 0, pending: 0 };
      // `applyAuthState` fires twice on an ordinary sign-in, and two runs would
      // race each other over the same notes.
      if (reconcileRun && reconcileRun.uid === uid) return reconcileRun.promise;
      // The swipes earlier pages left unstored go first, and their match
      // checks with them; see `finishOwedSwipes`. A check one of them could
      // not finish leaves its note for the run below.
      const promise = finishOwed(uid).catch(function () {}).then(function () {
        return runReconcile(uid);
      }).then(function (result) {
        reconcileRun = null;
        return result;
      }, function (err) {
        reconcileRun = null;
        throw err;
      });
      reconcileRun = { uid: uid, promise: promise };
      return promise;
    },

    /**
     * People who liked me and are still waiting for my answer.
     * @param {string} uid viewer id
     * @returns {Promise<Object[]>} UserDocs
     */
    async getLikesReceived(uid) {
      await ready;
      if (!uid) return [];
      return adapter.getLikesReceived(uid);
    },

    /**
     * HOW MANY people liked me and are still waiting — without who they are.
     *
     * For the free plan's who-liked-you panel, which shows a number and
     * placeholder faces beside the sentence "free accounts never receive the
     * real ones". It used to call `getLikesReceived` and use `.length`: every
     * waiting liker's profile was read, billed, and written into the face cache
     * in `localStorage` for five minutes, on an account that had just been told
     * it never received them. This reads what the count needs and nothing more.
     *
     * The count can exceed `getLikesReceived().length` only when a liker has no
     * public profile to fetch, which an account in a consistent state does not
     * have: `createUser` writes the projection, and deleting an account deletes
     * its swipes.
     * @param {string} uid viewer id
     * @returns {Promise<number>}
     */
    async countLikesReceived(uid) {
      await ready;
      if (!uid) return 0;
      return adapter.countLikesReceived(uid);
    },

    /**
     * All of this user's matches as render-ready views, newest activity first.
     * Rejects, like getSwipes, when the matches cannot be read in full.
     * @param {string} uid viewer id
     * @returns {Promise<Object[]>} MatchViews
     */
    async getMatches(uid) {
      await ready;
      if (!uid) return [];
      return adapter.getMatches(uid);
    },

    /**
     * One match as a render-ready view.
     * @param {string} matchId match id
     * @param {string} [uid] viewer (defaults to the signed-in user)
     * @returns {Promise<Object|null>} MatchView or null
     */
    async getMatch(matchId, uid) {
      await ready;
      if (!matchId) return null;
      return adapter.getMatch(matchId, uid || currentUid());
    },

    /**
     * Remove a match and its messages. Given the participant asking, as the
     * page always gives it, first record their pass on the other person in
     * place of their like, so the pair is no longer mutual and nothing that
     * repairs a mutual pair with no match can write it again. Without `uid`
     * there is neither that pass nor the check that the asker is in the
     * match, and both likes stay under the deleted match.
     * @param {string} matchId match id
     * @param {string} uid the participant asking
     * @returns {Promise<{ok:boolean, removed:boolean}>}
     */
    async unmatch(matchId, uid) {
      await ready;
      if (!matchId) throw new Error('A match id is required.');
      const outcome = await adapter.unmatch(matchId, uid);
      // Whatever was owed for this pair is settled by the conversation ending.
      // The pass the adapter recorded already keeps a check finished afterwards
      // from re-creating the match; spending the note saves that check its read.
      if (uid) clearPendingForPair(uid, matchId);
      return outcome;
    },

    /**
     * Conversation history, oldest first. Rejects, like getSwipes, when the
     * messages cannot be read in full.
     * @param {string} matchId match id
     * @param {{limit?:number}} [options] how many of the newest messages (default 200)
     * @returns {Promise<Object[]>} MessageDocs
     */
    async getMessages(matchId, options) {
      await ready;
      if (!matchId) return [];
      return adapter.getMessages(matchId, options || {});
    },

    /**
     * Send a message; trims, caps at 1000 chars and rejects empty text.
     * Rejects too when the conversation has ended: when its match is gone
     * before the message is stored, and in firebase mode when it goes while
     * the message is on its way, which takes the message back first.
     * @param {string} matchId match id
     * @param {string} fromUid sender
     * @param {string} text message body
     * @returns {Promise<Object>} the stored MessageDoc
     */
    async sendMessage(matchId, fromUid, text) {
      await ready;
      if (!matchId || !fromUid) throw new Error('A message needs a conversation and a sender.');
      return adapter.sendMessage(matchId, fromUid, text);
    },

    /**
     * Subscribe to a conversation. Firestore uses onSnapshot; demo mode uses
     * the cross-tab storage event plus a 1.5s poll.
     *
     * No `onError`, unlike `listenMatches` and `listenMatchViews` — so a demo
     * store that cannot be READ is delivered as a conversation with no messages
     * in it, which is the shape `readJsonResult`'s docblock calls one of the two
     * opposite lies. Left as it is for now rather than half-fixed: the fault has
     * to reach the page, and `matches.js` has no channel to receive it on.
     * @param {string} matchId match id
     * @param {Function} cb called with the full ascending message list
     * @returns {Function} unsubscribe
     */
    listenMessages(matchId, cb) {
      if (!matchId || typeof cb !== 'function') return function () { /* nothing to do */ };
      return adapter.listenMessages(matchId, cb);
    },

    /**
     * Subscribe to this account's matches, as badge rows rather than views:
     * `{ id, users, unread, lastMessage, lastMessageAt, createdAt }`, newest
     * conversation first, and **no profiles**. Fetching a name per match on a
     * timer is what made the badge refresh expensive, and a badge draws a
     * number. The matches page does NOT call `getMatches` for the names any
     * more — it subscribes through `listenMatchViews`, and an e2e check asserts
     * the page calls `getMatches` zero times.
     *
     * Firestore uses onSnapshot, which bills the first delivery and then only
     * what changes — so an open tab costs nothing while nothing happens. Demo
     * mode uses the cross-tab storage event plus the same poll `listenMessages`
     * uses, which is free either way.
     * @param {string} uid the viewer
     * @param {Function} cb called with the row list on every change
     * @returns {Function} unsubscribe
     */
    listenMatches(uid, cb, onError) {
      if (!uid || typeof cb !== 'function') return function () { /* nothing to do */ };
      return shareMatchStream(uid, cb, onError);
    },

    /**
     * The same stream, with the faces on: MatchViews in the shape `getMatches`
     * returns, pushed instead of polled.
     *
     * This is what a conversation list wants and `listenMatches` deliberately is
     * not. The page it replaces re-read every match AND a `discovery/{uid}` for
     * each of them every twenty seconds — 2N reads a tick, 3,600 an hour with ten
     * conversations, against a Spark project's 50,000 a day, whether or not
     * anything had moved. Here the rows arrive on the badge's own subscription
     * (so they cost nothing extra) and a face is fetched once per person per
     * page, so an idle tab costs zero and a message costs one.
     *
     * `onError` is not optional decoration. Before it, a stream that died left
     * the demo adapter saying "you have no matches" to someone with two, and the
     * Firestore adapter saying nothing at all — so a page could not tell a slow
     * load from one that will never arrive.
     * @param {string} uid the viewer
     * @param {Function} onViews called with the MatchView list on every change
     * @param {Function} [onError] called once if the stream dies
     * @returns {Function} unsubscribe
     */
    listenMatchViews(uid, onViews, onError) {
      if (!uid || typeof onViews !== 'function') return function () { /* nothing to do */ };
      let stopped = false;
      let seq = 0;
      const stop = shareMatchStream(uid, function (rows) {
        const mine = ++seq;
        hydrateRows(rows, uid).then(function (views) {
          // Two guards, and both have already been needed elsewhere in this
          // file. `seq`: profile reads resolve out of order, so a slow one from
          // an older row list would otherwise put the older list back on screen.
          // `stopped`: a hydration in flight when the page tears down would
          // deliver into a dead page — the same reason `listenLikesReceived`
          // carries `watcher.stopped`.
          if (stopped || mine !== seq) return;
          try { onViews(views); } catch (err) { console.warn('[zc.store] A match-view subscriber threw.', err); }
        });
      }, onError);
      return function unsubscribe() {
        stopped = true;
        stop();
      };
    },

    /**
     * Subscribe to how many people have liked this account and are still
     * waiting for an answer. A count, not a list: the badge shows a number and
     * loading a profile for each of them was pure waste.
     * @param {string} uid the viewer
     * @param {Function} cb called with the count on every change
     * @returns {Function} unsubscribe
     */
    listenLikesReceived(uid, cb, onError) {
      if (!uid || typeof cb !== 'function') return function () { /* nothing to do */ };
      return adapter.listenLikesReceived(uid, cb, onError);
    },

    /**
     * Clear this user's unread counter on a match. In firebase mode that is a
     * write Firestore bills whatever the counter held, 0 included, which is
     * why matches.js markRead writes only when the page holds a count to
     * clear, or when the list is not live to bring one.
     * @param {string} matchId match id
     * @param {string} uid the reader
     * @returns {Promise<boolean>}
     */
    async markRead(matchId, uid) {
      await ready;
      if (!matchId || !uid) return false;
      return adapter.markRead(matchId, uid);
    },

    /**
     * Today's usage counters, reset automatically when the stored date is
     * before today, more than a day after it, or not a calendar day. A record
     * dated up to a day after it is another device's
     * later day on the account, and is spent against as it stands (see
     * USAGE_DAYS_AHEAD). The reset is persisted through the same atomic path
     * a bump takes, so a roll-over and a swipe racing each other cannot
     * overwrite one another the way two plain read-modify-writes could.
     * @param {string} uid user id
     * @returns {Promise<{date:string, likes:number, superLikes:number, rewinds:number}>}
     */
    async getUsage(uid) {
      await ready;
      return usageFromUser(uid, uid ? await adapter.getUser(uid) : null);
    },

    /**
     * Increment one usage counter for today, atomically. In Firebase mode this
     * is a transaction, so concurrent swipes from two tabs or two devices both
     * count; the day roll-over happens inside the same transaction.
     * @param {string} uid user id
     * @param {'likes'|'superLikes'|'rewinds'} field counter to bump
     * @param {number} [by=1] amount
     * @returns {Promise<Object>} the updated usage record
     */
    async bumpUsage(uid, field, by) {
      await ready;
      // An unknown field still gets today's honest view (and rolls the day
      // over if it is stale), it just never moves a counter.
      if (!uid || !Object.prototype.hasOwnProperty.call(LIMIT_FIELDS, field)) return store.getUsage(uid);
      return adapter.bumpUsage(uid, field, by === undefined ? 1 : Number(by) || 0);
    },

    /**
     * Whether the user has budget left for an action today.
     *
     * With `day`, the answer also says which day it is for, from the same
     * read, as canSpendAll's `day` does. The deck asks it before every like
     * and super like, and the answer replaces the budget it had on screen, so
     * the limit banner a like's answer raises counts down to the end of that
     * day, and a refusal says which midnight the budget comes back at. Taken
     * from the deck's last full read instead, a deck loaded on its own day
     * with likes left, whose next day another device of the account then
     * spent, said after a refused like that they came back in 1h 59m, with
     * 1,560 minutes left of that day.
     * @param {string} uid user id
     * @param {'likes'|'superLikes'|'rewinds'} field counter to check
     * @param {{day?:boolean}} [options] also return the answer's day
     * @returns {Promise<{allowed:boolean, remaining:number, limit:number, plan:string, day?:string}>}
     *   the budget, and its YYYY-MM-DD `day` when asked
     */
    async canSpend(uid, field, options) {
      await ready;
      const user = uid ? await adapter.getUser(uid) : null;
      const usage = await usageFromUser(uid, user);
      const answer = spendAnswer(user, usage, field);
      if (options && options.day) answer.day = usage.date;
      return answer;
    },

    /**
     * Every daily budget at once, from ONE read of `users/{uid}`.
     *
     * The deck needs all three before it can paint the hint, the limit banner
     * and the buttons, and asking field by field re-read the same document
     * three times — six, before this, because each `canSpend` read it twice.
     * The answers are identical to `canSpend`'s, field for field: both go
     * through `spendAnswer`.
     *
     * One read also means one ANSWER: the three budgets are computed from the
     * same snapshot of the counters, so they cannot disagree about what day it
     * is or how many likes are left the way three separate reads racing a swipe
     * could.
     *
     * With `learning`, the same read also hands back the account's stored
     * affinity table, for the deck to build a swipe's learning on: the copy
     * it loaded with is behind whatever another tab or device has saved since.
     *
     * With `day`, it also says which day the answers are for: the device's
     * own, or the later day of a record another device of the account is
     * spending (USAGE_DAYS_AHEAD). The counters come back at the end of that
     * day, so that is the midnight the deck's limit banner counts down to,
     * and canSpend says the same of the one answer it gives when asked.
     * Counted to the device's own midnight, a device a day behind promised
     * the likes back in 1h 28m at 22:31, and three minutes past that midnight
     * still had none and promised them in 23h 56m.
     * @param {string} uid user id
     * @param {{learning?:boolean, day?:boolean}} [options] also return the
     *   stored table, or the answers' day
     * @returns {Promise<Object>} `{likes, superLikes, rewinds}`, each a canSpend
     *   answer, `learning` (the table, or null without an account) when asked,
     *   and `day` (YYYY-MM-DD) when asked
     */
    async canSpendAll(uid, options) {
      await ready;
      const user = uid ? await adapter.getUser(uid) : null;
      const usage = await usageFromUser(uid, user);
      const out = {};
      Object.keys(LIMIT_FIELDS).forEach(function (field) {
        out[field] = spendAnswer(user, usage, field);
      });
      if (options && options.learning) out.learning = user && user.learning ? cloneDeep(user.learning) : null;
      if (options && options.day) out.day = usage.date;
      return out;
    },

    /** The closed list of report reasons ({slug, label}), for the report UI. */
    REPORT_REASONS: REPORT_REASONS.map(function (r) { return { slug: r.slug, label: r.label }; }),

    /**
     * File a report about another user. One report per (reporter, subject)
     * pair, never editable; the author can list their own filings with
     * getMyReports and withdraw one with retractReport — in Firebase mode the
     * project owner reviews the queue in the console.
     * @param {string} fromUid the reporter
     * @param {string} aboutUid the account being reported
     * @param {string} reason one of REPORT_REASONS
     * @param {string} [details] optional free text, capped at 500 chars
     * @returns {Promise<{ok: boolean, id: string}>}
     */
    async reportUser(fromUid, aboutUid, reason, details) {
      await ready;
      return adapter.reportUser(fromUid, aboutUid, reason, details);
    },

    /**
     * Every report this user has filed, newest first. Rejects when the reports
     * cannot be read (offline, a rules mismatch, an unreadable demo store), in
     * both adapters: an empty list here means none were filed, and the settings
     * page says exactly that, so a failure must not arrive as one.
     * @param {string} uid the reporter
     * @returns {Promise<Object[]>} ReportDocs ({id, from, about, reason, details, createdAt})
     */
    async getMyReports(uid) {
      await ready;
      if (!uid) return [];
      return adapter.getMyReports(uid);
    },

    /**
     * Withdraw a filed report. Retracting one that no longer exists is not an
     * error — it just reports `removed: false`.
     * @param {string} fromUid the reporter
     * @param {string} aboutUid the account the report is about
     * @returns {Promise<{ok: boolean, removed: boolean}>}
     */
    async retractReport(fromUid, aboutUid) {
      await ready;
      if (!fromUid || !aboutUid) throw new Error('A retraction needs both accounts.');
      return adapter.retractReport(fromUid, aboutUid);
    },

    /**
     * The public face of an account: what any signed-in user may see of it
     * while it is discoverable, and, once it is paused, what its owner, its
     * matches and the people it liked still may.
     * Demo mode serves the stored document itself; firebase mode reads the
     * discovery projection. Null when the account is gone or this viewer may
     * not read it, which are not told apart: a paused account that has ended
     * its conversation with the viewer is null as well, once `unmatch` has
     * turned its like into a pass (a conversation ended before `unmatch` did
     * that still has the like). Either way it is not an error.
     * @param {string} uid the account to look up
     * @returns {Promise<Object|null>} UserDoc-shaped public profile or null
     */
    async getPublicProfile(uid) {
      await ready;
      if (!uid) return null;
      return adapter.getPublicProfile(uid);
    },

    /**
     * getPublicProfile for a list, in one ask: the settings page resolves every
     * account it has reported at once. Asked one at a time, each was its own
     * `fetchProfiles`, which reads the face cache and then rewrites the whole
     * of it, once per report. Projected as the live conversation list projects
     * faces, so both modes answer the same public subset.
     * @param {string[]} uids accounts to look up
     * @returns {Promise<Object<string,Object>>} uid → public profile; an
     *   account that is gone or unreadable is simply absent
     */
    async getPublicProfiles(uids) {
      await ready;
      const wanted = (uids || []).filter(function (uid, i, all) { return !!uid && all.indexOf(uid) === i; });
      if (!wanted.length) return {};
      const docs = (await adapter.getPublicProfiles(wanted)) || {};
      const out = {};
      wanted.forEach(function (uid) {
        if (docs[uid]) out[uid] = publicFace(docs[uid]);
      });
      return out;
    },

    /**
     * Remove everything stored about an account: the swipes it made and the
     * likes aimed at it, matches with their messages, the conversation any of
     * its likes names whether or not its match is still there (firebase mode,
     * where a match can go with messages left under it), the public discovery
     * projection (firebase mode) and the account document itself. A pass aimed
     * at it stays, in both modes, as the record of the account that made it:
     * firestore.rules keeps a pass private to its author, so firebase mode
     * cannot find one to delete. Deleting the sign-in credential is the
     * caller's job — this only clears the data.
     * @param {string} uid the account being deleted
     * @returns {Promise<boolean>}
     */
    async deleteAccountData(uid) {
      await ready;
      if (!uid) throw new Error('deleteAccountData needs a uid.');
      const out = await adapter.deleteAccountData(uid);
      // The account is gone; a note pointing at it would have the next page load
      // try to create a match for a person who no longer exists, or store a
      // swipe from them.
      clearPendingForUser(uid);
      clearOwedForUser(uid);
      return out;
    },

    /**
     * Seed the demo database from the bundled profiles. No-op in firebase mode.
     * @param {boolean} [force=false] wipe and re-seed
     * @returns {Promise<boolean>} true when seeding ran
     */
    async seedDemo(force) {
      await ready;
      return adapter.seedDemo(!!force);
    },

    /**
     * Wipe and re-seed the demo database, keeping the accounts made in this
     * browser (see createdAccounts). Throws in firebase mode.
     * @returns {Promise<boolean>}
     */
    async resetDemo() {
      await ready;
      return adapter.resetDemo();
    },

    /**
     * Snapshot of the whole demo database, for the "export my data" download.
     * Returns null in firebase mode.
     * @returns {Promise<Object|null>}
     */
    async exportDemo() {
      await ready;
      return adapter.exportDemo();
    },

    /**
     * Restore a snapshot produced by exportDemo(). No-op in firebase mode.
     * @param {Object|string} json export object or JSON string
     * @returns {Promise<boolean>}
     */
    async importDemo(json) {
      await ready;
      return adapter.importDemo(json);
    },

    /**
     * Pure internals, exposed the way matching-engine.js exposes its own: not
     * part of the page-facing API, but the daily-counter arithmetic is worth
     * exercising directly rather than only through a storage round-trip.
     */
    _internal: {
      nextUsage: nextUsage,
      // The whole of "what is public about an account", in one pure function.
      // Exposed so tests/projection.test.js can hold it against the closed key
      // lists in firestore.rules directly, rather than inferring the shape from
      // a storage round-trip and hoping the two agree.
      projectDiscovery: projectDiscovery
    }
  };

  ZC.store = store;
})();
