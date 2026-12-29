/* ==========================================================================
   Zero Cost AI Dating — static HTML checks
   There is no bundler, no linter and no framework here, so nothing else would
   catch a typo'd href, a script block loaded in the wrong order, a class name
   that never made it into the CSS, or an inline handler that the shipped CSP
   will silently refuse to run. This file is that safety net: it parses every
   page in public/ with plain string work — no dependencies, deliberately — and
   asserts the five properties from §7 of the contract:

     (a) every local src/href resolves to a file that exists on disk
     (b) the <script> block matches the load order in §2, exactly
     (c) no inline <script> bodies, no style="…", no on*="…" handlers (CSP)
     (d) every class token used in HTML is defined somewhere in the CSS
     (e) every page has <html lang>, <title>, viewport and description
     (f) sw.js CORE lists exactly what Hosting deploys, worker aside
     (g) every glyph the stylesheets generate has alternative text
     (h) every page that themes itself applies the stored theme from <head>
     (i) what the pages tell a link preview, a home screen and a crawler

   Failures print the offending page and line, because a static check nobody
   can act on is worse than no check at all.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CSS_DIR = path.join(PUBLIC_DIR, 'css');

/* ------------------------------------------------------------------------
   Expected load order (§2 of the contract)
   ------------------------------------------------------------------------ */

// The three compat SDK bundles, in this order, before anything local. No
// page names them: firebase-config.js adds them, and only for a real config,
// so demo mode never downloads them. It has to name exactly these.
const FIREBASE_SDK = [
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js'
];

// The shared local block. A page may add exactly one page script after it, and
// the features in FEATURE_SCRIPTS between the two.
// firebase-config.js is not in it: it runs from <head> (HEAD_SCRIPTS), and
// works out the mode on first read, which is always a script after the SDK.
// The block is not a run of tags: it is the data-scripts of the one tag
// every page but 404's ends with, LOADER, which runs them in this order.
const CORE_SCRIPTS = [
  'js/utils.js',
  'js/text-direction.js',
  'js/seed-data.js',
  'js/data-store.js',
  'js/matching-engine.js',
  'js/auth.js',
  'js/app.js'
];

// The companion pages have a block of their own. They keep nothing in the
// browser but a token and ask the server for the rest, so none of the demo's
// data layer is on them. utils.js is the one file both sites share.
const SHELL_SCRIPTS = [
  'js/utils.js',
  'js/api.js',
  'js/shell.js'
];

// What each companion page runs after that block: its own script, and before it
// the features it shares with another page. A page in this list is a companion
// page; every other page but 404.html is the demo's.
const SHELL_PAGES = {
  'account.html': ['js/account.js'],
  'chat.html': ['js/photos.js', 'js/chat.js'],
  'companions.html': ['js/browse.js'],
  'create.html': ['js/create.js'],
  'index.html': ['js/landing.js'],
  'owner.html': ['js/owner.js'],
  'plans.html': ['js/photos.js', 'js/plans.js'],
  'privacy.html': [],
  'refunds.html': [],
  'safety.html': [],
  'terms.html': []
};
// The page of one companion, scripts/build-companions.js writes them all.
const COMPANION_PAGE = /^companions\/([a-z0-9-]+)\.html$/;
const COMPANION_SCRIPTS = ['js/companion.js'];

// The tag that runs a page's scripts, named in its data-scripts, after the
// SDK where firebase-config.js fetched one; and the only names it will run.
const LOADER = 'js/loader.js';
const LOADER_NAMES = /^js\/[a-z0-9-]+\.js$/;

// 404.html loads no scripts at all: it answers *nested* missing paths too,
// where a relative js/… src would resolve inside the missing directory and
// 404 in turn, so the page ships fully self-contained.
const MINIMAL_PAGES = {
  '404.html': []
};

// The scripts a page loads in its <head>, ahead of the block above, because
// what they set has to be on <html> before the body is painted, and the body
// is painted before any script at its end has run: the stored theme, and the
// backend the page is about to try (<html data-backend>, which demo-only
// notices are laid out from). See check (h).
// A companion page has no Firebase to try, so it loads the first of them alone.
const HEAD_SCRIPTS = ['js/theme-boot.js', 'js/firebase-config.js'];
const SHELL_HEAD_SCRIPTS = ['js/theme-boot.js'];

// A script a page runs in its body ahead of the shared block, at the point in
// the markup where it has to run. auth-boot.js sits under the sign-in page's
// heading: it writes the sign-up heading and marks the sign-up form before the
// card below it has been parsed, so a sign-up link is drawn as a sign-up form
// from the first paint instead of a sign-in form moved aside.
const EARLY_BODY_SCRIPTS = {
  'auth.html': ['js/auth-boot.js']
};

// Every page the ownership map promises. A missing one is a dead link waiting
// to happen, so assert the set rather than just walking whatever is there.
// The pages in public/companions/ are one for each companion, so they are
// checked against public/data/companions.json instead.
const EXPECTED_PAGES = [
  '404.html',
  'account.html',
  'auth.html',
  'chat.html',
  'companions.html',
  'create.html',
  'dashboard.html',
  'index.html',
  'matches.html',
  'owner.html',
  'plans.html',
  'privacy.html',
  'profile.html',
  'refunds.html',
  'safety.html',
  'settings.html',
  'subscription.html',
  'swipe.html',
  'terms.html'
];

/* ------------------------------------------------------------------------
   Tiny parsing helpers — string and regex work only, no dependencies
   ------------------------------------------------------------------------ */

/**
 * Blank out HTML comments while preserving every character offset and newline,
 * so line numbers reported from the blanked text still match the real file.
 * @param {string} html source markup
 * @returns {string} markup with comment contents replaced by spaces
 */
function blankHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, function (block) {
    return block.replace(/[^\n]/g, ' ');
  });
}

/**
 * Blank out CSS comments, preserving offsets and newlines for the same reason.
 * @param {string} css source stylesheet
 * @returns {string} stylesheet with comment contents replaced by spaces
 */
function blankCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, function (block) {
    return block.replace(/[^\n]/g, ' ');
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
 * Parse an HTML attribute list into a plain object. Values may be double
 * quoted, single quoted or bare; valueless attributes (defer, async) map to ''.
 * @param {string} chunk the text between the tag name and the closing '>'
 * @returns {Object<string,string>} attribute name (lowercased) -> value
 */
function parseAttrs(chunk) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(chunk)) !== null) {
    const value = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
    attrs[m[1].toLowerCase()] = value;
  }
  return attrs;
}

/**
 * Every <script> element in a document, in source order.
 * @param {string} html comment-blanked markup
 * @returns {Array<{attrs:Object,body:string,index:number}>} parsed script tags
 */
function parseScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    out.push({ attrs: parseAttrs(m[1]), body: m[2], index: m.index });
  }
  return out;
}

/**
 * Split a page's <script> elements at the end of its <head>.
 * @param {string} html comment-blanked markup
 * @returns {{head:Array, body:Array}} the parsed scripts on each side
 */
function scriptsByPart(html) {
  const end = html.search(/<\/head\s*>/i);
  const all = parseScripts(html);
  return {
    head: all.filter(function (tag) { return end !== -1 && tag.index < end; }),
    body: all.filter(function (tag) { return end === -1 || tag.index > end; })
  };
}

/**
 * The scripts a loader.js tag runs, in order: its data-scripts.
 * @param {{attrs:Object}} tag a parsed <script> tag
 * @returns {string[]} the names, as written
 */
function loaderScripts(tag) {
  return String(tag.attrs['data-scripts'] || '').split(/\s+/).filter(Boolean);
}

/**
 * Every script a page runs from a file, in order: each tag's src, with a
 * loader.js tag standing for the scripts it runs.
 * @param {string} html comment-blanked markup
 * @returns {string[]} script paths as written
 */
function pageScripts(html) {
  const out = [];
  parseScripts(html).forEach(function (tag) {
    if (!tag.attrs.src) return;
    if (tag.attrs.src.replace(/^(?:\.\.\/)+/, '') === LOADER) Array.prototype.push.apply(out, loaderScripts(tag));
    else out.push(tag.attrs.src);
  });
  return out;
}

/**
 * Every value of a given attribute in a document, with its offset.
 * @param {string} html comment-blanked markup
 * @param {string} name attribute name, e.g. 'class'
 * @returns {Array<{value:string,index:number}>} matches in source order
 */
function attrValues(html, name) {
  const out = [];
  const re = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'gi');
  let m;
  while ((m = re.exec(html)) !== null) {
    out.push({ value: m[1] !== undefined ? m[1] : m[2], index: m.index });
  }
  return out;
}

/**
 * Load every page in public/ once, so each check re-reads nothing. The pages in
 * public/companions/ come with their folder in the name, and with `up`, what
 * has to stand in front of a path for it to start at public/.
 * @returns {Array<{name:string,rel:string,file:string,up:string,raw:string,html:string}>} pages
 */
