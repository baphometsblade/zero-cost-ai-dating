/* ==========================================================================
   Zero Cost AI Dating — end-to-end harness

   The pieces every spec needs and none of them should own: locating a
   Playwright that is deliberately not a dependency of this repo, serving
   public/ the way Firebase Hosting does, and opening a browser session that
   behaves like a real visitor — either with no Firebase SDK available (demo
   mode, which is what nine specs out of ten want) or with the real SDK
   pointed at a local emulator through the page's own origin.
   ========================================================================== */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

/* --------------------------------------------------------------------------
   1. Playwright, from outside the dependency tree
   -------------------------------------------------------------------------- */

// The repo has no dependencies and must keep none, so Playwright is borrowed
// from wherever the caller already has it: an explicit E2E_PLAYWRIGHT path, a
// NODE_PATH entry, or a node_modules above this checkout (which is how the
// `npx playwright` install in CI ends up visible).
const INSTALL_HINT =
  'Playwright not found. Install it outside the repo, then point the suite at it, e.g. ' +
  '`npx --yes playwright@1.63.0 install --with-deps chromium` and run with ' +
  'NODE_PATH=<dir containing playwright> npm run test:e2e (or set E2E_PLAYWRIGHT=<path to the playwright package>).';

/**
 * Resolve the Playwright module without ever adding it to this project.
 * @returns {Object|null} the playwright module, or null when it is not installed
 */
function loadPlaywright() {
  const ids = [];
  if (process.env.E2E_PLAYWRIGHT) ids.push(process.env.E2E_PLAYWRIGHT);
  ids.push('playwright');
  for (let i = 0; i < ids.length; i += 1) {
    try {
      return require(ids[i]);
    } catch (err) {
      // Only a missing *top-level* module means "not installed"; a
      // MODULE_NOT_FOUND from inside Playwright is a real error worth seeing.
      const missing = err && err.code === 'MODULE_NOT_FOUND' &&
        String(err.message).indexOf("'" + ids[i] + "'") !== -1;
      if (!missing) throw err;
    }
  }
  return null;
}

/* --------------------------------------------------------------------------
   2. A static server that behaves like Firebase Hosting
   -------------------------------------------------------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

/** True when the path exists and is a regular file. */
function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch (err) {
    return false;
  }
}

/**
 * Map a request path to a file on disk — the half of `cleanUrls: true` in
 * firebase.json that serves `/matches` as matches.html, or the service worker's
 * offline fallbacks would be tested against a URL shape that never ships. The
 * other half, the 301 for a path that names the `.html`, is in the request
 * handler below.
 * @param {string} root directory to serve from
 * @param {string} pathname the request pathname, already decoded
 * @returns {string|null} an absolute file path, or null when nothing matches
 */
function resolveFile(root, pathname) {
  const trimmed = pathname.replace(/\/+$/, '');
  const rel = trimmed === '' ? 'index.html' : trimmed.replace(/^\/+/, '');
  const direct = path.resolve(root, rel);
  // Refuse anything that climbed out of the served directory.
  if (direct !== root && direct.indexOf(root + path.sep) !== 0) return null;
  if (isFile(direct)) return direct;
  const asPage = direct + '.html';
  return isFile(asPage) ? asPage : null;
}

/* Per-connection headers. They describe the hop they arrived on, so passing
   them to the next hop is a lie; Node writes its own. */
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade'];

/* One socket per proxied request, never pooled. Node's global agent keeps
   sockets alive and hands them round, and this proxy has to be able to hang up
   on a Firestore long-poll that outlived its page — with pooling, that hang-up
   took an unrelated in-flight request's socket with it and the page saw a 502. */
const PROXY_AGENT = new http.Agent({ keepAlive: false, maxSockets: 64 });

/* How long a proxied answer may stay open before it is closed cleanly.
   Firestore's Listen and Write channels are long-lived by design, and a
   browser allows only six connections per origin over HTTP/1.1. In production
   that never bites: Firestore is a different origin and speaks HTTP/2. Folded
   onto the page's own origin — which is the whole trick that keeps the shipped
   CSP intact — six of them is the entire budget, and channels left behind by a
   page that has been navigated away from spend it: measured, the site reached
   six open channels and then every request, including a plain fetch of
   index.html, waited forever. Ending them on a timer recycles the connections,
   and a WebChannel reopens a backchannel that ends, which is what it does
   behind any real proxy. */
const MAX_PROXY_ANSWER_MS = 5000;

/**
 * Normalise one `opts.proxy` value into an address.
 * @param {number|string} value a port, or 'host:port'
 * @returns {{host:string, port:number}|null} null when it is neither
 */
function toAddress(value) {
  if (typeof value === 'number') return { host: '127.0.0.1', port: value };
  const raw = String(value || '');
  const at = raw.lastIndexOf(':');
  const port = Number(at === -1 ? raw : raw.slice(at + 1));
  if (!port) return null;
  return { host: (at === -1 ? '' : raw.slice(0, at)) || '127.0.0.1', port: port };
}

/**
 * Hand one request on to an emulator and stream the answer straight back.
 *
 * Streamed, never buffered: Firestore's Listen and Write channels are
 * long-lived responses whose chunks have to reach the page as they arrive, and
 * collecting the body first would turn a live listener into a hang.
 * @param {Object} req the incoming request
 * @param {Object} res the response to write
 * @param {{host:string, port:number}} target where the emulator listens
 * @param {Set} live upstream requests to destroy when the server stops
 * @param {Function} [watch] startServer's `opts.watch`
 * @returns {void}
 */
