/* ==========================================================================
   Zero Cost AI Dating — payment checks

   Nobody has to have a Stripe account for these: Stripe stands in as a table
   of subscriptions. What is checked is the part that would cost somebody
   money or give a plan away: who is believed, what an unsigned, stale or
   repeated message does, and that nothing is on sale until the owner says so.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

let createPayments, signedByStripe, planFor, offerFor;
test.before(async function () {
  ({ createPayments, signedByStripe, planFor, offerFor } = await import('../server/payments.mjs'));
});

const NOW = 1800000000;
const DAY = 86400;
const SECRET = 'whsec_stand_in';
const TEST_KEYS = { key: 'sk_test_x', webhookSecret: SECRET, plus: 'price_plus', action: 'price_action', testCode: 'open sesame' };
const LIVE_KEYS = Object.assign({}, TEST_KEYS, { key: 'rk_live_x', live: 'yes' });

function subscription(changes) {
  return Object.assign({
    id: 'sub_1', customer: 'cus_1', status: 'active', metadata: { person: 'person-1' },
    items: { data: [{ price: { id: 'price_plus' }, current_period_start: NOW - DAY, current_period_end: NOW + 29 * DAY }] }
  }, changes);
}

/** The service, with a stand-in Stripe that records what it was asked. */
function service(settings, changes) {
  const seen = [];
  const plansSet = [];
  const subs = { sub_1: subscription() };
  const who = { id: 'person-1', plan: 'free', account: true };
  const app = createPayments(Object.assign({
    whoIs: async function () { return who; },
    setPlan: async function (id, plan, until, source, more) { plansSet.push([id, plan, until, source, more]); },
    customer: async function () { return null; },
    settings, site: 'https://app.example',
    now: function () { return NOW; },
    fetch: async function (url, init) {
      seen.push({ url, method: init.method, headers: init.headers, fields: new URLSearchParams(init.body || '') });
      const one = /\/v1\/subscriptions\/(\w+)$/.exec(url);
      if (one) {
        if (init.method === 'DELETE') subs[one[1]].status = 'canceled';
        else subs[one[1]].cancel_at_period_end = new URLSearchParams(init.body).get('cancel_at_period_end') === 'true';
        return new Response(JSON.stringify(subs[one[1]]));
      }
      if (!/\/v1\/subscriptions\?/.test(url)) return new Response(JSON.stringify({ url: 'https://stripe.example/page' }));
      const q = new URL(url).searchParams;
      if (q.get('customer') === 'cus_gone') return new Response(JSON.stringify({ error: { code: 'resource_missing' } }), { status: 404 });
      return new Response(JSON.stringify({
        data: Object.values(subs).filter(function (sub) { return sub.customer === q.get('customer'); })
      }));
    }
  }, changes));
  return { app, seen, plansSet, subs, who };
}

function post(body, headers) {
  return new Request('https://app.example/api/x', { method: 'POST', headers: headers || {}, body: JSON.stringify(body) });
}

function signature(raw, secret, at) {
  return crypto.createHmac('sha256', secret).update(at + '.' + raw).digest('hex');
}

function event(changes, sign) {
  const how = Object.assign({ secret: SECRET, at: NOW }, sign);
  const raw = JSON.stringify(Object.assign({
    type: 'customer.subscription.updated', livemode: true, data: { object: subscription() }
  }, changes));
  return new Request('https://app.example/api/stripe', {
    method: 'POST', body: how.body || raw,
    headers: { 'stripe-signature': how.header || 't=' + how.at + ',v1=' + signature(raw, how.secret, how.at) }
  });
}

