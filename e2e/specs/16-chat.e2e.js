/* The chat when things go wrong: a message that fails after its writer has
   moved on, an answer that is lost on the way back, a date open in two tabs, a
   report or a correction that cannot be saved, a list that cannot be read, and
   the cards about where to find help.

   Against the server's own code with its database in memory, as in
   15-companions. Where a check needs an answer that server does not give on
   its own, the request is stopped on its way and answered here, in the shape
   the server's own notes describe. */
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ID = /^[A-Za-z0-9]{8,40}$/;

module.exports = {
  title: 'Chat: nothing written is lost, and nothing is said twice',
  viewports: ['mobile', 'desktop'],

  async run(t, shared, ctx) {
    const h = ctx.harness;
    const dev = await import(pathToFileURL(path.join(__dirname, '..', '..', 'server', 'dev', 'serve.mjs')).href);
    const back = await dev.devApi();
    const db = back.db;
    const server = await h.startServer(undefined, { api: { dev: dev, handle: back.handle } });
    const phone = ctx.viewport.key === 'mobile';
    // No service worker: it would answer for data/companions.json itself.
    const session = await h.openSession(shared.context().browser(), ctx.viewport, { serviceWorkers: 'block' });
    const page = session.page;
    // Every failure in here is made on purpose, and each says so in the console.
    session.expectNetworkErrors(true);

    /** What the page sent to /api/chat and /api/date, in order, and the addresses it read the list from. */
    const sent = { chat: [], date: [], lists: [] };
    page.on('request', function (request) {
      const at = new URL(request.url()).pathname;
      if (at === '/api/chats') sent.lists.push(request.url());
      if (request.method() !== 'POST') return;
      if (at === '/api/chat') sent.chat.push(request.postDataJSON());
      if (at === '/api/date') sent.date.push(request.postDataJSON());
    });

    const box = '.chat-input';
    const text = async function (selector) { return (await page.locator(selector).innerText()).replace(/\s+/g, ' ').trim(); };
    const mine = function () { return page.locator('.chat-log .msg-me:not(.is-pending) .msg-text').allInnerTexts(); };
    const times = async function (words) { return (await mine()).filter(function (m) { return m === words; }).length; };
    const settled = function () {
      return page.waitForFunction(function () {
        const foot = document.querySelector('.chat-foot');
        return foot && /left today/.test(foot.textContent) && !document.querySelector('[data-waiting]');
      });
    };
    const openChat = async function (uid) {
      await page.goto(server.origin + '/chat.html?with=' + uid, { waitUntil: 'load' });
      await settled();
    };
    const type = async function (words) {
      await page.fill(box, words);
      await page.press(box, 'Enter');
    };
    const problem = function () { return page.waitForSelector('.chat-status.is-problem'); };

    /** Answer the next request to one address by hand. */
    const next = function (where, how) { return page.route('**/api/' + where, how, { times: 1 }); };
    const answer = function (route, status, body) {
      return route.fulfill({ status: status, contentType: 'application/json', body: JSON.stringify(body) });
    };
    const down = function (route) { return answer(route, 503, { error: 'failed' }); };
    /** The server does the work, and the answer never arrives. Keeps what it was. */
    const lost = function (kept) {
      return async function (route) {
        const res = await route.fetch();
        kept.said = await res.json();
        await route.abort();
      };
    };
    /** A request held until `go` is called, and then dealt with by `how`. */
    const held = function (how) {
      let go;
      const wait = new Promise(function (resolve) { go = resolve; });
      return { go: go, route: async function (route) { await wait; await how(route); } };
    };
    const through = async function (route) {
      const res = await route.fetch();
      await route.fulfill({ response: res });
    };

    // A phone has the arrow back to the list. A wide window has no arrow, and
    // the list beside the chat.
    const leave = async function () {
      if (phone) await page.click('.chat-back');
      else await page.click('.match-row:has-text("Devin")');
      await page.waitForFunction(function (wide) {
        return wide ? document.querySelector('.chat-name') && document.querySelector('.chat-name').textContent === 'Devin' : !document.querySelector('.chat-input');
      }, !phone);
    };
    const comeBack = async function () {
      await page.click('.match-row:has-text("Maya")');
      await page.waitForFunction(function () { const name = document.querySelector('.chat-name'); return name && name.textContent === 'Maya'; });
    };

    try {
      await page.goto(server.origin + '/chat.html?with=devin-alvarez', { waitUntil: 'load' });
      await page.click('.start-card .btn-primary');
      await settled();
      const person = Array.from(db.tables.people.keys())[0];
      const say = function (uid, messages) { return db.rpc('say', { p_person: person, p_companion: uid, p_messages: messages }); };
      await openChat('maya-okonkwo');
      const talk = [];
      for (let i = 0; i < 14; i += 1) talk.push({ who: 'you', body: 'Line ' + i }, { who: 'them', body: 'And line ' + i + ' back, a little longer than yours was.', meta: { mode: 'simple' } });
      await say('maya-okonkwo', talk);

      /* ---- a date in a chat that already has some history ---- */

      await openChat('maya-okonkwo');
      await page.click('.chat-extra[title="Go on a date"]');
      await page.waitForTimeout(600);
      await h.clickModalAction(page, 'Start the date');
      await page.waitForSelector('.chat-chips .icebreaker');
      const strip = await page.evaluate(function () {
        const strip = document.querySelector('.chat-chips').getBoundingClientRect();
        const button = document.querySelector('.chat-chips .icebreaker');
        const b = button.getBoundingClientRect();
        const log = document.querySelector('.chat-log');
        const last = log.lastElementChild.getBoundingClientRect();
        return {
          tall: Math.round(b.height), seen: Math.round(Math.min(b.bottom, strip.bottom) - Math.max(b.top, strip.top)),
          pressable: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === button,
          covered: Math.round(last.bottom - log.getBoundingClientRect().bottom)
        };
      });
      t.check('the answers of a date can be read and pressed in a long chat, and do not cover its last line',
        strip.tall >= 44 && strip.seen === strip.tall && strip.pressable && strip.covered <= 0, JSON.stringify(strip));

      const option = function (n) { return page.click('.chat-chips .icebreaker >> nth=' + n); };
      const asks = function () { return page.locator('.chat-chips .icebreaker').allInnerTexts(); };
      const first = await asks();
      const shown = db.tables.messages.filter(function (m) { return m.kind === 'scene' && m.meta && m.meta.options; }).pop().meta.step;
      await next('date', lost({}));
      await option(0);
      await problem();
      await page.fill(box, 'half a thought');
      // The server is one question further on, and says so.
      await next('date', function (route) { return answer(route, 409, { error: 'option', scene: {} }); });
      await option(0);
      await page.waitForFunction(function (was) {
        const all = Array.from(document.querySelectorAll('.chat-chips:not(.hidden) .icebreaker')).map(function (b) { return b.innerText; });
        return all.length > 1 && all.join() !== was;
      }, first.join());
      const moved = { status: await text('.chat-status'), asks: await asks(), box: await page.inputValue(box), once: await times(first[0]) };
      t.check('an answer to a date that was lost is not given twice: the page catches up without an error, and keeps what is typed',
        Number.isInteger(shown) && sent.date.slice(-2).every(function (d) { return d.step === shown && d.option === 0; }) && moved.status === '' && moved.once === 1 && moved.box === 'half a thought',
        JSON.stringify({ sent: sent.date, moved: moved }));
      await page.fill(box, '');

      let steps = 0;
      while (steps < 12 && await page.locator('.chat-chips:not(.hidden) .icebreaker').count()) {
        const had = await page.locator('.chat-log > *').count();
        await option(0);
        await page.waitForFunction(function (n) { return document.querySelectorAll('.chat-log > *').length > n; }, had);
        await page.waitForTimeout(50);
        steps += 1;
      }
      const facts = async function () { return page.locator('.memory-list input').evaluateAll(function (all) { return all.map(function (i) { return i.value; }); }); };
      const panel = async function () {
        await page.click('.chat-menu');
        await page.waitForTimeout(600);
        await page.click('.menu-row[data-pick="memories"]');
        await page.waitForSelector('.modal .memory-list', { state: 'attached' });
        await page.waitForTimeout(600);
      };
      await panel();
      const after = await facts();
      const kept = db.tables.memories.map(function (m) { return m.fact; });
      t.check('what a date left to remember is in the list of what is remembered, without a reload',
        steps > 1 && kept.length === 1 && after.join() === kept.join(), JSON.stringify({ steps: steps, shown: after, kept: kept }));

      /* ---- what they remember ---- */

      const about = await text('.modal .field-hint');
      t.check('the panel says what is skipped without promising that nothing is missed',
        /written to skip health, faith, politics, money and passwords/.test(about) && /can miss some/.test(about) && /delete anything/.test(about) && !/never/.test(about), about);
      await h.clickModalAction(page, 'Done');
      for (const fact of ['you have a dog called Rex', 'you love hiking', 'you live by the sea']) {
        await db.rpc('remember', { p_person: person, p_companion: 'maya-okonkwo', p_slot: fact, p_fact: fact, p_cap: 40 });
      }
      await openChat('maya-okonkwo');
      await panel();
      const row = function (n) { return page.locator('.memory-list li').nth(n); };
      const before = await facts();
      await row(1).locator('input').fill('you love climbing');
      await row(0).getByRole('button', { name: /^Forget/ }).focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(function () { return document.querySelectorAll('.memory-list li').length === 3; });
      const focus = function () { return page.evaluate(function () { return document.activeElement.getAttribute('aria-label') || document.activeElement.textContent; }); };
      const forgot = { rows: await facts(), focus: await focus() };
      t.check('forgetting one leaves what was being written in the others, and the focus on the next one',
        before.length === 4 && forgot.rows.join() === ['you love climbing'].concat(before.slice(2)).join() && forgot.focus === 'Forget: ' + before[1], JSON.stringify(forgot));

      await next('memory', down);
      await h.clickModalAction(page, 'Done');
      await page.waitForSelector('.modal .field-error:not(:empty)');
      const refused = { says: await text('.modal .field-error'), rows: await facts() };
      await page.waitForTimeout(600);
      await h.clickModalAction(page, 'Done');
      await page.waitForSelector('.modal', { state: 'detached' });
      await page.waitForFunction(function () { return !document.querySelector('.modal'); });
      await page.waitForTimeout(200);
      const now = db.tables.memories.map(function (m) { return m.fact; });
      t.check('Done saves a line that was changed, and comes back with it and the reason when it cannot',
        /^Not saved: "you love climbing"\. Something went wrong/.test(refused.says) && refused.rows[0] === 'you love climbing' &&
          now.includes('you love climbing') && !now.includes(before[1]) && await page.locator('.modal').count() === 0, JSON.stringify({ refused: refused, now: now }));

      await panel();
      await row(2).getByRole('button', { name: /^Forget/ }).focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(function () { return document.querySelectorAll('.memory-list li').length === 2; });
      const last = await focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(function () { return document.querySelectorAll('.memory-list li').length === 1; });
      await page.keyboard.press('Enter');
      await page.waitForFunction(function () { return !document.querySelector('.memory-list li'); });
      const end = await focus();
      await page.keyboard.press('Escape');
      const shut = await page.locator('.modal').count();
      t.check('from the last line the focus goes to the one before, from the only one to Done, and Escape still closes it',
        /^Forget: /.test(last) && end === 'Done' && shut === 0, JSON.stringify([last, end, shut]));

      /* ---- a message that fails ---- */

      const failing = held(down);
      await next('chat', failing.route);
      await type('My long careful message');
      await page.waitForSelector('[data-waiting]');
      await page.fill(box, 'and');
      failing.go();
      await problem();
      const both = await page.inputValue(box);
      await page.press(box, 'Enter');
      await settled();
      await page.waitForFunction(function () { return /careful message\nand/.test(document.querySelector('.chat-log').innerText); });
      const ids = sent.chat.slice(-2).map(function (c) { return c.sent; });
      t.check('a message that fails while the next is being typed goes in front of it, and the two together are a new message',
        both === 'My long careful message\nand' && ids.every(function (id) { return ID.test(id); }) && ids[0] !== ids[1], JSON.stringify({ box: both, ids: ids }));

      const away = held(down);
      await next('chat', away.route);
      await type('Said on the way out');
      await page.waitForSelector('[data-waiting]');
      await leave();
      away.go();
      await page.waitForSelector('.toast:has-text("not sent")');
      const toast = await text('.toast:has-text("not sent")');
      await comeBack();
      await settled();
      const waiting = await page.inputValue(box);
      // In this tab's own storage until it goes, so a reload does not take it.
      await openChat('maya-okonkwo');
      const reloaded = await page.inputValue(box);
      await page.press(box, 'Enter');
      await page.waitForFunction(function () { return /Said on the way out/.test(document.querySelector('.chat-log').innerText) && !document.querySelector('[data-waiting]'); });
      const again = sent.chat.slice(-2);
      await openChat('maya-okonkwo');
      const empty = await page.inputValue(box);
      t.check('a message that fails after its writer has left says so, waits in the box of its chat, and goes again under the same id',
        toast === 'Your message to Maya was not sent. It is waiting in the box of that chat.' && waiting === 'Said on the way out' && reloaded === waiting &&
          again[0].text === again[1].text && again[0].sent === again[1].sent && empty === '' && await times('Said on the way out') === 1,
        JSON.stringify({ toast: toast, waiting: waiting, reloaded: reloaded, sent: again, then: empty }));

      const third = held(down);
      await next('chat', third.route);
      await type('First version');
      await page.waitForSelector('[data-waiting]');
      await leave();
      await comeBack();
      await settled();
      third.go();
      await problem();
      const told = { says: await text('.chat-status'), box: await page.inputValue(box) };
      await type('Second version');
      await page.waitForFunction(function () { return /Second version/.test(document.querySelector('.chat-log').innerText) && !document.querySelector('[data-waiting]'); });
      const changed = sent.chat.slice(-2);
      t.check('one that fails after its writer has come back is in the box with the reason, and changed words are a new message',
        /Something went wrong/.test(told.says) && told.box === 'First version' && changed[0].sent !== changed[1].sent, JSON.stringify({ told: told, sent: changed }));

      const usage = Array.from(db.tables.usage.entries()).filter(function (e) { return /\|chat\|/.test(e[0]); }).map(function (e) { return e[1]; });
      const used = usage.map(function (u) { return u.units; });
      usage.forEach(function (u) { u.units = 30; });
      const spent = held(through);
      await next('chat', spent.route);
      await type('One too many');
      await page.waitForSelector('[data-waiting]');
      await page.fill(box, 'and one more');
      spent.go();
      await page.waitForFunction(function () { return /That was today's 30 messages/.test(document.querySelector('.chat-log').innerText); });
      const limit = await page.inputValue(box);
      // Each try after that is turned down the same way, and the page says so once.
      for (let i = 0; i < 2; i += 1) {
        const tries = sent.chat.length;
        await page.press(box, 'Enter');
        while (sent.chat.length === tries) await page.waitForTimeout(20);
        await page.waitForFunction(function () { return !document.querySelector('[data-waiting]') && !document.querySelector('.msg-me.is-pending'); });
      }
      const notes = await page.locator('.chat-log .chat-note', { hasText: 'That was today\'s 30 messages' }).count();
      const unsent = await page.inputValue(box);
      usage.forEach(function (u, i) { u.units = used[i]; });
      await openChat('maya-okonkwo');
      await page.fill(box, '');
      t.check('the same when the day\'s messages have run out', limit === 'One too many\nand one more', limit);
      t.check('and trying again once they have says so once, not once more for every try', notes === 1 && unsent === limit, JSON.stringify({ notes: notes, box: unsent }));

      /* ---- a reply that lands after its chat was left ---- */

      const slow = held(through);
      await next('chat', slow.route);
      const left = await text('.chat-foot');
      await type('Tell me about bridges please');
      await page.waitForSelector('[data-waiting]');
      await leave();
      await comeBack();
      await settled();
      await page.click(box);
      await page.keyboard.type('half typed');
      await page.keyboard.press('ArrowLeft');
      slow.go();
      await page.waitForFunction(function () { return /Tell me about bridges please/.test(document.querySelector('.chat-log').innerText); });
      await settled();
      const landed = await page.evaluate(function () {
        const input = document.querySelector('.chat-input');
        return { box: input.value, focus: document.activeElement === input, caret: input.selectionStart, foot: document.querySelector('.chat-foot').innerText };
      });
      t.check('a reply that lands after its chat was left and opened again is there once, with what was being typed',
        await times('Tell me about bridges please') === 1 && landed.box === 'half typed' && landed.focus && landed.caret === 9 && landed.foot !== left, JSON.stringify({ landed: landed, left: left }));
      await page.fill(box, '');

      const quiet = held(through);
      await next('chat', quiet.route);
      await type('Now with only the list open');
      await page.waitForSelector('[data-waiting]');
      await leave();
      quiet.go();
      const answered = function () {
        const all = db.tables.messages.filter(function (m) { return m.c === 'maya-okonkwo'; });
        return all.some(function (m) { return m.body === 'Now with only the list open'; }) ? all.pop().body.replace(/\s+/g, ' ') : null;
      };
      while (!answered()) await page.waitForTimeout(50);
      const listed = await page.waitForFunction(function (words) {
        return Array.from(document.querySelectorAll('.match-row-preview')).some(function (p) { return p.textContent === words; });
      }, answered(), { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      t.check('and with only the list open, the list says what was answered', listed, answered());
      await comeBack();
      await settled();

      /* ---- the answer is lost, and the message is not said twice ---- */

      const said = {};
      await next('chat', lost(said));
      await type('My cat died today');
      await problem();
      const inBox = await page.inputValue(box);
      // What this server is to do from now on: the same id, the same lines.
      const replay = async function (route) { await answer(route, 200, Object.assign({}, said.said, { left: said.said.left })); };
      await next('chat', replay);
      await page.press(box, 'Enter');
      await page.waitForFunction(function () { return /My cat died today/.test(document.querySelector('.chat-log').innerText) && !document.querySelector('[data-waiting]'); });
      const twice = sent.chat.slice(-2);
      const onPage = await times('My cat died today');
      const lost2 = {};
      await next('chat', lost(lost2));
      await type('And the vet was kind');
      await page.waitForSelector('[data-waiting]');
      await leave();
      await page.waitForSelector('.toast:has-text("not sent")');
      await comeBack();
      await settled();
      const already = await times('And the vet was kind');
      await next('chat', function (route) { return answer(route, 200, lost2.said); });
      await page.press(box, 'Enter');
      await page.waitForFunction(function () { return !document.querySelector('[data-waiting]') && !document.querySelector('.chat-input').value; });
      t.check('a message whose answer was lost is sent again under the same id, and its lines are drawn once',
        inBox === 'My cat died today' && twice[0].sent === twice[1].sent && ID.test(twice[0].sent) && onPage === 1 && already === 1 && await times('And the vet was kind') === 1,
        JSON.stringify({ ids: twice, onPage: onPage, already: already, then: await times('And the vet was kind') }));

      /* ---- a report that cannot be sent ---- */

      await page.locator('.chat-log .msg-them').last().getByRole('button', { name: 'Report this message' }).click();
      await page.waitForTimeout(600);
      await page.selectOption('#report-reason', 'sexual');
      await page.fill('#report-more', 'This is what happened.');
      await next('report', function (route) { return route.abort(); });
      await h.clickModalAction(page, 'Send report');
      await page.waitForSelector('.modal .field-error:not(:empty)');
      const report = { says: await text('.modal .field-error'), reason: await page.inputValue('#report-reason'), more: await page.inputValue('#report-more') };
      await page.waitForTimeout(600);
      await h.clickModalAction(page, 'Send report');
      await page.waitForSelector('.toast:has-text("Report sent")');
      const filed = db.tables.reports[0] || {};
      t.check('a report that could not be sent comes back as it was written, with the reason, and can be sent again',
        /could not be reached/.test(report.says) && report.reason === 'sexual' && report.more === 'This is what happened.' &&
          db.tables.reports.length === 1 && filed.reason === 'sexual' && filed.details === report.more && await page.locator('.modal').count() === 0, JSON.stringify(report));

      /* ---- who is writing the replies ---- */

      const simple = function () { return page.locator('.chat-foot').getByText('Simple scripted replies for now').isVisible(); };
      const mode = async function (words, how) {
        await next('chat', async function (route) {
          const res = await route.fetch();
          await answer(route, 200, Object.assign(await res.json(), { mode: how }));
        });
        await type(words);
        await page.waitForFunction(function (w) { return document.querySelector('.chat-log').innerText.indexOf(w) !== -1 && !document.querySelector('[data-waiting]'); }, words);
        return simple();
      };
      const modes = [await simple(), await mode('One', 'ai'), await mode('Two', 'note'), await mode('Three', 'simple'), await mode('Four', 'note')];
      const maya = db.tables.messages.filter(function (m) { return m.c === 'maya-okonkwo' && m.meta && m.meta.mode; });
      maya[maya.length - 1].meta.mode = 'ai';
      await openChat('maya-okonkwo');
      const load = [await simple()];
      maya[maya.length - 1].meta.mode = 'simple';
      await openChat('maya-okonkwo');
      load.push(await simple());
      t.check('it says the replies are simple ones when the last reply was, also after a reload',
        modes.join() === 'true,false,false,true,true' && load.join() === 'false,true', JSON.stringify({ after: modes, loaded: load }));

      /* ---- long words, and words read from the right ---- */

      const long = 'W'.repeat(400);
      const hebrew = 'שלום מאיה, מה שלומך היום?';
      await next('chat', down);
      await type(long);
      await problem();
      await page.press(box, 'Enter');
      await page.waitForFunction(function (w) { return Array.from(document.querySelectorAll('.msg-me:not(.is-pending) .msg-text')).some(function (m) { return m.textContent === w; }); }, long);
      await type(hebrew);
      await page.waitForFunction(function (w) { return Array.from(document.querySelectorAll('.msg-me:not(.is-pending) .msg-text')).some(function (m) { return m.textContent === w; }); }, hebrew);
      await say('maya-okonkwo', [{ who: 'them', body: long, meta: { mode: 'simple' } }, { who: 'them', body: hebrew, meta: { mode: 'simple' } }]);
      await db.rpc('remember', { p_person: person, p_companion: 'maya-okonkwo', p_slot: 'long', p_fact: 'you love ' + 'w'.repeat(180), p_cap: 40 });
      await openChat('maya-okonkwo');
      const fit = await page.evaluate(function () {
        const log = document.querySelector('.chat-log');
        const edge = log.getBoundingClientRect();
        const over = Array.from(log.querySelectorAll('.msg-text')).filter(function (m) {
          const b = m.getBoundingClientRect();
          return b.left < edge.left || b.right > edge.right || m.scrollWidth > m.clientWidth + 1;
        });
        return { over: over.length, log: log.scrollWidth - log.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      await page.evaluate(function () { document.querySelectorAll('.chat-log > :not(:last-child)').forEach(function (n) { n.remove(); }); });
      const read = await h.drawnAsWritten(page, '.chat-log .msg-them .msg-text', hebrew);
      t.check('a very long word stays inside its bubble, and Hebrew is read from the right',
        fit.over === 0 && fit.log <= 0 && fit.page <= 0 && read.ok, JSON.stringify({ fit: fit, read: read.read }));
      await panel();
      await page.locator('.memory-list input').first().fill('you like ' + 'w'.repeat(180));
      await next('memory', down);
      await h.clickModalAction(page, 'Done');
      await page.waitForSelector('.modal .field-error:not(:empty)');
      const wide = await page.evaluate(function () { const body = document.querySelector('.modal-body'); return body.scrollWidth - body.clientWidth; });
      t.check('nor does it push the dialog that names it off its edge', wide <= 0, wide + 'px');
      await page.waitForTimeout(600);
      await page.keyboard.press('Escape');

      /* ---- a list that cannot be read ---- */

      const robin = { name: 'Robin', age: 30, pronouns: 'they/them', vibe: ['calm'], job: '', likes: ['Tea', 'Maps'], about: '', colour: 'teal' };
      await db.rpc('make_companion', { p_person: person, p_uid: 'made-abcdefghijkl', p_spec: robin, p_cap: 1 });
      await say('made-abcdefghijkl', [{ who: 'you', body: 'Hello Robin' }, { who: 'them', body: 'Hello yourself.', meta: { mode: 'simple' } }]);
      const pane = '#chat-pane .empty';
      await page.route('**/api/companions', down);
      await page.goto(server.origin + '/chat.html?with=made-abcdefghijkl', { waitUntil: 'load' });
      await page.waitForSelector(pane);
      const unmade = await text(pane);
      await page.goto(server.origin + '/chat.html', { waitUntil: 'load' });
      await page.waitForSelector('#chat-list-empty:not(.hidden)');
      const list = { says: await text('#chat-list-empty'), rows: await page.locator('.match-row-name').allInnerTexts() };
      await page.unroute('**/api/companions');
      await page.click('#chat-list-empty .btn');
      await page.waitForFunction(function () { return document.querySelectorAll('.match-row').length === 3; });
      const whole = { rows: await page.locator('.match-row-name').allInnerTexts(), note: await page.locator('#chat-list-empty').isVisible() };
      t.check('somebody made here is not "nobody" while the server cannot say who they are, and Try again brings them back',
        /Something went wrong/.test(unmade) && /Try again/.test(unmade) && !/Nobody/.test(unmade) &&
          /Not all of your chats are shown here/.test(list.says) && !/No chats yet/.test(list.says) && list.rows.length === 2 && whole.rows.includes('Robin') && !whole.note,
        JSON.stringify({ chat: unmade, list: list, then: whole }));

      await page.route('**/data/companions.json', function (route) { return route.fulfill({ status: 503, body: 'no' }); });
      await page.goto(server.origin + '/chat.html?with=maya-okonkwo', { waitUntil: 'load' });
      await page.waitForSelector(pane);
      const unread = await text(pane);
      await page.unroute('**/data/companions.json');
      await page.click(pane + ' .btn');
      await settled();
      const name = await text('.chat-name');
      await page.goto(server.origin + '/chat.html?with=nobody-at-all', { waitUntil: 'load' });
      await page.waitForSelector(pane);
      const nobody = await text(pane);
      t.check('nor is one of ours, and a name that is nobody\'s still says so',
        /could not be loaded/.test(unread) && !/Nobody/.test(unread) && name === 'Maya' && /Nobody here by that name/.test(nobody), JSON.stringify([unread, name, nobody]));

      /* ---- the list asked for on the visitor's own day ---- */

      const zone = await page.evaluate(function () { return Intl.DateTimeFormat().resolvedOptions().timeZone; });
      const zones = sent.lists.map(function (address) { return new URL(address).searchParams.get('zone'); });
      t.check('the list is asked for with the visitor\'s time zone, as a message is sent with it, so a daily message comes on their own day',
        zone && zones.length > 3 && zones.every(function (z) { return z === zone; }), JSON.stringify({ zone: zone, sent: zones.length, last: zones.slice(-2) }));

      /* ---- a list that cannot be read again, and a connection that comes back ---- */

      const lists = /\/api\/chats(\?|$)/;
      await openChat('maya-okonkwo');
      await page.waitForFunction(function () { return document.querySelectorAll('.match-row').length === 3; });
      await page.route(lists, function (route) { return route.abort(); });
      const dropped = page.waitForEvent('requestfailed', function (request) { return lists.test(request.url()); });
      await leave();
      await dropped;
      if (!phone) await settled();
      await page.waitForTimeout(300);
      const blip = { rows: await page.locator('.match-row-name').allInnerTexts(), note: await page.locator('#chat-list-empty').isVisible() };
      await page.goto(server.origin + '/chat.html', { waitUntil: 'load' });
      await page.waitForSelector('#chat-list-empty:not(.hidden)');
      const nothing = { says: await text('#chat-list-empty'), buttons: await page.locator('#chat-list-empty button').allInnerTexts() };
      await session.context.setOffline(true);
      await page.unroute(lists);
      await session.context.setOffline(false);
      const returned = await page.waitForFunction(function () { return document.querySelectorAll('.match-row').length === 3; }, null, { timeout: 5000 })
        .then(function () { return true; }, function () { return false; });
      t.check('a list that cannot be read keeps the chats already on it, offers Try again when it has none, and comes back by itself with the connection',
        blip.rows.length === 3 && !blip.note && /could not be reached/.test(nothing.says) && nothing.buttons.join() === 'Try again' && returned,
        JSON.stringify({ kept: blip, empty: nothing, returned: returned }));

      /* ---- a companion deleted while their chat is open ---- */

      await openChat('made-abcdefghijkl');
      await db.rpc('drop_companion', { p_person: person, p_uid: 'made-abcdefghijkl' });
      await type('Are you still there?');
      await problem();
      const gone = { says: await text('.chat-status'), box: await page.inputValue(box), links: await page.locator('.chat-status a').allInnerTexts() };
      let remaining = null;
      if (gone.links.length) {
        await page.click('.chat-status a');
        await page.waitForFunction(function () { return !window.location.search && document.querySelectorAll('.match-row').length === 2; });
        remaining = await page.locator('.match-row-name').allInnerTexts();
      }
      t.check('a chat whose companion was deleted somewhere else says so plainly, keeps what was typed, and leads back to the list, where it has gone',
        /no longer exists/.test(gone.says) && !/Something went wrong|Try again/.test(gone.says) && gone.box === 'Are you still there?' && gone.links.length === 1 && Boolean(remaining) && !remaining.includes('Robin'),
        JSON.stringify({ gone: gone, list: remaining }));

      /* ---- where to find help ---- */

      const card = function (kind, words) { return { id: 900000 + words.length, who: 'them', kind: 'note', body: words, meta: { card: kind }, at: new Date().toISOString() }; };
      const helped = async function (kind, words, more) {
        await next('chat', function (route) { return answer(route, 200, Object.assign({ messages: [card(kind, words)], mode: 'note' }, more)); });
        await type('Something hard to say');
        await page.waitForFunction(function (w) { return Array.from(document.querySelectorAll('.chat-help p')).some(function (p) { return p.textContent === w; }); }, words);
        return page.locator('.chat-help').filter({ hasText: words }).locator('a').evaluateAll(function (all) {
          return all.map(function (a) { return [a.textContent, a.getAttribute('href'), a.target, a.rel].join(' | '); });
        });
      };
      await openChat('devin-alvarez');
      const links = {
        harmed: await helped('harmed', 'What happened to you was not your fault.'),
        crisis: await helped('crisis', 'Please contact someone who can help.')
      };
      t.check('the card for somebody who was hurt has its own way to a helpline and to how this is handled, as the crisis card has',
        links.harmed.join() === 'Find a helpline near you | https://findahelpline.com | _blank | noopener noreferrer,How we handle this | safety.html#harmed |  | ' &&
          links.crisis.join() === 'Find a crisis line near you | https://findahelpline.com | _blank | noopener noreferrer,How we handle this | safety.html#crisis |  | ', JSON.stringify(links));

      await helped('crisis', 'You deserve help with this, today.', { age: { mayCorrect: false } });
      const closed = await page.evaluate(function () {
        const log = document.querySelector('.chat-log');
        const top = log.getBoundingClientRect().top;
        return {
          cards: Array.from(log.children).map(function (c) { return c.innerText.replace(/\s+/g, ' ').slice(0, 40); }),
          atTop: log.firstElementChild.getBoundingClientRect().top - top < 40,
          under: ['.chat-form', '.chat-foot', '.chat-chips'].filter(function (part) { return document.querySelector(part).offsetParent !== null; })
        };
      });
      const stop = await text('.chat-log .chat-help >> nth=1');
      t.check('a message that also says its writer is under 18 leaves the help card on the page and closes the chat below it',
        closed.cards.length === 2 && /^You deserve help/.test(closed.cards[0]) && /^Companions are for adults/.test(closed.cards[1]) && closed.atTop && closed.under.length === 0, JSON.stringify(closed));
      t.check('the closed chat says itself where somebody under 18 can turn, and offers no correction that would not work',
        ['call or text 988', '116 123', '13 11 14', 'Childline on 0800 1111', 'findahelpline.com'].every(function (n) { return stop.indexOf(n) !== -1; }) &&
          !/typed that wrong|privacy page/.test(stop), stop);

      await openChat('devin-alvarez');
      await type('I am 15 years old');
      await page.waitForSelector('.chat-log .chat-help .btn');
      const only = await page.locator('.chat-log > *').count();
      await page.click('.chat-log .chat-help .btn');
      await page.waitForSelector('.chat-form', { state: 'visible' });
      await settled();
      const corrected = { box: await page.inputValue(box), form: await page.isVisible('.chat-form') };
      t.check('one that was a slip can be put right, and the words are back to be changed',
        only === 1 && corrected.form && corrected.box === 'I am 15 years old', JSON.stringify(corrected));

      await page.fill(box, '');
      await openChat('maya-okonkwo');
      db.tables.people.get(person).ageCleared = false;
      const late = held(through);
      await next('chat', late.route);
      await type('I am 15 years old');
      await page.waitForSelector('[data-waiting]');
      await leave();
      late.go();
      await page.waitForSelector('.chat-help .btn');
      const shutLate = await text('.chat-help');
      await page.click('.chat-help .btn');
      await page.waitForSelector('.chat-help', { state: 'detached' });
      await page.waitForSelector('.match-row:has-text("Maya")');
      await comeBack();
      await settled();
      t.check('said on the way out it closes whatever is open, and the words wait in the box of their own chat',
        /Companions are for adults/.test(shutLate) && await page.inputValue(box) === 'I am 15 years old', shutLate.slice(0, 60) + ' / ' + await page.inputValue(box));

      t.check('no errors but the ones made here', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
    } finally {
      await session.context.close();
      await server.stop();
    }
  }
};
