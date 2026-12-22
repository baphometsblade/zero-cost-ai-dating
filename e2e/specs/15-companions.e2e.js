/* The companions, from the first page to deleting everything, against the
   server's own code with its database in memory (server/dev/serve.mjs).

   A page that asks for something the server stopped giving, or a server that
   answers in a shape the page stopped reading, fails here. The clock is this
   spec's, so tomorrow can come and a plan can run out. There is no language
   model, so the replies are the written ones, which is also what the page has
   to say about them. */
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const OWNER_CODE = 'OWNER-OWNER-OWNER-OWNER';
const DAY = 86400000;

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
        /300 messages a day/.test(offer) && /Not on sale yet/.test(offer) && back.db.tables.waitlist.size === 1, offer.slice(0, 160));
      await h.clickModalAction(page, 'Close');
      usage.forEach(function (row, key) { if (/chat/.test(key)) row.units = 10; });

      /* ---- everybody else ---- */

      await go('/companions.html');
      await page.waitForSelector('#browse-tools:not(.hidden)');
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
      await page.click('#code-new');
      await page.waitForSelector('#code-shown:not(.hidden)');
      const code = await text('#code-text');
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
        await other.page.waitForTimeout(600);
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

      /* ---- the owner, and a plan to cancel ---- */

      await go('/owner.html');
      await page.waitForSelector('#own-form:not(.hidden)');
      await page.fill('#own-code', OWNER_CODE);
      await page.click('#own-form button');
      await page.waitForSelector('#own-body h2');
      const figures = await text('#own-body');
      await fits('owner');
      t.check('the owner page opens with the code, and shows figures and the report without anybody\'s chats',
        /People, ever/.test(figures) && /Waiting list/.test(figures) && !/bus broke down|robin@example/.test(figures), figures.slice(0, 160));
      await page.getByRole('button', { name: 'Try Plus' }).click();
      await page.getByRole('button', { name: 'Try Action' }).waitFor();
      await page.waitForFunction(function () { return /You are on Plus/.test(document.body.textContent); });
      await go('/account.html');
      await page.getByRole('button', { name: 'Cancel Plus' }).click();
      await page.waitForFunction(function () { return /Cancelled\./.test(document.getElementById('plan-body').textContent); });
      const plan = await text('#plan-body');
      t.check('a plan is cancelled in one press, says when it ends, and can be kept after all',
        /Plus stays on until \S+/.test(plan) && /nothing more will be charged/.test(plan) && /Keep Plus after all/.test(plan), plan.slice(0, 220));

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

      for (const name of ['', 'plans', 'terms', 'privacy', 'refunds', 'safety']) { await go('/' + name); await fits(name || 'landing'); }
      t.check('none of these pages runs off the side of the screen', wide.length === 0, wide.join('; ') || (phone ? 'at phone width' : 'at desktop width'));
      t.check('no errors on any of them', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
    } finally {
      await session.context.close();
      await server.stop();
    }
  }
};
