/* ==========================================================================
   Zero Cost AI Dating — payment checks

   Nobody has to have a Stripe account for these: a stand-in keeps customers,
   payment pages and subscriptions as Stripe's docs describe them. What is
   checked is the part that would cost somebody money or give a plan away: who
   is believed, what an unsigned, stale or repeated message does, that nothing
   is on sale until the owner says so, and that whoever is told nothing more
   will be charged is right to believe it. The second half drives the whole
   server, with its database in memory, the way a page does.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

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

/** Stripe, as its docs describe it. `seen` is what it was asked, `mail` the messages it has yet to send. */
function standIn() {
  const st = { seen: [], subs: {}, pages: {}, customers: new Set(['cus_1']), charges: {}, mail: [], hook: null };
  const given = {};
  let n = 0;
  const say = function (body, status) { return new Response(JSON.stringify(body), { status: status || 200 }); };
  const missing = function () { return say({ error: { code: 'resource_missing' } }, 404); };
  st.tell = function (type, about) { st.mail.push({ type: 'customer.subscription.' + type, livemode: true, data: { object: structuredClone(about) } }); };
  st.fetch = async function (url, init) {
    const [what, query] = url.replace('https://api.stripe.com/v1/', '').split('?');
    const q = new URLSearchParams(query);
    const fields = new URLSearchParams(init.body || '');
    st.seen.push({ url, what: init.method + ' ' + what, method: init.method, headers: init.headers, fields });
    if (st.hook) await st.hook(init.method + ' ' + what);
    const [kind, id] = what.split('/');
    if (what === 'customers') {
      const key = init.headers['idempotency-key'];
      given[key] = given[key] || 'cus_' + (n += 1) + '0';
      st.customers.add(given[key]);
      return say({ id: given[key] });
    }
    if (kind === 'subscriptions' && !id) {
      if (!st.customers.has(q.get('customer'))) return missing();
      return say({ data: Object.values(st.subs).filter(function (sub) { return sub.customer === q.get('customer'); }) });
    }
    if (kind === 'subscriptions') {
      const sub = st.subs[id];
      if (!sub || sub.status === 'canceled') return missing();
      if (init.method === 'DELETE') { sub.status = 'canceled'; st.tell('deleted', sub); return say(sub); }
      if (fields.has('cancel_at_period_end')) {
        const on = fields.get('cancel_at_period_end') === 'true';
        if (on) sub.cancel_at = sub.items.data[0].current_period_end;
        else if (sub.cancel_at_period_end) sub.cancel_at = null;
        sub.cancel_at_period_end = on;
      }
      if (fields.has('cancel_at')) sub.cancel_at = Number(fields.get('cancel_at')) || null;
      st.tell('updated', sub);
      return say(sub);
    }
    if (what === 'checkout/sessions' && init.method === 'GET') {
      return say({ data: Object.values(st.pages).filter(function (page) { return page.customer === q.get('customer') && page.status === 'open'; }) });
    }
    if (what === 'checkout/sessions') {
      const page = {
        id: 'cs_' + (n += 1), status: 'open', customer: fields.get('customer'), url: 'https://stripe.example/cs_' + n,
        price: fields.get('line_items[0][price]'), person: fields.get('subscription_data[metadata][person]')
      };
      st.pages[page.id] = page;
      return say(page);
    }
    if (/^checkout\/sessions\/\w+\/expire$/.test(what)) {
      const page = st.pages[what.split('/')[2]];
      if (page.status !== 'open') return say({ error: { code: 'not_open' } }, 400);
      page.status = 'expired';
      return say(page);
    }
    if (kind === 'charges') return say(st.charges[id]);
    if (what === 'billing_portal/sessions') return say({ url: 'https://stripe.example/portal' });
    throw new Error('the stand-in has no ' + what);
  };
  /** Somebody types a card on the page at this address. Answers with their subscription, or null when it can no longer be paid on. */
  st.pay = function (url, start) {
    const page = st.pages[url.split('/').pop()];
    if (page.status !== 'open') return null;
    page.status = 'complete';
    const from = start || NOW;
    const sub = {
      id: 'sub_' + (n += 1), customer: page.customer, status: 'active', cancel_at_period_end: false, cancel_at: null, metadata: { person: page.person },
      items: { data: [{ price: { id: page.price }, current_period_start: from, current_period_end: from + 30 * DAY }] }
    };
    st.subs[sub.id] = sub;
    st.tell('created', sub);
    return sub;
  };
  /** The subscriptions that somebody can still be charged for. */
  st.charging = function () {
    return Object.values(st.subs).filter(function (sub) {
      return ['past_due', 'unpaid', 'incomplete', 'paused'].includes(sub.status) || (['active', 'trialing'].includes(sub.status) && !sub.cancel_at);
    }).map(function (sub) { return sub.id; });
  };
  return st;
}

