/* The service worker's whole point: once the shell is cached, the clean URLs
   Firebase Hosting serves must keep working with no server at all. This spec
   runs its own server precisely so it can take it away.

   And the other side of caching: after a deploy, a returning visitor runs that
   deploy's page and scripts, not the ones their browser kept, on a reload, and on
   Back with the service worker in control — and offline, the page they last
   opened comes back with the scripts it ran, from one deploy, and Back to a page
   the worker never stored comes back as the browser kept it. */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

/**
 * Wait up to 15 s, as the precache check below waits, for a service worker to
 * take the page. It installs while the first pages load and takes the tab once
 * it has stored the shell (64 files, and the demo's 82 more for a tab on the demo), so a
 * page loaded before that ran nothing it handed over. The checks after a
 * deploy read `controlled` once, after the visitor has signed in and opened
 * two more pages, and that used to be all the time the worker had: it was
 * false in four of eleven review runs of this spec, and in four of four runs
 * while this wait was written, every one with the install and activate as
 * shipped.
 * @param {Object} page a Playwright page
 * @returns {Promise<boolean>} whether a service worker controls the page
 */
async function waitForControl(page) {
  return page.evaluate(function () {
    return Promise.race([
      new Promise(function (resolve) {
        if (navigator.serviceWorker.controller) {
          resolve(true);
          return;
        }
        navigator.serviceWorker.addEventListener('controllerchange', function () { resolve(true); });
      }),
      new Promise(function (resolve) { setTimeout(function () { resolve(false); }, 15000); })
    ]);
  });
}

/**
 * Load the app as a returning visitor, deploy a changed script under it, and
 * report whether a reload ran the new one.
 *
 * Production's caching, as close as this suite gets to it: the site is served
 * with the Cache-Control firebase.json gives each file, and the browser is one
 * of this spec's own. Every session the harness opens routes the Firebase SDK
 * away, and Playwright turns the HTTP cache off for any context that routes —
 * which is why no spec could see this. Here the SDK's hosts simply do not
 * resolve, so the page falls back to demo mode with the cache left on.
 *
 * Scripts were cached for an hour against pages that were not, so for that
 * hour after a deploy a reload ran the old scripts against the new page, with
 * the service worker in control or without one: its network-first fetch goes
 * through the same HTTP cache. PR #48 met it as a conversation list that never
 * appeared, under a matches.js that did not know to reveal it.
 * @param {Object} h the harness
 * @param {'allow'|'block'} workers whether a service worker may take control
 * @returns {Promise<{controlled:boolean, ran:*}>}
 */
async function deployedScriptRuns(h, workers) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-deploy-'));
  let server = null;
  let browser = null;
  // Everything after the copy is inside the try, so a server that started
  // and a browser that did not still end with the server stopped and the
  // copy gone, rather than a listening port holding the run open.
  try {
    fs.cpSync(h.PUBLIC_DIR, site, { recursive: true });
    server = await h.startServer(site, { cacheHeaders: true });
    browser = await h.loadPlaywright().chromium.launch({
      args: ['--host-resolver-rules=MAP www.gstatic.com ~NOTFOUND, MAP apis.google.com ~NOTFOUND']
    });
    const context = await browser.newContext({ serviceWorkers: workers });
    const page = await context.newPage();
    await h.signIn(page, server.origin);
    if (workers === 'allow') await waitForControl(page);
    // Two more pages, so the worker (when allowed) has the tab on both, and
    // every script the next load asks for is in the HTTP cache.
    await page.goto(server.origin + '/matches.html', { waitUntil: 'load' });
    await page.goto(server.origin + '/settings.html', { waitUntil: 'load' });
    const controlled = await page.evaluate(function () {
      return !!(navigator.serviceWorker && navigator.serviceWorker.controller);
    });
    // The deploy: a script changes on the server, and nothing else does.
    fs.appendFileSync(path.join(site, 'js', 'utils.js'), '\n;window.__zcDeployed = 2;\n');
    await page.goto(server.origin + '/matches.html', { waitUntil: 'load' });
    const ran = await page.evaluate(function () { return window.__zcDeployed || null; });
    return { controlled: controlled, ran: ran };
  } finally {
    if (browser) await browser.close();
    if (server) await server.stop();
    fs.rmSync(site, { recursive: true, force: true });
  }
}

