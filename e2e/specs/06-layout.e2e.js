/* The deck has to fit the phone it was designed for, and a laptop's window.
   It stopped fitting once already, and nothing in the unit suites can see a
   layout. The signed-in
   pages are measured too: none may scroll sideways, jump when the header
   mounts or shift by 0.1 or more as it loads, and the first paint has to be
   in the theme chosen in Settings. So is the sign-in page, signed out, in
   both of its views: under 0.1 while its script draws the view. And every
   page marked noindex has to send a signed-out visitor to sign in. And none
   of it, in demo mode, may download the Firebase SDK it never uses. */
'use strict';

const fs = require('fs');
const path = require('path');

// components.css's --deck-floor: the deck never sizes its card below this.
const MIN_CARD = 300;

/**
 * Measure the deck screen: how far the page can scroll, and anything sticking
 * out sideways.
 * @param {Object} page a Playwright Page
 * @returns {Promise<Object>} the measurements
 */
function measureDeck(page) {
  return page.evaluate(function () {
    const doc = document.scrollingElement;
    const vw = document.documentElement.clientWidth;
    const overflowing = [];
    Array.prototype.forEach.call(document.querySelectorAll('body *'), function (node) {
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      // A one-pixel allowance: sub-pixel layout rounds outwards.
      if (rect.right > vw + 1 || rect.left < -1) {
        overflowing.push(node.tagName.toLowerCase() + '.' + String(node.className || '').trim().split(/\s+/)[0]);
      }
    });
    const actions = document.querySelector('.deck-actions');
    const row = actions ? actions.getBoundingClientRect() : null;
    const hint = document.querySelector('.deck-hint');
    const line = hint ? hint.getBoundingClientRect() : null;
    // The card on top of the stack, the one a swipe acts on.
    const top = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
    const face = top ? top.getBoundingClientRect() : null;
    // The phone's tab bar is fixed to the bottom edge, so what it covers never
    // adds to the page's height: a hint line under it would read as fitting.
    const bar = document.querySelector('.tabbar');
    const barBox = bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect() : null;
    return {
      viewportHeight: window.innerHeight,
      scrollHeight: doc.scrollHeight,
      verticalOverflow: doc.scrollHeight - window.innerHeight,
      // Null for a row with no box as well as for a missing one: a row that is
      // display:none reports a bottom edge of 0, which is inside any viewport.
      // Measured: the phone check below passed that way, "actions bottom=0".
      actionsBottom: row && row.height > 0 ? Math.round(row.bottom) : null,
      // The line under the buttons that says how many likes are left today.
      hintBottom: line && line.height > 0 ? Math.round(line.bottom) : null,
      cards: document.querySelectorAll('#deck-stack .swipe-card').length,
      cardTop: face && face.height > 0 ? Math.round(face.top) : null,
      cardBottom: face && face.height > 0 ? Math.round(face.bottom) : null,
      cardHeight: face ? Math.round(face.height) : 0,
      actionsTop: row && row.height > 0 ? Math.round(row.top) : null,
      // Where the visible page ends: the tab bar's top edge where there is one.
      floor: barBox && barBox.height > 0 ? Math.round(barBox.top) : window.innerHeight,
      overflowing: overflowing.slice(0, 6)
    };
  });
}

/**
 * Measure the deck screen at each of a list of window sizes, then put the
 * window back as it was. The deck is sized off the viewport's height, so a
 * window of another size is another layout, and the session's two viewports
 * are one phone and one laptop among many.
 * @param {Object} page a Playwright Page on the deck
 * @param {Array<{width:number, height:number}>} sizes the windows to try
 * @returns {Promise<{misfits:string[], seen:string[]}>} for each size that
 *   does not fit, what ran past the bottom edge; and for every size, where
 *   the hint line ended
 */
