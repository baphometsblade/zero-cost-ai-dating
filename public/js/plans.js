/* ==========================================================================
   Zero Cost AI Dating — the companion plans

   Free, Plus and Action, on plans.html. Unlike the simulated Premium of the
   matching demo (subscription.html) these are kept by the server, so
   everything here is what it answered: which plan this person is on, what
   each one includes, what it costs, and whether any of it is for sale. A plan
   that is not for sale says so and has no button that buys it. With no server
   the section stays hidden, because there would be nothing true to put in it.

   Paying, changing a card and cancelling all happen on Stripe's pages.
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  const section = document.getElementById('companion-plans');
  if (!section || !ZC.util || !ZC.photos) return;

  const el = ZC.util.el;
  const cards = document.getElementById('companion-plan-cards');
  const status = document.getElementById('companion-plans-status');
  const waiting = document.getElementById('companion-plans-wait');
  /** Looks for a new plan this many seconds after coming back from paying. */
  const LOOK_AGAIN = [2, 4, 8, 16];
  /** Up to this many companions who send photos are named. More are counted. */
  const NAMED = 6;

  /** The owner's code, while the shop is on Stripe's test keys. Kept for this page only. */
  let testCode = '';
  /** What each plan allows in the chats, by plan, from /api/health. */
  let limits = {};

  function wait(seconds) {
    return new Promise(function (resolve) { setTimeout(resolve, seconds * 1000); });
  }

  /** What to say when Stripe's page could not be opened, from the server's answer. */
  function refusal(said) {
    const error = said.error;
    if (error === 'where' && said.message) return said.message;
    if (error === 'age') return 'The plans are for people aged 18 and over. If you have one, your account page can still cancel it.';
    if (error === 'subscribed') return 'You already have a plan, or a payment for one is still being tried. Your account page shows it, and can stop it.';
    if (error === 'not-selling') return testCode ? 'That code did not work.' : 'The plans are not on sale yet.';
    if (error === 'no-subscription') return 'There is no subscription to change.';
    return 'The payment page did not open, and nothing was charged. Try again in a moment.';
  }

  /** A plan bought by a browser that has no code would be lost with it. */
  async function codeFirst() {
    const answer = await ZC.ui.modal({
      title: 'Make a private code first',
      body: el('p', { text: 'The code is how you open your plan and your chats on another phone or computer, or after this browser is cleared. Without one, what you paid for could be lost.' }),
      actions: [{ id: 'close', label: 'Not now' }, { id: 'code', label: 'Make a code', variant: 'primary' }]
    });
    if (answer === 'code') window.location.href = 'account.html#code';
  }

  /**
   * Go to one of Stripe's pages.
   * @param {HTMLElement} button what was pressed
   * @param {string} path the request that answers with the page's address
   * @param {Object} body what to send
   * @returns {Promise<void>}
   */
  async function leaveFor(button, path, body) {
    ZC.ui.setBusy(button, true, 'Opening…');
    let said = {};
    try {
      const res = await ZC.api.call(path, {
        method: 'POST', body: body, headers: testCode ? { 'x-test-code': testCode } : {}
      });
      said = (res && await res.json()) || {};
    } catch (err) {
      console.warn('[zc] ' + path + ' failed.', err);
    }
    if (said.url) {
      window.location.assign(said.url);
      return;
    }
    ZC.ui.setBusy(button, false);
    if (said.error === 'account' || said.error === 'who') { await codeFirst(); return; }
    ZC.ui.toast(refusal(said), 'error');
  }

  /** The button under a plan, or the reason there is none to press. */
  function action(plan, shop) {
    const mine = plan.id === shop.plan;
    const press = function (label, kind, path, body) {
      const button = el('button', {
        class: 'btn btn-' + kind, text: label, attrs: { type: 'button' },
        on: { click: function () { leaveFor(button, path, body); } }
      });
      return button;
    };
    const still = function (label) {
      return el('button', { class: 'btn btn-secondary', text: label, attrs: { type: 'button', disabled: true } });
    };
    // Not Stripe's page: a plan the owner gave has none, and here it can be stopped in one press.
    if (mine) return plan.id === 'free' ? still('Your current plan') : el('a', { class: 'btn btn-secondary', text: 'Change or cancel', attrs: { href: 'account.html#plan' } });
    if (plan.id === 'free') return still('Included');
    if (!shop.selling && !testCode) return still('Not on sale yet');
    if (shop.plan !== 'free') return press('Change to ' + plan.label, 'secondary', '/api/billing', {});
    return press('Get ' + plan.label, 'primary', '/api/checkout', { plan: plan.id });
  }

  /** "A$9.99 a month", or what is known when the price is not. */
  function price(plan, shop) {
    if (plan.id === 'free') return el('p', { class: 'plan-price' }, ['$0', el('span', { class: 'plan-period', text: 'always' })]);
    // What is on sale now may not be the price they came in at.
    if (plan.id === shop.plan) return el('p', { class: 'text-muted', text: 'Your account page says when it renews or ends.' });
    if (!plan.offer) {
      return el('p', { class: 'text-muted', text: shop.selling ? 'The price is on the payment page, before you pay.' : 'Price to be announced' });
    }
    return el('p', { class: 'plan-price' }, [
      plan.offer.price,
      el('span', { class: 'plan-period', text: 'every ' + plan.offer.every + (plan.offer.plusTax ? ', plus tax' : '') })
    ]);
  }

  /** Whether anybody can be sent a photo: a key alone is not enough, somebody has to have a portrait to make it from. */
  function photosOn(shop) { return shop.ready === true && Array.isArray(shop.companions) && shop.companions.length > 0; }

  function card(plan, shop) {
    const mine = plan.id === shop.plan;
    const nameId = 'companion-plan-' + plan.id;
    return el('article', { class: 'plan' + (mine ? ' is-current' : ''), attrs: { 'aria-labelledby': nameId } }, [
      mine ? el('span', { class: 'plan-ribbon', text: 'Your plan' }) : null,
      el('h2', { class: 'plan-name', text: plan.label, attrs: { id: nameId } }),
      price(plan, shop),
      el('ul', { class: 'plan-features' }, (limits[plan.id] ? ZC.shell.planLines(limits[plan.id]) : []).map(function (line) {
        return el('li', { class: 'plan-feature', text: line });
      }).concat(photosOn(shop) ? shop.shots.map(function (shot) {
        return el('li', { class: 'plan-feature' + (plan.shots.indexOf(shot.id) === -1 ? ' is-off' : ''), text: shot.label });
      }).concat(el('li', { class: 'plan-feature', text: plan.perDay + ' photos a day' })) : [])),
      el('div', { class: 'plan-cta' }, [action(plan, shop)])
    ]);
  }

  /** Asks the owner for the code that lets a test card buy. */
  async function askForCode(shop) {
    const input = el('input', { class: 'input', attrs: { type: 'password', autocomplete: 'off', id: 'test-code' } });
    const answer = await ZC.ui.modal({
      title: 'Test a purchase',
      body: el('div', { class: 'field' }, [
        el('label', { text: 'Your test code', attrs: { for: 'test-code' } }),
        input,
        el('p', { class: 'field-hint', text: 'The value you saved as STRIPE_TEST_CODE. Test cards are not charged.' })
      ]),
      actions: [{ id: 'cancel', label: 'Cancel' }, { id: 'use', label: 'Use it', variant: 'primary' }]
    });
    if (answer !== 'use' || !input.value) return;
    testCode = input.value;
    draw(shop);
  }

  /** Which companions send photos, said before anybody pays for the sake of one that does not. */
  async function sayWho(shop) {
    const senders = shop.companions;
    let all = [];
    try { all = await ZC.shell.people(); } catch (err) { /* how many is still known */ }
    const names = all.filter(function (one) { return senders.indexOf(one.uid) !== -1; }).map(function (one) { return one.name; });
    const from = all.length && senders.length >= all.length ? 'Every companion here sends them'
      : names.length && names.length <= NAMED ? 'They come from ' + names.join(', ').replace(/, ([^,]*)$/, ' and $1') + ' so far'
        : 'They come from ' + senders.length + ' of ' + (all.length ? 'the ' + all.length : 'our') + ' companions so far';
    document.getElementById('companion-plans-who').textContent = from + ', and companions you make do not send any.';
  }

  function draw(shop) {
    cards.replaceChildren.apply(cards, shop.plans.map(function (plan) { return card(plan, shop); }));
    const line = shop.selling ? 'You pay on Stripe\'s own page, and can cancel there at any time.'
      : shop.testing ? 'Payments are being tested, so nothing is on sale yet.'
        : shop.plan !== 'free' ? 'Plans are not being sold at the moment. The one you have stays as it is.'
          : 'Only Free is open for now. The other two are not on sale yet.';
    status.replaceChildren(line);
    if (shop.testing && !testCode) {
      status.append(' ', el('button', {
        class: 'btn btn-ghost btn-sm', text: 'I have a test code', attrs: { type: 'button' },
        on: { click: function () { askForCode(shop); } }
      }));
    }
    if (!shop.selling && !shop.testing) {
      status.append(' ', el('button', {
        class: 'btn btn-secondary btn-sm', text: 'Tell me when they open', attrs: { type: 'button' }, on: { click: function () { ZC.shell.offer({ join: true }); } }
      }));
    }
    document.getElementById('companion-plans-photos').classList.toggle('hidden', !photosOn(shop));
    if (photosOn(shop)) sayWho(shop);
    section.classList.remove('hidden');
    waiting.classList.add('hidden');
  }

  /**
   * Back from paying. Stripe tells the server by itself, a moment later, so
   * the page looks again a few times rather than believe its own address.
   * @param {Object} shop
   * @returns {Promise<void>}
   */
  async function confirmPaid(shop) {
    let now = shop;
    for (const seconds of LOOK_AGAIN) {
      if (now.plan !== 'free') break;
      status.textContent = 'Waiting for Stripe to confirm your payment…';
      await wait(seconds);
      now = await ZC.photos.list(true) || now;
    }
    draw(now);
    if (now.plan === 'free') {
      status.textContent = 'Stripe has not confirmed a payment yet. If you finished paying, reload this page in a minute.';
    } else {
      ZC.ui.toast('You are on ' + now.plans.find(function (plan) { return plan.id === now.plan; }).label + '. Enjoy.', 'success');
    }
  }

  /** What is said when the cards cannot be drawn, kept apart from the button so a second failure leaves the focus on it. */
  const failed = document.createTextNode('');
  const retry = el('button', { class: 'btn btn-secondary btn-sm', text: 'Try again', attrs: { type: 'button' }, on: { click: function () { load(true); } } });

  /**
   * Both answers the cards are drawn from. Without what each plan includes
   * the cards said only "Price to be announced" and "Not on sale yet", so
   * when the server does not say, nothing is drawn and it can be asked again.
   * @param {boolean} [again] asked from Try again, so the catalogue is asked for again too
   * @returns {Promise<void>}
   */
  async function load(again) {
    if (again) ZC.ui.setBusy(retry, true, 'Asking…');
    const answers = await Promise.all([ZC.photos.list(again), ZC.api.ask('/health')]);
    ZC.ui.setBusy(retry, false);
    const shop = answers[0];
    const health = answers[1];
    if (!shop || !health.ok || !health.plans) {
      failed.textContent = !shop || health.error === 'offline' ? ZC.api.why({ error: 'offline' }) : 'The server did not say what each plan includes.';
      if (retry.parentNode !== waiting) waiting.replaceChildren(failed, ' ', retry);
      return;
    }
    limits = health.plans;
    const had = document.activeElement === retry;
    draw(shop);
    // Try again is hidden with the notice it was in, so the focus goes to the first plan rather than the top of the page.
    if (had) {
      const first = cards.querySelector('.plan-name');
      first.setAttribute('tabindex', '-1');
      first.focus();
    }
    if (new URLSearchParams(window.location.search).get('paid') === '1') confirmPaid(shop);
  }

  ZC.api.count('plans');
  load();
})();