function forward(req, res, target, live, watch) {
  const headers = {};
  Object.keys(req.headers).forEach(function (name) {
    if (HOP_BY_HOP.indexOf(name) === -1) headers[name] = req.headers[name];
  });
  // The emulator routes on Host for some of its endpoints, and it must see its
  // own address rather than the page's.
  headers.host = target.host + ':' + target.port;

  // What `watch` returned for this request, which hears the answer.
  let hear = null;
  const upstream = http.request({
    host: target.host, port: target.port, method: req.method, path: req.url,
    headers: headers, agent: PROXY_AGENT
  }, function (answer) {
    const out = {};
    Object.keys(answer.headers).forEach(function (name) {
      if (HOP_BY_HOP.indexOf(name) === -1) out[name] = answer.headers[name];
    });
    res.writeHead(answer.statusCode, out);
    // End cleanly rather than cutting the socket: a finished chunked answer is
    // an empty poll to the client, where a truncated one is a transport error.
    const cap = setTimeout(function () { res.end(); upstream.destroy(); }, MAX_PROXY_ANSWER_MS);
    answer.on('end', function () { clearTimeout(cap); });
    answer.on('close', function () { clearTimeout(cap); });
    if (watch) answer.on('data', function (chunk) { if (hear) hear(chunk); });
    answer.pipe(res);
  });
  live.add(upstream);
  const done = function () { live.delete(upstream); };
  upstream.on('close', done);
  upstream.on('error', function (err) {
    done();
    // A dead emulator has to read as a failed request, not as a silently empty
    // one: 502 with the reason is what a spec can put in a check's detail.
    // Once the answer has started there is no status left to change, and the
    // reason would land inside the body as corruption, so it just ends.
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('e2e proxy could not reach ' + target.host + ':' + target.port + ' — ' + err.message);
  });
  // A page that goes away mid-poll leaves a long-poll GET open at the other
  // end; without this the process would not exit. Only when the answer never
  // finished — hanging up on a completed exchange is how sockets get pulled
  // out from under the next request.
  res.on('close', function () { if (!res.writableEnded) upstream.destroy(); });
  // Added before the pipe, so `hear` is set before the request is sent on.
  if (watch) {
    const sent = [];
    req.on('data', function (chunk) { sent.push(chunk); });
    req.on('end', function () {
      const heard = watch(req.url, Buffer.concat(sent));
      hear = typeof heard === 'function' ? heard : null;
    });
  }
  req.pipe(upstream);
}

/**
 * The Cache-Control Firebase Hosting sends for a path, read from firebase.json.
 *
 * Its `source` globs are matched the way Hosting matches them — `**` any run of
 * path segments, `*` within one, `@(a|b)` one of the alternatives — and when
 * several rules match, the later one's header wins. Read when asked rather
 * than copied in here, so a spec served with these headers is served what
 * production would send under the firebase.json in this checkout.
 * @param {string} pathname the request's path, e.g. '/js/app.js' or '/matches'
 * @returns {string|null} the header value, or null when no rule sets one
 */
function hostingCacheControl(pathname) {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'firebase.json'), 'utf8'));
  let value = null;
  ((config.hosting && config.hosting.headers) || []).forEach(function (rule) {
    if (!globToRegExp(rule.source).test(pathname)) return;
    (rule.headers || []).forEach(function (header) {
      if (String(header.key).toLowerCase() === 'cache-control') value = header.value;
    });
  });
  return value;
}

/**
 * A firebase.json `source` glob as a RegExp over the whole path.
 * @param {string} glob e.g. '**' + '/*.@(js|css)'
 * @returns {RegExp}
 */
function globToRegExp(glob) {
  const literal = function (text) { return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&'); };
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      // `**/` is any number of whole segments, none included.
      if (glob[i + 2] === '/') { out += '(?:.*/)?'; i += 2; } else { out += '.*'; i += 1; }
    } else if (c === '*') {
      out += '[^/]*';
    } else if (c === '@' && glob[i + 1] === '(') {
      const end = glob.indexOf(')', i);
      out += '(?:' + glob.slice(i + 2, end).split('|').map(literal).join('|') + ')';
      i = end;
    } else {
      out += literal(c);
    }
  }
  return new RegExp('^' + out + '$');
}

/**
 * Serve `public/` on an ephemeral port. Ephemeral because several specs run in
 * the same process and one of them deliberately kills its server mid-test.
 * @param {string} [root=PUBLIC_DIR] directory to serve
 * @param {Object} [opts]
 * @param {string} [opts.mountPath] serve the site under this prefix instead of
 *   the root, the way GitHub Pages serves a project site
 *   (e.g. '/zero-cost-ai-dating'); requests outside it get the 404 treatment
 * @param {Object} [opts.proxy] path prefix -> emulator port (or 'host:port').
 *   Anything whose path starts with a prefix is forwarded there instead of
 *   being looked up on disk. This is what lets a page talk to the Firestore
 *   and Auth emulators without leaving its own origin, and so without the
 *   shipped `connect-src 'self'` having to be relaxed for the tests.
 * @param {{dev: Object, handle: Function}} [opts.api] answer /api with this
 *   instead of a server of its own, for a spec that has to move its clock or
 *   look in its database: server/dev/serve.mjs and what its devApi() gave
 * @param {boolean} [opts.cacheHeaders] answer with the Cache-Control
 *   firebase.json gives each path instead of `no-store`, so the browser's own
 *   HTTP cache behaves as it does in production
 * @param {Function} [opts.watch] hears what the proxy forwards, for a spec
 *   that counts what Firestore bills: called with each request's path and the
 *   whole body the page sent, once it has come, and what it returns, when that
 *   is a function, with each piece of the emulator's answer as it streams
 *   back. The page is answered the same whatever it does.
 * @returns {Promise<{origin:string, base:string, stop:function():Promise<void>}>}
 */
