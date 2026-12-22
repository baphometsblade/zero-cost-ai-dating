/* ==========================================================================
   Zero Cost AI Dating — selling the Plus and Action plans through Stripe

   Off until the owner has a Stripe account and turns it on:

     off    nothing is set, or a live key is present without the switch
     test   Stripe's test keys. Only a request with the owner's test code can
            buy, because a test card costs nothing and would hand out plans
     live   live keys, and the owner has set the switch as well

   Three requests:

     POST /api/checkout   { plan } -> the address of Stripe's own payment page
     POST /api/billing    -> the address of Stripe's page for changing the card,
                             changing plan, or cancelling
     POST /api/stripe     Stripe telling us a subscription changed

   The app's own cancel button (POST /api/cancel, in app.mjs) uses `renew`.

   Card details are typed on Stripe's pages and never reach this app.

   A browser saying it has paid is never believed, and neither is the address
   it comes back to. Only a message Stripe has signed changes a plan. Stripe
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

/**
 * What a subscription is worth right now.
 * @param {Object} sub a Stripe subscription
 * @param {Object} plans price id -> plan id
 * @returns {{plan: string, until: number|null, ending: boolean, owing: boolean}}
 *   `until` in seconds, the real end of what is paid for: the day's grace for a
 *   late message is in the database's in_force(). `ending` when it will not
 *   renew, `owing` while a declined card is tried again
 */