/**
 * A front door for a server: one origin throughout, which can be shut and
 * opened again. Shut, every connection is dropped unanswered, as when the
 * network is down, so the service worker's fetch fails and its own copies
 * answer; open, each request is passed to the server behind it as it came.
 * Stopping h.startServer's server is for good, and another one listens on
 * another port: another origin, with another worker.
 * @param {{origin:string}} behind the server to pass requests to
 * @returns {Promise<{origin:string, shut:function(), open:function(), stop:function():Promise<void>}>}
 */
async function frontDoor(behind) {
  const target = new URL(behind.origin);
  const sockets = new Set();
  let shut = false;
  const server = http.createServer(function (req, res) {
    if (shut) {
      req.socket.destroy();
      return;
    }
    const upstream = http.request({
      hostname: target.hostname, port: target.port, method: req.method, path: req.url,
      headers: req.headers, agent: false
    }, function (answer) {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', function () { req.socket.destroy(); });
    req.pipe(upstream);
  });
  server.on('connection', function (socket) {
    if (shut) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', function () { sockets.delete(socket); });
  });
  await new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', function () {
      server.removeListener('error', reject);
      resolve();
    });
  });
  let closing = null;
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    shut: function () {
      shut = true;
      sockets.forEach(function (socket) { socket.destroy(); });
    },
    open: function () { shut = false; },
    stop: function () {
      if (closing) return closing;
      sockets.forEach(function (socket) { socket.destroy(); });
      closing = new Promise(function (resolve) { server.close(function () { resolve(); }); });
      return closing;
    }
  };
}

/**
 * Load the deck as a returning visitor, deploy a changed deck page, its script,
 * a script every page runs and the stylesheet under it — and not sw.js, which
 * is the usual deploy — open the matches page, which runs the new shared
 * script, and go Back to the deck. Report which deploy each of those came from.
 *
 * Production's caching as deployedScriptRuns has it, Hosting's headers to a
 * browser of this spec's own with its HTTP cache on; and Back as Chrome makes
 * it once a page has left the back-forward cache, ten minutes after it was
 * left or sooner under memory pressure. Playwright's Chromium keeps no page
 * there, so every Back here loads the page again.
 *
 * With the server up and the service worker in control, Back ran the deck
 * page and its script from before the deploy with the shared script from
 * after it, and asked the server for nothing. Chrome asks for a page loaded by
 * Back, and for its scripts and stylesheets, with `force-cache`, which the
 * worker passed on to the HTTP cache; and it keeps the scripts and stylesheets
 * a page ran in memory, where a page loaded by Back takes them from without
 * asking the worker at all. With no worker Back still mixes the two, as a
 * browser's history may (RFC 9111, section 6). Pages served `no-store` did not
 * stop it: measured with no worker, Back loaded the new page and ran the deck
 * script it had kept in memory. Pages, scripts and stylesheets all served
 * `no-store` did, at the price of the HTTP cache for every script. So this runs
 * with a worker.
 *
 * Two more shapes, each of which the default one cannot reach:
 *   - `away`: the deploy lands while the visitor is on the matches page, which
 *     is opened before it and not after, so nothing is loaded after the deploy
 *     until Back. The matches page draws with the deck's two stylesheets, so
 *     here the copies of them in memory are from before the deploy; in the
 *     default shape the matches page has just fetched them again, and a worker
 *     that marked scripts and left stylesheets unmarked still passed.
 *   - `offline`: the deck is opened again while the server cannot be reached,
 *     so the worker answers it and every script it runs from its own copies;
 *     then the server is back, the deploy lands, the matches page is opened,
 *     and Back. The deck's own script is one the matches page does not run, so
 *     the copy in memory is the one the worker answered offline.
 * @param {Object} h the harness
 * @param {{away:boolean, offline:boolean}} [opts] which shape, the default
 *   one when neither is set
 * @returns {Promise<Object>} the deploy each part of the deck ran after Back,
 *   whether that load was the one this is about, and any page errors
 */
