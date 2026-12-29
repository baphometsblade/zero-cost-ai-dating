/* ==========================================================================
   Zero Cost AI Dating — CSP header/meta lockstep
   Firebase Hosting delivers the Content-Security-Policy as a response header
   (declared in firebase.json). GitHub Pages cannot set headers at all, so
   every page also carries the same policy in a <meta http-equiv> tag — and
   two copies of a policy drift apart unless something forces them together.
   This file is that something. The meta copy must equal the header value
   minus its frame-ancestors directive (browsers ignore frame-ancestors
   delivered via meta and log a warning; everything else in the policy is
   meta-legal), and it must sit before the first <link> and <script> in each
   page, because a CSP meta only governs the resources that come after it.
   Vercel, which hosts the live demo, never reads firebase.json and sends
   only the headers vercel.json declares, so the bottom of this file holds
   that third copy of the header set to firebase.json as well.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

/* ------------------------------------------------------------------------
   Tiny parsing helpers — string and regex work only, no dependencies
   ------------------------------------------------------------------------ */

/**
 * The Content-Security-Policy header value firebase.json declares, wherever
 * it sits in the hosting headers blocks.
 * @returns {string} the raw header value, or '' if none is declared
 */
function headerPolicy() {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
  const blocks = (config.hosting && config.hosting.headers) || [];
  for (let i = 0; i < blocks.length; i += 1) {
    const headers = blocks[i].headers || [];
    for (let j = 0; j < headers.length; j += 1) {
      if (headers[j].key === 'Content-Security-Policy') return headers[j].value;
    }
  }
  return '';
}

/**
 * What the meta copy of the policy must say: the header value with its
 * frame-ancestors directive dropped. Computed, not hard-coded, so a future
 * edit to firebase.json moves the expectation along with it.
 * @param {string} policy the raw header value
 * @returns {string} the policy as every <meta> tag must carry it
 */
function metaPolicy(policy) {
  return policy.split(';')
    .map(function (directive) { return directive.trim(); })
    .filter(function (directive) {
      return directive !== '' && !/^frame-ancestors\b/i.test(directive);
    })
    .join('; ');
}

/**
 * Blank out HTML comments while preserving every character offset, so tag
 * positions found in the blanked text still index into the real file.
 * @param {string} html source markup
 * @returns {string} markup with comment contents replaced by spaces
 */
function blankHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, function (block) {
    return block.replace(/[^\n]/g, ' ');
  });
}

/**
 * Parse an HTML attribute list into a plain object. Values may be double
 * quoted, single quoted or bare; valueless attributes map to ''.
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
 * Every CSP <meta> tag in a document, with its offset.
 * @param {string} html comment-blanked markup
 * @returns {Array<{content:string,index:number}>} matches in source order
 */
function cspMetas(html) {
  const out = [];
  const re = /<meta\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = parseAttrs(m[1]);
    if ((attrs['http-equiv'] || '').toLowerCase() === 'content-security-policy') {
      out.push({ content: attrs.content || '', index: m.index });
    }
  }
  return out;
}

/**
 * Load every page in public/ once, so each check re-reads nothing.
 * @returns {Array<{rel:string,html:string}>} pages, comments blanked
 */
