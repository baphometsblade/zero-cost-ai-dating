/* ==========================================================================
   Zero Cost AI Dating — Firebase bootstrap
   Decides, once per page load, whether the app talks to a real Firebase
   project ("firebase" mode) or to localStorage ("demo" mode). This file must
   never throw: a missing SDK, a placeholder config or a blocked network is a
   supported path that quietly lands the app in demo mode.

   Loaded from <head>, blocking, so that before the first paint it can mark
   <html data-backend> with the backend it is about to try: the stylesheet
   lays out demo-only notices from that, instead of waiting for a script at
   the end of the body to reveal them and push the page down (§3).

   It is also what fetches the Firebase SDK, and only for a page with a real
   config (§3b): three files from gstatic, about 150 KB compressed, that demo
   mode never uses. They are added from here with async = false, so they run
   in the order added and ahead of the page's own scripts, which loader.js
   adds the same way at the end of the body.

   Exposes: ZC.config, ZC.firebase. Their mode and SDK handles are worked out
   on first read (§4): this file runs before the SDK has run, and every
   reader is a script that runs after it.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  var ZC = window.ZC;

  // Tolerate being loaded twice (e.g. a page that includes the block by mistake).
  // Checked on `version`, not `mode`: reading mode decides it (§4), and a
  // second copy running in <head> would decide it before the SDK had loaded.
  if (ZC.config && ZC.config.version) {
    return;
  }

  var VERSION = '1.0.0';

  /* ------------------------------------------------------------------------
     1. Config sources
     ------------------------------------------------------------------------ */

  /**
   * Baked-in config. Replace these values with your own project's, or paste a
   * config JSON into Settings → "Connect your own Firebase project" (which
   * writes localStorage['zc.firebaseConfig'] and wins over these values).
   */
  var BAKED_CONFIG = {
    apiKey: 'your-api-key-here',
    authDomain: 'your-project.firebaseapp.com',
    projectId: 'your-project-id',
    storageBucket: 'your-project.appspot.com',
    messagingSenderId: '000000000000',
    appId: '1:000000000000:web:0000000000000000000000'
  };

  /**
   * The compat SDK, in the order it has to run: the app first, then the two
   * services that register themselves on it. tests/static.test.js holds this
   * list to the version CI tests the store against.
   */
  var SDK = [
    'https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js',
    'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js',
    'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js'
  ];

  var OVERRIDE_KEY = 'zc.firebaseConfig';
  var CONFIG_FIELDS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];

  // An apiKey that matches this is obviously a stand-in, not a real credential.
  var PLACEHOLDER_RE = /^your-|^AIza\.\.\.|REPLACE_ME/i;

  /**
   * Read the user-supplied config override from localStorage.
   * Corrupt JSON, a hostile shape or storage being unavailable all yield null.
   * @returns {Object|null} partial config or null
   */
  function readOverride() {
    var raw;
    try {
      raw = window.localStorage.getItem(OVERRIDE_KEY);
    } catch (err) {
      // Private-mode / disabled storage — nothing to override with.
      return null;
    }
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      var out = {};
      for (var i = 0; i < CONFIG_FIELDS.length; i += 1) {
        var key = CONFIG_FIELDS[i];
        if (typeof parsed[key] === 'string' && parsed[key].trim()) {
          out[key] = parsed[key].trim();
        }
      }
      return out.apiKey ? out : null;
    } catch (err) {
      console.warn('[zc] Ignoring malformed ' + OVERRIDE_KEY + ' in localStorage.');
      return null;
    }
  }

  /**
   * True when the config looks like it points at a real project rather than
   * the placeholders shipped in this file.
   * @param {Object} cfg config object
   * @returns {boolean}
   */
  function looksReal(cfg) {
    var apiKey = cfg && cfg.apiKey;
    if (!apiKey || typeof apiKey !== 'string') return false;
    if (PLACEHOLDER_RE.test(apiKey)) return false;
    if (String(cfg.projectId || '').indexOf('your-') === 0) return false;
    return true;
  }

  /* ------------------------------------------------------------------------
     2. Resolve the config
     ------------------------------------------------------------------------ */

  var override = readOverride();
  var firebaseConfig = {};
  var f;
  for (f = 0; f < CONFIG_FIELDS.length; f += 1) {
    firebaseConfig[CONFIG_FIELDS[f]] = BAKED_CONFIG[CONFIG_FIELDS[f]];
  }
  if (override) {
    for (f = 0; f < CONFIG_FIELDS.length; f += 1) {
      if (override[CONFIG_FIELDS[f]]) firebaseConfig[CONFIG_FIELDS[f]] = override[CONFIG_FIELDS[f]];
    }
  }

  var wantsFirebase = looksReal(firebaseConfig);

  /* ------------------------------------------------------------------------
     3. Tell the stylesheet, before the first paint
     ------------------------------------------------------------------------ */

  /**
   * Say on <html> which backend this page is on, for the stylesheet: an
   * element marked data-demo-only is laid out from the first paint in demo
   * mode and never shown in firebase mode, instead of appearing when the
   * script that reveals it runs and pushing everything under it down (the
   * sign-in page's demo notice did, a 0.23 layout shift). Set from <head>
   * with the backend this page is about to try, and again by §4 with the one
   * it got, in case the SDK never arrived.
   * @param {string} backend 'firebase' or 'demo'
   * @returns {void}
   */
  function markBackend(backend) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    document.documentElement.setAttribute('data-backend', backend);
  }

  markBackend(wantsFirebase ? 'firebase' : 'demo');

  /* ------------------------------------------------------------------------
     3b. Fetch the SDK, only for a page that will use it
     ------------------------------------------------------------------------ */

  /**
   * Add the SDK's script tags, for a page with a real config. A tag written
   * into the HTML is fetched whatever the mode, and the only way to make one
   * conditional before the parser reaches it is document.write, which
   * tests/injection.test.js bans. Added from a script, a tag neither blocks
   * the parser nor holds up the first paint; with async = false it runs in
   * the order it was added, after everything added before it and before
   * everything added after it. loader.js adds the page's own scripts the same
   * way, at the end of the body, so they run after the SDK: by the first
   * read of the mode (§4), the SDK has run, or failed to load and left
   * `firebase` undefined, which lands the page in demo mode as before.
   * @returns {void}
   */
  function fetchSdk() {
    if (typeof document === 'undefined' || !document.head || typeof document.createElement !== 'function') return;
    for (var i = 0; i < SDK.length; i += 1) {
      var tag = document.createElement('script');
      tag.src = SDK[i];
      tag.async = false;
      // As the tags in the HTML had it: errors in a cross-origin script are
      // reported in full only to a page that fetched it with CORS.
      tag.crossOrigin = 'anonymous';
      document.head.appendChild(tag);
    }
  }

  if (wantsFirebase) fetchSdk();

  /* ------------------------------------------------------------------------
     4. Initialise the SDK, on first read
     ------------------------------------------------------------------------ */

  var booted = null;

  /**
   * Decide the mode and open the SDK handles, once. Runs the first time
   * anything reads ZC.config.mode, ZC.config.isConfigured or ZC.firebase.
   * This file runs in <head>, before the SDK it adds (§3b) has run, and
   * every reader is a script that runs after the SDK, so by the first read
   * the SDK has run or failed.
   * @returns {{mode: string, isConfigured: boolean, handles: Object|null}}
   */
  function boot() {
    if (booted) return booted;

    // The compat SDK is loaded from gstatic; if that failed, `firebase` is undefined.
    var sdk = (typeof firebase !== 'undefined' && firebase) ? firebase : null;
    var sdkPresent = !!(sdk && typeof sdk.initializeApp === 'function');
    var isConfigured = wantsFirebase && sdkPresent;

    var handles = null;
    var initError = null;

    if (isConfigured) {
      try {
        // Reuse an existing app so a double load can never throw "app already exists".
        var app = (sdk.apps && sdk.apps.length) ? sdk.app() : sdk.initializeApp(firebaseConfig);
        var auth = typeof sdk.auth === 'function' ? sdk.auth(app) : null;
        var db = typeof sdk.firestore === 'function' ? sdk.firestore(app) : null;
        if (auth && db) {
          handles = { app: app, auth: auth, db: db };
        } else {
          initError = new Error('firebase-auth-compat or firebase-firestore-compat did not load');
        }
      } catch (err) {
        initError = err;
        handles = null;
      }
    }

    var mode = handles ? 'firebase' : 'demo';
    booted = { mode: mode, isConfigured: isConfigured, handles: handles };
    markBackend(mode);

    // Exactly one line of boot noise, so the active mode is obvious in the console.
    if (mode === 'firebase') {
      console.info('[zero-cost-ai-dating v' + VERSION + '] Firebase mode — project "' + firebaseConfig.projectId + '"' + (override ? ' (config from Settings)' : ''));
    } else {
      console.info('[zero-cost-ai-dating v' + VERSION + '] Demo mode — data lives in localStorage.' +
        (initError ? ' Firebase init failed: ' + (initError.message || initError) : sdkPresent ? ' No real Firebase config found.' : ' Firebase SDK not available.'));
    }
    return booted;
  }

  /* ------------------------------------------------------------------------
     3. Publish the namespace
     ------------------------------------------------------------------------ */

  /**
   * Global app configuration. `limits` is what each plan may do. The store's
   * canSpend() takes the daily budgets from it, app.js and matches.js take
   * `seeLikedYou`, and the deck and the matches page's profile card take
   * `adaptiveWeights`, all through planAllows() below; subscription.js prints
   * the same table, so a value changed here moves the plans page and those
   * gates together. A limit declared here that no gate reads is a promise the
   * plans page makes and nothing keeps, which `adaptiveWeights` was until the
   * deck read it.
   */
  ZC.config = {
    firebase: firebaseConfig,
    // Whether a real config was found and the SDK it needs loaded. Read on
    // first use, like mode: see §4.
    get isConfigured() { return boot().isConfigured; },
    // 'firebase' or 'demo', decided on first read (§4).
    get mode() { return boot().mode; },
    version: VERSION,
    overrideKey: OVERRIDE_KEY,
    // True when a config saved in Settings was found; its fields win over
    // BAKED_CONFIG's. The sign-in page reads it to offer to remove that config:
    // a saved config no one can sign in with keeps everyone off Settings,
    // where the other reset is.
    fromSettings: !!override,
    limits: {
      free: { likesPerDay: 25, superLikesPerDay: 1, rewinds: 0, seeLikedYou: false, adaptiveWeights: false },
      premium: { likesPerDay: Infinity, superLikesPerDay: 5, rewinds: Infinity, seeLikedYou: true, adaptiveWeights: true }
    },

    /**
     * Whether a user's plan grants one of the yes/no features in `limits`
     * (`seeLikedYou`, `adaptiveWeights`). Every gate asks this rather than
     * repeating the plan → row → flag lookup: four copies of it is how the
     * deck and the matches page came to decide `adaptiveWeights` differently.
     * Reads `this.limits` when called, so the table as it stands is the one
     * asked.
     * @param {Object|null} user a UserDoc, or null for nobody signed in
     * @param {string} feature a key of a `limits` row
     * @returns {boolean}
     */
    planAllows: function (user, feature) {
      var row = this.limits[user && user.plan === 'premium' ? 'premium' : 'free'];
      return !!(row && row[feature]);
    }
  };

  /** Live SDK handles, or null in demo mode. Callers use ZC.store / ZC.auth instead. */
  Object.defineProperty(ZC, 'firebase', {
    configurable: true,
    enumerable: true,
    get: function () { return boot().handles; }
  });
})();
