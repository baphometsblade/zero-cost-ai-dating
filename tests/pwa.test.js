/* ==========================================================================
   Zero Cost AI Dating — PWA subpath checks
   The same public/ directory is served from two very different places: the
   root of a Firebase Hosting site ('/') and a GitHub Pages *project* site
   ('/zero-cost-ai-dating/'). Nothing in the manifest or the service worker
   may assume root hosting, or the Pages demo installs under the wrong
   identity and offline navigation computes page names that were never
   cached. These checks pin the manifest to relative URLs and keep
   root-anchored path literals out of sw.js, so the assumption cannot creep
   back in a later edit. The CORE precache list is deliberately NOT checked
   here — check (f) in static.test.js already owns that both ways.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MANIFEST_PATH = path.join(PUBLIC_DIR, 'manifest.webmanifest');
const SW_PATH = path.join(PUBLIC_DIR, 'sw.js');

// URLs that must not be treated as local files (same test as static.test.js).
const EXTERNAL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;

/* ------------------------------------------------------------------------
   Tiny helpers — string and regex work only, no dependencies
   ------------------------------------------------------------------------ */

/**
 * Blank out block and whole-line comments in JS source while preserving every
 * character offset and newline, so line numbers reported from the blanked
 * text still match the real file. Comments are free to *talk about* absolute
 * paths — only code must not contain them.
 * @param {string} js source text
 * @returns {string} source with comment contents replaced by spaces
 */
function blankJsComments(js) {
  return js
    .replace(/\/\*[\s\S]*?\*\//g, function (block) {
      return block.replace(/[^\n]/g, ' ');
    })
    .replace(/^\s*\/\/[^\n]*/gm, function (line) {
      return line.replace(/[^\n]/g, ' ');
    });
}

/**
 * 1-based line number of a character offset in a string.
 * @param {string} text the text the offset points into
 * @param {number} index character offset
 * @returns {number} line number, counting from 1
 */
function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Format a list of problems into a message a human can act on directly.
 * @param {string} headline what went wrong, in one line
 * @param {string[]} problems one entry per offending location
 * @returns {string} the assertion message
 */
function report(headline, problems) {
  return headline + '\n  - ' + problems.join('\n  - ') + '\n';
}

/* ------------------------------------------------------------------------
   The manifest: every URL relative, no origin-absolute identity
   ------------------------------------------------------------------------ */

test('the manifest keeps its identity and URLs subpath-relative', function () {
  assert.ok(fs.existsSync(MANIFEST_PATH), 'public/manifest.webmanifest is missing');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

  // No "id": any value resolves against the *origin*, so even a relative id
  // would collide between projects sharing github.io. Absent, it defaults to
  // the resolved start_url — manifest-relative, correct on both hosts.
  assert.ok(!Object.prototype.hasOwnProperty.call(manifest, 'id'),
    'the manifest must not declare "id" — it resolves against the origin, ' +
    'so it cannot be made subpath-safe; omit it and start_url takes over');

  // "./" resolves against the manifest URL to whichever directory serves it.
  assert.equal(manifest.scope, './',
    'manifest "scope" must be "./" so the app scope follows the hosting path');

  // start_url must stay relative for the same reason: a leading slash (or a
  // full URL) would pin the installed app to root hosting.
  assert.equal(typeof manifest.start_url, 'string', 'manifest "start_url" must be a string');
  assert.notEqual(manifest.start_url.charAt(0), '/',
    'manifest "start_url" must not start with "/" — that assumes root hosting');
  assert.ok(!EXTERNAL_RE.test(manifest.start_url),
    'manifest "start_url" must be a relative path, not an absolute URL');
});

test('every manifest icon resolves to a file in public/', function () {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0,
    'the manifest must declare at least one icon');

  const problems = [];
  manifest.icons.forEach(function (icon, i) {
    const src = (icon && icon.src) || '';
    if (!src || src.charAt(0) === '/' || EXTERNAL_RE.test(src)) {
      problems.push('icons[' + i + '].src "' + src + '" is not a relative path');
    } else if (!fs.existsSync(path.join(PUBLIC_DIR, src))) {
      problems.push('icons[' + i + '].src "' + src + '" does not exist in public/');
    }
  });

  assert.equal(problems.length, 0, report('Manifest icon problems:', problems));
});

/* ------------------------------------------------------------------------
   The manifest's icons, read as images

   The manifest used to list favicon.svg twice, once as "maskable". Chrome's
   install criteria name a 192px and a 512px icon, not every launcher draws an
   SVG, and a maskable icon is one a launcher may cut to any shape that keeps
   its central circle, 80% of the width across: the favicon's rounded,
   see-through corners are exactly what such a cut must never find. So the
   icons are read here as the pixels they are, with zlib and nothing else.
   ------------------------------------------------------------------------ */

const zlib = require('node:zlib');

/**
 * Decode a PNG — 8-bit, non-interlaced, RGB or RGBA, which is all
 * scripts/build-og-image.js writes — into RGBA pixels.
 * @param {string} file absolute path
 * @returns {{width:number, height:number, colorType:number, rgba:Buffer}} the image
 */
function readPng(file) {
  const png = fs.readFileSync(file);
  assert.ok(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    path.relative(ROOT, file) + ' is not a PNG');
  let header = null;
  const idat = [];
  for (let offset = 8; offset + 8 <= png.length; offset += 12 + png.readUInt32BE(offset)) {
    const type = png.toString('latin1', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + png.readUInt32BE(offset));
    if (type === 'IHDR') header = data;
    if (type === 'IDAT') idat.push(data);
  }
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const colorType = header[9];
  assert.ok(header[8] === 8 && (colorType === 2 || colorType === 6) && header[12] === 0,
    path.relative(ROOT, file) + ' is not an 8-bit, non-interlaced RGB or RGBA PNG; rebuild it with scripts/build-og-image.js');
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const at = y * stride + x;
      const a = x >= bpp ? rows[at - bpp] : 0;
      const b = y > 0 ? rows[at - stride] : 0;
      const c = x >= bpp && y > 0 ? rows[at - stride - bpp] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a
        : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      const predicted = [0, a, b, (a + b) >> 1, paeth][filter];
      rows[at] = (raw[y * (stride + 1) + 1 + x] + predicted) & 0xff;
    }
  }
  const rgba = Buffer.alloc(width * height * 4, 255);
  for (let i = 0, j = 0; i < rows.length; i += bpp, j += 4) rows.copy(rgba, j, i, i + bpp);
  return { width: width, height: height, colorType: colorType, rgba: rgba };
}