function loadPages() {
  const nested = fs.readdirSync(path.join(PUBLIC_DIR, 'companions'))
    .map(function (name) { return 'companions/' + name; });
  return fs.readdirSync(PUBLIC_DIR).concat(nested)
    .filter(function (name) { return name.endsWith('.html'); })
    .sort()
    .map(function (name) {
      const raw = fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8');
      return { rel: 'public/' + name, html: blankHtmlComments(raw) };
    });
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
const HEADER = headerPolicy();
const EXPECTED = metaPolicy(HEADER);

/* ------------------------------------------------------------------------
   The checks
   ------------------------------------------------------------------------ */

test('firebase.json still declares the Content-Security-Policy header', function () {
  // If the header disappears, the meta copies in public/*.html would quietly
  // become the only policy — that must be a deliberate decision, not a drift.
  assert.notEqual(HEADER, '', 'firebase.json declares no Content-Security-Policy header');
  assert.notEqual(EXPECTED, '', 'the CSP header holds nothing deliverable via <meta>');
});

test('every page carries exactly one CSP meta equal to the header minus frame-ancestors', function () {
  const problems = [];

  PAGES.forEach(function (page) {
    const metas = cspMetas(page.html);
    if (metas.length !== 1) {
      problems.push(page.rel + ' has ' + metas.length + ' CSP meta tags; expected exactly 1');
      return;
    }
    if (metas[0].content !== EXPECTED) {
      problems.push(page.rel + ' CSP meta says\n      "' + metas[0].content +
        '"\n    but firebase.json (minus frame-ancestors) says\n      "' + EXPECTED + '"');
    }
  });

  assert.equal(problems.length, 0, report('CSP meta tags out of lockstep with firebase.json:', problems));
});

test('the CSP meta precedes the first <link> and the first <script>', function () {
  // A CSP meta governs only what comes after it, so a stylesheet or script
  // above it would load ungoverned — silently, and only on GitHub Pages.
  const problems = [];

  PAGES.forEach(function (page) {
    const metas = cspMetas(page.html);
    if (metas.length !== 1) return; // already reported above

    const firstLink = /<link\b/i.exec(page.html);
    const firstScript = /<script\b/i.exec(page.html);
    if (firstLink && firstLink.index < metas[0].index) {
      problems.push(page.rel + ' has a <link> before the CSP meta — it loads ungoverned');
    }
    if (firstScript && firstScript.index < metas[0].index) {
      problems.push(page.rel + ' has a <script> before the CSP meta — it loads ungoverned');
    }
  });

  assert.equal(problems.length, 0, report('Resources loading before the CSP meta:', problems));
});

test('connect-src allows only what the three Firebase SDKs the pages load can contact', function () {
  // The lockstep checks above make the nine copies agree; they have no opinion
  // on what the policy allows. This one does. connect-src is the directive an
  // injected script would exfiltrate through, so each source in it has to be
  // one the shipped code actually connects to — and a new one is a deliberate
  // line here, with its reason, rather than a quiet widening of the policy.
  //
  // What the SDKs contact was measured, not assumed. firebase-app, -auth and
  // -firestore-compat 10.12.2, driven in a browser through sign-in, token
  // refresh, password reset, a read, a listener and a write, fetched from
  // identitytoolkit, securetoken and firestore on googleapis.com and from no
  // other host. A Google popup needs a real project to get far, but its
  // handler runs in the authDomain's own window and frame (frame-src, not
  // this directive) and it ends in an identitytoolkit call. None of the three
  // bundles names firebaseio.com: that is Realtime Database, whose SDK no page
  // loads, so its https:// and wss:// wildcards are not allowed here.
  const ALLOWED = {
    "'self'": 'the page\'s own origin, which is also how e2e reaches the emulators',
    'https://*.googleapis.com': 'Google API hosts, the three below among them',
    'https://identitytoolkit.googleapis.com': 'Firebase Auth: sign-in, account lookup, password reset',
    'https://securetoken.googleapis.com': 'Firebase Auth: ID-token refresh',
    'https://firestore.googleapis.com': 'Firestore reads, writes and listeners'
  };
  const directive = HEADER.split(';')
    .map(function (part) { return part.trim(); })
    .filter(function (part) { return /^connect-src\s/i.test(part); });
  assert.equal(directive.length, 1, 'expected exactly one connect-src directive in firebase.json, found ' + directive.length);

  const sources = directive[0].split(/\s+/).slice(1);
  const unexplained = sources.filter(function (source) { return !Object.prototype.hasOwnProperty.call(ALLOWED, source); });
  assert.deepEqual(unexplained, [],
    report('connect-src allows sources nothing in this app connects to:', unexplained));
});

/* ------------------------------------------------------------------------
   vercel.json: the same headers, from a third copy
   ------------------------------------------------------------------------
   Vercel never reads firebase.json. It serves public/ from the Git
   integration and sends only the headers vercel.json declares, so before that
   file existed the live Vercel site sent none of them: no nosniff, no
   Referrer-Policy, no Permissions-Policy, and a CSP that arrived only as the
   meta copy, which cannot carry frame-ancestors, so any site could frame the
   app. vercel.json is a third copy of the header set, and the checks below
   hold it to the first the same way the checks above hold the second.

   The two files name paths differently (firebase.json in globs, vercel.json
   in path-to-regexp), so the copies are not compared as text. Each file's
   rules are run against the paths the site serves, and every path has to
   come out with the same headers from both. Each matcher understands only
   the syntax its file uses today and throws on anything else, so a rule
   written in syntax it does not know fails loudly instead of quietly
   matching nothing. */

/** Escape one literal string for use inside a RegExp. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/**
 * A firebase.json header source as a RegExp: `**` crosses slashes, `*` and
 * `?` do not, `@(a|b)` is one of a list of literal alternatives.
 * @param {string} glob the source as firebase.json writes it
 * @returns {RegExp} anchored at both ends
 */
function firebaseSourceRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i += 1;
    } else if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '@' && glob[i + 1] === '(') {
      const close = glob.indexOf(')', i);
      const alternatives = close === -1 ? [] : glob.slice(i + 2, close).split('|');
      if (close === -1 || alternatives.some(function (alt) { return /[*?@!+()[\]{}]/.test(alt); })) {
        throw new Error('firebase.json source "' + glob + '" uses glob syntax this check cannot read');
      }
      re += '(?:' + alternatives.map(escapeRegExp).join('|') + ')';
      i = close;
    } else if (/[!+()[\]{}]/.test(c)) {
      throw new Error('firebase.json source "' + glob + '" uses glob syntax this check cannot read');
    } else {
      re += escapeRegExp(c);
    }
  }
  return new RegExp('^' + re + '$');
}

