/* ==========================================================================
   Zero Cost AI Dating — selling the Plus and Action plans through Stripe

   Off until the owner has a Stripe account and turns it on:

     off    nothing is set, or a live key is present without the switch
     test   Stripe's test keys. Only a request with the owner's test code can
            buy, because a test card costs nothing and would hand out plans
     live   live keys, and the owner has set the switch as well

   Selling is one thing and reaching Stripe is another. Taking the switch away
   stops anybody new paying, and whoever pays already can still cancel, change
   a card, be renewed and leave. That needs the key, so it stays in while
   anybody is paying.

   Three requests:

     POST /api/checkout   { plan } -> the address of Stripe's own payment page
     POST /api/billing    -> the address of Stripe's page for changing the card,
                             changing plan, or cancelling
     POST /api/stripe     Stripe telling us a subscription changed, or that a
                             payment is disputed

   The app's own cancel button (POST /api/cancel, in app.mjs) uses `renew`.

   An amount cannot be changed on a Stripe price, so a new amount is a new id.
   Each of the two price settings takes several, with commas or spaces between:
   the one on sale first and the older ones after it. One taken out while
   somebody pays it would take their plan away and go on charging them.

   Each person is one customer at Stripe, made before they first pay, and has
   one payment page open at most. Everything they pay for can then be found
   from here, and stopped.

   Card details are typed on Stripe's pages and never reach this app.

   A browser saying it has paid is never believed, and neither is the address
   it comes back to. A plan is only ever set to what is read from Stripe. Stripe
   may send one twice, or an old one late, so a message only says whose
   subscriptions to look at: they are then read from Stripe as they are now,
   and the best of them sets the plan. Doing it twice sets the same plan twice,
   and an old subscription ending does not take away a newer one.

   What Stripe does with a subscription that is stopped was read in its docs on
   22 December 2026: ended at once, nothing more is charged and Stripe stops
   collecting the open invoices; ended at the period's end, an invoice already
   being retried goes on being retried. So one whose card was declined is ended
   at once, and one that is paid up runs to the end of what was paid for.
   ========================================================================== */

import { mayCorrect } from './base.mjs';

const API = 'https://api.stripe.com/v1/';
/** The version these fields were read against. A newer one is a deliberate edit. */
const API_VERSION = '2026-12-16.endive';

const SIGNATURE_AGE_SECONDS = 300;
const TIMEOUT_MS = 20000;
/** How long prices read from Stripe are shown before they are read again, and
    how long to leave it when one could not be. */
const PRICE_SECONDS = 600;
const PRICE_RETRY_SECONDS = 60;

/** Lowest first, so a later one is worth more. */
const WORTH = ['free', 'plus', 'action'];

const DAY = 86400;
/** How long a plan lasts while Stripe retries a card that was declined. */
const RETRY_DAYS = 7;
/** Paid up, and will renew unless told not to. */
const RUNNING = ['active', 'trialing'];
/** Not paid up, and could still be charged for. */
const STUCK = ['past_due', 'unpaid', 'incomplete', 'paused'];
/** Anything else is over. */
const ALIVE = RUNNING.concat(STUCK);

const text = new TextEncoder();

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}

/** Compares two strings in a time that does not tell how much of them matched. */
function same(a, b) {
  if (a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i += 1) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}

/**
 * Whether Stripe signed these exact bytes, recently.
 * @param {string} raw the body as it arrived
 * @param {string} header the Stripe-Signature header
 * @param {string} secret the endpoint's signing secret, `whsec_` and all
 * @param {number} now seconds
 * @returns {Promise<boolean>}
 */