function loadPages() {
  const nested = fs.readdirSync(path.join(PUBLIC_DIR, 'companions'))
    .map(function (name) { return 'companions/' + name; });
  return fs.readdirSync(PUBLIC_DIR).concat(nested)
    .filter(function (name) { return name.endsWith('.html'); })
    .sort()
    .map(function (name) {
      const file = path.join(PUBLIC_DIR, name);
      const raw = fs.readFileSync(file, 'utf8');
      const up = name.replace(/[^/]+\//g, '../').replace(/[^/]+$/, '');
      return { name: name, rel: 'public/' + name, file: file, up: up, raw: raw, html: blankHtmlComments(raw) };
    });
}

/**
 * What a companion page runs after the shared block.
 * @param {string} name the page's name, e.g. 'chat.html'
 * @returns {string[]|null} its scripts, or null for a page of the demo or 404
 */
function shellTail(name) {
  if (COMPANION_PAGE.test(name)) return COMPANION_SCRIPTS;
  return Object.prototype.hasOwnProperty.call(SHELL_PAGES, name) ? SHELL_PAGES[name] : null;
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

const PAGES = loadPages();

// URLs the checks must not try to resolve on disk.
const EXTERNAL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;

/* ------------------------------------------------------------------------
   Preflight: the pages themselves
   ------------------------------------------------------------------------ */

test('public/ contains exactly the pages the ownership map promises', function () {
  const found = PAGES.map(function (page) { return page.name; });
  assert.deepEqual(found.filter(function (name) { return name.indexOf('/') === -1; }), EXPECTED_PAGES);
  const uids = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data', 'companions.json'), 'utf8'))
    .map(function (one) { return 'companions/' + one.uid + '.html'; }).sort();
  assert.ok(uids.length >= 31, 'companions.json lists only ' + uids.length);
  assert.deepEqual(found.filter(function (name) { return name.indexOf('/') !== -1; }), uids);
});

/* ------------------------------------------------------------------------
   (a) Local src/href targets exist
   ------------------------------------------------------------------------ */

test('(a) every local src/href resolves to a file on disk', function () {
  const problems = [];

  PAGES.forEach(function (page) {
    const re = /\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    let m;
    while ((m = re.exec(page.html)) !== null) {
      const rawValue = (m[1] !== undefined ? m[1] : m[2]).trim();
      // Skip anchors, absolute URLs, protocol-relative URLs and empty values.
      if (!rawValue || rawValue.charAt(0) === '#' || EXTERNAL_RE.test(rawValue)) continue;

      // Query strings and fragments are routing, not part of the file name.
      const target = rawValue.split('#')[0].split('?')[0];
      if (!target) continue;

      const resolved = target.charAt(0) === '/'
        ? path.join(PUBLIC_DIR, target.slice(1))
        : path.resolve(path.dirname(page.file), target);
      const line = lineAt(page.html, m.index);

      if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
        problems.push(page.rel + ':' + line + ' -> "' + rawValue + '" escapes public/');
      } else if (!fs.existsSync(resolved)) {
        problems.push(page.rel + ':' + line + ' -> "' + rawValue + '" (no file at ' +
          path.relative(ROOT, resolved) + ')');
      }
    }
  });

  assert.equal(problems.length, 0, report('Dead local links:', problems));
});

/* ------------------------------------------------------------------------
   (b) Script load order
   ------------------------------------------------------------------------ */

test('(b) the script block matches the load order in §2', function () {
  const problems = [];

  PAGES.forEach(function (page) {
    // The tags at the end of the body. What a page loads in its <head> is
    // check (h)'s, so it is neither part of this order nor an extra here.
    let scripts = scriptsByPart(page.html).body;
    let srcs = scripts.map(function (tag) { return tag.attrs.src || ''; });

    if (Object.prototype.hasOwnProperty.call(MINIMAL_PAGES, page.name)) {
      // 404.html has its own, shorter list. Only external scripts are load
      // order; whether an inline body may exist at all is check (c)'s hash
      // rule, not a question of ordering.
      const expected = MINIMAL_PAGES[page.name];
      const external = srcs.filter(function (src) { return src !== ''; });
      if (external.join('|') !== expected.join('|')) {
        problems.push(page.rel + ' loads [' + external.join(', ') + '] but must load exactly [' +
          expected.join(', ') + ']');
      }
      return;
    }

    const early = EARLY_BODY_SCRIPTS[page.name] || [];
    if (srcs.slice(0, early.length).join('|') !== early.join('|')) {
      problems.push(page.rel + ' must run [' + early.join(', ') + '] in its body before the shared block; it runs [' +
        srcs.slice(0, early.length).join(', ') + ']');
    }
    scripts = scripts.slice(early.length);
    srcs = srcs.slice(early.length);

    // Then one tag, loader.js, and nothing after it. A tag of its own would
    // run before the scripts loader.js adds, ahead of the SDK they wait on;
    // a gstatic tag would be fetched in demo mode, which never uses it.
    if (srcs.join('|') !== page.up + LOADER) {
      problems.push(page.rel + ' must end its body with exactly one script, ' + page.up + LOADER + '; it has [' +
        srcs.join(', ') + ']');
      return;
    }
    const loader = scripts[0];
    const line = lineAt(page.html, loader.index);
    // In document order, so that it runs once the markup above it is parsed,
    // and with the document as its currentScript.
    if ('defer' in loader.attrs || 'async' in loader.attrs) {
      problems.push(page.rel + ':' + line + ' ' + LOADER + ' must not be defer/async');
    }

    const named = loaderScripts(loader);
    named.forEach(function (name) {
      if (!LOADER_NAMES.test(name)) {
        problems.push(page.rel + ':' + line + ' ' + LOADER + ' is asked to run "' + name +
          '", which it refuses: only a file in js/ named like ' + LOADER_NAMES);
      } else if (!fs.existsSync(path.join(PUBLIC_DIR, name))) {
        problems.push(page.rel + ':' + line + ' ' + LOADER + ' is asked to run "' + name + '", which does not exist');
      }
    });

    // A companion page's whole list is known, so it is compared whole.
    const known = shellTail(page.name);
    if (known) {
      const expected = SHELL_SCRIPTS.concat(known);
      if (named.join('|') !== expected.join('|')) {
        problems.push(page.rel + ' runs [' + named.join(', ') + '], expected [' + expected.join(', ') + ']');
      }
      return;
    }

    const head = named.slice(0, CORE_SCRIPTS.length);
    if (head.join('|') !== CORE_SCRIPTS.join('|')) {
      for (let i = 0; i < CORE_SCRIPTS.length; i += 1) {
        if (head[i] !== CORE_SCRIPTS[i]) {
          problems.push(page.rel + ' script #' + (i + 1) + ' is "' + (head[i] || '<missing>') +
            '", expected "' + CORE_SCRIPTS[i] + '"');
        }
      }
    }

    // After the shared block comes at most one page script: its own.
    const tail = named.slice(CORE_SCRIPTS.length);
    const pageScript = 'js/' + page.name.replace(/\.html$/, '') + '.js';
    if (tail.length > 1) {
      problems.push(page.rel + ' runs ' + tail.length + ' extra scripts [' + tail.join(', ') +
        ']; only "' + pageScript + '" may follow the shared block');
    } else if (tail.length === 1 && tail[0] !== pageScript) {
      problems.push(page.rel + ' runs "' + tail[0] + '" after the shared block; expected "' +
        pageScript + '"');
    }
  });

  // No page names the SDK: a tag in the markup is fetched whatever the mode.
  PAGES.forEach(function (page) {
    parseScripts(page.html).forEach(function (tag) {
      if (/gstatic\.com/i.test(tag.attrs.src || '')) {
        problems.push(page.rel + ':' + lineAt(page.html, tag.index) + ' names the Firebase SDK in a tag, "' +
          tag.attrs.src + '"; firebase-config.js fetches it, and only for a real config');
      }
    });
  });

  // firebase-config.js does fetch it: these three, in this order, and no other.
  const bootstrap = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'firebase-config.js'), 'utf8');
  const fetched = bootstrap.match(/https:\/\/www\.gstatic\.com\/[^'"\s]+/g) || [];
  if (fetched.join('|') !== FIREBASE_SDK.join('|')) {
    problems.push('js/firebase-config.js names [' + fetched.join(', ') + '], expected [' + FIREBASE_SDK.join(', ') + ']');
  }

  // Classic scripts everywhere — a module would break the shared ZC global.
  PAGES.forEach(function (page) {
    parseScripts(page.html).forEach(function (tag) {
      if (tag.attrs.type && tag.attrs.type !== 'text/javascript') {
        problems.push(page.rel + ':' + lineAt(page.html, tag.index) + ' script has type="' +
          tag.attrs.type + '"; only classic scripts are allowed');
      }
    });
  });

  assert.equal(problems.length, 0, report('Script load order problems:', problems));
});

test('CI drives the store suite through the compat SDK the pages load', function () {
  // The store suite is the only place data-store.js meets a real Firestore
  // client, and it used to meet 12.18 while every page loaded 10.12.2. The two
  // are not interchangeable: 10.12.2's memory cache lets a document go once no
  // listener is attached to it, 12.18 keeps it, and a store guarantee that
  // leaned on the cache held on the SDK CI installed and on no page anybody
  // opened. So the version the emulator job installs for the store suite is
  // pinned to the one firebase-config.js fetches, which (b) holds to FIREBASE_SDK, and the job
  // has to hand that very install to the suite: store-tests/context.js loads
  // the compat build from ZC_STORE_SDK, and refuses one of any other version.
  const shipped = /\/firebasejs\/(\d+\.\d+\.\d+)\//.exec(FIREBASE_SDK[0]);
  assert.ok(shipped, 'no version in ' + FIREBASE_SDK[0]);
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const pinned = ci.match(/^\s*FIREBASE_SDK_VERSION:\s*'([^']*)'\s*$/gm) || [];
  assert.equal(pinned.length, 1, 'ci.yml should set FIREBASE_SDK_VERSION exactly once, found ' + pinned.length);
  const version = /'([^']*)'/.exec(pinned[0])[1];
  assert.equal(version, shipped[1], 'ci.yml installs firebase ' + version + ' for the store suite; the pages load ' + shipped[1]);
  const install = /--prefix\s+"\$RUNNER_TEMP\/([^"]+)"\s+"firebase@\$FIREBASE_SDK_VERSION"/.exec(ci);
  assert.ok(install, 'ci.yml never installs firebase@$FIREBASE_SDK_VERSION into a prefix of its own');
  const handed = /^\s*ZC_STORE_SDK:\s*(\S.*?)\s*$/m.exec(ci);
  assert.ok(handed, 'ci.yml never hands the store suite ZC_STORE_SDK');
  assert.equal(handed[1], '${{ runner.temp }}/' + install[1] + '/node_modules',
    'ZC_STORE_SDK does not point at the prefix firebase@$FIREBASE_SDK_VERSION is installed into');
  // And the store suite has to find that version where the pages load it, to
  // hold the pinned install to it. It read the deck's script tag, and once no
  // page named the SDK it found none: every pinned run refused to start, with
  // "the pages load null", while the unpinned runs went on and said nothing.
  const context = require(path.join(ROOT, 'store-tests', 'context.js'));
  assert.equal(context.shippedSdkVersion(), shipped[1],
    'store-tests/context.js reads the pages\' SDK version as ' + context.shippedSdkVersion() + '; they load ' + shipped[1]);
});

