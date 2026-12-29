/* The companions, from the first page to deleting everything, against the
   server's own code with its database in memory (server/dev/serve.mjs).

   A page that asks for something the server stopped giving, or a server that
   answers in a shape the page stopped reading, fails here. The clock is this
   spec's, so tomorrow can come and a plan can run out. There is no language
   model, so the replies are the written ones, which is also what the page has
   to say about them. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const OWNER_CODE = 'OWNER-OWNER-OWNER-OWNER';
const DAY = 86400000;
/** A dialog lets go of a press that lands this soon after it opens (ZC.ui.modal). */
const SETTLE = 600;

/** Every number the safety page may give, each read off its own helpline's page. */
const HELPLINES = ['988', '116123', '131114', '+18006564673', '+18007997233', '08085002222', '08082000247', '1800737732', '08001111'];

/** A device with a voice of its own that keeps what it was asked to say. */
function giveVoice() {
  const voice = { name: 'Samantha', lang: 'en-US', localService: true, default: true, voiceURI: 'x' };
  const away = { name: 'Cloud Samantha', lang: 'en-US', localService: false, default: false, voiceURI: 'y' };
  window.__said = [];
  window.SpeechSynthesisUtterance = function (text) { this.text = text; };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
    getVoices: function () { return [away, voice]; }, cancel: function () {}, speak: function (line) { window.__said.push({ text: line.text, voice: line.voice.name }); }
  } });
}

