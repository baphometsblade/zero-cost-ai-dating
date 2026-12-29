/* The account, plans, create and owner pages, on the paths the companions
   spec does not take: what a keyboard and a screen reader are told after a
   press redraws the part they were in, an under-18 stop that may have been a
   slip, a server that answers part of what a page asks, a press made twice,
   the reason the server gave for refusing a field, and pages that hold still
   while they load.

   Against the server's own code with its database in memory, as in
   15-companions, each visitor in a browser context of their own. */
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const OWNER_CODE = 'OWNER-OWNER-OWNER-OWNER';
/** A dialog lets go of a press that lands this soon after it opens (ZC.ui.modal). */
const SETTLE = 600;
/** How long each /api request is held in the layout-shift check, as a phone on a slow connection waits. */
const LATENCY = 300;
/** The most layout shift a page may show while it loads: "good", by web.dev's measure. */
const CLS_GOOD = 0.1;

/** Adds up every layout shift the page makes without a press to cause it. */
function watchShifts() {
  window.__cls = 0;
  window.__shifts = [];
  new PerformanceObserver(function (list) {
    list.getEntries().forEach(function (entry) {
      if (entry.hadRecentInput) return;
      window.__cls += entry.value;
      window.__shifts.push(+entry.value.toFixed(4) + ' ' + (entry.sources || []).map(function (s) {
        const node = s.node && s.node.nodeType === 1 ? s.node.tagName.toLowerCase() + (s.node.id ? '#' + s.node.id : '') : '?';
        return node + ' dy=' + Math.round(s.currentRect.y - s.previousRect.y);
      }).join(','));
    });
  }).observe({ type: 'layout-shift', buffered: true });
}