test('the Playwright the docs tell you to install is the one CI runs the browser suite on', function () {
  // CI pins one Playwright, and with it one Chromium revision. README, e2e/README
  // and the harness's install hint each tell a contributor which one to install,
  // and they agreed only by hand. They have to agree: Chromium moves, and a focus
  // check that passed on the pinned revision failed on a newer one, so a line
  // naming another version hands a contributor failures CI never shows, or the
  // reverse.
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const pinned = ci.match(/^\s*PLAYWRIGHT_VERSION:\s*'([^']*)'\s*$/gm) || [];
  assert.equal(pinned.length, 1, 'ci.yml should set PLAYWRIGHT_VERSION exactly once, found ' + pinned.length);
  const version = /'([^']*)'/.exec(pinned[0])[1];
  const named = [];
  ['README.md', path.join('e2e', 'README.md'), path.join('e2e', 'harness.js')].forEach(function (file) {
    const found = fs.readFileSync(path.join(ROOT, file), 'utf8').match(/playwright@\d+\.\d+\.\d+/g) || [];
    assert.ok(found.length > 0, file + ' names no playwright@<version> to install');
    found.forEach(function (name) { named.push(file + ': ' + name); });
  });
  const other = named.filter(function (name) { return name.split('@')[1] !== version; });
  assert.deepEqual(other, [], 'these name a Playwright other than the ' + version + ' CI installs');
});