async function deployedPageOnBack(h, opts) {
  const away = !!(opts && opts.away);
  const offline = !!(opts && opts.offline);
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-back-deploy-'));
  let server = null;
  let door = null;
  let browser = null;
  try {
    fs.cpSync(h.PUBLIC_DIR, site, { recursive: true });
    server = await h.startServer(site, { cacheHeaders: true });
    // Through a front door only when it has to be shut, so the default shape
    // is the server as every other check here meets it.
    if (offline) door = await frontDoor(server);
    const origin = door ? door.origin : server.origin;
    browser = await h.loadPlaywright().chromium.launch({
      args: ['--host-resolver-rules=MAP www.gstatic.com ~NOTFOUND, MAP apis.google.com ~NOTFOUND']
    });
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    // A page the back-forward cache handed back would be the old page with
    // its old scripts, and would test none of this.
    await context.addInitScript(function () {
      window.addEventListener('pageshow', function (event) { window.__zcPersisted = event.persisted; });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', function (err) { errors.push(page.url() + ' :: ' + (err && err.message)); });
    await h.signIn(page, origin);
    await waitForControl(page);
    // The matches page and the deck again, both under the worker, so the deck
    // the visitor goes Back to ran under it.
    await page.goto(origin + '/matches.html', { waitUntil: 'load' });
    await page.goto(origin + '/dashboard.html', { waitUntil: 'load' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const controlled = await page.evaluate(function () {
      return !!(navigator.serviceWorker && navigator.serviceWorker.controller);
    });

    // Offline, the settings page and then the deck, a load of its own: the
    // worker answers both from its copies, and Back returns to this one.
    let openedOffline = null;
    if (offline) {
      door.shut();
      await page.goto(origin + '/settings.html', { waitUntil: 'load' });
      await page.goto(origin + '/dashboard.html', { waitUntil: 'load' });
      await page.waitForSelector('#deck-stack .swipe-card', { timeout: 10000 }).catch(function () {});
      openedOffline = await page.evaluate(function () {
        return { cards: document.querySelectorAll('#deck-stack .swipe-card').length };
      });
    }
    if (away) await page.goto(origin + '/matches.html', { waitUntil: 'load' });

    // The deploy.
    const html = path.join(site, 'dashboard.html');
    fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('<title>', '<title>Deploy 2 · '));
    fs.appendFileSync(path.join(site, 'js', 'dashboard.js'), '\n;window.__zcPageScript = 2;\n');
    fs.appendFileSync(path.join(site, 'js', 'utils.js'), '\n;window.__zcShared = 2;\n');
    fs.appendFileSync(path.join(site, 'css', 'style.css'), '\n:root { --zc-deploy: 2; }\n');

    if (offline) door.open();
    if (!away) await page.goto(origin + '/matches.html', { waitUntil: 'load' });
    const matches = await page.evaluate(function () { return { shared: window.__zcShared || 1 }; });
    await page.goBack({ waitUntil: 'load' });
    // Bounded, so a deck that never comes back is in the report, not thrown.
    await page.waitForSelector('#deck-stack .swipe-card', { timeout: 10000 }).catch(function () {});
    const back = await page.evaluate(function () {
      const nav = performance.getEntriesByType('navigation')[0];
      const css = getComputedStyle(document.documentElement).getPropertyValue('--zc-deploy').trim();
      return {
        path: location.pathname,
        type: nav ? nav.type : null,
        persisted: window.__zcPersisted,
        controlled: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
        page: /^Deploy 2 · /.test(document.title) ? 2 : 1,
        script: window.__zcPageScript || 1,
        shared: window.__zcShared || 1,
        css: css === '2' ? 2 : 1,
        cards: document.querySelectorAll('#deck-stack .swipe-card').length
      };
    });
    const seen = { controlled: controlled, matches: matches, back: back, errors: errors };
    if (offline) seen.openedOffline = openedOffline;
    return seen;
  } finally {
    if (browser) await browser.close();
    if (door) await door.stop();
    if (server) await server.stop();
    fs.rmSync(site, { recursive: true, force: true });
  }
}

/**
 * Whether deployedPageOnBack's Back was the load it is about: the page loaded
 * again by Back, not handed back by the back-forward cache, with the worker
 * in control before and after.
 * @param {Object} seen what deployedPageOnBack returned
 * @returns {boolean}
 */
function loadedByBack(seen) {
  return seen.controlled && seen.back.controlled && seen.back.type === 'back_forward' && seen.back.persisted === false;
}

/**
 * Open a companion's own page first, as a shared link opens it, wait for the
 * service worker to take the tab, open the landing page, shut the front door,
 * and go Back; then reload, open the browse page, and a companion never opened.
 * The companion's page was loaded before the worker had the tab, and CORE lists
 * no companion's page. Hosting's headers, and a browser of this spec's own with
 * that cache on, as deployedScriptRuns has them.
 *
 * Back asks for a page with `force-cache`, and while the worker passed that on,
 * offline Back took the browser's copy. Once the worker asked the server
 * `no-cache` instead, and looked in its own cache alone when that failed, Back
 * offline to this page showed the 404 page. And a reload offline showed it
 * whatever Back did, as the worker never stored the page a visit began on: it
 * now stores it, and the pictures on it, as it installs. The browse page had
 * 19 to 23 of its 31 portraits broken offline, and a companion's page never
 * opened showed the 404 page, which said nothing was broken.
 * @param {Object} h the harness
 * @returns {Promise<Object>} whether the worker took the tab and stored the
 *   page, what Back and a reload showed, the browse page's broken pictures,
 *   and what a page never opened showed
 */
async function firstPageOfflineBack(h) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-first-back-'));
  let server = null;
  let door = null;
  let browser = null;
  try {
    fs.cpSync(h.PUBLIC_DIR, site, { recursive: true });
    server = await h.startServer(site, { cacheHeaders: true });
    door = await frontDoor(server);
    browser = await h.loadPlaywright().chromium.launch({
      args: ['--host-resolver-rules=MAP www.gstatic.com ~NOTFOUND, MAP apis.google.com ~NOTFOUND']
    });
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    // As in deployedPageOnBack: a page the back-forward cache handed back
    // would come from neither cache, and would test none of this.
    await context.addInitScript(function () {
      window.addEventListener('pageshow', function (event) { window.__zcPersisted = event.persisted; });
    });
    const page = await context.newPage();
    await page.goto(door.origin + '/companions/maya-okonkwo', { waitUntil: 'load' });
    const claimed = await waitForControl(page);
    await page.goto(door.origin + '/', { waitUntil: 'load' });
    // Read from the landing page, by the name the worker would store it under.
    const stored = await page.evaluate(function () {
      return caches.match(location.origin + '/companions/maya-okonkwo.html').then(function (hit) { return !!hit; });
    });
    door.shut();
    let back = null;
    try {
      await page.goBack({ waitUntil: 'load', timeout: 15000 });
      back = await page.evaluate(function () {
        const nav = performance.getEntriesByType('navigation')[0];
        const h1 = document.querySelector('h1');
        return {
          path: location.pathname,
          title: document.title,
          h1: h1 ? h1.textContent.trim() : null,
          type: nav ? nav.type : null,
          persisted: window.__zcPersisted
        };
      });
    } catch (err) {
      back = { failed: err && err.message ? err.message.split('\n')[0] : String(err) };
    }
    const failed = function (err) { return { failed: err && err.message ? err.message.split('\n')[0] : String(err) }; };
    let reloaded = null;
    try {
      await page.reload({ waitUntil: 'load', timeout: 15000 });
      reloaded = await page.evaluate(function () {
        const h1 = document.querySelector('h1');
        return { title: document.title, h1: h1 ? h1.textContent.trim() : null };
      });
    } catch (err) {
      reloaded = failed(err);
    }
    let browse = null;
    try {
      await page.goto(door.origin + '/companions', { waitUntil: 'load', timeout: 15000 });
      // Every portrait is lazy, so each is brought into view in turn, and
      // then given until it has settled one way or the other.
      browse = await page.evaluate(async function () {
        const imgs = Array.prototype.slice.call(document.querySelectorAll('main img'));
        for (const img of imgs) {
          img.scrollIntoView();
          await new Promise(function (resolve) { setTimeout(resolve, 30); });
        }
        const deadline = Date.now() + 8000;
        while (imgs.some(function (img) { return !img.complete; }) && Date.now() < deadline) {
          await new Promise(function (resolve) { setTimeout(resolve, 100); });
        }
        return {
          title: document.title,
          imgs: imgs.length,
          broken: imgs.filter(function (img) { return img.complete && img.naturalWidth === 0; }).length,
          unsettled: imgs.filter(function (img) { return !img.complete; }).length
        };
      });
    } catch (err) {
      browse = failed(err);
    }
    let unseen = null;
    try {
      await page.goto(door.origin + '/companions/kofi-mensah', { waitUntil: 'load', timeout: 15000 });
      unseen = { title: await page.title() };
    } catch (err) {
      unseen = failed(err);
    }
    return { claimed: claimed, stored: stored, back: back, reloaded: reloaded, browse: browse, unseen: unseen };
  } finally {
    if (browser) await browser.close();
    if (door) await door.stop();
    if (server) await server.stop();
    fs.rmSync(site, { recursive: true, force: true });
  }
}

/**
 * Let the worker precache a returning visitor's shell, deploy a changed page
 * and a changed script under it — and not sw.js, which is the usual deploy —
 * visit that page online, then take the server away and open it again.
 *
 * Offline, the page and its script have to be the deploy the visitor last saw
 * online. On Firebase Hosting they were not: cleanUrls answers every page at
 * its clean URL, so the worker stored the visit under `/matches`, while an
 * offline navigation looks a page up by its file name, `matches.html`, which
 * only the install ever wrote. The scripts live under one name and every
 * visit refreshed them, so offline the install's page ran the latest scripts.
 * GitHub Pages serves the file name itself, so there the names already agreed;
 * both shapes run, so a fix for one host cannot break the other.
 * @param {Object} h the harness
 * @param {Object} browser the browser to open a context of this check's own in
 * @param {Object} viewport one of h.VIEWPORTS
 * @param {string} mount '' for the Firebase Hosting shape, or the project
 *   subpath GitHub Pages serves the site under
 * @returns {Promise<Object>} what the page ran online and offline, and any errors
 */
async function deployedPageOffline(h, browser, viewport, mount) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-offline-deploy-'));
  let server = null;
  let session = null;
  try {
    fs.cpSync(h.PUBLIC_DIR, site, { recursive: true });
    server = await h.startServer(site, mount ? { mountPath: mount } : undefined);
    session = await h.openSession(browser, viewport);
    const page = session.page;
    // signIn appends '/swipe.html' to what it is given.
    await h.signIn(page, server.base.replace(/\/$/, ''));
    // An active worker has finished its install, and its install stores the
    // whole shell before it completes — so from here the cache holds deploy 1.
    const active = await page.evaluate(function () {
      return Promise.race([
        navigator.serviceWorker.ready.then(function (reg) { return !!(reg && reg.active); }),
        new Promise(function (resolve) { setTimeout(function () { resolve(false); }, 15000); })
      ]);
    });
    if (!active) return { active: false, errors: session.errors.slice() };

    // The deploy: the page and its script change, sw.js does not.
    const html = path.join(site, 'matches.html');
    fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('<title>', '<title>Deploy 2 · '));
    fs.appendFileSync(path.join(site, 'js', 'matches.js'), '\n;window.__zcPageDeploy = 2;\n');

    // Asked for by its file name, the way the app's own links ask: Hosting
    // answers with a 301 to `/matches`, Pages with the page.
    await page.goto(server.base + 'matches.html', { waitUntil: 'load' });
    const online = await page.evaluate(function () {
      return { path: location.pathname, title: document.title, js: window.__zcPageDeploy || 1 };
    });

    // The worker writes the cache after it has answered, so wait for those
    // writes rather than for a delay: until the new script is stored and no
    // copy of this page from before the deploy is left anywhere in the shell.
    // A worker that never replaces the old copy runs out the clock, and that
    // alone fails the check.
    const settled = await page.evaluate(function () {
      const deadline = Date.now() + 10000;
      function entries(cache) {
        return cache.keys().then(function (requests) {
          return Promise.all(requests.map(function (request) {
            return cache.match(request).then(function (res) { return res.text(); });
          }));
        });
      }
      function poll() {
        return caches.keys().then(function (names) {
          const mine = names.filter(function (name) { return name.indexOf('zc-static:') === 0; });
          return Promise.all(mine.map(function (name) { return caches.open(name).then(entries); }));
        }).then(function (perCache) {
          const bodies = [].concat.apply([], perCache);
          const script = bodies.some(function (body) { return body.indexOf('__zcPageDeploy') !== -1; });
          const stale = bodies.some(function (body) { return body.indexOf('<title>Matches ·') !== -1; });
          if (script && !stale) return true;
          if (Date.now() > deadline) return false;
          return new Promise(function (resolve) { setTimeout(resolve, 200); }).then(poll);
        });
      }
      return poll();
    });

    // Offline, back to the address the visitor was on: `/matches` on Hosting,
    // `…/matches.html` on Pages. A page served from cache with nothing behind
    // it may log same-origin resource failures, and only those are let through.
    session.expectNetworkErrors(true);
    await server.stop();
    let offline = null;
    try {
      await page.goto(server.origin + online.path, { waitUntil: 'load', timeout: 15000 });
      offline = await page.evaluate(function () {
        return { title: document.title, js: window.__zcPageDeploy || 1 };
      });
    } catch (err) {
      offline = { failed: err && err.message ? err.message.split('\n')[0] : String(err) };
    }
    return { active: true, online: online, settled: settled, offline: offline, errors: session.errors.slice() };
  } finally {
    if (session) await session.context.close();
    if (server) await server.stop();
    fs.rmSync(site, { recursive: true, force: true });
  }
}