/**
 * A vercel.json header source as a RegExp: literal characters, `\x` for a
 * literal x, and `( … )` groups whose contents are a regular expression,
 * which is the part of path-to-regexp that file uses. Named parameters
 * (`:path*`) and modifiers outside a group throw.
 * @param {string} source the source as vercel.json writes it
 * @returns {RegExp} anchored at both ends
 */
function vercelSourceRegExp(source) {
  let re = '';
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (c === '\\' && i + 1 < source.length) {
      re += escapeRegExp(source[i + 1]);
      i += 1;
    } else if (c === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < source.length && depth > 0) {
        if (source[j] === '\\') j += 1;
        else if (source[j] === '(') depth += 1;
        else if (source[j] === ')') depth -= 1;
        j += 1;
      }
      if (depth !== 0) throw new Error('vercel.json source "' + source + '" has an unclosed group');
      re += '(' + source.slice(i + 1, j - 1) + ')';
      i = j - 1;
    } else if (/[:*+?{}[\]|)]/.test(c)) {
      throw new Error('vercel.json source "' + source + '" uses path syntax this check cannot read');
    } else {
      re += escapeRegExp(c);
    }
  }
  return new RegExp('^' + re + '$');
}

/**
 * The headers a list of rules sends for one request path, plus any header a
 * path is given two different values for. Neither host's precedence between
 * two matching rules has to be modelled, because a path that gets two values
 * is reported as a problem in its own right.
 *
 * The path is asked for with no query, as both hosts are compared on what
 * they send for the same address. A vercel.json rule may also hang on the
 * query (`has` and `missing`): a picture whose address carries `?v=` is kept
 * for a year there, which Firebase Hosting cannot match on, so a rule that
 * needs a query is left out here and one that needs it missing is kept.
 * @param {Array<{source:string,headers:Array<{key:string,value:string}>}>} rules
 * @param {function(string):RegExp} toRegExp the file's source syntax
 * @param {string} urlPath the request path
 * @returns {{headers:Object<string,string>, clashes:string[], matched:number[]}}
 */
function headersFor(rules, toRegExp, urlPath) {
  const headers = {};
  const clashes = [];
  const matched = [];
  rules.forEach(function (rule, index) {
    if (!toRegExp(rule.source).test(urlPath)) return;
    if ((rule.has || []).some(function (c) { return c.type === 'query'; })) return;
    matched.push(index);
    (rule.headers || []).forEach(function (header) {
      const key = header.key.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(headers, key) && headers[key] !== header.value) {
        clashes.push(urlPath + ' gets two values for ' + header.key);
      }
      headers[key] = header.value;
    });
  });
  return { headers: headers, clashes: clashes, matched: matched };
}

const FIREBASE_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
const VERCEL_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const FIREBASE_RULES = FIREBASE_CONFIG.hosting.headers || [];
const VERCEL_RULES = VERCEL_CONFIG.headers || [];

/** Every file under public/, as the request path that fetches it. */
function servedFilePaths() {
  const out = [];
  (function walk(dir) {
    fs.readdirSync(path.join(PUBLIC_DIR, dir)).sort().forEach(function (name) {
      const rel = dir ? dir + '/' + name : name;
      if (fs.statSync(path.join(PUBLIC_DIR, rel)).isDirectory()) walk(rel);
      else out.push('/' + rel);
    });
  })('');
  return out;
}