export function planFor(sub, plans) {
  const none = { plan: 'free', until: null, ending: false, owing: false };
  const item = sub && sub.items && sub.items.data && sub.items.data[0];
  const price = item && item.price && item.price.id;
  if (!price || !Object.hasOwn(plans, price)) return none;
  if (!Number.isInteger(item.current_period_start) || !Number.isInteger(item.current_period_end)) {
    throw new Error('Stripe sent a subscription with no dates');
  }
  const end = item.current_period_end;
  // A date to stop on that is after the next charge is not the end of charging.
  const stops = Number.isInteger(sub.cancel_at) && sub.cancel_at <= end ? sub.cancel_at : null;
  const ending = sub.cancel_at_period_end === true || stops !== null;
  if (RUNNING.includes(sub.status)) return { plan: plans[price], until: stops || end, ending, owing: false };
  if (sub.status === 'past_due') return { plan: plans[price], until: item.current_period_start + RETRY_DAYS * DAY, ending, owing: true };
  return none;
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
 * @param {Function} parts.whoIs    (request) -> {id, plan, account}, or null for nobody
 * @param {Function} parts.setPlan  (id, plan, until, their Stripe customer id, {cancelled, owing}) -> void
 * @param {Function} parts.customer (id) -> their Stripe customer id, or null
 * @param {Object}   parts.settings {key, webhookSecret, plus, action, live, testCode}
 * @param {string}   parts.site     this site's own address, no slash at the end
 * @param {Function} [parts.fetch]
 * @param {Function} [parts.now]    () -> seconds
 * @param {Function} [parts.log]    (message) -> void
 */
export function createPayments(parts) {
  const { whoIs, setPlan, customer, site } = parts;
  const set = parts.settings || {};
  const send = parts.fetch || fetch;
  const now = parts.now || function () { return Math.floor(Date.now() / 1000); };
  const log = parts.log || function () {};

  const key = String(set.key || '');
  const complete = Boolean(key && set.webhookSecret && set.plus && set.action);
  let mode = 'off';
  if (complete && /^(sk|rk)_test_/.test(key)) mode = 'test';
  if (complete && /^(sk|rk)_live_/.test(key) && set.live === 'yes') mode = 'live';

  const prices = { plus: set.plus, action: set.action };
  const plans = {};
  Object.keys(prices).forEach(function (plan) { if (prices[plan]) plans[prices[plan]] = plan; });

  async function stripe(method, path, fields) {
    const res = await send(API + path, {
      method,
      headers: {
        authorization: 'Bearer ' + key,
        'stripe-version': API_VERSION,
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
    return (await stripe('GET', 'subscriptions?' + new URLSearchParams({ customer: of, status: 'all', limit: '100' }))).data;
  }

  const belongs = function (sub, person) { return Boolean(sub.metadata) && sub.metadata.person === person; };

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
    // A plan bought by a browser nobody can sign back in to is lost with it.
    if (!who.account) return json(403, { error: 'account' });
    // A second subscription would charge twice. Changing plan is on Stripe's page.
    if (who.plan !== 'free') return json(409, { error: 'subscribed' });

    // What Stripe holds counts too: a plan here can be over while a declined
    // card is still being tried there.
    const known = await customer(who.id);
    if (known && (await subscriptions(known)).some(function (sub) { return RUNNING.includes(sub.status) || (STUCK.includes(sub.status) && sub.status !== 'incomplete'); })) {
      return json(409, { error: 'subscribed' });
    }
    const session = await stripe('POST', 'checkout/sessions', {
      mode: 'subscription',
      'line_items[0][price]': prices[plan],
      'line_items[0][quantity]': '1',
      client_reference_id: who.id,
      'subscription_data[metadata][person]': who.id,
      ...(known ? { customer: known } : {}),
      success_url: site + '/plans.html?paid=1',
      cancel_url: site + '/plans.html'
    });
    return json(200, { url: session.url });
  }

  /** POST /api/billing */
  async function billing(request) {
    if (mode === 'off') return json(503, { error: 'not-selling' });
    const who = await whoIs(request);
    if (!who) return json(401, { error: 'who' });
    const known = await customer(who.id);
    if (!known) return json(404, { error: 'no-subscription' });
    const session = await stripe('POST', 'billing_portal/sessions', {
      customer: known, return_url: site + '/plans.html'
    });
    return json(200, { url: session.url });
  }

  /** POST /api/stripe. Anything but a 2xx makes Stripe send it again later. */
  async function webhook(request) {
    if (mode === 'off') return json(503, { error: 'not-selling' });
    const raw = await request.text();
    if (!await signedByStripe(raw, request.headers.get('stripe-signature'), set.webhookSecret, now())) {
      return json(400, { error: 'signature' });
    }
    const event = JSON.parse(raw);
    if (event.livemode !== (mode === 'live')) return json(200, { ignored: 'mode' });
    if (!/^customer\.subscription\./.test(event.type)) return json(200, { ignored: 'type' });

    const about = event.data.object;
    const person = about.metadata && about.metadata.person;
    if (!person) return json(200, { ignored: 'person' });
    // Two messages can arrive together, and the one that read first can write
    // last. Reading again after writing means the last to write is right.
    let wrote = null;
    for (let i = 0; i < 4; i += 1) {
      const is = standing(await subscriptions(about.customer), person);
      if (wrote && JSON.stringify(is) === JSON.stringify(wrote)) break;
      await setPlan(person, is.plan, is.until, about.customer, { cancelled: is.ending, owing: is.owing });
      wrote = is;
    }
    return json(200, { ok: true });
  }

  /** What all of one person's subscriptions come to: the best plan among them. */
  function standing(list, person) {
    let best = planFor(null, plans);
    let renewing = false;
    list.forEach(function (sub) {
      if (!belongs(sub, person)) return;
      const worth = planFor(sub, plans);
      if (worth.plan === 'free') return;
      if (!worth.ending) renewing = true;
      const more = WORTH.indexOf(worth.plan) - WORTH.indexOf(best.plan);
      if (more > 0 || (more === 0 && worth.until > best.until)) best = worth;
    });
    // "Nothing more will be charged" has to be true of every one of them.
    return Object.assign({}, best, { ending: best.ending && !renewing });
  }

  /**
   * Stop a person's subscriptions being charged for, or let them carry on. For
   * the app's own cancel button. It throws rather than fail quietly: nobody may
   * be told they have cancelled while they are still going to be charged.
   *
   * Which ones is decided by who they belong to and not by their price, so one
   * bought at a price since taken off sale is stopped like any other.
   * @param {string} person
   * @param {boolean} on
   * @returns {Promise<{running: number, ended: number}>} how many run on to the
   *   end of what was paid for, and how many are over now
   */
  async function renew(person, on) {
    if (mode === 'off') throw new Error('payments are off');
    const done = { running: 0, ended: 0 };
    const known = await customer(person);
    if (!known) return done;
    for (const sub of await subscriptions(known)) {
      if (!belongs(sub, person)) continue;
      const at = 'subscriptions/' + encodeURIComponent(sub.id);
      if (RUNNING.includes(sub.status)) {
        const now = await stripe('POST', at, { cancel_at_period_end: on ? 'false' : 'true' });
        if (now.cancel_at_period_end !== !on) throw new Error('Stripe did not change ' + (on ? 'on' : 'off'));
        done.running += 1;
      } else if (!on && STUCK.includes(sub.status)) {
        const now = await stripe('DELETE', at);
        if (now.status !== 'canceled') throw new Error('Stripe did not end it');
        done.ended += 1;
      }
    }
    return done;
  }

  return {
    mode,
    offers,
    renew,
    checkout: guarded('checkout', checkout),
    billing: guarded('billing', billing),
    webhook: guarded('webhook', webhook)
  };
}
