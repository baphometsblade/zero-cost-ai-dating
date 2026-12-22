/* ==========================================================================
   Zero Cost AI Dating — what the pages decide before their first paint

   Two scripts run before the body is painted so that nothing on the sign-in
   page moves once it is on screen. firebase-config.js runs from <head>: it
   marks <html data-backend> with the backend the page is about to try, adds
   the Firebase SDK's tags only when that backend is Firebase, and leaves the
   mode itself undecided until something reads it, because in <head> the SDK
   has not run yet. And auth-boot.js runs under the sign-in page's heading:
   for a sign-up link it writes the sign-up heading and marks the sign-up
   form before the card is parsed.

   Then loader.js, the one tag at the end of every page's body, which adds
   the page's own scripts the way firebase-config.js adds the SDK's, so they
   run in order after it.

   Each is run here in a bare VM context with just enough of a document to
   watch what it sets, and nothing else of the app.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'firebase-config.js'), 'utf8');
const AUTH_BOOT_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'auth-boot.js'), 'utf8');
const AUTH_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'auth.js'), 'utf8');
const LOADER_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'loader.js'), 'utf8');

/** The compat SDK's three files, in the order they have to run. */
const SDK_ORDER = [/\/firebase-app-compat\.js$/, /\/firebase-auth-compat\.js$/, /\/firebase-firestore-compat\.js$/];

/** A config that passes firebase-config.js's "looks real" test. */
const SAVED = {
  apiKey: 'AIzaSyTestOnlyNotARealKey00000000000000',
  authDomain: 'zc-boot-test.firebaseapp.com',
  projectId: 'zc-boot-test',
  appId: '1:123:web:abc'
};

/**
 * An element that records its attributes and text, as much of one as these
 * scripts touch.
 * @returns {Object}
 */