test('the store runner takes a relative ZC_STORE_SDK against the working directory', function () {
  // CI hands the store suite an absolute ZC_STORE_SDK, but a local run need
  // not, and a relative one holding exactly the pages' SDK used to be refused
  // as holding none: Module.createRequire throws on a relative path, and
  // context.js read the throw as "not installed". The pin still has to refuse
  // a relative path that holds nothing, and then say which directory it took
  // the path to mean, since the runner's working directory is the one
  // rules-tests/emulate.js starts it in, not necessarily the shell's.
  const context = require(path.join(ROOT, 'store-tests', 'context.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-store-sdk-'));
  const sdk = path.join(dir, 'sdk', 'node_modules');
  const empty = path.join(dir, 'empty', 'node_modules');
  const saved = process.env.ZC_STORE_SDK;
  const verdicts = {};
  try {
    // A stand-in for `npm install firebase@<the pages' version>`: the two
    // compat entry points context.js loads, reporting that version.
    const compat = path.join(sdk, 'firebase', 'compat');
    fs.mkdirSync(compat, { recursive: true });
    fs.writeFileSync(path.join(compat, 'app.js'),
      'exports.SDK_VERSION = ' + JSON.stringify(context.shippedSdkVersion()) + ';\n' +
      'exports.initializeApp = function () {};\n', 'utf8');
    fs.writeFileSync(path.join(compat, 'firestore.js'), '', 'utf8');
    fs.mkdirSync(empty, { recursive: true });
    process.env.ZC_STORE_SDK = sdk;
    verdicts.absolute = context.sdkProblem();
    process.env.ZC_STORE_SDK = path.relative(process.cwd(), sdk);
    verdicts.relative = context.sdkProblem();
    process.env.ZC_STORE_SDK = path.relative(process.cwd(), empty);
    verdicts.empty = context.sdkProblem();
  } finally {
    if (saved === undefined) delete process.env.ZC_STORE_SDK;
    else process.env.ZC_STORE_SDK = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(verdicts.absolute, null, 'the stand-in SDK is refused by its absolute path: ' + verdicts.absolute);
  assert.equal(verdicts.relative, null, 'a relative ZC_STORE_SDK holding the pages\' SDK is refused: ' + verdicts.relative);
  assert.match(String(verdicts.empty), /holds no firebase compat SDK/,
    'a relative ZC_STORE_SDK holding nothing is not refused: ' + verdicts.empty);
  assert.ok(String(verdicts.empty).includes(empty),
    'the refusal of a relative ZC_STORE_SDK never names the directory it looked in: ' + verdicts.empty);
});

test('CI\'s emulator run of the browser suite fails, rather than skips, the Firebase spec', function () {
  // The step that boots the emulators for the browser suite exists to run the
  // Firebase spec, but e2e/run.js accepts that spec skipped as the plain
  // total's shape wherever it happens: a probe that missed the emulators inside
  // emulators:exec passed as a run without them. --require=firebase turns the
  // skip into a failing check, and only the flag on that command does.
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  // Comments mention emulators:exec too; only the commands count.
  const code = ci.split('\n').filter(function (line) { return !/^\s*#/.test(line); }).join('\n');
  const commands = [];
  const exec = /emulators:exec\b[^"]*"([^"]*)"/g;
  let m;
  while ((m = exec.exec(code)) !== null) {
    if (/e2e\/run\.js/.test(m[1])) commands.push(m[1]);
  }
  assert.equal(commands.length, 1, 'expected one emulators:exec running e2e/run.js in ci.yml, found ' + commands.length);
  assert.match(commands[0], /--require=firebase\b/, 'the emulator e2e run lets the Firebase spec skip: ' + commands[0]);
});

test('the Pages deploy waits for CI, and publishes only a commit CI passed', function () {
  // pages.yml ran on every push to main, beside CI rather than after it, and
  // main is not a protected branch, so nothing it published had to have passed
  // the browser or emulator suites. CI finishing is what wakes it now, and a
  // gate job asks whether CI passed on the commit before the deploy job runs.
  const strip = function (text) {
    return text.split('\n').filter(function (line) { return !/^\s*#/.test(line); }).join('\n');
  };
  const pages = strip(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'pages.yml'), 'utf8'));
  const ci = strip(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8'));
  const on = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(pages);
  assert.ok(on, 'pages.yml has no `on:` block');
  assert.doesNotMatch(on[1], /^\s+push:/m, 'pages.yml still deploys on push, beside CI instead of after it');
  const unquote = function (s) { return s.trim().replace(/^(['"])(.*)\1$/, '$2'); };
  const ciName = /^name:[ \t]*(.+?)[ \t]*$/m.exec(ci);
  assert.ok(ciName, 'ci.yml has no top-level name');
  // The workflows whose finishing wakes this one, written either way YAML
  // allows a list: `workflows: [CI]`, or `- CI` lines under `workflows:`.
  const run = /^([ \t]+)workflow_run:[ \t]*\n((?:\1[ \t]+.*\n|\n)*)/m.exec(on[1]);
  assert.ok(run, 'pages.yml is not woken by another workflow finishing');
  const list = /^([ \t]+)workflows:[ \t]*(?:\[([^\]\n]*)\][ \t]*\n|\n((?:\1[ \t]*-.*\n)+))/m.exec(run[2]);
  assert.ok(list, 'pages.yml\'s workflow_run names no workflows');
  const woken = (list[2] !== undefined ? list[2].split(',') : list[3].split('\n').map(function (line) {
    return line.replace(/^[ \t]*-/, '');
  })).map(unquote).filter(Boolean);
  assert.ok(woken.indexOf(unquote(ciName[1])) !== -1,
    'pages.yml is not woken by the "' + unquote(ciName[1]) + '" workflow, only by: ' + woken.join(', '));
  // The gate's question, in whatever order its parameters come: CI's runs for
  // exactly the commit about to go out, pushed to main, that passed. A pull
  // request's run is not enough: it tests a merge with the base, not the commit.
  const asked = /actions\/workflows\/ci\.yml\/runs\?([^"'\s]+)/.exec(pages);
  assert.ok(asked, 'the gate never asks the API about CI\'s runs');
  const query = new URLSearchParams(asked[1]);
  assert.deepEqual(
    { head_sha: (query.get('head_sha') || '').replace(/^\$\{(\w+)\}$/, '$$$1'), event: query.get('event'),
      branch: query.get('branch'), status: query.get('status') },
    { head_sha: '$GITHUB_SHA', event: 'push', branch: 'main', status: 'success' },
    'the gate does not ask whether CI passed on the commit it publishes: ' + asked[1]);
  assert.match(pages, /^\s+needs:\s*gate\s*$/m, 'the deploy job does not wait for the gate');
  // Without this the deploy runs whatever the gate found, and a checkout of an
  // empty ref checks out main's tip, so it would go out whether CI passed on
  // it or not.
  assert.match(pages, /^\s+if:\s*needs\.gate\.outputs\.sha\s*!=\s*''\s*$/m,
    'the deploy job runs even when the gate found no commit CI passed');
  assert.match(pages, /^\s+ref:\s*\$\{\{\s*needs\.gate\.outputs\.sha\s*\}\}\s*$/m,
    'the deploy does not check out the commit the gate checked');
});

/* ------------------------------------------------------------------------
   (c) Nothing the shipped CSP would refuse to run
   ------------------------------------------------------------------------ */

test('(c) no inline script bodies, style attributes or on* handlers', function () {
  const problems = [];

  // The one exception to "no inline scripts": a body whose CSP hash the policy
  // in firebase.json explicitly lists. That is exactly the rule the browser
  // itself applies, so this check can never drift from what actually ships —
  // and editing a hash-allowed script without recomputing its hash fails here
  // for the same reason it would fail in the browser. (404.html's link
  // resolver is the only such script; it cannot be an external file because a
  // relative src breaks on the nested URLs it exists to fix.)
  const crypto = require('node:crypto');
  const csp = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'))
    .hosting.headers.flatMap(function (h) { return h.headers; })
    .find(function (h) { return h.key === 'Content-Security-Policy'; }).value;
  const hashAllowed = function (body) {
    const hash = crypto.createHash('sha256').update(body, 'utf8').digest('base64');
    return csp.indexOf("'sha256-" + hash + "'") !== -1;
  };

  PAGES.forEach(function (page) {
    // Inline <script> bodies: blocked by script-src 'self' unless hash-listed.
    parseScripts(page.html).forEach(function (tag) {
      const line = lineAt(page.html, tag.index);
      if (!tag.attrs.src) {
        if (!hashAllowed(tag.body)) {
          problems.push(page.rel + ':' + line + ' has an inline <script> whose hash the CSP does not list' +
            ' (inline scripts are CSP-blocked; if this one is intentional, add its sha256 to firebase.json' +
            ' and the synced meta tags)');
        }
      } else if (tag.body.trim() !== '') {
        problems.push(page.rel + ':' + line + ' has a non-empty <script> body: "' +
          tag.body.trim().slice(0, 48) + '"');
      }
    });

    // style="…": blocked because the CSP allows stylesheets, not attributes.
    // Styles are set through the CSSOM instead (el.style.setProperty).
    const styleRe = /\sstyle\s*=\s*["']/gi;
    let m;
    while ((m = styleRe.exec(page.html)) !== null) {
      problems.push(page.rel + ':' + lineAt(page.html, m.index) +
        ' has a style="…" attribute; set it via el.style.setProperty instead');
    }

    // on*="…": inline event handlers are CSP-blocked too; listeners are wired in JS.
    const handlerRe = /\s(on[a-z]+)\s*=\s*["']/gi;
    let h;
    while ((h = handlerRe.exec(page.html)) !== null) {
      problems.push(page.rel + ':' + lineAt(page.html, h.index) + ' has an inline ' + h[1] +
        '="…" handler; use addEventListener in the page script');
    }
  });

  assert.equal(problems.length, 0, report('Content-Security-Policy violations in markup:', problems));
});

/* ------------------------------------------------------------------------
   (d) Class contract: HTML may only use classes the CSS defines
   ------------------------------------------------------------------------ */

test('(d) every class used in HTML exists in the CSS', function () {
  const cssFiles = fs.readdirSync(CSS_DIR)
    .filter(function (name) { return name.endsWith('.css'); })
    .sort();
  assert.ok(cssFiles.length > 0, 'expected stylesheets in public/css');

  // Collect every class selector the stylesheets define. Comments are blanked
  // first so a class merely *mentioned* in a section header does not count.
  const defined = new Set();
  cssFiles.forEach(function (name) {
    const css = blankCssComments(fs.readFileSync(path.join(CSS_DIR, name), 'utf8'));
    const re = /\.(-?[_a-zA-Z][\w-]*)/g;
    let m;
    while ((m = re.exec(css)) !== null) defined.add(m[1]);
  });

  // Every class token used in markup, remembering where it was used.
  const unknown = new Map();
  PAGES.forEach(function (page) {
    attrValues(page.html, 'class').forEach(function (attr) {
      const line = lineAt(page.html, attr.index);
      attr.value.split(/\s+/).forEach(function (token) {
        if (!token || defined.has(token)) return;
        if (!unknown.has(token)) unknown.set(token, []);
        unknown.get(token).push(page.rel + ':' + line);
      });
    });
  });

  const problems = Array.from(unknown.keys()).sort().map(function (token) {
    return '.' + token + '  used at ' + unknown.get(token).join(', ');
  });

  assert.equal(problems.length, 0, report(
    'Class tokens used in HTML but never defined in public/css:', problems));
});

/* ------------------------------------------------------------------------
   (e) Document head essentials
   ------------------------------------------------------------------------ */

test('(e) every page has lang, title, viewport and description', function () {
  const problems = [];

  PAGES.forEach(function (page) {
    // <html lang="…">
    const htmlTag = /<html\b([^>]*)>/i.exec(page.html);
    if (!htmlTag) {
      problems.push(page.rel + ' has no <html> element');
    } else if (!(parseAttrs(htmlTag[1]).lang || '').trim()) {
      problems.push(page.rel + ' is missing a non-empty <html lang="…">');
    }

    // <title>…</title>
    const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(page.html);
    if (!title || title[1].trim() === '') {
      problems.push(page.rel + ' is missing a non-empty <title>');
    }

    // Meta tags, indexed by their name attribute.
    const metas = {};
    const metaRe = /<meta\b([^>]*)>/gi;
    let m;
    let hasCharset = false;
    while ((m = metaRe.exec(page.html)) !== null) {
      const attrs = parseAttrs(m[1]);
      if ('charset' in attrs) hasCharset = true;
      if (attrs.name) metas[attrs.name.toLowerCase()] = attrs.content || '';
    }

    if (!hasCharset) {
      problems.push(page.rel + ' is missing <meta charset="…">');
    }
    if (!metas.viewport) {
      problems.push(page.rel + ' is missing <meta name="viewport">');
    } else if (metas.viewport.indexOf('width=device-width') === -1) {
      problems.push(page.rel + ' viewport "' + metas.viewport + '" does not set width=device-width');
    }
    if (!metas.description || metas.description.trim() === '') {
      problems.push(page.rel + ' is missing a non-empty <meta name="description">');
    }
  });

  assert.equal(problems.length, 0, report('Document head problems:', problems));
});

/* ------------------------------------------------------------------------
   (f) The service worker's CORE precache list matches the shipped assets
   ------------------------------------------------------------------------ */

// Files no page of the app ever asks for: only a link-preview crawler or a
// search engine reads them. Precaching them would make every visitor who
// installs the worker download them for nothing (the share image alone is
// ~140 KB, more than every portrait together), so they are the one named
// exception to "everything Hosting deploys", and CORE must not list them.
const CRAWLER_ONLY = {
  'img/og-image.png': 'the link-preview image, read by crawlers through og:image',
  'robots.txt': 'read by crawlers only',
  'sitemap.xml': 'read by crawlers only'
};

// Whole groups of files the worker does not precache, a megabyte and a half
// between them: what crawlers and the server read, a companion's own page,
// which is kept once somebody has opened it, the install icons, which the
// browser fetches itself when somebody installs the app, and the 404 page,
// which the host answers a wrong address with; offline the worker answers a
// page it has no copy of with a page of its own instead.
const LEFT_OUT = [
  { re: /^img\/share\/[a-z0-9-]+\.jpg$/, why: 'a link-preview image, read by crawlers' },
  { re: /^data\/voices\/[a-z0-9-]+\.json$/, why: 'what the server knows a companion by' },
  { re: COMPANION_PAGE, why: 'one companion\'s page, kept once it is opened' },
  // None until the owner's image key is in and the first face is chosen (docs/SERVER.md).
  { re: /^img\/faces\/[a-z0-9-]+\.jpg$/, why: 'what the server makes photos from', maybeNone: true },
  { re: /^img\/icons\/[a-z0-9-]+\.png$/, why: 'an install icon, fetched by the browser when somebody installs the app' },
  { re: /^404\.html$/, why: 'the page the host answers a wrong address with, online' }
];

/**
 * The paths a list in sw.js names, read by their quotes.
 * @param {string} sw the worker's source
 * @param {string} name 'CORE' or 'DEMO'
 * @returns {string[]|null} null when there is no such list
 */
function swList(sw, name) {
  const m = new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\];').exec(sw);
  if (!m) return null;
  const out = [];
  const entryRe = /'([^']+)'/g;
  let e;
  // Its comments hold apostrophes of their own, so they go first.
  const entries = m[1].replace(/^\s*\/\/.*$/gm, '');
  while ((e = entryRe.exec(entries)) !== null) out.push(e[1]);
  return out;
}

// Files only the old demo uses, which the companions' first visit must not download.
const DEMO_ONLY = [
  'swipe.html', 'auth.html', 'dashboard.html', 'profile.html', 'matches.html', 'settings.html', 'subscription.html',
  'js/firebase-config.js', 'js/auth-boot.js', 'js/text-direction.js', 'js/seed-data.js', 'js/data-store.js',
  'js/matching-engine.js', 'js/auth.js', 'js/app.js', 'js/dashboard.js', 'js/profile.js', 'js/matches.js',
  'js/settings.js', 'js/subscription.js'
];

test('(f) sw.js precaches the companions\' site, keeps the demo apart, and lists every shipped asset once', function () {
  const swPath = path.join(PUBLIC_DIR, 'sw.js');
  assert.ok(fs.existsSync(swPath), 'public/sw.js is missing');
  const sw = fs.readFileSync(swPath, 'utf8');
  const core = swList(sw, 'CORE');
  assert.ok(core, 'Could not find "const CORE = [...]" in public/sw.js');
  // The old matching demo is cached once somebody opens a page of it, not by
  // every visitor's first install: 48 of the 119 files the install downloaded,
  // 378 KB of its 688, were the demo's, for every visitor to the companions.
  const demo = swList(sw, 'DEMO');
  assert.ok(demo, 'Could not find "const DEMO = [...]" in public/sw.js');
  const listed = core.concat(demo);

  const problems = [];

  // Every listed asset must exist — a typo here caches nothing and fails the
  // install for the whole shell.
  listed.forEach(function (rel) {
    if (!fs.existsSync(path.join(PUBLIC_DIR, rel))) {
      problems.push('sw.js lists "' + rel + '" which does not exist in public/');
    }
  });

  // And every shipped asset must be listed — a site that silently skips a
  // page or script is not usable offline. The worker itself is excluded (the
  // browser manages its lifecycle; caching it would pin old versions).
  //
  // Everything Hosting deploys, not a list of directories and extensions: this
  // walked '', 'css' and 'js' for five extensions, so an image or font added in
  // its own folder shipped uncached with this check green. Measured: a
  // public/img/hero.png the landing page linked passed. Skipped here is what
  // firebase.json's "ignore" keeps off Hosting — dotfiles, node_modules and
  // *.test.js — because what is never deployed cannot be precached.
  const expected = [];
  const left = LEFT_OUT.map(function () { return 0; });
  (function walk(dir) {
    fs.readdirSync(path.join(PUBLIC_DIR, dir)).forEach(function (name) {
      const rel = dir ? dir + '/' + name : name;
      if (name.charAt(0) === '.' || name === 'node_modules' || /\.test\.js$/.test(name)) return;
      if (fs.statSync(path.join(PUBLIC_DIR, rel)).isDirectory()) { walk(rel); return; }
      if (rel === 'sw.js') return;
      if (Object.prototype.hasOwnProperty.call(CRAWLER_ONLY, rel)) return;
      const group = LEFT_OUT.findIndex(function (one) { return one.re.test(rel); });
      if (group !== -1) {
        left[group] += 1;
        if (listed.indexOf(rel) !== -1) {
          problems.push('sw.js lists "' + rel + '" (' + LEFT_OUT[group].why + '): an install would download it');
        }
        return;
      }
      expected.push(rel);
    });
  })('');
  // A group that names nothing any more is a hole waiting for a file.
  left.forEach(function (count, i) {
    if (!count && !LEFT_OUT[i].maybeNone) problems.push('LEFT_OUT names ' + LEFT_OUT[i].re + ', which matches nothing in public/: drop it');
  });
  // A walk that stopped finding things would pass by checking nothing.
  assert.ok(expected.length >= listed.length,
    'the walk of public/ found ' + expected.length + ' files, fewer than the ' + listed.length + ' sw.js lists');
  expected.forEach(function (rel) {
    if (listed.indexOf(rel) === -1) {
      problems.push('public/' + rel + ' is in neither CORE nor DEMO in sw.js — it will not be available offline');
    }
  });
  Object.keys(CRAWLER_ONLY).forEach(function (rel) {
    if (!fs.existsSync(path.join(PUBLIC_DIR, rel))) {
      problems.push('CRAWLER_ONLY names "' + rel + '", which is not in public/ any more: drop it from the list');
    }
    if (listed.indexOf(rel) !== -1) {
      problems.push('sw.js lists "' + rel + '" (' + CRAWLER_ONLY[rel] + '): an install would download it for nothing');
    }
  });

  // Every script and stylesheet a companion page loads is in CORE, so a first
  // visit opens any of them offline; and nothing of the demo's is, so a first
  // visit downloads none of it. A demo page's are in one list or the other.
  PAGES.forEach(function (page) {
    if (page.name === '404.html') return;
    const companion = COMPANION_PAGE.test(page.name) || Object.prototype.hasOwnProperty.call(SHELL_PAGES, page.name);
    const used = [];
    parseScripts(page.html).forEach(function (tag) {
      if (tag.attrs.src && !EXTERNAL_RE.test(tag.attrs.src)) used.push(tag.attrs.src.replace(/^(\.\.\/)+/, ''));
      if (tag.attrs['data-scripts']) loaderScripts(tag).forEach(function (src) { used.push(src); });
    });
    const re = /<link\b[^>]*rel="stylesheet"[^>]*>/gi;
    let m;
    while ((m = re.exec(page.html)) !== null) used.push(parseAttrs(m[0]).href.replace(/^(\.\.\/)+/, ''));
    used.forEach(function (rel) {
      if (companion && core.indexOf(rel) === -1) problems.push(page.rel + ' loads ' + rel + ', which CORE does not list');
      if (!companion && listed.indexOf(rel) === -1) problems.push(page.rel + ' loads ' + rel + ', which neither list names');
    });
  });
  core.forEach(function (rel) {
    if (demo.indexOf(rel) !== -1) problems.push('sw.js lists "' + rel + '" in CORE and in DEMO');
  });
  DEMO_ONLY.forEach(function (rel) {
    if (core.indexOf(rel) !== -1) problems.push('CORE lists the demo\'s ' + rel + ': every visitor\'s first install would download it');
  });

  assert.equal(problems.length, 0, report('Service worker precache problems:', problems));
});


test('(g) every glyph the stylesheets generate has alternative text', function () {
  // Generated content is read aloud, so a decorative glyph is noise and a
  // meaningful one needs words: the brand link was "♥ Zero Cost Dating", and a
  // missing plan feature was a bare "✕". Each glyph is declared twice — plain,
  // then with alternative text after the slash, which a browser that does not
  // know the form ignores (style.css explains, above .nav-brand::before). A
  // glyph declared only plainly fails here; '' alternative text is the honest
  // way to say "decoration".
  const problems = [];
  let glyphs = 0;
  ['style.css', 'components.css', 'companions.css'].forEach(function (name) {
    const css = fs.readFileSync(path.join(PUBLIC_DIR, 'css', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = rule.exec(css)) !== null) {
      const plain = /(?:^|[;\s])content\s*:\s*('(?:[^'\\\n]|\\.)+'|"(?:[^"\\\n]|\\.)+")\s*;/.exec(m[2]);
      if (!plain) continue;
      glyphs += 1;
      const literal = plain[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const alt = new RegExp('content\\s*:\\s*' + literal + '\\s*/\\s*(?:\'[^\'\\n]*\'|"[^"\\n]*")\\s*;');
      if (!alt.test(m[2])) {
        problems.push(name + ' ' + m[1].trim().replace(/\s+/g, ' ') + ': content ' + plain[1] +
          ' has no alternative text — add content: ' + plain[1] + " / '…'; after it");
      }
    }
  });
  // Fourteen today; a parser that stopped finding them would pass by checking nothing.
  assert.ok(glyphs >= 14, 'found only ' + glyphs + ' generated glyphs in the stylesheets');
  assert.equal(problems.length, 0, report('Generated glyphs a screen reader reads raw:', problems));
});

test('(h) every page that themes itself applies the stored theme from <head>, with app.js\'s key', function () {
  // A theme chosen in Settings is applied by app.js, at the end of the body,
  // and the body is painted before that runs: with dark chosen on a light OS,
  // settings painted light at 52ms and turned dark at 123ms. theme-boot.js
  // applies it from <head> instead, which only works on a page that loads it
  // there and blocking (a defer or async copy can run after the paint it is
  // there to precede), and only while it reads the key app.js writes and
  // knows every theme app.js offers. 404.html runs no script and follows the
  // OS alone. e2e/specs/06-layout.e2e.js watches the paint itself.
  const problems = [];
  PAGES.forEach(function (page) {
    const head = scriptsByPart(page.html).head;
    const minimal = Object.prototype.hasOwnProperty.call(MINIMAL_PAGES, page.name);
    // On 404.html only external scripts are counted, as (b) counts them
    // there: whether an inline body may exist on that page is (c)'s hash rule.
    const srcs = head.map(function (tag) { return tag.attrs.src || '<inline>'; })
      .filter(function (src) { return !minimal || src !== '<inline>'; });
    const expected = minimal ? [] : (shellTail(page.name) ? SHELL_HEAD_SCRIPTS : HEAD_SCRIPTS)
      .map(function (src) { return page.up + src; });
    if (srcs.join('|') !== expected.join('|')) {
      problems.push(page.rel + ' loads [' + srcs.join(', ') + '] in <head>; expected [' + expected.join(', ') + ']');
    }
    head.forEach(function (tag) {
      if ('defer' in tag.attrs || 'async' in tag.attrs) {
        problems.push(page.rel + ':' + lineAt(page.html, tag.index) + ' loads "' + tag.attrs.src +
          '" defer/async, so it may run after the first paint');
      }
    });
  });

  const app = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'app.js'), 'utf8');
  const boot = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'theme-boot.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const key = /const THEME_KEY = '([^']+)';/.exec(app);
  const themes = /const THEMES = \{([^}]*)\};/.exec(app);
  assert.ok(key && themes, 'app.js no longer declares `const THEME_KEY = \'…\';` and `const THEMES = { … };`');
  if (boot.indexOf("getItem('" + key[1] + "')") === -1) {
    problems.push('theme-boot.js does not read app.js\'s THEME_KEY, "' + key[1] + '"');
  }
  const offered = themes[1].split(',').map(function (entry) { return entry.split(':')[0].trim(); })
    .filter(function (name) { return name && name !== 'system'; });
  assert.ok(offered.length >= 2, 'found only ' + offered.length + ' themes besides system in app.js THEMES');
  offered.forEach(function (name) {
    if (boot.indexOf("'" + name + "'") === -1) {
      problems.push('theme-boot.js never applies "' + name + '", a theme app.js offers');
    }
  });

  assert.equal(problems.length, 0, report('The stored theme would miss the first paint:', problems));
});

test('the plans page arrives with a placeholder for each usage row subscription.js draws', function () {
  // subscription.html holds today's usage open with rows in the shape the
  // script draws, so the plan cards below are painted where they will stay
  // (the page explains, above #usage-list). The rows are written down twice,
  // here and as USAGE_ROWS, and a placeholder short of a row moves the cards
  // again by that row's height on every load.
  const html = blankHtmlComments(fs.readFileSync(path.join(PUBLIC_DIR, 'subscription.html'), 'utf8'));
  const start = html.indexOf('id="usage-list"');
  const end = html.indexOf('id="usage-reset"');
  assert.ok(start !== -1 && end > start, 'subscription.html has #usage-list followed by #usage-reset');
  const held = [];
  const row = /<div class="spread"><span>([^<]+)<\/span>/g;
  let m;
  const block = html.slice(start, end);
  while ((m = row.exec(block)) !== null) held.push(m[1]);

  const js = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'subscription.js'), 'utf8');
  const rows = /const USAGE_ROWS = \[([\s\S]*?)\];/.exec(js);
  assert.ok(rows, 'subscription.js declares `const USAGE_ROWS = [ … ];`');
  const drawn = [];
  const label = /label: '([^']+)'/g;
  while ((m = label.exec(rows[1])) !== null) drawn.push(m[1]);

  assert.ok(drawn.length > 0, 'found no labels in USAGE_ROWS');
  assert.deepEqual(held, drawn, 'the placeholder rows in subscription.html are not the rows USAGE_ROWS draws');
});

test('the matches list pane ships its cards visible and leaves the loading state to the stylesheet', function () {
  // A page and its scripts can come from two deploys: Hosting cached scripts
  // for an hour against pages it did not, and GitHub Pages still caches every
  // file for ten minutes. The conversation card once shipped `hidden` for the
  // new matches.js to reveal, and under the old one it never was: no
  // conversations, nothing to tap. .list-skeleton (components.css) holds the
  // cards back while the loading card shows, whichever script is running.
  const html = blankHtmlComments(fs.readFileSync(path.join(PUBLIC_DIR, 'matches.html'), 'utf8'));
  const classOf = function (id) {
    const tag = new RegExp('<[a-z]+\\b[^>]*\\bid="' + id + '"[^>]*>').exec(html);
    assert.ok(tag, 'matches.html has #' + id);
    const cls = /\bclass="([^"]*)"/.exec(tag[0]);
    return cls ? cls[1].split(/\s+/) : [];
  };
  assert.ok(classOf('list-loading').indexOf('list-skeleton') !== -1, '#list-loading is not a .list-skeleton');
  const card = classOf('conversations-card');
  assert.ok(card.indexOf('hidden') === -1,
    '#conversations-card ships hidden, so only a matches.js of the same deploy can ever show it');
  assert.ok(card.indexOf('list-after-load') !== -1,
    '#conversations-card is not a .list-after-load, so nothing keeps it back while the list loads');
});

/* ------------------------------------------------------------------------
   (i) What the pages tell a link preview, a home screen and a crawler

   None of this is seen by a visitor, which is why it went missing: a shared
   link showed no card, iOS had no icon to put on a home screen, and nothing
   told a search engine that the signed-in pages are not worth indexing. The
   PNGs are drawn by scripts/build-og-image.js; these checks read each one's
   real size out of its header rather than trusting the markup's word for it.
   ------------------------------------------------------------------------ */

/**
 * The header of a PNG file, read with plain Buffer work.
 * @param {string} file absolute path
 * @returns {{width:number, height:number, colorType:number, transparent:boolean, bytes:number}|null}
 *   null when the file is not a PNG. `transparent` is true when the image can
 *   hold a see-through pixel at all: an alpha channel, or a tRNS chunk.
 */
function pngInfo(file) {
  const png = fs.readFileSync(file);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (png.length < 33 || !png.subarray(0, 8).equals(signature) || png.toString('latin1', 12, 16) !== 'IHDR') {
    return null;
  }
  const colorType = png[25];
  let trns = false;
  for (let offset = 8; offset + 8 <= png.length; offset += 12 + png.readUInt32BE(offset)) {
    if (png.toString('latin1', offset + 4, offset + 8) === 'tRNS') trns = true;
  }
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    colorType: colorType,
    transparent: colorType === 4 || colorType === 6 || trns,
    bytes: png.length
  };
}

/**
 * What a link-preview picture is: a PNG (the demo's card) or a JPEG (the
 * companions', where a PNG of the same drawing is four times the size).
 * @param {string} file absolute path
 * @returns {{type:string,width:number,height:number,bytes:number}|null} null for anything else
 */
function imageInfo(file) {
  const png = pngInfo(file);
  if (png) return { type: 'image/png', width: png.width, height: png.height, bytes: png.bytes };
  const jpg = fs.readFileSync(file);
  if (jpg.length < 4 || jpg[0] !== 0xff || jpg[1] !== 0xd8) return null;
  // Segments, each with its length after its marker, up to the frame header.
  let offset = 2;
  while (offset + 9 < jpg.length && jpg[offset] === 0xff) {
    const marker = jpg[offset + 1];
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { type: 'image/jpeg', width: jpg.readUInt16BE(offset + 7), height: jpg.readUInt16BE(offset + 5), bytes: jpg.length };
    }
    offset += 2 + jpg.readUInt16BE(offset + 2);
  }
  return null;
}

/**
 * A page's <meta> tags, split by the attribute that names them: Open Graph
 * uses `property`, everything else (Twitter's included) uses `name`.
 * @param {string} html comment-blanked markup
 * @returns {{name:Object<string,string>, property:Object<string,string>}} content by key
 */
function metaTags(html) {
  const out = { name: {}, property: {} };
  const re = /<meta\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = parseAttrs(m[1]);
    if (attrs.name) out.name[attrs.name.toLowerCase()] = attrs.content || '';
    if (attrs.property) out.property[attrs.property.toLowerCase()] = attrs.content || '';
  }
  return out;
}

/**
 * The href of every <link> with a given rel.
 * @param {string} html comment-blanked markup
 * @param {string} rel e.g. 'canonical'
 * @returns {string[]} hrefs in source order
 */
function linkHrefs(html, rel) {
  const out = [];
  const re = /<link\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = parseAttrs(m[1]);
    if ((attrs.rel || '').toLowerCase().split(/\s+/).indexOf(rel) !== -1) out.push(attrs.href || '');
  }
  return out;
}

