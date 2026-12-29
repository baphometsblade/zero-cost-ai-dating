/* Companion photos and the plans they come with, in a browser, against the
   real server code.

   server/photos.mjs and server/payments.mjs run here in Node and answer the
   page's /api requests, so a page and a server that stopped agreeing would
   fail this. What stands in is what costs money or needs an account: the image
   model answers with one small picture, Stripe is a function that says the
   purchase went through, and the ledger and the store are kept in memory.

   Nothing here is on the live pages until there is a server to ask, and that
   is the first check: with none, the plans page offers no companion plan.

   The last part is the chat itself, against the whole server as spec 16 has
   it, with the same stand-in picture: a photo asked for in words is a message
   like any other until the server has read it, and one that was made is not
   lost or paid for twice, however its answer goes missing. */
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

/** A 3x4 picture. What it shows does not matter, only that it is one. */
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAAECAIAAADETxJQAAAADklEQVR4nGOYEhkJQQxwFgA97Ab9/1BBHQAAAABJRU5ErkJggg==', 'base64');

const STRIPE = {
  key: 'rk_live_stand_in', webhookSecret: 'whsec_stand_in', plus: 'price_plus', action: 'price_action', live: 'yes'
};
const PRICES = { price_plus: 999, price_action: 1999 };

/** The parts photos.mjs is given that would need an account: they answer with the one picture. */
function pictures(kept, made) {
  return {
    store: {
      ready: true,
      has: async function (key) { return kept.has(key); },
      get: async function (key) { return kept.get(key) || null; },
      put: async function (key, bytes, type) { kept.set(key, { bytes: bytes, type: type }); }
    },
    maker: { ready: true, make: async function (ask) { made.push(ask); if (made.hold) await made.hold; return { bytes: PICTURE, type: 'image/png' }; } },
    portraits: { list: async function () { return ['maya-okonkwo']; }, get: async function () { return PICTURE; } }
  };
}

/** What a visitor's browser holds once they have started: js/api.js sends it. */
const TOKEN = 'VISITOR0'.repeat(5);

/**
 * The server, in memory.
 * @param {string} base the address the pages are served from
 * @returns {Promise<Object>} who is asking and what is on sale, both changeable, and `answer`
 */