test('nothing is on sale until every setting is there, and a live key alone is not enough', async function () {
  const off = [{}, { key: 'sk_test_x' }, Object.assign({}, TEST_KEYS, { webhookSecret: '' }),
    Object.assign({}, TEST_KEYS, { action: '' }), Object.assign({}, TEST_KEYS, { key: 'pk_test_x' }),
    Object.assign({}, LIVE_KEYS, { live: undefined }), Object.assign({}, LIVE_KEYS, { live: 'true' })];
  for (const settings of off) {
    const s = service(settings);
    assert.equal(s.app.mode, 'off');
    assert.deepEqual(await s.app.offers(), {});
    for (const res of [await s.app.checkout(post({ plan: 'plus' })), await s.app.billing(post({})), await s.app.webhook(event())]) {
      assert.equal(res.status, 503);
    }
    assert.equal(s.seen.length + s.plansSet.length, 0);
  }
  assert.equal(service(LIVE_KEYS).app.mode, 'live');
});

test('with test keys only the owner can buy, because a test card costs nothing', async function () {
  const s = service(TEST_KEYS);
  assert.equal(s.app.mode, 'test');
  assert.equal((await s.app.checkout(post({ plan: 'plus' }))).status, 503);
  assert.equal((await s.app.checkout(post({ plan: 'plus' }, { 'x-test-code': 'open sesamE' }))).status, 503);
  assert.equal((await s.app.checkout(post({ plan: 'plus' }, { 'x-test-code': 'open sesame' }))).status, 200);
  const noCode = service(Object.assign({}, TEST_KEYS, { testCode: '' }));
  assert.equal((await noCode.app.checkout(post({ plan: 'plus' }, { 'x-test-code': '' }))).status, 503);
});

test('buying sends the person to Stripe with the price of the plan they chose', async function () {
  const s = service(LIVE_KEYS);
  const res = await s.app.checkout(post({ plan: 'action', price: 'price_plus', person: 'someone-else' }));
  assert.deepEqual(await res.json(), { url: 'https://stripe.example/page' });
  const sent = s.seen[0];
  assert.equal(sent.url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(sent.headers.authorization, 'Bearer rk_live_x');
  assert.deepEqual(Object.fromEntries(sent.fields), {
    mode: 'subscription', 'line_items[0][price]': 'price_action', 'line_items[0][quantity]': '1',
    client_reference_id: 'person-1', 'subscription_data[metadata][person]': 'person-1',
    success_url: 'https://app.example/plans.html?paid=1', cancel_url: 'https://app.example/plans.html'
  });
  assert.equal(s.plansSet.length, 0, 'asking to buy is not buying');
});

test('nobody is sent to pay for a plan they would lose or already have', async function () {
  const s = service(LIVE_KEYS);
  for (const plan of ['free', 'premium', 'constructor', undefined, 7]) {
    assert.equal((await s.app.checkout(post({ plan }))).status, 400, String(plan));
  }
  s.who.account = false;
  assert.equal((await s.app.checkout(post({ plan: 'plus' }))).status, 403);
  s.who.account = true;
  s.who.plan = 'plus';
  assert.equal((await s.app.checkout(post({ plan: 'action' }))).status, 409);
  assert.equal((await service(LIVE_KEYS, { whoIs: async function () { return null; } }).app.checkout(post({ plan: 'plus' }))).status, 401);
  assert.equal(s.seen.length, 0);

  // Free here, and still being tried there: a second one would be paid for twice.
  for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused']) {
    const t = service(LIVE_KEYS, { customer: async function () { return 'cus_1'; } });
    t.subs.sub_1.status = status;
    assert.equal((await t.app.checkout(post({ plan: 'plus' }))).status, 409, status);
    t.subs.sub_1.status = 'canceled';
    assert.equal((await t.app.checkout(post({ plan: 'plus' }))).status, 200);
  }
});

test('Stripe\'s own page is where a card is changed or a plan cancelled', async function () {
  const none = service(LIVE_KEYS);
  assert.equal((await none.app.billing(post({}))).status, 404);
  const s = service(LIVE_KEYS, { customer: async function (id) { return id === 'person-1' ? 'cus_1' : null; } });
  assert.equal((await s.app.billing(post({ customer: 'cus_other' }))).status, 200);
  assert.equal(s.seen[0].url, 'https://api.stripe.com/v1/billing_portal/sessions');
  assert.equal(s.seen[0].fields.get('customer'), 'cus_1');
});