const LANDING = PAGES.find(function (page) { return page.name === 'index.html'; });

/**
 * The landing page's canonical URL: the production address that every
 * absolute URL in a preview or a crawler file has to live under.
 * @returns {URL} the canonical URL
 */
function canonicalUrl() {
  const hrefs = linkHrefs(LANDING.html, 'canonical');
  assert.equal(hrefs.length, 1, 'index.html should carry exactly one <link rel="canonical">, found ' + hrefs.length);
  assert.match(hrefs[0], /^https:\/\/[^/]+\/$/,
    'index.html\'s canonical URL must be the absolute https address of the site root, not "' + hrefs[0] + '"');
  return new URL(hrefs[0]);
}

/**
 * The file in public/ an absolute URL on the production host names.
 * @param {string} value the absolute URL
 * @param {string} where who said it, for the message
 * @returns {string} absolute path of the file, which exists
 */
function publicFileAt(value, where) {
  const site = canonicalUrl();
  let url;
  try {
    url = new URL(value);
  } catch (err) {
    assert.fail(where + ' "' + value + '" is not an absolute URL; crawlers do not resolve relative ones');
  }
  assert.equal(url.origin, site.origin, where + ' "' + value + '" is not on the canonical host ' + site.origin);
  assert.ok(url.pathname.indexOf(site.pathname) === 0 && !url.search && !url.hash,
    where + ' "' + value + '" is not a plain path under ' + site.href);
  const file = path.join(PUBLIC_DIR, decodeURIComponent(url.pathname.slice(site.pathname.length)));
  assert.ok(file.indexOf(PUBLIC_DIR + path.sep) === 0 && fs.existsSync(file) && fs.statSync(file).isFile(),
    where + ' "' + value + '" names ' + path.relative(ROOT, file) + ', which public/ does not hold');
  return file;
}

