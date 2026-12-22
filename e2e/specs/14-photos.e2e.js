/* Companion photos and the plans they come with, in a browser, against the
   real server code.

   server/photos.mjs and server/payments.mjs run here in Node and answer the
   page's /api requests, so a page and a server that stopped agreeing would
   fail this. What stands in is what costs money or needs an account: the image
   model answers with one small picture, Stripe is a function that says the
   purchase went through, and the ledger and the store are kept in memory.

   Nothing here is on the live pages until there is a server to ask, and that
   is the first check: with none, the plans page offers no companion plan. */
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

/** A 3x4 picture. What it shows does not matter, only that it is one. */
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAAECAIAAADETxJQAAAADklEQVR4nGOYEhkJQQxwFgA97Ab9/1BBHQAAAABJRU5ErkJggg==', 'base64');

const STRIPE = {
  key: 'rk_live_stand_in', webhookSecret: 'whsec_stand_in', plus: 'price_plus', action: 'price_action', live: 'yes'
};
const PRICES = { price_plus: 999, price_action: 1999 };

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
    const photos = createPhotos({
      whoIs: whoIs, shop: payments, secret: 'a test secret',
      ledger: {
        usedToday: async function () { return spent.length; },
        spend: async function (q) {
          if (spent.length >= q.personCap) return { ok: false, why: 'person' };
          spent.push(q);
          return { ok: true, left: q.personCap - spent.length, entryId: spent.length };
        },
        refund: async function () { spent.pop(); }
      },
      store: {
        ready: true,
        has: async function (key) { return kept.has(key); },
        get: async function (key) { return kept.get(key) || null; },
        put: async function (key, bytes, type) { kept.set(key, { bytes: bytes, type: type }); }
      },
      maker: { ready: true, make: async function (ask) { made.push(ask); return { bytes: PICTURE, type: 'image/png' }; } },
      portraits: { list: async function () { return ['maya-okonkwo']; }, get: async function () { return PICTURE; } }
    });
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

    /* ---- asking in words ---- */

    const heard = await page.evaluate(function () {
      const says = function (message) {
        const answer = window.ZC.photos.wants(message, ['cafe/0', 'park/0']);
        return answer && (answer.scene || 'refused');
      };
      return {
        hiking: says('Send me a photo of you hiking!'),
        accent: says('can I see a pic of you at a CAFÉ?'),
        doing: says('share a picture of you surfing at the beach'),
        body: says('send a full body pic'),
        any: says('could you send me a selfie'),
        unseen: says('send me another photo'),
        chat: says('I went hiking today'),
        theirs: says('I want to send you a photo of my dog'),
        compliment: says('I got that photo, it is lovely'),
        explicit: says('send me nudes and a photo in lingerie')
      };
    });
    t.check('a typed request finds its scene, and talk about photos does not',
      heard.hiking === 'hike' && heard.accent === 'cafe' && heard.doing === 'surf' && heard.body === 'street' &&
        heard.any === 'home' && heard.unseen === 'home' && heard.chat === null && heard.theirs === null &&
        heard.compliment === null, JSON.stringify(heard));
    t.check('an explicit one is turned down without asking the server',
      heard.explicit === 'refused' && api.made.length === 3, heard.explicit);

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
  }
};