async function startServer(root, opts) {
  const dir = path.resolve(root || PUBLIC_DIR);
  // Longest prefix first, so '/emulator/v1/' can sit in front of '/v1/'.
  const routes = Object.keys((opts && opts.proxy) || {})
    .sort(function (a, b) { return b.length - a.length; })
    .map(function (prefix) { return { prefix: prefix, target: toAddress(opts.proxy[prefix]) }; })
    .filter(function (route) { return !!route.target; });
  const live = new Set();
  // '' when serving from the root, or a prefix with no trailing slash when a
  // spec asks for the GitHub Pages shape. With '' the checks below reduce to
  // "pathname starts with '/'", which is always true, so every existing caller
  // sees exactly the behaviour this server has always had.
  const mount = (opts && opts.mountPath) ? String(opts.mountPath).replace(/\/+$/, '') : '';
  let api = opts && opts.api ? Promise.resolve(opts.api) : null;
  const server = http.createServer(function (req, res) {
    let pathname = '/';
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    } catch (err) {
      pathname = '/';
    }
    // Emulator traffic first: it is addressed by path, and none of those paths
    // exist under public/ anyway.
    const route = routes.find(function (candidate) { return pathname.indexOf(candidate.prefix) === 0; });
    if (route) {
      forward(req, res, route.target, live, opts && opts.watch);
      return;
    }
    // The companions' server, which vercel.json puts at /api on the production
    // site: the same code, with its database in memory. A project's subpath on
    // GitHub Pages has none, so a mounted server does not either.
    if (!mount && /^\/api(\/|$)/.test(pathname)) {
      api = api || import(pathToFileURL(path.join(__dirname, '..', 'server', 'dev', 'serve.mjs')).href)
        .then(async function (dev) { return { dev: dev, handle: (await dev.devApi()).handle }; });
      api.then(function (it) { return it.dev.answer(it.handle, req, res); }).catch(function (err) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('e2e server: ' + (err && err.message));
      });
      return;
    }
    // Pages answers the slashless project URL with a redirect to the slash
    // form, so the page's relative URLs resolve inside the site; mirror that
    // rather than serving index.html under a base every relative link breaks
    // on — a spec must not go green against a URL shape production redirects.
    if (mount && pathname === mount) {
      res.writeHead(301, { location: mount + '/' });
      res.end();
      return;
    }
    // The other half of `cleanUrls: true`, and the half this server did not
    // implement. Serving `/matches` as matches.html is one behaviour; the other
    // is that Hosting REDIRECTS a request that names the file. Superstatic, the
    // engine Firebase Hosting runs: "If `.html` is used at the end of a
    // filename, it will perform a 301 redirect to the same path with `.html`
    // dropped." So in production every `.html` in the service worker's precache
    // list arrives as a redirected response — and a redirected response is one a
    // worker may not hand to a navigation. Answering them with a plain 200 here
    // meant `07-offline` could only ever test a host this app is not deployed to.
    //
    // Only at the root, which is the Firebase shape. Under a mount this server is
    // GitHub Pages, and Pages serves `dashboard.html` as it is.
    // The query survives the redirect: the app's own sign-up link is
    // `auth.html?mode=signup`, which could not work on Hosting otherwise.
    if (!mount && /\.html$/.test(pathname) && resolveFile(dir, pathname)) {
      let search = '';
      try { search = new URL(req.url, 'http://127.0.0.1').search; } catch (err) { search = ''; }
      res.writeHead(301, { location: pathname.replace(/\.html$/, '') + search });
      res.end();
      return;
    }
    // Under a mount only paths below mountPath exist; anything else is a
    // miss, exactly as Pages answers a URL outside the project. What is left
    // after the prefix comes off resolves the same way as at the root.
    const inSite = pathname.indexOf(mount + '/') === 0;
    const file = inSite ? resolveFile(dir, pathname.slice(mount.length)) : null;
    const target = file || path.join(dir, '404.html');
    fs.readFile(target, function (err, body) {
      if (err) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('e2e server could not read ' + target);
        return;
      }
      res.writeHead(file ? 200 : 404, {
        'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
        // The service worker is network-first; letting the browser answer from
        // its own HTTP cache would hide whether the worker is doing its job.
        // Unless a spec asks for production's headers, to test exactly that.
        'cache-control': (opts && opts.cacheHeaders && hostingCacheControl(pathname)) || 'no-store'
      });
      res.end(body);
    });
  });

  await new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', function () {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  // Latched so the second stop() is a no-op that still resolves. The offline
  // spec stops its server mid-test (taking it away *is* the test) and stops it
  // again in its finally, which is the only cleanup that runs when an earlier
  // check bails out. Without the latch that pair raises ERR_SERVER_NOT_RUNNING.
  let closing = null;
  return {
    origin: origin,
    // Where the site's pages actually start: origin + '/' at the root,
    // origin + mountPath + '/' under a mount. Specs that must not assume root
    // hosting build every URL from this instead of from origin.
    base: origin + mount + '/',
    /**
     * Stop listening *and* drop live sockets, so the next request truly fails.
     * Idempotent: calling it again returns the same promise.
     * @returns {Promise<void>} resolves once the server has closed
     */
    stop: function () {
      if (closing) return closing;
      // closeAllConnections landed in Node 18.2. package.json now requires 20,
      // so every supported Node has it; the guard only keeps a run on an older,
      // unsupported Node from throwing here and never finishing shutdown.
      // Without it, keep-alive sockets would just close a little later.
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      // Proxied requests live on a second socket this server does not own. A
      // Firestore listen channel would keep that one open long after the page
      // is gone, and server.close() waits for it.
      live.forEach(function (upstream) { upstream.destroy(); });
      live.clear();
      closing = new Promise(function (resolve) { server.close(function () { resolve(); }); });
      return closing;
    }
  };
}