test('a signed message sets the plan to what the subscription is now, however often it comes', async function () {
  const s = service(LIVE_KEYS);
  const paid = ['person-1', 'plus', NOW + 29 * DAY, 'cus_1', { cancelled: false, owing: false }];
  assert.equal((await s.app.webhook(event({ type: 'customer.subscription.created' }))).status, 200);
  assert.equal((await s.app.webhook(event())).status, 200);
  assert.deepEqual(s.plansSet, [paid, paid]);

  // Cancelled at Stripe, and then an old "created" turns up late.
  s.subs.sub_1.status = 'canceled';
  await s.app.webhook(event({ type: 'customer.subscription.deleted' }));
  await s.app.webhook(event({ type: 'customer.subscription.created' }));
  assert.deepEqual(s.plansSet.slice(2).map(function (p) { return p[1]; }), ['free', 'free']);
});

test('of several subscriptions the best counts, and somebody else\'s never does', async function () {
  const s = service(LIVE_KEYS);
  s.subs.sub_1.status = 'canceled';
  s.subs.sub_2 = subscription({
    id: 'sub_2', items: { data: [{ price: { id: 'price_action' }, current_period_start: NOW, current_period_end: NOW + 30 * DAY }] }
  });
  s.subs.sub_3 = subscription({ id: 'sub_3' });
  await s.app.webhook(event({ type: 'customer.subscription.deleted' }));
  assert.deepEqual(s.plansSet, [['person-1', 'action', NOW + 30 * DAY, 'cus_1', { cancelled: false, owing: false }]]);
  s.subs.sub_2.metadata = { person: 'person-2' };
  await s.app.webhook(event());
  assert.equal(s.plansSet[1][1], 'plus');
});

test('whether it will renew is what Stripe says, and only when every one of them is ending', async function () {
  const s = service(LIVE_KEYS);
  const said = async function () { await s.app.webhook(event()); return s.plansSet[s.plansSet.length - 1][4]; };
  s.subs.sub_1.cancel_at_period_end = true;
  assert.deepEqual(await said(), { cancelled: true, owing: false });
  s.subs.sub_2 = subscription({ id: 'sub_2' });
  assert.deepEqual(await said(), { cancelled: false, owing: false }, 'the other one goes on being charged');
  s.subs.sub_2.status = 'canceled';
  s.subs.sub_1.status = 'past_due';
  assert.deepEqual(await said(), { cancelled: true, owing: true });
});

test('two messages at once end with what Stripe holds, whichever writes last', async function () {
  let slow = true;
  const written = [];
  const s = service(LIVE_KEYS, {
    setPlan: async function (id, plan) {
      if (slow) { slow = false; await new Promise(function (go) { setTimeout(go, 40); }); }
      written.push(plan);
    }
  });
  s.subs.sub_1.status = 'incomplete';
  const first = s.app.webhook(event({ type: 'customer.subscription.created' }));
  await new Promise(function (go) { setTimeout(go, 10); });
  s.subs.sub_1.status = 'active';
  const second = s.app.webhook(event());
  assert.deepEqual([(await first).status, (await second).status], [200, 200]);
  assert.equal(written[written.length - 1], 'plus');
});

test('a message Stripe did not sign, or signed long ago, changes nothing', async function () {
  const s = service(LIVE_KEYS);
  const bad = [
    event({}, { secret: 'whsec_other' }), event({}, { at: NOW - 301 }), event({}, { at: NOW + 301 }),
    event({}, { header: 't=' + NOW }), event({}, { header: 'v1=abc' }), event({}, { header: 'nonsense' }),
    event({}, { body: JSON.stringify({ type: 'customer.subscription.updated', livemode: true, data: { object: subscription() } }) + ' ' }),
    new Request('https://app.example/api/stripe', { method: 'POST', body: '{}' })
  ];
  for (const request of bad) assert.equal((await s.app.webhook(request)).status, 400);
  assert.equal(s.seen.length + s.plansSet.length, 0);
});

