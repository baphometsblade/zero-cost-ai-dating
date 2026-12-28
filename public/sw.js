/* ==========================================================================
   Zero Cost AI Dating — service worker
   Network-first with a cache fallback, for same-origin GET requests only.
   The point is resilience, not aggressive caching: a fresh response always
   wins and refreshes the cache, and the cached copy only answers when the
   network is unavailable — which makes demo mode fully usable offline.
   Never intercepts cross-origin requests (the Firebase SDK and APIs go
   straight to the network), and never serves stale HTML when online.
   ========================================================================== */
'use strict';

// The directory this worker was served from: '/' on Firebase Hosting, or a
// project subpath like '/zero-cost-ai-dating/' on GitHub Pages. Every path
// computed below is relative to it, so the same worker serves both hosts.
const BASE = new URL('./', self.location).pathname;

// Bump the version to retire every previously cached asset on next activate.
// v4: every earlier shell stored REDIRECTED responses on Firebase Hosting (see
// `rebuilt` below), so none of it may be served again.
// v5: v4 shells were precached through the browser's HTTP cache, which held
// scripts for an hour against pages it did not, so one may mix two deploys.
//
// The name carries BASE, because Cache Storage belongs to the ORIGIN, and on
// GitHub Pages every project site a user publishes shares one: two copies of
// this app there — a fork beside the original — would otherwise share a prefix,
// and each one's `activate` would delete the other's shell.
const CACHE_PREFIX = 'zc-static:' + BASE + ':';
const CACHE = CACHE_PREFIX + 'v6';

// Names this worker used before they were scoped. All of them predate the fix
// above — and on Hosting all of them hold redirected responses — so they are
// retired on activation, whichever deployment wrote them: a sibling still
// running an old worker loses an offline copy it could not have served.
const LEGACY_CACHE = /^zc-static-v\d+$/;