// The paths both files are judged on: the root, every file the site ships,
// and one made-up path for each kind of file it does not ship yet (a font, an
// image type with no file, a page in a folder) plus one that 404s, so that no
// rule escapes the comparison by matching nothing real. All lower case and
// with no trailing slash, where the two hosts' matching rules agree.
const SERVED_PATHS = ['/'].concat(servedFilePaths(), [
  '/no-such-page',
  '/nested/page.html',
  '/img/probe.png',
  '/img/probe.webp',
  '/fonts/probe.woff2',
  '/fonts/probe.ttf'
]);

// The extensionless page paths Firebase Hosting answers because firebase.json
// turns on cleanUrls. vercel.json leaves cleanUrls off, so Vercel answers
// these with its 404, or for a companion with a redirect to the page, and they
// are compared only if that ever changes.
const CLEAN_PATHS = PAGES
  .map(function (page) { return page.rel.slice('public'.length, -'.html'.length); });

test('vercel.json sends every header firebase.json sends, on every path Vercel serves', function () {
  assert.equal(VERCEL_CONFIG.outputDirectory, FIREBASE_CONFIG.hosting.public,
    'vercel.json serves "' + VERCEL_CONFIG.outputDirectory + '" but firebase.json serves "' +
    FIREBASE_CONFIG.hosting.public + '"');

  const paths = VERCEL_CONFIG.cleanUrls ? SERVED_PATHS.concat(CLEAN_PATHS) : SERVED_PATHS;
  const problems = [];
  const firebaseUsed = {};
  const vercelUsed = {};

  paths.forEach(function (urlPath) {
    const firebase = headersFor(FIREBASE_RULES, firebaseSourceRegExp, urlPath);
    const vercel = headersFor(VERCEL_RULES, vercelSourceRegExp, urlPath);
    firebase.matched.forEach(function (i) { firebaseUsed[i] = true; });
    vercel.matched.forEach(function (i) { vercelUsed[i] = true; });

    const keys = Object.keys(firebase.headers).concat(Object.keys(vercel.headers))
      .filter(function (key, i, all) { return all.indexOf(key) === i; })
      .sort();
    keys.forEach(function (key) {
      const want = firebase.headers[key];
      const got = vercel.headers[key];
      if (want === got) return;
      problems.push(urlPath + ' ' + key + ': firebase.json sends ' +
        (want === undefined ? 'nothing' : '"' + want + '"') + ', vercel.json sends ' +
        (got === undefined ? 'nothing' : '"' + got + '"'));
    });
  });

  // A rule that matches none of the paths is either mistyped or dead, and
  // either way this comparison never looked at it. The one exception is a
  // firebase.json rule that applies only to clean URLs while Vercel has none.
  VERCEL_RULES.forEach(function (rule, i) {
    const onQuery = (rule.has || []).some(function (c) { return c.type === 'query'; });
    if (!vercelUsed[i] && !onQuery) problems.push('vercel.json rule "' + rule.source + '" matches none of the paths checked');
  });
  FIREBASE_RULES.forEach(function (rule, i) {
    if (firebaseUsed[i]) return;
    const cleanOnly = !VERCEL_CONFIG.cleanUrls && CLEAN_PATHS.some(function (urlPath) {
      return firebaseSourceRegExp(rule.source).test(urlPath);
    });
    if (!cleanOnly) problems.push('firebase.json rule "' + rule.source + '" matches none of the paths checked');
  });

  assert.ok(paths.length > CLEAN_PATHS.length, 'found too few paths under public/ to compare');
  assert.equal(problems.length, 0, report('vercel.json and firebase.json disagree:', problems));
});

test('neither firebase.json nor vercel.json gives one path two values for a header', function () {
  // Two matching rules that set one header differently leave the answer to
  // each host's precedence rules, which differ and which the check above
  // does not model. Ruling the case out keeps that check honest.
  const clashes = [];
  SERVED_PATHS.concat(CLEAN_PATHS).forEach(function (urlPath) {
    headersFor(FIREBASE_RULES, firebaseSourceRegExp, urlPath).clashes.forEach(function (clash) {
      clashes.push('firebase.json: ' + clash);
    });
    headersFor(VERCEL_RULES, vercelSourceRegExp, urlPath).clashes.forEach(function (clash) {
      clashes.push('vercel.json: ' + clash);
    });
  });
  assert.equal(clashes.length, 0, report('One path, two values for one header:', clashes));
});