/** The purposes an icon entry declares; the spec's default is "any". */
function purposes(icon) {
  return String(icon.purpose || 'any').trim().split(/\s+/);
}

test('the manifest offers PNG icons at 192 and 512, and a maskable PNG, each the size it declares', function () {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const problems = [];
  const offered = [];
  manifest.icons.forEach(function (icon, i) {
    const file = path.join(PUBLIC_DIR, icon.src || '');
    if (!icon.src || !fs.existsSync(file)) return; // the test above names it
    if (/\.png$/i.test(icon.src) !== (icon.type === 'image/png')) {
      problems.push('icons[' + i + '] ' + icon.src + ' says type "' + icon.type + '"');
    }
    if (icon.type !== 'image/png') {
      // An SVG scales, but it is drawn with whatever corners it has: the
      // favicon's are rounded and see-through, which no mask accounts for.
      if (purposes(icon).indexOf('maskable') !== -1) problems.push('icons[' + i + '] ' + icon.src + ' is maskable but not a PNG');
      return;
    }
    const png = readPng(file);
    const size = png.width + 'x' + png.height;
    if (icon.sizes !== size) problems.push('icons[' + i + '] ' + icon.src + ' declares sizes "' + icon.sizes + '" but is ' + size);
    purposes(icon).forEach(function (purpose) { offered.push(purpose + ' ' + size); });
  });
  ['any 192x192', 'any 512x512', 'maskable 512x512'].forEach(function (wanted) {
    if (offered.indexOf(wanted) === -1) problems.push('no PNG icon for "' + wanted + '"; the manifest offers ' + JSON.stringify(offered));
  });
  assert.equal(problems.length, 0, report('Manifest icon problems:', problems));
});

test('every maskable icon fills its square and keeps the mark inside the central safe zone', function () {
  // A launcher may cut a maskable icon to any shape that contains the circle
  // centred on it with a radius of 40% of its width. So every pixel must be
  // opaque — the cut can reach the corners — and the mark, the white heart,
  // must stay inside that circle. "White" here is the mark's own colour, far
  // from the brand gradient behind it, whose lightest stop (#ff6b8a) has
  // green 0x6b: a pixel with green and blue both over 0xc0 is the mark.
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const maskable = manifest.icons.filter(function (icon) {
    return purposes(icon).indexOf('maskable') !== -1 && icon.type === 'image/png';
  });
  assert.ok(maskable.length > 0, 'the manifest has no maskable PNG to check');
  const problems = [];
  maskable.forEach(function (icon) {
    const png = readPng(path.join(PUBLIC_DIR, icon.src));
    const radius = 0.4 * png.width;
    let seeThrough = 0;
    let outside = 0;
    let mark = 0;
    for (let y = 0; y < png.height; y += 1) {
      for (let x = 0; x < png.width; x += 1) {
        const at = (y * png.width + x) * 4;
        if (png.rgba[at + 3] !== 255) seeThrough += 1;
        if (png.rgba[at + 1] <= 0xc0 || png.rgba[at + 2] <= 0xc0) continue;
        mark += 1;
        if (Math.hypot(x + 0.5 - png.width / 2, y + 0.5 - png.height / 2) > radius) outside += 1;
      }
    }
    if (seeThrough) problems.push(icon.src + ' has ' + seeThrough + ' pixels that are not fully opaque');
    if (outside) problems.push(icon.src + ' draws ' + outside + ' pixels of the mark outside the safe circle');
    // A mark this check stopped finding would pass by checking nothing.
    if (mark < png.width * png.height * 0.05) problems.push(icon.src + ' shows almost no mark (' + mark + ' pixels)');
  });
  assert.equal(problems.length, 0, report('Maskable icon problems:', problems));
});

/* ------------------------------------------------------------------------
   The service worker: all paths flow through BASE, never a hard-coded root
   ------------------------------------------------------------------------ */