export async function signedByStripe(raw, header, secret, now) {
  let at = '';
  const marks = [];
  String(header || '').split(',').forEach(function (part) {
    const cut = part.indexOf('=');
    const name = part.slice(0, cut).trim();
    if (name === 't') at = part.slice(cut + 1).trim();
    if (name === 'v1') marks.push(part.slice(cut + 1).trim());
  });
  if (!secret || !/^\d+$/.test(at) || Math.abs(now - Number(at)) > SIGNATURE_AGE_SECONDS) return false;
  const key = await crypto.subtle.importKey('raw', text.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hex(await crypto.subtle.sign('HMAC', key, text.encode(at + '.' + raw)));
  return marks.some(function (mark) { return same(mark, want); });
}

const itemOf = function (sub) { return (sub && sub.items && sub.items.data && sub.items.data[0]) || {}; };
const priceOf = function (sub) { return (itemOf(sub).price || {}).id; };

/** Whether it stops by itself before it is charged for again. A date to stop on after that is not the end of charging. */
function ending(sub) {
  return sub.cancel_at_period_end === true || (Number.isInteger(sub.cancel_at) && sub.cancel_at <= itemOf(sub).current_period_end);
}

/** Whether anything more can be charged for it as it stands. A declined card is tried again whatever was said about the period's end. */
function chargeable(sub) {
  return STUCK.includes(sub.status) || (RUNNING.includes(sub.status) && !ending(sub));
}

/**
 * Whether its new period has begun and nothing has been taken for it yet.
 * Stripe writes the bill for a renewal and charges it about an hour later, and
 * stopping at the period's end does not stop that one. Only ending it now does.
 * An open bill that has been tried is a payment on its way, which a bank can
 * take days over: the money comes, so they keep the month.
 */
function renewing(sub) {
  const bill = sub.latest_invoice || {};
  return bill.billing_reason === 'subscription_cycle' && (bill.status === 'draft' || (bill.status === 'open' && !bill.attempted));
}

/**
 * What a subscription is worth right now.
 * @param {Object} sub a Stripe subscription, its latest invoice written out
 * @param {Object} plans price id -> plan id
 * @returns {{plan: string, until: number|null, ending: boolean, owing: boolean}}
 *   `until` in seconds, the real end of what is paid for: the day's grace for a
 *   late message is in the database's in_force(). `ending` when it will not
 *   renew, `owing` while a declined card is tried again
 */
export function planFor(sub, plans) {
  const none = { plan: 'free', until: null, ending: false, owing: false };
  const price = priceOf(sub);
  if (!price || !Object.hasOwn(plans, price)) return none;
  const { current_period_start: start, current_period_end: end } = itemOf(sub);
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    throw new Error('Stripe sent a subscription with no dates');
  }
  if (RUNNING.includes(sub.status)) {
    return { plan: plans[price], until: Number.isInteger(sub.cancel_at) ? Math.min(sub.cancel_at, end) : end, ending: ending(sub), owing: false };
  }
  if (sub.status !== 'past_due') return none;
  // The month was paid for, and moving to the bigger plan part-way through it
  // was not: they keep the smaller one to the end of the month. A change that
  // begins a new period, like monthly to yearly, has no paid month behind it.
  const bill = sub.latest_invoice || {};
  if (bill.billing_reason === 'subscription_update' && !(bill.created - start < 60)) {
    return { plan: 'plus', until: end, ending: false, owing: true };
  }
  return { plan: plans[price], until: start + RETRY_DAYS * DAY, ending: false, owing: true };
}

/**
 * A Stripe price in the words the plans page shows, or null for one it must
 * not show: archived, or not a plain amount charged every so often.
 * @param {Object} price a Stripe price
 * @returns {{price: string, every: string, plusTax: boolean}|null}
 */
export function offerFor(price) {
  const often = price.recurring;
  if (!price.active || !Number.isInteger(price.unit_amount) || !often || often.usage_type === 'metered') return null;
  const money = new Intl.NumberFormat('en', { style: 'currency', currency: price.currency });
  // Stripe counts these two in hundredths though they have no smaller coin.
  const digits = /^(isk|ugx)$/.test(price.currency) ? 2 : money.resolvedOptions().maximumFractionDigits;
  return {
    price: money.format(price.unit_amount / Math.pow(10, digits)),
    every: often.interval_count === 1 ? often.interval : often.interval_count + ' ' + often.interval + 's',
    plusTax: price.tax_behavior === 'exclusive'
  };
}

/**
 * @param {Object} parts
 * @param {Function} parts.whoIs    (request) -> {id, plan, account, ageStop}, or null for nobody
 * @param {Function} parts.setPlan  (id, plan, until, their Stripe customer id, {cancelled, owing, charging})
 *                                  -> false when there is no such person any more
 * @param {Function} parts.customer (id) -> their Stripe customer id, or null
 * @param {Function} parts.setCustomer (id, a new customer id) -> the one they have now, or null
 *                                  when there is no such person
 * @param {Object}   parts.settings {key, webhookSecret, plus, action, live, testCode}
 * @param {string}   parts.site     this site's own address, no slash at the end
 * @param {Function} [parts.fetch]
 * @param {Function} [parts.now]    () -> seconds
 * @param {Function} [parts.log]    (message) -> void
 */