test('firebase.json has every page checked before it is reused, by its clean address too', function () {
  // Hosting serves a page at its clean address, which the rule for *.html does
  // not match, so each folder with pages in it needs a rule of its own. One
  // that has none is kept by a browser for as long as Hosting's default says,
  // and is then read beside newer scripts.
  const kept = CLEAN_PATHS.filter(function (urlPath) {
    return headersFor(FIREBASE_RULES, firebaseSourceRegExp, urlPath).headers['cache-control'] !== 'no-cache';
  });
  assert.deepEqual(kept, [], report('Pages firebase.json does not send no-cache with:', kept));
});

/* ------------------------------------------------------------------------
   Redirects, for an address inside /companions/ that is not a page
   ------------------------------------------------------------------------
   The 404 page's links are relative, and its script puts them right only for
   somebody who has been here before. A shared link brings people who have not,
   and inside a folder every one of those links is another 404. Both hosts look
   at redirects before files, so one that is too wide would take a real page
   off the site. These read the files as written: what each host makes of them
   can only be seen on the host. */

/**
 * Where vercel.json sends a path. A named group, `:uid([a-z-]+)`, is that
 * group with a name for the destination to use.
 * @param {string} urlPath the request path
 * @returns {string|null} null when nothing sends it anywhere
 */
function vercelRedirect(urlPath) {
  for (const rule of VERCEL_CONFIG.redirects || []) {
    const names = [];
    const source = rule.source.replace(/:(\w+)(?=\()/g, function (whole, name) { names.push(name); return ''; });
    const found = vercelSourceRegExp(source).exec(urlPath);
    if (found) return rule.destination.replace(/:(\w+)/g, function (whole, name) { return found[names.indexOf(name) + 1]; });
  }
  return null;
}

/** The same for firebase.json, whose one kind of rule is a regular expression and `:1`. */
function firebaseRedirect(urlPath) {
  for (const rule of FIREBASE_CONFIG.hosting.redirects || []) {
    const found = new RegExp(rule.regex).exec(urlPath);
    if (found) return rule.destination.replace(/:(\d)/g, function (whole, n) { return found[Number(n)]; });
  }
  return null;
}

test('no redirect catches a file the site serves, or leads to another redirect', function () {
  const problems = [];
  const served = ['/'].concat(servedFilePaths());
  served.forEach(function (urlPath) {
    const to = vercelRedirect(urlPath);
    if (to) problems.push('vercel.json sends ' + urlPath + ' to ' + to);
  });
  // Hosting serves pages at both addresses, and answers the .html one with the other.
  served.concat(CLEAN_PATHS).forEach(function (urlPath) {
    const to = firebaseRedirect(urlPath);
    if (to) problems.push('firebase.json sends ' + urlPath + ' to ' + to);
  });
  assert.equal(problems.length, 0, report('Real pages redirected away:', problems));
});

test('a companion\'s address with .html left off reaches the page on Vercel', function () {
  // Firebase Hosting answers these itself, with cleanUrls and trailingSlash. A
  // redirect to the .html there would go round for ever.
  assert.equal(vercelRedirect('/companions'), '/companions.html');
  assert.equal(vercelRedirect('/companions/'), '/companions.html');
  const inside = CLEAN_PATHS.filter(function (urlPath) { return urlPath.startsWith('/companions/'); });
  assert.ok(inside.length > 0, 'found no pages under public/companions/');
  inside.forEach(function (urlPath) {
    assert.equal(vercelRedirect(urlPath), urlPath + '.html');
    assert.equal(vercelRedirect(urlPath + '/'), urlPath + '.html');
  });
});

test('every link on the 404 page works when it is shown inside /companions/', function () {
  const page = PAGES.find(function (one) { return one.rel === 'public/404.html'; });
  const links = Array.from(page.html.matchAll(/<a\b([^>]*)>/g), function (m) { return parseAttrs(m[1]).href; });
  assert.ok(links.length > 0, 'found no links on public/404.html');
  const served = servedFilePaths();
  links.forEach(function (href) {
    const from = new URL(href, 'https://site.example/companions/nobody.html').pathname;
    const onVercel = vercelRedirect(from);
    assert.ok(served.includes(onVercel), 'vercel.json sends ' + from + ' to ' + onVercel + ', which is not a page');
    const onFirebase = firebaseRedirect(from);
    assert.ok(served.includes(onFirebase + '.html'), 'firebase.json sends ' + from + ' to ' + onFirebase + ', which is not a page');
  });
});