test('(i) the landing page gives link previews its own copy and a 1200x630 image that exists', function () {
  const site = canonicalUrl();
  const meta = metaTags(LANDING.html);
  const og = meta.property;
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(LANDING.html)[1].trim();

  assert.equal(og['og:url'], site.href, 'og:url is not the canonical URL');
  assert.equal(og['og:type'], 'website');
  assert.ok((og['og:site_name'] || '').trim(), 'og:site_name is missing');
  // One copy, said once: a preview that drifts from the page's own title and
  // description is a second voice nobody proofreads.
  assert.equal(og['og:title'], title, 'og:title is not the page\'s <title>');
  assert.equal(og['og:description'], meta.name.description, 'og:description is not the page\'s description');
  assert.equal(meta.name['twitter:card'], 'summary_large_image', 'twitter:card should ask for the large image');
  assert.equal(meta.name['twitter:title'], og['og:title'], 'twitter:title is not og:title');
  assert.equal(meta.name['twitter:description'], og['og:description'], 'twitter:description is not og:description');
  assert.equal(meta.name['twitter:image'], og['og:image'], 'twitter:image is not og:image');
  assert.ok((og['og:image:alt'] || '').trim(), 'og:image:alt is missing; the card is an image of text');

  // Every page that offers a preview offers one that is there and is what it
  // is said to be. A companion's page shows that companion, the demo keeps its
  // own card, and the rest show the companions together.
  const problems = [];
  let previews = 0;
  PAGES.forEach(function (page) {
    const other = metaTags(page.html);
    const say = function (what) { problems.push(page.rel + ' ' + what); };
    if (!other.property['og:image'] && !other.name['twitter:image']) return;
    previews += 1;
    const one = COMPANION_PAGE.exec(page.name);
    const wanted = one ? 'img/share/' + one[1] + '.jpg'
      : shellTail(page.name) ? 'img/share/companions.jpg' : 'img/og-image.png';
    if (other.property['og:image'] !== site.href + wanted) {
      say('og:image is "' + other.property['og:image'] + '", not ' + wanted);
      return;
    }
    const file = publicFileAt(other.property['og:image'], page.rel + ' og:image');
    const picture = imageInfo(file);
    if (!picture) { say('og:image is neither a PNG nor a JPEG'); return; }
    if (other.property['og:image:type'] !== picture.type) say('og:image:type is not ' + picture.type);
    // 1200x630 is the size Facebook, LinkedIn and X all crop the least.
    if (picture.width !== 1200 || picture.height !== 630) say('og:image is ' + picture.width + 'x' + picture.height + ', not 1200x630');
    if (other.property['og:image:width'] !== String(picture.width) || other.property['og:image:height'] !== String(picture.height)) {
      say('og:image:width/height do not state the image\'s real size');
    }
    // Some apps drop a preview they find slow, WhatsApp above all.
    if (picture.bytes > 200 * 1024) say('og:image is ' + Math.round(picture.bytes / 1024) + ' KB, over 200 KB');
    if (!(other.property['og:image:alt'] || '').trim()) say('has no og:image:alt; the card is an image of text');
    if (other.name['twitter:image'] && other.name['twitter:image'] !== other.property['og:image']) say('twitter:image is not its og:image');
    if (other.name['twitter:card'] !== 'summary_large_image') say('has no summary_large_image twitter:card');
    const own = linkHrefs(page.html, 'canonical');
    // The sign-in form is no use as a result, so it claims no address.
    if (page.name === 'auth.html' && !own.length) return;
    if (own.length !== 1 || own[0] !== other.property['og:url']) say('og:url is not its canonical URL');
    if (own[0] !== site.href + (page === LANDING ? '' : page.name)) say('canonical URL is "' + own[0] + '"');
  });
  assert.ok(previews >= 40, 'only ' + previews + ' pages offer a preview');
  assert.equal(problems.length, 0, report('Link previews:', problems));
});