async function deckFitsAt(page, sizes) {
  const original = page.viewportSize();
  const misfits = [];
  const seen = [];
  try {
    for (const size of sizes) {
      await page.setViewportSize(size);
      // Two frames, so what is read is the layout at the new size.
      await page.evaluate(function () {
        return new Promise(function (resolve) {
          requestAnimationFrame(function () { requestAnimationFrame(resolve); });
        });
      });
      const deck = await measureDeck(page);
      const label = size.width + 'x' + size.height;
      seen.push(label + ' card ' + deck.cardHeight + 'px, hint bottom=' + deck.hintBottom + ' of ' + deck.floor);
      if (deck.actionsBottom === null || deck.hintBottom === null) {
        misfits.push(label + ': the action row or the hint line is not rendered');
      } else if (deck.actionsBottom > deck.floor || deck.hintBottom > deck.floor ||
        deck.verticalOverflow > 1) {
        misfits.push(label + ': actions bottom=' + deck.actionsBottom + ', hint bottom=' + deck.hintBottom +
          ', visible to ' + deck.floor + ', scrollHeight=' + deck.scrollHeight);
      }
      // The buttons fitting says nothing of the card they act on: a layout
      // that squeezed it to a sliver, or slid it under the buttons, fit too.
      // MIN_CARD is the smallest the deck's own sizing allows (components.css).
      if (deck.cardTop === null || deck.cardHeight < MIN_CARD || deck.cardTop < 0 ||
        (deck.actionsTop !== null && deck.cardBottom > deck.actionsTop + 1)) {
        misfits.push(label + ': card ' + (deck.cardTop === null ? 'not rendered'
          : 'top=' + deck.cardTop + ' height=' + deck.cardHeight + ' bottom=' + deck.cardBottom +
            ' with the actions from ' + deck.actionsTop));
      }
    }
  } finally {
    await page.setViewportSize(original);
  }
  return { misfits: misfits, seen: seen };
}

/**
 * Try each swipe action the way a desktop visitor reaches it: scroll the page
 * vertically until the button is in view — a window too short for the deck's
 * smallest card still runs past the fold — and then ask what is under its
 * centre, with the page never scrolled sideways. A button counts as reachable only when it is rendered,
 * lies within the viewport's width, and is itself what a click there would
 * land on.
 * @param {Object} page a Playwright Page
 * @returns {Promise<{buttons:number, unreachable:string[]}>} each failure named
 */
function measureReach(page) {
  return page.evaluate(function () {
    const vw = document.documentElement.clientWidth;
    const buttons = document.querySelectorAll('.deck-actions .action-btn');
    const unreachable = [];
    Array.prototype.forEach.call(buttons, function (button) {
      // 'instant', because the stylesheet asks for smooth scrolling and the
      // measurement below must see where the scroll ends, not where it starts.
      const top = button.getBoundingClientRect().top + window.scrollY;
      window.scrollTo({ left: 0, top: Math.max(0, top - window.innerHeight / 2), behavior: 'instant' });
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const where = '#' + button.id + ' at ' + Math.round(rect.left) + '..' + Math.round(rect.right) +
        ' x ' + Math.round(rect.top) + '..' + Math.round(rect.bottom);
      if (rect.width === 0 || rect.height === 0) {
        unreachable.push('#' + button.id + ' not rendered');
      } else if (rect.left < -1 || rect.right > vw + 1 || y < 0 || y > window.innerHeight) {
        // The same one-pixel allowance measureDeck makes.
        unreachable.push(where);
      } else {
        const hit = document.elementFromPoint(x, y);
        if (!hit || !button.contains(hit)) {
          unreachable.push(where + ' under ' +
            (hit ? hit.tagName.toLowerCase() + '.' + String(hit.className || '').trim().split(/\s+/)[0] : 'nothing'));
        }
      }
    });
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    return { buttons: buttons.length, unreachable: unreachable };
  });
}

/**
 * Core Web Vitals' line between a "good" cumulative layout shift and one that
 * needs improvement. Fixed by the metric's authors, not tuned to this app.
 */
const GOOD_SHIFT = 0.1;