/* --------------------------------------------------------------------------
   3. Browser sessions
   -------------------------------------------------------------------------- */

const VIEWPORTS = {
  mobile: { key: 'mobile', label: 'mobile 390x844', width: 390, height: 844 },
  desktop: { key: 'desktop', label: 'desktop 1280x800', width: 1280, height: 800 }
};

// Unhandled rejections are re-emitted as console errors so a single listener
// catches them, including the ones raised on pages we later navigate away from.
const REJECTION_TAG = 'e2e-unhandled-rejection:';

const CDN_PATTERN = '**://www.gstatic.com/**';

// Where a copy of the CDN's Firebase bundles lives, for a machine that cannot
// reach www.gstatic.com. The files are the CDN's own, fetched once by hand:
//
//   mkdir -p /tmp/zc-fbsdk && cd /tmp/zc-fbsdk
//   for f in app auth firestore; do
//     curl -O https://www.gstatic.com/firebasejs/10.12.2/firebase-$f-compat.js
//   done
//
// Serving them back for the same URLs is a stand-in for the CDN, not for the
// page: the pages, their script tags and their CSP are exactly what ships, and
// the browser runs the same SDK bytes it would have downloaded. Unset, the
// browser goes to the real CDN.
const SDK_MIRROR = process.env.E2E_FIREBASE_SDK || '';

/**
 * The Firebase SDK is aborted on purpose, so the browser reports those failed
 * script loads. They are the expected shape of demo mode.
 *
 * Deliberately matched on the failing request's URL, not on the message text.
 * A same-origin asset that fails reports "Failed to load resource:
 * net::ERR_..." with nothing in the text to tell it apart from the CDN, so a
 * text pattern broad enough to cover the aborted SDK also swallowed every real
 * resource regression — and the per-spec "no console errors" check would still
 * have passed. The URL is unambiguous.
 * @param {Object} msg a Playwright ConsoleMessage
 * @returns {boolean} true when the message is expected CDN noise, not a defect
 */
function isExpectedCdnNoise(msg) {
  const text = msg.text();
  if (text.indexOf(REJECTION_TAG) === 0) return false;
  const location = (typeof msg.location === 'function' && msg.location()) || {};
  const url = location.url || '';
  // The URL is authoritative; the text is only consulted when Chromium reports
  // no location, as it does for some worker-sourced messages.
  if (url) return /^https?:\/\/([a-z0-9-]+\.)*gstatic\.com\//i.test(url);
  return /gstatic\.com/i.test(text);
}

/**
 * Point the app's Firebase SDK at the emulators the page's own server is
 * forwarding to. Runs before any page script, so it is in place by the time
 * firebase-config.js decides which mode the app is in.
 *
 * Two halves. The stored config override is the same one Settings writes, so
 * firebase-config.js takes its real path and lands on mode 'firebase'. The
 * property on `window.firebase` catches the compat bundle defining itself and
 * wraps initializeApp, because useEmulator has to be called on handles that do
 * not exist until the app is created — and firebase-config.js creates the app
 * and reads auth() and firestore() off it in one breath.
 *
 * The emulator address is the page's own origin, deliberately: `connect-src
 * 'self'` in the shipped CSP allows exactly that and nothing else.
 * @param {Object} config the firebase config to install
 * @returns {void}
 */
function installEmulatorWiring(config) {
  try {
    window.localStorage.setItem('zc.firebaseConfig', JSON.stringify(config));
  } catch (err) {
    // No storage means no override, and the checks that follow will say so.
  }
  var sdk;
  Object.defineProperty(window, 'firebase', {
    configurable: true,
    get: function () { return sdk; },
    set: function (value) {
      sdk = value;
      if (!value || typeof value.initializeApp !== 'function' || value.zcEmulatorWrapped) return;
      value.zcEmulatorWrapped = true;
      var initializeApp = value.initializeApp;
      value.initializeApp = function () {
        var app = initializeApp.apply(this, arguments);
        var port = Number(window.location.port) ||
          (window.location.protocol === 'https:' ? 443 : 80);
        value.firestore(app).useEmulator(window.location.hostname, port);
        value.auth(app).useEmulator(window.location.origin, { disableWarnings: true });
        return app;
      };
    }
  });
}

