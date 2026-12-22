/* The premium simulation, which is the one page in this app that makes an
   ethical claim rather than a technical one: that it is honest about taking
   no money. The README calls it "an honest, non-deceptive plan comparison",
   Limitations says "no payment is processed", and until now nothing checked
   either sentence. subscription.js was the only page script in the project
   with no test of any kind.

   That mattered twice over. The disclosure is a promise to whoever runs this,
   and it is exactly the kind of copy that gets softened later by someone
   making the page "convert better". And the same page is the entitlement
   switch: `plan` gates rewind, the who-liked-you list, the adaptive term in
   the ranking engine and the daily limits, so a bug here is not cosmetic.

   So this checks the words AND the behaviour, and in particular that
   declining the confirmation changes nothing — a dialog you cannot say no to
   is not consent. The behaviour is read at the gates rather than off the plan
   field: what the deck's budget hint says and what it asked the ranking
   engine for, with the limits table changed underneath it once to show the
   deck follows the table the page prints. */
'use strict';

/** Phrases the disclosure must actually contain, not merely gesture at. */
const DISCLOSURE = ['no payment', 'no card', 'simulation'];

/* The same three promises as they appear in the confirmation dialog, which says
   "a simulated upgrade" rather than "a simulation" — so the last one is matched
   on its stem. All three are required: a dialog that keeps one of them and
   quietly drops the others is exactly the softening this spec exists to catch. */
const DIALOG_DISCLOSURE = ['no payment', 'no card', 'simulat'];

/**
 * Instruments every page this spec opens. Each page here is its own document,
 * so this is an init script, and it runs again on every navigation before any
 * page script does. Everything it does is inert unless a URL asks for it:
 *
 *   - it records the `adaptive` option the deck hands the ranking engine, and
 *     the one the matches page's profile card hands it to score one person.
 *     That is the gate's decision itself; its effect on a score is invisible
 *     for an account that has not swiped enough to have learned anything;
 *   - `?zcfixedweights=1` turns premium's `adaptiveWeights` off in the limits
 *     table as firebase-config.js publishes it. It has to happen then:
 *     subscription.js builds its comparison from the table as it loads;
 *   - it counts the store calls that read `users/{uid}`, and `?zcusagefail=1`
 *     makes the usage read fail, the way it does offline;
 *   - `?zcbootfail=1` makes the page's sign-in guard reject, and
 *     `?zcnoguard=1` takes it away, as a page whose auth.js did not load
 *     finds it: the two ways the plans page can fail to start at all;
 *   - `?zcusagehold=1` makes the usage read never answer, so the page stays
 *     as it arrived, placeholder rows and all.
 * @returns {void}
 */
function instrument() {
  const params = new URLSearchParams(window.location.search);
  const fixedWeights = params.get('zcfixedweights') === '1';
  const usageFails = params.get('zcusagefail') === '1';
  const bootFails = params.get('zcbootfail') === '1';
  const noGuard = params.get('zcnoguard') === '1';
  const usageHolds = params.get('zcusagehold') === '1';
  window.__zcAdaptive = [];
  window.__zcScored = [];
  window.__zcReads = { getUser: 0, getUsage: 0, updateUser: 0 };

  const ZC = window.ZC = window.ZC || {};
  let config;
  Object.defineProperty(ZC, 'config', {
    configurable: true,
    enumerable: true,
    get: function () { return config; },
    set: function (value) {
      if (fixedWeights && value && value.limits && value.limits.premium) {
        value.limits.premium.adaptiveWeights = false;
      }
      config = value;
    }
  });

  // Same deferred-wrap shape as 03-matches: the engine and the store exist
  // once auth.js has run, and every call this records comes later — the deck
  // ranks, and the plans page reads its counters, only once the first auth
  // state has settled, and a switch only on a click.
  // Once auth.js, the last shared script before app.js, has run: ZC.store,
  // ZC.matching and ZC.auth exist, and neither app.js nor the page's own
  // script has started anything. A script's load event comes straight after
  // it runs, as a tag in the HTML or added by loader.js. DOMContentLoaded no
  // longer waits for the page's scripts (docs/ARCHITECTURE.md §2).
  document.addEventListener('load', function shared(event) {
    if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
    document.removeEventListener('load', shared, true);
    if (bootFails && ZC.auth) {
      ZC.auth.requireAuth = function () {
        return Promise.reject(new Error('Simulated: the page could not start.'));
      };
    }
    if (noGuard && ZC.auth) ZC.auth.requireAuth = undefined;
    if (!ZC.matching || !ZC.store) return;
    const engine = ZC.matching;
    const rank = engine.rankCandidates;
    engine.rankCandidates = function (me, list, opts) {
      window.__zcAdaptive.push(!!opts && opts.adaptive === true);
      return rank.apply(engine, arguments);
    };
    const score = engine.scoreCandidate;
    engine.scoreCandidate = function (me, other, opts) {
      window.__zcScored.push(!!opts && opts.adaptive === true);
      return score.apply(engine, arguments);
    };
    const store = ZC.store;
    Object.keys(window.__zcReads).forEach(function (name) {
      const real = store[name];
      store[name] = function () {
        window.__zcReads[name] += 1;
        if (name === 'getUsage' && usageFails) {
          return Promise.reject(new Error('Failed to get document because the client is offline.'));
        }
        if (name === 'getUsage' && usageHolds) return new Promise(function () {});
        return real.apply(store, arguments);
      };
    });
  }, true);
}