/**
 * Load each page, add up the layout shift that moved <main> itself while it
 * loaded, and measure whether the page can be scrolled sideways once it has.
 * Layout shift is reported per element, so content arriving later inside a
 * page does not count as a jump — only the page as a whole moving.
 *
 * Then let the page finish — its data landed, nothing marked busy still on
 * screen, and half a second without a shift — and add up every shift it
 * made, whatever moved.
 * That is the number a visitor feels: content arriving above a button they
 * are reaching for.
 * @param {Object} page a Playwright Page, signed in
 * @param {string} base the site's base URL, without a trailing slash
 * @param {string[]} names page names, without .html
 * @returns {Promise<{jumped:string[], wide:string[], unsettled:string[]}>}
 *   "name shift" for every page that jumped, "name width" for every page
 *   wider than the viewport, and "name total (what moved)" for every page
 *   whose shift while loading came to GOOD_SHIFT or more
 */
async function mainShifts(page, base, names) {
  await page.context().addInitScript(function () {
    window.__zcMainShift = 0;
    window.__zcShift = { total: 0, last: 0, moved: [] };
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (entry) {
        (entry.sources || []).forEach(function (source) {
          if (source.node && source.node.tagName === 'MAIN') window.__zcMainShift += entry.value;
        });
        // A shift right after a click or a key is the page answering, and the
        // metric leaves it out too.
        if (entry.hadRecentInput) return;
        window.__zcShift.total += entry.value;
        window.__zcShift.last = performance.now();
        (entry.sources || []).forEach(function (source) {
          const node = source.node;
          if (!node || !node.tagName) return;
          const name = node.id ? '#' + node.id : node.tagName.toLowerCase();
          if (window.__zcShift.moved.indexOf(name) === -1) window.__zcShift.moved.push(name);
        });
      });
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const jumped = [];
  const wide = [];
  const unsettled = [];
  for (const name of names) {
    await page.goto(base + '/' + name + '.html', { waitUntil: 'load' });
    await page.waitForSelector('[data-zc-nav]');
    // Two frames, so a shift the header's arrival caused has been painted and
    // delivered to the observer before it is read.
    const seen = await page.evaluate(function () {
      return new Promise(function (resolve) {
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            const doc = document.documentElement;
            resolve({ shift: window.__zcMainShift, width: doc.scrollWidth, viewport: doc.clientWidth });
          });
        });
      });
    });
    if (seen.shift > 0) jumped.push(name + ' ' + seen.shift.toFixed(3));
    // The same one-pixel allowance measureDeck makes for sub-pixel rounding.
    if (seen.width > seen.viewport + 1) wide.push(name + ' ' + seen.width + 'px');

    // The predicate returns a boolean, never a promise: waitForFunction takes
    // a returned promise as a truthy answer and stops waiting at once.
    //
    // Quiet for half a second is not the same as finished: a page whose data
    // lands later than that, with nothing on it marked busy, would be read
    // before its shift. So the two pages that mark nothing busy are asked in
    // their own terms — the deck has a card, or its empty or error state, and
    // no skeleton; the reports section has stopped saying it is loading.
    await page.waitForFunction(function (name) {
      const busy = Array.prototype.some.call(document.querySelectorAll('[aria-busy="true"]'), function (node) {
        return node.getClientRects().length > 0;
      });
      let landed = true;
      if (name === 'dashboard') {
        const stack = document.getElementById('deck-stack');
        landed = !!stack && !stack.querySelector('.skeleton') && !!stack.querySelector('.swipe-card, .empty');
      } else if (name === 'settings') {
        const status = document.getElementById('reports-status');
        landed = !!status && !/^Loading/.test((status.textContent || '').trim());
      }
      return landed && !busy && performance.now() - window.__zcShift.last >= 500;
    }, name, { polling: 100, timeout: 10000 });
    const loaded = await page.evaluate(function () { return window.__zcShift; });
    if (loaded.total >= GOOD_SHIFT) {
      unsettled.push(name + ' ' + loaded.total.toFixed(3) + ' (' + loaded.moved.join(' ') + ')');
    }
  }
  return { jumped: jumped, wide: wide, unsettled: unsettled };
}