/**
 * Open an isolated browser context at one viewport, wired so that anything the
 * page logs as an error ends up in `errors`.
 * @param {Object} browser a Playwright Browser
 * @param {Object} viewport one of VIEWPORTS
 * @param {Object} [opts]
 * @param {Object} [opts.firebase] run this session in firebase mode instead of
 *   demo mode: `{ config }` is installed as the stored Firebase config and the
 *   SDK is pointed at the emulators through the page's own origin. The CDN is
 *   then let through, because the real SDK has to load.
 * @param {string} [opts.serviceWorkers] 'block' to keep the service worker
 *   out, so page.route sees navigations the worker would otherwise fetch
 * @param {boolean} [opts.touch] a phone's touch screen: page.touchscreen taps,
 *   and the page laid out as a phone's browser lays it out (Playwright's
 *   hasTouch and isMobile). Every other session has a mouse and no touch.
 * @returns {Promise<{context:Object, page:Object, errors:string[]}>}
 */
async function openSession(browser, viewport, opts) {
  const firebase = (opts && opts.firebase) || null;
  const contextOptions = {
    viewport: { width: viewport.width, height: viewport.height },
    serviceWorkers: (opts && opts.serviceWorkers) || 'allow'
  };
  if (opts && opts.touch) {
    contextOptions.hasTouch = true;
    contextOptions.isMobile = true;
  }
  const context = await browser.newContext(contextOptions);

  if (!firebase) {
    // Blocking the Firebase CDN is what puts the app into demo mode, which is
    // the only mode a test can drive without a project or an emulator behind it.
    await context.route(CDN_PATTERN, function (route) { return route.abort(); });
  } else {
    if (SDK_MIRROR) {
      await context.route(CDN_PATTERN, function (route) {
        const file = path.join(SDK_MIRROR, path.basename(new URL(route.request().url()).pathname));
        if (!isFile(file)) return route.continue();
        return route.fulfill({
          status: 200,
          contentType: 'text/javascript; charset=utf-8',
          body: fs.readFileSync(file)
        });
      });
    }
    await context.addInitScript(installEmulatorWiring, firebase.config);
  }

  await context.addInitScript(function () {
    window.addEventListener('unhandledrejection', function (event) {
      const reason = event.reason;
      console.error('e2e-unhandled-rejection: ' + String((reason && (reason.stack || reason.message)) || reason));
    });
  });

  const errors = [];
  // The offline spec takes its own server away on purpose, and a page loading
  // from cache with nothing behind it legitimately logs same-origin resource
  // failures. Rather than widen the filter for everyone — which is what hid
  // real regressions before — a spec opts into that window explicitly, and
  // closes it again afterwards.
  //
  // The same shape, for a spec that provokes an application error on purpose: a
  // rejected store call the UI is supposed to report. Declared as a pattern rather
  // than a boolean, so arming it cannot swallow a second, unrelated error that
  // happens to land inside the same window.
  const state = { expectingNetworkErrors: false, expectedError: null };
  const isResourceFailure = function (text) {
    return /net::ERR|Failed to load resource/i.test(text);
  };

  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  // Playwright answers a beforeunload prompt itself ("Leave") only while
  // nothing listens for dialogs. A spec that listens, to see whether a prompt
  // was asked, would otherwise leave it open and the navigation hanging, so
  // every prompt is accepted here whatever a spec adds. The app's own dialogs
  // are DOM modals, so the only native ones are beforeunload prompts.
  page.on('dialog', function (dialog) { return dialog.accept(); });
  const watch = function (target) {
    target.on('pageerror', function (err) {
      errors.push('pageerror @ ' + target.url() + ' :: ' + (err && err.message ? err.message : String(err)));
    });
    target.on('console', function (msg) {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      // Only a session that aborted the CDN may write its failures off as
      // expected. When the SDK is supposed to load, a gstatic error is the
      // whole story and has to be reported.
      if (!firebase && isExpectedCdnNoise(msg)) return;
      if (state.expectingNetworkErrors && isResourceFailure(text)) return;
      if (state.expectedError && state.expectedError.test(text)) return;
      // Chromium points a failed-resource message at the resource, not at the
      // page. Recording that is what lets a spec tell one "Failed to load
      // resource" apart from another — "status 400" alone names nothing.
      const location = (typeof msg.location === 'function' && msg.location()) || {};
      const where = location.url && location.url !== target.url() ? location.url : target.url();
      errors.push('console.error @ ' + where + ' :: ' + text);
    });
  };
  watch(page);

  return {
    context: context,
    page: page,
    errors: errors,
    /**
     * Tolerate same-origin resource failures for the duration of a deliberate
     * outage. Only the offline spec should need this; leaving it on would blind
     * the session to exactly the regressions the error check exists to catch.
     * @param {boolean} on whether an outage is expected right now
     * @returns {void}
     */
    expectNetworkErrors: function (on) { state.expectingNetworkErrors = !!on; },

    /**
     * Tolerate console errors matching `pattern` until it is cleared. For a spec
     * that MAKES the app fail — injecting a rejected store call to reach the
     * failure branch — where the console.error is the app behaving correctly.
     * Pass null to close the window again; leave it open and the session stops
     * seeing the class of error the check exists to catch.
     * @param {RegExp|null} pattern the message this spec is about to provoke
     * @returns {void}
     */
    expectConsoleError: function (pattern) { state.expectedError = pattern || null; },

    /**
     * Report another tab's page errors and console errors into this session's
     * list, by the same filter as its first page, so a spec's closing no-errors
     * check covers every tab it opens in this context. Native dialogs are left
     * to the spec: a tab that records them answers them itself.
     * @param {Object} other a Playwright Page in this session's context
     * @returns {Object} the same page
     */
    watch: function (other) { watch(other); return other; }
  };
}

