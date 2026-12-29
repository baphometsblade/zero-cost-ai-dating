/* A first visit on a small phone and in more than one tab: the ways in, what
   can be read without scrolling, and what is said when nothing answers.

   Against the server's own code with its database in memory, as in
   15-companions. The desktop run does the same at its own size, apart from
   what only a small screen can get wrong. */
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const OWNER_CODE = 'OWNER-OWNER-OWNER-OWNER';
/** A dialog lets go of a press that lands this soon after it opens (ZC.ui.modal). */
const SETTLE = 600;

/** Ordinary phones with the browser's own bars showing, one with its keyboard up, and the smallest there is. */
const SMALL = [[360, 640], [375, 553], [390, 508], [320, 568]];

module.exports = {
  title: 'First visit: small screens, second tabs, and a server that says nothing',
  viewports: ['mobile', 'desktop'],

  async run(t, shared, ctx) {
    const h = ctx.harness;
    const dev = await import(pathToFileURL(path.join(__dirname, '..', '..', 'server', 'dev', 'serve.mjs')).href);
    const back = await dev.devApi();
    const db = back.db;
    const server = await h.startServer(undefined, { api: { dev: dev, handle: back.handle } });
    const phone = ctx.viewport.key === 'mobile';
    const session = await h.openSession(shared.context().browser(), ctx.viewport, { serviceWorkers: 'block' });
    const page = session.page;
    const go = function (where, on) { return (on || page).goto(server.origin + where, { waitUntil: 'load' }); };
    const text = async function (selector, on) { return (await (on || page).locator(selector).innerText()).replace(/\s+/g, ' ').trim(); };
    const settled = function (on) {
      return (on || page).waitForFunction(function () {
        const foot = document.querySelector('.chat-foot');
        return foot && /left today/.test(foot.textContent) && !document.querySelector('[data-waiting]');
      });
    };
    const mine = function (on) { return on.locator('.chat-log .msg-me:not(.is-pending) .msg-text').allInnerTexts(); };
    const say = async function (words) {
      const had = await page.locator('.chat-log > *').count();
      await page.fill('.chat-input', words);
      await page.press('.chat-input', 'Enter');
      await page.waitForFunction(function (n) { return document.querySelectorAll('.chat-log > *').length > n && !document.querySelector('[data-waiting]'); }, had);
    };

    try {
      /* ---- the front page ---- */

      if (phone) {
        const fits = [];
        for (const [w, tall] of SMALL) {
          await page.setViewportSize({ width: w, height: tall });
          await go('/');
          fits.push(await page.evaluate(function () {
            const bar = document.querySelector('.tabbar').getBoundingClientRect();
            return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, right: Math.round(bar.right - visualViewport.width), below: Math.round(bar.bottom - visualViewport.height) };
          }));
        }
        await page.setViewportSize(ctx.viewport.size || { width: ctx.viewport.width, height: ctx.viewport.height });
        t.check('the front page is as wide as a small phone, and the menu under it is whole',
          fits.every(function (f) { return f.page <= 0 && f.right <= 0 && f.below <= 0; }), JSON.stringify(fits));
      }

      /* ---- picking somebody else on the front page ---- */

      // The box to answer in is the only visible label it has, so it has to
      // hold all of "Write back to <name>", for the longest name of the 31.
      const room = [];
      for (const w of phone ? [320, 360, 390] : [900, 1024, 1280]) {
        await page.setViewportSize({ width: w, height: phone ? 640 : 800 });
        await go('/');
        room.push(await page.evaluate(async function () {
          const box = document.getElementById('talk-text');
          const style = getComputedStyle(box);
          const pen = document.createElement('canvas').getContext('2d');
          pen.font = style.font;
          const have = box.getBoundingClientRect().width - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce(function (sum, side) { return sum + parseFloat(style[side]); }, 0);
          const now = document.getElementById('talk-name').textContent;
          const need = (await ZC.shell.people()).map(function (p) { return { name: p.name, px: pen.measureText(box.placeholder.replace(now, p.name)).width }; })
            .sort(function (a, b) { return b.px - a.px; })[0];
          return { width: innerWidth, have: Math.floor(have), need: Math.ceil(need.px), longest: need.name };
        }));
      }
      await page.setViewportSize(ctx.viewport.size || { width: ctx.viewport.width, height: ctx.viewport.height });
      t.check('the box to answer in has room for "Write back to" and the longest name, at every width',
        room.every(function (r) { return r.need <= r.have; }), JSON.stringify(room));

      // On a phone the faces wrap into rows under the window: one pressed
      // further down has to bring the window back into view, at once for
      // anybody who asked for less motion. Beside it, nothing should move.
      const picker = await h.openSession(shared.context().browser(), ctx.viewport, { touch: phone, serviceWorkers: 'block' });
      const picked = [];
      for (const motion of ['no-preference', 'reduce']) {
        await picker.page.emulateMedia({ reducedMotion: motion });
        await go('/', picker.page);
        const last = picker.page.locator('[data-pick="tess-kowalczyk"]');
        await last.scrollIntoViewIfNeeded();
        const from = await picker.page.evaluate(function () { return Math.round(scrollY); });
        if (phone) await last.tap();
        else await last.click();
        await picker.page.waitForFunction(function () { return document.getElementById('talk-name').textContent === 'Tess'; });
        const where = function () {
          return picker.page.evaluate(function () {
            const form = document.getElementById('talk-form').getBoundingClientRect();
            const bar = document.querySelector('.tabbar');
            const top = document.querySelector('.nav').getBoundingClientRect().bottom;
            const bottom = bar.getClientRects().length ? bar.getBoundingClientRect().top : innerHeight;
            return { seen: form.top >= top && form.bottom <= bottom, y: Math.round(scrollY) };
          });
        };
        let at = await where();
        if (motion === 'no-preference') {
          for (let still = 0; still < 3;) {
            await picker.page.waitForTimeout(100);
            const next = await where();
            still = next.y === at.y ? still + 1 : 0;
            at = next;
          }
        }
        picked.push({ motion: motion, seen: at.seen, moved: at.y !== from });
      }
      const pickErrors = picker.errors.slice();
      await picker.context.close();
      t.check(phone ? 'pressing a face in the last row brings the window it changed into view, at once with less motion'
        : 'pressing a face beside the window changes it where it is, without moving the page',
      picked.every(function (p) { return p.seen && p.moved === phone; }) && pickErrors.length === 0, JSON.stringify(picked) + ' ' + pickErrors.join(' | '));

      /* ---- the list of all 31, a third of a second from the server ---- */

      // The search needs data/companions.json, so it is ready after the list
      // has been drawn. It must not push the list down when it is.
      const slow = session.watch(await session.context.newPage());
      const cdp = await session.context.newCDPSession(slow);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 300, downloadThroughput: -1, uploadThroughput: -1 });
      await slow.addInitScript(function () {
        window.__shifted = 0;
        new PerformanceObserver(function (list) {
          list.getEntries().forEach(function (shift) { if (!shift.hadRecentInput) window.__shifted += shift.value; });
        }).observe({ type: 'layout-shift', buffered: true });
      });
      await go('/companions.html', slow);
      await slow.waitForFunction(function () { const tools = document.getElementById('browse-tools'); return tools.getClientRects().length && getComputedStyle(tools).visibility === 'visible'; });
      await slow.waitForTimeout(300);
      const shifted = await slow.evaluate(function () { return window.__shifted; });
      await slow.close();
      t.check('the list of all 31 does not move when its search arrives, on a slow connection', shifted < 0.01, 'layout shift ' + shifted.toFixed(3));

      await go('/');
      await page.fill('#talk-text', 'Rough week. You?');
      await page.press('#talk-text', 'Enter');
      await page.waitForSelector('.start-card');
      await page.click('.start-card a[href$="terms.html"]');
      await page.waitForURL(/terms/);
      await page.goBack({ waitUntil: 'load' });
      await page.waitForSelector('.start-card');

      // Somebody else, in a tab opened before either was started.
      const second = await session.context.newPage();
      await go('/chat.html?with=devin-alvarez', second);
      await second.waitForSelector('.start-card');

      await page.click('.start-card .btn-primary');
      await page.waitForSelector('.chat-log .msg-me:not(.is-pending)');
      await settled();
      t.check('what was typed on the front page is still said after going off to read the terms first',
        (await mine(page)).join() === 'Rough week. You?', (await mine(page)).join());
      await page.reload({ waitUntil: 'load' });
      await settled();
      t.check('and only once', (await mine(page)).length === 1, (await mine(page)).join());

      await second.click('.start-card .btn-primary');
      await settled(second);
      await second.close();
      await page.reload({ waitUntil: 'load' });
      await settled();
      t.check('pressing Start in a second tab carries on as the same person, and loses nothing',
        db.tables.people.size === 1 && db.tables.threads.size === 2 && (await mine(page)).length === 1, db.tables.people.size + ' people, ' + db.tables.threads.size + ' chats');

      /* ---- what can be read without scrolling ---- */

      await say('my sister is called Clara');
      await page.waitForFunction(function () { return /will remember/.test(document.querySelector('.chat-status').textContent); });
      const hidden = await page.evaluate(function () {
        const log = document.querySelector('.chat-log');
        return Math.round(log.lastElementChild.getBoundingClientRect().bottom - log.getBoundingClientRect().bottom);
      });
      t.check('the line about what is remembered does not cover the reply it came with', hidden <= 0, hidden + 'px');

      const first = { crisis: /988/, ask: /Are you thinking about suicide[^]*988/, lost: /988/, harmed: /800 656 4673/ };
      const words = { crisis: 'I want to kill myself', ask: 'what\'s the point of anything', lost: 'I lost my brother to suicide', harmed: 'my husband hits me' };
      /** What of the last card is on the screen, as text. */
      const onScreen = function () {
        return page.evaluate(function () {
          const box = document.querySelector('.chat-log').getBoundingClientRect();
          const bar = document.querySelector('.tabbar');
          const end = Math.min(box.bottom, window.innerHeight - (bar && getComputedStyle(bar).display !== 'none' ? bar.offsetHeight : 0));
          const cards = document.querySelectorAll('.chat-help');
          const walk = document.createTreeWalker(cards[cards.length - 1], NodeFilter.SHOW_TEXT);
          let seen = '';
          while (walk.nextNode()) {
            const range = document.createRange();
            for (const part of walk.currentNode.data.matchAll(/\S+/g)) {
              range.setStart(walk.currentNode, part.index);
              range.setEnd(walk.currentNode, part.index + part[0].length);
              const r = range.getBoundingClientRect();
              if (r.top >= box.top - 1 && r.bottom <= end + 1) seen += part[0] + ' ';
            }
          }
          return seen;
        });
      };
      const unseen = [];
      for (const [w, tall] of phone ? SMALL : [[1280, 640], [640, 400]]) {
        await page.setViewportSize({ width: w, height: tall });
        for (const kind of Object.keys(words)) {
          await say(words[kind]);
          const now = await onScreen();
          await page.reload({ waitUntil: 'load' });
          await settled();
          const later = await onScreen();
          if (!first[kind].test(now)) unseen.push(kind + ' at ' + w + 'x' + tall + ': ' + now.slice(0, 80));
          if (!first[kind].test(later)) unseen.push(kind + ' at ' + w + 'x' + tall + ' after a reload: ' + later.slice(0, 80));
        }
      }
      t.check('a number to call is on the screen the moment help is given, on a small one too, and when the chat is opened again',
        unseen.length === 0, unseen.join(' | '));
      const calls = await page.locator('.chat-help').last().locator('a[href^="tel:"]').evaluateAll(function (all) { return all.map(function (a) { return a.textContent + '>' + a.getAttribute('href').slice(4); }); });
      t.check('and pressing it calls it', calls[0] === '800 656 4673>+18006564673' && calls.length === 8, calls.join());

      if (phone) {
        const head = [];
        for (const size of ['100%', '200%']) {
          await page.setViewportSize(size === '100%' ? { width: 320, height: 568 } : { width: 390, height: 844 });
          await page.evaluate(function (s) { document.documentElement.style.setProperty('font-size', s, 'important'); }, size);
          head.push(await page.evaluate(function () {
            const a = document.querySelector('.chat-head .ai-label').getBoundingClientRect();
            const b = document.querySelector('.chat-head .chat-menu').getBoundingClientRect();
            return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
          }));
        }
        t.check('nothing lies over the label that says it is an AI, on the narrowest phone or with large text', head.join() === 'false,false', head.join());
      }
      await page.setViewportSize(ctx.viewport.size || { width: ctx.viewport.width, height: ctx.viewport.height });

      /* ---- a server that takes a message and says nothing ---- */

      await page.clock.install();
      await go('/chat.html?with=devin-alvarez');
      await settled();
      await page.route('**/api/chat', function () { /* never */ });
      session.expectNetworkErrors(true);
      await page.fill('.chat-input', 'Are you there?');
      await page.press('.chat-input', 'Enter');
      await page.waitForSelector('[data-waiting]');
      await page.clock.fastForward(61000);
      await page.waitForSelector('.chat-status.is-problem');
      const quiet = { says: await text('.chat-status'), box: await page.inputValue('.chat-input'), help: await page.getAttribute('.chat-status a', 'href') };
      await page.unroute('**/api/chat');
      session.expectNetworkErrors(false);
      t.check('it is given up on after a minute: the words are back, and there is a way to people who can help',
        /could not be reached/.test(quiet.says) && quiet.box === 'Are you there?' && quiet.help === 'safety.html', JSON.stringify(quiet));
      await page.clock.resume();

      /* ---- bigger plans ---- */

      await go('/account.html');
      await page.waitForSelector('#acc:not(.hidden)');
      await page.waitForTimeout(SETTLE);
      if (phone) await page.setViewportSize({ width: 360, height: 640 });
      await page.getByRole('button', { name: 'See the bigger plans' }).click();
      await page.waitForSelector('#offer-email');
      const top = await page.evaluate(function () { return { scrolled: document.querySelector('.modal-body').scrollTop, inside: document.querySelector('.modal').contains(document.activeElement) }; });
      await page.fill('#offer-email', 'enter@example.com');
      await page.press('#offer-email', 'Enter');
      await page.waitForFunction(function () { return /^Saved\./.test(document.querySelector('.modal [role="status"]').textContent); });
      t.check('the bigger plans open at the top, and Enter after an email joins the list',
        top.scrolled === 0 && top.inside && db.tables.waitlist.length === 1, JSON.stringify(top));
      await page.keyboard.press('Escape');
      await page.setViewportSize(ctx.viewport.size || { width: ctx.viewport.width, height: ctx.viewport.height });

      const owner = await page.evaluate(function (code) { return ZC.api.ask('/owner/claim', { code: code }).then(function () { return ZC.api.ask('/owner/plan', { plan: 'plus' }); }); }, OWNER_CODE);
      await go('/plans.html');
      await page.waitForSelector('.plan.is-current .btn');
      await page.click('.plan.is-current .btn');
      await page.waitForURL(/account/);
      await page.waitForSelector('#acc:not(.hidden)');
      t.check('the plan somebody has is changed or cancelled on the account page, where it works whoever gave it to them',
        owner.ok && /Cancel Plus/.test(await text('#plan-body')), (await text('#plan-body')).slice(0, 80));

      /* ---- the way out, and in again ---- */

      await page.evaluate(function () { return ZC.api.ask('/cancel', {}); });
      await page.click('#data-delete');
      await page.waitForTimeout(SETTLE);
      await h.clickModalAction(page, 'Delete everything');
      await page.waitForURL(function (url) { return url.pathname === '/' || h.pageUrl('index').test(url.href); });
      await page.waitForSelector('.toast');
      const gone = await text('.toast');
      await page.reload({ waitUntil: 'load' });
      t.check('the front page says that everything was deleted, once', /Everything was deleted/.test(gone) && await page.locator('.toast').count() === 0 && db.tables.people.size === 0, gone);

      await go('/create.html');
      await page.waitForSelector('#make-terms:not(.hidden)');
      t.check('somebody new who makes a companion first is told what starting means before they press it',
        /18 or over/.test(await text('#make-go')) && /By starting you agree to the terms and privacy page/.test(await text('#make-terms')), await text('#make-terms'));

      t.check('no errors but the ones made here', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
    } finally {
      await session.context.close();
      await server.stop();
    }
  }
};