function fakeElement() {
  const attrs = {};
  const element = {
    attrs: attrs,
    textContent: '',
    children: [],
    setAttribute: function (name, value) { attrs[name] = String(value); },
    getAttribute: function (name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    removeAttribute: function (name) { delete attrs[name]; },
    appendChild: function (child) { element.children.push(child); child.parentNode = element; return child; }
  };
  return element;
}

/**
 * What a script tag added from a script was set to, in the order added.
 * @param {Object} parent the element they were appended to
 * @returns {Array<{src:string, async:*, crossOrigin:*}>}
 */
function added(parent) {
  return parent.children.map(function (tag) {
    return { src: tag.src, async: tag.async, crossOrigin: tag.crossOrigin };
  });
}

/**
 * A page's global scope, still parsing, with an optional config saved in
 * Settings and an optional URL query.
 * @param {Object} [opts]
 * @param {Object} [opts.saved] config stored under zc.firebaseConfig
 * @param {string} [opts.search] location.search
 * @param {Object} [opts.byId] elements getElementById can find
 * @returns {Object} the VM context, with `info` collecting console.info lines
 */
function page(opts) {
  const options = opts || {};
  const store = {};
  if (options.saved) store['zc.firebaseConfig'] = JSON.stringify(options.saved);
  const html = fakeElement();
  const head = fakeElement();
  const body = fakeElement();
  const byId = options.byId || {};
  const info = [];
  const errors = [];
  const context = {
    info: info,
    errors: errors,
    console: {
      info: function (line) { info.push(line); },
      warn: function () {},
      error: function (line) { errors.push(String(line)); }
    },
    localStorage: {
      getItem: function (key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
      setItem: function (key, value) { store[key] = String(value); }
    },
    location: { search: options.search || '' },
    URLSearchParams: URLSearchParams,
    document: {
      readyState: 'loading',
      documentElement: html,
      head: head,
      body: body,
      currentScript: options.currentScript || null,
      listeners: [],
      addEventListener: function (type, fn, capture) {
        context.document.listeners.push({ type: type, fn: fn, capture: capture === true });
      },
      getElementById: function (id) { return byId[id] || null; },
      createElement: function (name) {
        const element = fakeElement();
        element.tagName = String(name).toUpperCase();
        return element;
      }
    }
  };
  context.window = context;
  vm.createContext(context);
  return context;
}

/**
 * The compat SDK as far as firebase-config.js uses it, counting initializeApp.
 * @returns {Object}
 */
function fakeSdk() {
  const sdk = {
    apps: [],
    calls: [],
    initializeApp: function (config) {
      sdk.calls.push(config);
      const app = { name: '[DEFAULT]' };
      sdk.apps.push(app);
      return app;
    },
    app: function () { return sdk.apps[0]; },
    auth: function () { return { kind: 'auth' }; },
    firestore: function () { return { kind: 'firestore' }; }
  };
  return sdk;
}

test('with no Firebase config the page is marked demo from <head>, and stays demo', function () {
  const ctx = page();
  vm.runInContext(CONFIG_SRC, ctx);
  assert.equal(ctx.document.documentElement.getAttribute('data-backend'), 'demo');
  // Demo mode never uses the SDK, so it never downloads it.
  assert.deepEqual(added(ctx.document.head), [], 'demo mode added tags for the Firebase SDK');
  assert.equal(ctx.ZC.config.mode, 'demo');
  assert.equal(ctx.ZC.firebase, null);
  assert.equal(ctx.ZC.config.isConfigured, false);
  assert.equal(ctx.document.documentElement.getAttribute('data-backend'), 'demo');
});

test('a saved config marks the page firebase before the SDK loads, and the mode waits for a read', function () {
  const ctx = page({ saved: SAVED });
  vm.runInContext(CONFIG_SRC, ctx);
  // In <head>: the SDK has not run, and nothing has been decided.
  assert.equal(ctx.document.documentElement.getAttribute('data-backend'), 'firebase');
  assert.deepEqual(ctx.info, [], 'the mode was decided (and logged) while the file ran, before the SDK could load');

  // The SDK's tags run, then a later script reads.
  const sdk = fakeSdk();
  ctx.firebase = sdk;
  assert.equal(ctx.ZC.config.mode, 'firebase');
  assert.equal(ctx.ZC.config.isConfigured, true);
  assert.deepEqual(Object.keys(ctx.ZC.firebase).sort(), ['app', 'auth', 'db']);
  assert.equal(sdk.calls.length, 1);
  assert.equal(sdk.calls[0].projectId, SAVED.projectId);

  // Read again, every way: still one app.
  void ctx.ZC.config.mode;
  void ctx.ZC.firebase;
  void ctx.ZC.config.isConfigured;
  assert.equal(sdk.calls.length, 1, 'initializeApp ran once per read instead of once per page');
  assert.equal(ctx.info.length, 1, 'the boot line was logged more than once');
});

test('a saved config whose SDK never arrives lands in demo mode and corrects the mark', function () {
  const ctx = page({ saved: SAVED });
  vm.runInContext(CONFIG_SRC, ctx);
  assert.equal(ctx.document.documentElement.getAttribute('data-backend'), 'firebase');
  assert.equal(ctx.ZC.config.mode, 'demo');
  assert.equal(ctx.ZC.firebase, null);
  // Otherwise the demo-only notices stay hidden on a page that is in demo mode.
  assert.equal(ctx.document.documentElement.getAttribute('data-backend'), 'demo');
});

test('a real config fetches the SDK from <head>, in the order it runs, without holding up the page', function () {
  const ctx = page({ saved: SAVED });
  vm.runInContext(CONFIG_SRC, ctx);
  const tags = added(ctx.document.head);
  assert.equal(tags.length, SDK_ORDER.length, 'expected the SDK\'s ' + SDK_ORDER.length + ' files, got ' + JSON.stringify(tags));
  tags.forEach(function (tag, i) {
    assert.match(tag.src, /^https:\/\/www\.gstatic\.com\/firebasejs\/\d+\.\d+\.\d+\//, 'tag ' + (i + 1));
    assert.match(tag.src, SDK_ORDER[i], 'tag ' + (i + 1) + ' is out of order');
    // async = false: run in the order added, ahead of the page's scripts,
    // which loader.js adds the same way after them.
    assert.equal(tag.async, false, tag.src + ' would run whenever it arrived, perhaps after the page\'s scripts');
    assert.equal(tag.crossOrigin, 'anonymous', tag.src);
  });
  assert.ok(ctx.document.head.children.every(function (tag) { return tag.tagName === 'SCRIPT'; }));
});

test('loading the file twice does not decide the mode before the SDK has loaded, or fetch it twice', function () {
  const ctx = page({ saved: SAVED });
  vm.runInContext(CONFIG_SRC, ctx);
  vm.runInContext(CONFIG_SRC, ctx);
  assert.equal(added(ctx.document.head).length, SDK_ORDER.length, 'the second copy fetched the SDK again');
  const sdk = fakeSdk();
  ctx.firebase = sdk;
  assert.equal(ctx.ZC.config.mode, 'firebase');
  assert.equal(sdk.calls.length, 1);
});

/**
 * A page at its loader.js tag: the tag, in the body, with data-scripts.
 * @param {string|null} names the data-scripts value, or null for none
 * @returns {Object} the VM context, with `loader` the tag
 */
function atLoader(names) {
  const loader = fakeElement();
  if (names !== null) loader.setAttribute('data-scripts', names);
  const ctx = page({ currentScript: loader });
  ctx.document.body.appendChild(loader);
  ctx.loader = loader;
  return ctx;
}

test('loader.js runs the page\'s scripts in the order named, after anything added before them', function () {
  const ctx = atLoader('js/utils.js js/seed-data.js\n  js/data-store.js js/app.js js/dashboard.js');
  vm.runInContext(LOADER_SRC, ctx);
  assert.deepEqual(added(ctx.document.body).slice(1), [
    { src: 'js/utils.js', async: false, crossOrigin: undefined },
    { src: 'js/seed-data.js', async: false, crossOrigin: undefined },
    { src: 'js/data-store.js', async: false, crossOrigin: undefined },
    { src: 'js/app.js', async: false, crossOrigin: undefined },
    { src: 'js/dashboard.js', async: false, crossOrigin: undefined }
  ]);
  assert.deepEqual(ctx.errors, []);
  // It reads nothing of the app: the mode is firebase-config.js's to decide,
  // on first read, and that read has to come after the SDK has run.
  assert.equal(ctx.ZC, undefined);
});

test('loader.js runs nothing but a script in js/, and says so', function () {
  const ctx = atLoader('js/utils.js https://example.com/x.js //example.com/y.js js/../sw.js js/app.js');
  vm.runInContext(LOADER_SRC, ctx);
  assert.deepEqual(added(ctx.document.body).slice(1).map(function (tag) { return tag.src; }), ['js/utils.js', 'js/app.js']);
  assert.equal(ctx.errors.length, 3, ctx.errors.join(' | '));
});

test('loader.js holds every form\'s submit from before the page\'s scripts run, so the browser never sends one', function () {
  [null, 'js/utils.js js/auth.js'].forEach(function (names) {
    const ctx = atLoader(names);
    vm.runInContext(LOADER_SRC, ctx);
    const held = ctx.document.listeners.filter(function (entry) { return entry.type === 'submit'; });
    assert.equal(held.length, 1, JSON.stringify(names));
    // Capture on the document: ahead of any handler a form's own script adds.
    assert.equal(held[0].capture, true);
    let stopped = 0;
    held[0].fn({ preventDefault: function () { stopped += 1; } });
    assert.equal(stopped, 1);
  });
});

test('loader.js with nothing to run says so, and adds nothing', function () {
  [null, '', '   '].forEach(function (names) {
    const ctx = atLoader(names);
    vm.runInContext(LOADER_SRC, ctx);
    assert.equal(ctx.document.body.children.length, 1, JSON.stringify(names));
    assert.equal(ctx.errors.length, 1, JSON.stringify(names));
  });
});

/**
 * The sign-up heading auth.js draws, read out of its PAGE_COPY.
 * @returns {{title:string, sub:string}}
 */
function authSignupCopy() {
  const block = /\bsignup: \{\s*title: '([^']*)',\s*sub: '([^']*)'/.exec(AUTH_SRC);
  assert.ok(block, 'auth.js no longer declares PAGE_COPY.signup as `signup: { title: \'…\', sub: \'…\'`');
  return { title: block[1], sub: block[2] };
}

test('a sign-up link gets auth.js\'s sign-up heading and the sign-up mark before the card is parsed', function () {
  ['signup', 'SignUp', 'register'].forEach(function (mode) {
    const title = fakeElement();
    const sub = fakeElement();
    const ctx = page({ search: '?mode=' + mode, byId: { 'auth-title': title, 'auth-sub': sub } });
    vm.runInContext(AUTH_BOOT_SRC, ctx);
    const copy = authSignupCopy();
    assert.equal(ctx.document.documentElement.getAttribute('data-auth-view'), 'signup', mode);
    // The same words auth.js writes a moment later, so the heading does not
    // change, and change height, under the reader.
    assert.equal(title.textContent, copy.title, mode);
    assert.equal(sub.textContent, copy.sub, mode);
  });
});

test('any other link leaves the sign-in page exactly as it ships', function () {
  ['', '?mode=signin', '?mode=reset', '?next=dashboard.html'].forEach(function (search) {
    const title = fakeElement();
    const sub = fakeElement();
    const ctx = page({ search: search, byId: { 'auth-title': title, 'auth-sub': sub } });
    vm.runInContext(AUTH_BOOT_SRC, ctx);
    assert.equal(ctx.document.documentElement.getAttribute('data-auth-view'), null, search);
    assert.equal(title.textContent, '', search);
    assert.equal(sub.textContent, '', search);
  });
});

test('auth.js takes the view over from the mark, so the tabs are never overruled by it', function () {
  // The mark only lays out the first paint. If auth.js left it on <html>,
  // the sign-up fields would stay on screen after a switch to Sign in.
  const boot = AUTH_SRC.indexOf("setView(requested === 'signup' || requested === 'register' ? 'signup' : 'signin', false);");
  assert.ok(boot !== -1, 'auth.js no longer picks its first view from ?mode= the way this test expects');
  const clear = AUTH_SRC.indexOf("document.documentElement.removeAttribute('data-auth-view');", boot);
  assert.ok(clear !== -1, 'auth.js no longer clears <html data-auth-view> after drawing its first view');
});
