/* ==========================================================================
   Zero Cost AI Dating — plans
   An honest plan comparison. Premium is a local simulation: switching it on
   writes plan: 'premium' to your own user document and nothing else happens —
   no payment, no request, no third party. It exists so the daily limits and
   the premium-only paths can actually be exercised.

   Every limit on this page is read from ZC.config.limits. The store's
   canSpend() takes the daily budgets from the same table, app.js and
   matches.js the who-liked-you flag, and the deck its adaptive ranking — and
   a row here is only honest while the code that applies it reads the same
   entry. `adaptiveWeights` was printed from this table while the deck decided
   by the plan's name, so changing it changed this page and nothing else;
   e2e/specs/11-subscription.e2e.js now changes it and checks both.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;

  // This file is the plans page script; every other page has no such root.
  const root = document.getElementById('subscription-page');
  if (!root) return;
  if (!ZC.util || typeof ZC.util.el !== 'function') {
    console.error('[zc] subscription.js needs js/utils.js to be loaded first.');
    return;
  }
  // Tolerate being loaded twice.
  if (root.dataset.zcSubscription === '1') return;
  root.dataset.zcSubscription = '1';

  const util = ZC.util;
  const ui = ZC.ui || {};
  const el = util.el;

  /* ------------------------------------------------------------------------
     1. Limits and copy
     ------------------------------------------------------------------------ */

  /** Fallbacks only matter if firebase-config.js failed to load. */
  const LIMITS = (ZC.config && ZC.config.limits) || {
    free: { likesPerDay: 25, superLikesPerDay: 1, rewinds: 0, seeLikedYou: false, adaptiveWeights: false },
    premium: { likesPerDay: Infinity, superLikesPerDay: 5, rewinds: Infinity, seeLikedYou: true, adaptiveWeights: true }
  };

  /**
   * Render a numeric limit for a table cell.
   * @param {number} value a limit from ZC.config.limits
   * @returns {string}
   */
  function limitText(value) {
    if (value === Infinity) return 'Unlimited';
    if (!value) return 'Not included';
    return String(value);
  }

  /** The comparison table, built from the live limits table. */
  const FEATURES = [
    {
      label: 'Likes a day',
      free: limitText(LIMITS.free.likesPerDay),
      premium: limitText(LIMITS.premium.likesPerDay)
    },
    {
      label: 'Super likes a day',
      free: limitText(LIMITS.free.superLikesPerDay),
      premium: limitText(LIMITS.premium.superLikesPerDay)
    },
    {
      label: 'Rewinds a day',
      free: limitText(LIMITS.free.rewinds),
      premium: limitText(LIMITS.premium.rewinds)
    },
    {
      label: 'See who liked you',
      free: LIMITS.free.seeLikedYou ? 'Shown' : 'Hidden behind a blur',
      premium: LIMITS.premium.seeLikedYou ? 'Shown in full' : 'Hidden behind a blur'
    },
    {
      label: 'Ranking adapts to your swipes',
      free: LIMITS.free.adaptiveWeights ? 'On' : 'Off — fixed weights',
      premium: LIMITS.premium.adaptiveWeights ? 'On' : 'Off — fixed weights'
    },
    { label: 'Reasons behind every match score', free: 'Always', premium: 'Always' },
    { label: 'Messages with your matches', free: 'Unlimited', premium: 'Unlimited' },
    { label: 'Ads, trackers and data sales', free: 'None', premium: 'None' },
    { label: 'What it costs you', free: '$0', premium: '$0 — the upgrade is simulated' }
  ];

  /**
   * Render a daily allowance as a plan bullet. A zero allowance is just the
   * feature's name, because its row is crossed out — the cross says "not
   * included", and to a screen reader the stylesheet says it in words. This
   * returned "No rewinds", which under the cross read "✕ No rewinds", and
   * aloud "Not included: No rewinds".
   * @param {number} value a limit from ZC.config.limits
   * @param {string} singular e.g. 'like'
   * @param {string} plural e.g. 'likes'
   * @returns {string}
   */
  function countText(value, singular, plural) {
    if (value === Infinity) return 'Unlimited ' + plural;
    if (!value) return plural.charAt(0).toUpperCase() + plural.slice(1);
    return value + ' ' + (value === 1 ? singular : plural) + ' a day';
  }

  /**
   * Bullet lists on the two plan cards. `on: false` renders as a crossed-out
   * row, so every count row is on exactly when its allowance is non-zero.
   */
  const FREE_BULLETS = [
    { text: countText(LIMITS.free.likesPerDay, 'like', 'likes'), on: !!LIMITS.free.likesPerDay },
    { text: countText(LIMITS.free.superLikesPerDay, 'super like', 'super likes'), on: !!LIMITS.free.superLikesPerDay },
    { text: 'Every score explained, in plain language', on: true },
    { text: 'Unlimited messages with your matches', on: true },
    { text: 'No ads, no trackers, no data sales', on: true },
    // Crossed-out rows name the feature, so the ✕ is never a double negative.
    { text: countText(LIMITS.free.rewinds, 'rewind', 'rewinds'), on: !!LIMITS.free.rewinds },
    { text: 'See who liked you', on: !!LIMITS.free.seeLikedYou },
    { text: 'Ranking that learns from your swipes', on: !!LIMITS.free.adaptiveWeights }
  ];

  const PREMIUM_BULLETS = [
    { text: countText(LIMITS.premium.likesPerDay, 'like', 'likes'), on: !!LIMITS.premium.likesPerDay },
    { text: countText(LIMITS.premium.superLikesPerDay, 'super like', 'super likes'), on: !!LIMITS.premium.superLikesPerDay },
    { text: countText(LIMITS.premium.rewinds, 'rewind', 'rewinds'), on: !!LIMITS.premium.rewinds },
    { text: 'See everyone who liked you', on: !!LIMITS.premium.seeLikedYou },
    { text: 'Ranking learns from what you swipe on', on: !!LIMITS.premium.adaptiveWeights },
    { text: 'Everything on the Free plan', on: true },
    { text: 'Costs nothing, because nothing is charged', on: true }
  ];

  /** Which usage counter belongs to which limit, in display order. */
  const USAGE_ROWS = [
    { field: 'likes', limitKey: 'likesPerDay', label: 'Likes' },
    { field: 'superLikes', limitKey: 'superLikesPerDay', label: 'Super likes' },
    { field: 'rewinds', limitKey: 'rewinds', label: 'Rewinds' }
  ];

  /* ------------------------------------------------------------------------
     2. DOM handles
     ------------------------------------------------------------------------ */

  const dom = {
    planBadge: document.getElementById('plan-badge'),
    planSummary: document.getElementById('plan-summary'),
    usageList: document.getElementById('usage-list'),
    usageReset: document.getElementById('usage-reset'),
    planFree: document.getElementById('plan-free'),
    planPremium: document.getElementById('plan-premium'),
    freeFeatures: document.getElementById('free-features'),
    premiumFeatures: document.getElementById('premium-features'),
    freeName: document.getElementById('free-name'),
    premiumName: document.getElementById('premium-name'),
    freeCta: document.getElementById('free-cta'),
    premiumCta: document.getElementById('premium-cta'),
    featureRows: document.getElementById('feature-rows')
  };

  /** The signed-in user document. */
  let me = null;

  /** Plan switches this page has out (see onAccountDoc). */
  let switching = 0;

  /**
   * The button of the switch this page has out, and whether it showed its
   * focus ring when the switch was confirmed (see renderPlanCards), or null.
   */
  let pressed = null;

  /**
   * Fire a toast when the overlay layer is present.
   * @param {string} message text to show
   * @param {'info'|'success'|'warn'|'error'} [kind='info'] tone
   * @returns {void}
   */
  function toast(message, kind) {
    if (typeof ui.toast === 'function') ui.toast(message, kind || 'info');
  }

  /**
   * Put a button into or out of its loading state.
   * @param {HTMLElement} button the control
   * @param {boolean} on whether work is running
   * @param {string} [label] text while busy
   * @returns {void}
   */
  function busy(button, on, label) {
    if (!button) return;
    if (typeof ui.setBusy === 'function') {
      ui.setBusy(button, on, label);
      return;
    }
    button.disabled = !!on;
  }

  /**
   * Whether the focused element shows its focus ring. The page hands the
   * focus on from a control that went away to its neighbour only when it
   * does, because then the person can see where it went. In Chromium 158 the
   * ring shows on what Tab has focused and on what a script focuses after a
   * key press, such as the button a confirmation answered from the keyboard
   * gives the focus back to. It does not show on a button a click, a tap or a
   * screen reader's activation has just focused (Chromium focuses all three
   * as a mouse press), nor on what a script focuses after that, nor on
   * anything while the window or tab is not in front. A browser that does
   * not know :focus-visible throws on it, and is answered no.
   * @param {Element|null} node the focused element
   * @returns {boolean}
   */
  function showsRing(node) {
    try {
      return !!node && node !== document.body && node.matches(':focus-visible');
    } catch (err) {
      return false;
    }
  }

  /**
   * Empty a node.
   * @param {HTMLElement} node container to clear
   * @returns {HTMLElement} the same node
   */
  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  /* ------------------------------------------------------------------------
     3. Static sections
     ------------------------------------------------------------------------ */

  /**
   * Fill one plan card's bullet list.
   * @param {HTMLElement} list the .plan-features element
   * @param {Array<{text:string, on:boolean}>} bullets what the plan does and does not do
   * @returns {void}
   */
  function renderBullets(list, bullets) {
    clear(list);
    bullets.forEach(function (bullet) {
      list.appendChild(el('li', {
        class: 'plan-feature' + (bullet.on ? '' : ' is-off'),
        text: bullet.text
      }));
    });
  }

  /**
   * Fill the feature comparison table.
   * @returns {void}
   */
  function renderTable() {
    clear(dom.featureRows);
    FEATURES.forEach(function (feature) {
      dom.featureRows.appendChild(el('tr', {}, [
        el('th', { text: feature.label, attrs: { scope: 'row' } }),
        el('td', { text: feature.free }),
        el('td', { text: feature.premium })
      ]));
    });
  }

  /* ------------------------------------------------------------------------
     4. Current plan and today's usage
     ------------------------------------------------------------------------ */

  /**
   * How long until the daily counters reset, in words: until the next local
   * midnight, or, when the counters are filed under a later day than this
   * device's own, until the local midnight that ends that day. A record up
   * to a day ahead is another device's later day on the account, spent
   * against until this device's own day passes its date (data-store.js
   * USAGE_DAYS_AHEAD). Counted to the next midnight instead, this page on a
   * device put back to 22:31, with the next day's likes spent, said the
   * counters reset in about 1 hour, and at 00:03 they were still spent.
   * @param {string} [day] the YYYY-MM-DD day the counters are filed under
   * @returns {string} e.g. 'in about 5 hours'
   */
  function timeToMidnight(day) {
    const now = new Date();
    const later = typeof day === 'string' && day > util.todayKey(now) ? util.toDate(day) : null;
    const from = later || now;
    const midnight = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1, 0, 0, 0, 0);
    const minutes = Math.max(1, Math.round((midnight.getTime() - now.getTime()) / 60000));
    if (minutes < 60) return 'in ' + minutes + (minutes === 1 ? ' minute' : ' minutes');
    const hours = Math.round(minutes / 60);
    return 'in about ' + hours + (hours === 1 ? ' hour' : ' hours');
  }

  /**
   * One usage row: the counter, its limit and a meter when the limit is finite.
   * @param {Object} row entry from USAGE_ROWS
   * @param {Object} usage today's counters
   * @param {Object} limits the active plan's limits
   * @returns {HTMLElement}
   */
  function usageRow(row, usage, limits) {
    const used = Math.max(0, Number(usage[row.field]) || 0);
    const limit = limits[row.limitKey];
    const wrap = el('div', { class: 'stack stack-sm usage-row' });

    if (limit === Infinity) {
      wrap.appendChild(el('div', { class: 'spread' }, [
        el('span', { text: row.label }),
        el('span', { class: 'pill', text: used + ' today · no daily limit' })
      ]));
      return wrap;
    }

    const remaining = Math.max(0, limit - used);
    wrap.appendChild(el('div', { class: 'spread' }, [
      el('span', { text: row.label }),
      el('span', {
        class: 'text-muted',
        text: limit === 0
          ? 'Not on this plan'
          : used + ' of ' + limit + ' used · ' + remaining + ' left'
      })
    ]));

    // The meter is decoration for a number that is already written out, so it
    // is hidden from assistive tech rather than repeated. A feature the plan
    // does not have gets an empty track and no fill: it was drawn full and
    // red, which reads as an allowance used up rather than one never given.
    if (limit === 0) {
      wrap.appendChild(el('div', { class: 'meter is-off', attrs: { 'aria-hidden': 'true' } }));
      return wrap;
    }
    const pct = Math.min(100, Math.round((used / limit) * 100));
    const fill = el('div', { class: 'meter-fill' + (pct >= 100 ? ' is-weak' : '') });
    fill.style.setProperty('width', pct + '%');
    wrap.appendChild(el('div', { class: 'meter', attrs: { 'aria-hidden': 'true' } }, [fill]));
    return wrap;
  }

  /**
   * Repaint the "your plan" card from the user document and today's counters.
   * @param {Object|null} usage today's counters, or null when they could not be read
   * @returns {void}
   */
  function renderCurrent(usage) {
    const premium = me.plan === 'premium';
    const limits = premium ? LIMITS.premium : LIMITS.free;

    dom.planBadge.textContent = premium ? 'Premium (simulated)' : 'Free';
    dom.planBadge.classList.toggle('badge-premium', premium);

    dom.planSummary.textContent = premium
      ? 'You are on the simulated Premium plan' +
        (me.planSince ? ', switched on ' + util.fmtDate(me.planSince) + '.' : '.') +
        ' Nothing was charged and nothing is owed — it is a flag on your own profile, and you can switch back below.'
      : 'You are on the Free plan, which is the real one. Premium below is a simulation you can switch on to see how the limits and the premium-only features behave.';

    // Measured before the rows go, for the branch below that draws one line.
    const held = dom.usageList.offsetHeight;
    clear(dom.usageList);
    dom.usageList.setAttribute('aria-busy', 'false');
    // Unknown is not zero. Rows of untouched counters here would tell someone
    // who has used every like today that they have all of them left.
    if (!usage) {
      // One line where three rows were would pull the plan cards and their
      // buttons a hundred pixels up the page, so the list keeps its height.
      dom.usageList.style.setProperty('min-height', held + 'px');
      dom.usageList.appendChild(el('p', {
        class: 'text-muted',
        text: 'Today\'s usage could not be read, so it is not shown. Reload the page to try again.'
      }));
    } else {
      dom.usageList.style.removeProperty('min-height');
      USAGE_ROWS.forEach(function (row) {
        dom.usageList.appendChild(usageRow(row, usage, limits));
      });
    }
    dom.usageReset.textContent = 'Counters reset at midnight, ' + timeToMidnight(usage && usage.date) +
      '. Passing on someone never costs anything.';
  }

  /**
   * Mark which plan card is the current one and set both button labels.
   * @returns {void}
   */
  function renderPlanCards() {
    const premium = me.plan === 'premium';
    // The button that switched the plan becomes "Your current plan", which is
    // disabled, just after the confirmation has given the focus back to it. A
    // disabled button cannot keep the focus, so Chromium dropped it on <body>,
    // switching either way, and a screen reader was moved to the document.
    // The focus goes to the other plan's button, which this enables, and the
    // page moves only as far as it takes to show that button. On a phone the
    // plans are stacked, and focus() centres what it focuses: it pulled the
    // page 406px up after a switch to Premium. Read before disabling, because
    // Chromium 141 has the focus on <body> within the task that disables it.
    // Only when that focus shows its ring (see showsRing), as it does after a
    // switch confirmed from the keyboard: confirmed with the mouse, the focus
    // went unseen to the other plan's button, and the Space a mouse user
    // presses to scroll the page opened that switch's confirmation instead.
    // Confirmed with no ring, the focus goes to the name of the plan switched
    // to, a heading no key presses, and not to <body>: a screen reader's
    // activation is such a confirmation, Chromium focusing what it activates
    // as a mouse press does, and on <body> the screen reader was moved to the
    // document again. On the heading the Space still scrolls the page.
    //
    // The ring is the one the switch's button showed when the switch was
    // confirmed (onUpgrade, onDowngrade). Read here, after the switch's round
    // trip, it was the ring of whatever window was in front by then, and a
    // window that is not in front shows none: in Chromium's full build, with
    // the switch's call held while another tab was in front, a switch
    // confirmed from the keyboard was not handed on, and the focus was on
    // <body> when the page came back. In firebase mode the network holds the
    // call.
    const focused = document.activeElement;
    const keyed = pressed && pressed.button === focused ? pressed.ring : showsRing(focused);

    dom.planFree.classList.toggle('is-current', !premium);
    dom.planPremium.classList.toggle('is-current', premium);

    dom.freeCta.textContent = premium ? 'Switch back to Free' : 'Your current plan';
    dom.freeCta.disabled = !premium;
    dom.freeCta.setAttribute('aria-disabled', String(!premium));

    dom.premiumCta.textContent = premium ? 'Your current plan' : 'Switch to Premium (no payment)';
    dom.premiumCta.disabled = premium;
    dom.premiumCta.setAttribute('aria-disabled', String(premium));

    const gone = focused === dom.freeCta && dom.freeCta.disabled ? dom.freeCta
      : focused === dom.premiumCta && dom.premiumCta.disabled ? dom.premiumCta : null;
    if (!gone) return;
    const other = gone === dom.freeCta ? dom.premiumCta : dom.freeCta;
    if (keyed) {
      other.focus({ preventScroll: true });
      other.scrollIntoView({ block: 'nearest' });
    } else {
      (gone === dom.freeCta ? dom.freeName : dom.premiumName).focus({ preventScroll: true });
    }
  }

  /**
   * Re-read today's counters and repaint everything that depends on the plan.
   * A read that fails is shown as one, on the card and in a toast, the way a
   * plan that fails to load is in boot() — not painted as a day with nothing
   * used.
   * @returns {Promise<void>}
   */
  async function refresh() {
    let usage = null;
    try {
      usage = await ZC.store.getUsage(me.uid);
    } catch (err) {
      console.warn('[zc] Could not read today\'s usage.', err);
      toast('Could not read today\'s usage.', 'error');
    }
    renderCurrent(usage);
    renderPlanCards();
  }

  /**
   * Whether a usage record already in hand is today's. The store trusts a
   * stored record dated today, and one dated up to a day after it as well,
   * which another device of the account is spending on its own later day
   * (`usageCurrent` in data-store.js). Only today's is painted from here; a
   * record from any other day goes back to the store, for one read, because
   * deciding what it means today is the store's job.
   * @param {Object} usage a usage record from a user document
   * @returns {boolean}
   */
  function isToday(usage) {
    return !!usage && usage.date === util.todayKey();
  }

  /* ------------------------------------------------------------------------
     5. Switching plans
     ------------------------------------------------------------------------ */

  /**
   * Write the new plan to the user document and repaint.
   * @param {'free'|'premium'} plan the plan to move to
   * @returns {Promise<void>}
   */
  async function setPlan(plan) {
    switching += 1;
    try {
      await switchPlan(plan);
    } finally {
      switching -= 1;
    }
  }

  /**
   * The body of setPlan, with the switch counted as out.
   * @param {'free'|'premium'} plan the plan to move to
   * @returns {Promise<void>}
   */
  async function switchPlan(plan) {
    const updated = await ZC.store.updateUser(me.uid, {
      plan: plan,
      planSince: plan === 'premium' ? new Date().toISOString() : null
    });
    me = updated || me;
    // Keep auth.js's cached copy in step: the badge sync below reads the plan
    // off it. That costs a read of users/{uid}, because ZC.auth.refresh()
    // fetches the document rather than taking the one the write returned.
    if (ZC.auth && typeof ZC.auth.refresh === 'function') {
      try {
        await ZC.auth.refresh();
      } catch (err) {
        console.warn('[zc] Plan saved but the cached profile did not refresh.', err);
      }
    }
    // That re-read was this tab's own. The other open tabs of this browser
    // hold copies of their own, and the plan decides whether their likes
    // badge is subscribed at all, so they re-read theirs as well, as they do
    // after the notifications switch in Settings.
    if (ZC.app && typeof ZC.app.accountChanged === 'function') ZC.app.accountChanged();
    // The write hands back the document it committed, counters included — in
    // firebase mode, as its own transaction read them. Fetching them again was
    // a third read of users/{uid} on every switch, for the same bytes.
    // Counters dated another day still go to the store, whose roll-over
    // decides what they mean today.
    if (updated && isToday(updated.usage)) {
      renderCurrent(updated.usage);
      renderPlanCards();
    } else {
      await refresh();
    }
    // The "who liked you" badge only exists on the premium plan.
    if (ZC.app && typeof ZC.app.refreshBadges === 'function') ZC.app.refreshBadges(true);
  }

  /**
   * Take up each newer copy of the account handed to this page, such as the
   * re-read another tab's plan switch has it make (app.js `accountChanged`),
   * and repaint what the plan decides when that changed: the plan card and
   * both buttons. The page painted from the copy it loaded with and kept it,
   * so a second plans page went on offering an upgrade the account already
   * had, beside a nav counting who liked you. The card's counters come from
   * the copy when they are today's, as after a switch here; from another day
   * they go to the store, whose roll-over decides what they mean, for one
   * read. A copy handed over while a switch here is out can be from before
   * it, and that switch paints what it settles on.
   * @param {Object|null} doc UserDoc, or null once signed out
   * @returns {void}
   */
  function onAccountDoc(doc) {
    if (!doc || !me || doc.uid !== me.uid || switching > 0) return;
    const changed = doc.plan !== me.plan || doc.planSince !== me.planSince;
    me = doc;
    if (!changed) return;
    if (isToday(doc.usage)) {
      renderCurrent(doc.usage);
      renderPlanCards();
    } else {
      refresh();
    }
  }

  /**
   * Turn the simulated Premium plan on, after a confirmation that repeats the
   * no-payment notice in full.
   * @returns {Promise<void>}
   */
  async function onUpgrade() {
    const confirmed = typeof ui.confirm === 'function'
      ? await ui.confirm(
        'This is a simulated upgrade. No payment is processed, no card details are asked for and no money changes hands.\nIt sets plan: "premium" on your own profile so the daily limits, the rewind button, the who-liked-you list and the adaptive ranking can be tried out.\nYou can switch back to Free at any time, from this page.',
        {
          title: 'Switch on the simulated Premium plan?',
          confirmLabel: 'Switch it on (no payment)',
          cancelLabel: 'Not now',
          variant: 'primary'
        }
      )
      : true;
    if (!confirmed) return;
    // The ring, read while the page has the press, before any round trip
    // (see renderPlanCards).
    pressed = { button: dom.premiumCta, ring: showsRing(dom.premiumCta) };

    busy(dom.premiumCta, true, 'Switching…');
    try {
      await setPlan('premium');
      toast('Premium simulation on. Nothing was charged.', 'success');
    } catch (err) {
      console.error('[zc] Could not switch the plan:', err);
      toast('Could not change the plan. Please try again.', 'error');
    } finally {
      busy(dom.premiumCta, false);
      renderPlanCards();
      pressed = null;
    }
  }

  /**
   * Turn the simulation back off.
   * @returns {Promise<void>}
   */
  async function onDowngrade() {
    const confirmed = typeof ui.confirm === 'function'
      ? await ui.confirm(
        'This puts you back on the Free plan straight away.\nThe daily limits come back, rewinds stop working, the who-liked-you list blurs again and ranking returns to the default weights. Your matches, messages and swipe history are untouched.\nAs there was never a payment, there is nothing to refund and nothing to cancel.',
        {
          title: 'Switch back to Free?',
          confirmLabel: 'Switch back to Free',
          cancelLabel: 'Stay on Premium',
          variant: 'danger'
        }
      )
      : true;
    if (!confirmed) return;
    // The ring, read while the page has the press, before any round trip
    // (see renderPlanCards).
    pressed = { button: dom.freeCta, ring: showsRing(dom.freeCta) };

    busy(dom.freeCta, true, 'Switching…');
    try {
      await setPlan('free');
      toast('Back on the Free plan.', 'success');
    } catch (err) {
      console.error('[zc] Could not switch the plan:', err);
      toast('Could not change the plan. Please try again.', 'error');
    } finally {
      busy(dom.freeCta, false);
      renderPlanCards();
      pressed = null;
    }
  }

  /* ------------------------------------------------------------------------
     6. Boot
     ------------------------------------------------------------------------ */

  /**
   * Settle the plan card on a page that cannot start, whichever way it failed:
   * say so where the plan would be, and take down the placeholder usage rows.
   * The rows the page arrives with are placeholders, and left standing they
   * would read as a usage record with its numbers still on the way.
   * @returns {void}
   */
  function cannotStart() {
    dom.planSummary.textContent = 'Your plan could not be loaded. Reload the page to try again.';
    clear(dom.usageList);
    dom.usageList.setAttribute('aria-busy', 'false');
  }

  /**
   * Start the page: require an account, then paint the plans and the usage.
   * @returns {Promise<void>}
   */
  async function boot() {
    // The comparison is true whether or not anyone is signed in, so it is
    // painted before the guard runs.
    renderBullets(dom.freeFeatures, FREE_BULLETS);
    renderBullets(dom.premiumFeatures, PREMIUM_BULLETS);
    renderTable();

    if (!ZC.auth || typeof ZC.auth.requireAuth !== 'function' || !ZC.store) {
      console.error('[zc] subscription.js needs auth.js and data-store.js.');
      cannotStart();
      toast('The app scripts did not all load. Try reloading the page.', 'error');
      return;
    }

    try {
      // Redirects (and never resolves) when signed out.
      const doc = await ZC.auth.requireAuth();
      if (!doc) return;
      me = doc;
      await refresh();
      dom.premiumCta.addEventListener('click', onUpgrade);
      dom.freeCta.addEventListener('click', onDowngrade);
      // One press, one switch. Holding a key makes the operating system send
      // its keydown again, many times a second, with `repeat` set, and
      // Chromium clicks a focused button again on every repeat. With the
      // focus handed to the other plan's button (see renderPlanCards), a held
      // Enter on "Switch back to Free" in the confirmation went on to press
      // "Switch to Premium", and to answer its confirmation, which opens on the
      // switch: the account ended on Premium. The repeats are swallowed, as
      // the deck swallows them.
      const onePress = function (event) {
        if (event.repeat && event.key === 'Enter') event.preventDefault();
      };
      dom.premiumCta.addEventListener('keydown', onePress);
      dom.freeCta.addEventListener('keydown', onePress);
      if (typeof ZC.auth.onChange === 'function') ZC.auth.onChange(onAccountDoc);
    } catch (err) {
      console.error('[zc] The plans page could not start:', err);
      cannotStart();
      toast('Could not load your plan.', 'error');
    }
  }

  // app.js resolves this once the DOM and the first auth state are settled.
  if (ZC.app && typeof ZC.app.onReady === 'function') {
    ZC.app.onReady(function () { return boot(); });
  } else {
    boot();
  }
})();