test('sw.js derives BASE and hard-codes no root-anchored path literals', function () {
  assert.ok(fs.existsSync(SW_PATH), 'public/sw.js is missing');
  const sw = fs.readFileSync(SW_PATH, 'utf8');

  // The one sanctioned way to learn where the worker lives. Everything else
  // must be expressed relative to it.
  assert.ok(sw.indexOf("const BASE = new URL('./', self.location).pathname;") !== -1,
    "sw.js must derive its base once via new URL('./', self.location).pathname");

  // Cheap guard: a string literal opening with '/' is a same-origin path that
  // only works at root hosting — exactly the assumption this round removed.
  // Comments are blanked first, so prose may still say '/zero-cost-ai-dating/'.
  const code = blankJsComments(sw);
  const problems = [];
  const re = /['"]\//g;
  let m;
  while ((m = re.exec(code)) !== null) {
    problems.push('public/sw.js:' + lineAt(code, m.index) +
      ' has a string literal starting with "/" — route it through BASE instead');
  }

  assert.equal(problems.length, 0, report('Root-hosting assumptions in sw.js:', problems));
});

/* ------------------------------------------------------------------------
   The worker itself, run rather than read

   Everything above inspects sw.js as text. These run it: the shipped file is
   evaluated in a `vm` context with a stand-in `caches` and `fetch`, and its own
   install, activate and fetch handlers are fired. Three defects lived in this
   file at once and none of them was visible to a string check:

     - on Firebase Hosting every precached page arrived REDIRECTED (cleanUrls
       answers `x.html` with a 301), and a browser turns a redirected response
       handed to a navigation into a network error — so offline navigation
       failed on every page of the production host;
     - `activate` deleted every cache on the origin, and GitHub Pages puts every
       project site a user publishes on one origin;
     - the runtime write's promise was dropped, so a failed `cache.put` escaped
       its `.catch` as an unhandled rejection.
   ------------------------------------------------------------------------ */

const vm = require('node:vm');

/** A fetched response as the worker sees it, redirected or not. */
function fakeResponse(body, opts) {
  const o = opts || {};
  const res = {
    ok: o.ok === undefined ? true : o.ok,
    status: o.status || 200,
    statusText: o.statusText || 'OK',
    redirected: !!o.redirected,
    headers: new Headers(Object.assign({ 'content-type': 'text/html; charset=utf-8' }, o.headers || {})),
    blob: function () { return Promise.resolve(new Blob([body])); },
    text: function () { return Promise.resolve(body); }
  };
  res.clone = function () { return fakeResponse(body, o); };
  return res;
}

/**
 * Evaluate the shipped sw.js against stand-ins, and hand back what it did.
 * @param {Object} opts `fetch(path, init, request)` to answer requests, given
 *   the init the worker passed (null for none) and the request as it was
 *   handed over; `putFails` to make every cache write reject; `existing`
 *   cache names already on the origin, and `seed` caches with what they hold
 *   (name -> [[url, body]]); `clients` the tabs open on the origin ([{url}]);
 *   `scope` the directory the worker is served from, '/' unless given
 * @returns {Object} the caches it left, the names it deleted, and `fire(type, event)`
 */
function runWorker(opts) {
  const o = opts || {};
  const listeners = {};
  const stores = new Map();
  (o.existing || []).forEach(function (name) { stores.set(name, new Map()); });
  // Caches an earlier worker left, with what they hold: name -> [[url, body]].
  Object.keys(o.seed || {}).forEach(function (name) {
    stores.set(name, new Map(o.seed[name].map(function (pair) { return [pair[0], fakeResponse(pair[1])]; })));
  });
  const deleted = [];
  const fetched = [];
  const origin = 'https://example.test';
  const location = new URL(origin + (o.scope || '/') + 'sw.js');
  // A relative cache key resolves against the worker's own URL, as it does in
  // a browser: under a project subpath 'matches.html' is that subpath's page.
  function keyOf(req) {
    return new URL(typeof req === 'string' ? req : req.url, location).href;
  }
  const caches = {
    open: function (name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return Promise.resolve({
        // As Cache.put does, an entry written again goes to the end.
        put: function (req, res) {
          if (o.putFails) return Promise.reject(new Error('QuotaExceededError'));
          store.delete(keyOf(req));
          store.set(keyOf(req), res);
          return Promise.resolve();
        },
        match: function (req) { return Promise.resolve(store.get(keyOf(req))); },
        keys: function () { return Promise.resolve(Array.from(store.keys()).map(function (url) { return { url: url }; })); },
        delete: function (req) { return Promise.resolve(store.delete(keyOf(req))); }
      });
    },
    keys: function () { return Promise.resolve(Array.from(stores.keys())); },
    delete: function (name) { deleted.push(name); return Promise.resolve(stores.delete(name)); },
    match: function (req, options) {
      const key = keyOf(req);
      const bare = function (url) { const u = new URL(url); u.search = ''; return u.href; };
      for (const store of stores.values()) {
        if (store.has(key)) return Promise.resolve(store.get(key));
        if (options && options.ignoreSearch) {
          for (const [url, res] of store) if (bare(url) === bare(key)) return Promise.resolve(res);
        }
      }
      return Promise.resolve(undefined);
    }
  };
  const self = {
    location: location,
    addEventListener: function (type, fn) { listeners[type] = fn; },
    skipWaiting: function () { return Promise.resolve(); },
    // The tabs open on this origin, which `clients` stand for: [{url}].
    clients: {
      claim: function () { return Promise.resolve(); },
      matchAll: function () { return Promise.resolve(o.clients || []); }
    }
  };
  const context = vm.createContext({
    self: self, caches: caches, Response: Response, URL: URL, Blob: Blob, Headers: Headers,
    fetch: function (req, init) {
      const url = typeof req === 'string' ? req : req.url;
      fetched.push({ url: url, init: init || null });
      return Promise.resolve(o.fetch(url, init || null, req));
    }
  });
  vm.runInContext(fs.readFileSync(SW_PATH, 'utf8'), context, { filename: SW_PATH });
  return {
    stores: stores,
    deleted: deleted,
    fetched: fetched,
    cacheName: vm.runInContext('CACHE', context),
    core: vm.runInContext('CORE', context),
    demo: vm.runInContext('typeof DEMO === "undefined" ? [] : DEMO', context),
    fire: function (type, extra) {
      let pending = null;
      const event = Object.assign({
        waitUntil: function (p) { pending = p; },
        respondWith: function (p) { pending = p; }
      }, extra || {});
      listeners[type](event);
      return pending;
    }
  };
}

test('install stores every page WITHOUT its redirect, so a navigation may be served it', async function () {
  // What Firebase Hosting hands back for `dashboard.html`: the page, but as the
  // answer to a 301 — and compressed, with the length of the compressed bytes.
  const worker = runWorker({
    fetch: function (url) {
      return fakeResponse('<!doctype html>' + url, {
        redirected: true,
        headers: { 'content-encoding': 'gzip', 'content-length': '7' }
      });
    }
  });
  await worker.fire('install');

  const shell = worker.stores.get(worker.cacheName);
  assert.ok(shell, 'install opened no cache named ' + worker.cacheName);
  const pages = worker.core.filter(function (file) { return /\.html$/.test(file); });
  assert.ok(pages.length >= 7, 'expected the precache list to name the pages, found ' + pages.length);
  for (const file of pages) {
    const stored = shell.get('https://example.test/' + file);
    assert.ok(stored, file + ' was not precached');
    assert.equal(stored.redirected, false, file + ' was stored as a redirected response');
    assert.equal(stored.status, 200, file + ' lost its status');
    assert.equal(await stored.text(), '<!doctype html>' + file, file + ' lost its body');
    // The body is decoded bytes now; headers describing the wire must not travel
    // with it (found in review, and measured: gzip and 2892 over 9,119 bytes).
    assert.equal(stored.headers.get('content-encoding'), null, file + ' still claims to be gzipped');
    assert.equal(stored.headers.get('content-length'), null, file + ' still claims the compressed length');
    assert.equal(stored.headers.get('content-type'), 'text/html; charset=utf-8', file + ' lost its content type');
  }
});

test('install asks the server for the shell, not the browser\'s HTTP cache', async function () {
  // A new worker installs because a deploy changed it, so what it stores as the
  // offline copy has to be that deploy. A plain fetch is answered from the HTTP
  // cache when it can be, and GitHub Pages caches every file for ten minutes:
  // a page or script the browser kept from before the deploy would be stored as
  // this deploy's shell, beside files that are not.
  const worker = runWorker({ fetch: function (url) { return fakeResponse('ok ' + url); } });
  await worker.fire('install');
  assert.equal(worker.fetched.length, worker.core.length, 'install fetched ' + worker.fetched.length +
    ' times for ' + worker.core.length + ' shell assets');
  const cached = worker.fetched.filter(function (call) { return !call.init || call.init.cache !== 'no-cache'; });
  assert.deepEqual(cached.map(function (call) { return call.url; }), [],
    'fetched without `cache: \'no-cache\'`, so the browser may answer from its HTTP cache');
});

test('an install that fails leaves the cache it found exactly as it was', async function () {
  // A worker installs into the cache its predecessor is still serving offline
  // from whenever sw.js changes without a version bump. Writing each asset as
  // it arrived meant that one asset failing rejected the install — the old
  // worker stays — after the others had already overwritten its copies, and
  // the shell it went on serving offline was half this deploy, half the last.
  const worker = runWorker({
    fetch: function (url) {
      return /chat\.html$/.test(url) ? fakeResponse('gone', { ok: false, status: 404 }) : fakeResponse('new ' + url);
    }
  });
  const before = new Map([['https://example.test/index.html', fakeResponse('old index.html')]]);
  worker.stores.set(worker.cacheName, new Map(before));
  await assert.rejects(worker.fire('install'), /chat\.html answered 404/);
  // The assets that did arrive settle after the rejection; let them.
  for (let i = 0; i < 10; i += 1) await new Promise(function (resolve) { setImmediate(resolve); });
  const after = worker.stores.get(worker.cacheName);
  assert.deepEqual(Array.from(after.keys()), Array.from(before.keys()), 'a failed install wrote into the cache it found');
  assert.equal(await after.get('https://example.test/index.html').text(), 'old index.html',
    'a failed install overwrote the copy the old worker serves offline');
});

test('install reads each asset as it arrives, so six connections are enough', async function () {
  // A browser opens six HTTP/1.1 connections to a host, and a response holds
  // its connection until its body is read. Gathering the shell by holding every
  // response unread until the last one arrived left the seventh fetch waiting
  // for a connection that never freed: in Chromium the new worker sat in
  // `installing` for good. Modelled here: six responses at a time may be
  // unread, and the next fetch waits for one of them to be.
  const CONNECTIONS = 6;
  let unread = 0;
  const queued = [];
  const worker = runWorker({
    fetch: function (url) {
      function answer() {
        unread += 1;
        const res = fakeResponse('ok ' + url);
        const read = res.blob;
        let freed = false;
        res.blob = function () {
          if (!freed) {
            freed = true;
            unread -= 1;
            const next = queued.shift();
            if (next) next();
          }
          return read();
        };
        return res;
      }
      if (unread < CONNECTIONS) return answer();
      return new Promise(function (resolve) { queued.push(function () { resolve(answer()); }); });
    }
  });
  const outcome = await Promise.race([
    worker.fire('install').then(function () { return 'installed'; }),
    new Promise(function (resolve) { setTimeout(function () { resolve('stalled'); }, 1000); })
  ]);
  assert.equal(outcome, 'installed', 'install stalled with ' + queued.length + ' of ' + worker.core.length +
    ' fetches waiting on a connection held by an unread response');
});

test('install still fails as a whole when any shell asset is not a success', async function () {
  // The rule cache.addAll applied, kept on purpose: a half-precached shell must
  // not activate and then delete the old, working one.
  const worker = runWorker({
    fetch: function (url) {
      return /chat\.html$/.test(url) ? fakeResponse('gone', { ok: false, status: 404 }) : fakeResponse('ok');
    }
  });
  await assert.rejects(worker.fire('install'), /chat\.html answered 404/);
});

test('activate retires only this deployment\'s older shells, never another project\'s or another copy\'s', async function () {
  // This worker is served from the origin's root, so its BASE is '/'. A second
  // copy of this same app on the same origin — a fork published beside the
  // original on one github.io — has its own BASE and must keep its shell.
  const worker = runWorker({
    fetch: function () { return fakeResponse('ok'); },
    existing: [
      'zc-static-v1', 'zc-static-v3',          // unscoped names from before: retired
      'zc-static:/:v3',                         // this deployment, older: retired
      'zc-static:/a-fork/:v3',                  // the same app, another deployment: kept
      'another-project-offline', 'workbox-precache-v2'
    ]
  });
  await worker.fire('install');
  await worker.fire('activate');

  assert.ok(/^zc-static:\/:v7-[0-9a-f]{12}$/.test(worker.cacheName), 'the cache name is not scoped to BASE: ' + worker.cacheName);
  assert.deepEqual(worker.deleted.slice().sort(), ['zc-static-v1', 'zc-static-v3', 'zc-static:/:v3'],
    'activate deleted ' + JSON.stringify(worker.deleted));
  assert.ok(worker.stores.has('zc-static:/a-fork/:v3'), 'another deployment of this app lost its shell');
  assert.ok(worker.stores.has('another-project-offline'), 'a sibling project\'s cache was deleted');
  assert.ok(worker.stores.has('workbox-precache-v2'), 'a sibling project\'s cache was deleted');
  assert.ok(worker.stores.has(worker.cacheName), 'the current shell was deleted');
});

test('a failed runtime cache write is caught, not left as an unhandled rejection', async function () {
  const unhandled = [];
  function onUnhandled(reason) { unhandled.push(reason); }
  process.on('unhandledRejection', onUnhandled);
  try {
    const worker = runWorker({ fetch: function () { return fakeResponse('live'); }, putFails: true });
    const answered = await worker.fire('fetch', {
      request: { method: 'GET', url: 'https://example.test/matches', mode: 'navigate' }
    });
    assert.equal(await answered.text(), 'live', 'the live response must still be served');
    // Unhandled rejections are reported after the microtask queue drains.
    await new Promise(function (resolve) { setTimeout(resolve, 20); });
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
  assert.deepEqual(unhandled.map(String), [], 'a cache write failure escaped');
});

test('the server\'s answers are never kept or answered from the cache', async function () {
  // They are one person's, for this moment: a cached one could show somebody
  // else's photo on a shared computer, or a plan that has ended.
  for (const scope of ['/', '/zero-cost-ai-dating/']) {
    let asked = 0;
    const worker = runWorker({ scope: scope, fetch: function () { asked += 1; return fakeResponse('answer'); } });
    const visit = function (path) {
      return worker.fire('fetch', { request: { method: 'GET', url: 'https://example.test' + scope + path, mode: 'cors' } });
    };
    assert.equal(await visit('api/photos'), null);
    assert.equal(await visit('api/photo?c=maya-okonkwo'), null);
    assert.equal(asked, 0, 'left to the browser');
    await visit('js/api.js');
    assert.equal(asked, 1, 'a file that only sounds like it still goes through the worker');
  }
});

test('offline, a page is the copy its last visit stored, whatever URL it was visited at', async function () {
  // Firebase Hosting answers every page at its clean URL, so a visit to the
  // matches page is a navigation to `/matches`, and the landing page is '/'.
  // Offline the worker looks a page up by its file name. Stored under the URL
  // it was answered at, the visit was a copy nothing read: offline served the
  // page the worker installed with, while the same visit had refreshed the
  // page's scripts — so after any deploy that left sw.js alone, the offline
  // page was one deploy and its scripts the next. A query string did the same
  // on either host. GitHub Pages serves the file name itself, and must still.
  //
  // Each page is asked for offline twice: before the visit it must be the
  // install's copy, not the 404 page — which pins the name a visit is stored
  // under to the name the install stored it under, since one function now
  // makes both the write and the lookup, and a wrong name in it would agree
  // with itself.
  const visits = [
    { scope: '/', path: 'plans', page: 'plans.html' },
    { scope: '/', path: '', page: 'index.html' },
    { scope: '/', path: 'chat?with=maya-okonkwo', page: 'chat.html' },
    { scope: '/zero-cost-ai-dating/', path: 'plans.html', page: 'plans.html' },
    { scope: '/zero-cost-ai-dating/', path: '', page: 'index.html' },
    { scope: '/zero-cost-ai-dating/', path: 'chat.html?with=maya-okonkwo', page: 'chat.html' }
  ];
  const problems = [];
  for (const visit of visits) {
    let deploy = 1;
    let online = true;
    const request = { method: 'GET', url: 'https://example.test' + visit.scope + visit.path, mode: 'navigate' };
    const worker = runWorker({
      scope: visit.scope,
      // The install asks for each file by its CORE name; the visit by its URL.
      fetch: function (url) {
        if (!online) return Promise.reject(new TypeError('Failed to fetch'));
        return fakeResponse('deploy ' + deploy + ' ' + (url === request.url ? visit.page : url));
      }
    });
    const offline = async function () {
      online = false;
      const answered = await worker.fire('fetch', { request: request });
      online = true;
      // A clone, because the stand-in cache hands back the response it holds,
      // where a browser's hands back a new one each time: read in place, the
      // installed copy could not be read a second time.
      return answered ? answered.clone().text() : 'nothing';
    };
    await worker.fire('install');
    const installed = await offline();
    if (installed !== 'deploy 1 ' + visit.page) {
      problems.push(request.url + ' served "' + installed + '" offline before any visit, not the installed ' +
        visit.page);
    }
    deploy = 2;
    await worker.fire('fetch', { request: request });
    // The worker answers before it writes; every step of the write is a
    // settled promise here, so it has landed once the microtasks drain.
    await new Promise(function (resolve) { setImmediate(resolve); });
    const visited = await offline();
    if (visited !== 'deploy 2 ' + visit.page) {
      problems.push(request.url + ' served "' + visited + '" offline after a visit to deploy 2');
    }
  }
  assert.equal(problems.length, 0, report('Offline, a page is not the copy its last visit stored:', problems));
});

test('a visit stores what it fetched the way the install does: no redirect, no headers that describe the wire', async function () {
  // The install stores every asset rebuilt from its decoded bytes, so nothing
  // it serves offline says `content-encoding: gzip` over plain text. A visit
  // writes over those copies, and on Firebase Hosting nothing it fetches is
  // redirected but a `.html` name: so the visit wrote the page and every
  // script and stylesheet back exactly as they came off the wire. Measured
  // in Chromium against a server that compresses the way Hosting does: after
  // one online visit the matches page an offline navigation is served said
  // "gzip, 3238 bytes" over 10,014, and matches.js "gzip, 24842" over 83,947.
  const HTML = 'text/html; charset=utf-8';
  const visits = [
    { why: 'a page at its clean URL, as Hosting answers it', url: 'plans', mode: 'navigate', key: 'plans.html', type: HTML },
    { why: 'a script', url: 'js/matches.js', mode: 'no-cors', key: 'js/matches.js', type: 'text/javascript; charset=utf-8' },
    { why: 'a page asked for by its file name, which Hosting redirects', url: 'settings.html', mode: 'cors',
      key: 'settings.html', type: HTML, redirected: true }
  ];
  const problems = [];
  for (const visit of visits) {
    const url = 'https://example.test/' + visit.url;
    const worker = runWorker({
      fetch: function (asked) {
        return fakeResponse('decoded ' + asked, {
          redirected: !!visit.redirected,
          headers: { 'content-type': visit.type, 'content-encoding': 'gzip', 'content-length': '7' }
        });
      }
    });
    await worker.fire('fetch', { request: { method: 'GET', url: url, mode: visit.mode } });
    // The write lands after the answer; every step of it is a settled promise
    // here, so it has landed once the microtasks drain.
    await new Promise(function (resolve) { setImmediate(resolve); });
    const shell = worker.stores.get(worker.cacheName);
    const stored = shell && shell.get('https://example.test/' + visit.key);
    if (!stored) {
      problems.push(visit.why + ': nothing stored under ' + visit.key);
      continue;
    }
    const said = [];
    if (stored.redirected) said.push('redirected');
    if (stored.headers.get('content-encoding') !== null) said.push('content-encoding: ' + stored.headers.get('content-encoding'));
    if (stored.headers.get('content-length') !== null) said.push('content-length: ' + stored.headers.get('content-length'));
    if (stored.headers.get('content-type') !== visit.type) said.push('lost its content type');
    if (await stored.clone().text() !== 'decoded ' + url) said.push('lost its body');
    if (said.length) problems.push(visit.why + ' (' + visit.key + ') was stored ' + said.join(', '));
  }
  assert.equal(problems.length, 0, report('A visit stored a copy the install would not have:', problems));
});

test('Back and Forward ask the server for a page, a script or a stylesheet, not the HTTP cache', async function () {
  // Chrome asks for a page loaded by Back or Forward with `cache: 'force-cache'`,
  // and for each script and stylesheet that page loads the same way: take what
  // the HTTP cache kept and ask the server nothing. Passed on as they came,
  // Back after a deploy ran the deck's page and its script from before the
  // deploy with a shared script from after it, the server up and this worker
  // in control (measured in Chromium; the fetch handler has the run). Those
  // three are asked `no-cache` now, as Hosting's and Vercel's `no-cache` header
  // has any other load ask for them. An image keeps the year its headers give
  // it, and every load that is not Back or Forward is passed on as it came.
  const loads = [
    { why: 'a page loaded by Back', url: 'plans', mode: 'navigate', destination: 'document', cache: 'force-cache', want: 'no-cache' },
    { why: 'a script it loads', url: 'js/dashboard.js', mode: 'no-cors', destination: 'script', cache: 'force-cache', want: 'no-cache' },
    { why: 'a stylesheet it loads', url: 'css/style.css', mode: 'no-cors', destination: 'style', cache: 'force-cache', want: 'no-cache' },
    { why: 'an image it loads', url: 'img/people/maya-okonkwo-card.svg', mode: 'no-cors', destination: 'image', cache: 'force-cache', want: null },
    { why: 'a page loaded by a link', url: 'plans', mode: 'navigate', destination: 'document', cache: 'default', want: null },
    { why: 'a script that page loads', url: 'js/dashboard.js', mode: 'no-cors', destination: 'script', cache: 'default', want: null },
    { why: 'a page loaded by Reload', url: 'plans', mode: 'navigate', destination: 'document', cache: 'no-cache', want: null }
  ];
  const problems = [];
  for (const load of loads) {
    const worker = runWorker({ fetch: function (url) { return fakeResponse('live ' + url); } });
    const request = { method: 'GET', url: 'https://example.test/' + load.url, mode: load.mode, destination: load.destination, cache: load.cache };
    await worker.fire('fetch', { request: request });
    const sent = worker.fetched.map(function (call) { return call.init && call.init.cache ? call.init.cache : null; });
    if (sent.length !== 1 || sent[0] !== load.want) {
      problems.push(load.why + ' (' + load.cache + ', ' + load.url + ') was fetched ' +
        (sent.length === 1 ? (sent[0] ? 'as ' + sent[0] : 'as it came') : sent.length + ' times') +
        ', not ' + (load.want ? 'as ' + load.want : 'as it came'));
    }
  }
  assert.equal(problems.length, 0, report('Back and Forward are not asked of the server as other loads are:', problems));
});

test('a script or stylesheet is handed to the page `no-store`, online and offline, and a page is not', async function () {
  // The browser keeps the scripts and stylesheets a page ran in memory, and a
  // page loaded by Back takes each one from there, `no-cache` or not, without
  // a request this worker sees: with the page alone asked of the server, Back
  // after a deploy ran the new deck page with the deck's script from before
  // it. A copy marked `no-store` is not reused that way. The mark is on the
  // page's copy alone, since the worker's own copy is what it serves offline
  // and keeps the server's header; and never on a page, which is asked of the
  // worker on every Back already, and which Chrome may keep out of the
  // back-forward cache.
  let online = true;
  const worker = runWorker({
    fetch: function (url) {
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      return fakeResponse('deploy 2 ' + url, { headers: { 'content-type': 'text/plain', 'cache-control': 'no-cache' } });
    }
  });
  await worker.fire('install');
  const problems = [];
  const expect = async function (why, url, destination, mark) {
    const answered = await worker.fire('fetch', {
      request: {
        method: 'GET', url: 'https://example.test/' + url, cache: 'default',
        mode: destination === 'document' ? 'navigate' : 'no-cors', destination: destination
      }
    });
    if (!answered) {
      problems.push(why + ': nothing was answered');
      return;
    }
    const said = answered.headers.get('cache-control');
    if (said !== mark) problems.push(why + ' was handed over `cache-control: ' + said + '`, not `' + mark + '`');
    const body = await answered.text();
    if (body !== 'deploy 2 https://example.test/' + url) problems.push(why + ' lost its body: ' + JSON.stringify(body));
  };
  await expect('a script, online', 'js/utils.js', 'script', 'no-store');
  await expect('a stylesheet, online', 'css/style.css', 'style', 'no-store');
  await expect('a page, online', 'dashboard', 'document', 'no-cache');
  await expect('an image, online', 'favicon.svg', 'image', 'no-cache');
  // The writes land after the answers; every step of them is a settled
  // promise here, so they have landed once the microtasks drain.
  await new Promise(function (resolve) { setImmediate(resolve); });
  const shell = worker.stores.get(worker.cacheName);
  ['js/utils.js', 'css/style.css', 'dashboard.html'].forEach(function (key) {
    const stored = shell.get('https://example.test/' + key);
    const said = stored ? stored.headers.get('cache-control') : 'nothing stored';
    if (said !== 'no-cache') problems.push('the worker\'s own copy of ' + key + ' said `' + said + '`, not the server\'s `no-cache`');
  });
  // Offline the answer is the copy the online visit stored, and it is marked as well.
  online = false;
  await expect('a script, offline', 'js/utils.js', 'script', 'no-store');
  await expect('a stylesheet, offline', 'css/style.css', 'style', 'no-store');
  assert.equal(problems.length, 0, report('A page\'s copy is not marked as it should be:', problems));
});

test('offline, Back and Forward take what the browser kept when this worker has no copy, before the offline page', async function () {
  // Asked of the server `no-cache`, a page loaded by Back offline no longer
  // reached the HTTP cache that the `force-cache` it came with had asked while
  // it was passed on. So Back offline to a page this worker was never handed,
  // such as a companion's own page opened first from a shared link, showed the
  // 404 page while the browser still held the page (measured in Chromium; the
  // fetch handler has the run). The browser's copy is asked for after this
  // worker's own, which still answers first, and before the 404 page.
  const kept = new Map([
    ['https://example.test/companions/maya-okonkwo', 'kept page'],
    ['https://example.test/js/shell.js', 'kept script'],
    ['https://example.test/dashboard', 'kept dashboard']
  ]);
  let online = true;
  const worker = runWorker({
    fetch: function (url, init, request) {
      if (online) return fakeResponse('deploy 1 ' + url, { headers: { 'content-type': 'text/plain', 'cache-control': 'no-cache' } });
      // The HTTP cache: a `force-cache` fetch takes what it holds without the
      // network, and every other fetch needs the network, which is gone.
      const mode = init && init.cache ? init.cache : (request && request.cache) || 'default';
      if (mode === 'force-cache' && kept.has(url)) {
        return fakeResponse(kept.get(url), { headers: { 'content-type': 'text/plain', 'cache-control': 'no-cache' } });
      }
      return Promise.reject(new TypeError('Failed to fetch'));
    }
  });
  await worker.fire('install');
  // A script this worker has no copy of. CORE lists every script today, so
  // this stands for one it may not list: a script or a stylesheet falls back
  // the way a page does.
  worker.stores.get(worker.cacheName).delete('https://example.test/js/shell.js');
  online = false;
  const problems = [];
  const back = async function (why, url, destination, want, mark) {
    const answered = await worker.fire('fetch', {
      request: {
        method: 'GET', url: 'https://example.test/' + url, cache: 'force-cache',
        mode: destination === 'document' ? 'navigate' : 'no-cors', destination: destination
      }
    });
    if (!answered) {
      problems.push(why + ': nothing was answered, a network error');
      return;
    }
    // A clone, because the stand-in cache hands back the response it holds.
    const body = await answered.clone().text();
    const fits = want instanceof RegExp ? want.test(body) : body === want;
    if (!fits) problems.push(why + ' was answered "' + body.slice(0, 80) + '", not "' + want + '"');
    const said = answered.headers.get('cache-control');
    if (said !== mark) problems.push(why + ' was handed over `cache-control: ' + said + '`, not `' + mark + '`');
  };
  await back('Back to a page this worker was never handed', 'companions/maya-okonkwo', 'document', 'kept page', 'no-cache');
  await back('a script that page loads, which this worker has no copy of', 'js/shell.js', 'script', 'kept script', 'no-store');
  await back('Back to a page this worker has', 'plans', 'document', 'deploy 1 plans.html', 'no-cache');
  await back('Back to a page neither holds', 'companions/noor-rahimi', 'document', /<h1>You are offline<\/h1>/, 'no-store');
  assert.equal(problems.length, 0, report('Offline, Back does not take what the browser kept:', problems));
});

/* ------------------------------------------------------------------------
   What a deploy's worker keeps, and how much a first visit downloads
   ------------------------------------------------------------------------ */

const crypto = require('node:crypto');

/** The paths a list in sw.js names, read by their quotes as tests/static.test.js reads them. */
function swList(name) {
  const m = new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\];').exec(fs.readFileSync(SW_PATH, 'utf8'));
  return m ? (m[1].replace(/^\s*\/\/.*$/gm, '').match(/'[^']+'/g) || []).map(function (q) { return q.slice(1, -1); }) : [];
}

/** Let every settled step of a write the worker left running land. */
async function settle() {
  for (let i = 0; i < 20; i += 1) await new Promise(function (resolve) { setImmediate(resolve); });
}

test('sw.js carries a hash of every file it precaches, so a deploy that changes one installs a new worker', function () {
  // A browser installs a new worker only when the bytes of sw.js change. 38
  // commits changed precached files without touching it, and after each one a
  // returning visitor's offline copy stayed the one their worker installed
  // with. Worked out here on its own, not by scripts/build-sw.js, which writes it.
  const sw = fs.readFileSync(SW_PATH, 'utf8');
  const line = /^const PRECACHE_VERSION = '([0-9a-f]*)';$/m.exec(sw);
  assert.ok(line, 'public/sw.js has no "const PRECACHE_VERSION = \'…\';" line');
  const hash = crypto.createHash('sha256');
  const files = swList('CORE').concat(swList('DEMO'));
  assert.ok(files.length >= 60, 'found only ' + files.length + ' precached files');
  files.forEach(function (rel) {
    hash.update(rel + '\0');
    hash.update(fs.readFileSync(path.join(PUBLIC_DIR, rel)));
    hash.update('\0');
  });
  assert.equal(line[1], hash.digest('hex').slice(0, 12),
    'PRECACHE_VERSION in public/sw.js is out of date with the files it precaches. Run: node scripts/build-sw.js');
  // And it names the cache, so each deploy fills one of its own.
  const worker = runWorker({ fetch: function () { return fakeResponse('ok'); } });
  assert.ok(worker.cacheName.indexOf(line[1]) !== -1, 'the cache name ' + worker.cacheName + ' does not carry the version');
});

test('a first install downloads the companions\' site alone, under 250 KB compressed', async function () {
  // It downloaded 119 files, 688 KB compressed, for every visitor: a first
  // visit to the landing page made 120 worker requests, 2.6 to 5.5 times the
  // page itself, and 48 of the files, 378 KB, were the old matching demo's.
  // Brotli at its highest setting stands for what the host sends.
  const zlibBr = require('node:zlib');
  let total = 0;
  swList('CORE').forEach(function (rel) {
    const bytes = fs.readFileSync(path.join(PUBLIC_DIR, rel));
    total += /\.(?:png|woff2|jpg)$/.test(rel) ? bytes.length
      : zlibBr.brotliCompressSync(bytes, { params: { [zlibBr.constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
  });
  assert.ok(total < 250 * 1024, 'CORE is ' + (total / 1024).toFixed(1) + ' KB compressed, past the 250 KB budget');

  const worker = runWorker({ clients: [{ url: 'https://example.test/' }], fetch: function (url) { return fakeResponse('ok ' + url); } });
  await worker.fire('install');
  const demoAsked = worker.fetched.filter(function (call) { return worker.demo.indexOf(call.url) !== -1; });
  assert.deepEqual(demoAsked.map(function (call) { return call.url; }), [], 'a first visit to the landing page downloaded the demo');
});

test('opening a page of the demo keeps the whole demo, and the next deploy\'s install keeps it too', async function () {
  // The demo opened offline once its first visit had installed the worker,
  // every page of it, as its data is all on the device. It is no longer in
  // every visitor's install, so a visitor to it gets all of it once they open
  // a page of it, and keeps it through later deploys.
  let online = true;
  const worker = runWorker({
    fetch: function (url) {
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      return fakeResponse('deploy 1 ' + url);
    }
  });
  await worker.fire('install');
  await worker.fire('fetch', { request: { method: 'GET', url: 'https://example.test/swipe', mode: 'navigate' } });
  await settle();
  const shell = worker.stores.get(worker.cacheName);
  const missing = Array.from(worker.demo).filter(function (rel) { return !shell.has('https://example.test/' + rel); });
  assert.deepEqual(missing, [], 'opening the deck left these of the demo uncached: ' + missing.join(', '));
  online = false;
  const offline = await worker.fire('fetch', { request: { method: 'GET', url: 'https://example.test/matches', mode: 'navigate' } });
  assert.equal(await offline.clone().text(), 'deploy 1 matches.html', 'offline, the matches page did not open');

  // A new deploy: its install finds the demo in the cache the last one left.
  const next = runWorker({
    seed: { 'zc-static:/:v7-000000000000': [['https://example.test/swipe.html', 'deploy 1 swipe.html']] },
    fetch: function (url) { return fakeResponse('deploy 2 ' + url); }
  });
  await next.fire('install');
  const kept = next.stores.get(next.cacheName);
  const lost = Array.from(next.demo).filter(function (rel) { return !kept.has('https://example.test/' + rel); });
  assert.deepEqual(lost, [], 'the next deploy\'s install dropped these of the demo');

  // And a tab on a demo page while the worker installs is reason enough.
  const opened = runWorker({ clients: [{ url: 'https://example.test/auth?mode=signup' }], fetch: function (url) { return fakeResponse('ok ' + url); } });
  await opened.fire('install');
  assert.ok(opened.stores.get(opened.cacheName).has('https://example.test/dashboard.html'),
    'an install with a tab on the sign-in page did not keep the demo');
});

test('install keeps the page each open tab arrived on, and the pictures it shows, which the worker never saw', async function () {
  // The page a visit begins on is fetched before any worker has the tab, and
  // CORE lists no companion's own page: offline, the page somebody arrived on
  // from a shared link showed the 404 page, reloaded or opened again.
  const page = '<!DOCTYPE html><h1>Maya</h1>' +
    '<img class="meet-face" src="../img/people/maya-okonkwo-cut.svg?v=07fb0481" alt="">' +
    '<img class="portrait" src="../img/people/fatima-bennani.svg?v=abcdef12" alt="">' +
    '<img src="https://elsewhere.example/x.png" alt=""><img src="../api/photo?c=maya-okonkwo.png" alt="">';
  let online = true;
  const worker = runWorker({
    clients: [{ url: 'https://example.test/companions/maya-okonkwo#top' }],
    fetch: function (url) {
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      return fakeResponse(/companions\/maya-okonkwo$/.test(url) ? page : 'file ' + url);
    }
  });
  await worker.fire('install');
  const shell = worker.stores.get(worker.cacheName);
  assert.ok(shell.has('https://example.test/companions/maya-okonkwo.html'), 'the page the visit began on was not stored');
  assert.ok(shell.has('https://example.test/img/people/fatima-bennani.svg?v=abcdef12'), 'a picture on that page was not stored');
  const strays = Array.from(shell.keys()).filter(function (key) { return /elsewhere|api\//.test(key); });
  assert.deepEqual(strays, [], 'stored something from another origin or from the server');

  online = false;
  const again = await worker.fire('fetch', { request: { method: 'GET', url: 'https://example.test/companions/maya-okonkwo', mode: 'navigate' } });
  assert.match(await again.clone().text(), /<h1>Maya<\/h1>/, 'offline, the page the visit began on did not open');
  const face = await worker.fire('fetch', {
    request: { method: 'GET', url: 'https://example.test/img/people/fatima-bennani.svg?v=abcdef12', mode: 'no-cors', destination: 'image' }
  });
  assert.ok(face, 'offline, a picture on that page was not answered');
});

test('offline, a page this worker has no copy of opens a page saying so, not the 404 page', async function () {
  // The 404 page said "that page slipped away" and "Nothing is broken on your
  // side", neither of which is true of a page that exists, offline.
  let online = true;
  const worker = runWorker({
    fetch: function (url) {
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      return fakeResponse('ok ' + url);
    }
  });
  await worker.fire('install');
  online = false;
  for (const scope of ['/']) {
    const answered = await worker.fire('fetch', { request: { method: 'GET', url: 'https://example.test' + scope + 'companions/kofi-mensah', mode: 'navigate' } });
    assert.ok(answered, 'nothing was answered');
    assert.equal(answered.status, 503);
    const html = await answered.text();
    assert.match(html, /<h1>You are offline<\/h1>/);
    assert.doesNotMatch(html, /404|slipped away|Nothing is broken/);
    assert.match(html, /href="\/companions\.html"/, 'it does not point at what opens offline');
  }
});

test('what visits store is kept to a bound, oldest first, and never at the cost of the lists', async function () {
  const worker = runWorker({ fetch: function (url) { return fakeResponse('ok ' + url, { headers: { 'content-type': 'image/svg+xml' } }); } });
  await worker.fire('install');
  const bound = Number(/const MOST_VISITED = (\d+);/.exec(fs.readFileSync(SW_PATH, 'utf8'))[1]);
  for (let i = 0; i < bound + 15; i += 1) {
    await worker.fire('fetch', {
      request: { method: 'GET', url: 'https://example.test/img/people/visit-' + i + '.svg?v=1', mode: 'no-cors', destination: 'image' }
    });
    await settle();
  }
  const shell = worker.stores.get(worker.cacheName);
  const visited = Array.from(shell.keys()).filter(function (key) { return /visit-/.test(key); });
  assert.equal(visited.length, bound, 'kept ' + visited.length + ' visited copies, not ' + bound);
  assert.ok(!shell.has('https://example.test/img/people/visit-0.svg?v=1'), 'the oldest copy was kept');
  assert.ok(shell.has('https://example.test/img/people/visit-' + (bound + 14) + '.svg?v=1'), 'the newest copy was dropped');
  const lost = Array.from(worker.core).filter(function (rel) { return !shell.has('https://example.test/' + rel); });
  assert.deepEqual(lost, [], 'the bound dropped part of CORE');
});

test('a deploy\'s install fetches again what the last worker kept of a visit, so it still opens offline, from this deploy', async function () {
  let online = true;
  const worker = runWorker({
    seed: { 'zc-static:/:v7-000000000000': [
      ['https://example.test/companions/kofi-mensah.html', 'deploy 1 kofi'],
      ['https://example.test/index.html', 'deploy 1 index']
    ] },
    fetch: function (url) {
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      return fakeResponse('deploy 2 ' + url);
    }
  });
  await worker.fire('install');
  await worker.fire('activate');
  assert.ok(worker.deleted.indexOf('zc-static:/:v7-000000000000') !== -1, 'the last deploy\'s cache was kept');
  online = false;
  const page = await worker.fire('fetch', { request: { method: 'GET', url: 'https://example.test/companions/kofi-mensah', mode: 'navigate' } });
  assert.equal(await page.clone().text(), 'deploy 2 https://example.test/companions/kofi-mensah.html',
    'offline, a companion opened before the deploy is not that deploy\'s copy');
});