test('(i) every page but 404\'s links an apple-touch-icon: a 180x180 PNG with no transparency', function () {
  // iOS ignores the manifest's icons and the SVG favicon; without this link
  // "Add to Home Screen" draws a screenshot of the page. It fills any
  // see-through pixel with black, so the icon has to be opaque.
  // 404.html is left out: it loads nothing relative at all, because it answers
  // nested paths where a relative href would resolve into the missing directory.
  const problems = [];
  PAGES.forEach(function (page) {
    if (Object.prototype.hasOwnProperty.call(MINIMAL_PAGES, page.name)) return;
    const hrefs = linkHrefs(page.html, 'apple-touch-icon');
    if (hrefs.length !== 1) {
      problems.push(page.rel + ' has ' + hrefs.length + ' <link rel="apple-touch-icon">, expected 1');
      return;
    }
    const href = hrefs[0];
    if (!href || href.charAt(0) === '/' || EXTERNAL_RE.test(href)) {
      problems.push(page.rel + ' apple-touch-icon "' + href + '" is not relative, so it breaks under a subpath');
      return;
    }
    const file = path.resolve(path.dirname(page.file), href);
    if (!fs.existsSync(file)) return; // check (a) reports the dead link
    const png = pngInfo(file);
    if (!png) problems.push(page.rel + ' apple-touch-icon ' + href + ' is not a PNG');
    else if (png.width !== 180 || png.height !== 180) problems.push(page.rel + ' apple-touch-icon is ' + png.width + 'x' + png.height + ', not 180x180');
    else if (png.transparent) problems.push(page.rel + ' apple-touch-icon can hold transparent pixels, which iOS paints black');
  });
  assert.equal(problems.length, 0, report('Home-screen icon problems:', problems));
});