/* --------------------------------------------------------------------------
   4. Shared page steps
   -------------------------------------------------------------------------- */

/**
 * A URL test for one page that holds on BOTH hosts this app ships to.
 *
 * The app navigates with relative `.html` links, so on GitHub Pages — and under
 * `npm run serve` — the address bar ends `dashboard.html`. On Firebase Hosting
 * it never does: `cleanUrls` answers the `.html` with a 301, and the browser
 * lands on `/dashboard`. Every wait in this suite used to be written as
 * `'**' + '/dashboard.html'`, which is the one shape production never shows, and
 * only passed because the test server did not redirect.
 *
 * Matches the page name as a whole path segment, with or without `.html`,
 * followed by the end of the path, a query or a fragment — so `matches` does not
 * also match `matches-old` or `/no-matches`.
 * @param {string} name the page, without extension: 'dashboard', 'auth', …
 * @returns {RegExp} for page.waitForURL or a url.href test
 */
function pageUrl(name) {
  return new RegExp('/' + name + '(?:\\.html)?(?:[?#]|$)');
}

/**
 * Land on the marketing page, take the demo route in, and wait until the deck
 * has actually rendered a card. Almost every spec starts here.
 * @param {Object} page a Playwright Page
 * @param {string} base the server origin
 * @returns {Promise<void>}
 */
async function signIn(page, base) {
  await page.goto(base + '/swipe.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-cta="demo"]:not(.hidden)');
  await page.click('[data-cta="demo"]');
  await page.waitForURL(pageUrl('dashboard'));
  await page.waitForSelector('#deck-stack .swipe-card');
}

/**
 * Wait for a form in a page's markup, and for the page's scripts that send
 * it. The form is there at DOMContentLoaded and the scripts are not:
 * loader.js runs them after it (docs/ARCHITECTURE.md §2), and until they
 * have, a submit goes nowhere, as loader.js holds every one. The window's
 * `load` waits for every script loader.js adds.
 * @param {Object} page a Playwright Page
 * @param {string} selector the form
 * @returns {Promise<void>}
 */
async function formReady(page, selector) {
  await page.waitForSelector(selector);
  await page.waitForLoadState('load');
}

/** The display name on the top card, or null when the deck is empty. */
async function topCardName(page) {
  return page.evaluate(function () {
    const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
    if (!card) return null;
    const name = card.querySelector('.swipe-name');
    return name ? name.textContent.trim() : card.textContent.trim().slice(0, 40);
  });
}

/**
 * Send one deck keystroke and wait for the consequence: either the top card
 * changed or a match overlay went up. A right swipe onto someone who already
 * liked you does both, so callers must tolerate either outcome.
 * @param {Object} page a Playwright Page
 * @param {string} key the key to press ('ArrowLeft', 'ArrowRight', 'ArrowUp')
 * @param {string|null} before the name that was on top before the press
 * @returns {Promise<{name:string|null, burst:boolean}>}
 */
async function pressDeckKey(page, key, before) {
  await page.keyboard.press(key);
  await page.waitForFunction(function (previous) {
    if (document.querySelector('.match-burst')) return true;
    const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
    const name = card && card.querySelector('.swipe-name');
    return !!name && name.textContent.trim() !== previous;
  }, before);
  const burst = (await page.locator('.match-burst').count()) > 0;
  return { name: await topCardName(page), burst: burst };
}

/** Dismiss an open match overlay, if there is one, and wait for it to go. */
async function closeBurst(page) {
  if (!(await page.locator('.match-burst').count())) return;
  await page.keyboard.press('Escape');
  await page.waitForSelector('.match-burst', { state: 'detached' });
}

/**
 * Click the footer button of an open modal by its visible label. The dialogs
 * are built from a shared helper, so this works for every one of them.
 * @param {Object} page a Playwright Page
 * @param {string} label the exact button text
 * @returns {Promise<void>}
 */
async function clickModalAction(page, label) {
  await page.waitForSelector('.modal-backdrop .modal-foot');
  // The label is anchored so "Block" cannot match "Block and unmatch", but it
  // is a button caption, not a pattern: "Switch it on (no payment)" was being
  // read as a regex group and matched nothing at all, which surfaces as a
  // 20-second click timeout rather than as anything mentioning regexes.
  const exact = new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  await page.locator('.modal-foot button', { hasText: exact }).first().click();
}

/**
 * Make a run of quick presses on one spot, each counted as given: [1, 2] is a
 * double-click, and [1, 2, 3, 1] four quick taps as Chromium counts them,
 * starting again at 1 after 3. Sent with the mouse, which every session has,
 * with touch or without; a spot of its own can be given for each press. Each
 * press is let up as soon as it goes down, except that the first can be held
 * down a while, as a slow first click is, and can slide while it is held, to
 * be let up somewhere else.
 * @param {Object} page a Playwright Page
 * @param {{x:number, y:number}|Array<{x:number, y:number}>} at where, in the
 *   window: one spot for every press, or one for each
 * @param {number[]} counts the count each press carries, in order
 * @param {number} [gap=100] milliseconds from one press being let up to the
 *   next going down
 * @param {number} [hold=0] milliseconds the first press is held down
 * @param {{x:number, y:number}} [letUp] where, in the window, the first press
 *   is let up: it slides there in 5 steps half way through its hold (where it
 *   went down if not given)
 * @returns {Promise<void>}
 */