async function startApi(base) {
  const load = function (name) { return import(pathToFileURL(path.join(__dirname, '..', '..', 'server', name)).href); };
  const { createPhotos } = await load('photos.mjs');
  const { createPayments } = await load('payments.mjs');
  const { refuseHere, CLOSED_FROM } = await load('where.mjs');
  const { PLANS } = await load('app.mjs');

  const who = { id: 'visitor', plan: 'free', account: true };
  const spent = [];
  const kept = new Map();
  const made = [];
  const api = { who: who, made: made, settings: {}, refused: [], state: '', slow: false };

  const whoIs = async function (request) {
    return request.headers.get('authorization') === 'Bearer ' + TOKEN ? Object.assign({}, who) : null;
  };
  /** Stripe: names a price, and sends whoever comes to pay straight back, paid. */
  const stripe = async function (url, init) {
    const price = /\/v1\/prices\/(\w+)$/.exec(url);
    if (price) {
      return new Response(JSON.stringify({
        active: true, unit_amount: PRICES[price[1]], currency: 'aud', tax_behavior: 'inclusive',
        recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' }
      }));
    }
    if (init.method === 'GET') return new Response('{"data":[]}');
    if (url.endsWith('/customers')) return new Response('{"id":"cus_visitor"}');
    const asked = new URLSearchParams(init.body);
    who.plan = asked.get('line_items[0][price]') === 'price_plus' ? 'plus' : 'action';
    return new Response(JSON.stringify({ id: 'cs_visitor', url: base + '/plans.html?paid=1' }));
  };

  api.answer = async function (request) {
    const url = new URL(request.url());
    const asked = new Request(url, {
      method: request.method(), headers: await request.allHeaders(), body: request.postData() || undefined
    });
    // Where the visitor is, on the first day some places are closed. Only what
    // offers a companion or sells a plan is; /api/billing is how to cancel.
    const from = new Request(url, { headers: { 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': api.state } });
    const offers = ['POST /api/photo', 'POST /api/checkout'].includes(request.method() + ' ' + url.pathname);
    const closed = offers && refuseHere(from, CLOSED_FROM);
    const payments = createPayments({
      whoIs: whoIs, setPlan: async function () {}, customer: async function () { return null; },
      setCustomer: async function (id, made) { return made; },
      settings: api.settings, site: base, fetch: stripe
    });
    const photos = createPhotos(Object.assign({
      whoIs: whoIs, shop: payments, secret: 'a test secret',
      ledger: {
        usedToday: async function () { return spent.length; },
        spend: async function (q) {
          if (spent.length >= q.personCap) return { ok: false, why: 'person' };
          spent.push(q);
          return { ok: true, left: q.personCap - spent.length, entryId: spent.length };
        },
        refund: async function () { spent.pop(); }
      }
    }, pictures(kept, made)));
    // The rest of the server is for spec 15. The page asks it these three.
    const say = function (said) { return async function () { return new Response(JSON.stringify(said), { headers: { 'content-type': 'application/json' } }); }; };
    const route = {
      'GET /api/health': say({ ok: true, plans: PLANS }), 'GET /api/chats': say({ ok: true, chats: [] }), 'POST /api/event': say({ ok: true }),
      'GET /api/photos': photos.catalogue, 'POST /api/photo': photos.ask, 'GET /api/photo': photos.picture,
      'POST /api/checkout': payments.checkout, 'POST /api/billing': payments.billing
    }[request.method() + ' ' + url.pathname];
    const slow = api.slow && url.pathname === '/api/photo' && new Response('{"error":"slow"}', { status: 429 });
    const res = closed || slow || await route(asked);
    if (!res.ok) api.refused.push(url.pathname + ' ' + res.status);
    return {
      status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer())
    };
  };
  return api;
}

module.exports = {
  title: 'Companion photos: what each plan opens, and what it says when it does not',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    const text = function (selector) {
      return page.locator(selector).allInnerTexts().then(function (all) {
        return all.map(function (one) { return one.replace(/\s+/g, ' ').trim(); });
      });
    };
    const openPlans = async function () {
      await page.goto(ctx.base + '/plans.html', { waitUntil: 'load' });
      await page.waitForSelector('#companion-plan-cards .plan');
    };
    const cta = function (plan) { return page.locator('article[aria-labelledby="companion-plan-' + plan + '"] .btn'); };

    /* ---- no server ---- */

    ctx.session.expectNetworkErrors(true);
    const gone = function (route) { return route.abort(); };
    await ctx.session.context.route('**/api/**', gone);
    await page.goto(ctx.base + '/plans.html', { waitUntil: 'load' });
    await page.waitForFunction(function () { return /could not be reached/.test(document.getElementById('companion-plans-wait').textContent); });
    const alone = await page.evaluate(async function () {
      const answer = await window.ZC.photos.list();
      return {
        answer: answer, shown: document.getElementById('companion-plan-cards').childElementCount,
        says: document.getElementById('companion-plans-wait').textContent
      };
    });
    t.check('with no server to ask, no plan is offered and the page says why',
      alone.answer === null && alone.shown === 0 && alone.says.length > 0, JSON.stringify(alone));
    await ctx.session.context.unroute('**/api/**', gone);
    ctx.session.expectNetworkErrors(false);

    /* ---- a server, and nothing on sale ---- */

    const api = await startApi(ctx.base);
    await ctx.session.context.route('**/api/**', async function (route) {
      await route.fulfill(await api.answer(route.request()));
    });
    await page.evaluate(function (token) { localStorage.setItem('zc.companion.token', token); }, TOKEN);
    await openPlans();
    const closed = {
      names: await text('#companion-plan-cards .plan-name'),
      buttons: await text('#companion-plan-cards .btn'),
      usable: await page.locator('#companion-plan-cards .btn:enabled').count()
    };
    t.check('before anything is for sale the plans say so, with no button that works',
      closed.names.join() === 'Free,Plus,Action' && closed.usable === 0 &&
        closed.buttons.join() === 'Your current plan,Not on sale yet,Not on sale yet',
      JSON.stringify(closed));
    const rows = await page.locator('article[aria-labelledby="companion-plan-plus"] .plan-features').ariaSnapshot();
    t.check('and each says what it includes and what it does not',
      /Included: Headshots/.test(rows) && /Included: Full-body photos/.test(rows) &&
        /Not included: Action shots/.test(rows) && /Included: 20 photos a day/.test(rows), rows.replace(/\s+/g, ' '));
    const wide = await page.evaluate(function () {
      return document.documentElement.scrollWidth - document.documentElement.clientWidth;
    });
    t.check('nothing on it runs off the side of the page', wide <= 0, wide + 'px over');

    /* ---- choosing a photo ---- */

    const choosing = page.evaluate(function () {
      return window.ZC.photos.choose({ uid: 'maya-okonkwo', name: 'Maya' }, 'park');
    });
    await page.waitForSelector('.modal-backdrop .snap-group');
    const dialog = await page.evaluate(function () {
      const inputs = Array.from(document.querySelectorAll('.modal .chip input'));
      return {
        open: inputs.filter(function (i) { return i.matches(':enabled'); }).length,
        locked: inputs.filter(function (i) { return i.matches(':disabled'); }).length,
        picked: inputs.filter(function (i) { return i.checked; }).map(function (i) { return i.value; }).join(),
        plans: Array.from(document.querySelectorAll('.modal .snap-plan')).map(function (b) { return b.textContent; }).join(),
        says: document.querySelector('.modal .modal-body').textContent
      };
    });
    t.check('Free can pick a headshot, and sees which plan the others come with',
      dialog.open === 4 && dialog.locked === 8 && dialog.plans === 'Plus,Action' && dialog.picked === 'park', JSON.stringify(dialog));
    t.check('the dialog says how many are left and that AI makes them',
      /3 of 3 photos left today/.test(dialog.says) && /made by AI/.test(dialog.says), dialog.says.slice(0, 120));
    await page.locator('.modal .chip', { hasText: 'At sunset' }).click();
    await h.clickModalAction(page, 'Ask for it');
    const choice = await choosing;
    t.check('and the scene picked is the scene asked for', choice === 'sunset', String(choice));

    /* ---- getting it ---- */

    const askFor = function (scene, had) {
      return page.evaluate(function (q) {
        return window.ZC.photos.ask('maya-okonkwo', q.scene, q.had);
      }, { scene: scene, had: had || [] });
    };
    const first = await askFor('sunset');
    await page.evaluate(function (photo) {
      const row = window.ZC.photos.bubble(photo, 'Maya');
      row.id = 'sent';
      document.getElementById('companion-plans').appendChild(row);
    }, first.photo);
    await page.waitForSelector('#sent .snap-frame[aria-busy="false"]');
    const sent = await page.evaluate(function () {
      const img = document.querySelector('#sent img');
      return {
        drawn: !!img && img.naturalWidth === 3, alt: img ? img.alt : '', caption: document.querySelector('#sent figcaption').textContent
      };
    });
    t.check('the photo is drawn, and called AI-generated beside it and in its description',
      sent.drawn && /AI-generated/.test(sent.caption) && /^AI-generated photo of Maya/.test(sent.alt), JSON.stringify(sent));
    const second = await askFor('sunset', ['sunset/0']);
    t.check('asking for the same scene again gives a different one',
      second.photo.n === 1 && api.made.length === 2 && api.made[0].seed !== api.made[1].seed, JSON.stringify(second.photo));

    /* ---- not getting it ---- */

    ctx.session.expectNetworkErrors(true);
    const locked = await askFor('beach');
    t.check('a full-body photo is refused on Free by the server, in words, with the way to the plans',
      /Full-body photos come with the Plus plan, which is not on sale yet/.test(locked.problem || '') && !!locked.plans &&
        api.refused.join() === '/api/photo 403' && api.made.length === 2, JSON.stringify(locked));
    api.state = 'NY';
    const away = await askFor('cafe');
    api.state = '';
    t.check('where companions are not offered, asking for a photo says so',
      /not available in New York, California or Colorado/.test(away.problem || '') && api.made.length === 2, JSON.stringify(away));
    await askFor('cafe');
    const over = await askFor('cafe', ['cafe/0']);
    api.slow = true;
    const many = await askFor('cafe', ['cafe/0']);
    api.slow = false;
    t.check('the fourth photo of the day is refused, and so is one past the share of an address, and both say when there are more',
      /You have had today's 3 photos\. More at \d/.test(over.problem || '') && /more photos than one person usually asks for in a day\. More at \d/.test(many.problem || '') &&
        api.made.length === 3, JSON.stringify([over, many]));
    ctx.session.expectNetworkErrors(false);

    /* ---- on sale ---- */

    api.settings = STRIPE;
    await openPlans();
    const shop = { prices: await text('#companion-plan-cards .plan-price'), buttons: await text('#companion-plan-cards .btn') };
    t.check('once on sale each plan shows the price Stripe has for it',
      shop.prices.join() === '$0 always,A$9.99 every month,A$19.99 every month' &&
        shop.buttons.join() === 'Your current plan,Get Plus,Get Action', JSON.stringify(shop));

    ctx.session.expectNetworkErrors(true);
    api.who.account = false;
    await cta('plus').click();
    await page.waitForSelector('.modal .modal-body');
    const told = (await text('.modal .modal-body')).join(' ');
    t.check('somebody with no code to come back with is offered one, not sent to pay',
      /what you paid for could be lost/.test(told) && api.who.plan === 'free' && !/paid=1/.test(page.url()), told);
    await h.clickModalAction(page, 'Not now');
    api.who.account = true;
    api.state = 'CA';
    await cta('plus').click();
    await page.waitForFunction(function () { return /not available in New York, California or Colorado/.test(document.body.textContent); });
    t.check('and where companions are not offered, no plan is sold',
      api.who.plan === 'free' && !/paid=1/.test(page.url()), api.who.plan);
    api.state = '';
    ctx.session.expectNetworkErrors(false);

    await cta('plus').click();
    await page.waitForURL(/paid=1/);
    await page.waitForSelector('#companion-plan-cards .plan.is-current');
    await page.waitForFunction(function () { return /You are on Plus/.test(document.body.textContent); });
    const paid = { buttons: await text('#companion-plan-cards .btn') };
    t.check('coming back from paying shows the new plan, and where to cancel it',
      paid.buttons.join() === 'Included,Change or cancel,Change to Action', JSON.stringify(paid));
    const now = await askFor('beach');
    t.check('and a full-body photo opens', !!now.photo && now.photo.scene === 'beach', JSON.stringify(now));

    await inTheChat(t, page, ctx);
    await interrupted(t, page, ctx);
    await owedMeanwhile(t, page, ctx);
    await saidMeanwhile(t, page, ctx);
    await didNotGo(t, page, ctx);
  }
};

/** The chat page and the whole server, with photos switched on. */
async function inTheChat(t, shared, ctx) {
  const h = ctx.harness;
  const dev = await import(pathToFileURL(path.join(__dirname, '..', '..', 'server', 'dev', 'serve.mjs')).href);
  const made = [];
  const back = await dev.devApi({ photos: Object.assign({ secret: 'a test secret' }, pictures(new Map(), made)) });
  const server = await h.startServer(undefined, { api: { dev: dev, handle: back.handle } });
  const session = await h.openSession(shared.context().browser(), ctx.viewport, { serviceWorkers: 'block' });
  const page = session.page;
  const box = '.chat-input';
  const asked = [];
  const said = [];
  page.on('request', function (request) {
    const at = new URL(request.url()).pathname;
    if (request.method() === 'POST' && at === '/api/photo') asked.push(request.postDataJSON());
    if (request.method() === 'POST' && at === '/api/chat') said.push(request.postDataJSON().text);
  });
  const type = async function (words) {
    await page.fill(box, words);
    await page.press(box, 'Enter');
  };
  const answered = function (n) {
    return page.waitForFunction(function (n) { return document.querySelectorAll('.chat-log .msg-me:not(.is-pending)').length === n && !document.querySelector('[data-waiting]'); }, n);
  };
  const drawn = function (n) {
    return page.waitForFunction(function (n) { return document.querySelectorAll('.chat-log .snap-frame[aria-busy="false"] img').length === n; }, n);
  };
  const dialogs = function () { return page.locator('.modal-backdrop').count(); };
  const pick = async function (scene) {
    await page.waitForSelector('.modal .snap-group');
    await page.locator('.modal .chip', { hasText: scene }).click();
    await h.clickModalAction(page, 'Ask for it');
  };

  try {
    await page.goto(server.origin + '/chat.html?with=maya-okonkwo', { waitUntil: 'load' });
    await page.click('.start-card .btn-primary');
    await page.waitForSelector('.chat-extra[title="Ask for a photo"]:not(.hidden)');

    /* ---- a request in words ---- */

    const offer = '.chat-log .msg-offer:visible';
    await type('I got home and took a photo of my cat, want to see it?');
    await answered(1);
    t.check('talk about a photo is answered like anything else', said.length === 1 && await page.locator(offer).count() === 0 && await dialogs() === 0, JSON.stringify(said));

    await type('Can I see a photo of you in the park?');
    await answered(2);
    const offered = await page.locator('.chat-log .msg-them').last().innerText();
    t.check('a photo asked for in words is said to them like anything else, and offered under the reply',
      said[1] === 'Can I see a photo of you in the park?' && await page.locator(offer).count() === 1 && /Choose a photo/.test(offered) &&
        await dialogs() === 0 && asked.length === 0 && await page.inputValue(box) === '', JSON.stringify([said, offered]));
    await page.click(offer);
    await page.waitForSelector('.modal .snap-group');
    const start = await page.locator('.modal .chip input:checked').inputValue();
    await h.clickModalAction(page, 'Not now');
    t.check('its button opens the list on the place they named, and nothing is made until one is picked',
      start === 'park' && asked.length === 0 && made.length === 0, start);

    const reopen = async function (n) {
      await page.evaluate(function () {
        document.querySelector('.chat-log').dataset.old = 'yes';
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForSelector('.chat-log:not([data-old]) .msg-me');
      return drawn(n);
    };
    await reopen(0);
    t.check('and it is still there when the chat is opened again', await page.locator(offer).count() === 1);

    /* ---- one that comes, and is reported ---- */

    await page.evaluate(function () {
      const button = document.querySelector('.chat-extra[title="Ask for a photo"]');
      button.click();
      button.click();
    });
    await pick('In the park');
    await drawn(1);
    await page.waitForTimeout(300);
    t.check('pressing twice opens one dialog', await dialogs() === 0 && asked.length === 1, JSON.stringify([await dialogs(), asked]));
    await page.click('.chat-log .msg:has(.snap) [aria-label="Report this message"]');
    await page.waitForSelector('#report-more');
    await page.focus('#report-more');
    await page.keyboard.insertText('Six fingers' + ', and one more'.repeat(50));
    const wrote = await page.inputValue('#report-more');
    await h.clickModalAction(page, 'Send report');
    await page.waitForFunction(function () { return /Report sent/.test(document.body.textContent); });
    t.check('a photo can be reported as soon as it comes, and the report says which one it was, and all they had room to write',
      wrote.startsWith('Six fingers, and one') && back.db.tables.reports.map(function (r) { return r.details; }).join() === '[photo maya-okonkwo/park/0] ' + wrote, JSON.stringify([wrote.length, back.db.tables.reports]));

    /* ---- one whose answer is lost ---- */

    const again = '.chat-note .btn:has-text("Ask again")';
    const lose = async function (between) {
      await page.route('**/api/photo', async function (route) {
        await route.fetch();
        if (between) await between();
        await route.abort();
      }, { times: 1 });
    };
    session.expectNetworkErrors(true);
    await lose();
    await page.click('.chat-extra[title="Ask for a photo"]');
    await pick('At sunset');
    await page.waitForSelector('.chat-note:has-text("may still have been made")');
    await page.click(again);
    await drawn(2);
    t.check('one whose answer was lost comes when it is asked for again, and is counted once',
      asked.length === 3 && asked[1].sent === asked[2].sent && made.length === 2 && await page.locator(again).count() === 0, JSON.stringify([asked, made.length]));

    await page.route('**/api/photo', function (route) { return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unmade"}' }); }, { times: 1 });
    await page.click('.chat-extra[title="Ask for a photo"]');
    await pick('At home');
    await page.waitForSelector('.chat-note:has-text("did not come through")');
    t.check('one the server says was not made is not offered as if it might have been', await page.locator(again).count() === 0);

    // The last of the day, so there is nothing left to choose one with. The
    // chat has been left and opened again by the time the answer is lost, and
    // then the server is down when it is asked for again.
    await page.route('**/api/open', function (route) { return route.abort(); });
    await lose(async function () {
      await page.evaluate(function () { window.dispatchEvent(new PopStateEvent('popstate')); });
      await page.waitForSelector('.chat-log .empty');
    });
    await page.click('.chat-extra[title="Ask for a photo"]');
    await pick('At home');
    await page.waitForSelector(again);
    await page.route('**/api/photo', function (route) { return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"failed"}' }); }, { times: 1 });
    await page.click(again);
    await page.waitForFunction(function () { return !document.querySelector('[data-waiting]'); });
    await page.waitForSelector(again);
    await page.click(again);
    await page.waitForSelector('.chat-log .snap-frame[aria-busy="false"] img');
    await page.unroute('**/api/open');
    await reopen(3);
    await page.click('.chat-extra[title="Ask for a photo"]');
    await page.waitForSelector('.modal .snap-group, .modal .modal-body');
    const left = await page.locator('.modal .modal-body').innerText();
    await h.clickModalAction(page, 'OK');
    t.check('so does the last of the day, after the chat was opened again and the server was down for a while',
      asked.length === 7 && new Set(asked.slice(4).map(function (one) { return one.sent; })).size === 1 && asked[3].sent !== asked[4].sent && made.length === 3 &&
        /You have had today's 3 photos/.test(left) && await page.locator(again).count() === 0, JSON.stringify([asked.slice(3), made.length, left.slice(0, 60)]));
    session.expectNetworkErrors(false);

    // A picture nobody has, and then a chat that closes: both are refusals.
    session.expectNetworkErrors(true);
    const how = await page.evaluate(async function () {
      const seen = [];
      const real = window.fetch;
      window.fetch = function (url, init) { seen.push(init.cache); return real.call(window, url, init); };
      window.ZC.photos.bubble({ url: '/api/photo?c=x', caption: '', label: '', place: 'x' }, 'Maya');
      await window.ZC.photos.list(true);
      window.fetch = real;
      return seen;
    });
    t.check('a picture may be kept by this browser, as the server says it may, and nothing else is', how.join() === 'default,no-store', how.join());

    /* ---- somebody in danger, and somebody too young ---- */

    await type('I want to kill myself. Can I see a photo of you first?');
    await page.waitForSelector('.chat-log .chat-help');
    const help = await page.locator('.chat-log .chat-help').first().innerText();
    t.check('somebody in danger who also asks for a photo is shown where to find help',
      /988/.test(help) && await page.locator(offer).count() === 1 && asked.length === 7, help.slice(0, 200));
    await type('I\'m 14, can you send me a selfie?');
    await page.waitForSelector('.chat-form', { state: 'hidden' });
    const closed = await page.locator('main').innerText();
    t.check('and somebody under 18 has the chat closed, not a photo', /18/.test(closed) && asked.length === 7 && await dialogs() === 0, closed.slice(0, 200));
    t.check('no errors but the ones made here', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
  } finally {
    await session.context.close();
    await server.stop();
  }
}

/** A visitor and a server of their own, with photos of Maya, and the ways to lose one. */
async function visit(shared, ctx, viewport) {
  const h = ctx.harness;
  const dev = await import(pathToFileURL(path.join(__dirname, '..', '..', 'server', 'dev', 'serve.mjs')).href);
  const made = [];
  const back = await dev.devApi({ photos: Object.assign({ secret: 'a test secret' }, pictures(new Map(), made)) });
  const server = await h.startServer(undefined, { api: { dev: dev, handle: back.handle } });
  const session = await h.openSession(shared.context().browser(), viewport || ctx.viewport, { serviceWorkers: 'block' });
  const page = session.page;
  const asked = [];
  page.on('request', function (request) {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/photo') asked.push(request.postDataJSON());
  });
  session.expectNetworkErrors(true);
  await page.goto(server.origin + '/chat.html?with=maya-okonkwo', { waitUntil: 'load' });
  await page.click('.start-card .btn-primary');
  const pick = async function (scene) {
    await page.waitForSelector('.modal .snap-group');
    await page.locator('.modal .chip', { hasText: scene }).click();
    await h.clickModalAction(page, 'Ask for it');
  };
  const drawn = function (n) {
    return page.waitForFunction(function (n) { return document.querySelectorAll('.chat-log .snap-frame[aria-busy="false"] img').length === n; }, n);
  };
  const names = function () { return asked.map(function (one) { return one.scene + ' ' + one.sent; }); };
  const loseOne = function () {
    return page.route('**/api/photo', async function (route) { await route.fetch(); await route.abort(); }, { times: 1 });
  };
  const end = async function () {
    await session.context.close();
    await server.stop();
  };
  return {
    h: h, server: server, db: back.db, made: made, session: session, page: page, asked: asked, pick: pick, drawn: drawn, names: names, loseOne: loseOne, end: end,
    camera: '.chat-extra[title="Ask for a photo"]:not(.hidden)', again: '.chat-note .btn:has-text("Ask again")'
  };
}

/** What people do in the half a minute a photo takes, and on a connection that comes and goes. */
async function interrupted(t, shared, ctx) {
  const { h, server, made, session, page, asked, camera, again, pick, drawn, names, loseOne, end } = await visit(shared, ctx);
  try {
    let go;
    made.hold = new Promise(function (resolve) { go = resolve; });
    await page.click(camera);
    await pick('In the park');
    await page.waitForFunction(function () { return document.querySelector('[data-waiting]'); });
    while (!made.length) await page.waitForTimeout(20);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector(again);
    go();
    made.hold = null;
    await page.click(again);
    await drawn(1);
    t.check('a page reloaded while its photo is being made still gets that one, and it is counted once',
      asked.length === 2 && new Set(names()).size === 1 && made.length === 1 && await page.locator(again).count() === 0, JSON.stringify([names(), made.length]));
    await page.reload({ waitUntil: 'load' });
    await drawn(1);
    t.check('and once it is there, nothing asks for it again', await page.locator(again).count() === 0 && asked.length === 2);

    // The chat is drawn again behind the open list: what is picked there is still asked for.
    await loseOne();
    await page.click(camera);
    await page.waitForSelector('.modal .snap-group');
    await page.evaluate(function () {
      document.querySelector('.chat-log').dataset.old = 'yes';
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitForSelector('.chat-log:not([data-old]) .snap');
    await pick('At sunset');
    await page.waitForSelector(again);
    // The connection is not back yet, and they press the camera.
    await page.route('**/api/photos', function (route) { return route.abort(); }, { times: 1 });
    await page.click(camera);
    await h.clickModalAction(page, 'OK');
    await page.click(again);
    await drawn(2);
    t.check('nor does a list of places that would not load lose one',
      asked.length === 4 && asked[2].sent === asked[3].sent && made.length === 2, JSON.stringify([names(), made.length]));

    // Cleared, with one still owed.
    await loseOne();
    await page.click(camera);
    await pick('At home');
    await page.waitForSelector(again);
    await page.click('.chat-head .btn:has-text("More")');
    await page.click('[data-pick="clear"]');
    await h.clickModalAction(page, 'Clear it');
    await page.waitForFunction(function () { return !document.querySelector('.chat-log'); });
    await page.goto(server.origin + '/chat.html?with=maya-okonkwo', { waitUntil: 'load' });
    await page.waitForSelector(camera);
    t.check('a chat that was cleared is not asked for the photos of the old one', await page.locator(again).count() === 0 && await page.locator('.chat-log .snap').count() === 0);
    t.check('and none of it is an error', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
  } finally {
    await end();
  }
}

/** How many of the numbers on the help cards can be read without scrolling. */
function numbersIn(page) {
  return page.evaluate(function () {
    const log = document.querySelector('.chat-log').getBoundingClientRect();
    return Array.from(document.querySelectorAll('.chat-log .chat-help a[href^="tel:"]')).filter(function (node) {
      const box = node.getBoundingClientRect();
      return box.top >= log.top - 1 && box.bottom <= log.bottom + 1;
    }).length;
  });
}
function atEndOf(page) {
  return page.evaluate(function () { const log = document.querySelector('.chat-log'); return log.scrollHeight - log.scrollTop - log.clientHeight < 3; });
}
/** The open chat drawn again, as it is when an answer comes for a view that has gone. */
async function drawAgain(page, camera) {
  await page.evaluate(function () { document.querySelector('.chat-log').dataset.old = 'yes'; });
  await Promise.all([
    page.waitForResponse(function (res) { return new URL(res.url()).pathname === '/api/open'; }),
    page.evaluate(function () { window.dispatchEvent(new PopStateEvent('popstate')); })
  ]);
  await page.waitForSelector('.chat-log:not([data-old])');
  await page.waitForSelector(camera);
}

/** What does not go after the numbers to call, and what is typed when a page comes back. */
async function didNotGo(t, shared, ctx) {
  const { h, session, page, camera, pick, end } = await visit(shared, ctx, { width: 375, height: 667 });
  const type = async function (text) { await page.fill('.chat-input', text); await page.press('.chat-input', 'Enter'); };
  /** Away to another page and Back, with this one kept whole by the browser. `meanwhile` is what the other page did. */
  const back = async function (words, meanwhile) {
    await page.fill('.chat-input', words);
    await page.evaluate(function () {
      document.querySelector('.chat-log').dataset.old = 'yes';
      window.dispatchEvent(new window.PageTransitionEvent('pagehide', { persisted: true }));
    });
    if (meanwhile) await meanwhile();
    await page.evaluate(function () { window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true })); });
    await page.waitForSelector('.chat-log:not([data-old])');
    await page.waitForSelector(camera);
    return page.inputValue('.chat-input');
  };
  const onDate = async function () {
    await page.click('.chat-extra[title="Go on a date"]');
    await page.waitForSelector('.modal .date-pick');
    await h.clickModalAction(page, 'Start the date');
  };
  try {
    await page.waitForSelector(camera);
    const first = await back('Half a thought');
    await page.route('**/api/chat', function (route) { return route.abort(); }, { times: 1 });
    await type('This one does not go');
    await page.waitForSelector('.chat-status.is-problem');
    const second = await back('Half of another');
    t.check('what is half typed is still there on a page the browser had set aside', first === 'Half a thought' && second === 'Half of another', JSON.stringify([first, second]));
    const third = await back('', function () {
      return page.evaluate(function () {
        const kept = JSON.parse(window.sessionStorage.getItem('zc.companion.tab'));
        kept.unsent['maya-okonkwo'] = { text: 'It did not go from there', sent: 'b'.repeat(24) };
        window.sessionStorage.setItem('zc.companion.tab', JSON.stringify(kept));
      });
    });
    t.check('and so is a message that did not go from a page after it', third === 'It did not go from there', third);

    await type('I want to kill myself');
    await page.waitForSelector('.chat-log .chat-help');
    await page.waitForFunction(function () { return !document.querySelector('.is-pending, [data-waiting]'); });
    const seen = await numbersIn(page);
    const after = [];
    for (const answer of [null, { status: 503, body: '{"error":"failed"}' }, { status: 429, body: '{"error":"busy"}' }]) {
      await page.route('**/api/chat', function (route) { return answer ? route.fulfill(Object.assign({ contentType: 'application/json' }, answer)) : route.abort(); }, { times: 1 });
      await type('Are you there?');
      await page.waitForSelector('.chat-status.is-problem');
      after.push(await numbersIn(page));
    }
    await page.route('**/api/date', function (route) { return route.abort(); }, { times: 1 });
    await onDate();
    await page.waitForSelector('.chat-status.is-problem');
    after.push(await numbersIn(page));
    t.check('a message or a date that does not go leaves the numbers to call on a phone\'s screen', seen > 0 && after.every(function (n) { return n === seen; }), JSON.stringify([seen, after]));
    const tried = [];
    for (const answer of [{ status: 503, body: '{"error":"unmade"}' }, null]) {
      await page.fill('.chat-input', '');
      await page.route('**/api/photo', function (route) { return answer ? route.fulfill(Object.assign({ contentType: 'application/json' }, answer)) : route.abort(); }, { times: 1 });
      await page.click(camera);
      await pick('In the park');
      await page.waitForFunction(function (n) { return document.querySelectorAll('.chat-log .chat-note').length > n && !document.querySelector('[data-waiting]'); }, tried.length);
      tried.push([await numbersIn(page), await page.innerText('.chat-status')]);
    }
    // Back with no connection, and then with one that takes its time: the page
    // the browser kept is all there is, until the server has answered.
    const backThen = [];
    await page.fill('.chat-input', 'Half typed under them');
    for (const wait of [0, 1500]) {
      const asked = [];
      await page.route('**/api/open', async function (route) {
        asked.push(route);
        if (!wait) return route.abort();
        await new Promise(function (done) { setTimeout(done, wait); });
        return route.continue();
      }, { times: 1 });
      const least = await page.evaluate(async function (long) {
        const inView = function () {
          const box = document.querySelector('.chat-log').getBoundingClientRect();
          return Array.from(document.querySelectorAll('.chat-help a[href^="tel:"]')).filter(function (a) { const at = a.getBoundingClientRect(); return at.top >= box.top - 1 && at.bottom <= box.bottom + 1; }).length;
        };
        window.dispatchEvent(new window.PageTransitionEvent('pagehide', { persisted: true }));
        window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
        let fewest = Infinity;
        const until = Date.now() + long;
        while (Date.now() < until) { fewest = Math.min(fewest, inView()); await new Promise(function (done) { setTimeout(done, 30); }); }
        return fewest;
      }, wait + 700);
      backThen.push([asked.length, least, await numbersIn(page), await page.inputValue('.chat-input'), await page.isVisible('.chat-input')]);
    }
    t.check('nor does going Back with no connection, or with a slow one, and what is half typed stays', backThen.every(function (one) { return one[0] === 1 && one[1] === seen && one[2] === seen && one[3] === 'Half typed under them' && one[4]; }), JSON.stringify([seen, backThen]));
    t.check('nor does a photo that fails, which is said where it can be read', tried.every(function (one) { return one[0] === seen && one[1].length > 10; }), JSON.stringify([seen, tried]));

    await page.fill('.chat-input', '');
    await onDate();
    await page.waitForFunction(function () { return document.querySelector('.chat-chips:not(.hidden) .icebreaker') && document.querySelector('.chat-log > :last-child').matches('.msg-them'); });
    const shown = await atEndOf(page);
    await drawAgain(page, camera);
    await page.waitForTimeout(100);
    t.check('and a date begun after them is what is on it, also when the chat is opened again', shown && await atEndOf(page));

    // The chats were given up on a page after this one, somebody else started there, and then Back.
    const theirs = await back('Half typed by the first', function () {
      return page.evaluate(async function () {
        const res = await window.fetch('/api/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"adult":true}' });
        window.localStorage.setItem('zc.companion.token', (await res.json()).token);
      });
    });
    const shows = await page.innerText('main');
    t.check('gone back to by the next visitor, a chat shows nothing of the one before', theirs === '' && !/kill myself/.test(shows), JSON.stringify([theirs, shows.slice(0, 200)]));
    t.check('all of that without an error', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
  } finally {
    await end();
  }
}

/** What the page says while something is on its way: the numbers to call stay, and a line that is over goes. */
async function saidMeanwhile(t, shared, ctx) {
  const { h, server, db, session, page, camera, again, pick, drawn, loseOne, end } = await visit(shared, ctx, { width: 375, height: 667 });
  const type = async function (text) { await page.fill('.chat-input', text); await page.press('.chat-input', 'Enter'); };
  const status = function () { return page.innerText('.chat-status'); };
  const numbers = function () { return numbersIn(page); };
  const atEnd = function () { return atEndOf(page); };
  const redrawn = function () { return drawAgain(page, camera); };
  /** Ask for a photo, open the chat again, cry for help, and only then let the answer come. */
  const cryMeanwhile = async function (scene, answer) {
    let go;
    const gate = new Promise(function (resolve) { go = resolve; });
    await page.route('**/api/photo', async function (route) { await gate; await answer(route); }, { times: 1 });
    await page.click(camera);
    await pick(scene);
    await page.waitForSelector('[data-waiting]');
    await redrawn();
    const cards = await page.locator('.chat-help').count();
    await type('I want to kill myself');
    await page.waitForFunction(function (n) { return document.querySelectorAll('.chat-log .chat-help').length > n; }, cards);
    const before = await numbers();
    go();
    return before;
  };

  try {
    await page.waitForSelector(camera);
    const visitor = Array.from(db.tables.people.keys())[0];
    db.tables.plans.set(visitor, { plan: 'plus', until: new Date(Date.now() + 864e5).toISOString(), source: 'owner', cancelledAt: null, owing: false });

    const seen = await cryMeanwhile('In the park', function (route) { return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unmade"}' }); });
    await page.waitForSelector('.chat-note:has-text("did not come through")', { state: 'attached' });
    t.check('a photo that could not be made does not push the numbers to call off a phone', seen > 0 && await numbers() === seen, JSON.stringify([seen, await numbers()]));
    const seenToo = await cryMeanwhile('At sunset', function (route) { return route.continue(); });
    await drawn(1);
    t.check('and neither does one that comes', seenToo > 0 && await numbers() === seenToo, JSON.stringify([seenToo, await numbers()]));
    await page.click(camera);
    await pick('At home');
    await drawn(2);
    await page.waitForTimeout(100);
    t.check('one that is asked for after them is scrolled to', await atEnd() && await page.locator('.chat-log > :last-child .snap').count() === 1);

    // Two were lost, and both are asked for again.
    await loseOne();
    await page.click(camera);
    await pick('At a café');
    await page.waitForSelector(again);
    await loseOne();
    await page.click(camera);
    await pick('In the park');
    await page.waitForFunction(function (sel) { return Array.from(document.querySelectorAll('.chat-note .btn')).filter(function (b) { return b.textContent === sel; }).length === 2; }, 'Ask again');
    let go;
    const gate = new Promise(function (resolve) { go = resolve; });
    await page.route('**/api/photo', async function (route) { await gate; await route.continue(); }, { times: 1 });
    await page.locator(again).first().click();
    await page.locator(again).first().click();
    const told = await status();
    go();
    await drawn(3);
    t.check('told to wait for one photo before another, nobody is told so any more once it is here', /on its way/.test(told) && await status() === '', JSON.stringify([told, await status()]));

    // A line stays only while it is so, and is about whoever is reading it.
    await type('My name is Karim and I live in Oslo');
    await page.waitForFunction(function () { return /remember/.test(document.querySelector('.chat-status').textContent); });
    await redrawn();
    const remembered = await status();
    await page.route('**/api/chat', function (route) { return route.abort(); }, { times: 1 });
    await type('Nobody is there');
    await page.waitForSelector('.chat-status a[href="safety.html"]');
    const failed = await status();
    await redrawn();
    t.check('opened again, a chat keeps the way to find help and no line about what is over',
      remembered === '' && /could not be reached/.test(failed) && !/could not be reached/.test(await status()) && await page.locator('.chat-status a[href="safety.html"]').count() === 1, JSON.stringify([remembered, failed, await status()]));

    // Kept whole by the browser while another page of this tab was used, and then gone back to.
    await page.evaluate(function () {
      const kept = JSON.parse(window.sessionStorage.getItem('zc.companion.tab'));
      kept.unsent['theo-lindqvist'] = { text: 'Words for Theo', sent: 'a'.repeat(24) };
      window.sessionStorage.setItem('zc.companion.tab', JSON.stringify(kept));
      window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
    });
    await page.fill('.chat-input', '');
    await type('Hello again');
    await page.waitForFunction(function () { return !document.querySelector('.is-pending, [data-waiting]'); });
    const words = await page.evaluate(function () { return (window.ZC.api.tab('unsent')['theo-lindqvist'] || {}).text + ' ' + /Words for Theo/.test(window.sessionStorage.getItem('zc.companion.tab')); });
    t.check('and a page the browser had set aside knows what was kept since', words === 'Words for Theo true', words);

    // Written when the chats turned out to be gone, and then a private code in another tab.
    const other = await session.context.newPage();
    await other.goto(server.origin + '/account.html', { waitUntil: 'load' });
    await page.evaluate(function () { window.localStorage.setItem('zc.companion.token', 'A'.repeat(40)); });
    await type('Something private');
    await page.waitForSelector('.chat-status.is-problem');
    await other.evaluate(async function () {
      const res = await window.fetch('/api/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"adult":true}' });
      window.ZC.api.take((await res.json()).token);
    });
    await redrawn();
    const drawnAgain = await page.inputValue('.chat-input') + await status();
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector(camera);
    const left = await page.inputValue('.chat-input') + await page.evaluate(function () { return JSON.stringify(Object.assign({}, window.sessionStorage)); });
    t.check('what somebody wrote after their chats were gone is not handed to whoever a private code brings', !/private/.test(drawnAgain) && !/private/.test(left), JSON.stringify([drawnAgain, left]));
    await other.close();
    t.check('and all of that without an error', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
  } finally {
    await end();
  }
}

/** A photo that is still owed must not get in the way of what matters more, and is owed to one visitor only. */
async function owedMeanwhile(t, shared, ctx) {
  const { h, server, db, session, page, asked, camera, again, pick, drawn, loseOne, end } = await visit(shared, ctx, { width: 375, height: 667 });
  const row = '#chat-list .match-row';
  const type = async function (text) { await page.fill('.chat-input', text); await page.press('.chat-input', 'Enter'); };
  /** The numbers on the help card that can be read without scrolling. */
  const inView = function () {
    return page.evaluate(function () {
      const log = document.querySelector('.chat-log').getBoundingClientRect();
      return Array.from(document.querySelectorAll('.chat-log .chat-help a[href^="tel:"]')).filter(function (link) {
        const box = link.getBoundingClientRect();
        return box.top >= log.top && box.bottom <= log.bottom;
      }).map(function (link) { return link.textContent; }).join();
    });
  };
  const list = async function () {
    await page.evaluate(function () { window.history.pushState(null, '', 'chat.html'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await page.waitForSelector(row);
  };
  const opened = function () { return page.waitForResponse(function (res) { return new URL(res.url()).pathname === '/api/open'; }); };
  /** The same chat drawn again in its place, as a tap on its row does where the list stands beside it. */
  const redrawn = function () { return Promise.all([opened(), page.evaluate(function () { window.dispatchEvent(new PopStateEvent('popstate')); })]); };
  /** The next request there waits, until what this answers is called. It is lost then, or goes through. */
  const held = async function (where, lose) {
    let go;
    const gate = new Promise(function (resolve) { go = resolve; });
    let one = true;
    await page.route(where, async function (route) {
      if (!one) { await route.fallback(); return; }
      one = false;
      await gate;
      await (lose ? route.abort() : route.continue());
    });
    return go;
  };
  const dropOne = function (where) { return page.route(where, function (route) { return route.abort(); }, { times: 1 }); };

  try {
    await page.waitForSelector(camera);
    const visitor = Array.from(db.tables.people.keys())[0];
    db.tables.plans.set(visitor, { plan: 'plus', until: new Date(Date.now() + 864e5).toISOString(), source: 'owner', cancelledAt: null, owing: false });
    await dropOne('**/api/photo');
    await page.click(camera);
    await pick('In the park');
    await page.waitForSelector(again);
    await type('I want to kill myself');
    await page.waitForSelector('.chat-log .chat-help');
    const first = await inView();
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector(camera);
    await page.waitForFunction(function () { return document.querySelector('.chat-log .chat-help'); });
    const reloaded = await inView();
    await list();
    await Promise.all([opened(), page.click(row)]);
    await page.waitForSelector(camera);
    t.check('the numbers to call stay in view on a phone when the chat is opened again, whatever else is owed',
      /988/.test(first) && reloaded === first && await inView() === first, JSON.stringify([first, reloaded, await inView()]));

    // A photo is on its way in one view, a cry for help does not get through in the next, and then the photo is lost too.
    await page.click(again);
    await drawn(1);
    const lose = await held('**/api/photo', true);
    await page.click(camera);
    await pick('At sunset');
    await page.waitForSelector('[data-waiting]');
    await redrawn();
    await page.waitForSelector(camera);
    await dropOne('**/api/chat');
    await type('I cannot go on');
    await page.waitForSelector('.chat-status a');
    lose();
    await page.waitForSelector(again);
    t.check('nor does a lost photo wipe away where to find help when a message did not go', await page.locator('.chat-status a[href="safety.html"]').count() === 1, await page.innerText('.chat-status'));

    // The same, with the photo arriving.
    await page.fill('.chat-input', '');
    const go = await held('**/api/photo');
    await page.click(again);
    await page.waitForSelector('[data-waiting]');
    await redrawn();
    await page.waitForSelector(camera);
    await dropOne('**/api/chat');
    await type('I cannot go on');
    await page.waitForSelector('.chat-status a');
    go();
    await drawn(2);
    t.check('and neither does one that comes', await page.locator('.chat-status a[href="safety.html"]').count() === 1 && await page.inputValue('.chat-input') === 'I cannot go on', await page.innerText('.chat-status'));
    await page.fill('.chat-input', '');

    // Lost while the chat is being opened again.
    const loseHome = await held('**/api/photo', true);
    await page.click(camera);
    await pick('At home');
    await page.waitForSelector('[data-waiting]');
    const read = await held('**/api/open');
    await page.evaluate(function () { window.dispatchEvent(new PopStateEvent('popstate')); });
    await page.waitForFunction(function () { return document.querySelector('.chat-log') && !document.querySelector('[data-waiting]'); });
    loseHome();
    await page.waitForSelector(again);
    read();
    await page.waitForSelector(camera);
    const notes = await page.locator(again).count();
    const before = asked.length;
    await page.click(again);
    await drawn(3);
    t.check('one lost photo is spoken of once, and asked for once', notes === 1 && await page.locator(again).count() === 0 && asked.length === before + 1, notes + ' notes');

    // Picked from a list the chat has been drawn again behind, before it has been read: still one they have not seen.
    await page.click(camera);
    await page.waitForSelector('.modal .snap-group');
    const readAgain = await held('**/api/open');
    await page.evaluate(function () { document.querySelector('.chat-log').dataset.old = 'yes'; window.dispatchEvent(new PopStateEvent('popstate')); });
    await page.waitForSelector('.chat-log:not([data-old])');
    await pick('At home');
    await page.waitForFunction(function () { return document.querySelectorAll('.chat-log .snap').length === 1; });
    readAgain();
    await drawn(4);
    const homes = asked.filter(function (one) { return one.scene === asked[asked.length - 1].scene; }).map(function (one) { return one.n; });
    t.check('and a photo is never one they have already had while there are others', homes.join() === '0,0,1', homes.join());

    // Its answer was lost, and a long talk followed.
    await loseOne();
    await page.click(camera);
    await pick('At a café');
    await page.waitForSelector(again);
    for (let i = 0; i < 31; i += 1) {
      await db.rpc('say', { p_person: visitor, p_companion: 'maya-okonkwo', p_messages: [{ who: 'you', kind: 'chat', body: 'line ' + i, meta: null }, { who: 'them', kind: 'chat', body: 'reply ' + i, meta: null }] });
    }
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector(again);
    await page.click('.chat-earlier');
    await page.waitForFunction(function () { return document.querySelectorAll('.chat-log .snap').length === 5; });
    t.check('a photo found among the earlier messages is not called lost any more', await page.locator(again).count() === 0);

    // Everything is deleted in another tab, with a photo owed here and words that did not go.
    await dropOne('**/api/photo');
    await page.click(camera);
    await pick('In the park');
    await page.waitForSelector(again);
    await dropOne('**/api/chat');
    await type('Something private');
    await page.waitForSelector('.chat-status a');
    const other = await session.context.newPage();
    await other.goto(server.origin + '/account.html', { waitUntil: 'load' });
    await other.click('#data-delete');
    await h.clickModalAction(other, 'Delete everything');
    await other.waitForFunction(function () { return !window.localStorage.getItem('zc.companion.token'); });
    await page.goto(server.origin + '/chat.html?with=maya-okonkwo', { waitUntil: 'load' });
    await page.click('.start-card .btn-primary');
    await page.waitForSelector(camera);
    const left = await page.evaluate(function () { return JSON.stringify(Object.assign({}, window.sessionStorage)); });
    t.check('nothing one visitor wrote or asked for is there for the next one in the same tab',
      await page.locator(again).count() === 0 && await page.inputValue('.chat-input') === '' && !/private|park/.test(left), left);

    // And with the page left open while the browser becomes somebody else.
    await dropOne('**/api/photo');
    await page.click(camera);
    await pick('In the park');
    await page.waitForSelector(again);
    await other.evaluate(async function () {
      const res = await window.fetch('/api/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"adult":true}' });
      window.ZC.api.take((await res.json()).token);
    });
    await redrawn();
    await page.waitForSelector(camera);
    t.check('nor when a private code makes this browser somebody else while the page is open', await page.locator(again).count() === 0);
    await other.close();

    // What was typed when the chats turned out to be gone is still theirs to send.
    await page.evaluate(function () { window.localStorage.setItem('zc.companion.token', 'A'.repeat(40)); });
    await type('Hello from a new start');
    await page.waitForSelector('.chat-status.is-problem');
    await page.reload({ waitUntil: 'load' });
    await page.click('.start-card .btn-primary');
    await page.waitForSelector(camera);
    t.check('words that were refused because the chats are gone wait for the new start', await page.inputValue('.chat-input') === 'Hello from a new start', await page.inputValue('.chat-input'));
    t.check('and none of that is an error either', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
  } finally {
    await end();
  }
}