// The app shell, cached up front so a first visit can go offline immediately.
const CORE = [
  'index.html',
  'companions.html',
  'chat.html',
  'create.html',
  'account.html',
  'plans.html',
  'owner.html',
  'terms.html',
  'privacy.html',
  'refunds.html',
  'safety.html',
  'swipe.html',
  'auth.html',
  'dashboard.html',
  'profile.html',
  'matches.html',
  'settings.html',
  'subscription.html',
  '404.html',
  'favicon.svg',
  'manifest.webmanifest',
  // The install icons (scripts/build-og-image.js). The link-preview image,
  // robots.txt and sitemap.xml are deliberately absent: only crawlers read
  // them, and tests/static.test.js (f) keeps them out of this list. So are
  // the pictures in img/share/, each companion's own page and large portrait,
  // and the lines in data/voices/, which the server reads. Those are a
  // megabyte and a half, for a chat that needs a connection anyway; a page
  // somebody has opened is kept from then on.
  'img/icons/apple-touch-icon.png',
  'img/icons/icon-192.png',
  'img/icons/icon-512.png',
  'img/icons/icon-maskable-512.png',
  'css/style.css',
  'css/components.css',
  'css/companions.css',
  'css/people.css',
  'fonts/gabarito-latin.woff2',
  'data/companions.json',
  'js/theme-boot.js',
  'js/auth-boot.js',
  'js/loader.js',
  'js/firebase-config.js',
  'js/utils.js',
  'js/text-direction.js',
  'js/seed-data.js',
  'js/data-store.js',
  'js/matching-engine.js',
  'js/auth.js',
  'js/app.js',
  'js/dashboard.js',
  'js/profile.js',
  'js/matches.js',
  'js/settings.js',
  'js/subscription.js',
  'js/photos.js',
  'js/plans.js',
  'js/api.js',
  'js/shell.js',
  'js/landing.js',
  'js/browse.js',
  'js/companion.js',
  'js/chat.js',
  'js/create.js',
  'js/account.js',
  'js/owner.js',
  // Portraits of the demo profiles (scripts/build-portraits.js), so the deck
  // still has faces offline. No apostrophes in here: tests/static.test.js
  // reads this list by its quotes.
  'img/people/adaeze-nwosu-card.svg',
  'img/people/adaeze-nwosu.svg',
  'img/people/amara-osei-card.svg',
  'img/people/amara-osei.svg',
  'img/people/bea-ferreira-card.svg',
  'img/people/bea-ferreira.svg',
  'img/people/bram-de-vries-card.svg',
  'img/people/bram-de-vries.svg',
  'img/people/camille-rousseau-card.svg',
  'img/people/camille-rousseau.svg',
  'img/people/devin-alvarez-card.svg',
  'img/people/devin-alvarez.svg',
  'img/people/diego-salcedo-card.svg',
  'img/people/diego-salcedo.svg',
  'img/people/elliot-vance-card.svg',
  'img/people/elliot-vance.svg',
  'img/people/fatima-bennani-card.svg',
  'img/people/fatima-bennani.svg',
  'img/people/gil-abernathy-card.svg',
  'img/people/gil-abernathy.svg',
  'img/people/grace-tanaka-boyd-card.svg',
  'img/people/grace-tanaka-boyd.svg',
  'img/people/hana-bergstrom-card.svg',
  'img/people/hana-bergstrom.svg',
  'img/people/isaiah-brooks-card.svg',
  'img/people/isaiah-brooks.svg',
  'img/people/jonah-kimball-card.svg',
  'img/people/jonah-kimball.svg',
  'img/people/kofi-mensah-card.svg',
  'img/people/kofi-mensah.svg',
  'img/people/lucia-moreno-card.svg',
  'img/people/lucia-moreno.svg',
  'img/people/marcus-deleon-card.svg',
  'img/people/marcus-deleon.svg',
  'img/people/maya-okonkwo-card.svg',
  'img/people/maya-okonkwo.svg',
  'img/people/nadia-haddad-card.svg',
  'img/people/nadia-haddad.svg',
  'img/people/noor-rahimi-card.svg',
  'img/people/noor-rahimi.svg',
  'img/people/oliver-nakamura-card.svg',
  'img/people/oliver-nakamura.svg',
  'img/people/priya-raghunathan-card.svg',
  'img/people/priya-raghunathan.svg',
  'img/people/rin-matsuda-card.svg',
  'img/people/rin-matsuda.svg',
  'img/people/sam-whitfield-card.svg',
  'img/people/sam-whitfield.svg',
  'img/people/simone-beaulieu-card.svg',
  'img/people/simone-beaulieu.svg',
  'img/people/solveig-ramirez-card.svg',
  'img/people/solveig-ramirez.svg',
  'img/people/terrence-wu-card.svg',
  'img/people/terrence-wu.svg',
  'img/people/tess-kowalczyk-card.svg',
  'img/people/tess-kowalczyk.svg',
  'img/people/theo-lindqvist-card.svg',
  'img/people/theo-lindqvist.svg',
  'img/people/wren-alsop-card.svg',
  'img/people/wren-alsop.svg',
  'img/people/yuki-sorensen-card.svg',
  'img/people/yuki-sorensen.svg'
];

/**
 * The response read in full and built again from its bytes: never redirected,
 * and holding no connection open. Everything this worker stores goes through
 * here, what the install stores and what a visit writes over it alike, so the
 * copy an offline request is served is the same shape whichever wrote it last.
 *
 * Firebase Hosting runs with `cleanUrls: true`, which answers every request for
 * `something.html` with a 301 to `something`. So every page in CORE reaches this
 * worker as a REDIRECTED response, and a browser will not let a worker answer a
 * navigation with one: a navigation's redirect mode is "manual", and a response
 * whose URL list says it was redirected is turned into a network error. Offline,
 * that was every page — the shell was precached, and every attempt to serve it
 * failed. It went unseen because the e2e server answered `.html` with a plain
 * 200, which Hosting never does; `e2e/harness.js` now redirects the way Hosting
 * does, and `e2e/specs/07-offline.e2e.js` fails against the old worker.
 *
 * Rebuilding the response from its body gives the same status and bytes with
 * a URL list of one, and the same headers less the two dropped below.
 * @param {Response} response a fetched response
 * @returns {Promise<Response>} one that is safe to store and to hand to a navigation
 */