/**
 * Which deploy a page load ran: its page by title, its script by the marker.
 * @param {Object|null} side one load from deployedPageOffline
 * @returns {{page:number, script:number}|null} null when the load failed
 */
function deployOf(side) {
  if (!side || side.failed) return null;
  return { page: /^Deploy 2 · /.test(side.title || '') ? 2 : 1, script: side.js };
}

/**
 * Whether deployedPageOffline saw one deploy throughout: the new page and the
 * new script online, the same two offline, and nothing logged as an error.
 * And the visit has to have REPLACED the copy the worker installed, not
 * written one beside it: a worker that stored and looked up pages under a
 * wrong name would agree with itself on the page just visited, and serve the
 * 404 page offline for every page it installed and nobody has visited since.
 * @param {Object} seen what deployedPageOffline returned
 * @returns {boolean}
 */
function oneDeployOffline(seen) {
  const fresh = function (side) { const d = deployOf(side); return !!d && d.page === 2 && d.script === 2; };
  return seen.active && seen.settled && fresh(seen.online) && fresh(seen.offline) && seen.errors.length === 0;
}

/**
 * The same, short enough for the runner's one-line detail.
 * @param {Object} seen what deployedPageOffline returned
 * @returns {string}
 */
function describeDeploys(seen) {
  if (!seen.active) return 'no active worker after 15 s; errors: ' + seen.errors.join(' | ');
  const side = function (load) {
    const d = deployOf(load);
    return d ? 'page ' + d.page + ' script ' + d.script : 'FAILED ' + (load && load.failed);
  };
  return 'online ' + side(seen.online) + ' at ' + seen.online.path + '; offline ' + side(seen.offline) +
    '; cache settled: ' + seen.settled + '; errors: ' + (seen.errors.join(' | ') || 'none');
}