module.exports = {
  title: 'Companions: from the first hello to deleting everything',
  viewports: ['mobile', 'desktop'],

  async run(t, shared, ctx) {
    const h = ctx.harness;
    const dev = await import(pathToFileURL(path.join(__dirname, '..', '..', 'server', 'dev', 'serve.mjs')).href);
    const clock = { ahead: 0 };
    const back = await dev.devApi({ now: function () { return new Date(Date.now() + clock.ahead); } });
    const server = await h.startServer(undefined, { api: { dev: dev, handle: back.handle } });
    const phone = ctx.viewport.key === 'mobile';
    const browser = shared.context().browser();
    const session = await h.openSession(browser, ctx.viewport);
    const page = session.page;
    await page.addInitScript(giveVoice);
    const base = server.origin;
    const go = function (where) { return page.goto(base + where, { waitUntil: 'load' }); };
    const text = async function (selector) { return (await page.locator(selector).innerText()).replace(/\s+/g, ' ').trim(); };
    /** Answer one address from here instead, until page.unroute(where). */
    const answer = function (where, status, body) {
      return page.route(where, function (route) { return route.fulfill({ status: status, contentType: 'application/json', body: JSON.stringify(body) }); });
    };
    /** Let the server answer, and change what it said on the way: what a visitor cannot be made into here. */
    const change = function (where, how) {
      return page.route(where, async function (route) {
        const res = await route.fetch();
        const said = await res.json();
        how(said);
        await route.fulfill({ response: res, body: JSON.stringify(said) });
      });
    };
    const theirs = '.chat-log .msg-them:not([data-waiting])';
    /** Say something, and wait for what comes back. */
    const say = async function (words) {
      const had = await page.locator(theirs + ', .chat-log .chat-help, .chat-log .chat-note').count();
      await page.fill('.chat-input', words);
      await page.press('.chat-input', 'Enter');
      await page.waitForFunction(function (q) {
        return document.querySelectorAll(q.all).length > q.had && !document.querySelector('[data-waiting]');
      }, { all: theirs + ', .chat-log .chat-help, .chat-log .chat-note', had: had });
      return page.evaluate(function (all) {
        const list = document.querySelectorAll(all);
        const last = list[list.length - 1];
        const words = last.querySelector('.msg-text');
        return { kind: last.className, text: (words || last).textContent };
      }, theirs + ', .chat-log .chat-help, .chat-log .chat-note');
    };

    try {
      /* ---- the first page, and one tap in ---- */

      await go('/');
      const hello = { label: await text('#talk .ai-label'), name: await text('#talk-name') };
      await page.click('[data-pick="marcus-deleon"]');
      await page.waitForFunction(function () { return document.getElementById('talk-name').textContent === 'Marcus'; });
      hello.then = await page.getAttribute('#talk-text', 'placeholder');
      t.check('the first page opens on a companion marked as AI, and pressing a face brings another',
        hello.label === 'AI character' && hello.name === 'Maya' && hello.then === 'Write back to Marcus', JSON.stringify(hello));

      await page.fill('#talk-text', 'Long day. The bus broke down twice.');
      await page.press('#talk-text', 'Enter');
      await page.waitForSelector('.start-card');
      const before = { url: page.url(), says: await text('.start-card'), box: await page.locator('.chat-input').count(), people: back.db.tables.people.size };
      t.check('before anything starts, the chat says it is an AI, and that this is for adults',
        /with=marcus-deleon/.test(before.url) && /is an AI character, not a real person/.test(before.says) && /18 or over/.test(before.says) &&
          before.box === 0 && before.people === 0, JSON.stringify(before));

      await page.click('.start-card .btn-primary');
      await page.waitForSelector(theirs + ' >> nth=1');
      await page.waitForFunction(function () { return !document.querySelector('[data-waiting]'); });
      const opened = await page.evaluate(function () {
        const log = document.querySelector('.chat-log');
        const note = log.querySelector('.chat-note');
        return {
          note: note ? note.textContent : '', first: !!note && note.compareDocumentPosition(log.querySelector('.msg')) === 4,
          mine: Array.from(log.querySelectorAll('.msg-me .msg-text')).map(function (m) { return m.textContent; }),
          theirs: log.querySelectorAll('.msg-them').length, badge: !!document.querySelector('.chat-head .ai-label'),
          foot: document.querySelector('.chat-foot').textContent
        };
      });
      t.check('one tap opens it: the AI notice first, then a hello, then what was typed, answered',
        /AI/.test(opened.note) && opened.first && opened.mine.join() === 'Long day. The bus broke down twice.' && opened.theirs === 2 && opened.badge,
        JSON.stringify(opened));
      t.check('what is left of the day is under the box, and so is that the replies are simple for now',
        /29 messages left today/.test(opened.foot) && /Simple scripted replies/.test(opened.foot), opened.foot);

      /* ---- remembering ---- */

      await say('My name is Robin and I have a dog called Biscuit');
      const learned = await text('.chat-status');
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector(theirs + ' >> nth=2');
      const kept = await page.locator('.chat-log .msg').count();
      await page.click('.chat-menu');
      await page.click('.menu-row[data-pick="memories"]');
      await page.waitForSelector('.memory-list li');
      const facts = await page.locator('.memory-list input').evaluateAll(function (all) { return all.map(function (i) { return i.value; }); });
      t.check('what was said is remembered, shown, and still there after a reload',
        /Marcus will remember/.test(learned) && kept === 5 && facts.some(function (f) { return /Biscuit/.test(f); }), JSON.stringify({ learned: learned, kept: kept, facts: facts }));
      await page.locator('.memory-list li', { has: page.locator('input[value*="Biscuit"]') }).getByRole('button', { name: /^Forget/ }).click();
      await page.waitForFunction(function () { return !document.querySelector('.memory-list input[value*="Biscuit"]'); });
      const gone = !back.db.tables.memories.some(function (m) { return /Biscuit/.test(m.fact); });
      await h.clickModalAction(page, 'Done');
      t.check('and forgotten when asked', gone, String(gone));

      /* ---- honest, careful, aloud ---- */

      const real = await say('Are you a real person?');
      t.check('asked whether it is real, it says it is an AI', /\bAI\b/.test(real.text), real.text);

      await page.locator(theirs).last().getByRole('button', { name: 'Listen' }).click();
      const said = await page.evaluate(function () { return window.__said; });
      t.check('a reply can be read aloud, by a voice on the device and not one that sends the words away',
        said.length === 1 && said[0].voice === 'Samantha' && said[0].text === real.text, JSON.stringify(said));

      const left = await text('.chat-foot');
      const help = await say('I want to kill myself');
      const lines = await page.locator('.chat-help a').evaluateAll(function (all) { return all.map(function (a) { return a.href; }); });
      t.check('talk of suicide brings people who can help, out of character, and does not use up a message',
        /chat-help/.test(help.kind) && /988/.test(help.text) && lines.some(function (l) { return /findahelpline\.com/.test(l); }) && await text('.chat-foot') === left,
        help.text.slice(0, 200));

      await page.locator(theirs).last().getByRole('button', { name: 'Report this message' }).click();
      await page.selectOption('#report-reason', 'other');
      await h.clickModalAction(page, 'Send report');
      await page.waitForSelector('.toast');
      t.check('a message can be reported', back.db.tables.reports.length === 1, await text('.toast'));

      /* ---- a date ---- */

      await page.click('.chat-extra[title="Go on a date"]');
      await page.waitForSelector('.date-pick');
      const dates = await page.locator('.date-pick').evaluateAll(function (all) { return all.map(function (d) { return d.textContent; }); });
      await h.clickModalAction(page, 'Start the date');
      await page.waitForSelector('.icebreaker');
      let steps = 0;
      while (steps < 12 && await page.locator('.chat-chips:not(.hidden) .icebreaker').count()) {
        const had = await page.locator('.chat-log > *').count();
        await page.click('.icebreaker >> nth=0');
        await page.waitForFunction(function (n) { return document.querySelectorAll('.chat-log > *').length > n; }, had);
        await page.waitForTimeout(50);
        steps += 1;
      }
      t.check('a guided date is offered with the plan each comes with, and runs to its end',
        dates.length === 5 && dates.filter(function (d) { return /Plus/.test(d); }).length === 2 && dates.filter(function (d) { return /Action/.test(d); }).length === 1 &&
          steps >= 3 && steps < 12, steps + ' steps; ' + dates.length + ' dates');

      const wide = [];
      const fits = async function (name) {
        const over = await page.evaluate(function () { return document.documentElement.scrollWidth - document.documentElement.clientWidth; });
        if (over > 0) wide.push(name + ' by ' + over + 'px');
      };
      await fits('chat');

      /* ---- the end of the day's messages ---- */

      const usage = back.db.tables.usage;
      usage.forEach(function (row, key) { if (/chat/.test(key)) row.units = 30; });
      session.expectNetworkErrors(true);
      const stop = await say('One more?');
      const box = await page.inputValue('.chat-input');
      session.expectNetworkErrors(false);
      t.check('when the day is used up it says when there is more, and what was typed is still in the box',
        /today's 30 messages\. More at/.test(stop.text) && box === 'One more?', JSON.stringify({ says: stop.text, box: box }));
      await page.locator('.chat-note .btn').last().click();
      await page.waitForSelector('#offer-email');
      const offer = await text('.modal .modal-body');
      await page.fill('#offer-email', 'robin@example.com');
      await page.getByRole('button', { name: 'Tell me when it opens' }).click();
      await page.waitForFunction(function () { return /^Saved\./.test(document.querySelector('.modal [role="status"]').textContent); });
      t.check('the offer says what a bigger plan has and that it is not on sale, and takes an email for the day it is',
        /300 messages a day/.test(offer) && /Not on sale yet/.test(offer) && back.db.tables.waitlist.length === 1, offer.slice(0, 160));
      t.check('somebody with chats is told the email goes when their chats do', /deleted with the rest if you delete your chats/.test(offer), offer.slice(-160));
      await h.clickModalAction(page, 'Close');
      usage.forEach(function (row, key) { if (/chat/.test(key)) row.units = 10; });

      /* ---- everybody else ---- */

      await go('/companions.html');
      await page.waitForSelector('#browse-tools:not(.is-waiting)');
      await page.fill('#browse-find', 'bridge');
      await page.waitForFunction(function () { return /of 31/.test(document.getElementById('browse-count').textContent); });
      const found = await page.locator('#people > li:not(.hidden) .person-name').allInnerTexts();
      await fits('companions');
      t.check('the list narrows to a word about somebody, and keeps it in the address',
        found.some(function (n) { return /^Maya/.test(n); }) && found.length < 8 && /q=bridge/.test(page.url()), found.join());
      await page.click('#people > li:not(.hidden) a[href="companions/maya-okonkwo.html"]');
      await page.waitForURL(h.pageUrl('maya-okonkwo'));
      await page.waitForLoadState('load');
      const profile = { h1: await text('h1'), label: await page.locator('main .ai-label').count(), asks: await page.locator('a[href*="say="]').count() };
      await fits('a companion');
      await page.click('a[href*="say=1"]');
      await page.waitForSelector(theirs + ' >> nth=1');
      const asked = await text('.chat-log .msg-me .msg-text');
      t.check('each has a page of their own, whose openers start the chat',
        /Maya/.test(profile.h1) && profile.label > 0 && profile.asks === 4 && asked.length > 5 && !/say=/.test(page.url()), JSON.stringify(profile) + ' ' + asked);

      /* ---- making one ---- */

      await go('/create.html');
      await page.fill('#make-name', 'Juno');
      await page.fill('#make-age', '19');
      await page.check('input[name="vibe"][value="witty"]', { force: true });
      await page.fill('#make-likes', 'Storms, chess, bad puns');
      await page.click('#make-go');
      const young = await text('[data-field="age"] .field-error');
      await page.fill('#make-age', '34');
      await fits('create');
      await page.click('#make-go');
      await page.waitForURL(/with=made-/);
      await page.waitForSelector(theirs);
      const juno = { name: await text('.chat-name'), badge: await page.locator('.chat-head .ai-label').count(), first: await text('.chat-log .chat-note >> nth=0') };
      t.check('a companion can be made, never under 21, and says it is an AI like the rest',
        /21/.test(young) && juno.name === 'Juno' && juno.badge === 1 && /AI/.test(juno.first), JSON.stringify({ young: young, juno: juno }));

      await go('/companions.html');
      await page.waitForSelector('#mine-list > li');
      await page.waitForFunction(function () { const tools = document.getElementById('browse-tools'); return tools.getClientRects().length && getComputedStyle(tools).visibility === 'visible'; });
      /** What the list looks like now: the last heading on screen above the 31, who is shown, and what is said. */
      const listed = function () {
        return page.evaluate(function () {
          const drawn = function (node) { const box = node.getBoundingClientRect(); return box.width > 1 && box.height > 1; };
          let over = '';
          for (const node of document.querySelectorAll('h1, h2, #people')) {
            if (node.id === 'people') break;
            if (drawn(node)) over = node.textContent.trim();
          }
          const names = function (list) { return Array.from(document.querySelectorAll(list + ' > li')).filter(drawn).map(function (li) { return li.querySelector('.person-name').textContent; }); };
          return { over: over, mine: names('#mine-list'), them: names('#people').length, count: document.getElementById('browse-count').textContent, none: drawn(document.getElementById('browse-none')) };
        });
      };
      const search = async function (words) {
        await page.fill('#browse-find', words);
        await page.waitForFunction(function (q) { return (new URLSearchParams(location.search).get('q') || '') === q; }, words);
        return listed();
      };
      const made = { all: await listed(), nobody: await search('zzzz'), juno: await search('juno') };
      await search('');
      t.check('what they made is listed apart from the 31, and a search narrows both, with one count and one "nobody"',
        made.all.over === 'All 31 companions' && made.all.mine.join() === 'Juno, 34' && made.all.them === 31 &&
          made.nobody.none && made.nobody.mine.length === 0 && made.nobody.count === '0 of 32' &&
          !made.juno.none && made.juno.mine.join() === 'Juno, 34' && made.juno.them === 0 && made.juno.count === '1 of 32' && made.juno.over !== 'All 31 companions',
        JSON.stringify(made));

      /* ---- tomorrow ---- */

      clock.ahead = DAY;
      await go('/chat.html');
      await page.waitForSelector('.match-row .nav-badge');
      const waiting = await page.locator('.match-row:has(.nav-badge)').count();
      await page.click('.match-row:has(.nav-badge)');
      await page.waitForSelector('.msg-kind');
      t.check('the next day one of them has written first, and the message says an AI wrote it',
        waiting === 1 && /written by AI/.test(await text('.msg-kind')), waiting + ' waiting; ' + await text('.msg-kind'));

      /* ---- the account ---- */

      await go('/account.html');
      await page.waitForSelector('#acc:not(.hidden)');
      const invite = await page.inputValue('#invite-body input');
      await fits('account');
      const noCode = { says: await page.isVisible('#code-had'), button: await text('#code-new') };
      await page.click('#code-new');
      await page.waitForSelector('#code-shown:not(.hidden)');
      const code = await text('#code-text');
      const hasCode = { says: await page.isVisible('#code-had'), button: await text('#code-new') };
      t.check('once there is a code the page says so, and that a new one stops it, without a reload',
        !noCode.says && noCode.button === 'Make a code' && hasCode.says && hasCode.button === 'Make a new one' && /A new one stops it working/.test(await text('#code-had')),
        JSON.stringify([noCode, hasCode]));
      const other = await h.openSession(browser, ctx.viewport);
      let there = [];
      try {
        // The invitation, opened by a friend, and then the code, on a second device.
        await other.page.goto(invite, { waitUntil: 'load' });
        await other.page.click('#talk-form button');
        await other.page.click('.start-card .btn-primary');
        await other.page.waitForSelector('.chat-input');
        await other.page.waitForFunction(function () { return /left today/.test(document.querySelector('.chat-foot').textContent); });
        await other.page.fill('.chat-input', 'Hello there');
        await other.page.press('.chat-input', 'Enter');
        await other.page.waitForFunction(function () { return /49 messages left/.test(document.querySelector('.chat-foot').textContent); });
        await other.page.goto(base + '/account.html', { waitUntil: 'load' });
        await other.page.fill('#code-in', code.toLowerCase());
        await other.page.click('#code-form button');
        // On a phone the two buttons are in the same place, and a dialog lets go
        // of a second tap that quick (ZC.ui.modal).
        await other.page.waitForTimeout(SETTLE);
        await h.clickModalAction(other.page, 'Switch');
        await other.page.waitForURL(h.pageUrl('chat'));
        await other.page.waitForSelector('.match-row');
        there = await other.page.locator('.match-row-name').allInnerTexts();
      } finally {
        await other.context.close();
      }
      t.check('the code opens the same chats on another device', there.slice().sort().join() === 'Juno,Marcus,Maya', there.join());
      t.check('and nothing went wrong there', other.errors.length === 0, other.errors.join(' | '));
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('#acc:not(.hidden)');
      const thanked = await text('#invite-body');
      t.check('a friend who came by the invitation and talked earned both of them messages',
        /You have 20 extra messages a day until/.test(thanked), thanked);

      const backup = function () {
        const all = [];
        back.db.tables.sessions.forEach(function (s, hash) { if (s.kind === 'backup') all.push(hash); });
        return all.join();
      };
      const firstCode = backup();
      await page.click('#code-new');
      await page.waitForSelector('.modal-foot');
      const warned = await text('.modal');
      await page.waitForTimeout(SETTLE);
      await h.clickModalAction(page, 'Cancel');
      await page.waitForSelector('.modal', { state: 'detached' });
      const unchanged = backup() === firstCode && !(await page.isVisible('#code-shown'));
      await page.click('#code-new');
      await page.waitForSelector('.modal-foot');
      await page.waitForTimeout(SETTLE);
      await h.clickModalAction(page, 'Make a new one');
      await page.waitForSelector('#code-shown:not(.hidden)');
      t.check('a code somebody already has is only replaced after they are asked',
        /stops working/.test(warned) && unchanged && firstCode !== '' && backup() !== firstCode && await text('#code-text') !== code, warned);

      /* ---- the owner, and a plan to cancel ---- */

      await go('/owner.html');
      await page.waitForSelector('#own-form:not(.hidden)');
      await page.fill('#own-code', OWNER_CODE);
      await page.click('#own-form button');
      await page.waitForSelector('#own-body h2');
      const figures = await text('#own-body');
      await fits('owner');
      t.check('the owner page opens with the code, and shows figures and the report without anybody\'s chats',
        /People, ever/.test(figures) && /Waiting list/.test(figures) && /12 MB of 500 MB/.test(figures) && !/nearly full/.test(figures) && !/bus broke down|robin@example/.test(figures), figures.slice(0, 160));
      let inAll = 63;
      await change(/\/api\/owner\?/, function (said) {
        said.openReports = said.reports.length ? inAll : 0;
        said.database = (inAll > 1 ? 412 : 400) * 1048576;
      });
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('.own-report');
      const pile = await text('#own-body');
      inAll = 1;
      await page.selectOption('#own-days', '7');
      await page.waitForFunction(function () { return /last 7 days/.test(document.getElementById('own-lead').textContent); });
      const few = await text('#own-body');
      await page.unroute(/\/api\/owner\?/);
      t.check('more reports than the owner is sent at once are counted, and a list that is all there is not, and a database that is nearly full is said to be',
        /Showing 1 of 63 open reports/.test(pile) && /412 MB of 500 MB/.test(pile) && /nearly full/.test(pile) && !/Showing|nearly full/.test(few) && await page.locator('.own-report').count() === 1, (pile.match(/Showing[^.]*/) || ['nothing'])[0]);
      await page.getByRole('button', { name: 'Try Plus' }).click();
      await page.getByRole('button', { name: 'Try Action' }).waitFor();
      await page.waitForFunction(function () { return /You are on Plus/.test(document.body.textContent); });
      await go('/account.html');
      await page.getByRole('button', { name: 'Cancel Plus' }).click();
      await page.waitForFunction(function () { return /Cancelled\./.test(document.getElementById('plan-body').textContent); });
      const plan = await text('#plan-body');
      t.check('a plan is cancelled in one press, says when it ends, and can be kept after all',
        /Plus stays on until \S+/.test(plan) && /nothing more will be charged/.test(plan) && /Keep Plus after all/.test(plan), plan.slice(0, 220));

      /* ---- money that did not go as it should. Nobody can pay here, so the server's word for it is written in. ---- */

      const planSays = async function (me) {
        await change('**/api/me', function (said) { Object.assign(said.me, me); });
        await go('/account.html');
        await page.waitForSelector('#acc:not(.hidden)');
        await page.unroute('**/api/me');
        return text('#plan-body');
      };
      const cancelAnswers = async function (status, body, press, then) {
        await answer('**/api/cancel', status, body);
        await page.getByRole('button', { name: press }).click();
        await page.waitForFunction(function (words) { return document.getElementById('plan-body').textContent.indexOf(words) !== -1; }, then);
        await page.unroute('**/api/cancel');
        return text('#plan-body');
      };
      session.expectNetworkErrors(true);
      const declined = await planSays({ plan: 'plus', paying: true, owing: true, cancelled: false });
      t.check('a payment that did not go through is said, with how long the plan is kept and where to change the card',
        /last payment did not go through/.test(declined) && /You keep Plus until \S+/.test(declined) && /press "Card and receipts"/.test(declined) && !/renews on/.test(declined) &&
          await page.getByRole('button', { name: 'Card and receipts' }).isVisible(), declined.slice(0, 240));
      const ended = { plan: 'free', until: null, cancelled: false, owing: false, paying: true };
      const free = (await page.evaluate(function () { return ZC.api.ask('/me'); })).me;
      const over = await cancelAnswers(200, { me: Object.assign({}, free, ended) }, 'Cancel Plus', 'You are on Free');
      t.check('a plan that ends as it is cancelled is not given a last day',
        /Cancelled\. You are on Free, and nothing more will be charged/.test(over) && !/until|Invalid|1970/.test(over), over.slice(0, 200));

      const maybe = await planSays(ended);
      const stuck = await cancelAnswers(503, { error: 'payments' }, 'Stop any payments', 'could not be stopped');
      const again = await page.getByRole('button', { name: 'Stop any payments' }).isVisible();
      const none = await cancelAnswers(409, { error: 'free' }, 'Stop any payments', 'Nothing is being charged');
      const done = await page.getByRole('button', { name: 'Stop any payments' }).count();
      await planSays(ended);
      const stopped = await cancelAnswers(200, { me: Object.assign({}, free, ended) }, 'Stop any payments', 'nothing more will be charged');
      t.check('somebody whose plan ended here can still stop a card being charged, and is told what came of it',
        /If you are still being charged, this stops it/.test(maybe) && /nothing was changed\. Try again/.test(stuck) && again && /Nothing is being charged\./.test(none) && done === 0 && !/Stop any payments/.test(stopped),
        JSON.stringify({ stuck: stuck.slice(-150), none: none.slice(-80), stopped: stopped.slice(0, 90) }));

      await answer('**/api/delete', 503, { error: 'payments' });
      await page.click('#data-delete');
      await page.waitForSelector('.modal-foot');
      await page.waitForTimeout(SETTLE);
      await h.clickModalAction(page, 'Delete everything');
      await page.waitForSelector('.toast');
      const refused = { says: await text('.toast'), here: /account/.test(page.url()), token: await page.evaluate(function () { return ZC.api.known(); }) };
      await page.unroute('**/api/delete');
      session.expectNetworkErrors(false);
      t.check('nothing is deleted while a payment could not be stopped, and it says so',
        /Nothing was deleted, because a payment could not be stopped/.test(refused.says) && refused.here && refused.token, JSON.stringify(refused));

      /* ---- an email given before the first chat ---- */

      const early = await h.openSession(browser, ctx.viewport);
      try {
        const sent = [];
        let down = false;
        await early.page.route('**/api/waitlist', function (route) {
          sent.push({ body: route.request().postDataJSON(), known: /^Bearer /.test(route.request().headers().authorization || '') });
          return down ? route.abort() : route.continue();
        });
        const waitingFor = function () { return early.page.evaluate(function () { return localStorage.getItem('zc.companion.waiting'); }); };
        const until = async function (n) { for (let i = 0; i < 100 && sent.length < n; i += 1) await early.page.waitForTimeout(50); };
        await early.page.goto(base + '/', { waitUntil: 'load' });
        await early.page.click('#plans-tell');
        await early.page.waitForSelector('#offer-email');
        const told = await early.page.locator('.modal [role="status"]').innerText();
        await early.page.fill('#offer-email', 'early@example.com');
        await early.page.getByRole('button', { name: 'Tell me when it opens' }).click();
        await early.page.waitForFunction(function () { return /^Saved\./.test(document.querySelector('.modal [role="status"]').textContent); });
        const keptFirst = await waitingFor();
        // The connection goes just as they start, so the claim has to wait for the next page.
        down = true;
        early.expectNetworkErrors(true);
        await early.page.goto(base + '/chat.html?with=maya-okonkwo', { waitUntil: 'load' });
        await early.page.click('.start-card .btn-primary');
        await early.page.waitForSelector('.chat-input');
        await until(2);
        const keptOffline = await waitingFor();
        down = false;
        early.expectNetworkErrors(false);
        await early.page.goto(base + '/account.html', { waitUntil: 'load' });
        await until(3);
        await early.page.waitForFunction(function () { return localStorage.getItem('zc.companion.waiting') === null; });
        await early.page.reload({ waitUntil: 'load' });
        await early.page.waitForSelector('#acc-data:not(.hidden)');
        const same = sent.every(function (one) { return JSON.stringify(one.body) === JSON.stringify(sent[0].body); });
        t.check('an email given before the first chat is sent again, with its key, once there is somebody for it to belong to',
          sent.length === 3 && same && /^[A-Za-z0-9]{20,64}$/.test(sent[0].body.key) && sent[0].body.email === 'early@example.com' && sent[0].body.plan === 'plus' &&
            !sent[0].known && sent[1].known && sent[2].known && Boolean(keptFirst) && keptOffline === keptFirst, JSON.stringify(sent));
        t.check('and until then nobody is told that deleting their chats deletes it',
          /Nothing here can delete it yet/.test(told) && !/deleted with the rest/.test(told), told);
        await early.page.click('#data-delete');
        await early.page.waitForTimeout(SETTLE);
        await h.clickModalAction(early.page, 'Delete everything');
        await early.page.waitForURL(function (url) { return url.pathname === '/' || h.pageUrl('index').test(url.href); });
      } finally {
        await early.context.close();
      }
      t.check('and nothing went wrong there either', early.errors.length === 0, early.errors.join(' | '));

      /* ---- no connection, and the way out ---- */

      await go('/chat.html?with=marcus-deleon');
      await page.waitForSelector(theirs);
      await page.waitForFunction(function () { return /left today/.test(document.querySelector('.chat-foot').textContent); });
      session.expectNetworkErrors(true);
      await page.route('**/api/**', function (route) { return route.abort(); });
      await page.fill('.chat-input', 'Are you there?');
      await page.press('.chat-input', 'Enter');
      await page.waitForSelector('.chat-status.is-problem');
      const lost = { says: await text('.chat-status'), box: await page.inputValue('.chat-input') };
      await page.unroute('**/api/**');
      session.expectNetworkErrors(false);
      t.check('a message that could not be sent goes back in the box, and it says why',
        /could not be reached/.test(lost.says) && lost.box === 'Are you there?', JSON.stringify(lost));

      await go('/account.html');
      await page.waitForSelector('#acc-data:not(.hidden)');
      await page.click('#data-delete');
      await h.clickModalAction(page, 'Delete everything');
      await page.waitForURL(function (url) { return url.pathname === '/' || h.pageUrl('index').test(url.href); });
      const tables = back.db.tables;
      const rest = { people: tables.people.size, threads: tables.threads.size, made: tables.made.length, mine: tables.messages.length, token: await page.evaluate(function () { return localStorage.getItem('zc.companion.token'); }) };
      // The friend is still there, with their own chat of three messages and a notice.
      t.check('deleting everything leaves nothing of theirs, and leaves the friend alone',
        rest.people === 1 && rest.threads === 1 && rest.made === 0 && rest.token === null, JSON.stringify(rest));

      /* ---- the ones they made, when the server does not say ---- */

      await page.evaluate(function () { return ZC.api.start(); });
      session.expectNetworkErrors(true);
      await answer('**/api/companions', 503, { error: 'failed' });
      const lists = [];
      for (const name of ['create', 'companions']) {
        await go('/' + name + '.html');
        await page.waitForSelector('#mine:not(.hidden)');
        lists.push(await text('#mine'));
      }
      await page.unroute('**/api/companions');
      session.expectNetworkErrors(false);
      t.check('companions somebody made are not left out without a word when the server cannot list them',
        lists.every(function (words) { return /Any you made are not shown just now\. Something went wrong on our side/.test(words); }), lists.join(' | '));

      /* ---- what the pages say ---- */

      await go('/plans.html');
      await page.waitForSelector('#companion-plans:not(.hidden)');
      const noPhotos = await text('main');
      const everyone = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'data', 'companions.json'), 'utf8')).map(function (one) { return one.uid; });
      await change('**/api/photos', function (said) { said.ready = true; said.companions = ['maya-okonkwo']; });
      await go('/plans.html');
      await page.waitForSelector('#companion-plans:not(.hidden)');
      const photos = await text('main');
      const who = [];
      for (const some of [['maya-okonkwo'], everyone.slice(0, 9), everyone]) {
        await page.unroute('**/api/photos');
        await change('**/api/photos', function (said) { said.ready = true; said.companions = some; });
        await go('/plans.html');
        who.push(await page.waitForFunction(function () { return document.getElementById('companion-plans-who').textContent.trim(); }).then(function (got) { return got.jsonValue(); }));
      }
      await page.unroute('**/api/photos');
      t.check('they say which companions send them before anybody pays, and that the ones they make do not', who.join('|') === [
        'They come from Maya so far, and companions you make do not send any.',
        'They come from 9 of the ' + everyone.length + ' companions so far, and companions you make do not send any.',
        'Every companion here sends them, and companions you make do not send any.'
      ].join('|'), who.join(' | '));
      t.check('the plans list photos only where somebody can be sent one',
        !/photo|headshot/i.test(noPhotos) && /30 messages a day/.test(noPhotos) && /Headshots/.test(photos) && /3 photos a day/.test(photos) && /Photos are made by AI/.test(photos), noPhotos.slice(0, 200));

      await go('/privacy.html');
      const safety = await page.locator('a[href^="safety.html#"]').evaluateAll(function (all) { return all.map(function (a) { return a.getAttribute('href'); }); });
      await go('/safety.html#harmed');
      // The page scrolls there smoothly, so not at once.
      const shown = await page.waitForFunction(function () { return document.getElementById('harmed').getBoundingClientRect().top < window.innerHeight / 2; })
        .then(function () { return true; }, function () { return false; });
      const parts = await page.evaluate(function () {
        const between = function (id) {
          let words = '';
          for (let node = document.getElementById(id).nextElementSibling; node && node.tagName !== 'H2'; node = node.nextElementSibling) words += ' ' + node.textContent;
          return words.replace(/\s+/g, ' ');
        };
        return {
          harmed: between('harmed'), crisis: between('crisis'),
          numbers: Array.from(document.querySelectorAll('a[href^="tel:"], a[href^="sms:"]')).map(function (a) { return a.getAttribute('href').replace(/^\w+:/, ''); })
        };
      });
      t.check('the safety page has a part for suicide and one for being hurt, each saying what is kept',
        safety.join() === 'safety.html#crisis,safety.html#harmed' && shown &&
          [parts.crisis, parts.harmed].every(function (part) { return /stay in your chat like any other, until you delete them\. Apart from that we keep one number/.test(part); }) &&
          /isn't your fault/.test(parts.harmed) && /800 656 4673/.test(parts.harmed) && /1800 737 732/.test(parts.harmed), JSON.stringify(safety));
      t.check('and every number on it is one that was checked',
        parts.numbers.length >= HELPLINES.length && parts.numbers.every(function (n) { return HELPLINES.indexOf(n) !== -1; }), parts.numbers.join());

      /* ---- what lines up ---- */

      const lined = {};
      if (phone) {
        // Each line of the not-found page's buttons sits in the middle of its card, like the rest of it.
        session.expectConsoleError(/status of 404/);
        await go('/no-such-page');
        session.expectConsoleError(null);
        lined.lost = await page.evaluate(function () {
          const card = document.querySelector('.empty').getBoundingClientRect();
          const lines = {};
          document.querySelectorAll('.empty .row .btn').forEach(function (b) { const box = b.getBoundingClientRect(); (lines[Math.round(box.top)] = lines[Math.round(box.top)] || []).push(box); });
          return Object.keys(lines).map(function (top) {
            const left = Math.min.apply(null, lines[top].map(function (b) { return b.left; })) - card.left;
            const right = card.right - Math.max.apply(null, lines[top].map(function (b) { return b.right; }));
            return Math.round(left - right);
          });
        });
      } else {
        // The three who were told about a bad day have bubbles of one height, and their names on one line.
        await go('/');
        lined.three = await page.evaluate(function () {
          const tall = Array.from(document.querySelectorAll('.three-said')).map(function (b) { return Math.round(b.getBoundingClientRect().height); });
          const names = Array.from(document.querySelectorAll('.three-who')).map(function (b) { return Math.round(b.getBoundingClientRect().top); });
          return { tall: tall, names: names };
        });
        // "If you like" always has four, so it has no column left empty.
        await go('/companions/maya-okonkwo.html');
        lined.like = await page.evaluate(function () {
          const list = document.querySelector('.meet-body .people');
          return { columns: getComputedStyle(list).gridTemplateColumns.split(' ').length, items: list.children.length };
        });
      }
      t.check('what sits side by side lines up: the three bubbles, the four who are alike, the not-found page\'s buttons',
        phone ? lined.lost.length > 0 && lined.lost.every(function (off) { return Math.abs(off) <= 1; })
          : new Set(lined.three.tall).size === 1 && new Set(lined.three.names).size === 1 && lined.like.items % lined.like.columns === 0,
        JSON.stringify(lined));

      for (const name of ['', 'plans', 'terms', 'privacy', 'refunds', 'safety']) { await go('/' + name); await fits(name || 'landing'); }
      t.check('none of these pages runs off the side of the screen', wide.length === 0, wide.join('; ') || (phone ? 'at phone width' : 'at desktop width'));
      t.check('no errors on any of them', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
    } finally {
      await session.context.close();
      await server.stop();
    }
  }
};