function rebuilt(response) {
  return response.blob().then(function (body) {
    // `blob()` hands back the DECODED bytes, so the headers that described the
    // bytes on the wire no longer describe this body. Copied as they were, the
    // stored page said `content-encoding: gzip` and `content-length: 2892` over
    // 9,119 bytes of plain HTML — measured against a server gzipping the way
    // Hosting does. Chromium serves that anyway; nothing here should depend
    // on every engine being as forgiving, so the two are dropped and the
    // browser takes the length from the body itself.
    const headers = new Headers(response.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: headers
    });
  });
}

/**
 * A script or stylesheet as a page is handed it: rebuilt as above, and marked
 * `no-store`, so that the copy the page keeps in memory is never reused by a
 * page loaded later without this worker being asked (the fetch handler below
 * says what that reuse did after a deploy). The mark is on the page's copy
 * alone: the browser's HTTP cache and this worker's cache keep the headers the
 * server sent.
 *
 * What the mark costs. A response this worker builds is one Chrome keeps no
 * compiled copy of (V8's code cache), where a script fetched and passed on as
 * it came can have one. Measured in Chromium 158, demo mode at 390x844 with
 * the page's CPU slowed 4x, twelve loads each of the dashboard and the matches
 * page, each in a fresh tab, paired round by round with this worker as it was
 * before the mark. With Hosting's and Vercel's headers, `no-cache` and a 304
 * for every file, no load under a worker used a compiled copy, marked or not
 * (0 of the 10 scripts in each traced load, where with no worker all 10 were),
 * and the mark changed nothing twelve loads could tell: script time -10 ms on
 * the dashboard and +5 ms on matches, the load event -1 ms and +46 ms, every
 * 95% interval spanning zero; navigating in one tab, +1 and +4 ms, -15 and
 * +26 ms; and with the whole browser on one core, so that reading the bytes
 * here competed with the page, -9 and -6 ms, with 95% intervals of about ±72
 * and ±37 ms.
 *
 * With a lifetime on scripts, an hour in these runs (GitHub Pages sends ten
 * minutes, `max-age=600`, and cannot be told otherwise), every load used
 * compiled copies unmarked and none marked: script time 14 ms more on each
 * page (+45%), and the load event 27 ms later on the dashboard and 49 ms on
 * matches. Neither way round it kept them. A stream of the fetched body is
 * still a response built here, and with that lifetime it cost the same, +13
 * and +11 ms of script. Answering every script and stylesheet from Cache
 * Storage, beside which Chrome can keep a compiled copy, used none with
 * Hosting's headers: 0 of 60 compiles in six loads it answered whole. Only an
 * unmarked copy keeps them, and that is the copy Back reused.
 * @param {Response} response what the network or the cache answered
 * @returns {Promise<Response>} the same status, headers and bytes, `no-store`
 */
function unshared(response) {
  return rebuilt(response).then(function (clean) {
    clean.headers.set('cache-control', 'no-store');
    return clean;
  });
}

/**
 * The name a page is cached under, from the URL a navigation asked for.
 *
 * The address bar need not say `matches.html`: on Firebase Hosting cleanUrls
 * answers each page at its clean URL (`/matches`) and the landing page at '/',
 * and on GitHub Pages the app lives under the project subpath, which is its
 * landing page.
 * Strip BASE, then map what is left back to its file ('' -> index.html,
 * 'matches' -> matches.html); a query string is no part of the name.
 * Both halves of the fetch handler go through this — the write a visit makes
 * and the lookup an offline navigation makes — so the two cannot disagree.
 * @param {URL} url the navigation's URL
 * @returns {string} a path relative to BASE, as CORE names it
 */
function pageKey(url) {
  const rel = url.pathname.indexOf(BASE) === 0
    ? url.pathname.slice(BASE.length)
    : url.pathname.replace(/^\/+/, '');
  return rel === '' ? 'index.html' : rel.replace(/\.html$/, '') + '.html';
}