test('while the signing secret is being changed, either signature will do', async function () {
  const raw = '{"a":1}';
  const header = 't=' + NOW + ',v1=' + signature(raw, 'whsec_old', NOW) + ',v1=' + signature(raw, SECRET, NOW) + ',v0=x';
  assert.equal(await signedByStripe(raw, header, SECRET, NOW), true);
  assert.equal(await signedByStripe(raw, header, 'whsec_third', NOW), false);
  assert.equal(await signedByStripe(raw, header, '', NOW), false);
});

test('a test-mode message cannot give a plan on the live site, and other news is let go', async function () {
  const s = service(LIVE_KEYS);
  assert.deepEqual(await (await s.app.webhook(event({ livemode: false }))).json(), { ignored: 'mode' });
  assert.deepEqual(await (await s.app.webhook(event({ type: 'invoice.paid' }))).json(), { ignored: 'type' });
  const nobody = event({ data: { object: subscription({ metadata: {} }) } });
  assert.deepEqual(await (await s.app.webhook(nobody)).json(), { ignored: 'person' });
  assert.equal(s.plansSet.length, 0);
});

test('a message that could not be acted on is refused, so Stripe sends it again', async function () {
  const missing = service(LIVE_KEYS);
  assert.equal((await missing.app.webhook(event({ data: { object: subscription({ customer: 'cus_gone' }) } }))).status, 503);
  const down = service(LIVE_KEYS, { setPlan: async function () { throw new Error('database down'); } });
  assert.equal((await down.app.webhook(event())).status, 503);
});

test('only a subscription in good standing is worth a plan, and a declined card has a week', function () {
  const plans = { price_plus: 'plus', price_action: 'action' };
  const worth = function (changes) { return planFor(subscription(changes), plans); };
  assert.deepEqual(worth(), { plan: 'plus', until: NOW + 29 * DAY, ending: false, owing: false }, 'the day it is charged, not the day after');
  assert.equal(worth({ status: 'trialing' }).plan, 'plus');
  assert.deepEqual(worth({ status: 'past_due' }), { plan: 'plus', until: NOW + 6 * DAY, ending: false, owing: true });
  assert.equal(worth({ cancel_at_period_end: true, cancel_at: NOW + 29 * DAY }).ending, true);
  assert.deepEqual(worth({ cancel_at: NOW + 3 * DAY }), { plan: 'plus', until: NOW + 3 * DAY, ending: true, owing: false });
  assert.deepEqual(worth({ cancel_at: NOW + 90 * DAY }), worth(), 'it will be charged again before then');
  ['canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused', 'something new'].forEach(function (status) {
    assert.deepEqual(worth({ status }), { plan: 'free', until: null, ending: false, owing: false }, status);
  });
  const priced = function (id) { return { items: { data: [{ price: { id }, current_period_start: 1, current_period_end: 2 }] } }; };
  assert.equal(worth(priced('price_action')).plan, 'action');
  assert.equal(worth(priced('price_of_something_else')).plan, 'free');
  assert.equal(worth({ items: { data: [] } }).plan, 'free');
  assert.throws(function () { worth({ items: { data: [{ price: { id: 'price_plus' } }] } }); });
});