module.exports = {
  title: 'Layout: the deck fits, pages hold still, and the first paint is in the chosen theme',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    // Every page this spec opens is in demo mode, which never uses the
    // Firebase SDK. Each asked gstatic for it anyway (three files, about
    // 150 KB compressed, aborted here by the harness) until firebase-config.js
    // fetched it only for a real config. Counted from the first load on.
    const sdkAsked = [];
    const pagesOpened = [];
    const watchLoads = function (context) {
      context.on('request', function (request) {
        if (/^https?:\/\/([a-z0-9-]+\.)*gstatic\.com\//i.test(request.url())) sdkAsked.push(request.url());
        if (request.isNavigationRequest()) pagesOpened.push(new URL(request.url()).pathname);
      });
    };
    watchLoads(ctx.session.context);
    await h.signIn(page, ctx.base);
    // The stack animates in; measure it settled rather than mid-transition.
    await page.waitForFunction(function () {
      return document.querySelectorAll('#deck-stack .swipe-card').length > 0;
    });
    const deck = await measureDeck(page);

    // More than one: the wait above has already seen one, so "> 0" could not
    // fail here. And the cards behind the top one are part of the layout being
    // measured — they peek out below it, by the allowance the action row's
    // padding keeps clear of the buttons.
    t.check('the deck renders a stack of cards', deck.cards > 1, 'cards=' + deck.cards);
    t.check('nothing overflows horizontally', deck.overflowing.length === 0, deck.overflowing.join(', '));

    // "The whole deck fits, no scrolling": the card, the action row and the
    // hint are sized off the viewport height so nobody has to scroll to reach
    // them. It was a phone contract only, and on a desktop the stack was
    // sized off the viewport blind to the chrome around it: at 1280x800 the
    // buttons ran 26px past the bottom edge and the hint line, today's likes
    // left, 101px. So the laptop windows people actually have are tried as
    // well as the session's own, and a short phone beside the tall one.
    if (ctx.viewport.key === 'mobile') {
      t.check('the swipe actions are inside the viewport',
        deck.actionsBottom !== null && deck.actionsBottom <= deck.viewportHeight,
        deck.actionsBottom === null
          ? 'the action row is not rendered'
          : 'actions bottom=' + deck.actionsBottom + ' of ' + deck.viewportHeight);
      t.check('the deck screen does not scroll the page',
        deck.verticalOverflow <= 1,
        'scrollHeight=' + deck.scrollHeight + ' viewport=' + deck.viewportHeight);
      const short = await deckFitsAt(page, [{ width: 375, height: 667 }]);
      t.check('and on a short phone, 375x667, the card, the buttons and the hint line still fit, clear of the tab bar, without scrolling',
        short.misfits.length === 0, short.misfits.join('; ') || short.seen.join('; '));
    } else {
      const laptops = await deckFitsAt(page, [
        { width: 1280, height: 800 }, { width: 1366, height: 768 }, { width: 1440, height: 900 }
      ]);
      t.check('on a laptop window, 1280x800, 1366x768 or 1440x900, the card, its buttons and the hint line fit without scrolling',
        laptops.misfits.length === 0, laptops.misfits.join('; ') || laptops.seen.join('; '));

      // This used to be `actionsBottom !== null`, which, measured as the row's
      // bottom then was, only said .deck-actions is in dashboard.html — and it
      // always is, so it passed with the row hidden, invisible or pushed off to
      // the side. Measured: with the row set to display:none at the desktop
      // breakpoint, every desktop check in this spec stayed green. Whether a
      // pointer can actually get to each button is what the name promises.
      const reach = await measureReach(page);
      t.check('the swipe actions are reachable without a horizontal scroll',
        reach.buttons > 0 && reach.unreachable.length === 0,
        reach.buttons + ' buttons' + (reach.unreachable.length ? '; unreachable: ' + reach.unreachable.join(', ') : ''));
    }

    // app.js builds the shared header on DOMContentLoaded, after a page's
    // first paint, and its arrival used to push the whole page down by its own
    // height: measured as shift on <main>, 0.66 on the plans page and 0.34 on
    // matches at the phone size. style.css now holds the header's room until
    // it exists. Removing that rule fails this on every page listed.
    const pages = await mainShifts(page, ctx.base, ['dashboard', 'matches', 'profile', 'settings', 'subscription']);
    t.check('no page jumps when the shared header mounts', pages.jumped.length === 0,
      pages.jumped.length ? 'shifted: ' + pages.jumped.join(', ') : 'no shift on <main>');

    // That check is about the page as a whole, so content arriving inside it
    // was free to move everything below: the matches page painted its
    // conversation card with a skeleton and then dropped it 228px when the
    // new-matches strip arrived above it (0.16 at the phone size), and the
    // plans page filled an empty usage list above the plan cards and their
    // switch buttons (0.17). Either change undone fails this.
    t.check('no signed-in page shifts by ' + GOOD_SHIFT + ' or more while its data arrives',
      pages.unsettled.length === 0,
      pages.unsettled.length ? 'shifted: ' + pages.unsettled.join(', ') : 'every page under ' + GOOD_SHIFT);

    // Only the deck was measured for sideways overflow, so a conversation row
    // that carried a hidden span past the right edge made the matches page
    // 688px wide on a 390px phone with every spec green. Every signed-in page
    // is held to the viewport's width now, at both sizes.
    t.check('no signed-in page scrolls sideways', pages.wide.length === 0,
      pages.wide.length ? 'wider than the viewport: ' + pages.wide.join(', ') : 'all within the viewport');

    // A theme chosen in Settings has to be the one the first paint shows. It
    // was applied by app.js, the last of the shared scripts at the end of the
    // body, and the browser paints the parsed body as soon as the stylesheets
    // are in, so every load first showed the OS theme. Measured on settings,
    // with dark chosen on a light OS: a first paint in light at 52ms, dark at
    // 123ms, and with each script a 100ms round trip away, light until 882ms.
    // Here app.js is held until that first paint has happened, which makes
    // the slow script certain instead of likely, and the page is read at that
    // moment. A context of its own, with the service worker kept out, so the
    // hold is what the page gets.
    const solo = await h.openSession(ctx.session.context.browser(), ctx.viewport, { serviceWorkers: 'block' });
    try {
      await h.signIn(solo.page, ctx.base);
      const painted = [];
      for (const pair of [['dark', 'light'], ['light', 'dark']]) {
        const chosen = pair[0];
        await solo.page.emulateMedia({ colorScheme: pair[1] });
        await solo.page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
        await solo.page.click('label.chip[for="theme-' + chosen + '"]');
        await solo.page.waitForFunction(function (value) {
          return document.documentElement.getAttribute('data-theme') === value;
        }, chosen, { timeout: 5000 });

        const held = [];
        const hold = function (route) { held.push(route); };
        await solo.context.route('**/js/app.js', hold);
        let seen = null;
        try {
          await solo.page.goto(ctx.base + '/settings.html', { waitUntil: 'commit' });
          const paintedFirst = await solo.page.waitForFunction(function () {
            return performance.getEntriesByName('first-contentful-paint').length > 0;
          }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
          seen = await solo.page.evaluate(function () {
            const rgb = (getComputedStyle(document.body).backgroundColor.match(/\d+/g) || []).map(Number);
            return {
              appRan: !!(window.ZC && window.ZC.app),
              theme: document.documentElement.getAttribute('data-theme'),
              dark: rgb.length >= 3 && (rgb[0] + rgb[1] + rgb[2]) / 3 < 128
            };
          });
          seen.paintedFirst = paintedFirst;
        } finally {
          await solo.context.unroute('**/js/app.js', hold);
          await Promise.all(held.map(function (route) { return route.continue(); }));
        }
        await solo.page.waitForFunction(function () { return !!(window.ZC && window.ZC.app); });
        // Painted before app.js ran, or this read a page app.js had already
        // themed and proved nothing.
        painted.push({
          ok: seen.paintedFirst && !seen.appRan && seen.dark === (chosen === 'dark'),
          said: chosen + ' chosen on a ' + pair[1] + ' OS: first paint ' + (seen.dark ? 'dark' : 'light') +
            ' (data-theme=' + seen.theme + (seen.paintedFirst ? '' : ', no paint seen') +
            (seen.appRan ? ', app.js had run' : '') + ')'
        });
      }
      t.check('the first paint is already in the theme chosen in Settings, whichever the OS prefers',
        painted.every(function (one) { return one.ok; }),
        painted.map(function (one) { return one.said; }).join('; '));
      t.check('and the pages that showed it log no errors', solo.errors.length === 0, solo.errors.slice(0, 3).join(' | '));
    } finally {
      await solo.context.close();
    }

    // The sign-in page, signed out, the way the landing page's two buttons
    // reach it. Its script drew the view after the first paint: the column
    // narrowed from the container's width, the demo notice appeared above the
    // form, and a sign-up link drew the sign-in form and then pushed it aside
    // for the sign-up one. Measured before: 0.25 for sign-in and 0.26 for
    // sign-up on a phone, 0.18 and 0.21 at 1280x800. auth.js is held until
    // the first paint here, as app.js is above, so the slow script is certain
    // rather than likely, then let go and the page left to settle.
    const guest = await h.openSession(ctx.session.context.browser(), ctx.viewport, { serviceWorkers: 'block' });
    watchLoads(guest.context);
    try {
      await guest.context.addInitScript(function () {
        window.__zcGuestShift = { total: 0, last: 0, moved: [] };
        new PerformanceObserver(function (list) {
          list.getEntries().forEach(function (entry) {
            if (entry.hadRecentInput) return;
            window.__zcGuestShift.total += entry.value;
            window.__zcGuestShift.last = performance.now();
            (entry.sources || []).forEach(function (source) {
              const node = source.node;
              if (!node || !node.tagName) return;
              const name = node.id ? '#' + node.id : node.tagName.toLowerCase();
              if (window.__zcGuestShift.moved.indexOf(name) === -1) window.__zcGuestShift.moved.push(name);
            });
          });
        }).observe({ type: 'layout-shift', buffered: true });
      });
      const shifted = [];
      for (const view of [{ label: 'sign-in', query: '' }, { label: 'sign-up', query: '?mode=signup' }]) {
        const held = [];
        const hold = function (route) { held.push(route); };
        await guest.context.route('**/js/auth.js', hold);
        let paintedFirst = false;
        try {
          await guest.page.goto(ctx.base + '/auth.html' + view.query, { waitUntil: 'commit' });
          paintedFirst = await guest.page.waitForFunction(function () {
            return performance.getEntriesByName('first-contentful-paint').length > 0;
          }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
        } finally {
          await guest.context.unroute('**/js/auth.js', hold);
          await Promise.all(held.map(function (route) { return route.continue(); }));
        }
        await guest.page.waitForSelector('#submit-btn');
        await guest.page.waitForFunction(function (signup) {
          const name = document.getElementById('field-name');
          const drawn = !!name && name.classList.contains('hidden') === !signup &&
            !document.documentElement.hasAttribute('data-auth-view');
          return drawn && performance.now() - window.__zcGuestShift.last >= 500;
        }, view.query !== '', { polling: 100, timeout: 10000 });
        const loaded = await guest.page.evaluate(function () { return window.__zcGuestShift; });
        shifted.push({
          ok: paintedFirst && loaded.total < GOOD_SHIFT,
          said: view.label + ' ' + loaded.total.toFixed(3) + (loaded.moved.length ? ' (' + loaded.moved.join(' ') + ')' : '') +
            (paintedFirst ? '' : ', no paint seen before auth.js')
        });
      }
      t.check('the sign-in and sign-up pages, signed out, shift by under ' + GOOD_SHIFT + ' as their script draws the view',
        shifted.every(function (one) { return one.ok; }),
        shifted.map(function (one) { return one.said; }).join('; '));
      t.check('and loading them logs no errors', guest.errors.length === 0, guest.errors.slice(0, 3).join(' | '));

      // The sign-in form is drawn before auth.js, which sends it, has run. A
      // submit then (Enter in a box a password manager filled while the
      // scripts were still loading) was the browser's own: a GET to the page
      // with the email and the password in the address. loader.js holds every
      // submit (see there). With auth.js held, Enter in the password box has
      // to leave the page where it is and ask the server for nothing.
      const early = [];
      const holdEarly = function (route) { early.push(route); };
      const earlyAsked = [];
      const onEarly = function (request) {
        if (request.isNavigationRequest() && request.frame() === guest.page.mainFrame()) earlyAsked.push(request.url());
      };
      let earlyAt = '';
      await guest.context.route('**/js/auth.js', holdEarly);
      try {
        await guest.page.goto(ctx.base + '/auth.html', { waitUntil: 'domcontentloaded' });
        guest.page.on('request', onEarly);
        await guest.page.fill('#input-email', 'early@example.com');
        await guest.page.fill('#input-password', 'typed before the script');
        await guest.page.press('#input-password', 'Enter');
        await guest.page.waitForTimeout(500);
        earlyAt = guest.page.url();
      } finally {
        guest.page.off('request', onEarly);
        await guest.context.unroute('**/js/auth.js', holdEarly);
        await Promise.all(early.map(function (route) { return route.continue(); }));
      }
      t.check('a sign-in form sent before its script has run goes nowhere, and never puts the password in the address',
        early.length > 0 && earlyAsked.length === 0 && !/password|email=/.test(earlyAt) && h.pageUrl('auth').test(earlyAt),
        (early.length ? '' : 'auth.js was never held, so this tested nothing — ') + 'at ' + earlyAt.replace(ctx.base, '') +
          (earlyAsked.length ? '; asked for ' + earlyAsked.map(function (url) { return url.replace(ctx.base, ''); }).join(' ') : ''));

      // Every page of the demo that asks search engines to stay out (noindex)
      // does so because it is behind sign-in, the not-found page aside. tests/static.test.js pairs the two by
      // reading each page's script for its guard call, which a call left in a
      // comment would still pass. So each is visited here, signed out, and has
      // to end on the sign-in page.
      const publicDir = path.join(__dirname, '..', '..', 'public');
      const behind = fs.readdirSync(publicDir).filter(function (name) {
        return /\.html$/.test(name) &&
          /<meta name="robots" content="noindex">/.test(fs.readFileSync(path.join(publicDir, name), 'utf8')) &&
          // The companion pages have no sign-in; spec 15 is theirs. And the
          // not-found page is kept out of search because it is nobody's page
          // under any address, not because it is behind anything.
          !/js\/shell\.js/.test(fs.readFileSync(path.join(publicDir, name), 'utf8')) && name !== '404.html';
      }).sort();
      const stayed = [];
      for (const name of behind) {
        await guest.page.goto(ctx.base + '/' + name, { waitUntil: 'domcontentloaded' });
        // With or without .html: the suite's server answers clean URLs, as
        // Firebase Hosting does, so the guard's auth.html arrives as /auth.
        const sent = await guest.page.waitForURL(/\/auth(?:\.html)?(?:\?|$)/, { timeout: 8000 })
          .then(function () { return true; }, function () { return false; });
        if (!sent) stayed.push(name + ' stayed at ' + guest.page.url());
      }
      t.check('each page of the demo marked noindex is behind sign-in: signed out, it sends the visitor to the sign-in page',
        behind.length >= 5 && stayed.length === 0,
        stayed.length ? stayed.join('; ') : behind.length + ' pages: ' + behind.join(', '));
    } finally {
      await guest.context.close();
    }

    // Signed in and out, every page of the demo: none fetched the SDK. A page
    // is named by its file, with or without .html, and / is the landing page.
    const opened = new Set(pagesOpened.map(function (where) {
      return where.replace(/^.*\//, '').replace(/\.html$/, '') || 'index';
    }));
    const unopened = ['swipe', 'auth', 'dashboard', 'matches', 'profile', 'settings', 'subscription']
      .filter(function (name) { return !opened.has(name); });
    t.check('in demo mode no page downloads the Firebase SDK',
      sdkAsked.length === 0 && unopened.length === 0,
      sdkAsked.length
        ? sdkAsked.length + ' request(s): ' + Array.from(new Set(sdkAsked)).join(', ')
        : pagesOpened.length + ' page loads, of ' + Array.from(opened).sort().join(', ') +
          (unopened.length ? '; never opened, so not tested: ' + unopened.join(', ') : ''));
  }
};