self.addEventListener('install', function (event) {
  // No catch here on purpose: if any CORE asset fails to fetch, installation
  // must fail so the previous worker — and its working cache — stay active.
  // Swallowing the failure would activate an empty shell and then delete the
  // old cache below. A failed install simply retries on the next visit.
  //
  // Not `cache.addAll(CORE)`, which stores what it fetched as it fetched it —
  // redirects and all. Each asset is fetched, refused if it is not a success
  // (the same rule addAll applies), and stored without its redirect.
  //
  // Every asset is in hand before any is stored. This worker writes into the
  // cache its predecessor is still serving offline from whenever sw.js changes
  // without a version bump, and storing each as it arrived meant one failure
  // rejected the install — the old worker stays — after the others had
  // overwritten its copies: an offline shell half from each deploy.
  event.waitUntil(
    Promise.all(CORE.map(function (path) {
      // `no-cache`: asked of the server, not of the browser's HTTP cache.
      // A new worker installs because a deploy changed it, and a script or
      // page the browser cached before that deploy is exactly what must not
      // be stored as this deploy's offline copy. GitHub Pages caches every
      // file for ten minutes and cannot be told otherwise.
      //
      // Read in full as it arrives, redirected or not. Holding two dozen
      // responses unread until the last one landed kept each one's connection
      // busy, and a browser opens six to a host: the seventh fetch waited for a
      // connection that never came, and the install never finished.
      return fetch(path, { cache: 'no-cache' }).then(function (response) {
        if (!response.ok) throw new Error('precache: ' + path + ' answered ' + response.status);
        return rebuilt(response).then(function (clean) { return { path: path, response: clean }; });
      });
    }))
      .then(function (shell) {
        return caches.open(CACHE).then(function (cache) {
          return Promise.all(shell.map(function (entry) { return cache.put(entry.path, entry.response); }));
        });
      })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  // Drop caches from THIS deployment's older versions so a deploy fully
  // replaces the shell — and only those, plus the unscoped names above. Cache
  // Storage belongs to the origin, and on GitHub Pages every project site a
  // user publishes shares one (`user.github.io`). Deleting every name that was
  // not the current one wiped the caches of every other project on it; scoping
  // by app alone still let two copies of THIS app delete each other's.
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.map(function (name) {
        const older = name.indexOf(CACHE_PREFIX) === 0 && name !== CACHE;
        return older || LEGACY_CACHE.test(name) ? caches.delete(name) : null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // The server's answers are one person's, for this moment. A cached one could
  // show somebody else's photo, or a plan that has ended.
  if (url.pathname.indexOf(BASE + 'api/') === 0) return;
  const scriptOrStyle = request.destination === 'script' || request.destination === 'style';

  // Back and Forward ask for the page with `cache: 'force-cache'`, and so do
  // the scripts and stylesheets it loads: take whatever the HTTP cache kept,
  // and ask the server nothing. Passed on as it came, that is what the page
  // got. Measured in Chromium, with Hosting's headers, after a deploy that
  // changed the dashboard, its script and the shared ones but not sw.js
  // (dashboard, deploy, matches, Back): the worker was handed the page as
  // `navigate force-cache`, the server was asked for no page, script or
  // stylesheet, and Back ran the dashboard and dashboard.js from before the
  // deploy with the utils.js the matches page had fetched after it. A page,
  // script or stylesheet is asked of the server here `no-cache`, as Hosting's
  // and Vercel's `no-cache` header makes any other load ask for it, and Hosting
  // answers with a 304 and no body when nothing has changed. Images keep the
  // year their headers give them. Back then waits on the network as a link
  // does: with a connection that took requests and answered none, Back from
  // the matches page to the deck had not loaded after 20 s, where passing
  // `force-cache` on had loaded it in 29 and 36 ms in two runs, and a link to
  // the settings page had not loaded after 8 s with either worker.
  const init = request.cache === 'force-cache' && (request.mode === 'navigate' || scriptOrStyle)
    ? { cache: 'no-cache' }
    : undefined;

  // Network first: a live response is always preferred and refreshes the
  // cache; the cache only answers when the network fails.
  event.respondWith(
    fetch(request, init).then(function (response) {
      if (response && response.ok) {
        // A page is stored under its file name, the one an offline navigation
        // looks it up by, not under the URL the visit asked for. On Firebase
        // Hosting those are never the same: cleanUrls answers each page at its
        // clean URL, `/matches`, and the copy a visit wrote under that was one
        // nothing read. Offline, the page stayed the one the worker installed
        // with, while every visit refreshed the scripts it runs: after any
        // deploy that left sw.js alone, the install's page ran the newer
        // scripts. GitHub Pages names the file, but its landing page and any
        // query string parted the two names there too.
        const key = request.mode === 'navigate' ? pageKey(url) : request;
        // Stored rebuilt, as the install stores it, whether it was redirected
        // or not. On Hosting anything fetched by its `.html` name arrives
        // redirected, and under that name it is the copy an offline navigation
        // is served. A navigation never arrives redirected: its redirect mode
        // is manual, so the worker is handed the 301 itself — not ok, so not
        // stored — and the browser follows it with a second navigation, to
        // `/matches`. Rebuilding only what was redirected, then, stored that
        // page as it came off the wire, with the headers of its compressed
        // bytes: measured in Chromium against a server gzipping the way
        // Hosting does, one online visit replaced the install's clean matches
        // page with one saying "gzip, 3238 bytes" over 10,014 bytes of HTML,
        // and matches.js and style.css went the same way.
        //
        // `return cache.put(...)`: the write's promise used to be dropped inside
        // the callback, so the `.catch` below caught only `caches.open` and a
        // failed write — quota, mostly — escaped as an unhandled rejection.
        const copy = response.clone();
        caches.open(CACHE)
          .then(function (cache) {
            return rebuilt(copy).then(function (clean) { return cache.put(key, clean); });
          })
          .catch(function () {});
      }
      return response;
    }).catch(function () {
      // Back and Forward, offline: when this worker has no copy, what the
      // browser kept answers, as it answered while the `force-cache` Back asks
      // with was passed on; a page neither holds is answered with the 404
      // page, and a script or stylesheet neither holds fails as a network
      // error. CORE lists no companion's own page, so one a visit began on,
      // from a shared link and before this worker took the tab, is in the HTTP
      // cache alone; and so is one this worker stored before a deploy that
      // bumped CACHE, whose activate drops the old cache while its install
      // stores CORE. Measured in Chromium, with Hosting's headers, while this
      // worker looked in its own cache alone: a companion's page opened first,
      // then the landing page, the server shut, and Back showed the 404 page;
      // so it did when the page had been opened again under this worker and a
      // deploy had bumped CACHE. Passing `force-cache` on, Back showed the
      // page both times.
      const kept = function () {
        return init ? fetch(request).catch(function () { return undefined; }) : undefined;
      };
      // A navigation is answered with its page, or with the 404 page when that
      // page is not cached — never with a network error for a page that is.
      if (request.mode === 'navigate') {
        return caches.match(pageKey(url)).then(function (hit) {
          return hit || kept();
        }).then(function (hit) {
          return hit || caches.match('404.html');
        });
      }
      // A picture is named with its version (`?v=`, scripts/build-companions.js)
      // and CORE stores it under its bare name, so it is looked up without the
      // query: the copy this worker stored is the deploy it installed with.
      const loose = request.destination === 'image' ? { ignoreSearch: true } : undefined;
      return caches.match(request, loose).then(function (hit) { return hit || kept(); });
    }).then(function (answer) {
      // Asking the server on Back was only half of it. The browser keeps the
      // scripts and stylesheets a page ran in memory, and a page loaded by
      // Back takes each one from there, `no-cache` or not, without a request
      // this worker sees. With only the page asked of the server, Back ran
      // the new dashboard with the dashboard.js still in memory from before
      // the deploy, and none of its twelve scripts and stylesheets reached
      // this worker. A copy marked `no-store` is not reused that way: with
      // every one handed over marked, all twelve came here on Back, as
      // `force-cache`, and the dashboard, its script and every shared one
      // were the new deploy. Offline answers are marked too, or a page opened
      // offline would leave copies behind that a page loaded by Back, online
      // again, would reuse. A page is not marked: it is asked of this worker
      // on every Back already, and Chrome may keep a page whose own answer
      // says `no-store` out of its back-forward cache, which is the Back that
      // reloads nothing at all. What the mark costs a load is under unshared.
      return answer && scriptOrStyle ? unshared(answer) : answer;
    })
  );
});