module.exports = {
  title: 'The premium simulation: honest about it, and correct about it',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;

    /**
     * The deck's own account of today's budget and how it ranked, once the
     * budget read has landed. The hint under the cards is painted after the
     * first card, so reading it as soon as a card shows can catch it early.
     * @returns {Promise<{hint:string, adaptive:boolean[]}>}
     */
    async function deckState() {
      await page.waitForSelector('#deck-stack .swipe-card');
      await page.waitForFunction(function () {
        const hint = document.getElementById('usage-hint');
        return !!hint && /likes/i.test(hint.textContent || '');
      });
      return page.evaluate(function () {
        return {
          hint: (document.getElementById('usage-hint').textContent || '').trim().toLowerCase(),
          adaptive: window.__zcAdaptive.slice()
        };
      });
    }

    /** True when every ranking so far was asked for with `adaptive` set to `on`. */
    function rankedWith(deck, on) {
      return deck.adaptive.length > 0 && deck.adaptive.every(function (value) { return value === on; });
    }

    /**
     * How tall today's usage is as the page arrives — the usage read held
     * open, so the placeholder rows are still standing — and once the
     * counters have replaced them. The plan cards sit below it, so any
     * difference is how far they move as the page loads.
     * @returns {Promise<{arrived:number, loaded:number}>}
     */
    async function usageHeights() {
      const height = function () {
        return page.evaluate(function () {
          return Math.round(document.getElementById('usage-list').getBoundingClientRect().height * 10) / 10;
        });
      };
      await page.goto(ctx.base + '/subscription.html?zcusagehold=1', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-zc-nav]');
      await page.waitForFunction(function () { return window.__zcReads.getUsage > 0; });
      const arrived = await height();
      await page.goto(ctx.base + '/subscription.html', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#usage-list[aria-busy="false"]', { state: 'attached' });
      return { arrived: arrived, loaded: await height() };
    }

    /**
     * Another tab of the same account, open on Settings, painted, with its
     * reads of the account counted as this page's are.
     * @returns {Promise<Object>} the Playwright page
     */
    async function openPlanTab() {
      const tab = ctx.session.watch(await ctx.session.context.newPage());
      await tab.addInitScript(instrument);
      await tab.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await tab.waitForFunction(function () {
        return document.getElementById('input-name').value !== '';
      });
      return tab;
    }

    /**
     * What a tab shows of the plan, once it shows the one asked for or five
     * seconds have passed: the likes badge in its nav, which only Premium's
     * who-liked-you subscription paints, and the plan on its account card.
     * Bounded, and whether it got there is part of the answer. And how many
     * times the tab has read the account so far.
     * @param {Object} tab the Playwright page
     * @param {boolean} premium the plan to wait for
     * @returns {Promise<{reached:boolean, likes:(string|null), card:string, reads:number}>}
     */
    async function planIn(tab, premium) {
      const reached = await tab.waitForFunction(function (want) {
        const likes = document.querySelector('[data-badge="dashboard"]');
        const card = document.getElementById('account-badge').textContent.trim();
        return !!likes && (likes.textContent.trim() !== '') === want &&
          card === (want ? 'Premium (simulated)' : 'Free');
      }, premium, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      const shown = await tab.evaluate(function () {
        const likes = document.querySelector('[data-badge="dashboard"]');
        return {
          likes: likes ? likes.textContent.trim() : null,
          card: document.getElementById('account-badge').textContent.trim(),
          reads: window.__zcReads.getUser
        };
      });
      return { reached: reached, likes: shown.likes, card: shown.card, reads: shown.reads };
    }

    /**
     * Tabs of the same account already open on the pages that keep a copy of
     * the account of their own, each painted: a second plans page, the
     * matches page with its who-liked-you panel, the deck with its hint, and
     * the profile editor with its plan badge.
     * @returns {Promise<Object>} the Playwright pages, by name
     */
    async function openPlanPages() {
      const open = async function (path, ready) {
        const tab = ctx.session.watch(await ctx.session.context.newPage());
        await tab.goto(ctx.base + path, { waitUntil: 'domcontentloaded' });
        await tab.waitForFunction(ready);
        return tab;
      };
      return {
        plans: await open('/subscription.html', function () {
          const list = document.getElementById('usage-list');
          return !!list && list.getAttribute('aria-busy') === 'false';
        }),
        matches: await open('/matches.html', function () {
          return !document.getElementById('likes-card').classList.contains('hidden');
        }),
        deck: await open('/dashboard.html', function () {
          return /likes/i.test(document.getElementById('usage-hint').textContent || '');
        }),
        profile: await open('/profile.html', function () {
          return document.getElementById('hero-badge').textContent.trim() !== '';
        })
      };
    }

    /**
     * What each of those pages shows of the plan, once it shows the plan asked
     * for or five seconds have passed. A loop in the page rather than
     * waitForFunction, so what it shows comes back either way, with `ok`
     * saying whether it got there.
     * @param {Object} tabs from openPlanPages
     * @param {boolean} premium the plan to wait for
     * @returns {Promise<Object>} what each shows, by name
     */
    async function planPagesShow(tabs, premium) {
      return {
        plans: await tabs.plans.evaluate(async function (want) {
          const read = function () {
            const shown = {
              card: document.getElementById('plan-badge').textContent.trim(),
              premiumButton: document.getElementById('premium-cta').textContent.trim(),
              freeButton: document.getElementById('free-cta').textContent.trim()
            };
            shown.ok = shown.card === (want ? 'Premium (simulated)' : 'Free') &&
              shown.premiumButton === (want ? 'Your current plan' : 'Switch to Premium (no payment)') &&
              shown.freeButton === (want ? 'Switch back to Free' : 'Your current plan');
            return shown;
          };
          for (let i = 0; i < 50 && !read().ok; i += 1) await new Promise(function (r) { setTimeout(r, 100); });
          return read();
        }, premium),
        matches: await tabs.matches.evaluate(async function (want) {
          const read = function () {
            const shown = {
              locked: !document.getElementById('likes-badge').classList.contains('hidden'),
              placeholders: /placeholders/.test(document.getElementById('likes-body').textContent || '')
            };
            shown.ok = want ? !shown.locked && !shown.placeholders : shown.locked && shown.placeholders;
            return shown;
          };
          for (let i = 0; i < 50 && !read().ok; i += 1) await new Promise(function (r) { setTimeout(r, 100); });
          return read();
        }, premium),
        deck: await tabs.deck.evaluate(async function (want) {
          const read = function () {
            const shown = { hint: (document.getElementById('usage-hint').textContent || '').trim() };
            shown.ok = want
              ? /^Unlimited likes · .* · Premium$/.test(shown.hint)
              : /^\d+ of \d+ likes left today · .* · Free plan$/.test(shown.hint);
            return shown;
          };
          for (let i = 0; i < 50 && !read().ok; i += 1) await new Promise(function (r) { setTimeout(r, 100); });
          return read();
        }, premium),
        profile: await tabs.profile.evaluate(async function (want) {
          const read = function () {
            const shown = { badge: document.getElementById('hero-badge').textContent.trim() };
            shown.ok = shown.badge === (want ? 'Premium' : 'Free plan');
            return shown;
          };
          for (let i = 0; i < 50 && !read().ok; i += 1) await new Promise(function (r) { setTimeout(r, 100); });
          return read();
        }, premium)
      };
    }

    await page.addInitScript(instrument);
    await h.signIn(page, ctx.base);

    /* ---- the free plan, as the deck applies it, before anything changes ---- */

    // The contrast the premium checks below need: without it, a deck that gave
    // everyone the premium limits would pass them.
    const freeDeck = await deckState();
    const freeLimit = await page.evaluate(function () { return window.ZC.config.limits.free.likesPerDay; });
    t.check('on Free, the deck counts likes against the free daily limit in the table',
      freeDeck.hint.indexOf(' of ' + freeLimit + ' likes left today') !== -1,
      JSON.stringify(freeDeck.hint.slice(0, 60)));
    t.check('and ranks on the fixed weights, as the plans page says Free does',
      rankedWith(freeDeck, false), JSON.stringify(freeDeck.adaptive));

    await page.goto(ctx.base + '/subscription.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#subscription-page');

    /* ---- the disclosure itself ---- */

    const notice = ((await page.locator('#simulation-notice').textContent()) || '').toLowerCase();
    const missing = DISCLOSURE.filter(function (phrase) { return notice.indexOf(phrase) === -1; });
    t.check('the page says plainly that nothing is charged',
      missing.length === 0,
      missing.length ? 'missing from the notice: ' + missing.join(', ') : 'all present');

    // A page that takes no money has no business asking for any. This is the
    // check that would fail first if the simulation ever grew a real checkout
    // without the docs catching up.
    const paymentFields = await page.evaluate(function () {
      const suspect = /card|cvv|cvc|expiry|billing|iban|account.?number|payment|\bcc[-_ ]?(?:name|number|exp|csc)\b/i;
      return Array.prototype.filter.call(
        document.querySelectorAll('input, select, textarea'),
        function (el) {
          // The visible label counts too: a checkout field is just as much a
          // checkout field when its name is `field3` and only the text beside
          // it says "Card number".
          const labels = Array.prototype.map.call(el.labels || [], function (label) {
            return label.textContent || '';
          }).join(' ');
          return suspect.test((el.type || '') + ' ' + (el.name || '') + ' ' +
            (el.id || '') + ' ' + (el.placeholder || '') + ' ' +
            (el.getAttribute('autocomplete') || '') + ' ' + labels);
        }
      ).length;
    });
    t.check('and collects no payment details anywhere on it',
      paymentFields === 0, paymentFields + ' payment-ish field(s)');

    const cta = ((await page.locator('#premium-cta').textContent()) || '').toLowerCase();
    t.check('the upgrade button itself says there is no payment',
      cta.indexOf('no payment') !== -1, JSON.stringify(cta.trim()));

    // The tick and the cross are the only thing separating an included feature
    // from a missing one, so they have to reach a screen reader as words. Read
    // as the accessibility tree has them: a crossed-out row used to be a bare
    // "✕" in front of its name, and the rewinds row "✕ No rewinds".
    await page.waitForSelector('#free-features .plan-feature');
    const rows = (await page.locator('#free-features').ariaSnapshot())
      .split('\n')
      .map(function (line) { return /listitem: "?(.*?)"?$/.exec(line.trim()); })
      .filter(Boolean)
      .map(function (match) { return match[1]; });
    const offCount = await page.locator('#free-features .plan-feature.is-off').count();
    const unspoken = rows.filter(function (name) {
      return !/^(Included|Not included): \S/.test(name) || /^Not included: No /.test(name);
    });
    t.check('every free-plan row says whether it is included, and a missing one names the feature',
      rows.length > 0 && offCount > 0 && unspoken.length === 0 &&
        rows.filter(function (name) { return name.indexOf('Not included: ') === 0; }).length === offCount,
      unspoken.length ? 'read as: ' + JSON.stringify(unspoken) : rows.length + ' rows, ' + offCount + ' not included');

    /* ---- declining has to mean declining ---- */

    const planOf = function () {
      return page.evaluate(function () {
        return window.ZC.auth.doc ? window.ZC.auth.doc.plan : null;
      });
    };
    t.check('the account starts on the free plan', (await planOf()) === 'free', String(await planOf()));

    // Measured on Free here and on Premium below: the placeholders are drawn
    // in one shape, and Premium's unlimited rows are drawn in another.
    const freeUsage = await usageHeights();

    // Free has no rewinds, and today's usage drew that row's meter full and
    // red, the way it draws an allowance used up. A limit the plan does not
    // have is an empty track, with nothing filled in.
    const offRows = await page.evaluate(function () {
      return Array.prototype.filter.call(document.querySelectorAll('#usage-list .usage-row'), function (row) {
        return /Not on this plan/.test(row.textContent || '');
      }).map(function (row) {
        const meter = row.querySelector('.meter');
        const fill = row.querySelector('.meter-fill');
        return {
          row: (row.textContent || '').replace(/\s+/g, ' ').trim(),
          meter: !!meter && meter.getBoundingClientRect().height > 0,
          filled: fill ? Math.round(fill.getBoundingClientRect().width) : 0
        };
      });
    });
    t.check('a limit Free does not have is drawn as an empty meter, not as one used up',
      offRows.length > 0 && offRows.every(function (row) { return row.meter && row.filled === 0; }),
      offRows.length ? JSON.stringify(offRows) : 'no row says "Not on this plan"');

    await page.click('#premium-cta');
    await page.waitForSelector('.modal-backdrop .modal-body');
    const dialog = ((await page.locator('.modal-backdrop .modal-body').textContent()) || '').toLowerCase();
    const dropped = DIALOG_DISCLOSURE.filter(function (phrase) { return dialog.indexOf(phrase) === -1; });
    t.check('the confirmation repeats the disclosure rather than assuming it was read',
      dropped.length === 0,
      dropped.length ? 'missing from the dialog: ' + dropped.join(', ')
        : JSON.stringify(dialog.trim().slice(0, 80)));

    await h.clickModalAction(page, 'Not now');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    t.check('declining the confirmation leaves the plan alone',
      (await planOf()) === 'free', String(await planOf()));

    // Nor is a double-click on Switch to Premium an answer. The second click
    // of the double-click went on into the confirmation that the first opened,
    // wherever the page had the button under one of the confirmation's own:
    // at 1280x800, with the button half way down the window, under "Switch it
    // on (no payment)", and the plan was switched on with no second decision;
    // at 390x844, where the confirmation is a sheet along the bottom of the
    // window, under "Not now", which turned it down before anybody had read
    // it. The second click carried `detail` 2. So the confirmation is opened
    // once, to read where its buttons are, and turned down; the page is
    // scrolled to put Switch to Premium level with the first of them that it
    // lies across, clear of the tab bar where there is one, and the button is
    // double-clicked there; then "Not now" is pressed once, after the half
    // second within which a press is still the rest of the double-click
    // (h.waitOutRun), as a person's is. In a session of its own, so that a
    // plan switched on here cannot stand in the way of the checks below.
    const doubled = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = {};
      try {
        await h.signIn(p, ctx.base);
        await p.goto(ctx.base + '/subscription.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#usage-list[aria-busy="false"]');
        await p.click('#premium-cta');
        await p.waitForSelector('.modal-backdrop .modal-foot');
        // Read once it has finished sliding in.
        await p.waitForFunction(function () {
          const dialog = document.querySelector('.modal-backdrop .modal');
          return !!dialog && dialog.getAnimations().every(function (animation) {
            return animation.playState === 'finished';
          });
        });
        const buttons = await p.evaluate(function () {
          return Array.prototype.map.call(document.querySelectorAll('.modal-backdrop .modal-foot button'), function (button) {
            const box = button.getBoundingClientRect();
            return { label: button.textContent.trim(), left: box.left, right: box.right, top: box.top, bottom: box.bottom };
          });
        });
        await h.clickModalAction(p, 'Not now');
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
        seen.at = await p.evaluate(function (list) {
          const cta = document.getElementById('premium-cta');
          const bar = document.querySelector('.tabbar');
          const floor = bar && bar.getClientRects().length ? bar.getBoundingClientRect().top : Infinity;
          for (let i = 0; i < list.length; i += 1) {
            const b = list[i];
            const was = cta.getBoundingClientRect();
            if (was.right <= b.left || was.left >= b.right) continue;
            window.scrollTo({ top: window.scrollY + was.top - b.top, behavior: 'instant' });
            const box = cta.getBoundingClientRect();
            const x0 = Math.max(box.left, b.left);
            const x1 = Math.min(box.right, b.right);
            const y0 = Math.max(box.top, b.top);
            const y1 = Math.min(box.bottom, b.bottom, floor);
            if (x1 <= x0 || y1 <= y0) continue;
            const at = { label: b.label, x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2) };
            if (document.elementFromPoint(at.x, at.y) === cta) return at;
          }
          return null;
        }, buttons);
        if (seen.at) {
          await p.mouse.dblclick(seen.at.x, seen.at.y);
          seen.after = await p.evaluate(function () {
            const title = document.querySelector('.modal-backdrop .modal-title');
            const active = document.activeElement;
            return {
              open: title ? title.textContent.trim() : null,
              focus: active ? (active.tagName === 'BUTTON' ? active.textContent.trim() : active.tagName) : null
            };
          });
          if (seen.after.open) {
            await h.waitOutRun(p);
            await h.clickModalAction(p, 'Not now');
            await p.waitForSelector('.modal-backdrop', { state: 'detached' });
          } else {
            // A switch the second click made, given the time to land.
            await p.waitForFunction(function () {
              return window.ZC.auth.doc && window.ZC.auth.doc.plan === 'premium';
            }, null, { timeout: 3000 }).catch(function () {});
          }
          seen.plan = await p.evaluate(function () { return window.ZC.auth.doc ? window.ZC.auth.doc.plan : null; });
        }
      } catch (err) {
        // Said by the check below, so the checks after it still run.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const twice = doubled.seen;
    t.check('a double-click on Switch to Premium, with the button under one of its confirmation\'s, goes no further than the confirmation: that stays up with the focus where it opened, and a press on Not now keeps the plan Free',
      !twice.error && doubled.errors.length === 0 && !!twice.at && !!twice.after &&
        twice.after.open === 'Switch on the simulated Premium plan?' && twice.after.focus === 'Switch it on (no payment)' &&
        twice.plan === 'free',
      (twice.error ? twice.error + '; ' : '') +
        (doubled.errors.length ? doubled.errors.length + ' error(s); ' : '') +
        (twice.at ? 'double-clicked under ' + JSON.stringify(twice.at.label) : 'the page could not put the button under any of the confirmation\'s') +
        '; after it ' + JSON.stringify(twice.after || null) + '; plan ' + JSON.stringify(twice.plan || null) +
        (doubled.errors.length ? ' | ' + doubled.errors[0] : ''));

    /* ---- accepting it, and the entitlement that follows ---- */

    // And a tab of the same account already open on Settings, for the check
    // after the reads below. Each tab keeps its own copy of the account's
    // document, and only the tab that switched re-read its copy, so this one
    // went on with the plan it loaded with until it was reloaded: no likes
    // badge, and "Free" on its account card. Its showing Free first is what
    // makes Premium afterwards mean the switch.
    const upgradeTab = await openPlanTab();
    const upgradeTabBefore = await planIn(upgradeTab, false);
    // And tabs already open on the pages that keep a copy of the account of
    // their own, for the checks after Settings': they painted from the copy
    // they loaded with and kept it through the re-read the switch has them
    // make, so a second plans page went on offering the upgrade, the matches
    // page blurring who liked you, the deck counting the free plan's likes,
    // and the profile editor saying "Free plan", until each was reloaded.
    // They stay open for the switch back to Free.
    const planPages = await openPlanPages();
    const planPagesBefore = await planPagesShow(planPages, false);

    await page.click('#premium-cta');
    // Counted from the confirmation on, so the page's own boot is not in it.
    await page.evaluate(function () { window.__zcReads = { getUser: 0, getUsage: 0, updateUser: 0 }; });
    await h.clickModalAction(page, 'Switch it on (no payment)');
    await page.waitForFunction(function () {
      return window.ZC.auth.doc && window.ZC.auth.doc.plan === 'premium';
    });
    t.check('accepting it switches the plan on', (await planOf()) === 'premium', 'premium');

    // The toast is raised once the switch has finished repainting, so every read
    // it was going to make has been made. In firebase mode each of these calls
    // is one billed read of users/{uid}: updateUser's is the transaction's own,
    // and getUser's is auth.js refreshing the cached profile. The counters need
    // no third: the write hands back the document it committed, usage and all.
    await page.locator('.toast', { hasText: 'Premium simulation on' }).waitFor();
    const reads = await page.evaluate(function () { return window.__zcReads; });
    t.check('switching reads the account twice, not a third time for the counters the write returned',
      reads.updateUser === 1 && reads.getUser === 1 && reads.getUsage === 0,
      JSON.stringify(reads));

    const upgradeTabAfter = await planIn(upgradeTab, true);
    await upgradeTab.close();
    t.check('a tab already open takes the switch up, and its nav starts counting who liked you',
      upgradeTabBefore.likes === '' && /^[1-9]\d*\+?$/.test(upgradeTabAfter.likes || ''),
      JSON.stringify({ before: upgradeTabBefore, after: upgradeTabAfter }));
    t.check('and Settings there says Premium on its account card',
      upgradeTabBefore.card === 'Free' && upgradeTabAfter.card === 'Premium (simulated)',
      JSON.stringify({ before: upgradeTabBefore.card, after: upgradeTabAfter.card }));
    const planPagesUp = await planPagesShow(planPages, true);
    t.check('a second plans page open takes the switch up on its plan card and both buttons',
      planPagesBefore.plans.ok && planPagesUp.plans.ok,
      JSON.stringify({ before: planPagesBefore.plans, after: planPagesUp.plans }));
    t.check('and the matches page there shows who liked you, rather than placeholders',
      planPagesBefore.matches.ok && planPagesUp.matches.ok,
      JSON.stringify({ before: planPagesBefore.matches, after: planPagesUp.matches }));
    t.check('and the deck there counts on the premium budgets',
      planPagesBefore.deck.ok && planPagesUp.deck.ok,
      JSON.stringify({ before: planPagesBefore.deck, after: planPagesUp.deck }));
    t.check('and the profile editor there says Premium on its badge',
      planPagesBefore.profile.ok && planPagesUp.profile.ok,
      JSON.stringify({ before: planPagesBefore.profile, after: planPagesUp.profile }));

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#subscription-page');
    await page.waitForFunction(function () { return !!window.ZC.auth.doc; });
    t.check('and it survives a reload, so it was stored rather than shown',
      (await planOf()) === 'premium', String(await planOf()));

    // Premium's unlimited rows are a pill with no meter, and they came out
    // 10px shorter than the metered placeholders they replace, so loading the
    // page pulled the plan cards and their switch buttons up by 20px.
    const premiumUsage = await usageHeights();

    // The point of the switch: the deck has to actually treat the account
    // differently. The word "Premium" in the hint is no evidence of that — it
    // is the plan field, printed back. "Unlimited likes" is: it is drawn only
    // when the store's answer carries the premium limit from the table.
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    const premiumDeck = await deckState();
    t.check('the deck applies the premium limits, not just the premium label',
      premiumDeck.hint.indexOf('unlimited likes') !== -1, JSON.stringify(premiumDeck.hint.slice(0, 60)));
    t.check('and ranks with the adaptive term the plans page promises Premium',
      rankedWith(premiumDeck, true), JSON.stringify(premiumDeck.adaptive));

    /* ---- the limits table is the one source, for the deck and the page alike ---- */

    // The same account, with the table saying premium ranks on fixed weights.
    // A gate that asks the plan's name instead of the table still turns the
    // term on here, and the plans page — which does read the table — then
    // advertises the opposite of what the deck does.
    await page.goto(ctx.base + '/dashboard.html?zcfixedweights=1', { waitUntil: 'domcontentloaded' });
    const fixedDeck = await deckState();
    t.check('the deck takes the adaptive term from the limits table, not from the plan name',
      rankedWith(fixedDeck, false), JSON.stringify(fixedDeck.adaptive));

    await page.goto(ctx.base + '/subscription.html?zcfixedweights=1', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#feature-rows tr');
    const rankingRow = await page.evaluate(function () {
      const row = Array.prototype.filter.call(document.querySelectorAll('#feature-rows tr'), function (tr) {
        return /adapts to your swipes/i.test(tr.querySelector('th').textContent || '');
      })[0];
      return row ? row.querySelectorAll('td')[1].textContent.trim() : null;
    });
    t.check('and the plans page, reading the same table, says what that deck does',
      rankingRow === 'Off — fixed weights', JSON.stringify(rankingRow));

    // And the third reader: a match's full card on the matches page scores
    // them again. It asked the plan's name, so under this table it scored with
    // the adaptive term the deck had just ranked them without.
    await page.goto(ctx.base + '/matches.html?zcfixedweights=1', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    await page.locator('#match-list .match-row').first().click();
    await page.waitForSelector('#chat:not(.hidden)');
    await page.click('#chat-menu');
    await h.clickModalAction(page, 'View profile');
    await page.waitForSelector('.modal-backdrop .swipe-card');
    const scored = await page.evaluate(function () { return window.__zcScored.slice(); });
    t.check('and so does a match\'s card on the matches page',
      scored.length > 0 && scored.every(function (adaptive) { return adaptive === false; }), JSON.stringify(scored));
    // After the half second (h.waitOutRun): at 390x844 the card's Close is
    // 21px from where View profile was pressed, and a press on it 284 to
    // 351 ms after that one was let go, as the rest of its run. Nothing here
    // waits for the card to close, so the page went on with it open.
    await h.waitOutRun(page);
    await h.clickModalAction(page, 'Close');

    /* ---- a usage read that fails is not a day with nothing used ---- */

    // Offline, or on any Firestore error, the counters are unknown. Painting
    // zeros tells someone who has used every like today that they have all of
    // them left.
    await page.goto(ctx.base + '/subscription.html?zcusagefail=1', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#usage-list[aria-busy="false"]');
    const unread = await page.evaluate(function () {
      return {
        asked: window.__zcReads.getUsage,
        list: (document.getElementById('usage-list').textContent || '').replace(/\s+/g, ' ').trim(),
        height: Math.round(document.getElementById('usage-list').getBoundingClientRect().height * 10) / 10
      };
    });
    t.check('a usage read that fails says so, rather than showing a full allowance',
      unread.asked > 0 && /could not be read/i.test(unread.list) &&
      !/\bleft\b|\bused\b|no daily limit/i.test(unread.list),
      JSON.stringify({ asked: unread.asked, list: unread.list }));

    // Three ways today's usage can land: Free's rows, Premium's, and the one
    // line a failed read draws. The plan cards sit below it, so any change in
    // its height is how far they move as the page loads. Premium's unlimited
    // rows have no meter and came out 10px shorter than the placeholders; the
    // failed read's line, 130px shorter.
    const steady = function (arrived, loaded) { return Math.abs(arrived - loaded) <= 1; };
    t.check('today\'s usage is as tall as it arrives when the counters land, on Free, on Premium, and unread',
      steady(freeUsage.arrived, freeUsage.loaded) && steady(premiumUsage.arrived, premiumUsage.loaded) &&
        steady(premiumUsage.arrived, unread.height),
      'free ' + freeUsage.arrived + ' -> ' + freeUsage.loaded + 'px, premium ' +
        premiumUsage.arrived + ' -> ' + premiumUsage.loaded + 'px, unread ' + premiumUsage.arrived +
        ' -> ' + unread.height + 'px');

    /* ---- a page that cannot start leaves no placeholder behind ---- */

    // subscription.html arrives with placeholder usage rows so the plan cards
    // are painted where they will stay. Every path that settles the list has
    // to replace them; this is the one that does not draw rows of its own.
    // Two ways in: the guard rejecting, and the guard missing altogether, as
    // it is when auth.js did not load. The second returned before the first's
    // clean-up and left the rows up, still marked busy, with only a toast to
    // say anything had gone wrong.
    const unstarted = {};
    ctx.session.expectConsoleError(/plans page could not start|needs auth\.js/);
    for (const how of ['zcbootfail', 'zcnoguard']) {
      await page.goto(ctx.base + '/subscription.html?' + how + '=1', { waitUntil: 'domcontentloaded' });
      // Attached rather than visible: a list emptied as it should be has no
      // height, and Playwright's default wait would never call it visible.
      // Bounded, so a page that never settles is reported by the check below
      // rather than ending the spec on a timeout.
      await page.waitForSelector('#usage-list[aria-busy="false"]', { state: 'attached', timeout: 5000 })
        .catch(function () {});
      unstarted[how] = await page.evaluate(function () {
        return {
          summary: (document.getElementById('plan-summary').textContent || '').trim(),
          busy: document.getElementById('usage-list').getAttribute('aria-busy'),
          rows: document.querySelectorAll('#usage-list > *').length
        };
      });
    }
    ctx.session.expectConsoleError(null);
    t.check('a plans page that cannot start says so, and leaves no placeholder usage rows standing',
      Object.keys(unstarted).every(function (how) {
        return /could not be loaded/i.test(unstarted[how].summary) &&
          unstarted[how].busy === 'false' && unstarted[how].rows === 0;
      }),
      JSON.stringify(unstarted));

    /* ---- and back, because a simulation you cannot leave is worse ---- */

    await page.goto(ctx.base + '/subscription.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#free-cta');
    await page.waitForSelector('#usage-list[aria-busy="false"]');
    // The counters a switch gets back can belong to a day that has ended: a page
    // left open across midnight. Stored here as yesterday at the ceiling, so
    // showing them as today's would be loud. The store has to be asked instead,
    // and its roll-over is what answers.
    await page.evaluate(function () {
      const yesterday = window.ZC.util.todayKey(new Date(Date.now() - 24 * 60 * 60 * 1000));
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, {
        usage: { date: yesterday, likes: 25, superLikes: 1, rewinds: 3 }
      }).then(function () {
        window.__zcReads = { getUser: 0, getUsage: 0, updateUser: 0 };
      });
    });
    // The other direction, for a tab of the same account already open: its
    // likes badge counting first is what makes an empty one afterwards mean
    // the switch, rather than a subscription that never spoke.
    const downgradeTab = await openPlanTab();
    const downgradeTabBefore = await planIn(downgradeTab, true);
    // The tabs opened before the upgrade, still open: their showing Premium
    // first is what makes Free afterwards mean the switch back.
    const planPagesBeforeDown = await planPagesShow(planPages, true);
    await page.click('#free-cta');
    await h.clickModalAction(page, 'Switch back to Free');
    await page.waitForFunction(function () {
      return window.ZC.auth.doc && window.ZC.auth.doc.plan === 'free';
    });
    const after = await page.evaluate(function () {
      return { plan: window.ZC.auth.doc.plan, since: window.ZC.auth.doc.planSince };
    });
    t.check('switching back to Free clears the premium stamp as well as the plan',
      after.plan === 'free' && !after.since, JSON.stringify(after));

    await page.locator('.toast', { hasText: 'Back on the Free plan' }).waitFor();
    const rolled = await page.evaluate(function () {
      return {
        asked: window.__zcReads.getUsage,
        list: (document.getElementById('usage-list').textContent || '').replace(/\s+/g, ' ').trim()
      };
    });
    t.check('counters the switch returned from an earlier day go to the store, not onto the page',
      rolled.asked === 1 && new RegExp('Likes ?0 of ' + freeLimit + ' used').test(rolled.list),
      JSON.stringify(rolled));

    const downgradeTabAfter = await planIn(downgradeTab, false);
    await downgradeTab.close();
    t.check('a tab already open takes the switch back to Free up too, and its nav stops counting who liked you',
      /^[1-9]\d*\+?$/.test(downgradeTabBefore.likes || '') && downgradeTabAfter.likes === '',
      JSON.stringify({ before: downgradeTabBefore, after: downgradeTabAfter }));
    t.check('and Settings there says Free on its account card again',
      downgradeTabBefore.card === 'Premium (simulated)' && downgradeTabAfter.card === 'Free',
      JSON.stringify({ before: downgradeTabBefore.card, after: downgradeTabAfter.card }));
    const planPagesDown = await planPagesShow(planPages, false);
    await Promise.all(Object.keys(planPages).map(function (name) { return planPages[name].close(); }));
    t.check('and the plans page, the matches page, the deck and the profile editor still open take it back to Free too',
      Object.keys(planPagesDown).every(function (name) {
        return planPagesBeforeDown[name].ok && planPagesDown[name].ok;
      }),
      JSON.stringify({ before: planPagesBeforeDown, after: planPagesDown }));

    // What taking a switch up costs a tab already open: in firebase mode each
    // of these calls is one billed read of users/{uid}, against a Spark quota
    // of 50,000 reads a day, so it is counted, both ways.
    const upgradeReads = upgradeTabAfter.reads - upgradeTabBefore.reads;
    const downgradeReads = downgradeTabAfter.reads - downgradeTabBefore.reads;
    t.check('each switch costs a tab already open one read of the account',
      upgradeReads === 1 && downgradeReads === 1,
      'to Premium ' + upgradeReads + ', back to Free ' + downgradeReads);
  }
};