module.exports = {
  title: 'Offline navigation after precache',
  viewports: ['mobile'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    // A private server, because stopping the shared one would strand the specs
    // that run after this. It is stopped twice on purpose — see below — which
    // h.startServer() is written to allow.
    const server = await h.startServer();

    try {
      // Signed in on purpose: the pages worth reaching offline are the ones
      // behind the auth guard, and a signed-out visitor would simply be
      // redirected to auth.html before the cached page could prove anything.
      await h.signIn(page, server.origin);
      await page.goto(server.origin + '/swipe.html', { waitUntil: 'domcontentloaded' });
      // `ready` settles only once a worker is active — never, when install
      // fails — and page.evaluate has no timeout of its own, so on its own
      // this check could not fail: a broken install hung the run at this line
      // instead (measured: a CORE entry that 404s, killed after two minutes
      // with nothing printed). Raced against the same 15 s the precache wait
      // below allows, a worker that never activates is a FAIL here.
      const registered = await page.evaluate(function () {
        return Promise.race([
          navigator.serviceWorker.ready.then(function (reg) { return !!(reg && reg.active); }),
          new Promise(function (resolve) { setTimeout(function () { resolve(false); }, 15000); })
        ]);
      });
      if (!t.check('the service worker installs and activates', registered,
        registered ? 'active' : 'no active worker after 15 s')) return;

      // The worker precaches on install; wait for the cache to actually hold
      // the shell rather than for an arbitrary delay. The demo's pages are
      // not in every visitor's install any more: this one keeps them because
      // a tab was on the deck while it installed.
      const cached = await page.evaluate(function () {
        const wanted = ['index.html', 'matches.html', 'companions.html'];
        const deadline = Date.now() + 15000;
        // Find the shell by the cache-name prefix rather than the exact
        // version: sw.js bumps its CACHE constant whenever the shell changes,
        // and pinning the literal here would fail this spec on every bump for
        // reasons that have nothing to do with offline behaviour.
        function holdsShell(name) {
          return caches.open(name).then(function (cache) {
            return Promise.all(wanted.map(function (file) { return cache.match(file); }));
          }).then(function (hits) { return hits.every(Boolean); });
        }
        function poll() {
          return caches.keys().then(function (names) {
            const mine = names.filter(function (name) { return name.indexOf('zc-static:') === 0; });
            return Promise.all(mine.map(holdsShell));
          }).then(function (flags) {
            if (flags.some(Boolean)) return true;
            if (Date.now() > deadline) return false;
            return new Promise(function (resolve) { setTimeout(resolve, 200); }).then(poll);
          });
        }
        return poll();
      });
      if (!t.check('the app shell is precached', cached)) return;

      // Going offline, for real: every check below this line is answered by the
      // service worker or not at all. Do not "tidy" this away in favour of the
      // stop() in the finally — that one is cleanup, this one is the test.
      //
      // A page loading from cache with nothing behind it may legitimately log
      // same-origin request failures, so this spec — and only this spec —
      // declares that window. Every other spec still fails on one.
      if (ctx.session) ctx.session.expectNetworkErrors(true);
      await server.stop();

      // Clean URLs, exactly as Hosting serves them: no .html anywhere.
      //
      // A navigation that FAILED is kept apart from the title of one that
      // landed. They used to share one string, and the failure text carries the
      // URL — so against a worker that broke every offline navigation, the
      // "/matches" check still passed, because `/Matches/i` found the word in
      // "net::ERR_FAILED at http://…/matches". Only a title can satisfy these now.
      const seen = {};
      for (const route of ['/', '/matches', '/definitely-not-a-page']) {
        try {
          await page.goto(server.origin + route, { waitUntil: 'domcontentloaded', timeout: 15000 });
          seen[route] = { ok: true, title: await page.title() };
        } catch (err) {
          seen[route] = { ok: false, title: '', failed: err && err.message ? err.message.split('\n')[0] : String(err) };
        }
      }
      /** The title an offline navigation landed on, or null when it did not land. */
      function landed(route) {
        return seen[route] && seen[route].ok ? seen[route].title : null;
      }
      /** What to print beside a check: the title, or why there was none. */
      function shown(route) {
        const out = seen[route] || {};
        return out.ok ? out.title : 'NAVIGATION FAILED: ' + out.failed;
      }

      // Matched on the tagline, not the product name: the 404 page carries the
      // name too, and a fallback that quietly served it would still "pass".
      t.check('offline "/" serves the landing page', /AI companions/.test(landed('/') || ''), shown('/'));
      t.check('offline "/matches" serves the matches page', /Matches/i.test(landed('/matches') || ''), shown('/matches'));
      // Offline, an address the worker holds no copy of may well be a page:
      // the 404 page said it had slipped away and that nothing was broken.
      t.check('offline, an address the worker has no copy of opens the page saying so, not the 404 page',
        /offline/i.test(landed('/definitely-not-a-page') || '') && !/not found|404/i.test(landed('/definitely-not-a-page') || ''),
        shown('/definitely-not-a-page'));

      // Serving the shell is only half of it: the page has to come up with its
      // own data too, since demo mode keeps everything on the device.
      let rows = -1;
      try {
        await page.goto(server.origin + '/matches', { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForSelector('#match-list .match-row', { timeout: 15000 });
        rows = await page.locator('#match-list .match-row').count();
      } catch (err) {
        rows = -1;
      }
      t.check('the cached matches page still lists its conversations offline', rows === 2, 'rows=' + rows);
    } finally {
      // The cleanup half of the pair. The stop above is inside the try and is
      // skipped whenever an earlier check bails out or throws, so the port would
      // leak for the rest of the run without this; when it did run, stop() is
      // idempotent and this call resolves against the same shutdown.
      await server.stop();
    }

    /* ---- after a deploy, the deploy's scripts ---- */

    // firebase.json serves scripts and stylesheets `no-cache` now, so the
    // browser asks before it reuses one; Hosting answers 304 with no body when
    // nothing changed. With the old `max-age=3600` both of these ran the
    // cached script.
    const withWorker = await deployedScriptRuns(h, 'allow');
    t.check('after a deploy, a reload runs the new scripts with the service worker in control',
      withWorker.controlled && withWorker.ran === 2, JSON.stringify(withWorker));
    const withoutWorker = await deployedScriptRuns(h, 'block');
    t.check('and with no service worker at all', withoutWorker.ran === 2, JSON.stringify(withoutWorker));

    /* ---- after a deploy, Back: the page and its scripts from the new deploy ---- */

    // The worker asks the server for a page loaded by Back and for each of its
    // scripts and stylesheets, and hands the page every script and stylesheet
    // `no-store`, so the copies it ran are not taken from memory on Back. Each
    // taken out of a copy in turn: without the page asked for, the deck was
    // the page from before the deploy, running the new script; without its
    // scripts asked for, its script was the one the HTTP cache kept, and
    // without the mark, the one the browser kept in memory, from before the
    // deploy both times.
    const onBack = await deployedPageOnBack(h);
    t.check('after a deploy, Back to a page loads the page the server has now, with the service worker in control',
      loadedByBack(onBack) && onBack.back.page === 2, JSON.stringify(onBack));
    t.check('and runs that deploy\'s scripts and stylesheet with it, its own script and the shared ones',
      loadedByBack(onBack) && onBack.back.script === 2 && onBack.back.shared === 2 && onBack.back.css === 2 &&
        onBack.back.cards > 0 && onBack.errors.length === 0,
      JSON.stringify(onBack));

    // The deploy lands while the visitor is on the matches page, which draws
    // with the deck's stylesheets: the copies in memory are from before it.
    // With the stylesheets left unmarked, Back ran the new page and every new
    // script with the stylesheets from before the deploy, and both checks
    // above still passed, since there the matches page fetches them again.
    const awayBack = await deployedPageOnBack(h, { away: true });
    t.check('and after a deploy that lands while the visitor is on another page, Back runs the new page, its scripts and its stylesheet together',
      loadedByBack(awayBack) && awayBack.back.page === 2 && awayBack.back.script === 2 &&
        awayBack.back.shared === 2 && awayBack.back.css === 2 && awayBack.back.cards > 0 && awayBack.errors.length === 0,
      JSON.stringify(awayBack));

    // The deck opened offline is run from the worker's own copies, and those
    // are handed over marked too. Left unmarked, the deck's script stayed in
    // memory, and Back, online again after a deploy, ran it under the new page.
    const offlineBack = await deployedPageOnBack(h, { offline: true });
    t.check('and Back to a page opened offline, once the server is back and a deploy has landed, runs that deploy\'s page and scripts',
      loadedByBack(offlineBack) && !!offlineBack.openedOffline && offlineBack.openedOffline.cards > 0 &&
        offlineBack.back.page === 2 && offlineBack.back.script === 2 && offlineBack.back.shared === 2 &&
        offlineBack.back.css === 2 && offlineBack.back.cards > 0 && offlineBack.errors.length === 0,
      JSON.stringify(offlineBack));

    /* ---- offline, Back to a page the worker has no copy of ---- */

    // Asking the server `no-cache` on Back must not cost Back offline what the
    // browser kept. With the worker looking in its own cache alone once the
    // server could not be reached, Back to the page a visit began on, which it
    // never stored, showed '404 — that page slipped away', where passing
    // `force-cache` on had shown the page. The worker now stores that page as
    // it installs, so Back finds its own copy; tests/pwa.test.js keeps the
    // browser's copy covered for a page the worker has none of.
    const firstBack = await firstPageOfflineBack(h);
    t.check('and offline, Back to the page a visit began on, opened before the worker took the tab, shows that page and not the 404 page',
      firstBack.claimed && firstBack.stored === true && !!firstBack.back && !firstBack.back.failed &&
        firstBack.back.type === 'back_forward' && firstBack.back.persisted === false &&
        /Maya/.test(firstBack.back.title) && !/not found/i.test(firstBack.back.title),
      JSON.stringify(firstBack));
    t.check('and a reload of it offline shows its heading, not the 404 page',
      !!firstBack.reloaded && !firstBack.reloaded.failed && firstBack.reloaded.h1 === 'Maya',
      JSON.stringify(firstBack.reloaded));
    t.check('and the browse page opens offline with none of its portraits broken',
      !!firstBack.browse && !firstBack.browse.failed && firstBack.browse.imgs >= 31 &&
        firstBack.browse.broken === 0 && firstBack.browse.unsettled === 0,
      JSON.stringify(firstBack.browse));
    t.check('and a companion never opened says it is offline, not that the page slipped away',
      !!firstBack.unseen && !firstBack.unseen.failed && /offline/i.test(firstBack.unseen.title) &&
        !/not found/i.test(firstBack.unseen.title),
      JSON.stringify(firstBack.unseen));

    /* ---- after a deploy, offline: the page and its scripts from one deploy ---- */

    const browser = page.context().browser();
    const onHosting = await deployedPageOffline(h, browser, ctx.viewport, '');
    t.check('offline after a deploy, a page visited online and its scripts are one deploy (Firebase Hosting)',
      oneDeployOffline(onHosting), describeDeploys(onHosting));
    const onPages = await deployedPageOffline(h, browser, ctx.viewport, '/zero-cost-ai-dating');
    t.check('and under a GitHub Pages project subpath',
      oneDeployOffline(onPages), describeDeploys(onPages));
  }
};