async function pressRun(page, at, counts, gap, hold, letUp) {
  const wait = typeof gap === 'number' ? gap : 100;
  const held = hold || 0;
  for (let i = 0; i < counts.length; i += 1) {
    const spot = Array.isArray(at) ? at[i] : at;
    if (i) await page.waitForTimeout(wait);
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down({ clickCount: counts[i] });
    if (!i && letUp) {
      await page.waitForTimeout(Math.round(held / 2));
      await page.mouse.move(letUp.x, letUp.y, { steps: 5 });
      await page.waitForTimeout(held - Math.round(held / 2));
    } else if (!i && held) {
      await page.waitForTimeout(held);
    }
    await page.mouse.up({ clickCount: counts[i] });
  }
}

/**
 * Let the half second pass within which a press is still the rest of the run
 * before it (leftOverPresses in public/js/utils.js), counted from when the
 * last press was let up, so that the press made next is a fresh one, as a
 * person's is once they have read what opened. A press made sooner, within
 * 48px of where the last one went down or was let up on the screen, or after
 * one a dialog let go, answers nothing there.
 * @param {Object} page a Playwright Page
 * @returns {Promise<void>}
 */
async function waitOutRun(page) {
  await page.waitForTimeout(600);
}

/**
 * Whether the text in `selector` is drawn in the order it was written, read
 * the way its own reader reads it.
 *
 * Each word's place is measured with a DOM Range, so this holds the order on
 * the screen and not an attribute. `written` is the text as it was typed, a
 * line break between paragraphs. A paragraph whose first letter with a
 * direction is Hebrew is read from the right and any other from the left,
 * line after line where it wraps, and its words, each punctuation mark
 * counting as one, have to be met in the order they were typed. The words
 * measured have to be the ones written, too: a node holding one word, or
 * nothing but the age beside a name, would read the same from either side.
 * Only the first text under the first match is read, which on a card is the
 * name and not the age after it. The specs write in English and Hebrew, so
 * those are the two scripts told apart.
 * @param {Object} page a Playwright Page
 * @param {string} selector the element holding the text
 * @param {string} written the text as it was typed
 * @returns {Promise<{ok:boolean, read:string[]}>} whether every paragraph
 *   reads as typed, and each paragraph's words in the order its reader meets
 *   them; `read` is empty when nothing matches or nothing is drawn
 */
async function drawnAsWritten(page, selector, written) {
  const WORD = /[^\s!?.,]+|[!?.,]/g;
  const words = await page.$$eval(selector, function (nodes, source) {
    const text = nodes.length ? document.createTreeWalker(nodes[0], NodeFilter.SHOW_TEXT).nextNode() : null;
    const found = [];
    if (!text) return found;
    const pattern = new RegExp(source, 'g');
    let match;
    while ((match = pattern.exec(text.data))) {
      const range = document.createRange();
      range.setStart(text, match.index);
      range.setEnd(text, match.index + match[0].length);
      const box = range.getBoundingClientRect();
      found.push({
        word: match[0],
        paragraph: text.data.slice(0, match.index).split('\n').length - 1,
        middle: (box.top + box.bottom) / 2,
        left: box.left,
        drawn: box.width > 0 && box.height > 0
      });
    }
    return found;
  }, WORD.source);
  const paragraphs = String(written).split('\n');
  let ok = words.length > 0 && words.every(function (word) { return word.drawn; }) &&
    words[words.length - 1].paragraph === paragraphs.length - 1;
  const read = paragraphs.map(function (paragraph, index) {
    const mine = words.filter(function (word) { return word.paragraph === index; });
    const fromTheRight = /^[^A-Za-z\u0590-\u05FF]*[\u0590-\u05FF]/.test(paragraph);
    // Its lines, top to bottom. Measured in a bubble, the words of one line
    // had the same middle whichever font drew them, Hebrew or Latin, and the
    // next line's was 20px lower.
    const lines = [];
    mine.forEach(function (word) {
      let line = lines.filter(function (l) { return Math.abs(l.middle - word.middle) < 5; })[0];
      if (!line) {
        line = { middle: word.middle, words: [] };
        lines.push(line);
      }
      line.words.push(word);
    });
    lines.sort(function (a, b) { return a.middle - b.middle; });
    const met = lines.map(function (line) {
      return line.words.slice().sort(function (a, b) { return fromTheRight ? b.left - a.left : a.left - b.left; })
        .map(function (word) { return word.word; }).join(' ');
    }).join(' ');
    const typed = mine.map(function (word) { return word.word; }).join(' ');
    if (typed !== (paragraph.match(WORD) || []).join(' ') || met !== typed) ok = false;
    return met;
  });
  return { ok: ok, read: words.length ? read : [] };
}