module.exports = {
  title: 'Account, plans, create and owner pages: focus, slips, partial answers and holding still',
  viewports: ['mobile', 'desktop'],

  async run(t, shared, ctx) {
    const h = ctx.harness;
    const dev = await import(pathToFileURL(path.join(__dirname, '..', '..', 'server', 'dev', 'serve.mjs')).href);
    const back = await dev.devApi();
    const server = await h.startServer(undefined, { api: { dev: dev, handle: back.handle } });
    const base = server.origin;
    const browser = shared.context().browser();
    const sessions = [];
    /** A visitor in a context of their own. The pages here are made to fail on purpose, so failed loads are expected. */
    const open = async function () {
      const session = await h.openSession(browser, ctx.viewport, { serviceWorkers: 'block' });
      session.expectNetworkErrors(true);
      sessions.push(session);
      return session.page;
    };
    const go = function (page, where) { return page.goto(base + where, { waitUntil: 'load' }); };
    const text = async function (page, selector) { return (await page.locator(selector).innerText()).replace(/\s+/g, ' ').trim(); };
    const ask = function (page, where, body) { return page.evaluate(function (q) { return ZC.api.ask(q[0], q[1]); }, [where, body]); };
    const start = async function (page) { await go(page, '/terms.html'); await page.evaluate(function () { return ZC.api.start(); }); };
    const answer = function (page, where, status, body, method) {
      return page.route(where, function (route) {
        if (method && route.request().method() !== method) return route.continue();
        return route.fulfill({ status: status, contentType: 'application/json', body: JSON.stringify(body) });
      });
    };
    /** Whether it came to pass within a few seconds. A page that never gets there fails its check, and the spec carries on. */
    const soon = function (waiting) { return waiting.then(function () { return true; }, function () { return false; }); };
    const focused = function (page) {
      return page.evaluate(function () { const a = document.activeElement; return a ? a.tagName.toLowerCase() + (a.id ? '#' + a.id : '') + ' ' + (a.textContent || '').trim().slice(0, 30) : 'none'; });
    };

    try {
      /* ---- the owner, on a plan the owner page gave ---- */

      const owner = await open();
      await start(owner);
      const claimed = await ask(owner, '/owner/claim', { code: OWNER_CODE });
      const given = await ask(owner, '/owner/plan', { plan: 'plus' });

      // Cancel Plus and Keep Plus after all redraw the plan, and took the
      // button that was pressed with them: from the keyboard on 5e0d862 the
      // focus fell to <body>, and nothing said what had happened.
      await go(owner, '/account.html');
      await owner.getByRole('button', { name: 'Cancel Plus' }).focus();
      await owner.keyboard.press('Enter');
      await owner.getByRole('button', { name: 'Keep Plus after all' }).waitFor();
      await soon(owner.waitForFunction(function () { const s = document.querySelector('#plan-body [role="status"]'); return s && s.textContent; }, null, { timeout: 3000 }));
      const cancelled = { focus: await focused(owner), said: await owner.locator('#plan-body [role="status"]').allInnerTexts() };
      await owner.getByRole('button', { name: 'Keep Plus after all' }).focus();
      await owner.keyboard.press('Enter');
      await owner.getByRole('button', { name: 'Cancel Plus' }).waitFor();
      await soon(owner.waitForFunction(function () { const s = document.querySelector('#plan-body [role="status"]'); return s && s.textContent; }, null, { timeout: 3000 }));
      const kept = { focus: await focused(owner), said: await owner.locator('#plan-body [role="status"]').allInnerTexts() };
      const inPlan = function (where) { return /^h2#plan-title /.test(where); };
      t.check('cancelling or keeping a plan from the keyboard says what happened, where a screen reader hears it, and leaves the focus on the plan',
        claimed.ok && given.ok && inPlan(cancelled.focus) && /Cancelled\./.test(cancelled.said.join()) && inPlan(kept.focus) && /Kept\./.test(kept.said.join()),
        JSON.stringify({ cancelled: cancelled, kept: kept }));

      /* ---- the owner page ---- */

      const reporter = await open();
      await start(reporter);
      await ask(reporter, '/open', { with: 'maya-okonkwo' });
      await ask(reporter, '/chat', { with: 'maya-okonkwo', text: 'hello', sent: 'reportfirst1' });
      for (const reason of ['underage', 'other', 'other']) await ask(reporter, '/report', { with: 'maya-okonkwo', reason: reason, details: 'from the spec' });

      await go(owner, '/owner.html');
      await owner.waitForSelector('#own-days');
      // Arrow keys change a closed <select> as they go, and each change drew
      // the page again: on 5e0d862 the first arrow left the focus on <body>,
      // so the second went nowhere.
      await owner.focus('#own-days');
      await owner.keyboard.press('ArrowDown');
      await owner.waitForFunction(function () { return /last 90 days/.test(document.getElementById('own-lead').textContent); });
      const afterOne = await focused(owner);
      await owner.keyboard.press('ArrowUp');
      await soon(owner.waitForFunction(function () { return /last 30 days/.test(document.getElementById('own-lead').textContent); }, null, { timeout: 3000 }));
      const afterTwo = { focus: await focused(owner), value: await owner.inputValue('#own-days') };
      t.check('the owner page\'s days menu keeps the focus when the arrow keys change it, so the next arrow changes it again',
        /^select#own-days/.test(afterOne) && /^select#own-days/.test(afterTwo.focus) && afterTwo.value === '30', JSON.stringify({ afterOne: afterOne, afterTwo: afterTwo }));

      // A double click closed the report, then said "Something went wrong on
      // our side" for the second request, which found it closed (404).
      const had = await owner.locator('.own-report').count();
      await owner.locator('.own-report').first().getByRole('button', { name: 'Mark as dealt with' }).dblclick();
      await owner.waitForFunction(function (n) { return document.querySelectorAll('.own-report').length === n - 1; }, had);
      await owner.waitForTimeout(400);
      const twice = { left: await owner.locator('.own-report').count(), toasts: await owner.locator('.toast').allInnerTexts() };
      // Closed in another tab, it is as good as dealt with here too.
      const elsewhere = (await ask(owner, '/owner?days=30')).reports[0].id;
      await ask(owner, '/owner/report', { id: elsewhere });
      await owner.locator('.own-report').first().getByRole('button', { name: 'Mark as dealt with' }).click();
      await soon(owner.waitForFunction(function (n) { return document.querySelectorAll('.own-report').length === n - 2; }, had, { timeout: 3000 }));
      await owner.waitForTimeout(400);
      const closedThere = { left: await owner.locator('.own-report').count(), toasts: await owner.locator('.toast').allInnerTexts() };
      t.check('"Mark as dealt with" pressed twice closes the report once and says nothing went wrong, and a report closed elsewhere is taken off without an error',
        had === 3 && twice.left === 2 && twice.toasts.length === 0 && closedThere.left === 1 && closedThere.toasts.length === 0,
        JSON.stringify({ had: had, twice: twice, closedThere: closedThere }));

      /* ---- an under-18 stop that may have been a slip, on the account page ---- */

      await ask(owner, '/cancel', {});
      await ask(owner, '/open', { with: 'maya-okonkwo' });
      const stop = await ask(owner, '/chat', { with: 'maya-okonkwo', text: 'i\'m 15', sent: 'ownerage0001' });
      await go(owner, '/account.html');
      // Never offered when the server says it can no longer be put right.
      await answer(owner, '**/api/resume', 403, { error: 'age', mayCorrect: false });
      await owner.getByRole('button', { name: 'Keep Plus after all' }).click();
      await owner.waitForSelector('.toast');
      const final = { toast: await text(owner, '.toast'), offered: await owner.getByRole('button', { name: /typed that wrong/ }).count() };
      await owner.unroute('**/api/resume');
      // On 5e0d862 "Keep Plus after all" showed a toast and nothing else, and
      // the chat was the only place to say it was a slip.
      const resumes = [];
      owner.on('request', function (req) { if (/\/api\/resume$/.test(req.url())) resumes.push(req.method()); });
      await owner.getByRole('button', { name: 'Keep Plus after all' }).click();
      const slip = await soon(owner.getByRole('button', { name: /typed that wrong/ }).waitFor({ timeout: 5000 }));
      if (slip) await soon(owner.waitForFunction(function () { return /under 18/.test(document.getElementById('plan').textContent); }, null, { timeout: 3000 }));
      const offer = await text(owner, '#plan');
      if (slip) await owner.getByRole('button', { name: /typed that wrong/ }).click();
      const resumed = slip && await soon(owner.getByRole('button', { name: 'Cancel Plus' }).waitFor({ timeout: 5000 }));
      t.check('an under-18 stop that may be put right is offered the chat\'s "I typed that wrong" on the account page, and keeping the plan is then tried again; one that may not is not offered it',
        stop.error === 'age' && stop.mayCorrect === true && /18/.test(final.toast) && final.offered === 0 && slip && /under 18/.test(offer) && resumed && resumes.length === 2,
        JSON.stringify({ final: final, slip: slip, offer: offer.slice(0, 200), resumed: resumed, resumes: resumes }));

      /* ---- and on the create page ---- */

      const young = await open();
      await start(young);
      await ask(young, '/open', { with: 'maya-okonkwo' });
      await ask(young, '/chat', { with: 'maya-okonkwo', text: 'i\'m 15', sent: 'youngage0001' });
      await go(young, '/create.html');
      await young.fill('#make-name', 'Ava');
      await young.check('input[name="vibe"][value="warm"]', { force: true });
      await young.fill('#make-likes', 'Chess, storms');
      await answer(young, '**/api/companions', 403, { error: 'age', mayCorrect: false }, 'POST');
      await young.click('#make-go');
      await young.waitForFunction(function () { return document.getElementById('make-problem').textContent; });
      const notOffered = { says: await text(young, '#make-problem'), offered: await young.getByRole('button', { name: /typed that wrong/ }).count() };
      await young.unroute('**/api/companions');
      await young.click('#make-go');
      const createSlip = await soon(young.getByRole('button', { name: /typed that wrong/ }).waitFor({ timeout: 5000 }));
      const createSays = await text(young, '#make-problem');
      if (createSlip) await young.getByRole('button', { name: /typed that wrong/ }).click();
      const made = createSlip && await soon(young.waitForURL(/with=made-/, { timeout: 5000 }));
      t.check('and on the create page, where the companion is then made as asked; never when it may not be put right',
        /18/.test(notOffered.says) && notOffered.offered === 0 && createSlip && /under 18/.test(createSays) && made,
        JSON.stringify({ notOffered: notOffered, createSlip: createSlip, says: createSays, made: made }));

      /* ---- the create form's reasons ---- */

      const maker = await open();
      await go(maker, '/create.html');
      await maker.click('#make-go');
      const blank = await maker.evaluate(function () {
        const input = document.getElementById('make-name');
        const by = input.getAttribute('aria-describedby');
        return { by: by, says: by ? (document.getElementById(by) || {}).textContent : null, focus: document.activeElement.id };
      });
      await maker.fill('#make-name', 'Ava');
      await maker.check('input[name="vibe"][value="warm"]', { force: true });
      await maker.click('#make-go');
      const next = await maker.evaluate(function () {
        const input = document.getElementById('make-likes');
        const by = input.getAttribute('aria-describedby');
        return { name: document.getElementById('make-name').getAttribute('aria-describedby'), by: by, says: by ? (document.getElementById(by) || {}).textContent : null };
      });
      t.check('a field the form refuses is described by its own error, and stops being once it is put right',
        blank.focus === 'make-name' && /first name/.test(blank.says || '') && next.name === null && /two things/.test(next.says || ''), JSON.stringify({ blank: blank, next: next }));

      // The server's content check refused "Shota" and "Teen Wolf", and the
      // page gave the reason written for a name or a list in the wrong shape.
      // The server is to say which in `why`; the one live before it does not,
      // and then a field in the shape it asks for can only have been refused
      // for what it says.
      const refused = async function (name, likes, field) {
        await maker.fill('#make-name', name);
        await maker.fill('#make-likes', likes);
        await maker.click('#make-go');
        // A page that sends what it should have refused is taken to the chat, and has no reason to read.
        const said = await soon(maker.waitForFunction(function (f) { const line = document.querySelector('[data-field="' + f + '"] .field-error'); return line && line.textContent; }, field, { timeout: 5000 }));
        if (said) return text(maker, '[data-field="' + field + '"] .field-error');
        if (!h.pageUrl('create').test(maker.url())) await go(maker, '/create.html');
        return '';
      };
      const reasons = {};
      for (const [field, why] of [['name', 'content'], ['name', 'format'], ['likes', 'content'], ['likes', 'format']]) {
        await answer(maker, '**/api/companions', 400, { error: 'spec', field: field, why: why }, 'POST');
        reasons[field + ' ' + why] = await refused('Ava', 'Chess, storms', field);
        await maker.unroute('**/api/companions');
      }
      reasons['Shota'] = await refused('Shota', 'Chess, storms', 'name');
      reasons['प्रिया'] = await refused('प्रिया', 'Chess, storms', 'name');
      reasons['Teen Wolf'] = await refused('Ava', 'Chess, Teen Wolf', 'likes');
      const posts = [];
      maker.on('request', function (req) { if (/\/api\/companions$/.test(req.url()) && req.method() === 'POST') posts.push(req.url()); });
      reasons['31 characters'] = await refused('Ava', 'Chess, ' + 'a'.repeat(31), 'likes');
      const label = await text(maker, 'label[for="make-likes"]');
      const unfit = function (said) { return /can't be used here/.test(said) && !/letters|comma/.test(said); };
      t.check('a field the server finds unfit is told it cannot be used, and one in the wrong shape what shape it needs, likes up to 30 characters each, said by the server or not',
        unfit(reasons['name content']) && /first name: letters/.test(reasons['name format']) && unfit(reasons['likes content']) && /30 characters/.test(reasons['likes format']) &&
          unfit(reasons['Shota']) && /first name: letters/.test(reasons['प्रिया']) && unfit(reasons['Teen Wolf']) &&
          /30 characters/.test(reasons['31 characters']) && posts.length === 0 && /30 characters/.test(label),
        JSON.stringify({ reasons: reasons, posts: posts.length, label: label }));

      /* ---- deleting everything, slowly ---- */

      const leaver = await open();
      await start(leaver);
      await go(leaver, '/account.html');
      await leaver.waitForSelector('#acc-data:not(.hidden)');
      let release = null;
      const held = new Promise(function (resolve) { release = resolve; });
      await leaver.route('**/api/delete', async function (route) { await held; await route.continue(); });
      await leaver.click('#data-delete');
      await leaver.waitForTimeout(SETTLE);
      await h.clickModalAction(leaver, 'Delete everything');
      await leaver.waitForSelector('.modal-backdrop', { state: 'detached' });
      const busy = await leaver.evaluate(function () { const b = document.getElementById('data-delete'); return { busy: b.getAttribute('aria-busy'), off: b.disabled, says: b.textContent.trim() }; });
      await leaver.click('#data-delete', { force: true, timeout: 2000 }).catch(function () {});
      await leaver.waitForTimeout(300);
      const asked = await leaver.locator('.modal-backdrop').count();
      release();
      await leaver.waitForURL(function (url) { return url.pathname === '/' || h.pageUrl('index').test(url.href); });
      t.check('"Delete everything" says it is working while it does, and a second press does not ask again',
        busy.busy === 'true' && busy.off && /Deleting/.test(busy.says) && asked === 0, JSON.stringify({ busy: busy, askedAgain: asked }));

      /* ---- the plans, when one of the two answers they are drawn from fails ---- */

      const shopper = await open();
      await answer(shopper, '**/api/health', 503, { error: 'failed' });
      await go(shopper, '/plans.html');
      await shopper.waitForTimeout(800);
      const partial = await shopper.evaluate(function () {
        const cards = Array.from(document.querySelectorAll('#companion-plans:not(.hidden) .plan'));
        const wait = document.getElementById('companion-plans-wait');
        return { bare: cards.filter(function (c) { return !c.querySelector('.plan-feature'); }).length, cards: cards.length, wait: wait.classList.contains('hidden') ? '' : wait.textContent.trim() };
      });
      await shopper.unroute('**/api/health');
      const again = await shopper.getByRole('button', { name: 'Try again' }).count();
      if (again) await shopper.getByRole('button', { name: 'Try again' }).click();
      const filled = again && await soon(shopper.waitForSelector('#companion-plans:not(.hidden) .plan-feature', { timeout: 5000 }));
      const lines = filled ? await text(shopper, '#companion-plan-cards') : '';
      t.check('the plans are not shown without what each includes when the server did not say, and Try again shows them once it does',
        partial.bare === 0 && partial.cards === 0 && /Try again/.test(partial.wait) && filled && /300 messages a day/.test(lines), JSON.stringify({ partial: partial, again: again, lines: lines.slice(0, 120) }));

      const headings = await shopper.evaluate(function () {
        return Array.from(document.querySelectorAll('main h1, main h2, main h3, main h4')).map(function (hd) { return hd.tagName + ' ' + hd.textContent.trim(); });
      });
      t.check('the plan names are headings one level under the page\'s, so none is skipped',
        headings.join('|') === 'H1 Plans|H2 Free|H2 Plus|H2 Action', headings.join(' | '));

      /* ---- wrong private codes ---- */

      const code = (await ask(owner, '/backup', {})).code;
      const guesser = await open();
      await go(guesser, '/account.html');
      await guesser.waitForSelector('#acc-start .start-card');
      await guesser.evaluate(async function () {
        for (let i = 0; i < 20; i += 1) await ZC.api.ask('/restore', { code: 'WRONGWRONGWRONGWRON' + (i % 10) });
      });
      await guesser.fill('#code-in', 'ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ');
      await guesser.press('#code-in', 'Enter');
      await guesser.waitForFunction(function () { return document.getElementById('code-wrong').textContent; });
      const paused = await text(guesser, '#code-wrong');
      await guesser.fill('#code-in', code);
      await guesser.press('#code-in', 'Enter');
      const opened = await soon(guesser.waitForURL(h.pageUrl('chat'), { timeout: 5000 }));
      t.check('after too many wrong private codes the page says that wrong ones are paused and the right one still works, and it does',
        /right (one|code) still works/.test(paused) && !/paused until tomorrow\.$/.test(paused) && opened, paused);

      /* ---- holding still while loading, on a phone ---- */

      if (ctx.viewport.key === 'mobile') {
        const slow = await open();
        await slow.addInitScript(watchShifts);
        await slow.route('**/api/**', async function (route) {
          await new Promise(function (resolve) { setTimeout(resolve, LATENCY); });
          await route.continue();
        });
        const shifts = {};
        const measure = async function (name, where, ready) {
          await go(slow, where);
          await slow.waitForSelector(ready);
          await slow.waitForTimeout(1000);
          shifts[name] = await slow.evaluate(function () { return { cls: +window.__cls.toFixed(4), shifts: window.__shifts.slice(0, 4) }; });
        };
        await measure('plans', '/plans.html', '#companion-plans:not(.hidden) .plan-feature');
        await measure('account, new', '/account.html', '#acc-start .start-card');
        await slow.evaluate(function () { return ZC.api.start(); });
        await measure('account, known', '/account.html', '#acc:not(.hidden)');
        t.check('with ' + LATENCY + ' ms on every request, the plans and account pages load with a layout shift under ' + CLS_GOOD,
          Object.keys(shifts).every(function (k) { return shifts[k].cls < CLS_GOOD; }), JSON.stringify(shifts));
      }

      const errors = [];
      sessions.forEach(function (s) { errors.push.apply(errors, s.errors); });
      t.check('no errors but the failed requests made here', errors.length === 0, errors.slice(0, 4).join(' | '));
    } finally {
      for (const s of sessions) await s.context.close();
      await server.stop();
    }
  }
};
