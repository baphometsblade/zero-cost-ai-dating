/* The matches list, an existing conversation, sending a message that survives
   a reload, and the empty thread that has to offer openers instead of a void. */
'use strict';

/** Open the conversation whose row name starts with `name`. */
async function openConversation(page, name) {
  await page.locator('#match-list .match-row', { hasText: name }).first().click();
  await page.waitForSelector('#chat:not(.hidden)');
}

module.exports = {
  title: 'Matches list, chat and persistence',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    await h.signIn(page, ctx.base);

    // Counted from before the page script runs. The conversation list used to be
    // a twenty-second `getMatches` poll — one match document and a profile for
    // each of them, every tick, plus one on every window focus and one on every
    // message sent. This wrapper is what pins all four of those call sites at
    // once: the number it reports has to stay zero through everything below.
    await page.addInitScript(function () {
      window.__zcGetMatches = 0;
      const wrap = function () {
        if (!window.ZC || !window.ZC.store || window.ZC.store.__counted) return;
        const real = window.ZC.store.getMatches;
        window.ZC.store.__counted = true;
        window.ZC.store.getMatches = function () {
          window.__zcGetMatches += 1;
          return real.apply(window.ZC.store, arguments);
        };
      };
      // Once auth.js, the last shared script before app.js, has run: ZC.store,
      // ZC.matching and ZC.auth exist, and neither app.js nor the page's own
      // script has started anything. A script's load event comes straight after
      // it runs, as a tag in the HTML or added by loader.js. DOMContentLoaded no
      // longer waits for the page's scripts (docs/ARCHITECTURE.md §2).
      document.addEventListener('load', function shared(event) {
        if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
        document.removeEventListener('load', shared, true);
        wrap();
      }, true);
      document.addEventListener('DOMContentLoaded', wrap);
      window.setTimeout(wrap, 0);
      window.setTimeout(wrap, 50);
    });

    // Every interval the page starts, and whether it has been cleared, so the
    // stamp ticker's life can be read back — and its callback run on demand,
    // because waiting a real minute for it is not a test anybody would keep.
    await page.addInitScript(function () {
      window.__zcIntervals = {};
      const realSet = window.setInterval;
      const realClear = window.clearInterval;
      window.setInterval = function (fn, delay) {
        const id = realSet.apply(window, arguments);
        window.__zcIntervals[id] = { delay: Number(delay) || 0, fn: fn, live: true };
        return id;
      };
      window.clearInterval = function (id) {
        if (window.__zcIntervals[id]) window.__zcIntervals[id].live = false;
        return realClear.apply(window, arguments);
      };
      window.__zcStampTickers = function () {
        return Object.keys(window.__zcIntervals).map(function (id) { return window.__zcIntervals[id]; })
          .filter(function (entry) { return entry.live && entry.delay === 60000; });
      };
    });

    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    const rows = await page.locator('#match-list .match-row').allTextContents();
    t.check('both seeded conversations are listed', rows.length === 2, 'rows=' + rows.length);

    // The list's relative stamps are left out of its fingerprint on purpose, so
    // a list where nothing else changes is never repainted, and its "2m" stays
    // "2m" unless the ticker rewrites it. The ticker used to start only when a
    // conversation opened, so a list loaded with no `?m=` sat on its first
    // stamps for as long as nothing else moved.
    // Run once by hand over a stamp made stale on purpose: the claim is that the
    // ticker exists AND that it is what keeps the rows honest.
    const listTicker = await page.evaluate(function () {
      const tickers = window.__zcStampTickers();
      const stamp = document.querySelector('#match-list .match-row .match-row-time');
      if (!stamp) return { tickers: tickers.length, rewritten: false, text: 'no stamp' };
      const honest = stamp.textContent;
      stamp.textContent = 'stale';
      tickers.forEach(function (entry) { entry.fn(); });
      return { tickers: tickers.length, rewritten: stamp.textContent === honest, text: stamp.textContent };
    });
    t.check('a list opened with no conversation keeps its relative stamps ticking',
      listTicker.tickers === 1 && listTicker.rewritten,
      listTicker.tickers + ' live one-minute ticker(s); a stale stamp ' +
      (listTicker.rewritten ? 'was rewritten by it' : 'still reads "' + listTicker.text + '"'));

    /* ---- the seeded thread with history ---- */
    await openConversation(page, 'Devin');
    await page.waitForSelector('#chat-log .msg');
    const seeded = await page.evaluate(function () {
      const bubbles = Array.prototype.map.call(document.querySelectorAll('#chat-log .msg'), function (node) {
        return node.className.indexOf('msg-me') !== -1 ? 'me' : 'them';
      });
      return { total: bubbles.length, mine: bubbles.filter(function (s) { return s === 'me'; }).length };
    });
    t.check('the seeded conversation renders its history', seeded.total === 6, 'bubbles=' + seeded.total);
    t.check('both sides of the conversation are shown',
      seeded.mine > 0 && seeded.mine < seeded.total, 'mine=' + seeded.mine + '/' + seeded.total);

    /* ---- sending, and surviving a reload ---- */
    const text = 'Sent by the e2e suite at ' + ctx.viewport.label;
    await page.fill('#chat-input', text);
    await page.click('#chat-send');
    // Bounded, and its answer is the check. Written as a wait with no bound of
    // its own and then `check(name, true)`, a message that never appeared ran
    // out the session's twenty-second default inside the wait, which threw and
    // was recorded as "spec ran to completion", and this line never printed.
    const appeared = await page.waitForFunction(function (needle) {
      return document.getElementById('chat-log').textContent.indexOf(needle) !== -1;
    }, text, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    t.check('a sent message appears in the log', appeared);
    t.check('the composer clears after sending', (await page.inputValue('#chat-input')) === '');

    // syncUrl put ?m= in the address bar, so a plain reload reopens the thread.
    const conversationUrl = page.url();
    t.check('the open conversation is linkable', /[?&]m=/.test(conversationUrl), conversationUrl.split('?')[1]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chat-log .msg');
    const persisted = await page.evaluate(function (needle) {
      return document.getElementById('chat-log').textContent.indexOf(needle) !== -1;
    }, text);
    t.check('the sent message survives a reload', persisted);

    /* ---- right-to-left words are drawn in their own direction ---- */

    // Nothing that shows what somebody wrote set a direction, so it all took
    // the page's left-to-right, and a right-to-left sentence was laid out in
    // that order: "אני אוהבת jazz וגם קפה!" ("I love jazz and coffee!") had its
    // "!" at the right edge, where a right-to-left reader starts, and its
    // clauses in reverse order, in its bubble and as a bio on a card, and the
    // box it was typed in stayed left-to-right. A name written the way the
    // seed writes its names, "נועה ל.", had its period drawn first. Each
    // word's place is measured with a DOM Range and read from the right, as
    // its reader reads it (harness.drawnAsWritten), so this holds the order on
    // screen and not an attribute. The box has no text to measure, so its
    // computed direction is read instead: right-to-left while it holds the
    // sentence, and the page's again once the send has emptied it. The card
    // is the match's full card, with Devin given that name and bio through
    // the store; they are put back before the sections after this one, which
    // find his conversation by his name.
    const RTL_TEXT = 'אני אוהבת jazz וגם קפה!';
    const RTL_NAME = 'נועה ל.';
    const boxDirection = function () {
      return page.evaluate(function () { return getComputedStyle(document.getElementById('chat-input')).direction; });
    };
    await page.fill('#chat-input', RTL_TEXT);
    const typing = await boxDirection();
    await page.click('#chat-send');
    const rtlSent = await page.waitForFunction(function (want) {
      return Array.prototype.some.call(document.querySelectorAll('#chat-log .msg-me .msg-text'), function (node) {
        return node.textContent === want;
      });
    }, RTL_TEXT, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const emptied = await boxDirection();
    let rtlBubble = null;
    if (rtlSent) {
      await page.evaluate(function (want) {
        const bubbles = Array.prototype.filter.call(document.querySelectorAll('#chat-log .msg-me .msg-text'),
          function (node) { return node.textContent === want; });
        bubbles[bubbles.length - 1].dataset.zcRtl = '1';
      }, RTL_TEXT);
      rtlBubble = await h.drawnAsWritten(page, '#chat-log .msg-text[data-zc-rtl="1"]', RTL_TEXT);
    }
    const devinWas = await page.evaluate(function () {
      return window.ZC.store.getUser('devin-alvarez').then(function (doc) {
        return { displayName: doc.displayName, bio: doc.profile.bio };
      });
    });
    let rtlCard = null;
    try {
      await page.evaluate(function (want) {
        return window.ZC.store.updateUser('devin-alvarez', { displayName: want.name, profile: { bio: want.bio } });
      }, { name: RTL_NAME, bio: RTL_TEXT });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#chat:not(.hidden) #chat-log .msg');
      await page.click('#chat-menu');
      await h.clickModalAction(page, 'View profile');
      await page.waitForSelector('.modal-backdrop .swipe-card .swipe-bio');
      rtlCard = {
        name: await h.drawnAsWritten(page, '.modal-backdrop .swipe-card .swipe-name', RTL_NAME),
        bio: await h.drawnAsWritten(page, '.modal-backdrop .swipe-card .swipe-bio', RTL_TEXT)
      };
      // Closed once the half second has passed within which a press is still
      // the rest of the run before it (h.waitOutRun): at 390x844 the card's
      // Close is 21px from where View profile was pressed, and a press on it
      // 299 to 353 ms after that one, as it came here, was let go.
      await h.waitOutRun(page);
      await h.clickModalAction(page, 'Close');
      await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      rtlCard = { error: String(err && err.message || err).split('\n')[0] };
    } finally {
      await page.evaluate(function (was) {
        return window.ZC.store.updateUser('devin-alvarez', { displayName: was.displayName, profile: { bio: was.bio } });
      }, devinWas);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#chat:not(.hidden) #chat-log .msg');
    }
    const readsAsTyped = function (drawn) { return !!drawn && drawn.ok; };
    const shown = function (drawn) {
      return drawn && drawn.read.length ? JSON.stringify(drawn.read.join(' / ')) : 'not drawn';
    };
    t.check('right-to-left words are drawn in their own direction: in the box as they are typed, in the bubble, and as a name and a bio on a card',
      typing === 'rtl' && emptied === 'ltr' && readsAsTyped(rtlBubble) &&
        !!rtlCard && readsAsTyped(rtlCard.name) && readsAsTyped(rtlCard.bio),
      'box ' + typing + ', ' + emptied + ' once sent; read from the right: bubble ' + shown(rtlBubble) +
        ', name ' + shown(rtlCard && rtlCard.name) + ', bio ' + shown(rtlCard && rtlCard.bio) +
        (rtlCard && rtlCard.error ? '; ' + rtlCard.error : ''));

    /* ---- each line of a message in its own direction ---- */

    // A message keeps its line breaks, and the box lays out each of its lines
    // in its own direction: the browser's stylesheet gives a textarea with
    // dir="auto" `unicode-bidi: plaintext`. The bubble, with dir="auto" alone,
    // took its first line's direction for every line: under "שלום!", "See you
    // at the cafe, ok?" had its "?" first, at its left edge, and under "Hi
    // Devin!" the Hebrew sentence read from its last clause, where the box had
    // laid out both lines of each message the way they were typed. With no
    // direction of its own, the bubble got the English line right and the
    // Hebrew one wrong, in either order. Each line is read from the side its
    // own first letter starts it on.
    const TWO_LINES = ['שלום!\nSee you at the cafe, ok?', 'Hi Devin!\n' + RTL_TEXT];
    const twoLines = [];
    for (let i = 0; i < TWO_LINES.length; i += 1) {
      await page.fill('#chat-input', TWO_LINES[i]);
      await page.click('#chat-send');
      const sent = await page.waitForFunction(function (want) {
        return Array.prototype.some.call(document.querySelectorAll('#chat-log .msg-me .msg-text'), function (node) {
          return node.textContent === want;
        });
      }, TWO_LINES[i], { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      let drawn = null;
      if (sent) {
        await page.evaluate(function (want) {
          const bubbles = Array.prototype.filter.call(document.querySelectorAll('#chat-log .msg-me .msg-text'),
            function (node) { return node.textContent === want.text; });
          bubbles[bubbles.length - 1].dataset.zcLines = String(want.index);
        }, { text: TWO_LINES[i], index: i });
        drawn = await h.drawnAsWritten(page, '#chat-log .msg-text[data-zc-lines="' + i + '"]', TWO_LINES[i]);
      }
      twoLines.push(drawn);
    }
    t.check('a message of two lines, one in each direction, has each line drawn in its own direction in its bubble',
      twoLines.every(readsAsTyped),
      'each line read from its own side: ' + twoLines.map(function (drawn) {
        return drawn && drawn.read.length ? JSON.stringify(drawn.read) : 'not drawn';
      }).join(', '));

    /* ---- the list, the header and the toasts that name somebody ---- */

    // The conversation list and the conversation's header took the page's
    // left-to-right too. A row drew "נועה ל." with its period first, and its
    // preview of "אני אוהבת jazz וגם קפה!" from its "!" and its last clause,
    // whoever wrote it. The header drew "נועה ל., 33" as one right-to-left
    // run, the age at its left, ahead of the name. And the toasts that say a
    // message to her was not sent drew the name's period first. Here Devin
    // is given that name and Sam writes that sentence, which waits unread
    // behind the row's hidden words; Sam's name and Devin's seeded message
    // are English and are read from the left, so dir="rtl" in place of
    // "auto" fails as well. A name in a line of ours is read as quoted, in
    // its place (harness.quotedAsWritten): the header's with the age after
    // it. The toasts are raised as a person meets them, by a send to Devin
    // refused after Sam's conversation is opened, and then the end of his
    // match. In a session of its own, because that match ends.
    const listRead = { shown: [] };
    const listSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = listSession.page;
      await h.signIn(p, ctx.base);
      const ids = await p.evaluate(async function (want) {
        const store = window.ZC.store;
        const list = await store.getMatches(window.ZC.auth.current.uid);
        const devin = list.filter(function (m) { return /devin/.test(m.otherUid); })[0];
        const sam = list.filter(function (m) { return /sam/.test(m.otherUid); })[0];
        await store.updateUser(devin.otherUid, { displayName: want.name });
        await store.sendMessage(sam.matchId, sam.otherUid, want.text);
        return { devin: devin.matchId, sam: sam.matchId, seeded: devin.lastMessage };
      }, { name: RTL_NAME, text: RTL_TEXT });
      const row = function (id) { return '#match-list .match-row[data-match-id="' + id + '"]'; };
      const read = async function (label, drawn) { listRead.shown.push({ label: label, drawn: await drawn }); };
      const open = async function (id) {
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        await p.locator(row(id)).click();
        await p.waitForFunction(function (want) {
          return !document.getElementById('chat').classList.contains('hidden') && window.ZC.util.qs('m') === want;
        }, id);
      };
      const toastSaying = async function (needle) {
        const tagged = await p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('.toast-host .toast'), function (node) {
            if (node.textContent.indexOf(want) === -1) return false;
            node.dataset.zcSaid = want;
            return true;
          });
        }, needle, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        return tagged ? h.quotedAsWritten(p, '.toast-host .toast[data-zc-said="' + needle + '"]', RTL_NAME) : null;
      };
      await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector(row(ids.sam) + ' .match-row-preview .sr-only', { state: 'attached', timeout: 5000 });
      await read('row name', h.drawnAsWritten(p, row(ids.devin) + ' .match-row-name', RTL_NAME));
      await read('unread preview', h.quotedAsWritten(p, row(ids.sam) + ' .match-row-preview', RTL_TEXT));
      await read('English row name', h.drawnAsWritten(p, row(ids.sam) + ' .match-row-name', 'Sam W.'));
      await read('English preview', h.quotedAsWritten(p, row(ids.devin) + ' .match-row-preview', ids.seeded));
      await open(ids.sam);
      await read('English header', h.quotedAsWritten(p, '#chat-peer-name', 'Sam W.'));
      await open(ids.devin);
      await read('header', h.quotedAsWritten(p, '#chat-peer-name', RTL_NAME));
      await p.fill('#chat-input', RTL_TEXT);
      await p.click('#chat-send');
      await p.waitForFunction(function (want) {
        const preview = document.querySelector(want.row + ' .match-row-preview');
        return !!preview && preview.textContent === want.text;
      }, { row: row(ids.devin), text: RTL_TEXT }, { timeout: 5000 });
      if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
      await read('my preview', h.drawnAsWritten(p, row(ids.devin) + ' .match-row-preview', RTL_TEXT));
      // A send held until it is refused, as a Firestore write rejects, once
      // Sam's conversation is open; then Devin's match ends.
      await open(ids.devin);
      await p.evaluate(function () {
        const store = window.ZC.store;
        const real = store.sendMessage;
        store.sendMessage = function () {
          store.sendMessage = real;
          return new Promise(function (resolve, reject) {
            window.__zcRefuse = function () { reject(new Error('Refused by the e2e suite.')); };
          });
        };
      });
      await p.fill('#chat-input', 'Held for Devin');
      await p.press('#chat-input', 'Enter');
      await p.waitForFunction(function () { return typeof window.__zcRefuse === 'function'; });
      await open(ids.sam);
      await p.evaluate(function () { window.__zcRefuse(); });
      await read('toast, not sent', toastSaying('could not be sent'));
      await p.evaluate(function (id) { return window.ZC.store.unmatch(id, window.ZC.auth.current.uid); }, ids.devin);
      await read('toast, ended', toastSaying('that conversation has ended'));
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      listRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await listSession.context.close();
    }
    // The ones not drawn as written first, a quote with its line read from
    // the left: the runner shows 160 characters.
    const listShown = listRead.shown.slice().sort(function (a, b) {
      return (readsAsTyped(a.drawn) ? 1 : 0) - (readsAsTyped(b.drawn) ? 1 : 0);
    }).map(function (one) {
      const drawn = one.drawn;
      if (!drawn) return one.label + ' not drawn';
      const quoted = typeof drawn.read === 'string';
      return one.label + (drawn.ok ? ' ' : ' NOT ') + JSON.stringify(quoted ? drawn.read : drawn.read.join(' / ')) +
        (quoted && !drawn.ok ? ' in ' + JSON.stringify(drawn.lines.join(' / ')) : '');
    });
    t.check('a name and a message are drawn in their own direction in the list, the header and the toasts that name somebody, the age after the name and an English name and message from the left',
      !listRead.error && listRead.shown.length === 9 && listRead.shown.every(function (one) { return readsAsTyped(one.drawn); }) &&
        listSession.errors.length === 0,
      (listRead.error ? listRead.error + '; ' : '') + (listSession.errors.length ? listSession.errors[0] + '; ' : '') +
        'as their readers read them: ' + listShown.join(', '));

    /* ---- the lines a conversation shows in place of messages ---- */

    // Every new match opens on "Say hello to <name>", a line of ours that
    // quotes the name, and nothing set the name apart: "Say hello to נועה ל."
    // drew the name's period first, at its right, where its reader starts.
    // Here somebody who liked this account is liked back, which makes a
    // conversation with nothing in it, and is given that name. Sam's seeded
    // match has nothing in it either, and his English heading is read from
    // the left, so a name set apart from the right fails as well. Each heading
    // is read with the name in its place (harness.quotedAsWritten).
    //
    // A conversation whose match ends while it is open says "<first name> is
    // no longer matched with you, …" in its place, and that quoted the name's
    // first word with nothing around it. A first word with a mark at its edge
    // showed it: for "נ. כהן", an initial and a surname, "נ." was drawn with
    // its period first. A second person who liked this account is liked back
    // and given that name, and their match is ended elsewhere, as another
    // tab ends it, with their conversation open.
    //
    // That first word is also all the new-matches strip shows under a new
    // match's face, and all "Who liked you" shows under a liker's on Premium,
    // each in a span that had no direction of its own, and both drew "נ."
    // with its period first. The second person is in the strip until their
    // match ends, as nobody has written to them. A third is liked back as
    // "J. Smith", whose "J." is read from the left, so a span set right to
    // left fails as well. The account goes on Premium, and two more people
    // who liked it are left waiting under the same two names, for the
    // panel. Each word is read on its own (harness.drawnAsWritten) before a
    // conversation is opened, while the list shows at both sizes. Last, the
    // third person's match is ended as the second's was, and the notice's
    // "J." is read from the left, so a notice that set the first word apart
    // right to left fails as well. In a session of its own, because matches
    // are made, two end and the plan changes.
    const INITIAL_NAME = 'נ. כהן';
    const LTR_INITIAL_NAME = 'J. Smith';
    const helloRead = { shown: [], ended: null, first: [] };
    const helloSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = helloSession.page;
      await h.signIn(p, ctx.base);
      const ids = await p.evaluate(async function (want) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const likers = window.ZC.SEED_INBOUND_LIKES.map(function (like) { return like.from; });
        const made = [];
        for (let i = 0; i < want.liked.length; i += 1) {
          made.push((await store.recordSwipe(me, likers[i], 'like')).matchId);
          await store.updateUser(likers[i], { displayName: want.liked[i] });
        }
        // The next ones are left waiting on an answer.
        for (let j = 0; j < want.waiting.length; j += 1) {
          await store.updateUser(likers[want.liked.length + j], { displayName: want.waiting[j] });
        }
        await store.updateUser(me, { plan: 'premium' });
        const sam = (await store.getMatches(me)).filter(function (m) { return /sam/.test(m.otherUid); })[0];
        return {
          made: made[0], ending: made[1], english: made[2],
          sam: sam.matchId, samName: (sam.other.displayName || '').trim()
        };
      }, { liked: [RTL_NAME, INITIAL_NAME, LTR_INITIAL_NAME], waiting: [INITIAL_NAME, LTR_INITIAL_NAME] });
      // Open a conversation nobody has written to, once its heading names who
      // it is with.
      const opened = async function (id, name) {
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        await p.locator('#match-list .match-row[data-match-id="' + id + '"]').click();
        await p.waitForFunction(function (want) {
          const line = document.querySelector('#chat-log .empty h3');
          return window.ZC.util.qs('m') === want.id && !!line &&
            line.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want.name) !== -1;
        }, { id: id, name: name }, { timeout: 5000 });
      };
      const heading = async function (label, id, name) {
        await opened(id, name);
        helloRead.shown.push({ label: label, drawn: await h.quotedAsWritten(p, '#chat-log .empty h3', name) });
      };
      await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#match-list .match-row[data-match-id="' + ids.ending + '"]', { timeout: 5000 });
      try {
        const words = [INITIAL_NAME.split(' ')[0], LTR_INITIAL_NAME.split(' ')[0]];
        const face = function (id) { return '#new-matches .new-match[data-match-id="' + id + '"] > span'; };
        await p.waitForSelector(face(ids.english), { timeout: 5000 });
        helloRead.first.push({ label: 'new match', drawn: await h.drawnAsWritten(p, face(ids.ending), words[0]) });
        helloRead.first.push({ label: 'English new match', drawn: await h.drawnAsWritten(p, face(ids.english), words[1]) });
        // A liker's face carries no id, and each of these first words is
        // under one face in the panel, so the face is found by it.
        await p.waitForFunction(function (wanted) {
          const spans = document.querySelectorAll('#likes-body .new-match > span');
          return wanted.every(function (word, i) {
            return Array.prototype.some.call(spans, function (span) {
              if (span.textContent !== word) return false;
              span.dataset.zcFirst = String(i);
              return true;
            });
          });
        }, words, { timeout: 5000 });
        helloRead.first.push({ label: 'who liked you', drawn: await h.drawnAsWritten(p, '#likes-body [data-zc-first="0"]', words[0]) });
        helloRead.first.push({ label: 'English who liked you', drawn: await h.drawnAsWritten(p, '#likes-body [data-zc-first="1"]', words[1]) });
      } catch (err) {
        // Its own check says so, and the others are left to their own reads.
        helloRead.firstError = String(err && err.message || err).split('\n')[0];
      }
      await heading('English heading', ids.sam, ids.samName);
      await heading('heading', ids.made, RTL_NAME);
      try {
        await opened(ids.ending, INITIAL_NAME);
        await p.evaluate(function (id) { return window.ZC.store.unmatch(id, window.ZC.auth.current.uid); }, ids.ending);
        await p.waitForSelector('#chat-ended p', { timeout: 5000 });
        helloRead.ended = await h.quotedAsWritten(p, '#chat-ended p', INITIAL_NAME.split(' ')[0]);
        // The English control: the "J. Smith" match is ended the same way,
        // with its conversation open, and "J." read from the left, so a
        // notice that set the first word apart right to left fails too.
        await opened(ids.english, LTR_INITIAL_NAME);
        await p.evaluate(function (id) { return window.ZC.store.unmatch(id, window.ZC.auth.current.uid); }, ids.english);
        await p.waitForSelector('#chat-ended p', { timeout: 5000 });
        helloRead.endedEnglish = await h.quotedAsWritten(p, '#chat-ended p', LTR_INITIAL_NAME.split(' ')[0]);
      } catch (err) {
        // Its own check says so, and the headings' is left to its own reads.
        helloRead.endedError = String(err && err.message || err).split('\n')[0];
      }
    } catch (err) {
      // The checks below say so, rather than the spec stopping here.
      helloRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await helloSession.context.close();
    }
    const helloShown = helloRead.shown.slice().sort(function (a, b) {
      return (readsAsTyped(a.drawn) ? 1 : 0) - (readsAsTyped(b.drawn) ? 1 : 0);
    }).map(function (one) {
      if (!one.drawn) return one.label + ' not drawn';
      return one.label + (one.drawn.ok ? ' ' : ' NOT ') + JSON.stringify(one.drawn.read) +
        (one.drawn.ok ? '' : ' in ' + JSON.stringify(one.drawn.lines.join(' / ')));
    });
    t.check('the heading of a conversation nobody has written to draws a name written right to left in its own direction, and an English name from the left as written',
      !helloRead.error && helloRead.shown.length === 2 && helloRead.shown.every(function (one) { return readsAsTyped(one.drawn); }) &&
        helloSession.errors.length === 0,
      (helloRead.error ? helloRead.error + '; ' : '') + (helloSession.errors.length ? helloSession.errors[0] + '; ' : '') +
        'as their readers read them: ' + helloShown.join(', '));
    const notice = helloRead.ended;
    const englishNotice = helloRead.endedEnglish;
    // Each notice as its reader reads it, the one not read as written first.
    const noticeShown = [{ label: 'the notice', drawn: notice }, { label: 'the English notice', drawn: englishNotice }]
      .sort(function (a, b) { return (readsAsTyped(a.drawn) ? 1 : 0) - (readsAsTyped(b.drawn) ? 1 : 0); })
      .map(function (one) {
        const drawn = one.drawn;
        if (!drawn) return one.label + ' not drawn';
        return one.label + (drawn.ok ? ' read ' : ' NOT ') + JSON.stringify(drawn.read) +
          (drawn.ok ? '' : ' in ' + JSON.stringify(drawn.lines.join(' / ')));
      });
    t.check('the notice in a conversation whose match has ended draws the first name it quotes in its own direction, an initial written right to left with its period where its reader ends, and an English initial from the left',
      !helloRead.error && !helloRead.endedError && readsAsTyped(notice) && readsAsTyped(englishNotice) && helloSession.errors.length === 0,
      (helloRead.error || helloRead.endedError ? (helloRead.error || helloRead.endedError) + '; ' : '') +
        (helloSession.errors.length ? helloSession.errors[0] + '; ' : '') + noticeShown.join(', '));
    const firstShown = helloRead.first.slice().sort(function (a, b) {
      return (readsAsTyped(a.drawn) ? 1 : 0) - (readsAsTyped(b.drawn) ? 1 : 0);
    }).map(function (one) {
      if (!one.drawn || !one.drawn.read.length) return one.label + ' not drawn';
      return one.label + (one.drawn.ok ? ' ' : ' NOT ') + JSON.stringify(one.drawn.read.join(' / '));
    });
    t.check('the new-matches strip and who liked you draw a first name in its own direction, an initial written right to left with its period where its reader ends, and an English initial from the left',
      !helloRead.error && !helloRead.firstError && helloRead.first.length === 4 &&
        helloRead.first.every(function (one) { return readsAsTyped(one.drawn); }) && helloSession.errors.length === 0,
      (helloRead.error || helloRead.firstError ? (helloRead.error || helloRead.firstError) + '; ' : '') +
        (helloSession.errors.length ? helloSession.errors[0] + '; ' : '') +
        'as their readers read them: ' + firstShown.join(', '));

    /* ---- the place somebody wrote, on their full card and in an opener ---- */

    // A match's full card shows the location label they wrote in a pill that
    // holds nothing else, and the pill took the page's left-to-right:
    // "תל אביב, Israel" read "Israel , תל אביב" from the right, where its
    // reader starts, at 390x844 and at 1280x800. Devin is given that label
    // and Sam "Washington, D.C.", their coordinates kept, and each pill is
    // read on its own (harness.drawnAsWritten), Sam's from the left, so
    // dir="rtl" in place of "auto" fails as well.
    //
    // A conversation nobody has written in offers openers, and the one that
    // quotes the place, "What’s the best thing about …?", read it "Israel ,
    // תל אביב" from the right at 1280x800, and "תל Israel , אביב" at
    // 390x844, where the line broke inside it. Somebody who liked this
    // account is liked back and given that label and no interests and no
    // bio, so the place is what the first opener is built from. The opener
    // is read with the place in its place (harness.quotedAsWritten), and then
    // sent, and read again in its bubble: the marks that set the place apart
    // go into the box with it. In a session of its own, because four
    // accounts are changed (the fourth for the check of a place written with
    // a tab in it, below).
    //
    // The full card's pill for their pronouns holds nothing else either.
    // Written right to left first and then in English, "היא / she" took the
    // page's left-to-right and read "she / היא" from the right, at 390x844
    // and at 1280x800. Devin is given "היא / she" and Sam "she / היא", and
    // each pill is read on its own, Sam's from the left, so dir="rtl" in
    // place of "auto" fails as well. Its reads have an error slot of their
    // own.
    const PLACE = 'תל אביב, Israel';
    const LTR_PLACE = 'Washington, D.C.';
    const PRONOUNS = ['היא / she', 'she / היא'];
    // The place written with a tab in it, and as the store keeps it.
    const TABBED_PLACE = 'תל אביב\t, Israel';
    const TABBED_KEPT = 'תל אביב , Israel';
    const placeRead = { pills: [], openers: [], pronouns: [] };
    const tabbedRead = {};
    const placeSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = placeSession.page;
      await h.signIn(p, ctx.base);
      const ids = await p.evaluate(async function (want) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const list = await store.getMatches(me);
        const devin = list.filter(function (m) { return /devin/.test(m.otherUid); })[0];
        const sam = list.filter(function (m) { return /sam/.test(m.otherUid); })[0];
        // A label with coordinates behind it, theirs where they have some.
        const placed = function (doc, label) {
          const at = (doc && doc.profile && doc.profile.location) || { lat: 47.6062, lng: -122.3321 };
          return { label: label, lat: at.lat, lng: at.lng };
        };
        await store.updateUser(devin.otherUid, { profile: { location: placed(devin.other, want.place) } });
        await store.updateUser(sam.otherUid, { profile: { location: placed(sam.other, want.ltrPlace) } });
        await store.updateUser(devin.otherUid, { profile: { pronouns: want.pronouns[0] } });
        await store.updateUser(sam.otherUid, { profile: { pronouns: want.pronouns[1] } });
        const liker = window.ZC.SEED_INBOUND_LIKES[0].from;
        const made = (await store.recordSwipe(me, liker, 'like')).matchId;
        await store.updateUser(liker, {
          profile: { interests: [], bio: '', location: placed(await store.getUser(liker), want.place) }
        });
        const tabbed = window.ZC.SEED_INBOUND_LIKES[1].from;
        const madeTabbed = (await store.recordSwipe(me, tabbed, 'like')).matchId;
        await store.updateUser(tabbed, {
          profile: { interests: [], bio: '', location: placed(await store.getUser(tabbed), want.tabbedPlace) }
        });
        return { devin: devin.matchId, sam: sam.matchId, made: made, tabbed: madeTabbed };
      }, { place: PLACE, ltrPlace: LTR_PLACE, pronouns: PRONOUNS, tabbedPlace: TABBED_PLACE });
      const open = async function (id) {
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        await p.locator('#match-list .match-row[data-match-id="' + id + '"]').click();
        await p.waitForFunction(function (want) {
          return !document.getElementById('chat').classList.contains('hidden') && window.ZC.util.qs('m') === want;
        }, id);
      };
      // The pills on their full card that hold `label` and `pronouns`, each
      // read on its own.
      const pill = async function (id, label, pronouns) {
        await open(id);
        await p.click('#chat-menu');
        await h.clickModalAction(p, 'View profile');
        await p.waitForSelector('.modal-backdrop .swipe-card');
        try {
          const taggedPronouns = await p.evaluate(function (want) {
            const node = Array.prototype.filter.call(document.querySelectorAll('.modal-backdrop .swipe-card .pill'),
              function (one) { return one.textContent === want; })[0];
            if (node) node.dataset.zcPronouns = '1';
            return !!node;
          }, pronouns);
          placeRead.pronouns.push(taggedPronouns
            ? await h.drawnAsWritten(p, '.modal-backdrop [data-zc-pronouns="1"]', pronouns) : null);
        } catch (err) {
          // Its own check says so, and the others are left to their own reads.
          placeRead.pronounsError = placeRead.pronounsError || String(err && err.message || err).split('\n')[0];
        }
        const tagged = await p.evaluate(function (want) {
          const node = Array.prototype.filter.call(document.querySelectorAll('.modal-backdrop .swipe-card .pill'),
            function (one) { return one.textContent === want; })[0];
          if (node) node.dataset.zcPlace = '1';
          return !!node;
        }, label);
        placeRead.pills.push(tagged ? await h.drawnAsWritten(p, '.modal-backdrop [data-zc-place="1"]', label) : null);
        // As in the check of the full card above, the Close is pressed once
        // the half second has passed (h.waitOutRun).
        await h.waitOutRun(p);
        await h.clickModalAction(p, 'Close');
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
      };
      await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#match-list .match-row[data-match-id="' + ids.made + '"]', { timeout: 5000 });
      try {
        await pill(ids.devin, PLACE, PRONOUNS[0]);
        await pill(ids.sam, LTR_PLACE, PRONOUNS[1]);
      } catch (err) {
        // Its own check says so, and the opener's is left to its own reads.
        placeRead.pillError = String(err && err.message || err).split('\n')[0];
      }
      await open(ids.made);
      const offered = await p.waitForFunction(function (want) {
        return Array.prototype.some.call(document.querySelectorAll('#chat-log .icebreaker'), function (node) {
          if (node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) === -1) return false;
          node.dataset.zcPlace = '1';
          return true;
        });
      }, PLACE, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      placeRead.openers.push(offered ? await h.quotedAsWritten(p, '#chat-log .icebreaker[data-zc-place="1"]', PLACE) : null);
      if (offered) {
        await p.click('#chat-log .icebreaker[data-zc-place="1"]');
        await p.click('#chat-send');
        const sent = await p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .msg-me .msg-text'), function (node) {
            if (node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) === -1) return false;
            node.dataset.zcPlace = '1';
            return true;
          });
        }, PLACE, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        placeRead.openers.push(sent ? await h.quotedAsWritten(p, '#chat-log .msg-text[data-zc-place="1"]', PLACE) : null);
      }
      // The place written with a tab in it: the opener that quotes it, as
      // the store keeps it or as it was written, is sent, and its bubble
      // read (see the check of it below).
      try {
        await open(ids.tabbed);
        const want = { kept: TABBED_KEPT, typed: TABBED_PLACE };
        tabbedRead.offered = await p.waitForFunction(function (place) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .icebreaker'), function (node) {
            const text = node.textContent.replace(/[\u2066-\u2069]/g, '');
            if (text.indexOf(place.kept) === -1 && text.indexOf(place.typed) === -1) return false;
            node.dataset.zcTabbed = '1';
            return true;
          });
        }, want, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        if (tabbedRead.offered) {
          await p.click('#chat-log .icebreaker[data-zc-tabbed="1"]');
          await p.click('#chat-send');
          tabbedRead.held = await p.waitForFunction(function (place) {
            const node = Array.prototype.filter.call(document.querySelectorAll('#chat-log .msg-me .msg-text'), function (one) {
              const text = one.textContent.replace(/[\u2066-\u2069]/g, '');
              return text.indexOf(place.kept) !== -1 || text.indexOf(place.typed) !== -1;
            })[0];
            if (!node) return null;
            node.dataset.zcTabbed = '1';
            return node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(place.kept) !== -1 ? place.kept : place.typed;
          }, want, { timeout: 5000 }).then(function (handle) { return handle.jsonValue(); }, function () { return null; });
          tabbedRead.drawn = tabbedRead.held
            ? await h.quotedAsWritten(p, '#chat-log .msg-text[data-zc-tabbed="1"]', tabbedRead.held) : null;
        }
      } catch (err) {
        // Its own check says so, and the others are left to their own reads.
        tabbedRead.error = String(err && err.message || err).split('\n')[0];
      }
    } catch (err) {
      // The checks below say so, rather than the spec stopping here.
      placeRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await placeSession.context.close();
    }
    t.check('a match\'s full card draws the location label in its own direction: a Hebrew one read from the right, an English one from the left',
      !placeRead.error && !placeRead.pillError && placeRead.pills.length === 2 && placeRead.pills.every(readsAsTyped) &&
        placeSession.errors.length === 0,
      (placeRead.error || placeRead.pillError ? (placeRead.error || placeRead.pillError) + '; ' : '') +
        (placeSession.errors.length ? placeSession.errors[0] + '; ' : '') +
        placeRead.pills.map(function (drawn, i) {
          return (readsAsTyped(drawn) ? '' : 'NOT ') + shown(drawn) + (i ? ' from the left' : ' from the right');
        }).join(', '));
    // A full card that did not open leaves its pronouns unread too, and the
    // reason is the place pills' error.
    const pronounsWhy = placeRead.error || placeRead.pronounsError ||
      (placeRead.pronouns.length < 2 ? placeRead.pillError : null);
    t.check('and a match\'s full card draws the pronouns in their own direction: written right to left first, read from the right, and left to right first, from the left',
      !placeRead.error && !placeRead.pronounsError && placeRead.pronouns.length === 2 &&
        placeRead.pronouns.every(readsAsTyped) && placeSession.errors.length === 0,
      (pronounsWhy ? pronounsWhy + '; ' : '') + (placeSession.errors.length ? placeSession.errors[0] + '; ' : '') +
        placeRead.pronouns.map(function (drawn, i) {
          return (readsAsTyped(drawn) ? '' : 'NOT ') + shown(drawn) + (i ? ' from the left' : ' from the right');
        }).join(', '));
    t.check('an opener in a conversation nobody has written in draws the place it quotes in its own direction, in its place, and so does its bubble once it is sent',
      !placeRead.error && placeRead.openers.length === 2 && placeRead.openers.every(readsAsTyped) &&
        placeSession.errors.length === 0,
      (placeRead.error ? placeRead.error + '; ' : '') + (placeSession.errors.length ? placeSession.errors[0] + '; ' : '') +
        ['the opener', 'its bubble'].map(function (label, i) {
          const drawn = placeRead.openers[i];
          if (!drawn) return label + ' not drawn';
          return label + (drawn.ok ? ' ' : ' NOT ') + JSON.stringify(drawn.read);
        }).join(', '));
    // And a place written with a tab in it. A tab separates segments of a
    // line, and Unicode puts it back at the level of its paragraph, inside an
    // isolate or not. Where white space is collapsed, as in the opener
    // offered, it is drawn as a space and moved nothing, but a bubble keeps
    // white space as written (.msg-text), and there the place the opener
    // quoted, once sent, was split in two at the tab: "תל אביב" then a tab
    // and ", Israel" read ", Israel תל אביב" from the right at 1280x800, and
    // "תל , Israel אביב" at 390x844, where the line broke inside it. The store
    // keeps a space for a tab (ZC.util.withoutDirectionControls). A second
    // person who liked this account is liked back in the session above and
    // given that place, and the opener that quotes it is sent. Its bubble is
    // read with the place as it holds it, in its place
    // (harness.quotedAsWritten), which takes a tab for a space, so only the
    // order of its words tells the two apart.
    const tabbedWhy = placeRead.error || tabbedRead.error ||
      (tabbedRead.offered === false ? 'no opener quoted the place' : (tabbedRead.offered && !tabbedRead.held ? 'the opener was not sent' : null));
    t.check('and the bubble of an opener that quotes a place written with a tab in it draws the place in its own direction once it is sent, where white space is kept as written',
      !tabbedWhy && !!tabbedRead.drawn && tabbedRead.drawn.ok && placeSession.errors.length === 0,
      (tabbedWhy ? tabbedWhy + '; ' : '') + (placeSession.errors.length ? placeSession.errors[0] + '; ' : '') +
        (tabbedRead.drawn
          ? 'its bubble' + (tabbedRead.drawn.ok ? ' ' : ' NOT ') + JSON.stringify(tabbedRead.drawn.read) +
            ', the place ' + (tabbedRead.held === TABBED_KEPT ? 'as the store keeps it' : 'with its tab')
          : 'its bubble not drawn'));

    /* ---- the marks of an opener's place, kept paired in the box ---- */

    // The marks that set the place apart are text in the box, and nobody sees
    // them. Measured on the commit before the box kept them paired, in the
    // demo, an ordinary edit could take one of the pair and leave the other,
    // and the opener went out with the place's isolate open, its bubble and
    // its list row's preview drawn out of order at 1280x800 and at 390x844.
    // With the caret at the end of the opener, a Backspace past the "?" took
    // the U+2069 after the place, which showed nothing, and a "!" typed then
    // went inside the place's isolate: the bubble read "What’s the best thing
    // about ! Israel , אביב תל" from the left at 1280x800, and "What’s the
    // best thing about תל / ! Israel , אביב" at 390x844, where the line broke
    // inside the place, and the row read "What’s the best thing about !
    // Israel , אביב תל" at both sizes, before the bubble and the row closed
    // what a message leaves open. With the caret just after that U+2069,
    // before the "?", a Backspace took it and nothing else, and the bubble
    // read "What’s the best thing about Israel ? I keep meaning to visit ,
    // אביב תל ." from the left at 1280x800, the rest of the opener inside the
    // place; a double-click on "Israel", which selected the word and the
    // U+2069, with "Haifa" typed over it, read "What’s the best thing about
    // Haifa ? I keep meaning to visit , אביב תל ."; and Ctrl+Backspace there
    // took "Israel" and the mark, and "Haifa" typed then went out the same
    // way. The box now keeps the pair (keepMarksPaired in matches.js): a
    // Backspace next to a mark takes the character past it, so the press
    // shows, an edit over a selection keeps a mark whose partner stays, a
    // word deleted with its mark has the mark put back, and a letter typed
    // against the place's word goes inside its marks while a "!" goes after
    // them.
    //
    // Somebody who liked this account is liked back and given that place and
    // no interests and no bio, and so are six more, in a session of its own:
    // a conversation for each edit, and one for a message written past the
    // composer (below). The opener is put in the box, the edit is made with
    // key presses (the caret placed with setSelectionRange first, as a click
    // or the arrow keys would put it) or a real double-click, and the message
    // is sent. Its bubble is read with the place as the edit left it in its
    // place, and the rest of the line after it (harness.quotedAsWritten). The
    // first conversation's row is read too, from the list, which at 390x844
    // is hidden while a conversation is open.
    //
    // A line break typed inside the place, Shift+Enter after "תל אביב,", is
    // left where it was typed, inside the place's marks, and the last of
    // those conversations has its row read: the row lays its preview out on
    // one line and draws the line break as a space, so the place's isolate,
    // closed on the next line, is closed there, and the place must read in
    // its own direction. Closed at the line feed, as the bubble's lines
    // are, the row read "What’s the best thing about אביב תל , Israel ? I
    // keep meaning to visit ." from the left at both sizes.
    //
    // Two messages are written past the composer, by the other person's
    // client straight into the demo store, as one that did not keep the pair
    // could still store them, and the bubble and the row close what is left
    // open (ZC.util.withIsolatesClosed). "What’s the best thing about" then
    // U+2068 and "תל אביב, Israel!", with nothing to close it, must draw the
    // place in its own direction and the "!" after it, in its bubble and its
    // row: left open, both read "What’s the best thing about ! Israel , אביב
    // תל" from the left at 1280x800. And an isolate left open in front of
    // every letter of its line is taken out rather than closed: closed after
    // the last letter, it left the line nothing outside it with a direction,
    // and "תל אביב, Israel!" with U+2068 in front of it read "! תל אביב ,
    // Israel" from the right at both sizes; its bubble is read as a quote
    // that is the whole line, from the right.
    const EDITED_PLACE = 'תל אביב, Israel';
    const OPEN_LINE = 'תל אביב, Israel!';
    const LEFT_OPEN = 'What’s the best thing about \u2068' + OPEN_LINE;
    const BROKEN_PLACE = 'תל אביב,\n Israel';
    const marked = function (text) {
      return typeof text === 'string' ? JSON.stringify(text.replace(/\u2068/g, '[U+2068]').replace(/\u2069/g, '[U+2069]')) : 'nothing';
    };
    const editRead = {};
    const edits = {};
    const editSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = editSession.page;
      await h.signIn(p, ctx.base);
      const made = await p.evaluate(async function (place) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const out = [];
        for (let i = 0; i < 7; i += 1) {
          const liker = window.ZC.SEED_INBOUND_LIKES[i].from;
          const id = (await store.recordSwipe(me, liker, 'like')).matchId;
          const doc = await store.getUser(liker);
          const at = (doc && doc.profile && doc.profile.location) || { lat: 47.6062, lng: -122.3321 };
          await store.updateUser(liker, {
            profile: { interests: [], bio: '', location: { label: place, lat: at.lat, lng: at.lng } }
          });
          out.push({ id: id, liker: liker });
        }
        return out;
      }, EDITED_PLACE);
      const rowOf = function (match) {
        return '#match-list .match-row[data-match-id="' + match.id + '"] .match-row-preview';
      };
      // The opener that quotes the place, put in the box of `match`'s
      // conversation, `edit` made, and what the box then holds sent and read.
      const sendEdited = async function (match, place, edit) {
        const read = {};
        await p.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(match.id), { waitUntil: 'domcontentloaded' });
        read.offered = await p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .icebreaker'), function (node) {
            if (node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) === -1) return false;
            node.dataset.zcEdited = '1';
            return true;
          });
        }, EDITED_PLACE, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        if (!read.offered) return read;
        await p.click('#chat-log .icebreaker[data-zc-edited="1"]');
        const opener = await p.inputValue('#chat-input');
        await edit(opener, read);
        read.typed = await p.inputValue('#chat-input');
        await p.click('#chat-send');
        read.sent = await p.waitForFunction(function () {
          const node = document.querySelector('#chat-log .msg-me .msg-text');
          if (node) node.dataset.zcEdited = '1';
          return !!node;
        }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        read.bubble = read.sent ? await h.quotedAsWritten(p, '#chat-log .msg-text[data-zc-edited="1"]', place) : null;
        return read;
      };
      const caretAt = async function (at) {
        await p.evaluate(function (where) {
          const box = document.getElementById('chat-input');
          box.focus();
          box.setSelectionRange(where, where);
        }, at);
      };
      const pastTheQuestion = async function (opener) {
        await caretAt(opener.length);
        const presses = opener.length - opener.indexOf('?') + 1;
        for (let i = 0; i < presses; i += 1) await p.keyboard.press('Backspace');
      };
      const guarded = async function (name, run) {
        try {
          edits[name] = await run();
        } catch (err) {
          // Its own check says so, and the others are left to their own reads.
          edits[name] = { error: String(err && err.message || err).split('\n')[0] };
        }
      };

      // Backspace past the "?" and once more, then a "!".
      await guarded('lead', function () {
        return sendEdited(made[0], 'תל אביב, Israe', async function (opener, read) {
          await pastTheQuestion(opener);
          read.pressed = await p.inputValue('#chat-input');
          await p.keyboard.type('!');
        });
      });
      if (edits.lead.sent) {
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        edits.lead.listed = await p.waitForFunction(function (args) {
          const node = document.querySelector(args.row);
          return !!node && node.getBoundingClientRect().width > 0 &&
            node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(args.want) !== -1;
        }, { row: rowOf(made[0]), want: 'תל אביב, Israe!' }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        edits.lead.row = edits.lead.listed ? await h.quotedAsWritten(p, rowOf(made[0]), 'תל אביב, Israe') : null;
      }
      // The same, with the "l" that press took typed back before the "!".
      await guarded('retyped', function () {
        return sendEdited(made[1], EDITED_PLACE, async function (opener) {
          await pastTheQuestion(opener);
          await p.keyboard.type('l!');
        });
      });
      // A real double-click on "Israel", where the box draws it: a copy of
      // the box with its style, the word's rectangle measured there.
      await guarded('doubled', function () {
        return sendEdited(made[2], 'תל אביב, Haifa', async function (opener, read) {
          const from = opener.indexOf('Israel');
          const point = await p.evaluate(function (args) {
            const box = document.getElementById('chat-input');
            const styles = getComputedStyle(box);
            const rect = box.getBoundingClientRect();
            const copy = document.createElement('div');
            ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'paddingTop', 'paddingRight',
              'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
              'boxSizing', 'direction', 'unicodeBidi', 'textAlign', 'wordSpacing', 'tabSize', 'textIndent', 'textTransform',
              'overflowWrap', 'wordBreak'].forEach(function (key) { copy.style[key] = styles[key]; });
            copy.style.position = 'fixed';
            copy.style.left = rect.left + 'px';
            copy.style.top = (rect.top - box.scrollTop) + 'px';
            copy.style.width = rect.width + 'px';
            copy.style.whiteSpace = 'pre-wrap';
            copy.style.borderStyle = 'solid';
            copy.style.borderColor = 'transparent';
            copy.style.visibility = 'hidden';
            copy.setAttribute('dir', box.getAttribute('dir') || 'auto');
            const text = document.createTextNode(box.value);
            copy.appendChild(text);
            document.body.appendChild(copy);
            const range = document.createRange();
            range.setStart(text, args.from);
            range.setEnd(text, args.to);
            const word = range.getBoundingClientRect();
            copy.remove();
            return { x: word.left + word.width / 2, y: word.top + word.height / 2 };
          }, { from: from, to: from + 'Israel'.length });
          await p.mouse.dblclick(point.x, point.y);
          read.picked = await p.evaluate(function () {
            const box = document.getElementById('chat-input');
            return box.value.slice(box.selectionStart, box.selectionEnd);
          });
          await p.keyboard.type('Haifa');
        });
      });
      // Backspace with the caret just after the U+2069, before the "?".
      await guarded('pressed', function () {
        return sendEdited(made[3], 'תל אביב, Israe', async function (opener, read) {
          await caretAt(opener.indexOf('\u2069') + 1);
          await p.keyboard.press('Backspace');
          read.pressed = await p.inputValue('#chat-input');
        });
      });
      // Ctrl+Backspace there, then "Haifa".
      await guarded('worded', function () {
        return sendEdited(made[4], 'תל אביב, Haifa', async function (opener, read) {
          await caretAt(opener.indexOf('\u2069') + 1);
          await p.keyboard.press('Control+Backspace');
          read.pressed = await p.inputValue('#chat-input');
          await p.keyboard.type('Haifa');
        });
      });
      // Shift+Enter with the caret after "תל אביב,", inside the place: the
      // line break goes inside, and the place's isolate is closed on the
      // next line. Its row is read from the list, as the lead's is.
      await guarded('broken', function () {
        return sendEdited(made[6], BROKEN_PLACE, async function (opener) {
          await caretAt(opener.indexOf(',') + 1);
          await p.keyboard.press('Shift+Enter');
        });
      });
      if (edits.broken.sent) {
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        edits.broken.listed = await p.waitForFunction(function (args) {
          const node = document.querySelector(args.row);
          return !!node && node.getBoundingClientRect().width > 0 &&
            node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(args.want) !== -1;
        }, { row: rowOf(made[6]), want: BROKEN_PLACE }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        edits.broken.row = edits.broken.listed ? await h.quotedAsWritten(p, rowOf(made[6]), BROKEN_PLACE) : null;
      }

      // Written past the composer: the opener as the box once sent it after
      // the lead's presses, left open after the place.
      try {
        await p.evaluate(async function (args) {
          await window.ZC.store.sendMessage(args.made, args.liker, args.text);
        }, { made: made[5].id, liker: made[5].liker, text: LEFT_OPEN });
        await p.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(made[5].id), { waitUntil: 'domcontentloaded' });
        editRead.leftOpen = await p.waitForFunction(function (want) {
          const node = document.querySelector('#chat-log .msg-them .msg-text');
          if (!node || node.textContent.replace(/[\u2066-\u2069]/g, '') !== want) return false;
          node.dataset.zcLeftOpen = '1';
          return true;
        }, LEFT_OPEN.replace(/\u2068/g, ''), { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        editRead.leftOpenBubble = editRead.leftOpen
          ? await h.quotedAsWritten(p, '#chat-log .msg-text[data-zc-left-open="1"]', EDITED_PLACE) : null;
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        editRead.leftOpenListed = await p.waitForFunction(function (args) {
          const node = document.querySelector(args.row);
          return !!node && node.getBoundingClientRect().width > 0 &&
            node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(args.want) !== -1;
        }, { row: rowOf(made[5]), want: OPEN_LINE }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        editRead.leftOpenRow = editRead.leftOpenListed ? await h.quotedAsWritten(p, rowOf(made[5]), EDITED_PLACE) : null;
      } catch (err) {
        editRead.leftOpenError = String(err && err.message || err).split('\n')[0];
      }
      // The line that opens with an isolate left open, from the other side.
      try {
        await p.evaluate(async function (args) {
          await window.ZC.store.sendMessage(args.made, args.liker, '\u2068' + args.line);
        }, { made: made[0].id, liker: made[0].liker, line: OPEN_LINE });
        await p.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(made[0].id), { waitUntil: 'domcontentloaded' });
        editRead.arrived = await p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .msg-them .msg-text'), function (node) {
            if (node.textContent.replace(/[\u2066-\u2069]/g, '') !== want) return false;
            node.dataset.zcOpenLine = '1';
            return true;
          });
        }, OPEN_LINE, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        editRead.line = editRead.arrived
          ? await h.quotedAsWritten(p, '#chat-log .msg-text[data-zc-open-line="1"]', OPEN_LINE) : null;
      } catch (err) {
        editRead.lineError = String(err && err.message || err).split('\n')[0];
      }
    } catch (err) {
      // The checks below say so, rather than the spec stopping here.
      editRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await editSession.context.close();
    }
    const fromTheLeft = function (drawn) {
      return drawn ? (drawn.ok ? '' : 'NOT ') + JSON.stringify(drawn.lines.join(' / ')) : 'not drawn';
    };
    const editWhy = function (read) {
      if (editRead.error) return editRead.error;
      if (!read) return 'not edited';
      if (read.error) return read.error;
      if (read.offered === false) return 'no opener quoted the place';
      if (!read.sent) return 'the message was not sent';
      return null;
    };
    const editCheck = function (name, title, holds, said) {
      const read = edits[name];
      const why = editWhy(read);
      t.check(title, !why && holds(read) && editSession.errors.length === 0,
        (why ? why + '; ' : '') + (editSession.errors.length ? editSession.errors[0] + '; ' : '') +
          (said ? said(read) : 'its bubble from the left ' + fromTheLeft(read && read.bubble)) +
          (read && read.pressed !== undefined ? '; the box after the press ' + marked(read.pressed) : '') +
          (read && read.picked !== undefined ? '; the double-click selected ' + marked(read.picked) : '') +
          (read && read.typed !== undefined ? '; the box sent ' + marked(read.typed) : ''));
    };
    const PRESSED_PAST = 'What’s the best thing about \u2068תל אביב, Israe\u2069';
    editCheck('lead', 'an opener with a Backspace past its "?" and one press more, which takes the place\'s last letter where it took the mark that closes the place, and a "!" typed, draws the place in its own direction in its bubble, and the "!" after it, where it was typed',
      function (read) { return read.pressed === PRESSED_PAST && readsAsTyped(read.bubble); });
    editCheck('lead', 'and the list row\'s preview of that message reads the same way',
      function (read) { return read.pressed === PRESSED_PAST && readsAsTyped(read.row); },
      function (read) {
        return (read && read.listed === false ? 'the list showed no row with the message; ' : '') +
          'its preview from the left ' + fromTheLeft(read && read.row);
      });
    editCheck('retyped', 'and with the letter that press took typed back before the "!", the letter joins the place inside its marks and the "!" goes after them: its bubble draws "תל אביב, Israel" in its own direction and the "!" after it',
      function (read) { return read.typed === 'What’s the best thing about \u2068' + EDITED_PLACE + '\u2069!' && readsAsTyped(read.bubble); });
    editCheck('doubled', 'an opener with "Israel" double-clicked in the box, which selects the word and the mark that closes the place, and "Haifa" typed over it, is sent with the place closed after "Haifa", its bubble drawing "תל אביב, Haifa" in its own direction and the rest of the opener after it',
      function (read) {
        return read.typed === 'What’s the best thing about \u2068תל אביב, Haifa\u2069? I keep meaning to visit.' && readsAsTyped(read.bubble);
      });
    editCheck('pressed', 'a Backspace with the caret just after the mark that closes the place takes the place\'s last letter, which shows, and keeps the mark: sent, the opener\'s bubble draws "תל אביב, Israe" in its own direction and the rest of the opener after it',
      function (read) {
        return read.pressed === PRESSED_PAST + '? I keep meaning to visit.' && readsAsTyped(read.bubble);
      });
    editCheck('worded', 'Ctrl+Backspace there takes "Israel" and has the mark put back, and "Haifa" typed then is sent inside the place: its bubble draws "תל אביב, Haifa" in its own direction and the rest of the opener after it',
      function (read) {
        return read.pressed === 'What’s the best thing about \u2068תל אביב, \u2069? I keep meaning to visit.' && readsAsTyped(read.bubble);
      });
    editCheck('broken', 'an opener with a line break typed inside the place, Shift+Enter after "תל אביב,", has its list row draw the place in its own direction, the line break as a space, where the place\'s isolate is closed on the next line',
      function (read) {
        return read.typed === 'What’s the best thing about \u2068' + BROKEN_PLACE + '\u2069? I keep meaning to visit.' && readsAsTyped(read.row);
      },
      function (read) {
        return (read && read.listed === false ? 'the list showed no row with the message; ' : '') +
          'its preview from the left ' + fromTheLeft(read && read.row);
      });
    const leftOpenWhy = editRead.error || editRead.leftOpenError || (editRead.leftOpen === false ? 'the message did not arrive' : null);
    t.check('a message written past the composer that leaves the place\'s isolate open after its last letter, "What’s the best thing about" then U+2068 and "תל אביב, Israel!", draws the place in its own direction in its bubble and the "!" after it',
      !leftOpenWhy && readsAsTyped(editRead.leftOpenBubble) && editSession.errors.length === 0,
      (leftOpenWhy ? leftOpenWhy + '; ' : '') + (editSession.errors.length ? editSession.errors[0] + '; ' : '') +
        'its bubble from the left ' + fromTheLeft(editRead.leftOpenBubble));
    const leftOpenRowWhy = leftOpenWhy || (editRead.leftOpen && !editRead.leftOpenListed ? 'the list showed no row with the message' : null);
    t.check('and its list row\'s preview reads the same way',
      !leftOpenRowWhy && readsAsTyped(editRead.leftOpenRow) && editSession.errors.length === 0,
      (leftOpenRowWhy ? leftOpenRowWhy + '; ' : '') + (editSession.errors.length ? editSession.errors[0] + '; ' : '') +
        'its preview from the left ' + fromTheLeft(editRead.leftOpenRow));
    const lineWhy = editRead.error || editRead.lineError || (editRead.arrived === false ? 'the message did not arrive' : null);
    t.check('a message that leaves an isolate open in front of every letter of its line, written past the composer, is drawn in its own direction: "תל אביב, Israel!" reads as written from the right, its "!" last',
      !lineWhy && readsAsTyped(editRead.line) && editSession.errors.length === 0,
      (lineWhy ? lineWhy + '; ' : '') + (editSession.errors.length ? editSession.errors[0] + '; ' : '') +
        'its bubble from the left ' + fromTheLeft(editRead.line));

    /* ---- what is typed next to the place's marks, and a word delete undone ---- */

    // The marks show nothing, and the caret on either side of one is drawn
    // in the same place: in the demo's box at 1280x800, the caret just before
    // or just after the place's U+2068 was drawn at the place's left edge,
    // right after "about ", and just before or just after its U+2069 at its
    // right edge, before the "?". Measured before the changes below, at
    // 1280x800 and at 390x844, the box put what was typed there on the wrong
    // side of a mark. "living in " typed with the caret just before the
    // U+2068, where a click just right of the space after "about" puts it,
    // went inside the place, which then took its direction from the "l": the
    // bubble read "What’s the best thing about living in אביב תל , Israel ? I
    // keep meaning to / visit ." from the left at 1280x800, and the row
    // "What’s the best thing about living in אביב תל , Israel ? I keep
    // meaning to visit ." at both sizes; so it did with the caret just after
    // the U+2068, one ArrowRight on, where a click on the left edge of a
    // place that is "תל אביב" puts it too. A space typed with the caret just
    // before the U+2069 of a place that is "תל אביב" went after the U+2069,
    // and "יפו" typed next with it: "What’s the best thing about אביב תל יפו
    // ? I keep meaning to visit ." in the bubble and the row at 1280x800. A
    // "?" typed over ", Israel", its U+2069 and the rest of the opener,
    // selected with Ctrl+Shift+End from the comma, went in front of the
    // U+2069 and was drawn in front of the place, "What’s the best thing
    // about ? אביב תל" in the bubble and the row at 1280x800. And with
    // Ctrl+Backspace just after the U+2069, the mark the box put back was a
    // step to undo of its own: one Ctrl+Z took back only that, and left the
    // U+2068 with nothing to close it, and the box Backspaced from its end
    // then came down to that mark alone, which no Backspace or Delete took,
    // its counter at "1 / 1000" and Send on.
    //
    // The box now puts a letter typed against the place's first word inside
    // the marks only when it is written in the place's direction, leaves a
    // space where the caret is and lets the word typed next decide, puts
    // punctuation outside, makes a word delete and the mark put back one step
    // to undo, and lets a press take a mark with no partner
    // (ZC.util.typedNextToIsolates, editKeepingIsolates and pressPastIsolates,
    // and mendMarks in matches.js). Seven more people are liked back, in a
    // session of their own, and given a place, "תל אביב" for one and "תל
    // אביב, Israel" for the rest. In five conversations an edit is made as
    // above and sent, and its bubble read, and for three of them its row.
    // " and the beach" typed with the caret just before the U+2069 must
    // follow the place, as it did before this: kept inside with the space,
    // it was drawn "What’s the best thing about Israel and the beach , אביב
    // תל ? I keep / meaning to visit ." from the left at 1280x800. In the
    // other two the box is read and nothing is sent. A mark with no partner
    // gets into the box there the way a paste brings one: "Israel"
    // double-clicked, which selects the word and its U+2069, cut and pasted
    // back puts both back in front of the U+2069 the box kept.
    const TYPED_PLACE = 'תל אביב';
    const typedEdits = {};
    const typedRead = {};
    const typedSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = typedSession.page;
      await h.signIn(p, ctx.base);
      const places = [EDITED_PLACE, EDITED_PLACE, TYPED_PLACE, EDITED_PLACE, EDITED_PLACE, EDITED_PLACE, EDITED_PLACE];
      const made = await p.evaluate(async function (labels) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const out = [];
        for (let i = 0; i < labels.length; i += 1) {
          const liker = window.ZC.SEED_INBOUND_LIKES[i].from;
          const id = (await store.recordSwipe(me, liker, 'like')).matchId;
          const doc = await store.getUser(liker);
          const at = (doc && doc.profile && doc.profile.location) || { lat: 47.6062, lng: -122.3321 };
          await store.updateUser(liker, {
            profile: { interests: [], bio: '', location: { label: labels[i], lat: at.lat, lng: at.lng } }
          });
          out.push({ id: id, liker: liker });
        }
        return out;
      }, places);
      const rowOf = function (match) {
        return '#match-list .match-row[data-match-id="' + match.id + '"] .match-row-preview';
      };
      const caretAt = async function (at) {
        await p.evaluate(function (where) {
          const box = document.getElementById('chat-input');
          box.focus();
          box.setSelectionRange(where, where);
        }, at);
      };
      const boxNow = function () {
        return p.evaluate(function () {
          const box = document.getElementById('chat-input');
          return { value: box.value, sendOff: document.getElementById('chat-send').disabled };
        });
      };
      // The opener that quotes `place`, put in the box of `match`'s
      // conversation, `edit` made, and, for `quote`, what the box then holds
      // sent and its bubble read with `quote` as the place.
      const typedEdit = async function (match, place, edit, quote) {
        const read = {};
        await p.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(match.id), { waitUntil: 'domcontentloaded' });
        read.offered = await p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .icebreaker'), function (node) {
            if (node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) === -1) return false;
            node.dataset.zcTyped = '1';
            return true;
          });
        }, place, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        if (!read.offered) return read;
        await p.click('#chat-log .icebreaker[data-zc-typed="1"]');
        read.opener = await p.inputValue('#chat-input');
        await edit(read.opener, read);
        read.typed = await p.inputValue('#chat-input');
        if (!quote) return read;
        await p.click('#chat-send');
        read.sent = await p.waitForFunction(function () {
          const node = document.querySelector('#chat-log .msg-me .msg-text');
          if (node) node.dataset.zcTyped = '1';
          return !!node;
        }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        read.bubble = read.sent ? await h.quotedAsWritten(p, '#chat-log .msg-text[data-zc-typed="1"]', quote) : null;
        return read;
      };
      // The row of a conversation whose message was just sent, read from the
      // list, which at 390x844 is hidden while a conversation is open.
      const typedRow = async function (match, read, quote) {
        if (!read.sent) return;
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        const want = read.typed.replace(/[\u2066-\u2069]/g, '');
        read.listed = await p.waitForFunction(function (args) {
          const node = document.querySelector(args.row);
          return !!node && node.getBoundingClientRect().width > 0 &&
            node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(args.want) !== -1;
        }, { row: rowOf(match), want: want }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        read.row = read.listed ? await h.quotedAsWritten(p, rowOf(match), quote) : null;
      };
      // Backspace pressed from the end of the box five times more than it
      // holds characters, a mark that shows nothing counted among them, and
      // then Delete three times from its start.
      const backspacedAway = async function (read) {
        const length = (await p.inputValue('#chat-input')).length;
        await caretAt(length);
        for (let i = 0; i < length + 5; i += 1) await p.keyboard.press('Backspace');
        read.emptied = await boxNow();
        await p.evaluate(function () {
          const box = document.getElementById('chat-input');
          box.setSelectionRange(0, 0);
        });
        for (let i = 0; i < 3; i += 1) await p.keyboard.press('Delete');
        read.deleted = await boxNow();
      };
      const guarded = async function (name, run) {
        try {
          typedEdits[name] = await run();
        } catch (err) {
          // Its own check says so, and the others are left to their own reads.
          typedEdits[name] = { error: String(err && err.message || err).split('\n')[0] };
        }
      };

      // "living in " with the caret just before the U+2068.
      await guarded('living', async function () {
        const read = await typedEdit(made[0], EDITED_PLACE, async function (opener) {
          await caretAt(opener.indexOf('\u2068'));
          await p.keyboard.type('living in ');
        }, EDITED_PLACE);
        await typedRow(made[0], read, EDITED_PLACE);
        return read;
      });
      // The same with the caret just after it.
      await guarded('inside', function () {
        return typedEdit(made[1], EDITED_PLACE, async function (opener) {
          await caretAt(opener.indexOf('\u2068') + 1);
          await p.keyboard.type('living in ');
        }, EDITED_PLACE);
      });
      // " יפו" with the caret just before the U+2069 of "תל אביב".
      await guarded('yafo', async function () {
        const read = await typedEdit(made[2], TYPED_PLACE, async function (opener) {
          await caretAt(opener.indexOf('\u2069'));
          await p.keyboard.type(' יפו');
        }, 'תל אביב יפו');
        await typedRow(made[2], read, 'תל אביב יפו');
        return read;
      });
      // " and the beach" with the caret just before the U+2069.
      await guarded('beach', function () {
        return typedEdit(made[3], EDITED_PLACE, async function (opener) {
          await caretAt(opener.indexOf('\u2069'));
          await p.keyboard.type(' and the beach');
        }, EDITED_PLACE);
      });
      // Ctrl+Shift+End from the comma, then "?".
      await guarded('ended', async function () {
        const read = await typedEdit(made[4], EDITED_PLACE, async function (opener, at) {
          await caretAt(opener.indexOf(','));
          await p.keyboard.press('Control+Shift+End');
          at.picked = await p.evaluate(function () {
            const box = document.getElementById('chat-input');
            return box.value.slice(box.selectionStart, box.selectionEnd);
          });
          await p.keyboard.type('?');
        }, TYPED_PLACE);
        await typedRow(made[4], read, TYPED_PLACE);
        return read;
      });
      // Ctrl+Backspace just after the U+2069, one Ctrl+Z, and the box
      // Backspaced away; nothing sent.
      await guarded('undone', function () {
        return typedEdit(made[5], EDITED_PLACE, async function (opener, read) {
          await caretAt(opener.indexOf('\u2069') + 1);
          await p.keyboard.press('Control+Backspace');
          read.pressed = await p.inputValue('#chat-input');
          await p.keyboard.press('Control+z');
          read.undone = await p.inputValue('#chat-input');
          await backspacedAway(read);
        });
      });
      // "Israel" double-clicked, cut and pasted back, and the box Backspaced
      // away; nothing sent.
      await guarded('pasted', function () {
        return typedEdit(made[6], EDITED_PLACE, async function (opener, read) {
          const from = opener.indexOf('Israel');
          const point = await p.evaluate(function (args) {
            const box = document.getElementById('chat-input');
            const styles = getComputedStyle(box);
            const rect = box.getBoundingClientRect();
            const copy = document.createElement('div');
            ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'paddingTop', 'paddingRight',
              'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
              'boxSizing', 'direction', 'unicodeBidi', 'textAlign', 'wordSpacing', 'tabSize', 'textIndent', 'textTransform',
              'overflowWrap', 'wordBreak'].forEach(function (key) { copy.style[key] = styles[key]; });
            copy.style.position = 'fixed';
            copy.style.left = rect.left + 'px';
            copy.style.top = (rect.top - box.scrollTop) + 'px';
            copy.style.width = rect.width + 'px';
            copy.style.whiteSpace = 'pre-wrap';
            copy.style.borderStyle = 'solid';
            copy.style.borderColor = 'transparent';
            copy.style.visibility = 'hidden';
            copy.setAttribute('dir', box.getAttribute('dir') || 'auto');
            const text = document.createTextNode(box.value);
            copy.appendChild(text);
            document.body.appendChild(copy);
            const range = document.createRange();
            range.setStart(text, args.from);
            range.setEnd(text, args.to);
            const word = range.getBoundingClientRect();
            copy.remove();
            return { x: word.left + word.width / 2, y: word.top + word.height / 2 };
          }, { from: from, to: from + 'Israel'.length });
          await p.mouse.dblclick(point.x, point.y);
          await p.keyboard.press('Control+x');
          await p.keyboard.press('Control+v');
          read.pressed = await p.inputValue('#chat-input');
          await backspacedAway(read);
        });
      });
    } catch (err) {
      // The checks below say so, rather than the spec stopping here.
      typedRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await typedSession.context.close();
    }
    const typedCheck = function (name, title, holds, said) {
      const read = typedEdits[name];
      let why = typedRead.error || (!read ? 'not edited' : read.error || (read.offered === false ? 'no opener quoted the place' : null));
      if (!why && read.sent === false) why = 'the message was not sent';
      t.check(title, !why && holds(read) && typedSession.errors.length === 0,
        (why ? why + '; ' : '') + (typedSession.errors.length ? typedSession.errors[0] + '; ' : '') +
          (said ? said(read) : 'its bubble from the left ' + fromTheLeft(read && read.bubble)) +
          (read && read.picked !== undefined ? '; the selection held ' + marked(read.picked) : '') +
          (read && read.typed !== undefined ? '; the box held ' + marked(read.typed) : ''));
    };
    const rowSaid = function (read) {
      return (read && read.listed === false ? 'the list showed no row with the message; ' : '') +
        'its preview from the left ' + fromTheLeft(read && read.row);
    };
    const boxSaid = function (read) {
      return !read ? 'not read' : 'after the press ' + marked(read.pressed) +
        (read.undone !== undefined ? '; after one Ctrl+Z ' + marked(read.undone) : '') +
        (read.emptied ? '; Backspaced away ' + marked(read.emptied.value) + ', Send ' + (read.emptied.sendOff ? 'off' : 'on') : '') +
        (read.deleted ? '; then Delete ' + marked(read.deleted.value) + ', Send ' + (read.deleted.sendOff ? 'off' : 'on') : '');
    };
    const LIVING = 'What’s the best thing about living in \u2068' + EDITED_PLACE + '\u2069? I keep meaning to visit.';
    typedCheck('living', '"living in " typed with the caret just before the mark that opens the place goes in front of it, where it was typed: the bubble draws "living in" and then the place in its own direction',
      function (read) { return read.typed === LIVING && readsAsTyped(read.bubble); });
    typedCheck('living', 'and the list row\'s preview of that message reads the same way',
      function (read) { return read.typed === LIVING && readsAsTyped(read.row); }, rowSaid);
    typedCheck('inside', 'and "living in " typed with the caret just after that mark, one ArrowRight on, goes in front of the place too, which keeps its own direction in the bubble',
      function (read) { return read.typed === LIVING && readsAsTyped(read.bubble); });
    const YAFO = 'What’s the best thing about \u2068תל אביב יפו\u2069? I keep meaning to visit.';
    typedCheck('yafo', '" יפו" typed with the caret just before the mark that closes "תל אביב" lengthens the place: the bubble draws "תל אביב יפו" in its own direction, read from the right',
      function (read) { return read.typed === YAFO && readsAsTyped(read.bubble); });
    typedCheck('yafo', 'and the list row\'s preview of that message reads the same way',
      function (read) { return read.typed === YAFO && readsAsTyped(read.row); }, rowSaid);
    typedCheck('beach', '" and the beach" typed with the caret just before the mark that closes "תל אביב, Israel" follows the place, the space with it: the bubble draws the place in its own direction and "and the beach" after it',
      function (read) {
        return read.typed === 'What’s the best thing about \u2068' + EDITED_PLACE + '\u2069 and the beach? I keep meaning to visit.' &&
          readsAsTyped(read.bubble);
      });
    const ENDED = 'What’s the best thing about \u2068' + TYPED_PLACE + '\u2069?';
    typedCheck('ended', 'a "?" typed over ", Israel", the mark after it and the rest of the opener, selected with Ctrl+Shift+End from the comma, goes after the mark: the bubble draws "תל אביב" in its own direction and the "?" after it',
      function (read) { return read.typed === ENDED && readsAsTyped(read.bubble); });
    typedCheck('ended', 'and the list row\'s preview of that message reads the same way',
      function (read) { return read.typed === ENDED && readsAsTyped(read.row); }, rowSaid);
    typedCheck('undone', 'Ctrl+Backspace just after the mark that closes the place, then one Ctrl+Z, puts the opener back as it was, its marks paired',
      function (read) {
        return read.pressed === 'What’s the best thing about \u2068תל אביב, \u2069? I keep meaning to visit.' && read.undone === read.opener;
      }, boxSaid);
    // This one holds while either of two changes is in: one Ctrl+Z gives the
    // whole opener back (mendMarks), or a Backspace takes a mark with no
    // partner (pressPastIsolates). Measured at 1280x800 with one of them
    // taken out, it held, and the check before it or the paste's check after
    // it failed; with both taken out, it failed with them, the box come down
    // to the lone U+2068 with Send on.
    typedCheck('undone', 'and the box then Backspaced from its end holds nothing, with Send off',
      function (read) { return !!read.emptied && read.emptied.value === '' && read.emptied.sendOff; }, boxSaid);
    typedCheck('pasted', 'a mark that closes nothing, pasted back with "Israel" after a cut, is taken by a Backspace as any character is: the box Backspaced from its end holds nothing, with Send off',
      function (read) {
        return read.pressed === 'What’s the best thing about \u2068' + EDITED_PLACE + '\u2069\u2069? I keep meaning to visit.' &&
          !!read.emptied && read.emptied.value === '' && read.emptied.sendOff;
      }, boxSaid);

    /* ---- an opener pasted with its marks ---- */

    // Typed a character at a time all through, a paste's own marks were
    // taken for the box's (ZC.util.typedNextToIsolates). Measured on the
    // commit before this, in the demo: the opener copied from the box with
    // Ctrl+A and Ctrl+C and pasted with Ctrl+V into another conversation's
    // empty box went in as "What’s the best thing about תל אביב,
    // [U+2068]Israel[U+2069]? I keep meaning to visit.", the place's U+2068
    // moved past its Hebrew, and its bubble and its list row read "What’s the
    // best thing about אביב תל , Israel ? I keep meaning to visit ." from the
    // left at 1280x800, where the opener sent as it is reads "…about Israel ,
    // אביב תל ? …"; at 390x844 the bubble read "…about תל / אביב , Israel ?
    // …" and the row as at 1280x800. So it went with the opener copied from
    // its sent bubble, and with it pasted after "Hi! ". A paste is now typed
    // a character at a time up to the first mark it brings, and the rest goes
    // in as it is.
    //
    // Typed a character at a time all through, a long paste also froze the
    // page before the browser cut it to the box's 1000 characters: measured
    // on the same commit at 1280x800, from the paste's beforeinput to the
    // box's input, 200,000 letters and spaces pasted at the end of the opener
    // took 9,846 ms, and 20,000 characters of Hebrew pasted with the caret
    // just before the place's U+2069 took 12,779 ms, where the commit before
    // the box kept the marks paired took 2 and 3 ms. And a carriage return
    // in a paste, which the box drops, left the caret a character further on
    // than what was pasted: with "a", a carriage return, a line feed and "b"
    // pasted just before the U+2069, an "X" typed next went after the "?". A
    // paste is now cut first to the room the box has, as the browser cuts
    // it, typed a character at a time only while a mark is next to the
    // caret, and taken with its line breaks as line feeds.
    //
    // Three more people are liked back, in a session of their own, and given
    // the place "תל אביב, Israel". The opener is put in the first one's box
    // and copied from there, and pasted into the second one's box and sent;
    // its bubble and its row are read. In the third one's conversation
    // nothing is sent: the opener is put in the box three times, and each
    // time pasted into, through the clipboard. 200,000 letters and spaces at
    // its end, and 20,000 characters of Hebrew just before the U+2069, are
    // timed as above, and must go in within 1000 ms each, the box then
    // holding the 1000 characters the browser keeps. That leaves room for a
    // loaded machine: with this, the first took 3 to 5 ms and the second 28
    // to 46 ms, at both sizes. Then "a", a carriage return, a line feed and
    // "b" are pasted just before the U+2069 and an "X" typed, which must go
    // right after the "b".
    const LONG_LATIN = 'Lorem ipsum dolor sit amet, '.repeat(8000).slice(0, 200000);
    const LONG_HEBREW = 'שלום עולם '.repeat(2000);
    // Each shows nothing (ZC.util.visibleText).
    const SHOWS_NOTHING = ['\u2068\u2069', '\u2068', '\u2069', '\u200B', '\u200B \u200B'];
    const pasteEdits = {};
    const pasteRead = {};
    const pasteSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = pasteSession.page;
      await pasteSession.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.base });
      await h.signIn(p, ctx.base);
      const made = await p.evaluate(async function (labels) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const out = [];
        for (let i = 0; i < labels.length; i += 1) {
          const liker = window.ZC.SEED_INBOUND_LIKES[i].from;
          const id = (await store.recordSwipe(me, liker, 'like')).matchId;
          const doc = await store.getUser(liker);
          const at = (doc && doc.profile && doc.profile.location) || { lat: 47.6062, lng: -122.3321 };
          await store.updateUser(liker, {
            profile: { interests: [], bio: '', location: { label: labels[i], lat: at.lat, lng: at.lng } }
          });
          out.push({ id: id, liker: liker });
        }
        return out;
      }, [EDITED_PLACE, EDITED_PLACE, EDITED_PLACE]);
      const rowOf = function (match) {
        return '#match-list .match-row[data-match-id="' + match.id + '"] .match-row-preview';
      };
      // `text` pasted through the clipboard with the caret at `at`, and how
      // long the page took over it: from the paste's beforeinput, heard on
      // the window before the page's own listener, to the box's input, heard
      // after the page's own.
      const pastedAt = async function (text, at) {
        await p.evaluate(function (args) {
          const box = document.getElementById('chat-input');
          if (!window.__zcPasted) {
            window.__zcPasted = {};
            window.addEventListener('beforeinput', function () { window.__zcPasted.before = performance.now(); }, true);
            box.addEventListener('input', function () { window.__zcPasted.input = performance.now(); });
          }
          window.__zcPasted.before = null;
          window.__zcPasted.input = null;
          return navigator.clipboard.writeText(args.text).then(function () {
            box.focus();
            box.setSelectionRange(args.at, args.at);
          });
        }, { text: text, at: at });
        await p.keyboard.press('Control+v');
        return p.evaluate(function () {
          const heard = window.__zcPasted;
          return {
            ms: heard.before === null || heard.input === null ? null : Math.round(heard.input - heard.before),
            value: document.getElementById('chat-input').value
          };
        });
      };
      // `match`'s conversation opened, with its icebreakers offered once
      // one quotes `place`, the first such marked.
      const opened = async function (match, place) {
        await p.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(match.id), { waitUntil: 'domcontentloaded' });
        return p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .icebreaker'), function (node) {
            if (node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) === -1) return false;
            node.dataset.zcPasted = '1';
            return true;
          });
        }, place, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      };
      // What the box holds sent, and its bubble read with `quote` as the
      // place, then its row, from the list, which at 390x844 is hidden
      // while a conversation is open.
      const sentAndRead = async function (match, read, quote) {
        read.typed = await p.inputValue('#chat-input');
        await p.click('#chat-send');
        read.sent = await p.waitForFunction(function () {
          const node = document.querySelector('#chat-log .msg-me .msg-text');
          if (node) node.dataset.zcPasted = '1';
          return !!node;
        }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        if (!read.sent) return;
        read.bubble = await h.quotedAsWritten(p, '#chat-log .msg-text[data-zc-pasted="1"]', quote);
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        read.listed = await p.waitForFunction(function (args) {
          const node = document.querySelector(args.row);
          return !!node && node.getBoundingClientRect().width > 0 &&
            node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(args.want) !== -1;
        }, { row: rowOf(match), want: read.typed.replace(/[\u2066-\u2069]/g, '') }, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        read.row = read.listed ? await h.quotedAsWritten(p, rowOf(match), quote) : null;
      };
      try {
        const read = pasteEdits.copied = {};
        read.offered = await opened(made[0], EDITED_PLACE);
        if (read.offered) {
          await p.click('#chat-log .icebreaker[data-zc-pasted="1"]');
          read.opener = await p.inputValue('#chat-input');
          await p.focus('#chat-input');
          await p.keyboard.press('Control+a');
          await p.keyboard.press('Control+c');
          read.offered = await opened(made[1], EDITED_PLACE);
        }
        if (read.offered) {
          await p.focus('#chat-input');
          await p.keyboard.press('Control+v');
          await sentAndRead(made[1], read, EDITED_PLACE);
        }
      } catch (err) {
        // Its own checks say so.
        pasteEdits.copied = { error: String(err && err.message || err).split('\n')[0] };
      }
      // Three pastes into the third box, each into the opener put back.
      try {
        const read = pasteEdits.long = {};
        read.offered = await opened(made[2], EDITED_PLACE);
        if (read.offered) {
          await p.click('#chat-log .icebreaker[data-zc-pasted="1"]');
          read.opener = await p.inputValue('#chat-input');
          read.latin = await pastedAt(LONG_LATIN, read.opener.length);
          await p.click('#chat-log .icebreaker[data-zc-pasted="1"]');
          read.hebrew = await pastedAt(LONG_HEBREW, read.opener.indexOf('\u2069'));
          await p.click('#chat-log .icebreaker[data-zc-pasted="1"]');
          read.crlf = await pastedAt('a\r\nb', read.opener.indexOf('\u2069'));
          await p.keyboard.type('X');
          read.crlf.typed = await p.inputValue('#chat-input');
        }
      } catch (err) {
        // Its own checks say so.
        pasteEdits.long = { error: String(err && err.message || err).split('\n')[0] };
      }
      // What shows nothing, pasted alone into the first one's empty box: see
      // the check below.
      try {
        const read = pasteEdits.invisible = { pastes: [] };
        read.offered = await opened(made[0], EDITED_PLACE);
        if (read.offered) {
          const stored = function () {
            return p.evaluate(async function (id) {
              return (await window.ZC.store.getMessages(id, { limit: 500 })).length;
            }, made[0].id);
          };
          for (const text of SHOWS_NOTHING) {
            await p.focus('#chat-input');
            await p.keyboard.press('Control+a');
            await p.keyboard.press('Backspace');
            const before = await stored();
            await p.evaluate(function (pasted) { return navigator.clipboard.writeText(pasted); }, text);
            await p.keyboard.press('Control+v');
            const box = await p.evaluate(function () {
              return { value: document.getElementById('chat-input').value, sendOff: document.getElementById('chat-send').disabled };
            });
            // Enter comes to the page's send whatever Send says.
            await p.keyboard.press('Enter');
            await p.waitForTimeout(300);
            read.pastes.push({ text: text, value: box.value, sendOff: box.sendOff, sent: (await stored()) - before });
          }
        }
      } catch (err) {
        // Its own check says so.
        pasteEdits.invisible = { error: String(err && err.message || err).split('\n')[0] };
      }
    } catch (err) {
      // The checks below say so, rather than the spec stopping here.
      pasteRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await pasteSession.context.close();
    }
    const pasteCheck = function (name, title, holds, said) {
      const read = pasteEdits[name];
      let why = pasteRead.error || (!read ? 'not edited' : read.error || (read.offered === false ? 'no opener quoted the place' : null));
      if (!why && read.sent === false) why = 'the message was not sent';
      t.check(title, !why && holds(read) && pasteSession.errors.length === 0,
        (why ? why + '; ' : '') + (pasteSession.errors.length ? pasteSession.errors[0] + '; ' : '') +
          (said ? said(read) : 'its bubble from the left ' + fromTheLeft(read && read.bubble)) +
          (read && read.typed !== undefined ? '; the box held ' + marked(read.typed) : ''));
    };
    pasteCheck('copied', 'the opener copied from the box with Ctrl+A and Ctrl+C and pasted into another conversation\'s empty box keeps its marks where they were: sent, its bubble draws "תל אביב, Israel" in its own direction, as the opener sent as it is does',
      function (read) { return !!read.opener && read.typed === read.opener && readsAsTyped(read.bubble); });
    pasteCheck('copied', 'and the list row\'s preview of that message reads the same way',
      function (read) { return !!read.opener && read.typed === read.opener && readsAsTyped(read.row); }, rowSaid);
    pasteCheck('long', 'a paste of 200,000 letters and spaces at the end of the opener, and one of 20,000 characters of Hebrew with the caret just before the mark that closes the place, each go into the box within 1000 ms, the box then holding the 1000 characters the browser keeps',
      function (read) {
        if (!read.opener || !read.latin || !read.hebrew) return false;
        const pdi = read.opener.indexOf('\u2069');
        const room = 1000 - read.opener.length;
        return read.latin.ms !== null && read.latin.ms < 1000 && read.latin.value === read.opener + LONG_LATIN.slice(0, room) &&
          read.hebrew.ms !== null && read.hebrew.ms < 1000 &&
          read.hebrew.value === read.opener.slice(0, pdi) + LONG_HEBREW.slice(0, room) + read.opener.slice(pdi);
      },
      function (read) {
        const said = function (pasted) {
          return pasted ? pasted.ms + ' ms, leaving ' + pasted.value.length + ' characters' : 'not pasted';
        };
        return 'at the end ' + said(read && read.latin) + '; just before the mark ' + said(read && read.hebrew);
      });
    pasteCheck('long', 'and "a", a carriage return, a line feed and "b" pasted just before that mark leave the caret after the "b": an "X" typed next goes there, in front of the "?"',
      function (read) {
        if (!read.opener || !read.crlf) return false;
        const pdi = read.opener.indexOf('\u2069');
        return read.crlf.typed === read.opener.slice(0, pdi) + 'a\u2069\nbX' + read.opener.slice(pdi + 1);
      },
      function (read) { return 'the box held ' + marked(read && read.crlf && read.crlf.typed); });
    // Send was gated on the box's text with its white space trimmed, which
    // leaves a mark or a character drawn as nothing standing. Measured on
    // 68e3c1e in the demo, at 390x844 and at 1280x800: a lone U+2068 or
    // U+2069, the pair, a zero-width space, U+200E, a soft hyphen, U+3164 or
    // U+FE0F, each pasted alone into an empty box, turned Send on, and a
    // click on it or an Enter sent it, drawn as a bubble with nothing to read
    // in it. A box that shows nothing (ZC.util.visibleText) now keeps Send
    // off, and Enter sends nothing from it. In the first one's conversation,
    // where nothing has been sent, the box is emptied and each of five pasted
    // alone through the clipboard, then Enter pressed: the pair, a lone
    // U+2068, a lone U+2069, a zero-width space, and two zero-width spaces
    // with a space between. Each must go into the box as pasted, with Send
    // off, and nothing be stored.
    pasteCheck('invisible', 'the two marks that set a place apart, together or alone, a zero-width space, and two zero-width spaces with a space between, each pasted alone into an empty box, go in as pasted with Send off, and an Enter after each sends nothing',
      function (read) {
        return read.pastes.length === SHOWS_NOTHING.length && read.pastes.every(function (one) {
          return one.value === one.text && one.sendOff && one.sent === 0;
        });
      },
      function (read) {
        const named = function (text) { return marked(typeof text === 'string' ? text.replace(/\u200B/g, '[U+200B]') : text); };
        return (read && read.pastes || []).map(function (one) {
          return named(one.text) + ': the box held ' + named(one.value) + ', Send ' + (one.sendOff ? 'off' : 'on') + ', ' + one.sent + ' stored';
        }).join('; ');
      });

    /* ---- what is typed just past the place's marks ---- */

    // A click just left of the "?" puts the caret just after the U+2069 of
    // the place, at 390x844 and at 1280x800, as does one ArrowLeft from after
    // the "?". Measured on fb8a229, in the demo, " יפו" typed there went out
    // of a place that is "תל אביב", its space after the U+2069 and the word
    // with it: the bubble and the row read "What’s the best thing about אביב
    // תל יפו ? I keep meaning to visit ." from the left at 1280x800, and the
    // bubble "…about תל / אביב יפו ? …" at 390x844. And "-יפו" typed with the
    // caret just before the U+2069 went after it, the hyphen being
    // punctuation and "יפו" going with it: "…about אביב תל - יפו ? …" in the
    // bubble and the row at 1280x800, the bubble "…about תל / אביב - יפו ? …"
    // at 390x844, where it read "…about יפו - אביב תל ? …" before the box
    // kept the marks paired. A letter typed past the U+2069, where only white
    // space and dashes lie between the caret and it, now goes in front of the
    // U+2069 with them when it is written in the place's direction
    // (ZC.util.typedNextToIsolates). And a dagesh typed with the caret just
    // after the U+2069 was drawn apart from its letter, "…about אביב תל ּ ?
    // …" from the left in the bubble and the row at 1280x800, the bubble
    // "…about תל / אביב ּ ? …" at 390x844; a mark that combines goes on the
    // place's last letter now.
    //
    // That letter took the white space in front of whatever followed the
    // caret into the place with it. Measured on bb06132, with " and Jaffa"
    // typed after the click just left of the "?", "יפו " typed after a click
    // on the left edge of "and" was sent as "…[U+2068]תל אביב יפו [U+2069]and
    // Jaffa? …", and "and" was drawn 0 px from the word to its left in the
    // bubble and the row, at 390x844 and at 1280x800, where fb8a229 drew
    // every word 4px from the next in the bubble and 3px in the row. So the
    // letter goes in front of the U+2069 now only when white space or the end
    // of the text follows the caret, with nothing between them but
    // punctuation that ends a clause or a sentence, an ellipsis, a closing
    // bracket or quote, or a straight quote. A straight quote is punctuation
    // Unicode calls other (Po), as the "?" is, but in front of "Jaffa" it
    // opens a word. Measured on a copy of bb06132 that asked only for
    // punctuation after the caret, "יפו " typed just before the quote of '
    // "Jaffa"' past the U+2069 was sent as '…[U+2068]תל אביב יפו
    // [U+2069]"Jaffa"? …', and the quote was drawn 0 px from the word to its
    // left in the bubble and the row, at both sizes. And an "&" with white
    // space after it stands as a word of its own: measured on e8a224b, which
    // asked for all of Po, "יפו " typed just before the "&" of " & Jaffa" was
    // sent as '…[U+2068]תל אביב יפו [U+2069]& Jaffa? …', and the "&" was
    // drawn 0 px from the word to its left in the bubble and the row, at both
    // sizes. A smiley stands as a word of its own too, though a colon and a
    // bracket make it: measured on 687eca8, "יפו " typed just before the ":)"
    // of " :) Jaffa" was sent as '…[U+2068]תל אביב יפו [U+2069]:) Jaffa? …',
    // and the smiley was drawn 0 px from the word to its left in the bubble
    // and the row, at both sizes.
    //
    // Seven more people are liked back, in a session of their own, and given
    // the place "תל אביב". In the first conversation the box is clicked just
    // left of the "?" of the opener, where a copy of the box with its style
    // draws it, and the caret must then be just after the U+2069; in the
    // second the caret is put just before the U+2069. The word is typed, the
    // message sent, and its bubble and its row read. In the third the caret
    // is put just after the U+2069, a dagesh typed and the message sent, and
    // its bubble read. In the fourth " and Jaffa" is typed after the same
    // click and must stay after the U+2069, being written the other way from
    // the place; the left edge of "and" is then clicked, which must leave the
    // caret just before it, and "יפו " typed. In the fifth ' "Jaffa"' is
    // typed with the caret just after the U+2069, the caret put just before
    // the quote and "יפו " typed. In the sixth " & Jaffa" is typed after the
    // same click as in the fourth, the left edge of the "&" clicked and "יפו
    // " typed; in the seventh " :) Jaffa" the same, the left edge of the ":"
    // clicked. Each of those four is sent, and "and", the quote, the "&" or
    // the smiley must be drawn more than 1 px from the word to its left in
    // its bubble and its row.
    const pastEdits = {};
    const pastRead = {};
    const pastSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = pastSession.page;
      await h.signIn(p, ctx.base);
      const made = await p.evaluate(async function (labels) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const out = [];
        for (let i = 0; i < labels.length; i += 1) {
          const liker = window.ZC.SEED_INBOUND_LIKES[i].from;
          const id = (await store.recordSwipe(me, liker, 'like')).matchId;
          const doc = await store.getUser(liker);
          const at = (doc && doc.profile && doc.profile.location) || { lat: 47.6062, lng: -122.3321 };
          await store.updateUser(liker, {
            profile: { interests: [], bio: '', location: { label: labels[i], lat: at.lat, lng: at.lng } }
          });
          out.push({ id: id, liker: liker });
        }
        return out;
      }, [TYPED_PLACE, TYPED_PLACE, TYPED_PLACE, TYPED_PLACE, TYPED_PLACE, TYPED_PLACE, TYPED_PLACE]);
      const rowOf = function (match) {
        return '#match-list .match-row[data-match-id="' + match.id + '"] .match-row-preview';
      };
      // Where to click, 1px inside the left edge of the box's character at
      // `at`, as a copy of the box with its style draws it.
      const leftEdgeOf = function (at) {
        return p.evaluate(function (args) {
          const box = document.getElementById('chat-input');
          const styles = getComputedStyle(box);
          const rect = box.getBoundingClientRect();
          const copy = document.createElement('div');
          ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'paddingTop', 'paddingRight',
            'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
            'boxSizing', 'direction', 'unicodeBidi', 'textAlign', 'wordSpacing', 'tabSize', 'textIndent', 'textTransform',
            'overflowWrap', 'wordBreak'].forEach(function (key) { copy.style[key] = styles[key]; });
          copy.style.position = 'fixed';
          copy.style.left = rect.left + 'px';
          copy.style.top = (rect.top - box.scrollTop) + 'px';
          copy.style.width = rect.width + 'px';
          copy.style.whiteSpace = 'pre-wrap';
          copy.style.borderStyle = 'solid';
          copy.style.borderColor = 'transparent';
          copy.style.visibility = 'hidden';
          copy.setAttribute('dir', box.getAttribute('dir') || 'auto');
          const text = document.createTextNode(box.value);
          copy.appendChild(text);
          document.body.appendChild(copy);
          const range = document.createRange();
          range.setStart(text, args.at);
          range.setEnd(text, args.at + 1);
          const mark = range.getBoundingClientRect();
          copy.remove();
          return { x: mark.left + 1, y: mark.top + mark.height / 2 };
        }, { at: at });
      };
      // How far the first `word` under `selector` is drawn from the word just
      // left of it on its line, in px, and that line from the left with the
      // px in front of each word between bars. A word is a run of letters or
      // one punctuation mark, a straight quote among them, each measured with
      // a DOM Range as harness.quotedAsWritten measures them. Measured in the
      // demo, the space between two words was 4px in the bubble and 3px in
      // the row at 1280x800.
      const gapLeftOf = function (selector, word) {
        return p.$$eval(selector, function (nodes, want) {
          const WORD = /[^\s!?.,"\u2066-\u2069\u200E\u200F\u061C]+|[!?.,"]/g;
          const words = [];
          if (!nodes.length) return null;
          const walker = document.createTreeWalker(nodes[0], NodeFilter.SHOW_TEXT);
          let text;
          while ((text = walker.nextNode())) {
            if (text.parentNode && text.parentNode.closest && text.parentNode.closest('.sr-only')) continue;
            let match;
            WORD.lastIndex = 0;
            while ((match = WORD.exec(text.data))) {
              const range = document.createRange();
              range.setStart(text, match.index);
              range.setEnd(text, match.index + match[0].length);
              const box = range.getBoundingClientRect();
              words.push({ word: match[0], middle: (box.top + box.bottom) / 2, left: box.left, right: box.right });
            }
          }
          const found = words.filter(function (one) { return one.word === want; })[0];
          if (!found) return { gap: null, line: '' };
          const line = words.filter(function (one) { return Math.abs(one.middle - found.middle) < 5; })
            .sort(function (a, b) { return a.left - b.left; });
          const at = line.indexOf(found);
          return {
            gap: at > 0 ? Math.round((found.left - line[at - 1].right) * 10) / 10 : null,
            line: line.map(function (one, i) { return (i ? '|' + Math.round(one.left - line[i - 1].right) + '|' : '') + one.word; }).join('')
          };
        }, word);
      };
      // The opener that quotes "תל אביב" put in the box of `match`'s
      // conversation, `edit` made, and what the box then holds sent, its
      // bubble read with `quote` as the place and then its row, from the
      // list, which at 390x844 is hidden while a conversation is open; and
      // with `apart`, how far that word is drawn from the word left of it in
      // each (gapLeftOf).
      const typedPast = async function (match, quote, edit, apart) {
        const read = {};
        await p.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(match.id), { waitUntil: 'domcontentloaded' });
        read.offered = await p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('#chat-log .icebreaker'), function (node) {
            if (node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) === -1) return false;
            node.dataset.zcPast = '1';
            return true;
          });
        }, TYPED_PLACE, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        if (!read.offered) return read;
        await p.click('#chat-log .icebreaker[data-zc-past="1"]');
        read.opener = await p.inputValue('#chat-input');
        await edit(read.opener, read);
        read.typed = await p.inputValue('#chat-input');
        await p.click('#chat-send');
        read.sent = await p.waitForFunction(function () {
          const node = document.querySelector('#chat-log .msg-me .msg-text');
          if (node) node.dataset.zcPast = '1';
          return !!node;
        }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        if (!read.sent) return read;
        read.bubble = await h.quotedAsWritten(p, '#chat-log .msg-text[data-zc-past="1"]', quote);
        if (apart) read.bubbleGap = await gapLeftOf('#chat-log .msg-text[data-zc-past="1"]', apart);
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        read.listed = await p.waitForFunction(function (args) {
          const node = document.querySelector(args.row);
          return !!node && node.getBoundingClientRect().width > 0 &&
            node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(args.want) !== -1;
        }, { row: rowOf(match), want: read.typed.replace(/[\u2066-\u2069]/g, '') }, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        read.row = read.listed ? await h.quotedAsWritten(p, rowOf(match), quote) : null;
        if (apart && read.listed) read.rowGap = await gapLeftOf(rowOf(match), apart);
        return read;
      };
      try {
        pastEdits.clicked = await typedPast(made[0], 'תל אביב יפו', async function (opener, read) {
          const point = await leftEdgeOf(opener.indexOf('?'));
          await p.mouse.click(point.x, point.y);
          read.caret = await p.evaluate(function () { return document.getElementById('chat-input').selectionStart; });
          await p.keyboard.type(' יפו');
        });
      } catch (err) {
        // Its own checks say so.
        pastEdits.clicked = { error: String(err && err.message || err).split('\n')[0] };
      }
      try {
        pastEdits.hyphen = await typedPast(made[1], 'תל אביב-יפו', async function (opener) {
          await p.evaluate(function (where) {
            const box = document.getElementById('chat-input');
            box.focus();
            box.setSelectionRange(where, where);
          }, opener.indexOf('\u2069'));
          await p.keyboard.type('-יפו');
        });
      } catch (err) {
        // Its own checks say so.
        pastEdits.hyphen = { error: String(err && err.message || err).split('\n')[0] };
      }
      try {
        pastEdits.pointed = await typedPast(made[2], 'תל אביב\u05BC', async function (opener) {
          await p.evaluate(function (where) {
            const box = document.getElementById('chat-input');
            box.focus();
            box.setSelectionRange(where, where);
          }, opener.indexOf('\u2069') + 1);
          await p.keyboard.type('\u05BC');
        });
      } catch (err) {
        // Its own check says so.
        pastEdits.pointed = { error: String(err && err.message || err).split('\n')[0] };
      }
      try {
        pastEdits.apart = await typedPast(made[3], TYPED_PLACE, async function (opener, read) {
          const point = await leftEdgeOf(opener.indexOf('?'));
          await p.mouse.click(point.x, point.y);
          read.caret = await p.evaluate(function () { return document.getElementById('chat-input').selectionStart; });
          await p.keyboard.type(' and Jaffa');
          read.followed = await p.inputValue('#chat-input');
          const word = await leftEdgeOf(read.followed.indexOf(' and Jaffa') + 1);
          await p.mouse.click(word.x, word.y);
          read.wordCaret = await p.evaluate(function () { return document.getElementById('chat-input').selectionStart; });
          await p.keyboard.type('יפו ');
        }, 'and');
      } catch (err) {
        // Its own checks say so.
        pastEdits.apart = { error: String(err && err.message || err).split('\n')[0] };
      }
      try {
        pastEdits.amp = await typedPast(made[5], TYPED_PLACE, async function (opener, read) {
          const point = await leftEdgeOf(opener.indexOf('?'));
          await p.mouse.click(point.x, point.y);
          read.caret = await p.evaluate(function () { return document.getElementById('chat-input').selectionStart; });
          await p.keyboard.type(' & Jaffa');
          read.followed = await p.inputValue('#chat-input');
          const word = await leftEdgeOf(read.followed.indexOf(' & Jaffa') + 1);
          await p.mouse.click(word.x, word.y);
          read.wordCaret = await p.evaluate(function () { return document.getElementById('chat-input').selectionStart; });
          await p.keyboard.type('יפו ');
        }, '&');
      } catch (err) {
        // Its own checks say so.
        pastEdits.amp = { error: String(err && err.message || err).split('\n')[0] };
      }
      try {
        pastEdits.smiley = await typedPast(made[6], TYPED_PLACE, async function (opener, read) {
          const point = await leftEdgeOf(opener.indexOf('?'));
          await p.mouse.click(point.x, point.y);
          read.caret = await p.evaluate(function () { return document.getElementById('chat-input').selectionStart; });
          await p.keyboard.type(' :) Jaffa');
          read.followed = await p.inputValue('#chat-input');
          const word = await leftEdgeOf(read.followed.indexOf(' :) Jaffa') + 1);
          await p.mouse.click(word.x, word.y);
          read.wordCaret = await p.evaluate(function () { return document.getElementById('chat-input').selectionStart; });
          await p.keyboard.type('יפו ');
        }, ':)');
      } catch (err) {
        // Its own checks say so.
        pastEdits.smiley = { error: String(err && err.message || err).split('\n')[0] };
      }
      try {
        pastEdits.quoted = await typedPast(made[4], TYPED_PLACE, async function (opener, read) {
          const put = function (where) {
            return p.evaluate(function (at) {
              const box = document.getElementById('chat-input');
              box.focus();
              box.setSelectionRange(at, at);
            }, where);
          };
          await put(opener.indexOf('\u2069') + 1);
          await p.keyboard.type(' "Jaffa"');
          read.followed = await p.inputValue('#chat-input');
          await put(read.followed.indexOf('"Jaffa"'));
          await p.keyboard.type('יפו ');
        }, '"');
      } catch (err) {
        // Its own checks say so.
        pastEdits.quoted = { error: String(err && err.message || err).split('\n')[0] };
      }
    } catch (err) {
      // The checks below say so, rather than the spec stopping here.
      pastRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await pastSession.context.close();
    }
    const pastCheck = function (name, title, holds, said) {
      const read = pastEdits[name];
      let why = pastRead.error || (!read ? 'not edited' : read.error || (read.offered === false ? 'no opener quoted the place' : null));
      if (!why && read.sent === false) why = 'the message was not sent';
      t.check(title, !why && holds(read) && pastSession.errors.length === 0,
        (why ? why + '; ' : '') + (pastSession.errors.length ? pastSession.errors[0] + '; ' : '') +
          (said ? said(read) : 'its bubble from the left ' + fromTheLeft(read && read.bubble)) +
          (read && read.caret !== undefined ? '; the click left the caret at ' + read.caret + ', the mark at ' + read.opener.indexOf('\u2069') : '') +
          (read && read.typed !== undefined ? '; the box held ' + marked(read.typed) : ''));
    };
    const clickedRight = function (read) {
      return read.caret === read.opener.indexOf('\u2069') + 1 && read.typed === YAFO;
    };
    const HYPHENED = 'What’s the best thing about \u2068תל אביב-יפו\u2069? I keep meaning to visit.';
    pastCheck('clicked', '" יפו" typed after a click just left of the "?", which puts the caret just after the mark that closes "תל אביב", lengthens the place: the bubble draws "תל אביב יפו" in its own direction, read from the right',
      function (read) { return clickedRight(read) && readsAsTyped(read.bubble); });
    pastCheck('clicked', 'and the list row\'s preview of that message reads the same way',
      function (read) { return clickedRight(read) && readsAsTyped(read.row); }, rowSaid);
    pastCheck('hyphen', '"-יפו" typed with the caret just before the mark that closes "תל אביב", where the hyphen goes after the mark, lengthens the place with it: the bubble draws "תל אביב-יפו" in its own direction, read from the right',
      function (read) { return read.typed === HYPHENED && readsAsTyped(read.bubble); });
    pastCheck('hyphen', 'and the list row\'s preview of that message reads the same way',
      function (read) { return read.typed === HYPHENED && readsAsTyped(read.row); }, rowSaid);
    pastCheck('pointed', 'a dagesh typed with the caret just after the mark that closes "תל אביב" goes on the place\'s last letter, in front of the mark: the bubble draws "תל אביבּ" in its own direction, read from the right',
      function (read) {
        return read.typed === 'What’s the best thing about \u2068תל אביב\u05BC\u2069? I keep meaning to visit.' && readsAsTyped(read.bubble);
      });
    // Each passes whether "יפו" joins the place or not, as "…[U+2068]תל אביב
    // יפו[U+2069] and Jaffa? …" would; what it pins is the white space that
    // keeps what follows apart from the place.
    const apartRight = function (read) {
      const pdi = read.opener.indexOf('\u2069');
      return read.caret === pdi + 1 &&
        read.followed === read.opener.slice(0, pdi + 1) + ' and Jaffa' + read.opener.slice(pdi + 1) &&
        read.wordCaret === read.followed.indexOf(' and Jaffa') + 1 &&
        read.typed.indexOf(' and Jaffa?') !== -1 && read.typed.indexOf('יפו') !== -1;
    };
    const ampRight = function (read) {
      const pdi = read.opener.indexOf('\u2069');
      return read.caret === pdi + 1 &&
        read.followed === read.opener.slice(0, pdi + 1) + ' & Jaffa' + read.opener.slice(pdi + 1) &&
        read.wordCaret === read.followed.indexOf(' & Jaffa') + 1 &&
        read.typed.indexOf(' & Jaffa?') !== -1 && read.typed.indexOf('יפו') !== -1;
    };
    const smileyRight = function (read) {
      const pdi = read.opener.indexOf('\u2069');
      return read.caret === pdi + 1 &&
        read.followed === read.opener.slice(0, pdi + 1) + ' :) Jaffa' + read.opener.slice(pdi + 1) &&
        read.wordCaret === read.followed.indexOf(' :) Jaffa') + 1 &&
        read.typed.indexOf(' :) Jaffa?') !== -1 && read.typed.indexOf('יפו') !== -1;
    };
    const quotedRight = function (read) {
      const pdi = read.opener.indexOf('\u2069');
      return read.followed === read.opener.slice(0, pdi + 1) + ' "Jaffa"' + read.opener.slice(pdi + 1) &&
        read.typed.indexOf(' "Jaffa"?') !== -1 && read.typed.indexOf('יפו') !== -1;
    };
    const apartSaid = function (where, word) {
      return function (read) {
        const gap = read && read[where + 'Gap'];
        return 'the ' + where + ' from the left ' + (gap ? gap.line + ', ' + word + ' ' + gap.gap + ' px from the word left of it' : 'not read') +
          (read && read.followed !== undefined ? '; before "יפו " the box held ' + marked(read.followed) : '') +
          (read && read.wordCaret !== undefined ? '; the click on ' + word + ' left the caret at ' + read.wordCaret : '');
      };
    };
    pastCheck('apart', '" and Jaffa" typed after a click just left of the "?", written the other way from "תל אביב", stays after the mark that closes it, and "יפו " typed after a real click on the left edge of "and" keeps "and" apart from the place: sent, the bubble draws "and" more than 1 px from the word to its left',
      function (read) { return apartRight(read) && !!read.bubbleGap && read.bubbleGap.gap > 1; }, apartSaid('bubble', '"and"'));
    pastCheck('apart', 'and the list row\'s preview of that message draws "and" apart from the place too',
      function (read) { return apartRight(read) && !!read.rowGap && read.rowGap.gap > 1; }, apartSaid('row', '"and"'));
    pastCheck('amp', '" & Jaffa" typed after that click, and "יפו " typed after a real click on the left edge of the "&", keeps the "&" apart from the place: sent, the bubble draws the "&" more than 1 px from the word to its left',
      function (read) { return ampRight(read) && !!read.bubbleGap && read.bubbleGap.gap > 1; }, apartSaid('bubble', 'the "&"'));
    pastCheck('amp', 'and the list row\'s preview of that message draws the "&" apart from the place too',
      function (read) { return ampRight(read) && !!read.rowGap && read.rowGap.gap > 1; }, apartSaid('row', 'the "&"'));
    pastCheck('smiley', '" :) Jaffa" typed after that click, and "יפו " typed after a real click on the left edge of the ":", keeps the smiley apart from the place: sent, the bubble draws the smiley more than 1 px from the word to its left',
      function (read) { return smileyRight(read) && !!read.bubbleGap && read.bubbleGap.gap > 1; }, apartSaid('bubble', 'the smiley'));
    pastCheck('smiley', 'and the list row\'s preview of that message draws the smiley apart from the place too',
      function (read) { return smileyRight(read) && !!read.rowGap && read.rowGap.gap > 1; }, apartSaid('row', 'the smiley'));
    pastCheck('quoted', '"יפו " typed with the caret just before a straight quote that opens "Jaffa" past that mark keeps the quote apart from the place: sent, the bubble draws the quote more than 1 px from the word to its left',
      function (read) { return quotedRight(read) && !!read.bubbleGap && read.bubbleGap.gap > 1; }, apartSaid('bubble', 'the quote'));
    pastCheck('quoted', 'and the list row\'s preview of that message draws the quote apart from the place too',
      function (read) { return quotedRight(read) && !!read.rowGap && read.rowGap.gap > 1; }, apartSaid('row', 'the quote'));

    /* ---- a name's own direction controls stay inside its quote ---- */

    // A line of ours sets a name it quotes apart: U+2068 in front of it and
    // U+2069 after it (ZC.util.isolate). A name holding its own U+2069 closed
    // that early, and what came after it in the name acted on the rest of the
    // line. firestore.rules holds a name only to a string of 60, so another
    // account's client can store one like that. Stored as "Eve" then U+2069
    // and U+202E, the conversation's header drew "Eve, 33" as "Eve 33 ,", and
    // the Block dialog's question and the notice of a conversation that has
    // ended ran backwards from the name on: the notice read "Eve can more
    // nothing so , you with matched longer no is" at 1280x800, and the same
    // words, broken into other lines, at 390x844. Here somebody who liked
    // this account is liked back, and that name is written straight into the
    // demo store, past the app's own saves, as such a client writes it. The
    // header is read once the conversation is open, the Block dialog is read
    // and turned down, and the match is then ended elsewhere, as another tab
    // ends it.
    //
    // A character that ends a paragraph ends every isolate open before it as
    // well. Two more people liked back are given "Eve" then U+2029 and
    // U+200F, and "Eve" then a line feed and U+200F, the same way, and for
    // each the header and the Block dialog are read. After the U+2029, the
    // mark set the direction of the rest of the header, which drew "Eve, 29"
    // as "Eve 29 ," at 390x844 and at 1280x800. The line feed split the Block
    // dialog's question into two paragraphs at the name, as the dialog makes
    // a paragraph of each line it is given, and the first of them, "Blocking
    // Eve", still read as written, so each question also has to be one
    // paragraph.
    //
    // Each line is read with "Eve" in its place (harness.quotedAsWritten),
    // and the rest of it from the left, as written. Each name is still stored
    // as it was written once its lines have been read, so what keeps the
    // controls off these lines is how the page reads and quotes the name, not
    // a write that took them out. Two things do that now, the store's read
    // (normalizeUser) and the quote (ZC.util.isolate), and either alone keeps
    // these lines as written, so tests/data-store.test.js and
    // tests/utils.test.js hold each of them. In a session of its own, because
    // the match ends.
    const CONTROLLED_NAME = 'Eve\u2069\u202E';
    const SEPARATED = [
      { label: 'U+2029', name: 'Eve\u2029\u200F' },
      { label: 'line feed', name: 'Eve\n\u200F' }
    ];
    // The controls, separators and marks a failure shows, as code points:
    // drawn into the runner's line, an override would turn the rest of that
    // line around too, and a separator would end it.
    const visible = function (text) {
      return String(text).replace(/[\u202A-\u202E\u2066-\u2069\n\r\u001C-\u001E\u0085\u2029\u200E\u200F\u061C]/g, function (ch) {
        return '<U+' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '>';
      });
    };
    const controlRead = { shown: [], separatedStored: [] };
    const controlSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = controlSession.page;
      await h.signIn(p, ctx.base);
      const storedName = function (uid) {
        return p.evaluate(function (want) {
          return JSON.parse(localStorage.getItem(window.ZC.store.KEYS.users))[want].displayName;
        }, uid);
      };
      // One of the people who liked this account, liked back and then given
      // the name past the store.
      const likedBack = function (index, name) {
        return p.evaluate(async function (want) {
          const store = window.ZC.store;
          const liker = window.ZC.SEED_INBOUND_LIKES[want.index].from;
          const id = (await store.recordSwipe(window.ZC.auth.current.uid, liker, 'like')).matchId;
          const users = JSON.parse(localStorage.getItem(store.KEYS.users));
          users[liker].displayName = want.name;
          localStorage.setItem(store.KEYS.users, JSON.stringify(users));
          return { id: id, liker: liker };
        }, { index: index, name: name });
      };
      // The header, once the conversation is open, and the Block dialog's
      // question and how many paragraphs it is drawn in. The dialog is turned
      // down once the half second has passed within which a press is still
      // the rest of the run before it (h.waitOutRun).
      const readHeaderAndBlock = async function (id, label) {
        await p.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(id), { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#chat-log .empty h3', { timeout: 5000 });
        controlRead.shown.push({ label: label + 'header', drawn: await h.quotedAsWritten(p, '#chat-peer-name', 'Eve') });
        await p.click('#chat-menu');
        await h.clickModalAction(p, 'Block and unmatch');
        await p.waitForFunction(function () {
          const title = document.querySelector('.modal-backdrop .modal-title');
          return !!title && title.textContent.indexOf('Block ') === 0;
        }, null, { timeout: 5000 });
        controlRead.shown.push({
          label: label + 'Block question',
          drawn: await h.quotedAsWritten(p, '.modal-backdrop .modal-body p', 'Eve'),
          paragraphs: await p.$$eval('.modal-backdrop .modal-body p', function (found) { return found.length; })
        });
        await h.waitOutRun(p);
        await h.clickModalAction(p, 'Cancel');
        await p.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 5000 });
      };
      const made = await likedBack(0, CONTROLLED_NAME);
      controlRead.storedBefore = await storedName(made.liker);
      await readHeaderAndBlock(made.id, '');
      await p.evaluate(function (id) { return window.ZC.store.unmatch(id, window.ZC.auth.current.uid); }, made.id);
      await p.waitForSelector('#chat-ended p', { timeout: 5000 });
      controlRead.shown.push({ label: 'notice', drawn: await h.quotedAsWritten(p, '#chat-ended p', 'Eve') });
      controlRead.storedAfter = await storedName(made.liker);
      for (let i = 0; i < SEPARATED.length; i += 1) {
        const other = await likedBack(i + 1, SEPARATED[i].name);
        await readHeaderAndBlock(other.id, SEPARATED[i].label + ' ');
        controlRead.separatedStored.push(await storedName(other.liker));
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      controlRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await controlSession.context.close();
    }
    // A line is as written when it reads so, and a Block question when it is
    // also one paragraph.
    const asWritten = function (one) {
      return readsAsTyped(one.drawn) && (one.paragraphs === undefined || one.paragraphs === 1);
    };
    // The lines not drawn as written first: the runner shows 160 characters.
    const controlShown = controlRead.shown.slice().sort(function (a, b) {
      return (asWritten(a) ? 1 : 0) - (asWritten(b) ? 1 : 0);
    }).map(function (one) {
      if (!one.drawn) return one.label + ' not drawn';
      return one.label + (asWritten(one) ? ' ' : ' NOT ') + (one.paragraphs > 1 ? 'in ' + one.paragraphs + ' paragraphs ' : '') +
        visible(JSON.stringify(one.drawn.lines.join(' / ')));
    });
    const separatedNames = SEPARATED.map(function (one) { return one.name; });
    t.check('a name stored with its own direction controls, or with a character that ends a paragraph and a mark after it, leaves the rest of each line that quotes it as written: the header\'s age, the Block dialog\'s question, in one paragraph, and the notice of a conversation that has ended',
      !controlRead.error && controlRead.shown.length === 3 + 2 * SEPARATED.length && controlRead.shown.every(asWritten) &&
        controlRead.storedBefore === CONTROLLED_NAME && controlRead.storedAfter === CONTROLLED_NAME &&
        JSON.stringify(controlRead.separatedStored) === JSON.stringify(separatedNames) &&
        controlSession.errors.length === 0,
      (controlRead.error ? controlRead.error + '; ' : '') + (controlSession.errors.length ? controlSession.errors[0] + '; ' : '') +
        'read from the left: ' + controlShown.join(', ') + '; still stored as ' +
        visible(JSON.stringify([controlRead.storedAfter].concat(controlRead.separatedStored))));

    /* ---- a name that shows nothing ---- */

    // The page names an empty name "Someone" (nameOf in js/matches.js), and
    // a name the store reads as empty, as one of nothing but controls is.
    // A name of nothing but the marks the store keeps, or of other characters
    // drawn as nothing, was drawn as nothing: with Sam's name written into
    // the demo store as two U+200F, his conversation's header read ", 32" and
    // his row's name was blank, at 390x844 and at 1280x800, and somebody
    // liked back under two U+200B had a blank name in the strip of new
    // matches, and a header that read ", 33". The strip shows a name's first
    // word, and a name of two U+200F, a space and "Kai" had the marks for
    // its first word there, drawn as nothing. So, in a session of its own,
    // Sam's name is written so, past the app's own saves, as another
    // account's client can store it, and two people who liked this account
    // are liked back and given the other two. Sam's row and header, and the
    // first new match's name in the strip and its header, have to name each
    // "Someone", the header read without the marks that set the name apart,
    // and the second new match's name in the strip has to be "Kai".
    const blankNames = {};
    const blankSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = blankSession.page;
      await h.signIn(p, ctx.base);
      const ids = await p.evaluate(async function () {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const sam = (await store.getMatches(me)).filter(function (m) { return /sam/.test(m.otherUid); })[0];
        const liker = window.ZC.SEED_INBOUND_LIKES[0].from;
        const made = (await store.recordSwipe(me, liker, 'like')).matchId;
        const kai = window.ZC.SEED_INBOUND_LIKES[1].from;
        const madeKai = (await store.recordSwipe(me, kai, 'like')).matchId;
        const users = JSON.parse(localStorage.getItem(store.KEYS.users));
        users[sam.otherUid].displayName = '\u200F\u200F';
        users[liker].displayName = '\u200B\u200B';
        users[kai].displayName = '\u200F\u200F Kai';
        localStorage.setItem(store.KEYS.users, JSON.stringify(users));
        return { sam: sam.matchId, made: made, kai: madeKai };
      });
      await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#match-list .match-row[data-match-id="' + ids.sam + '"]', { timeout: 5000 });
      await p.waitForSelector('.new-match[data-match-id="' + ids.made + '"]', { timeout: 5000 });
      await p.waitForSelector('.new-match[data-match-id="' + ids.kai + '"]', { timeout: 5000 });
      blankNames.row = await p.evaluate(function (id) {
        return document.querySelector('#match-list .match-row[data-match-id="' + id + '"] .match-row-name').textContent;
      }, ids.sam);
      const stripName = function (id) {
        return p.evaluate(function (want) {
          return document.querySelector('.new-match[data-match-id="' + want + '"] span').textContent;
        }, id);
      };
      blankNames.strip = await stripName(ids.made);
      blankNames.kaiStrip = await stripName(ids.kai);
      const header = async function (id) {
        await p.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(id), { waitUntil: 'domcontentloaded' });
        // Once the page has drawn the header: the name it draws is set apart
        // (ZC.util.isolate), and the markup's own "Conversation" is not. The
        // page's scripts run after DOMContentLoaded (docs/ARCHITECTURE.md §2),
        // so neither ZC nor the drawn header is there when goto returns.
        return p.waitForFunction(function (want) {
          const peer = document.getElementById('chat-peer-name');
          const drawn = !!peer && /[\u2066-\u2069]/.test(peer.textContent);
          return window.ZC && window.ZC.util && window.ZC.util.qs('m') === want && drawn
            ? peer.textContent.replace(/[\u2066-\u2069]/g, '') : null;
        }, id, { timeout: 5000 }).then(function (handle) { return handle.jsonValue(); });
      };
      blankNames.samHeader = await header(ids.sam);
      blankNames.madeHeader = await header(ids.made);
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      blankNames.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await blankSession.context.close();
    }
    // The marks and the zero-width spaces a failure shows, by their code points.
    const blankShown = function (text) {
      return JSON.stringify(String(text).replace(/[\u200B-\u200F]/g, function (ch) {
        return '<U+' + ch.charCodeAt(0).toString(16).toUpperCase() + '>';
      }));
    };
    t.check('a name that shows nothing, two marks or two zero-width spaces, is named "Someone" in a conversation\'s row and header and in the strip of new matches, and the strip shows the first word of a name that shows something',
      !blankNames.error && blankNames.row === 'Someone' && blankNames.strip === 'Someone' &&
        /^Someone, \d+$/.test(blankNames.samHeader || '') && /^Someone, \d+$/.test(blankNames.madeHeader || '') &&
        blankNames.kaiStrip === 'Kai' && blankSession.errors.length === 0,
      (blankNames.error ? blankNames.error + '; ' : '') + (blankSession.errors.length ? blankSession.errors[0] + '; ' : '') +
        'two U+200F: row ' + blankShown(blankNames.row) + ', header ' + blankShown(blankNames.samHeader) +
        '; two U+200B: strip ' + blankShown(blankNames.strip) + ', header ' + blankShown(blankNames.madeHeader) +
        '; two U+200F and " Kai": strip ' + blankShown(blankNames.kaiStrip));

    // And pronouns and a place that show nothing (ZC.util.visibleText) get
    // no pill on a match's full card. Stored as U+001F alone, which the store
    // reads as a space, each drew a pill 25px wide holding the space, at
    // 390x844 and at 1280x800, and U+200F alone, which the store keeps, drew
    // one holding the mark. In a session of its own, Devin is given both as
    // U+001F alone and Sam both as U+200F alone, written straight into the
    // demo store, past the app's own saves, as another account's client can
    // store them, and the pills on each full card are read.
    const blankPills = [];
    let blankPillsError = null;
    const pillsSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = pillsSession.page;
      await h.signIn(p, ctx.base);
      const ids = await p.evaluate(async function () {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const list = await store.getMatches(me);
        const devin = list.filter(function (m) { return /devin/.test(m.otherUid); })[0];
        const sam = list.filter(function (m) { return /sam/.test(m.otherUid); })[0];
        const users = JSON.parse(localStorage.getItem(store.KEYS.users));
        [[devin.otherUid, '\u001F'], [sam.otherUid, '\u200F']].forEach(function (one) {
          const profile = users[one[0]].profile;
          profile.pronouns = one[1];
          profile.location = Object.assign({ lat: 47.6062, lng: -122.3321 }, profile.location || {}, { label: one[1] });
        });
        localStorage.setItem(store.KEYS.users, JSON.stringify(users));
        return { devin: devin.matchId, sam: sam.matchId };
      });
      await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      for (const one of [['U+001F', ids.devin], ['U+200F', ids.sam]]) {
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        await p.locator('#match-list .match-row[data-match-id="' + one[1] + '"]').click();
        await p.waitForFunction(function (want) {
          return !document.getElementById('chat').classList.contains('hidden') && window.ZC.util.qs('m') === want;
        }, one[1], { timeout: 5000 });
        await p.click('#chat-menu');
        await h.clickModalAction(p, 'View profile');
        await p.waitForSelector('.modal-backdrop .swipe-card');
        blankPills.push({
          label: one[0],
          pills: await p.evaluate(function () {
            return Array.prototype.map.call(document.querySelectorAll('.modal-backdrop .swipe-card .swipe-meta .pill'),
              function (pill) { return pill.textContent; });
          })
        });
        // As in the checks of the full card above, the Close is pressed once
        // the half second has passed (h.waitOutRun).
        await h.waitOutRun(p);
        await h.clickModalAction(p, 'Close');
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      blankPillsError = String(err && err.message || err).split('\n')[0];
    } finally {
      await pillsSession.context.close();
    }
    // Nothing to see: what is left without separators, marks and white space.
    const emptyPills = function (one) {
      return one.pills.filter(function (text) { return !String(text).replace(/[\u0000-\u001F\u200E\u200F]/g, '').trim(); }).length;
    };
    t.check('and a match\'s full card gives pronouns and a place that show nothing, U+001F alone or U+200F alone, no pill',
      !blankPillsError && blankPills.length === 2 && blankPills.every(function (one) { return emptyPills(one) === 0; }) &&
        pillsSession.errors.length === 0,
      (blankPillsError ? blankPillsError + '; ' : '') + (pillsSession.errors.length ? pillsSession.errors[0] + '; ' : '') +
        blankPills.map(function (one) {
          return (emptyPills(one) ? 'NOT ' : '') + one.label + ': ' + emptyPills(one) + ' empty pill(s) of ' + one.pills.length;
        }).join(', '));

    /* ---- Escape on a dialog belongs to the dialog ---- */

    // Below the two-pane width, Escape also backs out of an open conversation,
    // from a handler on the document. The dialog's own Escape closed the dialog
    // and then bubbled up to it, where the "is a dialog open?" guard looked for
    // a backdrop that close() had already removed: the conversation shut behind
    // the dialog, `?m=` went, and the composer was emptied with a half-written
    // reply in it. Where both panes show, that handler stands down, so at
    // 1280x800 only the count of Escapes reaching the document can fail here.
    // The fix has two halves, and each is enough on its own for this page, so
    // each has a check of its own: the dialog stops the Escape it used, and the
    // page ignores an Escape that something else has already handled.
    await page.evaluate(function () {
      window.__zcEscapesSeen = 0;
      document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') window.__zcEscapesSeen += 1;
      });
    });
    const unsent = 'half a reply that a dialog must not throw away';
    const chatState = function () {
      return page.evaluate(function () {
        const chat = document.getElementById('chat');
        const active = document.activeElement;
        return {
          chatOpen: !!chat && !chat.classList.contains('hidden') && chat.offsetParent !== null,
          m: window.ZC.util.qs('m'),
          draft: document.getElementById('chat-input').value,
          focus: active ? (active.id || active.tagName) : null,
          escapesSeen: window.__zcEscapesSeen
        };
      });
    };
    await page.fill('#chat-input', unsent);
    await page.focus('#chat-menu');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.modal-backdrop .modal-foot');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    const escaped = await chatState();
    t.check('Escape on a dialog over a conversation closes the dialog and goes no further: not the conversation, not its draft',
      escaped.chatOpen && !!escaped.m && escaped.draft === unsent && escaped.focus === 'chat-menu' &&
        escaped.escapesSeen === 0,
      JSON.stringify(escaped));
    // Put the thread back if it was lost, so one failure here is not the cause
    // of every failure after it.
    if (!escaped.chatOpen) await openConversation(page, 'Devin');

    // The page's half, reached without a dialog: a control that handles Escape
    // itself and says so with preventDefault, but lets the event bubble. Only
    // the phone viewport can fail this one: where both panes show, the page's
    // handler stands down for every Escape, with that guard or without it.
    await page.evaluate(function () {
      const input = document.getElementById('chat-input');
      input.addEventListener('keydown', function consume(event) {
        if (event.key !== 'Escape') return;
        input.removeEventListener('keydown', consume);
        event.preventDefault();
      });
    });
    await page.focus('#chat-input');
    await page.keyboard.press('Escape');
    const consumed = await chatState();
    t.check('and an Escape another control has already handled does not close the conversation either',
      consumed.chatOpen && !!consumed.m && consumed.draft === unsent &&
        consumed.escapesSeen - escaped.escapesSeen === 1,
      JSON.stringify(consumed) + ' (one more Escape reached the document, or this tested nothing)');
    if (!consumed.chatOpen) await openConversation(page, 'Devin');

    // And the repeats of an Escape held down on the dialog. The press closes
    // the dialog and gives the focus back to the menu's button, on the page,
    // so the repeats that follow, once the operating system's auto-repeat
    // delay has passed, reach the page's handler with no dialog left to find,
    // and they closed the conversation and emptied the composer. Held as
    // 02-match-burst holds it: a second keydown before the keyup is sent with
    // `repeat` set. Only the phone viewport can fail this one, as above.
    await page.fill('#chat-input', unsent);
    await page.focus('#chat-menu');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.modal-backdrop .modal-foot');
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    const heldDown = await chatState();
    t.check('and the repeat of an Escape held down on a dialog over a conversation does not close the conversation either',
      heldDown.chatOpen && !!heldDown.m && heldDown.draft === unsent && heldDown.focus === 'chat-menu' &&
        heldDown.escapesSeen - consumed.escapesSeen === 1,
      JSON.stringify(heldDown) + ' (the repeat, and only the repeat, reached the document, or this tested nothing)');
    if (!heldDown.chatOpen) await openConversation(page, 'Devin');
    await page.fill('#chat-input', '');

    /* ---- a held Enter cannot carry through a destructive confirmation ---- */

    // The Enter that picks "Unmatch" in the options dialog is still down when the
    // confirmation opens, and a held key repeats: once its auto-repeat delay has
    // passed, the OS sends more keydowns, marked repeat. The confirmation used to
    // open with focus on its own "Unmatch", so the first repeat answered it, and
    // the match was gone with no second decision. A second `down` of a key that
    // Playwright still holds is sent marked repeat, as the OS sends it. Counted
    // at the facade: a confirmed unmatch calls it from the same microtask
    // checkpoint as the click, so the count is settled by the time the dialog is
    // seen to be gone.
    await page.evaluate(function () {
      const store = window.ZC.store;
      const real = store.unmatch;
      window.__zcUnmatches = 0;
      store.unmatch = function () {
        window.__zcUnmatches += 1;
        return real.apply(store, arguments);
      };
    });
    await page.focus('#chat-menu');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.modal-backdrop .modal-foot');
    await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Unmatch$/ }).focus();
    await page.keyboard.down('Enter');
    await page.waitForFunction(function () {
      const title = document.querySelector('.modal-backdrop .modal-title');
      return !!title && /^Unmatch /.test(title.textContent);
    });
    const confirmFocus = await page.evaluate(function () {
      const active = document.activeElement;
      return active ? (active.textContent || active.tagName).trim() : null;
    });
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    const held = await page.evaluate(function () {
      return {
        unmatches: window.__zcUnmatches,
        m: window.ZC.util.qs('m'),
        rows: document.querySelectorAll('#match-list .match-row').length
      };
    });
    t.check('a destructive confirmation opens on Cancel, so a held Enter dismisses it instead of unmatching',
      confirmFocus === 'Cancel' && held.unmatches === 0 && !!held.m && held.rows === 2,
      'focus on opening: ' + JSON.stringify(confirmFocus) + '; after the repeat: ' + JSON.stringify(held));

    // Nor can a double-click on the menu's Unmatch. Its second click went on
    // into the confirmation that the first opened: at 1280x800, with the menu
    // settled, it landed on the confirmation's Cancel and turned it down
    // before anybody had read it; at 390x844, and at 1280x800 when the menu is
    // double-clicked as soon as it is up, as here, it landed elsewhere in the
    // confirmation and took the focus off its Cancel. The second click carried
    // `detail` 2. Counted at the facade, as above; then the confirmation's
    // Cancel is pressed once, after the half second within which a press is
    // still the rest of the double-click (h.waitOutRun), as a person's is.
    const unmatchesBefore = await page.evaluate(function () { return window.__zcUnmatches; });
    await page.click('#chat-menu');
    await page.waitForSelector('.modal-backdrop .modal-foot');
    const unmatchBox = await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Unmatch$/ }).boundingBox();
    await page.mouse.dblclick(Math.round(unmatchBox.x + unmatchBox.width / 2), Math.round(unmatchBox.y + unmatchBox.height / 2));
    await page.waitForFunction(function () {
      const title = document.querySelector('.modal-backdrop .modal-title');
      return !!title && /^Unmatch /.test(title.textContent);
    }, null, { timeout: 5000 }).catch(function () {});
    const doubled = await page.evaluate(function () {
      const title = document.querySelector('.modal-backdrop .modal-title');
      const active = document.activeElement;
      return {
        open: title ? title.textContent.replace(/[\u2066-\u2069]/g, '').trim() : null,
        focus: active ? (active.tagName === 'BUTTON' ? active.textContent.trim() : active.tagName) : null,
        unmatches: window.__zcUnmatches
      };
    });
    await h.waitOutRun(page);
    if (doubled.open) await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Cancel$/ }).click();
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    const stayed = await page.evaluate(function () {
      return {
        unmatches: window.__zcUnmatches,
        m: window.ZC.util.qs('m'),
        rows: document.querySelectorAll('#match-list .match-row').length
      };
    });
    t.check('a double-click on Unmatch in the conversation\'s menu goes no further than the confirmation it opens: that stays up with the focus on its Cancel, and a press on its Cancel keeps the match',
      /^Unmatch .+\?$/.test(doubled.open || '') && doubled.focus === 'Cancel' && doubled.unmatches === unmatchesBefore &&
        stayed.unmatches === unmatchesBefore && !!stayed.m && stayed.rows === 2,
      'after the double-click: ' + JSON.stringify(doubled) + '; after a press on Cancel: ' + JSON.stringify(stayed));

    /* ---- the thread nobody has written to ---- */
    // On phones the chat covers the list, so step back to it first.
    if (ctx.viewport.key === 'mobile') {
      await page.click('#chat-back');
      await page.waitForSelector('#match-list .match-row');
      // Back is `closeMatch`, which used to stop the ticker on its way out — so
      // the list a phone returns to was the one list with nothing rewriting it.
      const backTickers = await page.evaluate(function () { return window.__zcStampTickers().length; });
      t.check('going back to the list from a conversation leaves its stamps ticking',
        backTickers === 1, backTickers + ' live one-minute ticker(s) after Back');
    }
    await openConversation(page, 'Sam');
    await page.waitForSelector('#chat-log .empty');
    const empty = await page.evaluate(function () {
      const log = document.getElementById('chat-log');
      return {
        messages: log.querySelectorAll('.msg').length,
        openers: Array.prototype.map.call(log.querySelectorAll('.icebreaker'), function (node) {
          return node.textContent.trim();
        })
      };
    });
    t.check('the empty conversation shows no phantom messages', empty.messages === 0, 'msgs=' + empty.messages);
    t.check('the empty conversation offers openers', empty.openers.length > 0, 'openers=' + empty.openers.length);

    await page.locator('#chat-log .icebreaker').first().click();
    t.check('choosing an opener loads it into the composer',
      (await page.inputValue('#chat-input')) === empty.openers[0]);

    /* ---- the page never asks for the whole list again ---- */

    // The counter resets on the reload above, so the send that happened before it
    // is NOT covered — measured: putting the old `refreshMatches()` back into
    // `sendMessage` left this check green until a send was moved after the
    // reload. So: send from here, raise a focus event, and sit idle for longer
    // than the poll that used to be here. That exercises all four call sites the
    // change removes — the first paint, a message sent, a focus, and the empty
    // thread opened just above — after the last reset of the counter.
    await page.click('#chat-send');
    await page.waitForFunction(function () {
      return document.querySelectorAll('#chat-log .msg').length > 0;
    });
    await page.evaluate(function () { window.dispatchEvent(new Event('focus')); });
    await page.waitForTimeout(2500);
    const asked = await page.evaluate(function () { return window.__zcGetMatches; });
    t.check('the page never re-reads the whole conversation list',
      asked === 0,
      'ZC.store.getMatches called ' + asked + ' time(s) — the poll it replaces called it ' +
      'on a timer, on focus, on every message sent and on every empty thread opened');

    /* ---- an inbound message arrives without waiting for a tick ---- */

    // A bound, not an unbounded wait: the twenty-second poll would satisfy
    // "eventually" too. Two seconds is far longer than a push needs and far
    // shorter than the timer that used to be the only thing delivering this.
    const pushed = await page.evaluate(function () {
      const store = window.ZC.store;
      const me = window.ZC.auth.current.uid;
      return store.getMatches(me).then(function (list) {
        const target = list.filter(function (m) { return !!m.lastMessageAt; })[0] || list[0];
        const text = 'pushed at ' + Date.now();
        return store.sendMessage(target.matchId, target.otherUid, text).then(function () {
          return { matchId: target.matchId, text: text };
        });
      });
    });
    const landed = await page.waitForFunction(function (want) {
      const row = Array.prototype.filter.call(
        document.querySelectorAll('#match-list .match-row'),
        function (node) { return node.dataset.matchId === want.matchId; })[0];
      return !!row && row.textContent.indexOf(want.text) !== -1;
    }, pushed, { timeout: 2000 }).then(function () { return true; }, function () { return false; });
    t.check('a message from the other side reaches the list without waiting for a poll',
      landed,
      landed ? 'the preview updated within 2s' : 'nothing arrived in 2s — the list is not live');

    /* ---- a conversation longer than the live window ---- */

    // Firestore delivers a conversation's newest LIVE_MESSAGE_WINDOW messages,
    // oldest first, so past that length every new message SLIDES the window: the
    // delivery no longer starts with what is on screen. `renderMessages` read
    // that as history changing, rebuilt the whole log — every bubble replaced,
    // and anything the reader had selected gone with them, on every message —
    // and announced every message from the other side in the window as new.
    // (The reader's scroll position survived it, measured on both viewports: the
    // log is emptied and refilled with no layout in between.) The demo adapter
    // delivers everything and never slides, which is why no demo check could see
    // it; `?zcwindow=` gives it the Firestore shape, at a length a seeded
    // conversation can reach.
    await page.addInitScript(function () {
      const size = Number(new URLSearchParams(window.location.search).get('zcwindow')) || 0;
      if (!size) return;
      // `?zcunacked=` names a message to deliver the way the Firestore adapter
      // delivers one the server has not taken yet: marked pending.
      const unacked = new URLSearchParams(window.location.search).get('zcunacked');
      // `window.__zcDelete(ids)` leaves those messages out from then on and
      // delivers the window again, as the Firestore adapter does when they
      // are deleted: filled again from below.
      const deleted = {};
      let last = null;
      // In the order the Firestore adapter's query gives them, by stamp, so a
      // message stamped before what is drawn arrives above it here too. The
      // demo adapter delivers them in the order it stored them, and sort
      // keeps that order between equal stamps.
      const byStamp = function (a, b) { return Date.parse(a.createdAt) - Date.parse(b.createdAt); };
      const deliver = function () {
        last.cb(last.list.filter(function (message) { return !deleted[message.id]; }).sort(byStamp).slice(-size).map(function (message) {
          return unacked && message.text === unacked ? Object.assign({}, message, { pending: true }) : message;
        }));
      };
      const wrap = function () {
        if (!window.ZC || !window.ZC.store || window.ZC.store.__windowed) return;
        window.ZC.store.__windowed = true;
        const real = window.ZC.store.listenMessages;
        window.ZC.store.listenMessages = function (matchId, cb) {
          return real.call(window.ZC.store, matchId, function (list) {
            if (!Array.isArray(list)) {
              cb(list);
              return;
            }
            last = { list: list, cb: cb };
            deliver();
          });
        };
        window.__zcDelete = function (ids) {
          ids.forEach(function (id) { deleted[id] = true; });
          if (last) deliver();
        };
      };
      // Once auth.js has run, as the first hook in this file says.
      document.addEventListener('load', function shared(event) {
        if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
        document.removeEventListener('load', shared, true);
        wrap();
      }, true);
      document.addEventListener('DOMContentLoaded', wrap);
      window.setTimeout(wrap, 0);
      window.setTimeout(wrap, 50);
    });
    const WINDOW = 20;
    const long = await page.evaluate(async function () {
      const store = window.ZC.store;
      const me = window.ZC.auth.current.uid;
      const list = await store.getMatches(me);
      const target = list.filter(function (m) { return !!m.lastMessageAt; })[0] || list[0];
      // Both sides, so a rebuild has plenty from the other side to over-announce.
      for (let i = 0; i < 24; i += 1) {
        await store.sendMessage(target.matchId, i % 2 ? target.otherUid : me, 'earlier message ' + i);
      }
      return { matchId: target.matchId, otherUid: target.otherUid, name: String(target.other.displayName || '').trim() };
    });
    await page.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(long.matchId) + '&zcwindow=' + WINDOW,
      { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(function (size) {
      return document.querySelectorAll('#chat-log .msg').length === size;
    }, WINDOW);

    // On a phone the open conversation used to be sized by its content: the
    // log never scrolled, the page did, and a long thread opened at its oldest
    // message with the newest and the composer far below the screen. It is now
    // the screen between the header and the tab bar, and its log scrolls.
    //
    // On a laptop the chat was min(74vh, 720px) tall wherever the page heading
    // ended: at 1280x800 its composer finished at 826px, below the window, and
    // the page scrolled 475px to reach it. The page fills the window there now.
    {
      const opened = await page.evaluate(function () {
        const msgs = document.querySelectorAll('#chat-log .msg');
        const newest = msgs[msgs.length - 1].getBoundingClientRect();
        const form = document.getElementById('chat-form').getBoundingClientRect();
        // The tab bar is the floor where it shows; on a wide screen it is
        // hidden and measures nothing, and the window's edge is the floor.
        const bar = document.querySelector('.tabbar');
        const shown = bar && bar.getBoundingClientRect().height > 0;
        const floor = shown ? bar.getBoundingClientRect().top : window.innerHeight;
        return {
          newest: [Math.round(newest.top), Math.round(newest.bottom)],
          composerBottom: Math.round(form.bottom),
          floor: Math.round(floor),
          pageScroll: document.scrollingElement.scrollHeight - window.innerHeight
        };
      });
      t.check('a long conversation opens at its newest message, with the composer on screen',
        opened.newest[0] >= 0 && opened.newest[1] <= opened.floor && opened.composerBottom <= opened.floor &&
          opened.pageScroll <= 1,
        JSON.stringify(opened));
    }

    // Part way up, so a jump in either direction is distinguishable from staying.
    // Whichever box actually scrolls: the log is its own scroller at both
    // sizes now, but this measures whichever one moves rather than assuming.
    const placed = await page.evaluate(function () {
      const log = document.getElementById('chat-log');
      const scroller = log.scrollHeight > log.clientHeight + 1 ? log : document.scrollingElement;
      const first = log.querySelector('.msg');
      first.dataset.zcFirst = '1';
      // `instant`, because the page's own scroll is `scroll-behavior: smooth`
      // and would still be travelling when it is read back.
      scroller.scrollTo({ top: Math.floor((scroller.scrollHeight - scroller.clientHeight) / 3), behavior: 'instant' });
      // A reader part way through copying something out of the conversation.
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.selectAllChildren(first.querySelector('.msg-text'));
      return {
        which: scroller === log ? 'the log' : 'the page',
        scrollTop: scroller.scrollTop,
        room: scroller.scrollHeight - scroller.clientHeight,
        selected: selection.toString()
      };
    });
    const pastWindow = 'one past the window ' + Date.now();
    await page.evaluate(function (send) {
      return window.ZC.store.sendMessage(send.matchId, send.otherUid, send.text);
    }, { matchId: long.matchId, otherUid: long.otherUid, text: pastWindow });
    await page.waitForFunction(function (needle) {
      return document.getElementById('chat-log').textContent.indexOf(needle) !== -1;
    }, pastWindow);
    const slid = await page.evaluate(function (which) {
      const log = document.getElementById('chat-log');
      const scroller = which === 'the log' ? log : document.scrollingElement;
      return {
        status: document.getElementById('chat-status').textContent,
        scrollTop: scroller.scrollTop,
        kept: !!log.querySelector('.msg[data-zc-first="1"]'),
        selected: window.getSelection().toString()
      };
    }, placed.which);
    t.check('one message past the live window is announced as one message',
      slid.status === 'New message from ' + long.name + ': ' + pastWindow,
      JSON.stringify(slid.status));
    t.check('and the log is extended, not rebuilt: what the reader had selected stays selected, and so do they',
      slid.kept && placed.selected.length > 0 && slid.selected === placed.selected &&
      placed.room > 0 && placed.scrollTop > 0 && Math.abs(slid.scrollTop - placed.scrollTop) <= 1,
      placed.which + ' scrolled to ' + placed.scrollTop + ' of ' + placed.room + ', then ' + slid.scrollTop +
      (slid.kept ? '' : '; the log was rebuilt — the first bubble is a new node') +
      '; selected ' + JSON.stringify(placed.selected.slice(0, 20)) + ' -> ' + JSON.stringify(slid.selected.slice(0, 20)));

    /* ---- a message the window slides past before the server takes it ---- */

    // The Firestore adapter marks a message pending until the server has taken
    // it, and its bubble says "Sending…" until a delivery has it without the
    // mark. A window that slides past it first leaves it out of the deliveries
    // after that, so kept with the rest of what slid, it said "Sending…" for
    // good. It is taken off, and only it: what slid with it stays drawn, and
    // what the reader had selected stays selected, which drawing the log
    // again would lose. `?zcunacked=` has the wrapper above deliver one
    // message the way that adapter delivers it before the server has it, and
    // a window of three slides past it in three messages, one delivery each:
    // the demo store delivers on every write.
    const UNACKED = 'not taken yet ' + Date.now();
    await page.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(long.matchId) + '&zcwindow=3&zcunacked=' +
      encodeURIComponent(UNACKED), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(function () { return document.querySelectorAll('#chat-log .msg').length === 3; });
    const readUnacked = function () {
      return page.evaluate(function () {
        const log = document.getElementById('chat-log');
        return {
          texts: Array.prototype.map.call(log.querySelectorAll('.msg .msg-text'), function (n) { return n.textContent; }),
          stamps: Array.prototype.map.call(log.querySelectorAll('.msg .msg-time'), function (n) { return n.textContent; }),
          kept: !!log.querySelector('.msg[data-zc-first="1"]'),
          selected: window.getSelection().toString()
        };
      });
    };
    await page.evaluate(function () {
      const first = document.querySelector('#chat-log .msg');
      first.dataset.zcFirst = '1';
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.selectAllChildren(first.querySelector('.msg-text'));
    });
    const unackedBefore = await readUnacked();
    const unackedLater = [1, 2, 3].map(function (n) { return 'after it ' + n + ' ' + Date.now(); });
    let unackedDrawn = null;
    for (const say of [UNACKED].concat(unackedLater)) {
      await page.evaluate(function (send) {
        const from = send.text === send.unacked ? window.ZC.auth.current.uid : send.otherUid;
        return window.ZC.store.sendMessage(send.matchId, from, send.text);
      }, { matchId: long.matchId, otherUid: long.otherUid, unacked: UNACKED, text: say });
      await page.waitForFunction(function (needle) {
        return document.getElementById('chat-log').textContent.indexOf(needle) !== -1;
      }, say);
      if (say === UNACKED) unackedDrawn = await readUnacked();
    }
    const unackedAfter = await readUnacked();
    const unackedWant = unackedBefore.texts.concat(unackedLater);
    const unackedLeft = unackedAfter.texts.indexOf(UNACKED);
    t.check('a message the window slides past before the server takes it is taken off, alone: what slid with it, and what the reader had selected, stay',
      /Sending/.test(unackedDrawn.stamps[unackedDrawn.texts.indexOf(UNACKED)] || '') &&
        JSON.stringify(unackedAfter.texts) === JSON.stringify(unackedWant) &&
        !unackedAfter.stamps.some(function (stamp) { return /Sending/.test(stamp); }) &&
        unackedAfter.kept && unackedBefore.selected.length > 0 && unackedAfter.selected === unackedBefore.selected,
      'drawn as ' + JSON.stringify(unackedDrawn.stamps[unackedDrawn.texts.indexOf(UNACKED)]) + ', then ' +
        (unackedLeft === -1 ? 'gone' : 'still there as ' + JSON.stringify(unackedAfter.stamps[unackedLeft])) + '; ' +
        unackedAfter.texts.length + ' bubbles, ' + unackedWant.length + ' wanted' +
        (unackedAfter.kept ? '' : '; the log was rebuilt') +
        '; selected ' + JSON.stringify(unackedBefore.selected.slice(0, 18)) + ' -> ' + JSON.stringify(unackedAfter.selected.slice(0, 18)));

    /* ---- a window filled again from below while its conversation is deleted ---- */

    // A message deleted out of a full window lets the next older one in, so
    // the delivery after it starts with a message the log never drew. The log
    // was drawn again, and every message from the other side it had not drawn
    // before was announced as new. Measured in round 31 against the
    // emulators, ending a conversation of 450 messages with it open on both
    // people's pages: the other person's page said "New message from" the one
    // ending it for 44 old messages, one at a time, and wrote markRead for
    // each. Here `__zcDelete` (above) takes six messages out of the middle of
    // a window of 20 and delivers it again, filled from below: nothing may be
    // said about new messages and no counter cleared. A message that does
    // arrive after it is still announced, as one. Run without the rule in
    // renderMessages that keeps the older ones quiet, the page said "3 new
    // messages from" the other person and wrote markRead once, at 390x844
    // and at 1280x800.
    await page.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(long.matchId) + '&zcwindow=' + WINDOW,
      { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(function (size) {
      return document.querySelectorAll('#chat-log .msg').length === size;
    }, WINDOW);
    const refilled = await page.evaluate(async function () {
      const probe = window.__zcRefill = { said: [], marks: 0 };
      const status = document.getElementById('chat-status');
      new MutationObserver(function () {
        if (status.textContent) probe.said.push(status.textContent);
      }).observe(status, { childList: true, characterData: true, subtree: true });
      const realMark = window.ZC.store.markRead;
      window.ZC.store.markRead = function () {
        probe.marks += 1;
        return realMark.apply(window.ZC.store, arguments);
      };
      const drawn = function () {
        return Array.prototype.map.call(document.querySelectorAll('#chat-log .msg'), function (node) {
          return { id: node.dataset.id, text: node.querySelector('.msg-text').textContent };
        });
      };
      const before = drawn();
      window.__zcDelete(before.slice(5, 11).map(function (one) { return one.id; }));
      await new Promise(function (resolve) { setTimeout(resolve, 300); });
      const after = drawn().map(function (one) { return one.text; });
      return {
        after: after.length,
        below: after.filter(function (text) {
          return !before.some(function (one) { return one.text === text; });
        }),
        said: probe.said.slice(),
        marks: probe.marks
      };
    });
    const arriving = 'after the deletes ' + Date.now();
    await page.evaluate(function (send) {
      return window.ZC.store.sendMessage(send.matchId, send.otherUid, send.text);
    }, { matchId: long.matchId, otherUid: long.otherUid, text: arriving });
    await page.waitForFunction(function (needle) {
      return document.getElementById('chat-log').textContent.indexOf(needle) !== -1;
    }, arriving);
    const arrived = await page.evaluate(function () { return document.getElementById('chat-status').textContent; });
    t.check('a window filled again from below as its conversation is deleted says nothing about new messages and clears no counter, and a message that arrives after it is announced as one',
      refilled.after === WINDOW && refilled.below.length === 6 &&
        !refilled.said.some(function (line) { return /new message/i.test(line); }) && refilled.marks === 0 &&
        arrived === 'New message from ' + long.name + ': ' + arriving,
      'drew ' + refilled.after + ', ' + refilled.below.length + ' of them from below (' + refilled.below.slice(0, 3).join(', ') +
        '); said ' + JSON.stringify(refilled.said) + '; markRead ' + refilled.marks + '; then said ' + JSON.stringify(arrived));

    /* ---- a message that reaches the window stamped before what came after it ---- */

    // Firestore orders a conversation by stamp, so a message that reaches it
    // late, stamped before what has been written since, arrives above what
    // the page has drawn: a send a phone held with no connection while its
    // owner wrote from a laptop, or one from a phone whose clock is slow.
    // The log is drawn again for it, and it is new. The rule that keeps a
    // window filled from below quiet was first written in round 31 on each
    // author's own stamps, nothing stamped at or before the oldest message
    // its author had on screen, which counted such a message as old; what
    // decides now is what the delivery leaves out (renderMessages). Here the
    // reader's own two messages are the newest when a window of two is
    // opened, the other person writes, and their next message is stamped
    // halfway between the reader's last and theirs: it pushes the reader's
    // off the bottom and lands above theirs, and it must be announced, as
    // one. The window opens on the reader's own messages because a
    // continuation keeps drawn what slides off it, and an older message of
    // the other person's on screen would have let that rule announce this
    // one too. Run with that rule, the page said nothing for it, at 390x844
    // and at 1280x800, with 111 and 135 ms between the stamps either side.
    const BETWEEN_MINE = ['mine, first of two ' + Date.now(), 'mine, second of two ' + Date.now()];
    await page.evaluate(async function (send) {
      const me = window.ZC.auth.current.uid;
      for (const text of send.texts) await window.ZC.store.sendMessage(send.matchId, me, text);
    }, { matchId: long.matchId, texts: BETWEEN_MINE });
    await page.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(long.matchId) + '&zcwindow=2',
      { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(function (mine) {
      const drawn = Array.prototype.map.call(document.querySelectorAll('#chat-log .msg .msg-text'), function (node) { return node.textContent; });
      return drawn.length === 2 && drawn[0] === mine[0] && drawn[1] === mine[1];
    }, BETWEEN_MINE);
    const BETWEEN_THEIRS = 'theirs, from the laptop ' + Date.now();
    const BETWEEN_LATE = 'theirs, from a phone a little slow ' + Date.now();
    const between = await page.evaluate(async function (send) {
      const store = window.ZC.store;
      const drawn = function () {
        return Array.prototype.map.call(document.querySelectorAll('#chat-log .msg .msg-text'), function (node) { return node.textContent; });
      };
      // Whether it is drawn within five seconds.
      const until = function (text) {
        const deadline = Date.now() + 5000;
        return new Promise(function (resolve) {
          const look = function () {
            if (drawn().indexOf(text) !== -1) resolve(true);
            else if (Date.now() > deadline) resolve(false);
            else setTimeout(look, 20);
          };
          look();
        });
      };
      await store.sendMessage(send.matchId, send.otherUid, send.theirs);
      if (!(await until(send.theirs))) return { first: 'theirs was never drawn', said: [], log: drawn() };
      const first = document.getElementById('chat-status').textContent;
      // Halfway between the stored stamps of the reader's last message and
      // the other person's.
      const stored = JSON.parse(localStorage.getItem(store.KEYS.messages))[send.matchId];
      const at = function (text) {
        return Date.parse(stored.filter(function (message) { return message.text === text; })[0].createdAt);
      };
      const stamp = new Date(Math.round((at(send.mine) + at(send.theirs)) / 2)).toISOString();
      const said = [];
      const status = document.getElementById('chat-status');
      const observer = new MutationObserver(function () {
        if (status.textContent) said.push(status.textContent);
      });
      observer.observe(status, { childList: true, characterData: true, subtree: true });
      // Only the stamp sendMessage takes from nowIso, as the Firebase spec
      // moves it for a send held a day.
      const realIso = Date.prototype.toISOString;
      Date.prototype.toISOString = function () {
        const stack = String(new Error().stack || '');
        return /\bnowIso\b/.test(stack) && /\bsendMessage\b/.test(stack) ? stamp : realIso.call(this);
      };
      try {
        await store.sendMessage(send.matchId, send.otherUid, send.late);
      } finally {
        Date.prototype.toISOString = realIso;
      }
      const late = await until(send.late);
      await new Promise(function (resolve) { setTimeout(resolve, 300); });
      observer.disconnect();
      const kept = JSON.parse(localStorage.getItem(store.KEYS.messages))[send.matchId].filter(function (message) {
        return message.text === send.late;
      })[0];
      return {
        first: first, gap: at(send.theirs) - at(send.mine), stamped: !!kept && kept.createdAt === stamp, drawnLate: late,
        said: said, log: drawn()
      };
    }, { matchId: long.matchId, otherUid: long.otherUid, mine: BETWEEN_MINE[1], theirs: BETWEEN_THEIRS, late: BETWEEN_LATE });
    t.check('a message stamped before what its author has written since, landing above it in the window, is announced as one',
      between.first === 'New message from ' + long.name + ': ' + BETWEEN_THEIRS && between.gap > 1 && between.stamped && between.drawnLate &&
        JSON.stringify(between.said) === JSON.stringify(['New message from ' + long.name + ': ' + BETWEEN_LATE]) &&
        JSON.stringify(between.log) === JSON.stringify([BETWEEN_LATE, BETWEEN_THEIRS]),
      'first said ' + JSON.stringify(between.first) + '; ' + between.gap + ' ms between the two stamps; stamped between them ' +
        between.stamped + '; then said ' + JSON.stringify(between.said) + '; drawn ' + JSON.stringify(between.log));

    /* ---- a message from below that carries the stamp of the one it replaces ---- */

    // What a window filled again from below takes in is told by the newest
    // stamp of what the delivery leaves out: nothing stamped at or before it
    // is new (renderMessages). Two messages can carry one stamp, to the
    // millisecond: two devices writing at once can stamp them so, and so can
    // two sends a script makes on one page, one after the other, though a
    // person sending by hand from one page cannot. The message that comes in
    // from below in place of one deleted can then carry the deleted one's
    // stamp, and with "before" in that comparison in place of "at or before"
    // it was announced as new: measured on 68e3c1e with `<` there, the page
    // said "New message from" the other person for it, at 390x844 and at
    // 1280x800, and every other check held. Here two messages of the other
    // person's are stored with one stamp and two of the reader's after them,
    // a millisecond apart; a window of three opens on the second of the two
    // and the reader's, that second one is deleted, and the first comes in
    // from below: nothing may be said about new messages and no counter
    // cleared.
    const SAME_STAMP = ['theirs, first at one stamp ' + Date.now(), 'theirs, second at the same stamp ' + Date.now()];
    const AFTER_SAME = ['mine, after the two ' + Date.now(), 'mine, newest ' + Date.now()];
    const sameStamped = await page.evaluate(async function (send) {
      const store = window.ZC.store;
      const me = window.ZC.auth.current.uid;
      const at = Date.now();
      const plan = [
        { from: send.otherUid, text: send.same[0], stamp: new Date(at).toISOString() },
        { from: send.otherUid, text: send.same[1], stamp: new Date(at).toISOString() },
        { from: me, text: send.after[0], stamp: new Date(at + 1).toISOString() },
        { from: me, text: send.after[1], stamp: new Date(at + 2).toISOString() }
      ];
      // Only the stamp sendMessage takes from nowIso, as above.
      let stamp = null;
      const realIso = Date.prototype.toISOString;
      Date.prototype.toISOString = function () {
        const stack = String(new Error().stack || '');
        return stamp && /\bnowIso\b/.test(stack) && /\bsendMessage\b/.test(stack) ? stamp : realIso.call(this);
      };
      try {
        for (const one of plan) {
          stamp = one.stamp;
          await store.sendMessage(send.matchId, one.from, one.text);
        }
      } finally {
        Date.prototype.toISOString = realIso;
      }
      const stored = JSON.parse(localStorage.getItem(store.KEYS.messages))[send.matchId];
      return plan.map(function (one) {
        const kept = stored.filter(function (message) { return message.text === one.text; })[0];
        return kept ? kept.createdAt : null;
      });
    }, { matchId: long.matchId, otherUid: long.otherUid, same: SAME_STAMP, after: AFTER_SAME });
    await page.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(long.matchId) + '&zcwindow=3',
      { waitUntil: 'domcontentloaded' });
    const sameOpened = await page.waitForFunction(function (want) {
      const drawn = Array.prototype.map.call(document.querySelectorAll('#chat-log .msg .msg-text'), function (node) { return node.textContent; });
      return JSON.stringify(drawn) === JSON.stringify(want);
    }, [SAME_STAMP[1], AFTER_SAME[0], AFTER_SAME[1]], { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const sameRefilled = !sameOpened ? { said: [], marks: 0, log: [] } : await page.evaluate(async function (deleted) {
      const probe = { said: [], marks: 0 };
      const status = document.getElementById('chat-status');
      new MutationObserver(function () {
        if (status.textContent) probe.said.push(status.textContent);
      }).observe(status, { childList: true, characterData: true, subtree: true });
      const realMark = window.ZC.store.markRead;
      window.ZC.store.markRead = function () {
        probe.marks += 1;
        return realMark.apply(window.ZC.store, arguments);
      };
      const drawn = function () {
        return Array.prototype.map.call(document.querySelectorAll('#chat-log .msg .msg-text'), function (node) { return node.textContent; });
      };
      const node = Array.prototype.filter.call(document.querySelectorAll('#chat-log .msg'), function (one) {
        return one.querySelector('.msg-text').textContent === deleted;
      })[0];
      window.__zcDelete([node.dataset.id]);
      await new Promise(function (resolve) { setTimeout(resolve, 300); });
      return { said: probe.said.slice(), marks: probe.marks, log: drawn() };
    }, SAME_STAMP[1]);
    t.check('a window filled again from below with a message that carries, to the millisecond, the stamp of the one deleted says nothing about new messages and clears no counter',
      sameStamped[0] !== null && sameStamped[0] === sameStamped[1] && sameStamped[1] < sameStamped[2] && sameOpened &&
        JSON.stringify(sameRefilled.log) === JSON.stringify([SAME_STAMP[0], AFTER_SAME[0], AFTER_SAME[1]]) &&
        !sameRefilled.said.some(function (line) { return /new message/i.test(line); }) && sameRefilled.marks === 0,
      'stamped ' + JSON.stringify(sameStamped) + '; ' +
        (sameOpened ? '' : 'the window of three never opened on the second of the two and the reader\'s; ') +
        'drawn after the delete ' + JSON.stringify(sameRefilled.log) + '; said ' + JSON.stringify(sameRefilled.said) +
        '; markRead ' + sameRefilled.marks);

    /* ---- the two ways a list can fail, which are not the same thing ---- */

    // Both are injected through the URL rather than by patching the live page: each
    // needs its own fresh document, and a wrapper applied to the old one goes with
    // it on navigation. Same deferred-wrap shape as the counter above — `window.ZC`
    // does not exist yet when an init script runs.
    await page.addInitScript(function () {
      window.__zcSubs = 0;
      const params = new URLSearchParams(window.location.search);
      if (params.get('zcoffline') === '1') {
        // What `startListDeadline` reads. The page must not sit for twelve seconds
        // waiting for a delivery a browser that knows it is offline will not get.
        Object.defineProperty(window.navigator, 'onLine', { get: function () { return false; } });
      }
      let calls = 0;
      let badgeCalls = 0;
      let likeCalls = 0;
      window.__zcBadgeSubs = 0;
      window.__zcLikeSubs = 0;
      const dead = params.get('zcdead') === '1';
      const deadBadge = params.get('zcdeadbadge') === '1';
      const deadLikes = params.get('zcdeadlikes') === '1';
      const deadLater = params.get('zcdeadlater') === '1';
      const silent = params.get('zcsilent') === '1';
      const wrap = function () {
        if (!window.ZC || !window.ZC.store || window.ZC.store.__wrapped) return;
        window.ZC.store.__wrapped = true;

        // The nav badge's own stream, wrapped the same way the list's is below.
        // It shares the store's match stream with the list but subscribes through
        // a different method, so killing one says nothing about the other.
        const realMatches = window.ZC.store.listenMatches;
        window.ZC.store.listenMatches = function (uid, cb, onError) {
          window.__zcBadgeSubs += 1;
          badgeCalls += 1;
          if (deadBadge && badgeCalls === 1) {
            // Guarded, because the point of the check is that `onError` used not
            // to be passed at all: calling an undefined handler would throw here
            // instead of reporting what the page does with the death.
            window.setTimeout(function () {
              if (typeof onError === 'function') onError(new Error('Missing or insufficient permissions.'));
            }, 0);
            return function () { /* already over */ };
          }
          return realMatches.call(window.ZC.store, uid, cb, onError);
        };

        // Which of the two who-liked-you reads the page makes. The free plan must
        // ask for a number; only premium may ask for the people.
        window.__zcLikesList = 0;
        window.__zcLikesCount = 0;
        const realList = window.ZC.store.getLikesReceived;
        window.ZC.store.getLikesReceived = function () {
          window.__zcLikesList += 1;
          return realList.apply(window.ZC.store, arguments);
        };
        const realCount = window.ZC.store.countLikesReceived;
        window.ZC.store.countLikesReceived = function () {
          window.__zcLikesCount += 1;
          return realCount.apply(window.ZC.store, arguments);
        };

        // The premium who-liked-you badge, killed the same way. Guarded for the
        // same reason as above: the defect was that no handler was passed.
        const realLikes = window.ZC.store.listenLikesReceived;
        window.ZC.store.listenLikesReceived = function (uid, cb, onError) {
          window.__zcLikeSubs += 1;
          likeCalls += 1;
          if (deadLikes && likeCalls === 1) {
            window.setTimeout(function () {
              if (typeof onError === 'function') onError(new Error('Missing or insufficient permissions.'));
            }, 0);
            return function () { /* already over */ };
          }
          return realLikes.call(window.ZC.store, uid, cb, onError);
        };

        const real = window.ZC.store.listenMatchViews;
        window.ZC.store.listenMatchViews = function (uid, onViews, onError) {
          window.__zcSubs += 1;
          calls += 1;
          if (dead && calls === 1) {
            window.setTimeout(function () { onError(new Error('Missing or insufficient permissions.')); }, 0);
            return function () { /* already over */ };
          }
          // Dies AFTER delivering — the list has loaded, and then the stream goes.
          if (deadLater && calls === 1) {
            let stopReal = null;
            let killed = false;
            stopReal = real.call(window.ZC.store, uid, function (views) {
              onViews(views);
              if (killed) return;
              killed = true;
              window.setTimeout(function () {
                if (stopReal) stopReal();
                window.__zcKilledAfterLoad = true;
                onError(new Error('Missing or insufficient permissions.'));
              }, 0);
            }, onError);
            return function () { if (stopReal) stopReal(); };
          }
          // A stream that is open and simply never delivers — which is what an
          // `onSnapshot` does with no network and no offline persistence.
          if (silent) return function () { /* nothing to unsubscribe */ };
          return real.call(window.ZC.store, uid, onViews, onError);
        };
      };
      // Once auth.js has run, as the first hook in this file says.
      document.addEventListener('load', function shared(event) {
        if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
        document.removeEventListener('load', shared, true);
        wrap();
      }, true);
      document.addEventListener('DOMContentLoaded', wrap);
      window.setTimeout(wrap, 0);
      window.setTimeout(wrap, 50);
    });

    // 1. A stream that DIED. Nothing more is coming, so the page has to let go of
    // the subscription — otherwise `subscribeList` is a no-op forever and the retry
    // button is the only way back, from a failure a reconnect may already have
    // fixed.
    ctx.session.expectConsoleError(/conversation list stopped/);
    await page.goto(ctx.base + '/matches.html?zcdead=1', { waitUntil: 'domcontentloaded' });
    const failed = await page.waitForSelector('#list-error:not(.hidden)', { timeout: 5000 })
      .then(function () { return true; }, function () { return false; });
    t.check('a conversation list that cannot load says so instead of showing none',
      failed, failed ? 'the error state is shown' : '#list-error never appeared');

    await page.evaluate(function () { window.dispatchEvent(new Event('focus')); });
    // Presence, not visibility: on a phone the panes swap, and the claim is that the
    // list came back rather than that it is the thing on screen.
    const recovered = await page.waitForFunction(function () {
      return document.querySelectorAll('#match-list .match-row').length > 0;
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const deadSubs = await page.evaluate(function () { return window.__zcSubs; });
    t.check('and returning to the tab re-subscribes rather than leaving it stuck',
      recovered && deadSubs === 2,
      recovered ? deadSubs + ' subscription(s) — the second is the recovery'
        : 'the list never came back after ' + deadSubs + ' subscription(s); a dead ' +
          'stream the page still holds makes every re-subscribe a no-op');

    // 1a. A list that LOADED, and then lost its stream. Case 1 kills the stream
    // before its first delivery, so its recovery goes through `firstViews`, the
    // one place the error was cleared. This one cannot: the first delivery has
    // already happened, so the retry's rows arrived under an error panel that
    // never went away — `renderList` hides the list while `state.error` is set.
    //
    // Whether the error panel was ever VISIBLE is not the claim, and is not
    // observable reliably: `pageshow` re-subscribes on its own, so with the fix
    // the panel can come and go between two polls. The claim is the end state
    // after a death that is known to have happened, which the hook records.
    await page.goto(ctx.base + '/matches.html?zcdeadlater=1', { waitUntil: 'domcontentloaded' });
    const laterFailed = await page.waitForFunction(function () { return window.__zcKilledAfterLoad === true; },
      null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    await page.evaluate(function () { window.dispatchEvent(new Event('focus')); });
    const laterBack = await page.waitForFunction(function () {
      const error = document.getElementById('list-error');
      const rows = document.querySelectorAll('#match-list .match-row');
      const list = document.getElementById('match-list');
      return window.__zcSubs >= 2 && error.classList.contains('hidden') &&
        rows.length > 0 && !list.classList.contains('hidden');
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const laterState = await page.evaluate(function () {
      return {
        subs: window.__zcSubs,
        errorShown: !document.getElementById('list-error').classList.contains('hidden'),
        rows: document.querySelectorAll('#match-list .match-row').length
      };
    });
    t.check('a list that loaded, lost its stream and came back clears its error and shows the rows',
      laterFailed && laterBack,
      (laterFailed ? '' : 'the stream was never killed, so this tested nothing — ') + JSON.stringify(laterState));

    // 1b. The same death, on the NAV BADGE's subscription rather than the list's.
    // `app.js` passed no error handler at all, so when the shared stream died the
    // store cleared its subscribers and deleted the record while `matchStop` kept
    // holding a live-looking handle to it — and the `if (!matchStop)` guard then
    // refused every re-subscription for the life of the page. The list recovered on
    // focus and the badge beside it sat on a stale number with nothing said.
    ctx.session.expectConsoleError(/badge could not update/);
    await page.goto(ctx.base + '/matches.html?zcdeadbadge=1', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    const badgeBefore = await page.evaluate(function () { return window.__zcBadgeSubs; });
    await page.evaluate(function () { window.dispatchEvent(new Event('focus')); });
    const badgeBack = await page.waitForFunction(function () {
      return window.__zcBadgeSubs >= 2;
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const badgeSubs = await page.evaluate(function () { return window.__zcBadgeSubs; });
    // Handed back, not cleared. The offline case below runs while case 1's
    // pattern is still in force and relies on it; clearing here made its
    // "conversation list stopped" line an unexpected console error.
    ctx.session.expectConsoleError(/conversation list stopped/);
    t.check('a nav badge whose stream dies re-subscribes instead of freezing',
      badgeBack && badgeSubs === 2,
      badgeSubs + ' badge subscription(s) after a death and a focus (was ' + badgeBefore +
      ' before) — without an onError the handle is never released and every ' +
      're-subscribe is a no-op, so the count stays at 1 forever');

    // 1c. Its sibling, the premium who-liked-you badge, which kept the defect 1b
    // fixed: `listenLikesReceived` took no error handler and `app.js` passed
    // none, so a dead likes stream left `likeStop` holding a dead handle and
    // `if (!likeStop)` refused every re-subscription. Premium is set through the
    // store as a fixture — the badge only subscribes on a plan that sees likes —
    // and put back afterwards so nothing below runs on a plan it did not expect.
    await page.evaluate(function () {
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, { plan: 'premium' });
    });
    ctx.session.expectConsoleError(/badge could not update/);
    await page.goto(ctx.base + '/matches.html?zcdeadlikes=1', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    const likesSubscribed = await page.waitForFunction(function () {
      return window.__zcLikeSubs >= 1;
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    await page.evaluate(function () { window.dispatchEvent(new Event('focus')); });
    const likesBack = await page.waitForFunction(function () {
      return window.__zcLikeSubs >= 2;
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const likeSubs = await page.evaluate(function () { return window.__zcLikeSubs; });
    await page.waitForSelector('#likes-card:not(.hidden)', { timeout: 5000 }).catch(function () { return null; });
    const premiumReads = await page.evaluate(function () {
      return { list: window.__zcLikesList, count: window.__zcLikesCount };
    });
    await page.evaluate(function () {
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, { plan: 'free' });
    });
    ctx.session.expectConsoleError(/conversation list stopped/);
    t.check('a premium likes badge whose stream dies re-subscribes instead of freezing',
      likesSubscribed && likesBack && likeSubs === 2,
      likeSubs + ' likes subscription(s) after a death and a focus' +
      (likesSubscribed ? '' : ' — it never subscribed at all, so the plan fixture did not take'));

    // 1d. The free plan's who-liked-you panel draws placeholder faces beside
    // "free accounts never receive the real ones", and used to fetch the real
    // ones anyway — `getLikesReceived(...).length` — then draw only the number.
    // Premium is the control, measured on the page above: it must still ask for
    // the people, or "free never asks" would pass against a page that asks
    // nobody anything.
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#likes-card:not(.hidden)', { timeout: 5000 });
    const freeReads = await page.evaluate(function () {
      return {
        list: window.__zcLikesList,
        count: window.__zcLikesCount,
        panel: (document.getElementById('likes-body').textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80)
      };
    });
    t.check('on the free plan the who-liked-you panel asks for a number, never for the people',
      freeReads.list === 0 && freeReads.count >= 1 && premiumReads.list >= 1,
      'free: ' + freeReads.list + ' list read(s), ' + freeReads.count + ' count read(s) — "' + freeReads.panel +
      '"; premium (control): ' + premiumReads.list + ' list read(s)');

    // 1e. Who liked you counts everyone waiting on an answer, and the store
    // applies only block lists to that. The deck applies the engine's hard
    // filters as well, so a viewer who narrows their own filters has likers
    // the deck will never show — and Premium was told every one of them "liked
    // you and is still in your deck", with a link to Discover that led nowhere.
    // Fifty kilometres leaves five of the nine seeded likers outside the deck.
    // One of them also pauses Discover, which keeps her out whatever this
    // account's filters say, so Settings is no answer for her and the panel
    // may not send her there. Both decks are worked out the way dashboard.js
    // builds one, the store's candidates ranked by the engine, which drops
    // whoever fails a filter: once as this account is, and once with its own
    // filters opened all the way, which is what widening them can reach.
    const distanceWas = await page.evaluate(function () {
      const uid = window.ZC.auth.current.uid;
      return window.ZC.store.getUser(uid).then(function (me) {
        const was = me.preferences.maxDistanceKm;
        return window.ZC.store.updateUser('fatima-bennani', { preferences: { discoverable: false } })
          .then(function () {
            return window.ZC.store.updateUser(uid, { plan: 'premium', preferences: { maxDistanceKm: 50 } });
          })
          .then(function () { return was; });
      });
    });
    const readLikes = function () {
      return page.evaluate(async function () {
        const uid = window.ZC.auth.current.uid;
        const me = await window.ZC.store.getUser(uid);
        const pool = await window.ZC.store.listCandidates(uid, { limit: 1000 });
        const deckOf = function (viewer) {
          return window.ZC.matching.rankCandidates(viewer, pool, {}).map(function (r) { return r.uid; });
        };
        const deck = deckOf(me);
        const wide = deckOf(Object.assign({}, me, {
          preferences: Object.assign({}, me.preferences, { interestedIn: [], ageMin: null, ageMax: null, maxDistanceKm: null })
        }));
        const likers = await window.ZC.store.getLikesReceived(uid);
        const body = document.getElementById('likes-body');
        const text = (body.textContent || '').replace(/\s+/g, ' ').trim();
        const claim = /(\d+|One) (?:people|person) liked you and (?:are|is) still in your deck/.exec(text);
        const navBadge = document.querySelector('[data-badge="dashboard"]');
        return {
          likers: likers.map(function (doc) {
            return { name: doc.displayName, inDeck: deck.indexOf(doc.uid) !== -1, inWide: wide.indexOf(doc.uid) !== -1 };
          }),
          entries: Array.prototype.map.call(body.querySelectorAll('.new-match'), function (node) {
            return { label: node.getAttribute('aria-label') || node.textContent.trim(), href: node.getAttribute('href') };
          }),
          claim: claim ? (claim[1] === 'One' ? 1 : Number(claim[1])) : 0,
          badge: navBadge ? navBadge.textContent.trim() : null,
          text: text
        };
      });
    };
    const namedIn = function (people) {
      return function (e) { return people.some(function (l) { return e.label.indexOf(l.name + ' ') === 0; }); };
    };
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#likes-card:not(.hidden) #likes-body > *', { timeout: 5000 });
    // The nav badge is painted by its own subscription; it is compared below,
    // so it has to have spoken. Bounded, so a badge that never does is reported.
    await page.waitForFunction(function () {
      const node = document.querySelector('[data-badge="dashboard"]');
      return !!node && node.textContent.trim() !== '';
    }, null, { timeout: 5000 }).catch(function () {});
    const narrowed = await readLikes();
    const deckLikers = narrowed.likers.filter(function (l) { return l.inDeck; });
    const outside = narrowed.likers.filter(function (l) { return !l.inDeck; });
    const widenable = outside.filter(function (l) { return l.inWide; });
    const sentToDiscover = narrowed.entries.filter(function (e) { return e.href === 'dashboard.html'; });
    const notInDeck = sentToDiscover.filter(function (e) { return !namedIn(deckLikers)(e); });
    t.check('on Premium, who liked you sends to Discover only the likers the deck will show',
      outside.length > 0 && notInDeck.length === 0 && sentToDiscover.length === deckLikers.length &&
        narrowed.claim === deckLikers.length,
      deckLikers.length + ' of ' + narrowed.likers.length + ' likers in the deck; ' + sentToDiscover.length +
      ' sent to Discover' + (notInDeck.length ? ' (' + notInDeck.map(function (e) { return e.label.split(' liked')[0]; }).join(', ') +
      ' are not in it)' : '') + '; the panel says ' + narrowed.claim + ' are "still in your deck"');
    const toSettings = narrowed.entries.filter(function (e) { return e.href === 'settings.html'; });
    const misSent = toSettings.filter(function (e) { return !namedIn(widenable)(e); });
    const unlinked = narrowed.entries.filter(function (e) { return !e.href; });
    t.check('and the rest are listed apart, sent to Settings only when widening your filters would bring them back',
      widenable.length > 0 && widenable.length < outside.length && misSent.length === 0 &&
        toSettings.length === widenable.length && unlinked.length === outside.length - widenable.length &&
        /outside your current filters/.test(narrowed.text) && /would not bring them back/.test(narrowed.text),
      toSettings.length + ' sent to Settings for ' + widenable.length + ' that widening would bring back' +
      (misSent.length ? ' (' + misSent.map(function (e) { return e.label.split(' liked')[0]; }).join(', ') + ' would not come back)' : '') +
      '; ' + unlinked.length + ' left unlinked of ' + (outside.length - widenable.length) + ' it would not');
    t.check('so the panel still counts everyone the nav badge does',
      narrowed.entries.length === narrowed.likers.length && narrowed.badge === String(narrowed.likers.length),
      narrowed.entries.length + ' faces for ' + narrowed.likers.length + ' likers; nav badge ' + JSON.stringify(narrowed.badge));

    // Free is told a number and never who, so it cannot be told which of them
    // the deck will show. It may not promise that all of them are there.
    await page.evaluate(function () {
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, { plan: 'free' });
    });
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#likes-card:not(.hidden) #likes-body > *', { timeout: 5000 });
    const freeNarrowed = await readLikes();
    t.check('and on the free plan the count no longer promises that every one of them is in the deck',
      new RegExp('(?:^|\\D)' + freeNarrowed.likers.length + ' people have already liked you').test(freeNarrowed.text) &&
        !/find them in the deck|still in your deck/.test(freeNarrowed.text),
      JSON.stringify(freeNarrowed.text.replace(/^(Hidden)+/, '').slice(0, 240)));
    await page.evaluate(function (was) {
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, { preferences: { maxDistanceKm: was } })
        .then(function () {
          return window.ZC.store.updateUser('fatima-bennani', { preferences: { discoverable: true } });
        });
    }, distanceWas);

    // Premium sorts them with the page's own copy of the account: its filters,
    // its own age, gender and place, which the engine's filters read because
    // they are mutual, and its block list. The page took only the plan from
    // each newer copy it was handed, and drew the panel again with the rest of
    // the copy it loaded with. With the age range narrowed to 18 in Settings
    // in another tab and Premium then switched on in a third, the panel drawn
    // for the switch said all nine likers were "still in your deck", where a
    // reload put all nine outside the filters; with Sam unmatched here after
    // the save instead, which tells no other tab, it said the same. Each draw
    // is compared with a reload of the same tab. In a session of its own,
    // because it changes the account's filters, birthdate, plan and matches,
    // and resets the demo data.
    const panelSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const mt = panelSession.page;
      // The conversation list's stream, stopped on demand, for the "Try
      // again" checks. Through the URL, as the list's failures are above, the
      // last three checks load the page with one of their own: with `e2efail`
      // the page's first subscription fails before it delivers anything, as
      // a refused query does, and the next is the store's own; with `e2elate`
      // the browser says it is offline, so the list's deadline reports a
      // failure at once, as it does after twelve seconds, and the first
      // subscription's deliveries wait for `__e2eDeliver()`; with `e2ehold`
      // they wait the same way with the browser online, so nothing is said
      // to fail, as with a first delivery still on its way.
      // `__e2eListCalls` counts the page's subscriptions.
      await mt.addInitScript(function () {
        const params = new URLSearchParams(window.location.search);
        const failFirst = params.get('e2efail') === '1';
        const late = params.get('e2elate') === '1';
        const hold = late || params.get('e2ehold') === '1';
        if (late) Object.defineProperty(window.navigator, 'onLine', { get: function () { return false; } });
        let calls = 0;
        const wrap = function () {
          if (!window.ZC || !window.ZC.store || window.ZC.store.__e2eStoppable) return;
          window.ZC.store.__e2eStoppable = true;
          const real = window.ZC.store.listenMatchViews;
          window.ZC.store.listenMatchViews = function (uid, onViews, onError) {
            calls += 1;
            window.__e2eListCalls = calls;
            if (failFirst && calls === 1) {
              window.setTimeout(function () { onError(new Error('Missing or insufficient permissions.')); }, 0);
              return function () { /* already over */ };
            }
            let held = hold && calls === 1;
            let waiting = null;
            const stop = real.call(window.ZC.store, uid, function (views) {
              if (held) waiting = views;
              else onViews(views);
            }, onError);
            window.__e2eDeliver = function () {
              held = false;
              if (waiting) onViews(waiting);
            };
            window.__e2eStopList = function () {
              stop();
              onError(new Error('Missing or insufficient permissions.'));
            };
            return stop;
          };
        };
        // Once auth.js has run, as the first hook in this file says.
        document.addEventListener('load', function shared(event) {
          if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
          document.removeEventListener('load', shared, true);
          wrap();
        }, true);
        document.addEventListener('DOMContentLoaded', wrap);
        window.setTimeout(wrap, 0);
        window.setTimeout(wrap, 50);
      });
      await h.signIn(mt, ctx.base);
      // The top of the range as seeded, which the third-last and the last
      // checks widen it back to.
      const ageMaxWas = await mt.evaluate(function () {
        return window.ZC.store.getUser(window.ZC.auth.current.uid).then(function (me) { return me.preferences.ageMax; });
      });
      const tabOn = async function (path, ready) {
        const tab = panelSession.watch(await panelSession.context.newPage());
        await tab.goto(ctx.base + path, { waitUntil: 'domcontentloaded' });
        await tab.waitForFunction(ready);
        return tab;
      };
      const settingsReady = function () { return document.getElementById('input-name').value !== ''; };
      // Bounded, and whether it got there is part of the answer.
      const becomes = function (tab, predicate, arg) {
        return tab.waitForFunction(predicate, arg, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
      };
      // Where each face in the panel sends: Discover for the likers the deck
      // will show, Settings for those the filters keep out, nowhere for the
      // rest; and how many the panel says are "still in your deck".
      const panelNow = function () {
        return mt.evaluate(function () {
          const body = document.getElementById('likes-body');
          const text = (body.textContent || '').replace(/\s+/g, ' ').trim();
          const claim = /(\d+|One) (?:people|person) liked you and (?:are|is) still in your deck/.exec(text);
          const shown = {
            locked: !document.getElementById('likes-badge').classList.contains('hidden'),
            claim: claim ? (claim[1] === 'One' ? 1 : Number(claim[1])) : 0,
            discover: [], settings: [], unlinked: []
          };
          Array.prototype.forEach.call(body.querySelectorAll('.new-match'), function (node) {
            const name = (node.getAttribute('aria-label') || node.textContent).split(' liked')[0].trim();
            const href = node.getAttribute('href');
            shown[href === 'dashboard.html' ? 'discover' : href === 'settings.html' ? 'settings' : 'unlinked'].push(name);
          });
          return shown;
        });
      };
      const sameAs = function (a, b) {
        return a.locked === b.locked && a.claim === b.claim && a.discover.join() === b.discover.join() &&
          a.settings.join() === b.settings.join() && a.unlinked.join() === b.unlinked.join();
      };
      // Short, because the runner prints the first 160 characters of a detail.
      const said = function (shown) {
        return (shown.locked ? 'locked, ' : '') + 'Discover ' + shown.discover.length + ', Settings ' +
          shown.settings.length + ', apart ' + shown.unlinked.length +
          (shown.claim === shown.discover.length ? '' : ', ' + shown.claim + ' said to be in the deck');
      };
      // The faces on screen are marked, so that a wait for the panel's next
      // draw cannot be met by the one already there.
      const markPanel = function () {
        return mt.evaluate(function () {
          Array.prototype.forEach.call(document.getElementById('likes-body').children, function (node) {
            node.setAttribute('data-e2e-old', '');
          });
        });
      };
      const drawnAgain = function () {
        return becomes(mt, function () {
          const body = document.getElementById('likes-body');
          return body.children.length > 0 && !body.querySelector('[data-e2e-old]');
        });
      };
      // Every read of this account the tab makes from here on is held for
      // 400 ms, the panel's own re-read among them, so that a draw which does
      // not wait for that read sorts with the copy the page loaded with. In
      // demo mode the re-read's copy otherwise reaches the page before the
      // likers do: with the wait taken out of renderLikes, the checks that
      // use this passed without it. The reload after each check takes the
      // hold away with the document.
      const holdReads = function () {
        return mt.evaluate(function () {
          const store = window.ZC.store;
          const real = store.getUser;
          const uid = window.ZC.auth.current.uid;
          window.__e2eHeld = 0;
          store.getUser = function (asked) {
            const args = arguments;
            if (asked !== uid) return real.apply(store, args);
            window.__e2eHeld += 1;
            return new Promise(function (resolve) { window.setTimeout(resolve, 400); })
              .then(function () { return real.apply(store, args); });
          };
        });
      };
      const readsHeld = function () {
        return mt.evaluate(function () { return window.__e2eHeld || 0; });
      };
      const unlocked = function () {
        return becomes(mt, function () {
          return document.getElementById('likes-badge').classList.contains('hidden') &&
            !document.querySelector('#likes-body .blurred');
        });
      };
      // A reload of the tab, or with `plain` a load of the page without the
      // failure or the hold the last three checks load it with.
      const reloaded = async function (plain) {
        if (plain) await mt.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        else await mt.reload({ waitUntil: 'domcontentloaded' });
        await mt.waitForSelector('#likes-card:not(.hidden) #likes-body > *', { timeout: 5000 });
        return panelNow();
      };
      // The panel's first draw on a page whose list failed, or that was put
      // away, before it.
      const firstDrawn = function () {
        return becomes(mt, function () {
          return !document.getElementById('likes-card').classList.contains('hidden') &&
            document.getElementById('likes-body').children.length > 0;
        });
      };
      // The list said to have failed, and the panel not drawn.
      const failedUndrawn = function () {
        return becomes(mt, function () {
          return !document.getElementById('list-error').classList.contains('hidden') &&
            document.getElementById('likes-card').classList.contains('hidden');
        });
      };
      // The age range moved by a write made here through the store, which
      // tells no tab, as a save on another device does. True once the store
      // holds it and this tab's copy of the account still does not.
      const quietAgeMax = function (max) {
        return mt.evaluate(async function (to) {
          const uid = window.ZC.auth.current.uid;
          await window.ZC.store.updateUser(uid, { preferences: { ageMax: to } });
          return (await window.ZC.store.getUser(uid)).preferences.ageMax === to &&
            window.ZC.auth.doc.preferences.ageMax !== to;
        }, max);
      };
      const saveAgeMax = async function (tab, max) {
        await tab.bringToFront();
        await tab.evaluate(function () { document.getElementById('discovery-status').textContent = ''; });
        await tab.locator('#age-max').fill(String(max));
        await tab.click('#save-discovery');
        return becomes(tab, function () {
          return /^Saved/.test(document.getElementById('discovery-status').textContent.trim());
        });
      };
      const switchToPremium = async function () {
        const plans = await tabOn('/subscription.html', function () {
          const list = document.getElementById('usage-list');
          return !!list && list.getAttribute('aria-busy') === 'false';
        });
        await plans.click('#premium-cta');
        await h.clickModalAction(plans, 'Switch it on (no payment)');
        const done = await plans.locator('.toast', { hasText: 'Premium simulation on' })
          .waitFor({ timeout: 5000 }).then(function () { return true; }, function () { return false; });
        await plans.close();
        await mt.bringToFront();
        return done;
      };
      const errorsSaid = function () {
        return panelSession.errors.length ? '; ' + panelSession.errors.slice(0, 3).join(' | ') : '';
      };

      await mt.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await mt.waitForSelector('#likes-card:not(.hidden) #likes-body > *', { timeout: 5000 });
      const settingsTab = await tabOn('/settings.html', settingsReady);
      const narrowed = await saveAgeMax(settingsTab, 18);
      const switched = await switchToPremium();
      const drawnForSwitch = (await unlocked()) && await panelNow();
      const afterSwitch = await reloaded();
      // Nobody in the deck after a reload is what makes this a test: a range
      // that left them all in it would pass whatever the panel sorted with.
      t.check('who liked you, drawn for a switch to Premium in another tab, sorts the likers as a reload does once the age range is narrowed in Settings there',
        narrowed && switched && !!drawnForSwitch && afterSwitch.discover.length === 0 && afterSwitch.settings.length > 0 &&
          sameAs(drawnForSwitch, afterSwitch),
        (narrowed ? '' : 'the range did not save; ') + (switched ? '' : 'the switch did not finish; ') +
          (afterSwitch.discover.length === 0 && afterSwitch.settings.length > 0 ? '' : 'a reload left likers in the deck, so this tested nothing — ') +
          'drawn: ' + (drawnForSwitch ? said(drawnForSwitch) : 'never unlocked') + '; reload: ' + said(afterSwitch) + errorsSaid());

      // A profile save tells no other tab either, so the draw after an unmatch
      // here reads the account again first. A birthdate 99 years back puts
      // this account past every liker's own range, which widening its filters
      // cannot reach: a reload lists them all apart, unlinked. The year moves
      // with the calendar, so the age stays that far out.
      const profileTab = await tabOn('/profile.html', function () {
        return !document.getElementById('profile-main').classList.contains('hidden');
      });
      await profileTab.fill('#input-birthdate', (new Date().getFullYear() - 99) + '-01-15');
      await profileTab.evaluate(function () { document.getElementById('save-status').textContent = ''; });
      await profileTab.click('#save-btn');
      const aged = await becomes(profileTab, function () {
        return !document.getElementById('save-btn').hasAttribute('aria-busy') &&
          /^Saved/.test(document.getElementById('save-status').textContent.trim());
      });
      await profileTab.close();
      await mt.bringToFront();
      await markPanel();
      await holdReads();
      if (await mt.locator('#chat-back').isVisible()) await mt.click('#chat-back');
      await mt.locator('#match-list .match-row', { hasText: 'Sam' }).first().click();
      await mt.waitForSelector('#chat:not(.hidden)');
      // The conversation's menu, the one dialog here with five buttons, is
      // held at its first frame while it is pressed, as a loaded machine held
      // it (see the half second below): its slide-in is paused before it
      // starts, so Playwright finds it still and presses its Unmatch where it
      // is drawn first, 16px below where it settles at 390x844 and 15px at
      // 1280x800. The confirmation slides in as ever. The check after the
      // unmatch says so if nothing was held.
      await mt.evaluate(function () {
        window.__e2eMenuHeld = 0;
        new MutationObserver(function (records, observer) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              const dialog = node.querySelector ? node.querySelector('.modal') : null;
              if (!dialog || dialog.querySelectorAll('.modal-foot button').length !== 5) return;
              dialog.getAnimations().forEach(function (animation) {
                animation.pause();
                window.__e2eMenuHeld += 1;
              });
              observer.disconnect();
            });
          });
        }).observe(document.body, { childList: true });
      });
      await mt.click('#chat-menu');
      await h.clickModalAction(mt, 'Unmatch');
      await mt.waitForFunction(function () {
        const body = document.querySelector('.modal-backdrop .modal-body');
        return !!body && /^Unmatching/.test(body.textContent.trim());
      });
      // After the half second (h.waitOutRun), as a person presses once they
      // have read what opened. At 390x844 the menu's Unmatch, pressed where
      // it is drawn first, is 40px from the confirmation's, inside the 48px of
      // a run (leftOverPresses in utils.js); pressed at rest it is 56px from
      // it. On a loaded machine the menu held still at its first frame for
      // two frames, its slide-in not yet started, and Playwright pressed it
      // there: measured on 68e3c1e with eight busy loops on four CPUs, in 3
      // of 8 runs of this spec at 390x844 with a log added to the page that
      // read each press's dialog, its box and its animations, at 291,749
      // where it settles at 293,733, and in none of 5 with a log that read
      // only the events, nor of 3 with no log. The confirmation's
      // Unmatch was pressed 311 to 345 ms later at 293,789, inside the half
      // second too, so the confirmation let the press go as the rest of the
      // run and stayed up, and the wait below for it to go timed out at 20 s.
      // Without the half second, with the menu held at its first frame
      // (above), the confirmation stayed up in every run at 390x844, idle as
      // well. At 1280x800 the two presses are 150px apart.
      await h.waitOutRun(mt);
      await h.clickModalAction(mt, 'Unmatch');
      await mt.waitForSelector('.modal-backdrop', { state: 'detached' });
      const drawnForUnmatch = (await drawnAgain()) && await panelNow();
      const heldForUnmatch = await readsHeld();
      const menuHeld = await mt.evaluate(function () { return window.__e2eMenuHeld || 0; });
      const afterUnmatch = await reloaded();
      t.check('and so does its draw after an unmatch here once a birthdate is saved in another tab, which tells this one nothing',
        aged && !!drawnForUnmatch && heldForUnmatch > 0 && menuHeld > 0 && afterUnmatch.discover.length === 0 && afterUnmatch.settings.length === 0 &&
          afterUnmatch.unlinked.length > 0 && sameAs(drawnForUnmatch, afterUnmatch),
        (aged ? '' : 'the birthdate did not save; ') + (heldForUnmatch > 0 ? '' : 'no read of the account was held; ') +
          (menuHeld > 0 ? '' : 'the menu was not held at its first frame; ') +
          (afterUnmatch.unlinked.length > 0 && afterUnmatch.settings.length === 0 ? '' : 'a reload did not list them all apart, so this tested nothing — ') +
          'drawn: ' + (drawnForUnmatch ? said(drawnForUnmatch) : 'not drawn again') + '; reload: ' + said(afterUnmatch) + errorsSaid());

      // The block list. A demo reset is what empties it, and it puts the plan
      // back to Free, which locks the panel; the switch to Premium afterwards
      // draws it with the list the page holds. With Maya on it (what "Block
      // and unmatch" writes, written here through the store, and read by the
      // reload that follows), the store hands her back once the reset has
      // emptied it, and the engine left her out on the list the page loaded
      // with, where a reload sends her to Discover.
      const blocked = await mt.evaluate(async function () {
        const uid = window.ZC.auth.current.uid;
        await window.ZC.store.updateUser(uid, { blocked: ['maya-okonkwo'] });
        return (await window.ZC.store.getUser(uid)).blocked.join();
      });
      await reloaded();
      await settingsTab.bringToFront();
      await settingsTab.click('#reset-demo');
      const resetAsked = await settingsTab.locator('.modal[role="dialog"] button', { hasText: 'Reset it' })
        .click({ timeout: 5000 }).then(function () { return true; }, function () { return false; });
      const resetDone = resetAsked && await becomes(settingsTab, function () {
        return Array.prototype.some.call(document.querySelectorAll('.toast'), function (node) {
          return /Demo data reset/.test(node.textContent);
        });
      });
      // That tab reloads itself 700 ms after the reset, and is done with: the
      // check after this one saves in a Settings tab of its own. The reset's
      // copy has reached this tab once its panel locks for Free.
      await settingsTab.close();
      const lockedByReset = await becomes(mt, function () {
        return !document.getElementById('likes-badge').classList.contains('hidden');
      });
      const switchedAgain = await switchToPremium();
      const drawnAfterReset = (await unlocked()) && await panelNow();
      const afterReset = await reloaded();
      const mayaSent = function (shown) {
        return shown.discover.some(function (name) { return name.indexOf('Maya') === 0; });
      };
      t.check('and so does its draw for a switch to Premium after a demo reset in another tab empties the block list it loaded with',
        blocked === 'maya-okonkwo' && resetDone && lockedByReset && switchedAgain && !!drawnAfterReset &&
          mayaSent(afterReset) && sameAs(drawnAfterReset, afterReset),
        (blocked === 'maya-okonkwo' ? '' : 'blocked ' + JSON.stringify(blocked) + '; ') + (resetDone ? '' : 'the reset did not finish; ') +
          (lockedByReset ? '' : 'the panel never locked for it; ') + (switchedAgain ? '' : 'the switch did not finish; ') +
          (mayaSent(afterReset) ? '' : 'a reload did not send Maya to Discover, so this tested nothing — ') +
          'drawn: ' + (drawnAfterReset ? said(drawnAfterReset) + (mayaSent(drawnAfterReset) ? '' : ', not Maya') : 'never unlocked') +
          '; reload: ' + said(afterReset) + errorsSaid());

      // "Try again" draws the panel again too, on the list's first delivery,
      // and reads the account first as an unmatch does. The list's stream is
      // stopped as a lost connection stops it, after the range is narrowed
      // again in Settings.
      const againTab = await tabOn('/settings.html', settingsReady);
      const narrowedAgain = await saveAgeMax(againTab, 18);
      await mt.bringToFront();
      await markPanel();
      await holdReads();
      panelSession.expectConsoleError(/conversation list stopped/);
      await mt.evaluate(function () { window.__e2eStopList(); });
      const retried = await mt.locator('#list-retry').click({ timeout: 5000 })
        .then(function () { return true; }, function () { return false; });
      const drawnForRetry = retried && (await drawnAgain()) && await panelNow();
      const heldForRetry = await readsHeld();
      panelSession.expectConsoleError(null);
      const afterRetry = await reloaded();
      t.check('and so does its draw after "Try again" once the age range is narrowed in another tab while the list is down',
        narrowedAgain && retried && !!drawnForRetry && heldForRetry > 0 && afterRetry.discover.length === 0 && afterRetry.settings.length > 0 &&
          sameAs(drawnForRetry, afterRetry) && panelSession.errors.length === 0,
        (narrowedAgain ? '' : 'the range did not save; ') + (heldForRetry > 0 ? '' : 'no read of the account was held; ') +
          (afterRetry.discover.length === 0 && afterRetry.settings.length > 0 ? '' : 'a reload left likers in the deck, so this tested nothing — ') +
          'drawn: ' + (drawnForRetry ? said(drawnForRetry) : retried ? 'not drawn again' : 'no "Try again" to press') +
          '; reload: ' + said(afterRetry) + errorsSaid());

      // A list that fails before it delivers anything leaves the panel
      // undrawn, and its first draw comes with the list, any time after the
      // page's guard read the account. The first draw sorted with that copy:
      // with the range moved meanwhile, the panel drawn for "Try again" sent
      // all nine likers to Settings where a load of the page sent them to
      // Discover, and the panel drawn for a list that landed after the page
      // had said it could not load sent them to Discover where a load sent
      // them to Settings. The range is moved here by a write no tab hears of
      // (quietAgeMax), and each draw is compared with a load of the page
      // without the failure. The Settings tab above is done with.
      await againTab.close();
      await mt.bringToFront();
      panelSession.expectConsoleError(/conversation list stopped/);
      await mt.goto(ctx.base + '/matches.html?e2efail=1', { waitUntil: 'domcontentloaded' });
      const failedFirst = await failedUndrawn();
      const widened = await quietAgeMax(ageMaxWas);
      await holdReads();
      const retriedFirst = await mt.locator('#list-retry').click({ timeout: 5000 })
        .then(function () { return true; }, function () { return false; });
      const drawnFirst = retriedFirst && (await firstDrawn()) && await panelNow();
      const heldFirst = await readsHeld();
      panelSession.expectConsoleError(null);
      const afterFirst = await reloaded(true);
      t.check('and so does its first draw, after "Try again" for a list that failed before it delivered anything, once the range is widened on another device',
        failedFirst && widened && retriedFirst && !!drawnFirst && heldFirst > 0 && afterFirst.discover.length > 0 &&
          afterFirst.settings.length === 0 && sameAs(drawnFirst, afterFirst) && panelSession.errors.length === 0,
        (failedFirst ? '' : 'the list did not fail before the panel was drawn; ') + (widened ? '' : 'the range did not move quietly; ') +
          (heldFirst > 0 ? '' : 'no read of the account was held; ') +
          (afterFirst.discover.length > 0 && afterFirst.settings.length === 0 ? '' : 'a load sent likers to Settings, so this tested nothing — ') +
          'drawn: ' + (drawnFirst ? said(drawnFirst) : retriedFirst ? 'never drawn' : 'no "Try again" to press') +
          '; load: ' + said(afterFirst) + errorsSaid());

      panelSession.expectConsoleError(/conversation list stopped/);
      await mt.goto(ctx.base + '/matches.html?e2elate=1', { waitUntil: 'domcontentloaded' });
      const failedLate = await failedUndrawn();
      const narrowedLate = await quietAgeMax(18);
      await holdReads();
      const delivered = await mt.evaluate(function () {
        if (typeof window.__e2eDeliver !== 'function') return false;
        window.__e2eDeliver();
        return true;
      });
      const drawnLate = delivered && (await firstDrawn()) && await panelNow();
      const heldLate = await readsHeld();
      panelSession.expectConsoleError(null);
      const afterLate = await reloaded(true);
      t.check('and so does its first draw for a list that lands after the page has said it could not load, once the range is narrowed on another device',
        failedLate && narrowedLate && delivered && !!drawnLate && heldLate > 0 && afterLate.discover.length === 0 &&
          afterLate.settings.length > 0 && sameAs(drawnLate, afterLate) && panelSession.errors.length === 0,
        (failedLate ? '' : 'the list was not said to fail before the panel was drawn; ') + (narrowedLate ? '' : 'the range did not move quietly; ') +
          (heldLate > 0 ? '' : 'no read of the account was held; ') +
          (afterLate.discover.length === 0 && afterLate.settings.length > 0 ? '' : 'a load left likers in the deck, so this tested nothing — ') +
          'drawn: ' + (drawnLate ? said(drawnLate) : delivered ? 'never drawn' : 'nothing held to deliver') +
          '; load: ' + said(afterLate) + errorsSaid());

      // A page put away before its list's first delivery can be handed back
      // by the back-forward cache any time later, and nothing is said to
      // fail: `teardown` stops the deadline. Its first draw sorted with the
      // copy the guard read. Measured in full Chromium with the cache on and
      // the first delivery held: the page was left for Settings in the same
      // tab, the range narrowed there and Back pressed, and the page handed
      // back sent all nine likers to Discover where a load sent them to
      // Settings. The restore is dispatched by hand, as the checks of a
      // restored conversation below dispatch it, in the order Chromium fired
      // it there: `pagehide`; then `visibilitychange`, the visible one
      // (Chromium fired a hidden one first, and this one is dispatched with
      // the page still visible); then `pageshow`, each in an evaluation of
      // its own. The held first delivery is let through after the
      // `visibilitychange`, as one on its way lands once the page is back.
      // The draw is read before `pageshow`, the earliest a delivery can draw
      // it: in demo mode the first delivery of the subscription the page
      // used to open again on the `visibilitychange` drew the panel ahead of
      // `pageshow`, as it did in Chromium, and a page that took note of the
      // restore only on `pageshow` drew it with the old copy all the same.
      // Here the first subscription's deliveries are held (`e2ehold`) with
      // the browser online, and the range is widened back while the page is
      // away, by a write no tab hears of.
      //
      // Until round 31 the page dropped its subscription on that `pagehide`,
      // and this check waited for the draw the new one made. A page the
      // back-forward cache keeps now keeps its subscription (matches.js
      // teardown): opening another paid for the whole list again in firebase
      // mode, with in-app notifications off. So the draw comes on the first
      // subscription's delivery, and the page must have opened no other.
      await mt.goto(ctx.base + '/matches.html?e2ehold=1', { waitUntil: 'domcontentloaded' });
      // Subscribed, and nothing delivered, said to fail or drawn.
      const waiting = await becomes(mt, function () {
        return typeof window.__e2eDeliver === 'function' &&
          document.getElementById('list-error').classList.contains('hidden') &&
          document.getElementById('likes-card').classList.contains('hidden');
      });
      await mt.evaluate(function () {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      });
      const widenedAway = await quietAgeMax(ageMaxWas);
      await holdReads();
      await mt.evaluate(function () { document.dispatchEvent(new Event('visibilitychange')); });
      await mt.evaluate(function () { window.__e2eDeliver(); });
      const drawnRestored = (await firstDrawn()) && await panelNow();
      const heldRestored = await readsHeld();
      await mt.evaluate(function () {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      const subscriptions = await mt.evaluate(function () { return window.__e2eListCalls; });
      const afterRestore = await reloaded(true);
      t.check('and so does its first draw on a page the back-forward cache hands back before its list came, once the range is widened on another device while it was away',
        waiting && widenedAway && !!drawnRestored && heldRestored > 0 && subscriptions === 1 && afterRestore.discover.length > 0 &&
          afterRestore.settings.length === 0 && sameAs(drawnRestored, afterRestore) && panelSession.errors.length === 0,
        (waiting ? '' : 'the list delivered, failed or drew the panel before the page was put away; ') +
          (widenedAway ? '' : 'the range did not move quietly; ') + (heldRestored > 0 ? '' : 'no read of the account was held; ') +
          (subscriptions === 1 ? '' : subscriptions + ' subscriptions, where the one kept through the cache should be the only one; ') +
          (afterRestore.discover.length > 0 && afterRestore.settings.length === 0 ? '' : 'a load sent likers to Settings, so this tested nothing — ') +
          'drawn: ' + (drawnRestored ? said(drawnRestored) : 'never drawn') + '; load: ' + said(afterRestore) + errorsSaid());

      // And its deadline. A page put away before its list came goes on
      // waiting on the subscription it kept through the cache, and `pageshow`
      // starts the deadline `teardown` stopped (matches.js); while the page
      // subscribed again, the new subscription started it. So with the
      // browser offline once the page is back, the page says at once that
      // the list could not load, as a load offline does. Kept without it,
      // the page waited on its skeleton with nothing said, however long the
      // first delivery took. The restore is the one above, with the first
      // subscription's deliveries held throughout.
      await mt.goto(ctx.base + '/matches.html?e2ehold=1', { waitUntil: 'domcontentloaded' });
      const waitingAgain = await becomes(mt, function () {
        return typeof window.__e2eDeliver === 'function' &&
          document.getElementById('list-error').classList.contains('hidden') &&
          document.getElementById('likes-card').classList.contains('hidden');
      });
      await mt.evaluate(function () {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      });
      panelSession.expectConsoleError(/conversation list stopped/);
      panelSession.expectNetworkErrors(true);
      await panelSession.context.setOffline(true);
      await mt.evaluate(function () { document.dispatchEvent(new Event('visibilitychange')); });
      await mt.evaluate(function () {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      const failedOffline = await failedUndrawn();
      const subscriptionsOffline = await mt.evaluate(function () { return window.__e2eListCalls; });
      await panelSession.context.setOffline(false);
      panelSession.expectNetworkErrors(false);
      panelSession.expectConsoleError(null);
      t.check('and one handed back while the browser is offline says at once that its matches could not load, as a load offline does',
        waitingAgain && failedOffline && subscriptionsOffline === 1 && panelSession.errors.length === 0,
        (waitingAgain ? '' : 'the list delivered, failed or drew the panel before the page was put away; ') +
          (failedOffline ? 'said it could not load' : 'nothing said') + ', ' + subscriptionsOffline + ' subscription(s)' + errorsSaid());

      // But a page that says so already is not made to say it again:
      // `pageshow` starts the deadline again only for a page that does not
      // already say its list failed (matches.js), and offline the deadline
      // says it at once. Here the page is loaded with `e2elate`, whose
      // browser says it is offline, so its deadline says the list failed as
      // it loads; it is then put away and handed back as above, the browser
      // still saying it is offline, and every report of the failure made
      // after the load is counted, in the console and in the status line.
      panelSession.expectConsoleError(/conversation list stopped/);
      await mt.goto(ctx.base + '/matches.html?e2elate=1', { waitUntil: 'domcontentloaded' });
      const failedAtLoad = await failedUndrawn();
      await mt.evaluate(function () {
        const probe = window.__zcReported = { logged: 0, said: 0 };
        const error = console.error;
        console.error = function (first) {
          if (/^\[zc\] The conversation list stopped/.test(String(first))) probe.logged += 1;
          return error.apply(console, arguments);
        };
        const status = document.getElementById('chat-status');
        new MutationObserver(function (records) {
          records.forEach(function () {
            if (/could not load/.test(status.textContent || '')) probe.said += 1;
          });
        }).observe(status, { childList: true, characterData: true, subtree: true });
      });
      await mt.evaluate(function () {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      });
      await mt.evaluate(function () { document.dispatchEvent(new Event('visibilitychange')); });
      await mt.evaluate(function () {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      await mt.waitForTimeout(300);
      const reportedAgain = await mt.evaluate(function () { return window.__zcReported; });
      const stillFailed = await failedUndrawn();
      const subscriptionsFailed = await mt.evaluate(function () { return window.__e2eListCalls; });
      panelSession.expectConsoleError(null);
      t.check('and one whose list had already been said to fail, handed back while the browser says it is offline, does not say so a second time',
        failedAtLoad && reportedAgain.logged === 0 && reportedAgain.said === 0 && stillFailed && subscriptionsFailed === 1 &&
          panelSession.errors.length === 0,
        (failedAtLoad ? '' : 'the list was not said to fail as the page loaded; ') + 'after the restore, logged ' +
          reportedAgain.logged + ' and said ' + reportedAgain.said + ' more, ' + (stillFailed ? 'still failed' : 'no longer failed') +
          ', ' + subscriptionsFailed + ' subscription(s)' + errorsSaid());
    } finally {
      await panelSession.context.close();
    }

    // 1f. A match's full card ("View profile") is scored as the deck scores,
    // and the deck's hard filters fail for things only the other person did:
    // pausing Discover, which Settings promises leaves existing matches where
    // they are, or narrowing their own age range. The card then lost its score
    // ring and reasons, printed the engine's "Not shown — …" on a card that is
    // being shown, and told the viewer "your current filters" were the cause.
    // Devin is the seeded match; each case changes one side's settings through
    // the store and is undone before the next.
    const viewDevin = async function (mine, his) {
      await page.evaluate(function (patch) {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid, { preferences: patch.mine })
          .then(function () { return window.ZC.store.updateUser('devin-alvarez', { preferences: patch.his }); });
      }, { mine: mine, his: his });
      await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await openConversation(page, 'Devin');
      await page.click('#chat-menu');
      await h.clickModalAction(page, 'View profile');
      await page.waitForSelector('.modal-backdrop .swipe-card');
      const card = await page.evaluate(function () {
        const body = document.querySelector('.modal-backdrop .modal-body');
        return {
          ring: !!body.querySelector('.match-score'),
          reasons: body.querySelectorAll('.reason').length,
          notes: Array.prototype.map.call(body.querySelectorAll('p.text-muted, p.field-hint'), function (p) {
            return p.textContent.trim();
          }).join(' | ')
        };
      });
      // After the half second (h.waitOutRun): at 390x844 the card's Close is
      // 21px from where View profile was pressed, and a press on it 286 to
      // 316 ms after that one was let go, as the rest of its run.
      await h.waitOutRun(page);
      await h.clickModalAction(page, 'Close');
      await page.waitForSelector('.modal-backdrop', { state: 'detached' });
      return card;
    };
    const settingsWere = await page.evaluate(function () {
      return Promise.all([
        window.ZC.store.getUser(window.ZC.auth.current.uid),
        window.ZC.store.getUser('devin-alvarez')
      ]).then(function (both) {
        const pick = function (doc) {
          return { discoverable: doc.preferences.discoverable, ageMin: doc.preferences.ageMin, ageMax: doc.preferences.ageMax };
        };
        const mine = pick(both[0]);
        mine.maxDistanceKm = both[0].preferences.maxDistanceKm;
        return { mine: mine, his: pick(both[1]) };
      });
    });
    const asSeeded = await viewDevin(settingsWere.mine, settingsWere.his);
    const hePaused = await viewDevin(settingsWere.mine, { discoverable: false });
    const heNarrowed = await viewDevin(settingsWere.mine, { discoverable: true, ageMin: 18, ageMax: 28 });
    const iNarrowed = await viewDevin({ ageMax: 30 }, settingsWere.his);
    // Devin is a few kilometres away; a one-kilometre limit fails the one
    // filter whose limit is also part of the score.
    const iCloser = await viewDevin({ ageMax: settingsWere.mine.ageMax, maxDistanceKm: 1 }, settingsWere.his);
    await page.evaluate(function (were) {
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, { preferences: were.mine })
        .then(function () { return window.ZC.store.updateUser('devin-alvarez', { preferences: were.his }); });
    }, settingsWere);
    const blames = function (card) { return /Not shown|your current filters/.test(card.notes); };
    t.check('a match\'s card keeps its score and reasons when their own settings would keep them out of your deck, and blames nobody',
      asSeeded.ring && asSeeded.reasons > 0 &&
        [hePaused, heNarrowed].every(function (card) {
          return card.ring && card.reasons === asSeeded.reasons && !blames(card);
        }),
      JSON.stringify({ paused: hePaused, narrowed: heNarrowed, seeded: asSeeded }));
    t.check('and names your filters only when they are what changed, without "Not shown" on a card that is shown',
      [iNarrowed, iCloser].every(function (card) {
        return card.ring && card.reasons > 0 &&
          /your current filters would no longer put them in your deck/.test(card.notes) && !/Not shown/.test(card.notes);
      }),
      JSON.stringify({ distance: iCloser, age: iNarrowed }));

    // 2. A stream that is merely SLOW — here, a browser that says it is offline, which
    // takes the same path without a twelve-second wait. The subscription is alive and
    // Firestore reconnects on its own, so the handle is KEPT: releasing it would have
    // every return to the tab stack a second stream on top of the first.
    //
    // What this check does NOT assert, and why: that the failure stays on screen.
    // In demo mode the delivery arrives within a tick, so the soft deadline does
    // exactly what it is supposed to — the late list clears the error and paints.
    // The half that IS observable here is the one the two paths differ on.
    await page.goto(ctx.base + '/matches.html?zcoffline=1', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    await page.evaluate(function () { window.dispatchEvent(new Event('focus')); });
    await page.waitForTimeout(300);
    const offline = await page.evaluate(function () {
      return { subs: window.__zcSubs, onLine: window.navigator.onLine };
    });
    ctx.session.expectConsoleError(null);
    t.check('a browser that says it is offline keeps the one subscription it already has',
      offline.onLine === false && offline.subs === 1,
      'navigator.onLine=' + offline.onLine + ' (false or this check is vacuous), ' +
      offline.subs + ' subscription(s) after a focus — the stream here is alive and ' +
      'merely slow, so a second one would be stacked on top of it');

    // 3. ...and it must not WAIT to find that out. With a stream that is open and
    // never delivers — an `onSnapshot` with no network and no offline persistence —
    // the deadline alone would leave a skeleton on screen for twelve seconds. Three
    // is comfortably inside that and comfortably outside the short-circuit, so the
    // bound is what makes this a check rather than a wait.
    ctx.session.expectConsoleError(/conversation list stopped/);
    await page.goto(ctx.base + '/matches.html?zcoffline=1&zcsilent=1', { waitUntil: 'domcontentloaded' });
    const saidSoonEnough = await page.waitForSelector('#list-error:not(.hidden)', { timeout: 3000 })
      .then(function () { return true; }, function () { return false; });
    ctx.session.expectConsoleError(null);
    t.check('and says so at once rather than waiting out the twelve-second deadline',
      saidSoonEnough,
      saidSoonEnough ? 'reported inside 3s' : 'nothing in 3s — a page that already knows ' +
        'it is offline sat on a skeleton waiting for a delivery that was never coming');

    /* ---- Try again, when the page could not start ---- */

    // requireProfile rejects when the profile could not be read while the
    // browser is online and no read is out to wait for (auth.js): Firestore
    // out of reach, or the day's free reads spent. The page shows its error
    // then, but "Try again" was wired by `wire()`, which runs only once the
    // guard has let the page through, and `load()` needs the profile the guard
    // never gave it: the button did nothing at all. The guard is made to fail
    // on the first load only, counted in sessionStorage so the load the button
    // asks for gets through, and only on a load whose URL asks for it, so
    // nothing else in this spec meets it. `missing` takes the guard away
    // instead, one of the things the page's boot reads as scripts that did not
    // all load, a failure it reports before it ever asks the guard.
    await page.addInitScript(function () {
      const fault = new URLSearchParams(window.location.search).get('zcguard');
      if (fault !== 'reject' && fault !== 'missing') return;
      const store = window.sessionStorage;
      store.setItem('zc.e2e.guardLoads', String((Number(store.getItem('zc.e2e.guardLoads')) || 0) + 1));
      const left = Number(store.getItem('zc.e2e.guardFaults')) || 0;
      if (left < 1) return;
      store.setItem('zc.e2e.guardFaults', String(left - 1));
      // Once auth.js has run, as the first hook in this file says.
      document.addEventListener('load', function shared(event) {
        if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
        document.removeEventListener('load', shared, true);
        if (fault === 'missing') {
          delete window.ZC.auth.requireProfile;
          return;
        }
        window.ZC.auth.requireProfile = function () {
          return Promise.reject(new Error('Your profile could not be read just now.'));
        };
      }, true);
    });
    /**
     * Load the page with one fault, press "Try again", and report.
     * @param {string} fault 'reject' or 'missing'
     * @returns {Promise<{failed:boolean, restarted:boolean, loads:number}>}
     */
    const tryAgainAfter = async function (fault) {
      await page.evaluate(function () {
        window.sessionStorage.setItem('zc.e2e.guardFaults', '1');
        window.sessionStorage.setItem('zc.e2e.guardLoads', '0');
      });
      await page.goto(ctx.base + '/matches.html?zcguard=' + fault, { waitUntil: 'domcontentloaded' });
      const failed = await page.waitForSelector('#list-retry', { state: 'visible', timeout: 5000 })
        .then(function () { return true; }, function () { return false; });
      if (failed) await page.click('#list-retry');
      // Presence, not visibility, as above: on a phone the list pane may not be
      // the one on screen.
      const restarted = failed && await page.waitForFunction(function () {
        return document.querySelectorAll('#match-list .match-row').length > 0;
      }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      const loads = await page.evaluate(function () {
        return Number(window.sessionStorage.getItem('zc.e2e.guardLoads')) || 0;
      });
      return { failed: failed, restarted: restarted, loads: loads };
    };
    const tryAgainDetail = function (run) {
      return (run.failed ? 'the error was shown' : 'the error never showed') + '; ' + run.loads +
        ' load(s) of the page; ' + (run.restarted ? 'the list came up' : 'no rows after the click');
    };
    ctx.session.expectConsoleError(/The matches page could not start/);
    const guardRun = await tryAgainAfter('reject');
    ctx.session.expectConsoleError(null);
    t.check('Try again on a matches page that could not start starts the page again, guard and all, and the list comes up',
      guardRun.failed && guardRun.restarted && guardRun.loads === 2, tryAgainDetail(guardRun));
    // Nothing is expected in the console this time: this path logs nothing.
    const scriptsRun = await tryAgainAfter('missing');
    t.check('and so does Try again on a matches page whose scripts did not all load',
      scriptsRun.failed && scriptsRun.restarted && scriptsRun.loads === 2, tryAgainDetail(scriptsRun));

    /* ---- a counter the store refuses to clear ---- */

    // Both adapters report a refused `markRead` by resolving false, never by
    // rejecting. The page ignored the answer: it had already zeroed its own copy,
    // so the row read as read and `#unread-badge` dropped while the stored
    // counter — and the nav badge drawn from it — stayed where they were. What
    // asked again was not the reader but the next delivery of the list, which
    // carries the stored count back in; coming back to the tab did not. In
    // firebase mode the refusal makes that delivery itself — the SDK rolls the
    // write back and the list re-delivers the old count — so the page asked
    // again, and again: measured against the emulator, sixty refused writes in
    // four seconds. A refusal is given here the way both adapters give it, and a
    // delivery from another conversation stands in for the rollback.
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    const refusing = await page.evaluate(async function () {
      const store = window.ZC.store;
      const me = window.ZC.auth.current.uid;
      const list = await store.getMatches(me);
      const devin = list.filter(function (m) { return /devin/.test(m.otherUid); })[0];
      const sam = list.filter(function (m) { return /sam/.test(m.otherUid); })[0];
      await store.sendMessage(devin.matchId, devin.otherUid, 'waiting to be read ' + Date.now());
      const real = store.markRead;
      window.__zcRefuseRead = true;
      window.__zcReadCalls = 0;
      store.markRead = function () {
        window.__zcReadCalls += 1;
        return window.__zcRefuseRead ? Promise.resolve(false) : real.apply(store, arguments);
      };
      return { devin: devin.matchId, sam: sam ? { matchId: sam.matchId, otherUid: sam.otherUid } : null };
    });
    const readState = function () {
      return page.evaluate(function (matchId) {
        const row = Array.prototype.filter.call(document.querySelectorAll('#match-list .match-row'), function (node) {
          return node.dataset.matchId === matchId;
        })[0];
        const pageBadge = document.getElementById('unread-badge');
        const nav = document.querySelector('[data-badge="matches"]');
        return {
          calls: window.__zcReadCalls,
          row: row ? row.classList.contains('is-unread') : null,
          page: pageBadge.classList.contains('hidden') ? 0 : parseInt(pageBadge.textContent, 10) || 0,
          nav: nav ? parseInt(nav.textContent, 10) || 0 : null
        };
      }, refusing.devin);
    };
    await page.waitForFunction(function () {
      return Array.prototype.some.call(document.querySelectorAll('#match-list .match-row'), function (node) {
        return /devin/.test(node.dataset.matchId) && node.classList.contains('is-unread');
      });
    });
    await openConversation(page, 'Devin');
    await page.waitForTimeout(600);
    const afterRefusal = await readState();
    t.check('a counter the store refuses to clear is still shown as unread, as the nav badge shows it',
      afterRefusal.calls >= 1 && afterRefusal.row === true && afterRefusal.page > 0 && afterRefusal.page === afterRefusal.nav,
      JSON.stringify(afterRefusal));

    // A delivery of the list is not a reason to ask again: in firebase mode the
    // refusal itself produces one. A message in the OTHER conversation makes one.
    if (refusing.sam) {
      await page.evaluate(function (sam) {
        return window.ZC.store.sendMessage(sam.matchId, sam.otherUid, 'meanwhile ' + Date.now());
      }, refusing.sam);
    }
    await page.waitForTimeout(600);
    const afterDelivery = await readState();
    // Coming back to the tab is: a person looking at the conversation again.
    await page.evaluate(function () { window.dispatchEvent(new Event('focus')); });
    await page.waitForTimeout(300);
    const afterFocus = await readState();
    t.check('it is asked again when the reader comes back to the tab, and not by every delivery in between',
      !!refusing.sam && afterDelivery.calls === afterRefusal.calls && afterFocus.calls > afterDelivery.calls,
      'calls: ' + afterRefusal.calls + ' after opening, ' + afterDelivery.calls + ' after a delivery, ' +
      afterFocus.calls + ' after a focus');

    // And when a new message lands in the open conversation: the page
    // forgets the refusal before it asks (renderMessages). With the list
    // live, as it is here, the message and the list's raised count each ask
    // unforced, and an unforced ask is not made while the counter's refusal
    // is remembered, so with the refusal kept through the message neither
    // was made. The store still refuses, so the row stays unread, as the nav
    // badge shows it.
    const landing = 'one more to read ' + Date.now();
    await page.evaluate(async function (send) {
      const store = window.ZC.store;
      const list = await store.getMatches(window.ZC.auth.current.uid);
      const open = list.filter(function (m) { return m.matchId === send.matchId; })[0];
      return store.sendMessage(open.matchId, open.otherUid, send.text);
    }, { matchId: refusing.devin, text: landing });
    const landedOpen = await page.waitForFunction(function (needle) {
      return document.getElementById('chat-log').textContent.indexOf(needle) !== -1;
    }, landing, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    await page.waitForTimeout(600);
    const afterLanding = await readState();
    t.check('and when a new message lands in the open conversation, the store still refusing it, with the row left unread as the nav badge shows it',
      landedOpen && afterLanding.calls > afterFocus.calls && afterLanding.row === true && afterLanding.page > 0 &&
        afterLanding.page === afterLanding.nav,
      (landedOpen ? '' : 'the message never showed; ') + 'calls: ' + afterFocus.calls + ' after a focus, ' +
        afterLanding.calls + ' once a message landed; ' + JSON.stringify(afterLanding));

    // ...and once the store takes it, the row clears and the two badges agree —
    // on the one message still waiting in the other conversation.
    await page.evaluate(function () { window.__zcRefuseRead = false; });
    await page.evaluate(function () { window.dispatchEvent(new Event('focus')); });
    const clearedAll = await page.waitForFunction(function (matchId) {
      const row = Array.prototype.filter.call(document.querySelectorAll('#match-list .match-row'), function (node) {
        return node.dataset.matchId === matchId;
      })[0];
      const badge = document.getElementById('unread-badge');
      const pageCount = badge.classList.contains('hidden') ? 0 : parseInt(badge.textContent, 10) || 0;
      const nav = document.querySelector('[data-badge="matches"]');
      const navCount = nav ? parseInt(nav.textContent, 10) || 0 : 0;
      return !!row && !row.classList.contains('is-unread') && pageCount === navCount;
    }, refusing.devin, { timeout: 3000 }).then(function () { return true; }, function () { return false; });
    const clearedState = await readState();
    t.check('and once the store takes it, the row clears and the page badge and the nav badge agree',
      clearedAll && clearedState.row === false, JSON.stringify(clearedState));

    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');

    /* ---- a send that fails after the reader has moved on ---- */

    // In firebase mode a send settles only when the server answers, which with
    // no connection is whenever it comes back, so the reader can be in another
    // conversation by the time a refusal arrives (the match ended meanwhile).
    // The failed text used to go into whichever composer was open, over the
    // draft there, under "Your text is still in the box", and the next Enter
    // sent the first person's words to the second (measured against the
    // emulator). The demo store answers at once, so here the next send is held
    // until this check refuses it, the way a refused Firestore write rejects.
    // Toasts are recorded as they are made: they leave the screen on a timer.
    // The recorder is put in once per page, so a second hold does not record
    // every toast twice.
    const holdNextSend = function () {
      const store = window.ZC.store;
      const realSend = store.sendMessage;
      window.__zcHeld = { sends: [], toasts: [], refuse: null };
      store.sendMessage = function (matchId, from, text) {
        window.__zcHeld.sends.push({ matchId: matchId, text: text });
        store.sendMessage = realSend;
        return new Promise(function (resolve, reject) {
          window.__zcHeld.refuse = function () { reject(new Error('Refused by the e2e suite.')); };
        });
      };
      if (window.__zcToastsRecorded) return;
      window.__zcToastsRecorded = true;
      const realToast = window.ZC.ui.toast;
      window.ZC.ui.toast = function (message) {
        window.__zcHeld.toasts.push(String(message));
        return realToast.apply(window.ZC.ui, arguments);
      };
    };
    await page.evaluate(holdNextSend);
    const MEANT = 'Meant for Devin and nobody else';
    const SAM_DRAFT = 'Half a reply to Sam';
    await openConversation(page, 'Devin');
    const devinId = await page.evaluate(function () { return window.ZC.util.qs('m'); });
    await page.fill('#chat-input', MEANT);
    await page.press('#chat-input', 'Enter');
    await page.waitForFunction(function () { return typeof window.__zcHeld.refuse === 'function'; });
    if (ctx.viewport.key !== 'desktop') await page.click('#chat-back');
    await openConversation(page, 'Sam');
    await page.waitForFunction(function (id) {
      return /Sam/.test(document.getElementById('chat-peer-name').textContent) && window.ZC.util.qs('m') !== id;
    }, devinId);
    await page.fill('#chat-input', SAM_DRAFT);
    await page.evaluate(function () { window.__zcHeld.refuse(); });
    await page.waitForFunction(function () { return !document.getElementById('chat-send').hasAttribute('aria-busy'); });
    const elsewhere = await page.evaluate(function () {
      return {
        open: document.getElementById('chat-peer-name').textContent,
        box: document.getElementById('chat-input').value,
        toasts: window.__zcHeld.toasts.slice()
      };
    });
    t.check('a send refused after the reader opened another conversation leaves that one\'s box alone, and names who it was for',
      elsewhere.box === SAM_DRAFT && elsewhere.toasts.length === 1 && /Devin/.test(elsewhere.toasts[0]),
      JSON.stringify(elsewhere));

    // The words are not dropped either: they go back to the conversation they
    // were written for, the next time it is opened.
    if (ctx.viewport.key !== 'desktop') await page.click('#chat-back');
    await openConversation(page, 'Devin');
    await page.waitForFunction(function (id) { return window.ZC.util.qs('m') === id; }, devinId);
    const backHome = await page.evaluate(function () {
      return { box: document.getElementById('chat-input').value, sends: window.__zcHeld.sends.length };
    });
    t.check('and they are back in the box of the conversation they were written for when it is opened again',
      backHome.box === MEANT && backHome.sends === 1, JSON.stringify(backHome));

    // Given back once, and only once. From then on they are the box's, like
    // anything typed there, so switching away and back finds it empty, as it
    // does for any conversation reopened. Given back every time, they would
    // come back after they had been sent, and the next Enter would send them
    // again.
    if (ctx.viewport.key !== 'desktop') await page.click('#chat-back');
    await openConversation(page, 'Sam');
    await page.waitForFunction(function (id) {
      return /Sam/.test(document.getElementById('chat-peer-name').textContent) && window.ZC.util.qs('m') !== id;
    }, devinId);
    if (ctx.viewport.key !== 'desktop') await page.click('#chat-back');
    await openConversation(page, 'Devin');
    await page.waitForFunction(function (id) { return window.ZC.util.qs('m') === id; }, devinId);
    const reopened = await page.evaluate(function () { return document.getElementById('chat-input').value; });
    t.check('and only once: opened a second time, its box does not get them again',
      reopened === '', JSON.stringify(reopened));

    // In their own conversation the words go back ahead of whatever was typed
    // there since, and the box holds 1000 characters. A pair longer than that
    // loses the end of the later text, and the toast used to say "Your text is
    // still in the box" all the same.
    await page.evaluate(holdNextSend);
    await page.fill('#chat-input', MEANT);
    await page.press('#chat-input', 'Enter');
    await page.waitForFunction(function () { return typeof window.__zcHeld.refuse === 'function'; });
    const LONG_SINCE = 'typed while it was sending '.repeat(37);
    await page.fill('#chat-input', LONG_SINCE);
    await page.evaluate(function () { window.__zcHeld.refuse(); });
    await page.waitForFunction(function () { return !document.getElementById('chat-send').hasAttribute('aria-busy'); });
    const overflow = await page.evaluate(function () {
      return { box: document.getElementById('chat-input').value, toasts: window.__zcHeld.toasts.slice() };
    });
    t.check('and when they and what was typed since are more than the box holds, the toast says the end was cut',
      overflow.box === (MEANT + '\n' + LONG_SINCE).slice(0, 1000) && overflow.toasts.length === 1 &&
        /cut/.test(overflow.toasts[0]),
      JSON.stringify({ boxLength: overflow.box.length, boxStart: overflow.box.slice(0, 40), toasts: overflow.toasts }));

    // And when their conversation has ended, there is no box of theirs left:
    // its row leaves the list, and it can never be opened again. Both orders
    // happen. Against the emulator the refusal arrived first and the list's
    // delivery of the ending a moment later. A list that delivers first is
    // the other order. Either way the last thing the reader is told is that the
    // message was not sent because its conversation has ended, and the open
    // conversation's draft is left alone. Each order runs in a session of its
    // own, because each ends one of the two seeded matches, and this page
    // needs both of them below.
    const endedElsewhere = async function (refuseFirst) {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      let seen = null;
      try {
        await h.signIn(p, ctx.base);
        await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        await p.evaluate(holdNextSend);
        await openConversation(p, 'Devin');
        const leaving = await p.evaluate(function () { return window.ZC.util.qs('m'); });
        await p.fill('#chat-input', 'Meant for Devin, who is leaving');
        await p.press('#chat-input', 'Enter');
        await p.waitForFunction(function () { return typeof window.__zcHeld.refuse === 'function'; });
        if (ctx.viewport.key !== 'desktop') await p.click('#chat-back');
        await openConversation(p, 'Sam');
        await p.waitForFunction(function (id) {
          return /Sam/.test(document.getElementById('chat-peer-name').textContent) && window.ZC.util.qs('m') !== id;
        }, leaving);
        await p.fill('#chat-input', SAM_DRAFT);
        const refuse = async function () {
          await p.evaluate(function () { window.__zcHeld.refuse(); });
          await p.waitForFunction(function () { return !document.getElementById('chat-send').hasAttribute('aria-busy'); });
        };
        const unmatch = async function () {
          await p.evaluate(function (id) {
            return window.ZC.store.unmatch(id, window.ZC.auth.current.uid);
          }, leaving);
          await p.waitForFunction(function (id) {
            return !Array.prototype.some.call(document.querySelectorAll('#match-list .match-row'), function (row) {
              return row.dataset.matchId === id;
            });
          }, leaving);
        };
        if (refuseFirst) {
          await refuse();
          await unmatch();
        } else {
          await unmatch();
          await refuse();
        }
        seen = await p.evaluate(function () {
          return {
            open: document.getElementById('chat-peer-name').textContent,
            box: document.getElementById('chat-input').value,
            toasts: window.__zcHeld.toasts.slice()
          };
        });
      } finally {
        await s.context.close();
      }
      const last = seen ? seen.toasts[seen.toasts.length - 1] || '' : '';
      return {
        told: !!seen && seen.box === SAM_DRAFT && /Devin/.test(last) && /not sent/.test(last) && /ended/.test(last),
        seen: seen,
        clean: s.errors.length === 0,
        detail: JSON.stringify(seen && { last: last, toasts: seen.toasts.length, box: seen.box, open: seen.open }) +
          (s.errors.length ? ' | ' + s.errors.slice(0, 2).join(' | ') : '')
      };
    };
    const refusedThenEnded = await endedElsewhere(true);
    t.check('a send refused elsewhere whose conversation then ends is said not to have been sent, after the refusal',
      refusedThenEnded.clean && refusedThenEnded.told && refusedThenEnded.seen.toasts.length === 2,
      refusedThenEnded.detail);
    const endedThenRefused = await endedElsewhere(false);
    t.check('and one whose conversation ended before the refusal is said not to have been sent, with no box promised',
      endedThenRefused.clean && endedThenRefused.told && endedThenRefused.seen.toasts.length === 1,
      endedThenRefused.detail);

    /* ---- an opener followed after its conversation has ended ---- */

    // Each opener the match burst offers is a link to its own conversation,
    // `matches.html?m=<match>&draft=<opener>`, and the burst builds it from
    // what the viewer shares with that one person. Followed once that match
    // has ended, in another tab or by the other person, the page says the
    // conversation is not available any more and drops `?m=`, and the draft
    // used to stay behind for whichever conversation was opened next.
    // Measured with the opener a real burst offered: it was in the next
    // conversation's box with Send live, and one Enter sent it to that other
    // person. Here one link of that shape is followed twice, in a session of
    // its own because it ends one of the two seeded matches: while its
    // conversation is there, which shows the link hands an opener over at
    // all, and again once the match has ended.
    const OPENER = 'An opener written for Devin and nobody else';
    const NOWHERE = 'An opener in a link that names no conversation';
    const openerAfterEnd = async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      let seen = null;
      try {
        await h.signIn(p, ctx.base);
        await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        const ids = await p.evaluate(function () {
          const idOf = function (name) {
            const row = Array.prototype.filter.call(document.querySelectorAll('#match-list .match-row'), function (node) {
              return node.textContent.indexOf(name) !== -1;
            })[0];
            return row ? row.dataset.matchId : '';
          };
          return { devin: idOf('Devin'), sam: idOf('Sam') };
        });
        const link = ctx.base + '/matches.html?m=' + encodeURIComponent(ids.devin) +
          '&draft=' + encodeURIComponent(OPENER);
        await p.goto(link, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#chat:not(.hidden)');
        const handed = await p.inputValue('#chat-input');
        await p.evaluate(function (id) {
          return window.ZC.store.unmatch(id, window.ZC.auth.current.uid);
        }, ids.devin);
        await p.goto(link, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        // Read at once: a toast leaves the screen on a timer.
        const toasts = await p.evaluate(function () {
          return Array.prototype.map.call(document.querySelectorAll('.toast'), function (node) {
            return node.textContent.trim();
          });
        });
        await openConversation(p, 'Sam');
        const box = await p.inputValue('#chat-input');
        const sendDisabled = await p.isDisabled('#chat-send');
        // Enter, as the box invites. A send it starts holds Send busy until
        // the store answers, so this waits that out before reading the store.
        await p.press('#chat-input', 'Enter');
        await p.waitForFunction(function () { return !document.getElementById('chat-send').hasAttribute('aria-busy'); });
        const samHas = await p.evaluate(function (id) {
          return window.ZC.store.getMessages(id).then(function (list) {
            return list.map(function (message) { return message.text; });
          });
        }, ids.sam);
        const open = (await p.textContent('#chat-peer-name')).trim();
        // And a link with an opener and no `?m=` at all. Nothing in the app
        // makes one, but anyone can, and the opener then belongs to no
        // conversation: it used to wait for whichever was opened first, and
        // one Enter sent it there. Each conversation the list holds is opened
        // in turn, from the list, and Enter pressed in its box.
        await p.goto(ctx.base + '/matches.html?draft=' + encodeURIComponent(NOWHERE), { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        const listed = await p.evaluate(function () {
          return Array.prototype.map.call(document.querySelectorAll('#match-list .match-row'), function (row) {
            return row.dataset.matchId;
          });
        });
        const nowhere = [];
        for (const id of listed) {
          await p.locator('#match-list .match-row[data-match-id="' + id + '"]').click();
          await p.waitForSelector('#chat:not(.hidden)');
          const opened = {
            in: (await p.textContent('#chat-peer-name')).trim(),
            box: await p.inputValue('#chat-input'),
            sendDisabled: await p.isDisabled('#chat-send')
          };
          await p.press('#chat-input', 'Enter');
          await p.waitForFunction(function () { return !document.getElementById('chat-send').hasAttribute('aria-busy'); });
          opened.stored = await p.evaluate(function (matchId) {
            return window.ZC.store.getMessages(matchId).then(function (list) {
              return list.map(function (message) { return message.text; });
            });
          }, id);
          nowhere.push(opened);
          // On a phone the conversation hides the list, and Back shows it again.
          if (await p.isVisible('#chat-back')) {
            await p.click('#chat-back');
            await p.waitForSelector('#match-list .match-row', { state: 'visible' });
          }
        }
        seen = {
          handed: handed,
          toasts: toasts,
          open: open,
          box: box,
          sendDisabled: sendDisabled,
          samHas: samHas,
          nowhere: nowhere
        };
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    };
    const afterEnd = await openerAfterEnd();
    const ae = afterEnd.seen;
    t.check('an opener followed after its conversation ended goes into no other conversation: the next one opened has an empty box, and Enter there sends nothing',
      !!ae && ae.handed === OPENER && ae.toasts.some(function (text) { return /not available any more/.test(text); }) &&
        ae.box === '' && ae.sendDisabled && ae.samHas.indexOf(OPENER) === -1 && afterEnd.errors.length === 0,
      (!ae ? 'nothing was read' : (ae.handed !== OPENER
        ? 'the link handed ' + JSON.stringify(ae.handed) + ' over while its conversation was there, so this tested nothing; '
        : '') +
        'in ' + ae.open + ': box ' + JSON.stringify(ae.box) + ', Send ' + (ae.sendDisabled ? 'disabled' : 'live') +
        ', after Enter it holds ' + JSON.stringify(ae.samHas) + ' | toasts ' + JSON.stringify(ae.toasts)) +
        (afterEnd.errors.length ? ' | ' + afterEnd.errors.slice(0, 2).join(' | ') : ''));
    // The same session, so its console is the one checked above.
    const astray = !ae ? [] : ae.nowhere.filter(function (opened) {
      return opened.box !== '' || !opened.sendDisabled || opened.stored.indexOf(NOWHERE) !== -1;
    });
    t.check('and an opener in a link that names no conversation goes into none: each conversation opened has an empty box, and Enter there sends nothing',
      !!ae && ae.nowhere.length > 0 && astray.length === 0,
      !ae ? 'nothing was read' : ae.nowhere.length + ' conversation(s) opened' + (astray.length
        ? '; ' + astray.map(function (opened) {
          return opened.in + ': box ' + JSON.stringify(opened.box) + ', Send ' + (opened.sendDisabled ? 'disabled' : 'live') +
            ', stored ' + JSON.stringify(opened.stored.indexOf(NOWHERE) !== -1);
        }).join(' | ')
        : ', each box empty and Send disabled, nothing stored'));

    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    await openConversation(page, 'Sam');

    /* ---- a restored page keeps the open conversation live ---- */

    // `pagehide` tears down the message listener, the stamp ticker and the list
    // subscription; the back-forward cache then restores the document with all
    // its JavaScript state intact and re-runs none of the boot path. The
    // handler put back the list and nothing else, so `state.active` survived
    // while `state.unsubscribe` did not: the chat log froze permanently — no
    // inbound message and not even the reader's own — while the list beside it
    // kept updating and `markRead` kept clearing the unread count for messages
    // they could not see.
    //
    // The events are dispatched rather than driven through real back/forward
    // navigation on purpose: whether headless Chromium actually bfcaches a page
    // is its policy and changes between versions, but `persisted: true` is the
    // contract the handler is written against, and that is the thing worth
    // pinning.
    //
    // The browser keeps what was in the box through a restore, and the page
    // used to empty it: re-opening the conversation reset the composer.
    const KEPT = 'Half a reply written before leaving for another page';
    await page.fill('#chat-input', KEPT);
    const restoredText = await page.evaluate(async function () {
      window.dispatchEvent(new Event('pagehide'));
      let show;
      try {
        show = new PageTransitionEvent('pageshow', { persisted: true });
      } catch (err) {
        show = new Event('pageshow');
        Object.defineProperty(show, 'persisted', { value: true });
      }
      window.dispatchEvent(show);

      const store = window.ZC.store;
      const me = window.ZC.auth.current.uid;
      const matchId = window.ZC.util.qs('m');
      const list = await store.getMatches(me);
      const target = list.filter(function (m) { return m.matchId === matchId; })[0];
      const text = 'sent after a restore ' + Date.now();
      await store.sendMessage(matchId, target.otherUid, text);
      return text;
    });
    const reachedThread = await page.waitForFunction(function (want) {
      const log = document.getElementById('chat-log');
      return !!log && log.textContent.indexOf(want) !== -1;
    }, restoredText, { timeout: 3000 }).then(function () { return true; }, function () { return false; });

    t.check('a conversation restored from the back-forward cache is still live',
      reachedThread,
      reachedThread
        ? 'a message sent after the restore reached the open thread'
        : 'nothing reached the thread in 3s — the restore put the list back and left ' +
          'the message listener dead');
    const keptBox = await page.inputValue('#chat-input');
    t.check('and it keeps what was typed in its box',
      keptBox === KEPT, 'the box holds ' + JSON.stringify(keptBox));

    // The restore above dispatches a `pagehide` without `persisted`, as an
    // unload's is, so it holds the page whose `teardown` released the
    // listener. Every page round 31 saw Chromium hand back had a `pagehide`
    // with `persisted` set first, and since round 31 such a page keeps the
    // conversation's listener (matches.js teardown), and the restore leaves
    // it alone: in firebase mode, opening the conversation again paid for its
    // whole window, 200 reads on each Back to a long conversation, which
    // 10-firebase counts. Each ZC.store.listenMessages made by the restore is
    // counted, and a message sent after it must still reach the thread.
    const keptRestore = await page.evaluate(async function () {
      const store = window.ZC.store;
      const listen = store.listenMessages;
      let opened = 0;
      store.listenMessages = function () {
        opened += 1;
        return listen.apply(store, arguments);
      };
      try {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      } finally {
        store.listenMessages = listen;
      }
      const me = window.ZC.auth.current.uid;
      const matchId = window.ZC.util.qs('m');
      const list = await store.getMatches(me);
      const target = list.filter(function (m) { return m.matchId === matchId; })[0];
      const text = 'sent after a restore that kept the listener ' + Date.now();
      await store.sendMessage(matchId, target.otherUid, text);
      return { opened: opened, text: text };
    });
    const keptReached = await page.waitForFunction(function (want) {
      const log = document.getElementById('chat-log');
      return !!log && log.textContent.indexOf(want) !== -1;
    }, keptRestore.text, { timeout: 3000 }).then(function () { return true; }, function () { return false; });
    const keptBoxAgain = await page.inputValue('#chat-input');
    t.check('a conversation the back-forward cache keeps is not opened again, and a message sent after the restore still reaches it',
      keptRestore.opened === 0 && keptReached && keptBoxAgain === KEPT,
      'listeners opened by the restore: ' + keptRestore.opened + '; ' +
        (keptReached ? 'the message reached the thread' : 'nothing reached the thread in 3s') +
        '; the box holds ' + JSON.stringify(keptBoxAgain));

    /* ---- and a conversation the other side ends keeps what was typed ---- */

    const typed = 'half a reply nobody should lose';
    await page.fill('#chat-input', typed);
    const openId = await page.evaluate(function () { return window.ZC.util.qs('m'); });
    await page.evaluate(function (matchId) {
      return window.ZC.store.unmatch(matchId, window.ZC.auth.current.uid);
    }, openId);
    const ended = await page.waitForSelector('#chat-ended', { timeout: 3000 })
      .then(function () { return true; }, function () { return false; });
    const after = await page.evaluate(function () {
      return {
        typed: document.getElementById('chat-input').value,
        sendDisabled: document.getElementById('chat-send').disabled,
        rows: document.querySelectorAll('#match-list .match-row').length
      };
    });
    t.check('a conversation the other side ends says so without discarding what was typed',
      ended && after.typed === typed && after.sendDisabled === true,
      h.show ? h.show(after) : JSON.stringify(after));

    // The list beside an ended conversation — on desktop, on screen — still has
    // stamps to keep. Ending used to stop the ticker along with the listener.
    const endedTickers = await page.evaluate(function () { return window.__zcStampTickers().length; });
    t.check('and the list beside it keeps its stamps ticking',
      endedTickers === 1, endedTickers + ' live one-minute ticker(s) after the conversation ended');

    // An ended conversation has no listener for a restore to put back, and
    // re-opening it found no match to open, so the restore closed it and
    // emptied the box the ended conversation had just promised to keep.
    const endedRestore = await page.evaluate(function () {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      return {
        typed: document.getElementById('chat-input').value,
        ended: !!document.getElementById('chat-ended'),
        tickers: window.__zcStampTickers().length
      };
    });
    t.check('and a restore from the back-forward cache leaves the ended conversation, and what was typed, where they were',
      endedRestore.typed === typed && endedRestore.ended && endedRestore.tickers === 1, JSON.stringify(endedRestore));

    /* ---- and the NEXT conversation is not left disabled ---- */

    // Ending a conversation disables its composer, and only `closeMatch` used to
    // turn it back on. On desktop the list stays beside the thread, so the
    // ordinary next move is to click another conversation — which goes through
    // `openMatch`, not `closeMatch`, and opened it with a textarea nobody could
    // type into. Mobile cannot reach this: the list is hidden while a thread is
    // open, so getting back to it means pressing Back, which is `closeMatch`.
    //
    // Sending a message is the check rather than reading `disabled`: the point
    // is that the person can talk, and a field that is enabled but still refused
    // by a stale flag would pass a property check.
    if (ctx.viewport.key === 'desktop' && after.rows > 0) {
      await page.click('#match-list .match-row');
      await page.waitForFunction(function (endedId) {
        const params = new URLSearchParams(location.search);
        return params.get('m') && params.get('m') !== endedId && !document.getElementById('chat-ended');
      }, openId, { timeout: 3000 });
      const next = await page.evaluate(function () {
        return { inputDisabled: document.getElementById('chat-input').disabled };
      });
      const reply = 'the next conversation still works ' + Date.now();
      let delivered = false;
      if (!next.inputDisabled) {
        await page.fill('#chat-input', reply);
        await page.click('#chat-send');
        delivered = await page.waitForFunction(function (needle) {
          return document.getElementById('chat-log').textContent.indexOf(needle) !== -1;
        }, reply, { timeout: 3000 }).then(function () { return true; }, function () { return false; });
      }
      t.check('opening another conversation after one ended can be typed into and sent from',
        !next.inputDisabled && delivered,
        next.inputDisabled ? 'the textarea is still disabled' : (delivered ? 'sent' : 'typed, but nothing was delivered'));
    }

    /* ---- a press on a row outlasts a delivery that changes nothing ---- */

    // `renderList` runs on every delivery of the live list, and some deliveries
    // change nothing it draws: in firebase mode the other person reading what
    // was sent rewrites their own counter on the shared match document, and
    // that alone is a delivery (measured against the emulator). Rebuilding the
    // rows under a held press detaches the row the press began on, and the
    // click never arrives; the list's fingerprint is what lets such a delivery
    // leave the rows alone. The demo stream only fires when this account's own
    // row changes, so the delivery is made here by handing the page the list
    // it already has.
    await page.addInitScript(function () {
      const wrap = function () {
        if (!window.ZC || !window.ZC.store || window.ZC.store.__redelivering) return;
        window.ZC.store.__redelivering = true;
        const real = window.ZC.store.listenMatchViews;
        window.ZC.store.listenMatchViews = function (uid, onViews, onError) {
          return real.call(window.ZC.store, uid, function (views) {
            window.__zcRedeliver = function () { onViews(JSON.parse(JSON.stringify(views))); };
            return onViews(views);
          }, onError);
        };
      };
      // Once auth.js has run, as the first hook in this file says.
      document.addEventListener('load', function shared(event) {
        if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
        document.removeEventListener('load', shared, true);
        wrap();
      }, true);
      document.addEventListener('DOMContentLoaded', wrap);
      window.setTimeout(wrap, 0);
      window.setTimeout(wrap, 50);
    });
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    await page.waitForFunction(function () { return typeof window.__zcRedeliver === 'function'; });
    const pressed = page.locator('#match-list .match-row').first();
    const pressedId = await pressed.getAttribute('data-match-id');
    const pressBox = await pressed.boundingBox();
    await page.mouse.move(pressBox.x + pressBox.width / 2, pressBox.y + pressBox.height / 2);
    await page.mouse.down();
    const rowSurvived = await page.evaluate(function () {
      const before = document.querySelector('#match-list .match-row');
      window.__zcRedeliver();
      return document.querySelector('#match-list .match-row') === before;
    });
    await page.mouse.up();
    const pressOpened = await page.waitForFunction(function (id) {
      return new URLSearchParams(window.location.search).get('m') === id &&
        !document.getElementById('chat').classList.contains('hidden');
    }, pressedId, { timeout: 2000 }).then(function () { return true; }, function () { return false; });
    t.check('a press on a conversation outlasts a delivery of the list that changes nothing on it',
      rowSurvived && pressOpened,
      (rowSurvived ? 'the row was left alone' : 'the row was rebuilt under the press') + ', and the click ' +
      (pressOpened ? 'opened the conversation' : 'never arrived'));

    /* ---- a send refused in a conversation that ended while it was held ---- */

    // The usual reason a held write is refused: the other side ended the match
    // first. The ended conversation disables its box and its Send button and
    // keeps what was typed since the send, and the refusal then put the sent
    // words back in that box over it. The send's own clean-up also re-enabled
    // Send from what was in the box, without asking whether the conversation
    // was still there to send to. The send is held as above; the unmatch is
    // the real store's.
    const heldInEnded = await page.evaluate(function () {
      const store = window.ZC.store;
      const realSend = store.sendMessage;
      window.__zcHeld = { refuse: null };
      store.sendMessage = function () {
        store.sendMessage = realSend;
        return new Promise(function (resolve, reject) {
          window.__zcHeld.refuse = function () { reject(new Error('Refused by the e2e suite.')); };
        });
      };
      return window.ZC.util.qs('m');
    });
    const LAST_WORDS = 'Sent just as the match ended';
    await page.fill('#chat-input', LAST_WORDS);
    await page.press('#chat-input', 'Enter');
    await page.waitForFunction(function () { return typeof window.__zcHeld.refuse === 'function'; });
    const TYPED_SINCE = 'and typed while it was sending';
    await page.fill('#chat-input', TYPED_SINCE);
    await page.evaluate(function (matchId) {
      return window.ZC.store.unmatch(matchId, window.ZC.auth.current.uid);
    }, heldInEnded);
    await page.waitForSelector('#chat-ended', { timeout: 3000 });
    await page.evaluate(function () { window.__zcHeld.refuse(); });
    await page.waitForFunction(function () { return !document.getElementById('chat-send').hasAttribute('aria-busy'); });
    const endedRefusal = await page.evaluate(function () {
      return {
        box: document.getElementById('chat-input').value,
        boxDisabled: document.getElementById('chat-input').disabled,
        sendDisabled: document.getElementById('chat-send').disabled
      };
    });
    t.check('a send refused after its conversation ended puts the words back ahead of what was typed since',
      endedRefusal.box === LAST_WORDS + '\n' + TYPED_SINCE, JSON.stringify(endedRefusal.box));
    t.check('and leaves the ended conversation\'s box and Send button disabled',
      endedRefusal.boxDisabled && endedRefusal.sendDisabled, JSON.stringify(endedRefusal));

    /* ---- Sign out, then Back ---- */

    // The nav's Sign out goes on to the landing page with a history entry, and
    // Hosting sends these pages no-cache, not no-store, which leaves them free
    // to go into the back-forward cache. Back then hands the same document
    // back with nothing re-run: the conversation open, the composer live, and
    // nobody signed in. It stayed up as the account that had signed out, and a
    // message sent from it was stored as that account. Signed in as somebody
    // else and then Back, it took on the new account and went on showing, and
    // sending as, the old one.
    //
    // This Chromium restores nothing from the cache itself, so the document is
    // kept another way: the landing page answers the Sign out with 204 No
    // Content, which leaves the page where it was with the real sign-out done,
    // and the restore is the synthetic pagehide/pageshow pair used above. A
    // session of its own with the service worker kept out, so the stubs are
    // what answer, and the sign-in page is a stub too, so nothing there acts
    // on the made-up account below.
    const back = await h.openSession(page.context().browser(), ctx.viewport, { serviceWorkers: 'block' });
    try {
      const bp = back.page;
      const isLanding = function (url) { return h.pageUrl('swipe').test(url.href); };
      const isSignIn = function (url) { return h.pageUrl('auth').test(url.href); };
      const pageNow = function () {
        return bp.evaluate(function () {
          const input = document.getElementById('chat-input');
          return {
            at: window.location.pathname + window.location.search,
            who: window.ZC.auth.current ? window.ZC.auth.current.uid : null,
            chatOpen: !document.getElementById('chat').classList.contains('hidden'),
            composerLive: !!input && !input.disabled
          };
        });
      };
      // Signs the demo account in, opens Sam's conversation and signs out with
      // the nav's button, keeping the document. Resolves with where it is.
      const signOutKept = async function () {
        await h.signIn(bp, ctx.base);
        await bp.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await bp.waitForSelector('#match-list .match-row');
        await openConversation(bp, 'Sam');
        let answered;
        const kept = new Promise(function (resolve) { answered = resolve; });
        await bp.route(isLanding, async function (route) {
          await route.fulfill({ status: 204, body: '' });
          answered();
        });
        await bp.route(isSignIn, function (route) {
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>held</title>' });
        });
        // Dispatched: the nav's links are hidden at the mobile width, and
        // app.js handles the click the same way at every width.
        await bp.locator('[data-zc-nav] [data-signout]').dispatchEvent('click');
        await kept;
        await bp.unroute(isLanding);
        return (await pageNow()).at;
      };
      const nextOf = function (href) {
        try { return new URL(href).searchParams.get('next') || ''; } catch (err) { return ''; }
      };

      const signedOutOn = await signOutKept();
      await bp.evaluate(function () {
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      await bp.waitForURL(isSignIn, { timeout: 10000 }).catch(function () {});
      const leftFor = bp.url();
      const leftTitle = await bp.title();
      t.check('a conversation handed back by the back-forward cache after Sign out leaves for the sign-in page',
        /^\/matches(\.html)?\?m=/.test(signedOutOn) && h.pageUrl('auth').test(leftFor) && leftTitle === 'held' &&
          nextOf(leftFor) === signedOutOn,
        JSON.stringify({ signedOutOn: signedOutOn, at: leftFor.replace(ctx.base, ''), title: leftTitle }));

      // The same account signing in again while the page is away gets its
      // page back, as it was. And the page goes on following the session: a
      // tab signing in as somebody else afterwards moves it on, as it does a
      // page that never signed itself out.
      await bp.unroute(isSignIn);
      const againOn = await signOutKept();
      await bp.evaluate(function () { window.dispatchEvent(new Event('pagehide')); });
      const other = back.watch(await back.context.newPage());
      await h.signIn(other, ctx.base);
      await other.goto(ctx.base + '/swipe.html', { waitUntil: 'domcontentloaded' });
      await bp.waitForFunction(function () { return !!window.ZC.auth.current; });
      await bp.evaluate(function () {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      await bp.waitForSelector('#chat:not(.hidden)');
      const restored = await pageNow();
      t.check('and one handed back with its own account signed in again stays, conversation and all',
        restored.at === againOn && restored.who === 'demo-you' && restored.chatOpen && restored.composerLive,
        JSON.stringify(restored));
      await other.evaluate(function () {
        localStorage.setItem('zc.demo.session', JSON.stringify({ uid: 'e2e-someone-else' }));
      });
      await bp.waitForURL(isSignIn, { timeout: 10000 }).catch(function () {});
      const movedTo = bp.url();
      t.check('but leaves for the sign-in page once another tab signs in as somebody else',
        h.pageUrl('auth').test(movedTo) && nextOf(movedTo) === againOn, movedTo.replace(ctx.base, ''));
      t.check('and the tabs doing it log no errors', back.errors.length === 0, back.errors.slice(0, 3).join(' | '));
    } finally {
      await back.context.close();
    }

    /* ---- A sign-in page follows a sign-in made elsewhere ---- */

    // The sign-in page checks for an account once, as it loads. Signed in from
    // another tab afterwards, it stayed on its form under a nav that already
    // showed the account, and handed back by the back-forward cache after a
    // sign-in made while it was away, it stayed on its form too. A session of
    // its own, which starts signed out.
    const guest = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const gp = guest.page;
      const asked = '/matches.html';
      const isAsked = function (url) { return h.pageUrl('matches').test(url.href); };
      // Opens the sign-in page carrying ?next= and waits until its guard has
      // let the signed-out visitor stay. bootAuthPage draws its first view
      // (data-view on the card) and calls requireGuest last, in one
      // synchronous run, and a reaction to `ready` added after that runs after
      // the guard's own.
      const openSignIn = async function () {
        await gp.goto(ctx.base + '/auth.html?next=' + encodeURIComponent(asked), { waitUntil: 'domcontentloaded' });
        await gp.waitForFunction(function () {
          const card = document.querySelector('[data-auth-page]');
          return !!card && card.hasAttribute('data-view') && !!window.ZC.auth;
        });
        return gp.evaluate(function () {
          return window.ZC.auth.ready.then(function () { return !!window.ZC.auth.current; });
        });
      };

      const signedInAtFirst = await openSignIn();
      const other = guest.watch(await guest.context.newPage());
      await h.signIn(other, ctx.base);
      await gp.waitForURL(isAsked, { timeout: 10000 }).catch(function () {});
      const live = gp.url().replace(ctx.base, '');
      t.check('a sign-in page goes on to its ?next= when another tab signs in',
        !signedInAtFirst && h.pageUrl('matches').test(gp.url()), live);

      // The restore is the synthetic pagehide/pageshow pair used above, with
      // the session stored by the page itself in between: a page does not hear
      // its own storage writes, as a page in the cache need not hear another's.
      const record = await gp.evaluate(function () { return localStorage.getItem('zc.demo.session'); });
      await other.close();
      await gp.evaluate(function () { localStorage.removeItem('zc.demo.session'); });
      const signedInAgain = await openSignIn();
      await gp.evaluate(function (stored) {
        window.dispatchEvent(new Event('pagehide'));
        localStorage.setItem('zc.demo.session', stored);
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      }, record);
      await gp.waitForURL(isAsked, { timeout: 10000 }).catch(function () {});
      const restored = gp.url().replace(ctx.base, '');
      t.check('and one the back-forward cache hands back after a sign-in made while it was away goes there too',
        !!record && !signedInAgain && h.pageUrl('matches').test(gp.url()), restored);

      // The page's own sign-in is left to the form, which knows where it goes,
      // and a sign-in made in another tab while it is out is held back with
      // it. Refused afterwards, it left the page on its form under a nav
      // showing the other tab's account. The password is checked against an
      // account stored in this browser the way a sign-up here stores one, and
      // that check, which hashes the password, is held until the other tab
      // has signed in and the page has taken that account up.
      await gp.evaluate(function () { localStorage.removeItem('zc.demo.session'); });
      const signedInBeforeOwn = await openSignIn();
      await gp.evaluate(async function () {
        const salt = '00112233445566778899aabbccddeeff';
        const made = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + 'the right password'));
        const hash = Array.from(new Uint8Array(made)).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        localStorage.setItem('zc.demo.credentials',
          JSON.stringify({ 'refused@example.com': { uid: 'local-refused', salt: salt, hash: hash } }));
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        const held = new Promise(function (resolve) { window.__zcLetHashGo = resolve; });
        crypto.subtle.digest = function () {
          const args = arguments;
          return held.then(function () { return digest.apply(null, args); });
        };
      });
      await gp.fill('#input-email', 'refused@example.com');
      await gp.fill('#input-password', 'not the right password');
      await gp.click('#submit-btn');
      await gp.waitForFunction(function () { return document.getElementById('submit-btn').disabled; });
      const signingIn = guest.watch(await guest.context.newPage());
      await h.signIn(signingIn, ctx.base);
      await gp.waitForFunction(function () {
        return !!window.ZC.auth.current && !!document.querySelector('[data-zc-nav] [data-signout]');
      });
      const whileHeld = await gp.evaluate(function () {
        return { at: window.location.href, who: window.ZC.auth.current.uid };
      });
      await gp.evaluate(function () { window.__zcLetHashGo(); });
      await gp.waitForURL(isAsked, { timeout: 10000 }).catch(function () {});
      t.check('and one whose own sign-in is refused after another tab signs in goes there once it is refused',
        !signedInBeforeOwn && h.pageUrl('auth').test(whileHeld.at) && whileHeld.who === 'demo-you' &&
          h.pageUrl('matches').test(gp.url()),
        JSON.stringify({ whileHeld: { at: whileHeld.at.replace(ctx.base, ''), who: whileHeld.who }, at: gp.url().replace(ctx.base, '') }));
      t.check('and neither the sign-in page nor the tab signing in logs an error',
        guest.errors.length === 0, guest.errors.slice(0, 3).join(' | '));
    } finally {
      await guest.context.close();
    }

    /* ---- "Yesterday" is the calendar's yesterday, on the days clocks change ---- */

    // The separator used to take "yesterday" as whatever day it was 24 hours
    // ago. The day clocks go forward is short, so just after it that lands two
    // days back: in New York at 00:30 on Monday 9 March 2026, "Yesterday"
    // headed Saturday's messages and Sunday's got a date. The same time of day
    // one date back is no better where the hour skipped is the last of its day.
    // Nuuk went from 23:00 on Saturday 28 March 2026 straight to Sunday, so at
    // 23:30 on Sunday "Saturday, 23:30" does not exist and resolves to Sunday
    // 00:30, and Saturday's messages lose their "Yesterday".
    // Each case is a session of its own: an installed clock stays installed for
    // the life of its context, the time zone is set on that context, and Sam's
    // thread in this one was ended above. One viewport: the arithmetic is the
    // same at both, and the panes play no part in it. Sam's seeded thread starts
    // empty, so every message in a fresh one is one this check sent, at a time
    // it chose. The time zone and the instant are read back too: without them
    // either case would be an ordinary day, where every formula is right.
    if (ctx.viewport.key === 'desktop') {
      // Sends one message to Sam at noon on Saturday and one at noon on Sunday,
      // then opens the thread at `view` and reads the separator over each.
      const daysSeenAt = async function (timezoneId, saturdayNoon, sundayNoon, view) {
        const dst = await h.openSession(page.context().browser(), ctx.viewport);
        const cdp = await dst.context.newCDPSession(dst.page);
        let days = null;
        try {
          await cdp.send('Emulation.setTimezoneOverride', { timezoneId: timezoneId });
          await dst.page.clock.install({ time: new Date(saturdayNoon) });
          await h.signIn(dst.page, ctx.base);
          await dst.page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
          await dst.page.waitForSelector('#match-list .match-row');
          const sendAs = function (text) {
            return dst.page.evaluate(async function (body) {
              const store = window.ZC.store;
              const me = window.ZC.auth.current.uid;
              const sam = (await store.getMatches(me)).filter(function (m) { return /sam/.test(m.otherUid); })[0];
              await store.sendMessage(sam.matchId, sam.otherUid, body);
              return sam.matchId;
            }, text);
          };
          await sendAs('sent on Saturday');
          await dst.page.clock.setSystemTime(new Date(sundayNoon));
          const samId = await sendAs('sent on Sunday');
          await dst.page.clock.setSystemTime(new Date(view));
          await dst.page.goto(ctx.base + '/matches.html?m=' + encodeURIComponent(samId), { waitUntil: 'domcontentloaded' });
          await dst.page.waitForFunction(function () {
            return document.querySelectorAll('#chat-log .msg').length === 2;
          });
          days = await dst.page.evaluate(function () {
            const now = new Date();
            const heading = {};
            let current = '';
            Array.prototype.forEach.call(document.getElementById('chat-log').children, function (node) {
              if (node.classList.contains('chat-day')) current = node.textContent.trim();
              const text = node.querySelector && node.querySelector('.msg-text');
              if (text) heading[text.textContent.trim()] = current;
            });
            return {
              now: now.toString().slice(0, 21),
              offset: now.getTimezoneOffset(),
              saturday: heading['sent on Saturday'],
              sunday: heading['sent on Sunday']
            };
          });
        } finally {
          await cdp.detach().catch(function () {});
          await dst.context.close();
        }
        return { days: days, detail: JSON.stringify(days) + (dst.errors.length ? ' | ' + dst.errors.slice(0, 2).join(' | ') : ''), clean: dst.errors.length === 0 };
      };

      // New York: noon on Saturday 7 March (EST), noon on Sunday (EDT by then),
      // and half past midnight on Monday, when 24 hours ago was Saturday, 23:30.
      const ny = await daysSeenAt('America/New_York',
        '2026-03-07T17:00:00Z', '2026-03-08T16:00:00Z', '2026-03-09T04:30:00Z');
      t.check('at 00:30 the night after clocks go forward, "Yesterday" heads the day before, not the day before that',
        ny.clean && !!ny.days && /^Mon Mar 09 2026 00:/.test(ny.days.now) && ny.days.offset === 240 &&
          ny.days.sunday === 'Yesterday' && !!ny.days.saturday && ny.days.saturday !== 'Yesterday',
        ny.detail);

      // Nuuk: noon on Saturday 28 March (UTC-2), noon on Sunday (UTC-1 since
      // midnight), and 23:30 on Sunday.
      const nuuk = await daysSeenAt('America/Nuuk',
        '2026-03-28T14:00:00Z', '2026-03-29T13:00:00Z', '2026-03-30T00:30:00Z');
      t.check('and at 23:30 the day after clocks skip from 23:00 to midnight, "Yesterday" still heads the day before',
        nuuk.clean && !!nuuk.days && /^Sun Mar 29 2026 23:/.test(nuuk.days.now) && nuuk.days.offset === 60 &&
          nuuk.days.saturday === 'Yesterday' && nuuk.days.sunday === 'Today',
        nuuk.detail);

      // A conversation left open across midnight. Separators were labelled
      // once, when drawn, and the one-minute ticker rewrote every stamp but
      // them: after midnight the evening's messages still sat under "Today",
      // and the first message of the new day drew a second "Today" below it.
      // Tokyo keeps no daylight saving, so this night is an ordinary one.
      const night = await h.openSession(page.context().browser(), ctx.viewport);
      const nightCdp = await night.context.newCDPSession(night.page);
      let nightLog = null;
      try {
        await nightCdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
        // 23:50 in Tokyo on Sunday 18 October 2026.
        await night.page.clock.install({ time: new Date('2026-10-18T14:50:00Z') });
        await h.signIn(night.page, ctx.base);
        await night.page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await night.page.waitForSelector('#match-list .match-row');
        await openConversation(night.page, 'Sam');
        await night.page.fill('#chat-input', 'sent ten minutes before midnight');
        await night.page.press('#chat-input', 'Enter');
        await night.page.waitForFunction(function () {
          return document.querySelectorAll('#chat-log .msg').length === 1;
        });
        // Twenty minutes with the conversation open: the ticker runs twenty times.
        await night.page.clock.runFor(20 * 60 * 1000);
        await night.page.evaluate(async function () {
          const store = window.ZC.store;
          const matchId = window.ZC.util.qs('m');
          const sam = (await store.getMatches(window.ZC.auth.current.uid))
            .filter(function (m) { return m.matchId === matchId; })[0];
          await store.sendMessage(matchId, sam.otherUid, 'answered ten minutes after');
        });
        await night.page.waitForFunction(function () {
          return document.querySelectorAll('#chat-log .msg').length === 2;
        });
        nightLog = await night.page.evaluate(function () {
          return {
            now: new Date().toString().slice(0, 21),
            log: Array.prototype.map.call(document.getElementById('chat-log').children, function (node) {
              if (node.classList.contains('chat-day')) return '[' + node.textContent.trim() + ']';
              const text = node.querySelector('.msg-text');
              return text ? text.textContent.trim() : node.className;
            })
          };
        });
      } finally {
        await nightCdp.detach().catch(function () {});
        await night.context.close();
      }
      t.check('a conversation left open past midnight moves its evening under "Yesterday" and draws one "Today"',
        night.errors.length === 0 && !!nightLog && /^Mon Oct 19 2026 00:1/.test(nightLog.now) &&
          JSON.stringify(nightLog.log) === JSON.stringify(
            ['[Yesterday]', 'sent ten minutes before midnight', '[Today]', 'answered ten minutes after']),
        JSON.stringify(nightLog) + (night.errors.length ? ' | ' + night.errors.slice(0, 2).join(' | ') : ''));
    }
  }
};