test('the page shows the price Stripe will charge, or none', async function () {
  const monthly = {
    active: true, unit_amount: 999, currency: 'aud', tax_behavior: 'inclusive',
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' }
  };
  const change = function (changes) { return Object.assign({}, monthly, changes); };
  assert.deepEqual(offerFor(monthly), { price: 'A$9.99', every: 'month', plusTax: false });
  assert.equal(offerFor(change({ currency: 'jpy', unit_amount: 500 })).price, '\u00a5500');
  assert.match(offerFor(change({ currency: 'isk', unit_amount: 500 })).price, /^ISK\s5$/);
  assert.equal(offerFor(change({ tax_behavior: 'exclusive' })).plusTax, true);
  assert.equal(offerFor(change({ recurring: { interval: 'month', interval_count: 3 } })).every, '3 months');
  for (const wrong of [{ active: false }, { unit_amount: null }, { recurring: null },
    { recurring: { interval: 'month', interval_count: 1, usage_type: 'metered' } }]) {
    assert.equal(offerFor(change(wrong)), null, JSON.stringify(wrong));
  }

  let time = NOW;
  let broken = false;
  const asked = [];
  const s = service(LIVE_KEYS, {
    now: function () { return time; },
    fetch: async function (url) {
      asked.push(url);
      if (broken && /price_action$/.test(url)) return new Response('{"error":{"code":"rate_limit"}}', { status: 429 });
      return new Response(JSON.stringify(change({ unit_amount: /price_plus$/.test(url) ? 999 : 1999 })));
    }
  });
  const plus = { price: 'A$9.99', every: 'month', plusTax: false };
  assert.deepEqual(await s.app.offers(), { plus, action: Object.assign({}, plus, { price: 'A$19.99' }) });
  assert.deepEqual(asked.sort(), ['https://api.stripe.com/v1/prices/price_action', 'https://api.stripe.com/v1/prices/price_plus']);
  await s.app.offers();
  assert.equal(asked.length, 2, 'kept for ten minutes');
  broken = true;
  time += 601;
  assert.deepEqual(await s.app.offers(), { plus }, 'a price that cannot be read is left out');
  await s.app.offers();
  assert.equal(asked.length, 4, 'and Stripe is left alone for a minute');
  broken = false;
  time += 61;
  assert.equal((await s.app.offers()).action.price, 'A$19.99');
});

test('the app\'s cancel button stops that person\'s live subscriptions renewing, and says so when it cannot', async function () {
  const s = service(LIVE_KEYS, { customer: async function (id) { return id === 'person-1' ? 'cus_1' : null; } });
  s.subs.sub_old = subscription({ id: 'sub_old', status: 'canceled' });
  s.subs.sub_other = subscription({ id: 'sub_other', metadata: { person: 'person-2' } });
  assert.deepEqual(await s.app.renew('person-1', false), { running: 1, ended: 0 });
  assert.deepEqual(await s.app.renew('person-1', true), { running: 1, ended: 0 });
  const changes = s.seen.filter(function (r) { return r.method === 'POST'; });
  assert.deepEqual(changes.map(function (r) { return r.url.split('/v1/')[1] + ' ' + r.fields; }),
    ['subscriptions/sub_1 cancel_at_period_end=true', 'subscriptions/sub_1 cancel_at_period_end=false']);
  assert.deepEqual(await s.app.renew('somebody who never paid', false), { running: 0, ended: 0 });
  assert.equal(s.seen.length, 4);

  // Bought at a price since taken off sale: it is still theirs to stop.
  s.subs.sub_1.items.data[0].price.id = 'price_from_last_year';
  assert.deepEqual(await s.app.renew('person-1', false), { running: 1, ended: 0 });
  // A declined card would go on being tried to the end of the period, so that one ends now.
  for (const status of ['past_due', 'unpaid', 'incomplete', 'paused']) {
    s.subs.sub_1.status = status;
    assert.deepEqual(await s.app.renew('person-1', true), { running: 0, ended: 0 }, status);
    assert.deepEqual(await s.app.renew('person-1', false), { running: 0, ended: 1 }, status);
    assert.equal(s.seen[s.seen.length - 1].method + ' ' + s.subs.sub_1.status, 'DELETE canceled');
  }
  // Stripe answering without having done it is a failure, not a success.
  const deaf = service(LIVE_KEYS, {
    customer: async function () { return 'cus_1'; },
    fetch: async function (url) { return new Response(JSON.stringify(/\?/.test(url) ? { data: [subscription()] } : subscription({ cancel_at_period_end: false }))); }
  });
  await assert.rejects(deaf.app.renew('person-1', false));
  await assert.rejects(service(undefined).app.renew('person-1', false));
  await assert.rejects(service(LIVE_KEYS, { customer: async function () { return 'cus_gone'; } }).app.renew('person-1', false));
});