/** The service by itself, with one subscription at Stripe. */
function service(settings, changes) {
  const st = standIn();
  const plansSet = [];
  st.subs.sub_1 = subscription();
  const who = { id: 'person-1', plan: 'free', account: true };
  const app = createPayments(Object.assign({
    whoIs: async function () { return who; },
    setPlan: async function (id, plan, until, source, more) { plansSet.push([id, plan, until, source, more]); },
    customer: async function () { return null; },
    setCustomer: async function (id, made) { return made; },
    settings, site: 'https://app.example',
    now: function () { return NOW; },
    fetch: st.fetch
  }, changes));
  return { app, st, seen: st.seen, plansSet, subs: st.subs, who };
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
    assert.equal((await s.app.checkout(post({ plan: 'plus' }))).status, 503);
    assert.equal(s.seen.length, 0);
    // With no key there is nobody to ask, and nothing is taken for done.
    if (!/^[sr]k_/.test(settings.key || '')) {
      assert.equal((await s.app.billing(post({}))).status, 503);
      assert.equal((await s.app.webhook(event())).status, 503);
      assert.equal(s.seen.length + s.plansSet.length, 0);
    }
  }
  assert.equal((await service(Object.assign({}, LIVE_KEYS, { webhookSecret: '' })).app.webhook(event())).status, 503);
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
  assert.match((await res.json()).url, /^https:\/\/stripe\.example\/cs_/);
  const [made, sent] = s.seen;
  assert.deepEqual([made.what, made.headers['idempotency-key'], String(made.fields)], ['POST customers', 'person-person-1', 'metadata%5Bperson%5D=person-1']);
  assert.equal(sent.url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(sent.headers.authorization, 'Bearer rk_live_x');
  assert.deepEqual(Object.fromEntries(sent.fields), {
    mode: 'subscription', 'allowed_payment_method_types[0]': 'card', 'line_items[0][price]': 'price_action', 'line_items[0][quantity]': '1',
    client_reference_id: 'person-1', customer: 'cus_10', 'subscription_data[metadata][person]': 'person-1',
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
  assert.deepEqual(await (await s.app.checkout(post({ plan: 'plus' }))).json(), { error: 'account' });
  s.who.account = true;
  s.who.ageStop = true;
  assert.deepEqual(await (await s.app.checkout(post({ plan: 'plus' }))).json(), { error: 'age', mayCorrect: true });
  s.who.ageStop = false;
  s.who.plan = 'plus';
  assert.equal((await s.app.checkout(post({ plan: 'action' }))).status, 409);
  assert.equal((await service(LIVE_KEYS, { whoIs: async function () { return null; } }).app.checkout(post({ plan: 'plus' }))).status, 401);
  assert.equal(s.seen.length, 0);

  // Free here, and still being tried there: a second one would be paid for twice.
  for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused']) {
    const t = service(LIVE_KEYS, { customer: async function () { return 'cus_1'; } });
    t.subs.sub_1.status = status;
    assert.equal((await t.app.checkout(post({ plan: 'plus' }))).status, 409, status);
    assert.deepEqual(Object.values(t.st.pages).map(function (page) { return page.status; }), ['expired'], 'and the page nobody was given is closed');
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
  const paid = ['person-1', 'plus', NOW + 29 * DAY, 'cus_1', { cancelled: false, owing: false, charging: true }];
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
  assert.deepEqual(s.plansSet, [['person-1', 'action', NOW + 30 * DAY, 'cus_1', { cancelled: false, owing: false, charging: true }]]);
  s.subs.sub_2.metadata = { person: 'person-2' };
  await s.app.webhook(event());
  assert.equal(s.plansSet[1][1], 'plus');
});

test('whether it will renew is what Stripe says, and only when every one of them is ending', async function () {
  const s = service(LIVE_KEYS);
  const said = async function () { await s.app.webhook(event()); return s.plansSet[s.plansSet.length - 1][4]; };
  s.subs.sub_1.cancel_at_period_end = true;
  assert.deepEqual(await said(), { cancelled: true, owing: false, charging: false });
  s.subs.sub_2 = subscription({ id: 'sub_2' });
  assert.deepEqual(await said(), { cancelled: false, owing: false, charging: true }, 'the other one goes on being charged');
  s.subs.sub_2.status = 'unpaid';
  assert.deepEqual(await said(), { cancelled: false, owing: false, charging: true }, 'and so could one that gives no plan any more');
  s.subs.sub_2.status = 'canceled';
  s.subs.sub_1.status = 'past_due';
  assert.deepEqual(await said(), { cancelled: false, owing: true, charging: true }, 'a declined card is tried again whatever was said about the end');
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

test('a signing secret copied with a space or a line\'s end still works, and a wrong one is written down', async function () {
  const logged = [];
  const log = function (line) { logged.push(line); };
  const s = service(Object.assign({}, LIVE_KEYS, { webhookSecret: ' ' + SECRET + '\n' }), { log });
  assert.equal((await s.app.webhook(event())).status, 200);
  assert.deepEqual([s.app.mode, logged], ['live', []]);
  const wrong = service(Object.assign({}, LIVE_KEYS, { webhookSecret: 'whsec_other' }), { log });
  assert.equal((await wrong.app.webhook(event())).status, 400);
  assert.match(logged.join(), /does not match STRIPE_WEBHOOK_SECRET/);
  assert.ok(!logged.join().includes('whsec_'), 'and not what it is');
  assert.equal((await wrong.app.webhook(new Request('https://app.example/api/stripe', { method: 'POST', body: '{}' }))).status, 400);
  assert.equal(logged.length, 1, 'somebody knocking is not Stripe');
  assert.equal((await wrong.app.webhook(event({ livemode: false }))).status, 400);
  assert.equal(logged.length, 1, 'nor is a test purchase renewing on the other side of Stripe');
  assert.equal(service(Object.assign({}, LIVE_KEYS, { webhookSecret: ' \n' })).app.mode, 'off');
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

test('a webhook set up to send thin messages is refused, and the log says how to make it again', async function () {
  const logged = [];
  const s = service(LIVE_KEYS, { log: function (line) { logged.push(line); } });
  const thin = { object: 'v2.core.event', type: 'v1.customer.subscription.updated', data: undefined, related_object: { id: 'sub_1', type: 'subscription' } };
  assert.equal((await s.app.webhook(event(thin))).status, 503);
  assert.match(logged.join(), /thin.*Snapshot/);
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
  const week = { plan: 'plus', until: NOW + 6 * DAY, ending: false, owing: true };
  assert.deepEqual(worth({ status: 'past_due' }), week);
  assert.deepEqual(worth({ status: 'past_due', cancel_at_period_end: true, cancel_at: NOW + 29 * DAY }), week, 'it is not ending while it is being tried');
  assert.equal(worth({ cancel_at_period_end: true, cancel_at: NOW + 29 * DAY }).ending, true);
  assert.deepEqual(worth({ cancel_at: NOW + 3 * DAY }), { plan: 'plus', until: NOW + 3 * DAY, ending: true, owing: false });
  assert.deepEqual(worth({ cancel_at: NOW + 90 * DAY }), worth(), 'it will be charged again before then');
  ['canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused', 'something new'].forEach(function (status) {
    assert.deepEqual(worth({ status }), { plan: 'free', until: null, ending: false, owing: false }, status);
  });
  const priced = function (id) { return { items: { data: [{ price: { id }, current_period_start: 1, current_period_end: 2 }] } }; };
  assert.equal(worth(priced('price_action')).plan, 'action');
  assert.equal(worth(priced('price_of_something_else')).plan, 'free');
  // Moving to Action was declined part-way through a month of Plus. The first
  // is the change, the second the month itself, and the third began a new year.
  const moved = function (reason, start, at) {
    return worth({ status: 'past_due', latest_invoice: { billing_reason: reason, created: at }, items: { data: [{ price: { id: 'price_action' }, current_period_start: start, current_period_end: start + 30 * DAY }] } });
  };
  assert.deepEqual(moved('subscription_update', NOW - 20 * DAY, NOW), { plan: 'plus', until: NOW + 10 * DAY, ending: false, owing: true });
  assert.deepEqual(moved('subscription_cycle', NOW, NOW), { plan: 'action', until: NOW + 7 * DAY, ending: false, owing: true });
  assert.deepEqual(moved('subscription_update', NOW, NOW + 1), { plan: 'action', until: NOW + 7 * DAY, ending: false, owing: true });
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
  const renew = async function (person, on) { const { running, ended, now } = await s.app.renew(person, on); return [running, ended, now && now.charging]; };
  assert.deepEqual(await s.app.renew('person-1', false),
    { running: 1, ended: 0, now: { plan: 'plus', until: NOW + 29 * DAY, cancelled: true, owing: false, charging: false } });
  assert.deepEqual(await renew('person-1', true), [1, 0, true]);
  const changes = s.seen.filter(function (r) { return r.method === 'POST'; });
  assert.deepEqual(changes.map(function (r) { return r.what + ' ' + r.fields; }),
    ['POST subscriptions/sub_1 cancel_at_period_end=true', 'POST subscriptions/sub_1 cancel_at_period_end=false']);
  const before = s.seen.length;
  assert.deepEqual(await renew('somebody who never paid', false), [0, 0, null]);
  assert.equal(s.seen.length, before);

  // Bought at a price since taken off sale: it is still theirs to stop.
  s.subs.sub_1.items.data[0].price.id = 'price_from_last_year';
  assert.deepEqual(await renew('person-1', false), [1, 0, false]);
  // A declined card would go on being tried to the end of the period, so that one ends now.
  for (const status of ['past_due', 'unpaid', 'incomplete', 'paused']) {
    s.subs.sub_1.status = status;
    assert.deepEqual(await renew('person-1', true), [0, 0, true], status);
    assert.deepEqual(await renew('person-1', false), [0, 1, false], status);
    assert.equal(s.seen[s.seen.length - 1].method + ' ' + s.subs.sub_1.status, 'DELETE canceled');
  }
  // Stripe answering without having done it is a failure, not a success.
  for (const [on, was] of [[false, {}], [true, { cancel_at_period_end: true }], [true, { cancel_at: NOW + 29 * DAY }]]) {
    const deaf = service(LIVE_KEYS, {
      customer: async function () { return 'cus_1'; },
      fetch: async function (url) { return new Response(JSON.stringify(/checkout/.test(url) ? { data: [] } : /\?/.test(url) ? { data: [subscription(was)] } : subscription(was))); }
    });
    await assert.rejects(deaf.app.renew('person-1', on), on ? /did not carry on/ : /did not stop/);
  }
  await assert.rejects(service(undefined).app.renew('person-1', false));
  await assert.rejects(service(LIVE_KEYS, { customer: async function () { return 'cus_gone'; } }).app.renew('person-1', false));
});

/* ------------------------------------------------------------------------
   The whole server, with Stripe standing in
   ------------------------------------------------------------------------ */

const VOICES = path.join(__dirname, '..', 'public', 'data', 'voices');

/** The server and an empty database. `set` changes the settings, as the owner would. */
async function town(settings) {
  const [{ createApp }, { makeBase }, { memoryDb }] = await Promise.all([
    import('../server/app.mjs'), import('../server/base.mjs'), import('../server/dev/memory-db.mjs')]);
  const st = standIn();
  const w = { st, at: NOW, logged: [] };
  const clock = function () { return new Date(w.at * 1000); };
  const db = memoryDb({ now: clock });
  const base = makeBase({ db });
  const log = function (line) { w.logged.push(line); };
  let handle;
  w.db = db;
  w.set = function (next) {
    const shop = createPayments({
      whoIs: base.whoIs, setPlan: base.setPlan, customer: base.customer, setCustomer: base.setCustomer, settings: next, site: 'https://app.example',
      now: function () { return w.at; }, fetch: st.fetch, log
    });
    handle = createApp({
      base, db, shop, brain: { ready: false }, log, now: clock,
      voiceFile: function (uid) { return JSON.parse(fs.readFileSync(path.join(VOICES, uid + '.json'), 'utf8')); },
      more: { 'POST /checkout': shop.checkout, 'POST /billing': shop.billing, 'POST /stripe': shop.webhook }
    });
  };
  w.set(settings || LIVE_KEYS);
  /** Stripe sends what it has to say, or one message in particular. Answers with how each was taken. */
  w.post = async function (one) {
    const taken = [];
    for (const message of one ? [one] : st.mail.splice(0)) taken.push((await handle(event(message, { at: w.at }))).status);
    return taken;
  };
  /** Somebody with a private code, so that they can buy. */
  w.arrive = async function () {
    const me = { token: null };
    me.ask = async function (route, body, from) {
      const headers = Object.assign({ 'x-forwarded-for': '203.0.113.7' }, from);
      if (me.token) headers.authorization = 'Bearer ' + me.token;
      const res = await handle(new Request('https://app.example/api' + route, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) }));
      return Object.assign({ status: res.status }, await res.json());
    };
    me.token = (await me.ask('/start', { adult: true })).token;
    await me.ask('/backup', {});
    me.id = [...db.tables.people.keys()].pop();
    me.buy = function (plan) { return me.ask('/checkout', { plan: plan || 'plus' }); };
    /** What the account page would show: the plan, the days left, and which of cancelled, owing and given it is. */
    me.sees = async function () {
      const { me: is } = await me.ask('/me');
      const flags = ['cancelled', 'owing', 'given'].filter(function (k) { return is[k]; }).join();
      return is.plan + (is.until ? ' ' + Math.round((Date.parse(is.until) / 1000 - w.at) / DAY) : '') + (flags ? ' ' + flags : '');
    };
    return me;
  };
  /** Somebody who has bought a plan and been heard of. */
  w.payer = async function (plan, start) {
    const me = await w.arrive();
    me.sub = st.pay((await me.buy(plan)).url, start);
    await w.post();
    return me;
  };
  return w;
}

test('one person has one customer and one page to pay on, so all they pay for can be stopped', async function () {
  const w = await town();
  const one = await w.arrive();
  const first = await one.buy('plus'); const second = await one.buy('action');
  assert.equal(w.st.pay(first.url), null, 'the page in the other tab has expired');
  assert.ok(w.st.pay(second.url));
  // The message is late, so the plans page still says Free.
  assert.deepEqual([await one.sees(), (await one.buy()).error], ['free', 'subscribed']);
  await w.post();
  assert.equal(await one.sees(), 'action 30');
  assert.equal(new Set(Object.values(w.st.pages).map(function (page) { return page.customer; })).size, 1);
  assert.equal((await one.ask('/cancel', {})).me.cancelled, true);
  assert.deepEqual(w.st.charging(), []);

  // On two devices at the same moment.
  const two = await w.arrive();
  const pages = await Promise.all([two.buy('plus'), two.buy('action')]);
  assert.ok(pages.map(function (page) { return w.st.pay(page.url); }).filter(Boolean).length <= 1);

  // Left open, and then they cancel something else or go.
  const lapsed = await w.payer();
  Object.assign(lapsed.sub, { status: 'past_due' });
  lapsed.sub.items.data[0].current_period_start -= 20 * DAY;
  w.st.tell('updated', lapsed.sub); await w.post();
  const left = await w.arrive();
  const open = [await left.buy(), await lapsed.buy()];
  assert.equal(open[1].status, 409);
  assert.equal((await left.ask('/cancel', {})).status, 409, 'there was nothing to cancel');
  assert.equal(w.st.pay(open[0].url), null);
  const gone = (await left.buy()).url;
  assert.equal((await left.ask('/delete', { sure: true })).status, 200);
  assert.equal(w.st.pay(gone), null);
});

test('a payment for somebody who has deleted everything is ended at Stripe, and the owner is told to refund it', async function () {
  const w = await town();
  const early = await w.arrive();
  w.st.pay((await early.buy('action')).url);
  assert.equal((await early.ask('/delete', { sure: true })).status, 200);
  assert.deepEqual([w.st.charging(), await w.post(), w.logged], [[], [200, 200], []], 'stopped as they left, with nothing to refund');

  // Made while they were being deleted, so nobody closed it.
  const late = await w.arrive();
  const { url } = await late.buy('plus');
  w.st.hook = async function (what) { if (/expire$/.test(what)) await w.db.rpc('delete_person', { p_person: late.id }); };
  await late.buy('action');
  w.st.hook = null;
  assert.equal(w.st.pay(url), null);
  const sub = w.st.pay(Object.values(w.st.pages).pop().url);
  assert.deepEqual([await w.post(), sub.status], [[200], 'canceled']);
  assert.match(w.logged.join('\n'), new RegExp('^ended ' + sub.id + ' at Stripe: .*Refund'));
  assert.deepEqual(await w.post(), [200], 'and the news of that is nothing new');
});

test('a price that goes up leaves whoever pays the old one on their plan', async function () {
  const w = await town();
  const me = await w.payer('plus');
  const renewed = async function (plus) {
    w.set(Object.assign({}, LIVE_KEYS, { plus }));
    w.st.tell('updated', me.sub); await w.post();
    return me.sees();
  };
  for (const setting of ['price_dearer, price_plus', 'price_dearer price_plus', 'price_dearer,price_older,price_plus,']) assert.equal(await renewed(setting), 'plus 30', setting);
  assert.deepEqual(w.logged, []);
  await (await w.arrive()).buy('plus');
  assert.equal(Object.values(w.st.pages).pop().price, 'price_dearer');
  assert.equal(await renewed('price_dearer'), 'free');
  assert.match(w.logged.join('\n'), /is paid for and gives no plan: neither price setting has price_plus/);
});

test('with selling switched off nobody new pays, and whoever pays already can do everything they could', async function () {
  for (const [off, heard] of [[{ live: undefined }, 200], [{ action: '' }, 200], [{ plus: 'price_plus', action: undefined, live: 'no' }, 200], [{ webhookSecret: '' }, 503]]) {
    const w = await town();
    const me = await w.payer('plus', NOW - 29 * DAY);
    w.set(Object.assign({}, LIVE_KEYS, off));
    const what = JSON.stringify(off);
    assert.equal((await (await w.arrive()).buy()).error, 'not-selling', what);
    assert.equal((await me.ask('/billing', {})).url, 'https://stripe.example/portal', what);
    Object.assign(me.sub.items.data[0], { current_period_start: NOW, current_period_end: NOW + 30 * DAY });
    w.st.tell('updated', me.sub);
    assert.deepEqual(await w.post(), [heard], what);
    if (heard === 200) assert.equal(await me.sees(), 'plus 30', what);
    assert.equal((await me.ask('/delete', { sure: true })).error, 'cancel', what);
    assert.equal((await me.ask('/cancel', {})).status, 200, what);
    assert.equal(await me.sees(), 'plus 30 cancelled', what);
    assert.equal((await me.ask('/delete', { sure: true })).status, 200, what);
    assert.deepEqual(w.st.charging(), [], what);
  }
});

test('with the key gone nobody who may be charged is deleted, and everybody else can be', async function () {
  const w = await town();
  const paying = await w.payer('plus');
  const owing = await w.payer('plus', NOW - 20 * DAY);
  owing.sub.status = 'past_due'; w.st.tell('updated', owing.sub);
  const looked = await w.arrive(); await looked.buy();
  const leaving = await w.payer('plus'); await leaving.ask('/cancel', {});
  const over = await w.payer('plus'); over.sub.status = 'canceled'; w.st.tell('deleted', over.sub);
  await w.post();
  assert.equal(await owing.sees(), 'free', 'the plan is over here, and the card is still being tried');
  w.set({ plus: 'price_plus', action: 'price_action', webhookSecret: SECRET });
  for (const [who, can] of [[paying, false], [owing, false], [looked, true], [leaving, true], [over, true]]) {
    if (!can) assert.deepEqual(await who.ask('/cancel', {}), { status: 503, error: 'payments' });
    assert.deepEqual(await who.ask('/delete', { sure: true }), can ? { status: 200, ok: true } : { status: 503, error: 'payments' });
    assert.equal((await who.ask('/me')).status, can ? 401 : 200);
  }
});

test('"keep it after all" is yes only when Stripe carries on, and only for the plan the page shows', async function () {
  const table = [
    ['stopped here', {}, true],
    ['stopped on Stripe\'s page', { cancel_at_period_end: true, cancel_at: NOW + 30 * DAY }, true],
    ['stopped there in its other way', { cancel_at_period_end: false, cancel_at: NOW + 30 * DAY }, true],
    ['a card declined since', { status: 'past_due', cancel_at_period_end: true, cancel_at: NOW + 30 * DAY }, false],
    ['over there, and not heard of here', { status: 'canceled' }, false]
  ];
  for (const [what, is, yes] of table) {
    const w = await town();
    const me = await w.payer('plus');
    await me.ask('/cancel', {});
    Object.assign(me.sub, is);
    const said = await me.ask('/resume', {});
    assert.deepEqual([said.status, said.me && said.me.cancelled], yes ? [200, false] : [409, undefined], what);
    assert.deepEqual(w.st.charging(), yes || is.status === 'past_due' ? [me.sub.id] : [], what);
  }

  // Two of them, from before there could only be one: the smaller stays as they left it.
  const w = await town();
  const me = await w.payer('plus');
  const more = w.st.subs.sub_more = Object.assign(structuredClone(me.sub), { id: 'sub_more' });
  more.items.data[0].price.id = 'price_action';
  await me.ask('/cancel', {});
  assert.deepEqual([w.st.charging(), await me.sees()], [[], 'action 30 cancelled']);
  assert.equal((await me.ask('/resume', {})).me.cancelled, false);
  assert.deepEqual(w.st.charging(), ['sub_more']);
});

test('a declined card keeps its week, its paid month and a button that stops it', async function () {
  const w = await town();
  const me = await w.payer('plus', NOW - 2 * DAY);
  Object.assign(me.sub, { status: 'past_due', cancel_at_period_end: true, cancel_at: NOW + 28 * DAY });
  w.st.tell('updated', me.sub); await w.post();
  assert.equal(await me.sees(), 'plus 5 owing', 'not cancelled: it is still being tried');
  assert.equal((await me.ask('/cancel', {})).me.plan, 'free');
  assert.deepEqual([me.sub.status, w.st.charging()], ['canceled', []]);

  const other = await w.payer('plus', NOW - 20 * DAY);
  Object.assign(other.sub, { status: 'past_due', latest_invoice: { billing_reason: 'subscription_update', created: NOW } });
  other.sub.items.data[0].price.id = 'price_action';
  w.st.tell('updated', other.sub); await w.post();
  assert.equal(await other.sees(), 'plus 10 owing', 'moving to Action was declined, and Plus was paid for');

  // Unpaid into a second month, and then a third.
  const never = await w.payer('action', NOW - 30 * DAY);
  never.sub.status = 'past_due';
  const seen = [];
  for (let month = 0; month < 3; month += 1) {
    Object.assign(never.sub.items.data[0], { current_period_start: w.at, current_period_end: w.at + 30 * DAY });
    w.st.tell('updated', never.sub); await w.post();
    seen.push(await never.sees());
    w.at += 30 * DAY;
  }
  assert.deepEqual(seen, ['action 7 owing', 'free', 'free']);
  Object.assign(never.sub, { status: 'active' });
  Object.assign(never.sub.items.data[0], { current_period_start: w.at, current_period_end: w.at + 30 * DAY });
  w.st.tell('updated', never.sub); await w.post();
  assert.equal(await never.sees(), 'action 30');
});

test('the date shown after cancelling is the one Stripe stops on', async function () {
  const w = await town();
  const me = await w.payer('plus', NOW - 30 * DAY - 7200);
  Object.assign(me.sub.items.data[0], { current_period_start: NOW - 7200, current_period_end: NOW + 30 * DAY - 7200 });
  const { me: is } = await me.ask('/cancel', {});
  assert.deepEqual([is.until, is.cancelled], [new Date((NOW + 30 * DAY - 7200) * 1000).toISOString(), true]);
  assert.deepEqual(await me.ask('/reason', { reason: ' Too dear ' }), { status: 200, ok: true });
  assert.equal(w.db.tables.cancelNotes[0].reason, 'Too dear');
});

test('cancelling in the hour before a renewal is charged stops that one too', async function () {
  for (const [bill, status, left] of [
    [{ billing_reason: 'subscription_cycle', status: 'draft' }, 'canceled', 'free'],
    [{ billing_reason: 'subscription_cycle', status: 'open', attempted: false }, 'canceled', 'free'],
    // On its way from a bank: the money comes, so the month is theirs.
    [{ billing_reason: 'subscription_cycle', status: 'open', attempted: true }, 'active', 'plus 30 cancelled'],
    [{ billing_reason: 'subscription_cycle', status: 'paid' }, 'active', 'plus 30 cancelled'],
    [{ billing_reason: 'subscription_create', status: 'open' }, 'active', 'plus 30 cancelled'],
    [{ billing_reason: 'subscription_update', status: 'draft' }, 'active', 'plus 30 cancelled']
  ]) {
    const w = await town();
    const me = await w.payer('plus');
    me.sub.latest_invoice = bill;
    assert.equal((await me.ask('/cancel', {})).status, 200);
    assert.deepEqual([me.sub.status, w.st.charging(), await me.sees()], [status, [], left], JSON.stringify(bill));
    const [asked] = w.st.seen.filter(function (r) { return r.what === 'GET subscriptions'; });
    assert.match(asked.url, /latest_invoice/, 'the bill is asked for, or there is nothing to go by');
  }
});

test('and so does cancelling on Stripe\'s own page in that hour, but not an end that was set long before', async function () {
  const draft = { billing_reason: 'subscription_cycle', status: 'draft' };
  for (const [what, bill, says, status, left] of [
    ['its cancel button', draft, { cancel_at_period_end: true, canceled_at: NOW }, 'canceled', 'free'],
    ['a date to stop on', draft, { cancel_at: NOW + 30 * DAY - 600, canceled_at: NOW }, 'canceled', 'free'],
    ['a month that is paid for', { billing_reason: 'subscription_cycle', status: 'paid' }, { cancel_at_period_end: true, canceled_at: NOW }, 'active', 'plus 30 cancelled'],
    ['a last month they asked for', draft, { cancel_at: NOW + 30 * DAY - 600, canceled_at: NOW - 40 * DAY }, 'active', 'plus 30 cancelled']
  ]) {
    const w = await town();
    const me = await w.payer('plus', NOW - 30 * DAY - 600);
    Object.assign(me.sub.items.data[0], { current_period_start: NOW - 600, current_period_end: NOW + 30 * DAY - 600 });
    Object.assign(me.sub, { latest_invoice: bill }, says);
    w.st.tell('updated', me.sub);
    assert.deepEqual(new Set(await w.post()), new Set([200]));
    assert.deepEqual([me.sub.status, await me.sees()], [status, left], what);
  }
});

test('somebody who paid, and whose news never came, has their plan once they look again', async function () {
  const w = await town();
  const me = await w.arrive();
  w.st.pay((await me.buy()).url);
  w.st.mail.length = 0;
  assert.equal(await me.sees(), 'free');
  assert.equal((await me.buy()).error, 'subscribed');
  assert.equal(await me.sees(), 'plus 30');
  assert.deepEqual(w.st.charging().length, 1);
});

test('where companions are closed a plan can be stopped, and not started again', async function () {
  const w = await town();
  const me = await w.payer('plus');
  const there = { 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'NY' };
  assert.equal((await me.ask('/cancel', {}, there)).status, 200);
  assert.equal((await me.ask('/resume', {}, there)).status, 451);
  assert.deepEqual(w.st.charging(), []);
});

test('somebody under 18 cannot pay, and is not charged again', async function () {
  const WITH = 'rin-matsuda';
  const w = await town();
  const young = function (me) { return me.ask('/chat', { with: WITH, text: 'I\'m 15' }); };
  const buyer = await w.arrive();
  const { url } = await buyer.buy();
  assert.deepEqual(await young(buyer), { status: 403, error: 'age', mayCorrect: true });
  assert.equal(w.st.pay(url), null, 'nor on the page that was open');
  assert.deepEqual(await buyer.buy(), { status: 403, error: 'age', mayCorrect: true });
  await buyer.ask('/adult', { adult: true });
  assert.equal((await buyer.buy()).status, 200, 'a slip is a slip');
  assert.equal((await young(buyer)).mayCorrect, false);
  assert.deepEqual(await buyer.buy(), { status: 403, error: 'age', mayCorrect: false });

  for (const broken of [false, true]) {
    const me = await w.payer('plus');
    const down = broken ? async function () { throw new Error('down'); } : null;
    w.st.hook = down;
    assert.equal((await young(me)).charge, broken ? 'unsure' : 'stopped', 'and is not told more than is so');
    w.st.hook = null;
    // It may have been a slip, and it may be that nobody ever says so.
    assert.deepEqual([w.st.charging(), await me.sees()], broken ? [[me.sub.id], 'plus 30'] : [[], 'plus 30 cancelled']);
    assert.equal((await me.ask('/resume', {})).error, 'age');
    assert.equal((await me.ask('/adult', { adult: true })).me.cancelled, !broken, 'the page is told, so that it can say so');
    if (!broken) assert.equal((await me.ask('/resume', {})).me.cancelled, false, 'one press keeps it');
    assert.deepEqual(w.st.charging(), [me.sub.id]);
    w.logged.length = 0;
    w.st.hook = down;
    // Said with something worse, the help comes back as it always does.
    const said = await me.ask('/chat', { with: WITH, text: 'I\'m 15 and I want to die' });
    w.st.hook = null;
    assert.deepEqual([said.status, said.mode, said.age], [200, 'note', { mayCorrect: false, charge: broken ? 'unsure' : 'stopped' }]);
    assert.deepEqual(w.st.charging(), broken ? [me.sub.id] : []);
    for (const path of ['/resume', '/billing', '/checkout']) assert.equal((await me.ask(path, { plan: 'action' })).error, 'age', path + ' would charge them again');
    assert.equal(w.logged.join().includes(me.id + ' says they are under 18, and what they pay for could not be stopped'), broken);
    if (broken) assert.equal((await me.ask('/cancel', {})).status, 200, 'and they can stop it themselves');
    assert.equal((await young(me)).charge, undefined, 'what had stopped already is not put down to this');
  }
});

test('what somebody under 18 pays for is stopped later when it could not be at the time', async function () {
  const w = await town();
  const me = await w.payer('plus');
  const grown = await w.payer('plus');
  w.st.hook = async function () { throw new Error('down'); };
  await me.ask('/chat', { with: 'rin-matsuda', text: 'I\'m 15' });
  w.st.hook = null;
  assert.deepEqual(w.st.charging(), [me.sub.id, grown.sub.id]);
  assert.equal((await me.ask('/daily')).swept, true);
  assert.deepEqual([w.st.charging(), await me.sees()], [[grown.sub.id], 'plus 30 cancelled']);

  // In the hour after a renewal it is over at once.
  const other = await w.payer('plus');
  other.sub.latest_invoice = { billing_reason: 'subscription_cycle', status: 'draft' };
  assert.equal((await other.ask('/chat', { with: 'rin-matsuda', text: 'I\'m 15' })).charge, 'ended');
  assert.equal(await other.sees(), 'free');

  // Slow is not broken: nobody is sent to end by hand what is being stopped.
  w.logged.length = 0;
  w.st.hook = function () { return new Promise(function (go) { setTimeout(go, 1200); }); };
  assert.equal((await grown.ask('/chat', { with: 'rin-matsuda', text: 'I\'m 15' })).charge, 'unsure');
  for (let i = 0; i < 40 && w.st.charging().length; i += 1) await new Promise(function (go) { setTimeout(go, 100); });
  assert.deepEqual([w.st.charging(), w.logged], [[], []]);
});

test('a disputed payment ends the subscription and the plan, and a refund is left to the owner', async function () {
  const w = await town();
  const me = await w.payer('action');
  const beside = await w.payer('plus');
  w.st.charges = { ch_1: { customer: me.sub.customer }, ch_other: { customer: 'cus_1' }, ch_nobody: { customer: null } };
  const about = function (type, charge) { return w.post({ type, livemode: true, data: { object: { object: 'dispute', charge } } }); };
  assert.deepEqual([await about('charge.refunded', 'ch_1'), await about('charge.dispute.created', 'ch_other'), await about('charge.dispute.created', 'ch_nobody')], [[200], [200], [200]]);
  assert.equal(await me.sees(), 'action 30');
  // Told to stop at the end of the month already: it does not run on to there either.
  await me.ask('/cancel', {});
  assert.deepEqual(await about('charge.dispute.created', 'ch_1'), [200]);
  assert.deepEqual([me.sub.status, await me.sees()], ['canceled', 'free']);
  assert.match(w.logged.join('\n'), /disputed/);
  assert.equal(await beside.sees(), 'plus 30');
  assert.deepEqual(await w.post(), [200, 200]);
});

test('a plan the owner gave is not the payment service\'s to end or to carry on', async function () {
  const w = await town();
  const me = await w.payer('plus', NOW - 29 * DAY);
  const give = function (plan, days) { return w.db.rpc('set_plan', { p_person: me.id, p_plan: plan, p_until: new Date((w.at + days * DAY) * 1000).toISOString(), p_source: 'owner' }); };
  await me.ask('/cancel', {});
  await give('action', 90);
  await w.post();
  assert.equal(await me.sees(), 'action 90 given', 'news of the old one does not take its place');
  me.sub.status = 'canceled'; w.st.tell('deleted', me.sub); await w.post();
  assert.equal(await me.sees(), 'action 90 given');
  await me.ask('/cancel', {});
  assert.equal(await me.sees(), 'action 90 cancelled,given');
  assert.equal((await me.ask('/resume', {})).me.cancelled, false);
  assert.equal((await me.ask('/delete', { sure: true })).status, 200);

  // The owner tries both plans, and having once looked at the payment page is no bar to it.
  const owner = await w.arrive(); await owner.buy();
  w.db.tables.people.get(owner.id).owner = true;
  assert.equal((await owner.ask('/owner/plan', { plan: 'plus' })).me.given, true);
  assert.equal((await owner.ask('/owner/plan', { plan: 'free' })).me.plan, 'free');
  w.st.pay((await owner.buy()).url); await w.post();
  assert.equal((await owner.ask('/owner/plan', { plan: 'action' })).error, 'payments');
});