/**
 * Whether something somebody wrote is drawn as written where a line of ours
 * quotes it: a name in a dialog's title, a toast or a notice, or a whole
 * preview with hidden words in front of it.
 *
 * The line is all the text under the first match but what is in .sr-only,
 * which is not drawn, and the marks that set a quote apart, U+2066 to U+2069
 * (ZC.util.isolate), are not words. Nor are the three marks right-to-left
 * text uses, U+200E, U+200F and U+061C, which a name can keep: they are
 * drawn with no width, so one on its own has no place to measure (a U+200F
 * after a space measured 0 wide in the conversation's header at 1280x800),
 * and one at the end of a name made its last word fail to match the quote's.
 * `quote` is found in it as written. Each word's place is measured with a
 * DOM Range, as in drawnAsWritten, a word being a run of letters or one
 * punctuation mark, and each drawn line is read from the left, as the page's
 * English is: its words have to be met in the order they were written, and
 * the quote's words together, in the quote's place in the line. A quote
 * whose first letter with a direction is Hebrew is read from the right, so
 * there its words are met in the reverse of that order. A quote that is the
 * whole line is read the same way. As in drawnAsWritten, an English word
 * inside a Hebrew quote is read with it, from the right, so the specs keep
 * such a run to one word.
 * @param {Object} page a Playwright Page
 * @param {string} selector the element holding the line
 * @param {string} quote what was written, as it was typed
 * @returns {Promise<{ok:boolean, read:string, lines:string[]}>} whether it
 *   is drawn so; the quote's words in the order its reader meets them; and
 *   each drawn line read from the left, the quote's words in brackets
 */
async function quotedAsWritten(page, selector, quote) {
  const WORD = /[^\s!?.,\u2066-\u2069\u200E\u200F\u061C]+|[!?.,]/g;
  const found = await page.$$eval(selector, function (nodes, source) {
    const out = { text: '', words: [] };
    if (!nodes.length) return out;
    const walker = document.createTreeWalker(nodes[0], NodeFilter.SHOW_TEXT);
    const pattern = new RegExp(source, 'g');
    let text;
    while ((text = walker.nextNode())) {
      if (text.parentNode && text.parentNode.closest && text.parentNode.closest('.sr-only')) continue;
      let match;
      pattern.lastIndex = 0;
      while ((match = pattern.exec(text.data))) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        const box = range.getBoundingClientRect();
        out.words.push({
          word: match[0],
          at: (out.text + text.data.slice(0, match.index)).replace(/[\u2066-\u2069]/g, '').length,
          middle: (box.top + box.bottom) / 2,
          left: box.left,
          drawn: box.width > 0 && box.height > 0
        });
      }
      out.text += text.data;
    }
    out.text = out.text.replace(/[\u2066-\u2069]/g, '');
    return out;
  }, WORD.source);
  const start = found.text.indexOf(quote);
  const end = start + String(quote).length;
  const words = found.words;
  words.forEach(function (word) { word.quoted = start !== -1 && word.at >= start && word.at < end; });
  const mine = words.filter(function (word) { return word.quoted; });
  const fromTheRight = /^[^A-Za-z֐-׿]*[֐-׿]/.test(quote);
  let ok = start !== -1 && mine.length > 0 && words.every(function (word) { return word.drawn; }) &&
    mine.map(function (word) { return word.word; }).join(' ') === (String(quote).match(WORD) || []).join(' ');
  // Its lines, top to bottom, as drawnAsWritten groups them.
  const lines = [];
  words.forEach(function (word) {
    let line = lines.filter(function (l) { return Math.abs(l.middle - word.middle) < 5; })[0];
    if (!line) {
      line = { middle: word.middle, words: [] };
      lines.push(line);
    }
    line.words.push(word);
  });
  lines.sort(function (a, b) { return a.middle - b.middle; });
  const shown = lines.map(function (line) {
    const quoted = line.words.filter(function (word) { return word.quoted; });
    const expected = line.words.filter(function (word) { return !word.quoted && word.at < start; })
      .concat(fromTheRight ? quoted.slice().reverse() : quoted)
      .concat(line.words.filter(function (word) { return !word.quoted && word.at >= end; }));
    const drawn = line.words.slice().sort(function (a, b) { return a.left - b.left; });
    if (drawn.map(function (word) { return word.word; }).join(' ') !== expected.map(function (word) { return word.word; }).join(' ')) {
      ok = false;
    }
    return drawn.map(function (word) { return word.quoted ? '[' + word.word + ']' : word.word; }).join(' ');
  });
  const read = mine.slice().sort(function (a, b) { return fromTheRight ? b.left - a.left : a.left - b.left; })
    .map(function (word) { return word.word; }).join(' ');
  return { ok: ok, read: read, lines: shown };
}

module.exports = {
  PUBLIC_DIR: PUBLIC_DIR,
  INSTALL_HINT: INSTALL_HINT,
  VIEWPORTS: VIEWPORTS,
  loadPlaywright: loadPlaywright,
  startServer: startServer,
  hostingCacheControl: hostingCacheControl,
  openSession: openSession,
  pageUrl: pageUrl,
  signIn: signIn,
  formReady: formReady,
  topCardName: topCardName,
  pressDeckKey: pressDeckKey,
  closeBurst: closeBurst,
  clickModalAction: clickModalAction,
  pressRun: pressRun,
  waitOutRun: waitOutRun,
  drawnAsWritten: drawnAsWritten,
  quotedAsWritten: quotedAsWritten
};