test('(i) exactly the pages meant for one person ask search engines not to index them', function () {
  // The companion pages have no sign-in. Three of them hold nothing for
  // anyone else, whatever they are asked: a visitor's own chats, their own
  // account, and the owner's figures.
  const PERSONAL = ['account.html', 'chat.html', 'owner.html'];
  // And the page that answers every address that does not exist: as a result
  // it is no use to anybody, under whichever address it was found.
  const NOWHERE = ['404.html'];
  // Behind sign-in means the page's own script runs one of the auth guards,
  // which send a visitor with no session to auth.html. The set is read from
  // the scripts so it cannot drift from them, and the check runs both ways:
  // a noindex that reached the landing page would take the site out of search.
  const guarded = [];
  const problems = [];
  PAGES.forEach(function (page) {
    const own = path.join(PUBLIC_DIR, 'js', page.name.replace(/\.html$/, '.js'));
    const loadsOwn = pageScripts(page.html).indexOf('js/' + path.basename(own)) !== -1;
    const signedIn = loadsOwn && fs.existsSync(own) &&
      /ZC\.auth\.require(?:Auth|Profile)\(/.test(fs.readFileSync(own, 'utf8'));
    const behind = signedIn || PERSONAL.indexOf(page.name) !== -1 || NOWHERE.indexOf(page.name) !== -1;
    if (signedIn) guarded.push(page.name);
    const robots = metaTags(page.html).name.robots || '';
    const noindex = /(?:^|[\s,])noindex(?:$|[\s,])/i.test(robots);
    if (behind && !noindex) problems.push(page.rel + ' is ' + (signedIn || PERSONAL.indexOf(page.name) !== -1 ? 'for one person only' : 'the not-found page') + ' but has no <meta name="robots" content="noindex">');
    if (!behind && noindex) problems.push(page.rel + ' is public but says "' + robots + '"');
  });
  // Five today; a pattern that stopped matching the guards would pass by checking nothing.
  assert.ok(guarded.length >= 5, 'found only ' + guarded.length + ' pages behind sign-in: ' + guarded.join(', '));
  assert.equal(problems.length, 0, report('Robots meta problems:', problems));
});

test('(i) robots.txt lets every page be crawled and names a sitemap listing the public pages', function () {
  // Allowing everything is deliberate: a page a crawler may not fetch is a
  // page whose noindex it never reads, and could still be listed by its URL.
  const site = canonicalUrl();
  const robots = fs.readFileSync(path.join(PUBLIC_DIR, 'robots.txt'), 'utf8')
    .split('\n').map(function (line) { return line.replace(/#.*$/, '').trim(); }).filter(Boolean);
  const field = function (name) {
    return robots.filter(function (line) { return line.toLowerCase().indexOf(name + ':') === 0; })
      .map(function (line) { return line.slice(name.length + 1).trim(); });
  };
  assert.ok(field('user-agent').indexOf('*') !== -1, 'robots.txt has no "User-agent: *" group');
  assert.deepEqual(field('disallow').filter(Boolean), [], 'robots.txt disallows paths');

  const sitemaps = field('sitemap');
  assert.equal(sitemaps.length, 1, 'robots.txt should name one Sitemap, found ' + sitemaps.length);
  const file = publicFileAt(sitemaps[0], 'robots.txt Sitemap');
  const xml = fs.readFileSync(file, 'utf8');
  assert.match(xml, /<urlset\s+xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"/, 'the sitemap is not a sitemaps.org urlset');
  const locs = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/g;
  let m;
  while ((m = re.exec(xml)) !== null) locs.push(m[1]);
  // Every page anyone may find, and no other: those that ask not to be
  // indexed, the sign-in form and the error page are no use as a result.
  const wanted = PAGES.filter(function (page) {
    if (page.name === '404.html' || page.name === 'auth.html') return false;
    return !/noindex/i.test(metaTags(page.html).name.robots || '');
  }).map(function (page) { return site.href + (page === LANDING ? '' : page.name); });
  assert.ok(wanted.length >= 40, 'only ' + wanted.length + ' pages to list');
  assert.deepEqual(locs.slice().sort(), wanted.sort(), 'the sitemap does not list the pages it should');
});

/* ------------------------------------------------------------------------
   (j) A picture kept for a year has an address that changes with its bytes
   ------------------------------------------------------------------------ */

const crypto = require('node:crypto');
const IMAGE_FILE = /\.(?:jpg|jpeg|gif|png|svg|webp|avif|ico)$/;

/**
 * Every Cache-Control vercel.json gives one request, as Vercel picks its
 * header rules: the source matched against the path alone, then the rule's
 * `has` and `missing` conditions against the query. More than one value means
 * the answer hangs on which rule Vercel lets win, which the rules must not
 * leave to it.
 * @param {string} pathname e.g. '/img/people/maya-okonkwo-cut.svg'
 * @param {URLSearchParams} query the request's query
 * @returns {string[]} the distinct values
 */
function vercelCacheControl(pathname, query) {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const holds = function (c) {
    return c.type === 'query' && query.has(c.key) &&
      (c.value === undefined || new RegExp('^(?:' + c.value + ')$').test(query.get(c.key)));
  };
  const values = [];
  config.headers.forEach(function (rule) {
    if (!new RegExp('^' + rule.source + '$').test(pathname)) return;
    if (rule.has && !rule.has.every(holds)) return;
    if (rule.missing && rule.missing.some(holds)) return;
    rule.headers.forEach(function (h) {
      if (h.key.toLowerCase() === 'cache-control' && values.indexOf(h.value) === -1) values.push(h.value);
    });
  });
  return values;
}

/** What scripts/build-companions.js puts in `?v=`: the first eight hex digits of the file's SHA-256. */
function contentVersion(rel) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC_DIR, rel))).digest('hex').slice(0, 8);
}

test('(j) no picture is kept for a year unless its address carries the version of its bytes', function () {
  // vercel.json sent every picture `immutable` for a year, and the companions'
  // portraits were redrawn under the same names: a visitor who had seen one
  // kept the old face for a year, the service worker's network-first fetch
  // included, as it reads the same HTTP cache. A picture may be kept that long
  // only at an address that changes when its bytes do.
  const problems = [];
  const site = canonicalUrl();
  const check = function (where, url) {
    const values = vercelCacheControl(url.pathname, url.searchParams);
    const rel = decodeURIComponent(url.pathname.slice(1));
    const v = url.searchParams.get('v');
    if (values.length !== 1) {
      problems.push(where + ': ' + url.pathname + url.search + ' is given ' + values.length + ' Cache-Control values: ' + values.join(' | '));
      return;
    }
    if (/immutable/.test(values[0]) && v === null) {
      problems.push(where + ': ' + url.pathname + ' is sent "' + values[0] + '" with no version in its address');
    }
    if (v !== null && fs.existsSync(path.join(PUBLIC_DIR, rel)) && v !== contentVersion(rel)) {
      problems.push(where + ': ' + url.pathname + url.search + ' names version ' + v + ', but the file is ' + contentVersion(rel));
    }
  };

  // Every picture as an address names it with no version: what a script
  // builds at run time, the manifest's icons and the server's own requests.
  let files = 0;
  (function walk(dir) {
    fs.readdirSync(path.join(PUBLIC_DIR, dir)).forEach(function (name) {
      const rel = dir ? dir + '/' + name : name;
      if (fs.statSync(path.join(PUBLIC_DIR, rel)).isDirectory()) { walk(rel); return; }
      if (!IMAGE_FILE.test(name)) return;
      files += 1;
      check('public/' + rel + ' asked for by its name', new URL('/' + rel, 'https://example.test'));
    });
  })('');
  assert.ok(files >= 93, 'the walk found only ' + files + ' pictures');

  // Every picture a page names, by the address it names it at.
  let named = 0;
  PAGES.forEach(function (page) {
    const re = /\s(?:src|href|content)\s*=\s*"([^"]*)"/gi;
    let m;
    while ((m = re.exec(page.html)) !== null) {
      const value = m[1].trim();
      if (!IMAGE_FILE.test(value.split('#')[0].split('?')[0])) continue;
      if (EXTERNAL_RE.test(value) && value.indexOf(site.href) !== 0) continue;
      const url = new URL(value, 'https://example.test/' + page.name);
      const at = value.indexOf(site.href) === 0 ? new URL(value.slice(site.href.length), 'https://example.test/') : url;
      named += 1;
      check(page.rel + ':' + lineAt(page.html, m.index), at);
    }
  });
  assert.ok(named >= 200, 'the pages name only ' + named + ' pictures');

  // And every address utils.js builds while a page runs.
  const utils = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'utils.js'), 'utf8');
  const table = /const PORTRAIT_VERSIONS = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(utils);
  if (!table) {
    problems.push('public/js/utils.js has no PORTRAIT_VERSIONS table, so the portraits it names at run time carry no version');
  } else {
    let rows = 0;
    const row = /'([a-z0-9-]+)': '([0-9a-f]+)'/g;
    let r;
    while ((r = row.exec(table[1])) !== null) {
      rows += 1;
      check('public/js/utils.js PORTRAIT_VERSIONS', new URL('/img/people/' + r[1] + '.svg?v=' + r[2], 'https://example.test'));
    }
    if (rows !== fs.readdirSync(path.join(PUBLIC_DIR, 'img', 'people')).length) {
      problems.push('PORTRAIT_VERSIONS has ' + rows + ' rows for ' + fs.readdirSync(path.join(PUBLIC_DIR, 'img', 'people')).length + ' portraits');
    }
  }
  assert.equal(problems.length, 0, report('Pictures cached for a year at an address their bytes can change under:', problems));
});

/* ------------------------------------------------------------------------
   (k) Each companion page loads only the stylesheets it draws with
   ------------------------------------------------------------------------ */

// A stylesheet in <head> holds the first paint until it has arrived, so a
// page that uses none of one waits for it for nothing. components.css is the
// demo's (46.8 KB, 10.1 KB compressed), and a coverage run used none of it on
// the landing page, the browse page, a companion's page, the account, owner
// and legal pages, light or dark: taking it off measured 56 to 72 ms sooner
// to the first paint on each page tried. The chat draws its conversation with
// it, the plans page its plan cards, and create.js the list of companions
// somebody has made (.match-row), so those three keep it.
const COMPANION_STYLES = ['css/style.css', 'css/companions.css', 'css/people.css'];
const SHELL_STYLES = {
  'account.html': COMPANION_STYLES,
  'chat.html': ['css/style.css', 'css/components.css', 'css/companions.css', 'css/people.css'],
  'companions.html': COMPANION_STYLES,
  'create.html': ['css/style.css', 'css/components.css', 'css/companions.css', 'css/people.css'],
  'index.html': COMPANION_STYLES,
  'owner.html': COMPANION_STYLES,
  'plans.html': ['css/style.css', 'css/components.css', 'css/companions.css'],
  'privacy.html': ['css/style.css', 'css/companions.css'],
  'refunds.html': ['css/style.css', 'css/companions.css'],
  'safety.html': ['css/style.css', 'css/companions.css'],
  'terms.html': ['css/style.css', 'css/companions.css']
};

test('(k) each companion page loads only the stylesheets it draws with', function () {
  const problems = [];
  let checked = 0;
  PAGES.forEach(function (page) {
    const want = COMPANION_PAGE.test(page.name) ? COMPANION_STYLES : SHELL_STYLES[page.name];
    if (!want) return;
    checked += 1;
    const head = page.html.slice(0, page.html.indexOf('</head>'));
    const loaded = [];
    const re = /<link\b[^>]*>/gi;
    let m;
    while ((m = re.exec(head)) !== null) {
      const attrs = parseAttrs(m[0]);
      if (String(attrs.rel || '').toLowerCase() !== 'stylesheet') continue;
      loaded.push(path.relative(PUBLIC_DIR, path.resolve(path.dirname(page.file), attrs.href)).split(path.sep).join('/'));
    }
    if (loaded.join(' ') !== want.join(' ')) {
      problems.push(page.rel + ' loads ' + (loaded.join(', ') || 'no stylesheet') + ', not ' + want.join(', '));
    }
  });
  assert.equal(checked, Object.keys(SHELL_STYLES).length + 31, 'checked ' + checked + ' companion pages');
  assert.equal(problems.length, 0, report('A companion page loads a stylesheet it does not draw with, or misses one:', problems));
});