export function createPayments(parts) {
  const { whoIs, setPlan, customer, setCustomer, site } = parts;
  const set = parts.settings || {};
  const send = parts.fetch || fetch;
  const now = parts.now || function () { return Math.floor(Date.now() / 1000); };
  const log = parts.log || function () {};

  const key = String(set.key || '');
  // Copied with a space or a line's end after it, it would match nothing Stripe signs.
  const webhookSecret = String(set.webhookSecret || '').trim();
  const complete = Boolean(key && webhookSecret && set.plus && set.action);
  let mode = 'off';
  if (complete && /^(sk|rk)_test_/.test(key)) mode = 'test';
  if (complete && /^(sk|rk)_live_/.test(key) && set.live === 'yes') mode = 'live';
  const reachable = /^(sk|rk)_(test|live)_/.test(key);

  const ids = function (setting) { return String(setting || '').split(/[\s,]+/).filter(Boolean); };
  const prices = { plus: ids(set.plus)[0], action: ids(set.action)[0] };
  const plans = {};
  Object.keys(prices).forEach(function (plan) { ids(set[plan]).forEach(function (id) { plans[id] = plan; }); });

  /** `once` is the same for two requests that are to have one answer between them. */
  async function stripe(method, path, fields, once) {
    const res = await send(API + path, {
      method,
      headers: {
        authorization: 'Bearer ' + key,
        'stripe-version': API_VERSION,
        ...(once ? { 'idempotency-key': once } : {}),
        ...(fields ? { 'content-type': 'application/x-www-form-urlencoded' } : {})
      },
      body: fields ? new URLSearchParams(fields).toString() : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const body = await res.json();
    if (!res.ok) throw new Error('Stripe answered ' + res.status + ' ' + ((body.error && body.error.code) || ''));
    return body;
  }

  /** Every subscription a Stripe customer has had. */
  async function subscriptions(of) {
    return (await stripe('GET', 'subscriptions?' + new URLSearchParams({ customer: of, status: 'all', limit: '100', 'expand[]': 'data.latest_invoice' }))).data;
  }

  const belongs = function (sub, person) { return Boolean(sub.metadata) && sub.metadata.person === person; };

  /** End one now, whatever is paid for. `why` is for the owner to read in the log. */
  async function end(sub, why) {
    const now = await stripe('DELETE', 'subscriptions/' + encodeURIComponent(sub.id));
    if (now.status !== 'canceled') throw new Error('Stripe did not end ' + sub.id);
    if (why) log('ended ' + sub.id + ' at Stripe: ' + why);
    return now;
  }

  /** One left open in a tab can be paid on for a day: a second time, or by somebody who has cancelled or gone. */
  async function expirePages(of, butNot) {
    const open = (await stripe('GET', 'checkout/sessions?' + new URLSearchParams({ customer: of, status: 'open', limit: '100' }))).data;
    for (const page of open) if (page.id !== butNot) await stripe('POST', 'checkout/sessions/' + encodeURIComponent(page.id) + '/expire', {});
  }

  let read = { until: 0, offers: {} };

  /**
   * What each plan costs, from Stripe, so the page and the charge cannot
   * disagree. A price that cannot be read is left out, not guessed.
   * @returns {Promise<Object>} plan id -> what offerFor returns
   */
  async function offers() {
    if (mode === 'off') return {};
    if (now() < read.until) return read.offers;
    const found = {};
    await Promise.all(Object.keys(prices).map(async function (plan) {
      try {
        const offer = offerFor(await stripe('GET', 'prices/' + encodeURIComponent(prices[plan])));
        if (offer) found[plan] = offer;
      } catch (err) {
        log('reading the price of ' + plan + ' failed: ' + err.message);
      }
    }));
    const all = Object.keys(found).length === Object.keys(prices).length;
    read = { until: now() + (all ? PRICE_SECONDS : PRICE_RETRY_SECONDS), offers: found };
    return found;
  }

  /** Whether this request may buy: anyone once live, the owner while testing. */
  function mayBuy(request) {
    if (mode === 'live') return true;
    return mode === 'test' && Boolean(set.testCode) &&
      same(String(request.headers.get('x-test-code') || ''), String(set.testCode));
  }

  /** They have said they are under 18, so no page of Stripe's is opened for them. Cancelling and deleting are on ours. */
  const tooYoung = function (who) { return json(403, { error: 'age', mayCorrect: mayCorrect(who) }); };

  function guarded(name, handler) {
    return async function (request) {
      try {
        return await handler(request);
      } catch (err) {
        log(name + ' failed: ' + err.name + ' ' + err.message);
        return json(503, { error: 'failed' });
      }
    };
  }

  /** POST /api/checkout */
  async function checkout(request) {
    if (!mayBuy(request)) return json(503, { error: 'not-selling' });
    let plan;
    try { plan = JSON.parse(await request.text()).plan; } catch (err) { return json(400, { error: 'body' }); }
    if (typeof plan !== 'string' || !Object.hasOwn(prices, plan)) return json(400, { error: 'plan' });

    const who = await whoIs(request);
    if (!who) return json(401, { error: 'who' });
    if (who.ageStop) return tooYoung(who);
    // A plan bought by a browser nobody can sign back in to is lost with it.
    if (!who.account) return json(403, { error: 'account' });
    // A second subscription would charge twice. Changing plan is on Stripe's page.
    if (who.plan !== 'free') return json(409, { error: 'subscribed' });

    const of = await customer(who.id) ||
      await setCustomer(who.id, (await stripe('POST', 'customers', { 'metadata[person]': who.id }, 'person-' + who.id)).id);
    if (!of) return json(401, { error: 'who' });
    const session = await stripe('POST', 'checkout/sessions', {
      mode: 'subscription',
      // A bank debit is known to have worked days later, or not to have.
      'allowed_payment_method_types[0]': 'card',
      'line_items[0][price]': prices[plan],
      'line_items[0][quantity]': '1',
      client_reference_id: who.id,
      customer: of,
      'subscription_data[metadata][person]': who.id,
      success_url: site + '/plans.html?paid=1',
      cancel_url: site + '/plans.html'
    });
    // In this order, so that two devices cannot both pay. Once the other pages
    // are closed, whatever was paid for on one is in the list read next. That
    // also finds a plan which is over here while a declined card is still
    // being tried there. Nobody has seen the new page yet.
    await expirePages(of, session.id);
    if ((await subscriptions(of)).some(function (sub) { return ALIVE.includes(sub.status) && sub.status !== 'incomplete'; })) {
      await expirePages(of);
      // Paid, and on Free here: word of it never came. It has now been read.
      await settle(who.id, of);
      return json(409, { error: 'subscribed' });
    }
    return json(200, { url: session.url });
  }

  /** POST /api/billing */
  async function billing(request) {
    if (!reachable) return json(503, { error: 'payments' });
    const who = await whoIs(request);
    if (!who) return json(401, { error: 'who' });
    if (who.ageStop) return tooYoung(who);
    const known = await customer(who.id);
    if (!known) return json(404, { error: 'no-subscription' });
    const session = await stripe('POST', 'billing_portal/sessions', {
      customer: known, return_url: site + '/plans.html'
    });
    return json(200, { url: session.url });
  }

  /** POST /api/stripe. Anything but a 2xx makes Stripe send it again later. */
  async function webhook(request) {
    if (!reachable || !webhookSecret) return json(503, { error: 'payments' });
    const raw = await request.text();
    const signature = request.headers.get('stripe-signature');
    if (!await signedByStripe(raw, signature, webhookSecret, now())) {
      // Every payment goes unheard while this is wrong, so it has to be seen.
      // Test purchases go on renewing after the live key is in, and are not this.
      let other = false;
      try { other = JSON.parse(raw).livemode === !/_live_/.test(key); } catch (err) { /* not from Stripe at all */ }
      if (signature && !other) log('a message signed for Stripe does not match STRIPE_WEBHOOK_SECRET. If they keep coming, the setting is wrong, and what people pay for is not being given to them');
      return json(400, { error: 'signature' });
    }
    const event = JSON.parse(raw);
    if (event.livemode !== /_live_/.test(key)) return json(200, { ignored: 'mode' });

    // Stripe offers two kinds of message and this reads the one that has the subscription in it.
    if (!event.data) throw new Error('this webhook sends thin events. Make it again in Stripe with the payload format Snapshot');
    const about = event.data.object;
    if (event.type === 'charge.dispute.created') return disputed(about.charge);
    if (!/^customer\.subscription\./.test(event.type)) return json(200, { ignored: 'type' });
    const person = about.metadata && about.metadata.person;
    if (!person) return json(200, { ignored: 'person' });
    await settle(person, about.customer);
    return json(200, { ok: true });
  }

  /**
   * A payment somebody had their bank take back. They are not charged again,
   * and do not keep the plan it paid for.
   */
  async function disputed(charge) {
    const of = (await stripe('GET', 'charges/' + encodeURIComponent(charge))).customer;
    const list = of ? await subscriptions(of) : [];
    const ours = list.find(function (sub) { return sub.metadata && sub.metadata.person; });
    if (!ours) return json(200, { ignored: 'person' });
    const person = ours.metadata.person;
    for (const sub of list) {
      if (belongs(sub, person) && ALIVE.includes(sub.status)) await end(sub, 'a payment by the same person is disputed');
    }
    await settle(person, of);
    return json(200, { ok: true });
  }

  /**
   * Write down what Stripe holds for somebody. Two messages can arrive
   * together, and the one that read first can write last. Reading again after
   * writing means the last to write is right.
   */
  async function settle(person, of) {
    let wrote = '';
    for (let i = 0; i < 4; i += 1) {
      const list = await subscriptions(of);
      // Stripe's own page stops one at the period's end, and in the hour after a
      // renewal the bill for that period is still to be taken. An end that was
      // set before the period began was meant to have it.
      for (let n = 0; n < list.length; n += 1) {
        const sub = list[n];
        if (belongs(sub, person) && RUNNING.includes(sub.status) && ending(sub) && renewing(sub) && sub.canceled_at >= itemOf(sub).current_period_start) {
          list[n] = await end(sub, 'cancelled before its new month was paid for');
        }
      }
      const is = standing(list, person);
      if (JSON.stringify(is) === wrote) return;
      if (!wrote) list.forEach(function (sub) {
        if (belongs(sub, person) && RUNNING.includes(sub.status) && !Object.hasOwn(plans, priceOf(sub))) {
          log(sub.id + ' is paid for and gives no plan: neither price setting has ' + priceOf(sub));
        }
      });
      const { plan, until, ...more } = is;
      if (await setPlan(person, plan, until, of, more) === false) {
        // They paid as they were deleting everything. Nobody else can stop it now.
        for (const sub of list) {
          if (belongs(sub, person) && chargeable(sub)) await end(sub, 'its person has deleted everything. Refund what they last paid');
        }
        return;
      }
      wrote = JSON.stringify(is);
    }
  }

  /** The one of somebody's subscriptions that the site shows: worth the most and, of two alike, lasting the longest. */
  function shown(list, person) {
    let best = { sub: null, worth: planFor(null, plans) };
    list.forEach(function (sub) {
      if (!belongs(sub, person)) return;
      const worth = planFor(sub, plans);
      const more = WORTH.indexOf(worth.plan) - WORTH.indexOf(best.worth.plan);
      if (more > 0 || (more === 0 && worth.until > best.worth.until)) best = { sub, worth };
    });
    return best;
  }

  /**
   * What all of one person's subscriptions come to, as setPlan takes it.
   * "Nothing more will be charged" has to be true of every one of them.
   */
  function standing(list, person) {
    const { plan, until, owing } = shown(list, person).worth;
    const charging = list.some(function (sub) { return belongs(sub, person) && chargeable(sub); });
    return { plan, until, cancelled: plan !== 'free' && !charging, owing, charging };
  }

  /**
   * Stop a person's subscriptions being charged for, or let the one the site
   * shows carry on. For the app's own cancel button. It throws rather than fail
   * quietly: nobody may be told they have cancelled while they are still going
   * to be charged, or that a plan carries on when it does not.
   *
   * Which ones to stop is decided by who they belong to and not by their price,
   * so one bought at a price since taken off sale is stopped like any other.
   * @param {string} person
   * @param {boolean} on
   * @returns {Promise<{running: number, ended: number, now: Object|null}>} how many
   *   run on, how many are over now, and what that leaves, as `standing` says it
   */
  async function renew(person, on) {
    if (!reachable) throw new Error('there is no Stripe key');
    const done = { running: 0, ended: 0, now: null };
    const of = await customer(person);
    if (!of) return done;
    if (!on) await expirePages(of);
    const list = await subscriptions(of);
    const only = on ? shown(list, person).sub : null;
    for (let i = 0; i < list.length; i += 1) {
      const sub = list[i];
      if (!belongs(sub, person) || (on && sub !== only)) continue;
      const due = !on && RUNNING.includes(sub.status) && renewing(sub);
      if (RUNNING.includes(sub.status) && !due) {
        // Stripe has two ways to say when one stops, and takes back only the one that was used.
        const change = on && !sub.cancel_at_period_end ? { cancel_at: '' } : { cancel_at_period_end: String(!on) };
        list[i] = await stripe('POST', 'subscriptions/' + encodeURIComponent(sub.id), change);
        if (chargeable(list[i]) !== on) throw new Error('Stripe did not ' + (on ? 'carry on ' : 'stop ') + sub.id);
        done.running += 1;
      } else if (due || (!on && STUCK.includes(sub.status))) {
        list[i] = await end(sub);
        done.ended += 1;
      }
    }
    done.now = standing(list, person);
    return done;
  }

  return {
    mode,
    reachable,
    offers,
    renew,
    checkout: guarded('checkout', checkout),
    billing: guarded('billing', billing),
    webhook: guarded('webhook', webhook)
  };
}
